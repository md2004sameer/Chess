package com.sameer.chess.api;

import static java.nio.file.StandardCopyOption.ATOMIC_MOVE;
import static java.nio.file.StandardCopyOption.REPLACE_EXISTING;
import static java.nio.file.StandardOpenOption.SYNC;
import static java.nio.file.StandardOpenOption.TRUNCATE_EXISTING;
import static java.nio.file.StandardOpenOption.WRITE;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import com.sameer.chess.api.dto.GameActivity;
import com.sameer.chess.api.dto.MoveDto;
import com.sameer.chess.model.Color;
import tools.jackson.databind.json.JsonMapper;

/** Persists each room as one snapshot in PostgreSQL or a local directory. */
@Component
final class RoomStore {
    private final JsonMapper json;
    private final Path directory;
    private final PostgresRooms database;
    private final GameArchive archive;

    @Autowired
    RoomStore(JsonMapper json, @Value("${app.rooms.directory}") String directory,
              Optional<PostgresRooms> database, GameArchive archive) {
        this.archive = archive;
        this.json = json;
        this.directory = Path.of(directory);
        this.database = database.orElse(null);
    }

    RoomStore(JsonMapper json, String directory, Optional<PostgresRooms> database) {
        this(json, directory, database, null);
    }

    RoomStore(JsonMapper json, String directory) {
        this(json, directory, Optional.empty());
    }

    Snapshot load(UUID id) throws IOException {
        if (database != null) {
            String payload = database.read(id);
            return payload == null ? null : Objects.requireNonNull(json.readValue(payload, Snapshot.class));
        }
        byte[] bytes;
        try {
            bytes = Files.readAllBytes(file(id));
        } catch (NoSuchFileException exception) {
            return null;
        }
        return Objects.requireNonNull(json.readValue(bytes, Snapshot.class), "Empty room snapshot");
    }

    void save(UUID id, Snapshot snapshot) throws IOException {
        save(id, snapshot, null);
    }

    void save(UUID id, Snapshot snapshot, com.sameer.chess.game.Game game) throws IOException {
        if (archive != null && (snapshot.whiteAccount() != null || snapshot.blackAccount() != null)) {
            try {
                archive.online(id, snapshot, game == null ? ChessRoomHandler.restoreGame(snapshot) : game,
                        db -> {
                            if (database != null) database.write(db, id, json.writeValueAsString(snapshot));
                            else saveFile(id, snapshot);
                            return null;
                        });
            } catch (AccountProblem e) {
                throw new IOException("Saving online game failed", e);
            }
        } else if (database != null) {
            database.write(id, json.writeValueAsString(snapshot));
        } else {
            saveFile(id, snapshot);
        }
    }

    private void saveFile(UUID id, Snapshot snapshot) throws IOException {
        byte[] bytes = json.writeValueAsBytes(snapshot);
        Files.createDirectories(directory);
        Path temporary = Files.createTempFile(directory, "room-", ".tmp");
        try {
            Files.write(temporary, bytes, WRITE, TRUNCATE_EXISTING, SYNC);
            Files.move(temporary, file(id), ATOMIC_MOVE, REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    void expire(Instant cutoff, Set<UUID> retained) throws IOException {
        // A signed-in player's unfinished game must still be joinable from the archive.
        if (archive != null) {
            retained = new java.util.HashSet<>(retained);
            retained.addAll(archive.activeRooms());
        }
        if (database != null) {
            database.expire(cutoff, retained);
            return;
        }
        if (!Files.isDirectory(directory)) return;
        try (var paths = Files.newDirectoryStream(directory, "*.json")) {
            for (Path path : paths) {
                String name = path.getFileName().toString();
                if (!name.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.json")) continue;
                if (!retained.contains(UUID.fromString(name.substring(0, 36)))
                        && Files.getLastModifiedTime(path).toInstant().isBefore(cutoff)) {
                    Files.deleteIfExists(path);
                }
            }
        }
    }

    private Path file(UUID id) {
        return directory.resolve(id + ".json");
    }

    record Snapshot(String whiteSeatHash, String blackSeatHash, List<MoveDto> history,
                    boolean drawClaimed, Color resignedColor, String whiteName, String blackName, RoomClock clock,
                    GameActivity activity, String whiteAccount, String blackAccount) {
        Snapshot(String whiteSeatHash, String blackSeatHash, List<MoveDto> history, boolean drawClaimed,
                 Color resignedColor, String whiteName, String blackName, RoomClock clock) {
            this(whiteSeatHash, blackSeatHash, history, drawClaimed, resignedColor, whiteName, blackName,
                    clock, GameActivity.waiting(), null, null);
        }

        Snapshot {
            if (whiteSeatHash == null && blackSeatHash == null) throw new IllegalArgumentException("Missing host");
            history = List.copyOf(history);
        }

        Snapshot accounts(String white, String black) {
            return new Snapshot(whiteSeatHash, blackSeatHash, history, drawClaimed, resignedColor,
                    whiteName, blackName, clock, activity, white, black);
        }

        long revision() {
            return history.size() + (drawClaimed || resignedColor != null || clock != null && clock.expired() ? 1L : 0L);
        }

        boolean hasSeat(Color color) {
            return (color == Color.WHITE ? whiteSeatHash : blackSeatHash) != null;
        }

        Snapshot reserve(Color color, String seatHash) {
            if (hasSeat(color)) throw new IllegalStateException("Seat already reserved");
            return new Snapshot(color == Color.WHITE ? seatHash : whiteSeatHash,
                    color == Color.BLACK ? seatHash : blackSeatHash, history, drawClaimed, resignedColor,
                    whiteName, blackName, clock, activity, whiteAccount, blackAccount);
        }

        Snapshot withClock(RoomClock next) {
            return new Snapshot(whiteSeatHash, blackSeatHash, history, drawClaimed, resignedColor,
                    whiteName, blackName, next, activity, whiteAccount, blackAccount);
        }

        Snapshot updateGame(List<MoveDto> moves, boolean claimed, Color resigned, RoomClock next) {
            return new Snapshot(whiteSeatHash, blackSeatHash, moves, claimed, resigned, whiteName, blackName, next,
                    activity == null ? null : activity.played(System.currentTimeMillis()), whiteAccount, blackAccount);
        }

        Snapshot timedOut(long deadline) {
            return new Snapshot(whiteSeatHash, blackSeatHash, history, drawClaimed, resignedColor,
                    whiteName, blackName, clock, activity == null ? null : activity.played(deadline), whiteAccount, blackAccount);
        }

        Snapshot withName(Color color, String name) {
            return new Snapshot(whiteSeatHash, blackSeatHash, history, drawClaimed, resignedColor,
                    color == Color.WHITE ? name : whiteName, color == Color.BLACK ? name : blackName, clock, activity, whiteAccount, blackAccount);
        }
    }
}
