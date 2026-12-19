package com.sameer.chess.api;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import com.sameer.chess.api.dto.MoveDto;
import tools.jackson.databind.json.JsonMapper;

class ReleaseTests {
    private final JsonMapper json = JsonMapper.builder().build();
    private final RoomStore.Snapshot snapshot = new RoomStore.Snapshot("seat", "other",
            List.of(new MoveDto("e2", "e4", null)), false, null, "River", "Sky", null);

    @Test
    void roomsSavedBeforeActivityTrackingRemainPlayable() throws Exception {
        var original = json.readValue("""
                {"whiteSeatHash":"seat","blackSeatHash":"other","history":[{"from":"e2","to":"e4"}],
                 "drawClaimed":false}
                """, RoomStore.Snapshot.class);
        assertEquals(1, original.revision());
        assertNull(original.activity());
        var updated = original.updateGame(List.of(original.history().getFirst(), new MoveDto("e7", "e5", null)),
                false, null, null);
        assertEquals(2, updated.revision());
        assertEquals(updated, json.readValue(json.writeValueAsBytes(updated), RoomStore.Snapshot.class));
    }

    @Test
    void boundedCreationAndSeparateClients() throws Exception {
        TrafficLimits limits = new TrafficLimits();
        for (int n = 0; n < 30; n++) assertTrue(limits.allow("127.0.0.1", true));
        var request = new MockHttpServletRequest("POST", "/api/games");
        request.setServletPath("/api/games");
        var response = new MockHttpServletResponse();
        limits.doFilter(request, response, new MockFilterChain());
        assertEquals(429, response.getStatus());
        assertEquals("60", response.getHeader("Retry-After"));
        assertTrue(limits.allow("127.0.0.1", false));
        assertTrue(limits.allow("127.0.0.2", true));
        for (int n = 0; n < 569; n++) assertTrue(limits.allow("127.0.0.1", false));
        assertFalse(limits.allow("127.0.0.1", false));
    }

    @Test
    void cleanupProtectsConnectedRoomsAndUnrelatedFiles(@TempDir Path directory) throws Exception {
        var files = new RoomStore(json, directory.toString());
        UUID idle = UUID.randomUUID(), active = UUID.randomUUID(), recent = UUID.randomUUID();
        files.save(recent, snapshot);
        Path unrelated = Files.writeString(directory.resolve("info.json"), "{}");
        for (UUID id : List.of(active, idle)) {
            files.save(id, snapshot);
            Files.setLastModifiedTime(directory.resolve(id + ".json"), FileTime.from(Instant.EPOCH));
        }
        files.expire(Instant.now().minusSeconds(60), Set.of(active));
        assertNull(files.load(idle));
        assertEquals(snapshot, files.load(active));
        assertEquals(snapshot, files.load(recent));
        assertTrue(Files.exists(unrelated));
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "CHESS_TEST_JDBC_URL", matches = ".+")
    void databaseRestoresSnapshotAfterPoolRestart() throws Exception {
        UUID id = UUID.randomUUID();
        try (var database = openDatabase()) {
            var store = new RoomStore(json, ".", Optional.of(database));
            store.save(id, new RoomStore.Snapshot(null, "other", List.of(), false, null, null, null, null));
            store.save(id, snapshot);
        }
        try (var database = openDatabase()) {
            var store = new RoomStore(json, ".", Optional.of(database));
            assertEquals(snapshot, store.load(id));
            assertThrows(java.io.IOException.class, () -> store.save(id,
                    new RoomStore.Snapshot("different", "other", List.of(), false, null, null, null, null)));
            assertEquals(snapshot, store.load(id));
            store.expire(Instant.EPOCH, Set.of(id));
            assertEquals(snapshot, store.load(id));
        }
    }

    private PostgresRooms openDatabase() throws Exception {
        return new PostgresRooms(System.getenv("CHESS_TEST_JDBC_URL"), System.getenv("CHESS_TEST_USER"),
                System.getenv("CHESS_TEST_PASSWORD"));
    }
}
