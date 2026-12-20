package com.sameer.chess.api;

import static com.sameer.chess.api.AccountStore.*;
import com.sameer.chess.api.error.InvalidRequestException;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import tools.jackson.databind.json.JsonMapper;

@Service
final class GameHistory {
    private final AccountStore store;
    private final JsonMapper json;
    private final ChessRoomHandler rooms;
    private final ComputerGameController computers;

    GameHistory(AccountStore store, JsonMapper json, ChessRoomHandler rooms, ComputerGameController computers) {
        this.store = store;
        this.json = json;
        this.rooms = rooms;
        this.computers = computers;
    }

    record Item(UUID id, String mode, String white, String black, String color, String opponent, String result,
                String score, String status, int moveCount, String opening, long playedAt, long durationMs) {
        static Item of(SavedGame game) {
            return new Item(game.id(), game.mode(), game.white(), game.black(),
                    game.color() == null ? null : game.color().name(), game.opponent(), game.outcome(),
                    game.result(), game.status().name(), game.moves().size(), Openings.identify(game.san()),
                    game.activity().lastPlayedAt(), game.duration());
        }
    }
    record Page(List<Item> items, int page, int size, long total) {}
    record Opening(String name, long games) {}
    record Stats(long totalGames, long scoredGames, long wins, long losses, long draws, double winPercentage,
                 int winningStreak, int longestWinningStreak, long playingTimeMs, List<Opening> mostPlayedOpenings) {}
    private record Due(UUID id, String mode) {}
    private record Entry(String outcome, String mode, String opening, long duration) {}

    // Clocks continue across server restarts, even when no browser has reopened the board.
    void settle(String account) {
        List<Due> due = store.tx(db -> list(db, """
                SELECT game_id,mode FROM chess_games WHERE account_id=? AND deadline<=?
                """, r -> new Due(r.getObject(1, UUID.class), r.getString(2)), account, System.currentTimeMillis()));
        for (Due game : due) {
            if ("COMPUTER".equals(game.mode())) computers.settle(account, game.id());
            if ("ONLINE".equals(game.mode())) rooms.settle(game.id());
        }
    }

    Page page(String account, boolean active, String opponent, String result, String mode, LocalDate from,
              LocalDate to, int page, int size) {
        if (page < 0 || size < 1 || size > 50 || opponent.length() > 80 ||
                from != null && to != null && from.isAfter(to)) {
            throw new InvalidRequestException("Check the filters and choose a page size from 1 to 50.");
        }
        StringBuilder where = new StringBuilder(" WHERE account_id=? AND outcome " + (active ? "=" : "<>") + " 'ACTIVE'");
        List<Object> values = new ArrayList<>();
        values.add(account);
        if (!mode.isBlank()) {
            String key = mode.toUpperCase(Locale.ROOT);
            if (!Set.of("LOCAL", "COMPUTER", "ONLINE", "IMPORT").contains(key)) throw new InvalidRequestException("Invalid mode.");
            where.append(" AND mode=?");
            values.add(key);
        }
        if (!result.isBlank()) {
            String key = result.toUpperCase(Locale.ROOT);
            if (!Set.of("WIN","LOSS","DRAW","WHITE_WIN","BLACK_WIN","IMPORTED").contains(key)) {
                throw new InvalidRequestException("Invalid result.");
            }
            where.append(" AND outcome=?");
            values.add(key);
        }
        if (!opponent.isBlank()) {
            where.append(" AND lower(opponent)=?");
            values.add(opponent.strip().toLowerCase(Locale.ROOT));
        }
        try {
            if (from != null) {
                where.append(" AND played_at>=?");
                values.add(from.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli());
            }
            if (to != null) {
                where.append(" AND played_at<?");
                values.add(to.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli());
            }
        } catch (ArithmeticException | java.time.DateTimeException e) {
            throw new InvalidRequestException("Invalid date range.");
        }
        settle(account);
        return store.tx(db -> {
            long total = one(db, "SELECT count(*) FROM chess_games" + where, r -> r.getLong(1), values.toArray());
            values.add(size);
            values.add((long) page * size);
            var games = list(db, "SELECT payload FROM chess_games" + where + " ORDER BY played_at DESC, game_id LIMIT ? OFFSET ?",
                    r -> Item.of(json.readValue(r.getString(1), SavedGame.class)), values.toArray());
            return new Page(games, page, size, total);
        });
    }

    Stats stats(String username, LoginTokens.Player viewer, boolean versus) {
        String viewerId = viewer == null ? "" : viewer.id();
        String target = store.tx(db -> one(db, """
                SELECT account_id FROM chess_accounts WHERE username=? AND
                (account_id=? OR (NOT private_profile AND (verified OR email IS NULL)))
                """, r -> r.getString(1), normalize(username), viewerId));
        if (target == null) throw AccountProblem.missing();
        String account = versus ? viewerId : target;
        settle(account);
        String query = """
                SELECT outcome,mode,opening,duration_ms FROM chess_games
                WHERE account_id=? AND outcome NOT IN ('ACTIVE','IMPORTED')
                """ + (versus ? " AND opponent_id=? AND mode='ONLINE'" : "") + " ORDER BY played_at,game_id";
        List<Entry> games = store.tx(db -> list(db, query, r -> new Entry(r.getString(1), r.getString(2),
                r.getString(3), r.getLong(4)), versus ? new Object[]{account, target} : new Object[]{account}));
        int wins = 0, losses = 0, draws = 0, streak = 0, best = 0;
        long duration = 0;
        Map<String, Long> openings = new HashMap<>();
        for (Entry game : games) {
            duration += game.duration();
            if (!game.opening().equals("Other")) openings.merge(game.opening(), 1L, Long::sum);
            if (game.mode().equals("LOCAL")) continue;
            switch (game.outcome()) {
                case "WIN" -> { wins++; best = Math.max(best, ++streak); }
                case "LOSS" -> { losses++; streak = 0; }
                case "DRAW" -> { draws++; streak = 0; }
            }
        }
        int scored = wins + losses + draws;
        var popular = openings.entrySet().stream().sorted(Map.Entry.<String, Long>comparingByValue().reversed()
                .thenComparing(Map.Entry.comparingByKey())).limit(5).map(e -> new Opening(e.getKey(), e.getValue())).toList();
        return new Stats(games.size(), scored, wins, losses, draws, scored == 0 ? 0 : Math.round(10000.0 * wins / scored) / 100.0,
                streak, best, duration, popular);
    }
}
