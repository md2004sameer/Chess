package com.sameer.chess.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ChessRoomTests {
    @TempDir
    static Path roomData;

    @DynamicPropertySource
    static void configureRoomStore(DynamicPropertyRegistry registry) {
        registry.add("app.rooms.directory", () -> roomData.toString());
    }

    private final HttpClient http = HttpClient.newHttpClient();
    private final JsonMapper json = JsonMapper.builder().build();

    @LocalServerPort
    private int port;

    @Test
    void onlineRoomSharesMovesAndProtectsSeatsAcrossReconnects() throws Exception {
        UUID roomId = UUID.randomUUID();
        UUID whiteToken = UUID.randomUUID();
        UUID blackToken = UUID.randomUUID();
        try (var white = new RoomSocket(); var black = new RoomSocket(); var guest = new RoomSocket()) {
            white.enter("create", roomId, whiteToken);
            JsonNode waiting = white.receive("state");
            assertEquals("WHITE", waiting.path("color").asString());
            assertFalse(waiting.path("opponentJoined").asBoolean());
            white.send(Map.of("type", "name", "name", " Knight "));
            white.receive("name-saved");
            assertEquals("Knight", white.receive("state").path("whiteName").asString());
            guest.enter("resume", roomId, UUID.randomUUID());
            assertEquals("INVALID_REJOIN", guest.receive("error").path("code").asString());
            white.move(0, "e2", "e4");
            assertEquals("WAITING_FOR_OPPONENT", white.receive("error").path("code").asString());

            black.enter("join", roomId, blackToken);
            assertEquals("BLACK", black.receive("state").path("color").asString());
            assertTrue(white.receive("state").path("opponentConnected").asBoolean());
            guest.enter("join", roomId, UUID.randomUUID());
            assertEquals("ROOM_FULL", guest.receive("error").path("code").asString());

            black.move(0, "e7", "e5");
            assertEquals("NOT_YOUR_TURN", black.receive("error").path("code").asString());
            white.move(0, "e2", "e5");
            assertEquals("ILLEGAL_MOVE", white.receive("error").path("code").asString());
            white.move(0, "e2", "e4");
            JsonNode whiteState = white.receive("state");
            JsonNode blackState = black.receive("state");
            assertEquals(1, blackState.path("revision").asLong());
            assertEquals(whiteState.path("game"), blackState.path("game"));
            assertEquals("e4", blackState.at("/game/sanHistory/0").asString());
            black.send(Map.of("type", "review", "ply", 0));
            JsonNode start = black.receive("position").path("position");
            assertEquals(0, start.path("ply").asInt());
            assertEquals("PAWN", start.at("/board/6/4/type").asString());
            assertTrue(start.at("/board/4/4").isNull());
            guest.send(Map.of("type", "review", "ply", 0));
            assertEquals("JOIN_REQUIRED", guest.receive("error").path("code").asString());

            HttpRequest rest = HttpRequest.newBuilder(
                    URI.create("http://localhost:" + port + "/api/games/" + roomId + "/resign"))
                    .POST(HttpRequest.BodyPublishers.noBody()).build();
            assertEquals(404, http.send(rest, HttpResponse.BodyHandlers.discarding()).statusCode());

            black.close();
            assertFalse(white.receive("state").path("opponentConnected").asBoolean());
            try (var resumed = new RoomSocket()) {
                resumed.enter("resume", roomId, blackToken);
                JsonNode resumedState = resumed.receive("state");
                assertEquals("BLACK", resumedState.path("color").asString());
                assertEquals(blackState.path("game"), resumedState.path("game"));
                assertTrue(white.receive("state").path("opponentConnected").asBoolean());
                resumed.move(0, "e7", "e5");
                assertEquals("STALE_POSITION", resumed.receive("error").path("code").asString());
                resumed.send(Map.of("type", "draw", "revision", 1));
                assertEquals("ILLEGAL_MOVE", resumed.receive("error").path("code").asString());
                white.send(Map.of("type", "resign", "revision", 1));
                JsonNode ended = resumed.receive("state");
                assertEquals("RESIGNED", ended.at("/game/status").asString());
                assertEquals("WHITE", ended.path("resignedColor").asString());
            }

            String saved = Files.readString(roomData.resolve(roomId + ".json"));
            assertFalse(saved.contains(whiteToken.toString()));
            assertFalse(saved.contains(blackToken.toString()));
            RoomStore.Snapshot snapshot = new RoomStore(json, roomData.toString()).load(roomId);
            assertEquals(2, snapshot.revision());
            assertEquals("e4", snapshot.history().getFirst().to());
            assertEquals("Knight", snapshot.whiteName());
            assertEquals(com.sameer.chess.model.Color.WHITE, snapshot.resignedColor());
        }
    }

    private final class RoomSocket implements WebSocket.Listener, AutoCloseable {
        private final LinkedBlockingQueue<String> messages = new LinkedBlockingQueue<>();
        private final StringBuilder fragments = new StringBuilder();
        private final WebSocket socket;

        private RoomSocket() throws Exception {
            socket = http.newWebSocketBuilder()
                    .buildAsync(URI.create("ws://localhost:" + port + "/ws/chess"), this)
                    .get(5, TimeUnit.SECONDS);
        }

        @Override
        public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
            fragments.append(data);
            if (last) {
                messages.add(fragments.toString());
                fragments.setLength(0);
            }
            webSocket.request(1);
            return null;
        }

        private void enter(String type, UUID roomId, UUID token) {
            send(Map.of("type", type, "roomId", roomId, "token", token));
        }

        private void move(long revision, String from, String to) {
            send(Map.of("type", "move", "revision", revision, "from", from, "to", to));
        }

        private void send(Map<String, ?> command) {
            socket.sendText(json.writeValueAsString(command), true).join();
        }

        private JsonNode receive(String type) throws InterruptedException {
            String payload = messages.poll(5, TimeUnit.SECONDS);
            assertNotNull(payload, () -> "Timed out waiting for WebSocket message " + type);
            JsonNode response = json.readTree(payload);
            assertEquals(type, response.path("type").asString(), payload);
            return response;
        }

        @Override
        public void close() {
            if (!socket.isOutputClosed()) socket.sendClose(WebSocket.NORMAL_CLOSURE, "").join();
        }
    }
}
