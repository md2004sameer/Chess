package com.sameer.chess.api;

import static com.sameer.chess.api.AccountStore.*;
import com.sameer.chess.api.error.GameNotFoundException;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.UUID;
import java.util.Set;
import com.sameer.chess.model.Color;
import com.sameer.chess.game.Game;
import com.sameer.chess.api.dto.GameActivity;
import org.springframework.stereotype.Service;
import tools.jackson.databind.json.JsonMapper;

@Service
final class GameArchive {
    private final AccountStore store;
    private final JsonMapper json;

    GameArchive(AccountStore store, JsonMapper json) {
        this.store = store;
        this.json = json;
    }

    private static final long GUEST_TTL = java.time.Duration.ofHours(24).toMillis();

    static boolean expired(GameActivity activity) {
        return activity.lastPlayedAt() + GUEST_TTL <= System.currentTimeMillis();
    }

    static String account(String owner) {
        return owner.startsWith("account:") ? owner.substring(8) : null;
    }

    Set<UUID> activeRooms() {
        return store.tx(db -> Set.copyOf(list(db,
                "SELECT DISTINCT game_id FROM chess_games WHERE mode='ONLINE' AND outcome='ACTIVE'",
                r -> r.getObject(1, UUID.class))));
    }

    UUID recent(String owner, String mode) {
        return store.tx(db -> one(db, """
                SELECT game_id FROM chess_games WHERE account_id=? AND mode=? AND outcome='ACTIVE'
                ORDER BY played_at DESC, game_id LIMIT 1
                """, r -> r.getObject(1, UUID.class), account(owner), mode));
    }

    SavedGame load(String account, UUID id, String mode) {
        if (account == null) throw new GameNotFoundException(id);
        SavedGame saved = store.tx(db -> one(db,
                "SELECT payload FROM chess_games WHERE account_id=? AND game_id=?",
                r -> json.readValue(r.getString(1), SavedGame.class), account, id));
        if (saved == null || mode != null && !saved.mode().equals(mode)) throw new GameNotFoundException(id);
        return saved;
    }

    record Restored(String owner, SavedGame game) {}

    Restored restore(GameOwner owner, UUID id, String mode) {
        String identity = owner.current();
        String account = account(identity);
        if (account != null) {
            try {
                return new Restored(identity, load(account, id, mode));
            } catch (GameNotFoundException missing) {
                if (owner.guestKey() == null) throw missing;
            }
        }
        String guest = owner.guestKey();
        if (guest == null) throw new GameNotFoundException(id);
        SavedGame saved = store.tx(db -> one(db, """
                SELECT payload FROM chess_guest_boards WHERE game_id=? AND owner_hash=? AND mode=? AND expires>?
                """, r -> json.readValue(r.getString(1), SavedGame.class), id, guest.substring(6), mode,
                System.currentTimeMillis()));
        if (saved == null) throw new GameNotFoundException(id);
        return new Restored(guest, saved);
    }

    @org.springframework.scheduling.annotation.Scheduled(fixedDelay = 600000)
    void expireGuests() {
        store.tx(db -> update(db, "DELETE FROM chess_guest_boards WHERE expires<=?", System.currentTimeMillis()));
    }

    void save(String owner, SavedGame saved, long previous) {
        String account = account(owner);
        store.tx(db -> {
            if (account != null) {
                write(db, account, null, saved, previous);
            } else {
                long expires = saved.activity().lastPlayedAt() + GUEST_TTL;
                String payload = json.writeValueAsString(saved);
                if (previous < 0) {
                    update(db, "INSERT INTO chess_guest_boards(game_id,owner_hash,mode,revision,expires,payload) VALUES (?,?,?,?,?,?)",
                            saved.id(), owner.substring(6), saved.mode(), saved.revision(), expires, payload);
                } else if (update(db, """
                        UPDATE chess_guest_boards SET revision=?,expires=?,payload=?
                        WHERE game_id=? AND owner_hash=? AND revision=?
                        """, saved.revision(), expires, payload, saved.id(), owner.substring(6), previous) != 1) {
                    throw new StalePosition();
                }
            }
            return null;
        });
    }

    void online(UUID id, RoomStore.Snapshot snapshot, Game game, Work<Void> persist) {
        store.tx(db -> {
            persist.run(db);
            String white = name(db, snapshot.whiteAccount(), snapshot.whiteName());
            String black = name(db, snapshot.blackAccount(), snapshot.blackName());
            var activity = snapshot.activity();
            if (activity == null) activity = GameActivity.waiting();
            for (var color : Color.values()) {
                boolean first = color == Color.WHITE;
                String player = first ? snapshot.whiteAccount() : snapshot.blackAccount();
                if (player == null) continue;
                var saved = SavedGame.capture(id, "ONLINE", game, activity, snapshot.revision(), color,
                        white, black, snapshot.resignedColor(), null, snapshot.clock());
                write(db, player, first ? snapshot.blackAccount() : snapshot.whiteAccount(), saved, null);
            }
            return null;
        });
    }

    private String name(Connection db, String id, String label) throws SQLException {
        if (id == null) return label == null ? "Guest" : label;
        String username = one(db, "SELECT username FROM chess_accounts WHERE account_id=?", r -> r.getString(1), id);
        return username == null ? "Deleted player" : username;
    }

    // Private boards use optimistic updates. Online snapshots are serialized by the room.
    private void write(Connection db, String account, String opponentId, SavedGame saved, Long previous) throws SQLException {
        String payload = json.writeValueAsString(saved);
        String opening = Openings.identify(saved.san());
        if (previous == null) {
            // A player may have deleted their account while the room was still open.
            if (one(db, "SELECT 1 FROM chess_accounts WHERE account_id=?", r -> true, account) == null) return;
            if (opponentId != null && one(db, "SELECT 1 FROM chess_accounts WHERE account_id=?", r -> true, opponentId) == null) {
                opponentId = null;
            }
            int updated = update(db, """
                    UPDATE chess_games SET revision=?, played_at=?, duration_ms=?, outcome=?, opponent=?, opponent_id=?,
                        opening=?, deadline=?, payload=?
                    WHERE account_id=? AND game_id=? AND mode='ONLINE'
                    """, saved.revision(), saved.activity().lastPlayedAt(), saved.duration(), saved.outcome(),
                    saved.opponent(), opponentId, opening, saved.deadline(), payload, account, saved.id());
            if (updated == 1) return;
        } else if (previous >= 0) {
            int count = update(db, """
                    UPDATE chess_games SET revision=?, played_at=?, duration_ms=?, outcome=?, opening=?, deadline=?, payload=?
                    WHERE account_id=? AND game_id=? AND revision=? AND mode=?
                    """, saved.revision(), saved.activity().lastPlayedAt(), saved.duration(), saved.outcome(),
                    opening, saved.deadline(), payload, account, saved.id(), previous, saved.mode());
            if (count != 1) throw new StalePosition();
            return;
        }
        update(db, """
                INSERT INTO chess_games(account_id,game_id,mode,revision,played_at,duration_ms,outcome,
                    opponent,opponent_id,opening,deadline,payload) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                """, account, saved.id(), saved.mode(), saved.revision(), saved.activity().lastPlayedAt(),
                saved.duration(), saved.outcome(), saved.opponent(), opponentId, opening, saved.deadline(), payload);
    }
}
