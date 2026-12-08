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
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import com.sameer.chess.api.dto.MoveDto;
import com.sameer.chess.model.Color;
import tools.jackson.databind.json.JsonMapper;

/** Persists each room as one snapshot on the server's data volume. */
@Component
final class RoomStore {
    private final JsonMapper json;
    private final Path directory;

    RoomStore(JsonMapper json, @Value("${app.rooms.directory}") String directory) {
        this.json = json;
        this.directory = Path.of(directory);
    }

    Snapshot load(UUID id) throws IOException {
        byte[] bytes;
        try {
            bytes = Files.readAllBytes(file(id));
        } catch (NoSuchFileException exception) {
            return null;
        }
        return Objects.requireNonNull(json.readValue(bytes, Snapshot.class), "Empty room snapshot");
    }

    void save(UUID id, Snapshot snapshot) throws IOException {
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

    private Path file(UUID id) {
        return directory.resolve(id + ".json");
    }

    record Snapshot(String whiteSeatHash, String blackSeatHash, List<MoveDto> history,
                    boolean drawClaimed, Color resignedColor, String whiteName, String blackName) {
        Snapshot {
            Objects.requireNonNull(whiteSeatHash);
            history = List.copyOf(history);
        }

        long revision() {
            return history.size() + (drawClaimed || resignedColor != null ? 1L : 0L);
        }

        boolean hasSeat(Color color) {
            return color == Color.WHITE || blackSeatHash != null;
        }

        Snapshot reserveBlack(String seatHash) {
            return new Snapshot(whiteSeatHash, seatHash, history, drawClaimed, resignedColor, whiteName, blackName);
        }

        Snapshot updateGame(List<MoveDto> moves, boolean claimed, Color resigned) {
            return new Snapshot(whiteSeatHash, blackSeatHash, moves, claimed, resigned, whiteName, blackName);
        }

        Snapshot withName(Color color, String name) {
            return new Snapshot(whiteSeatHash, blackSeatHash, history, drawClaimed, resignedColor,
                    color == Color.WHITE ? name : whiteName, color == Color.BLACK ? name : blackName);
        }
    }
}
