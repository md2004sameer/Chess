package com.sameer.chess.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sameer.chess.model.Color;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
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
            assertEquals(403, http.send(rest, HttpResponse.BodyHandlers.discarding()).statusCode());
            var session = http.send(HttpRequest.newBuilder(rest.uri().resolve("/api/auth/session")).build(),
                    HttpResponse.BodyHandlers.ofString());
            var authorized = HttpRequest.newBuilder(rest, (name, value) -> true)
                    .header("Cookie", session.headers().firstValue("Set-Cookie").orElseThrow().split(";")[0])
                    .header("X-CSRF-TOKEN", json.readTree(session.body()).path("csrfToken").asString()).build();
            assertEquals(404, http.send(authorized, HttpResponse.BodyHandlers.discarding()).statusCode());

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

    @Test
    void clocksChargeOnlyTheSideToMoveAndStopAtZero() {
        RoomClock start = RoomClock.waiting(3);
        assertEquals(start, start.settle(Color.WHITE, 1234, false));
        RoomClock moved = start.start(1000).settle(Color.WHITE, 3123, false);
        assertEquals(177877, moved.white());
        assertEquals(180000, moved.black());
        assertFalse(moved.due(Color.BLACK, 183122));
        assertTrue(moved.due(Color.BLACK, 183123));
        RoomClock expired = moved.settle(Color.BLACK, 183124, true);
        assertTrue(expired.expired());
        assertEquals(177877, expired.white());
        assertEquals(0, expired.startedAt());
    }

    @Test
    void runningClockFinishesWithoutAMoveEvenWhenOpponentIsAway() throws Exception {
        UUID id = UUID.randomUUID();
        UUID token = UUID.randomUUID();
        String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(token.toString().getBytes(StandardCharsets.US_ASCII)));
        RoomStore store = new RoomStore(json, roomData.toString());
        try (var white = new RoomSocket()) {
            store.save(id, new RoomStore.Snapshot(hash, "other", List.of(), false, null, null, null,
                    new RoomClock(3, 1500, 180000, System.currentTimeMillis())));
            white.enter("resume", id, token);
            assertTrue(white.receive("state").at("/clock/white").asLong() > 0);
            JsonNode ended = white.receive("state");
            assertEquals("TIMEOUT", ended.at("/game/status").asString());
            assertEquals(0, ended.at("/clock/white").asLong());
            assertTrue(store.load(id).clock().expired());
        }
    }

    @Test
    void expiredClockIsAdjudicatedOnRejoinAndRejectsLateMoves() throws Exception {
        UUID id = UUID.randomUUID();
        UUID token = UUID.randomUUID();
        String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(token.toString().getBytes(StandardCharsets.US_ASCII)));
        RoomStore store = new RoomStore(json, roomData.toString());
        store.save(id, new RoomStore.Snapshot(hash, "other", List.of(), false, null, null, null,
                new RoomClock(3, 20, 180000, System.currentTimeMillis() - 1000)));
        try (var white = new RoomSocket()) {
            white.enter("resume", id, token);
            JsonNode ended = white.receive("state");
            assertEquals("TIMEOUT", ended.at("/game/status").asString());
            assertTrue(ended.path("legalMoves").isEmpty());
            assertEquals(0, ended.at("/clock/white").asLong());
            assertTrue(store.load(id).clock().expired());
            white.move(0, "e2", "e4");
            assertEquals("STALE_POSITION", white.receive("error").path("code").asString());
        }
    }

    @Test
    void validatesPreferencesAndKeepsRandomColorAcrossRetries() throws Exception {
        UUID id = UUID.randomUUID();
        UUID token = UUID.randomUUID();
        try (var host = new RoomSocket(); var retry = new RoomSocket(); var guest = new RoomSocket()) {
            for (var preferences : List.of(Map.of("side", "GREEN", "minutes", 5),
                    Map.of("side", "WHITE", "minutes", -1),
                    Map.of("side", "WHITE", "minutes", 5, "name", "x".repeat(25)))) {
                host.send(Map.of("type", "create", "roomId", id, "token", token, "preferences", preferences));
                assertEquals("INVALID_PREFERENCES", host.receive("error").path("code").asString());
            }
            host.send(Map.of("type", "create", "roomId", id, "token", token,
                    "preferences", Map.of("side", "RANDOM", "minutes", 5, "name", "River")));
            JsonNode waiting = host.receive("state");
            Color side = Color.valueOf(waiting.path("color").asString());
            assertEquals(0, waiting.at("/clock/startedAt").asLong());
            retry.enter("create", id, token);
            assertEquals(side.name(), retry.receive("state").path("color").asString());
            guest.enter("join", id, UUID.randomUUID());
            JsonNode joined = guest.receive("state");
            assertEquals(side.opposite().name(), joined.path("color").asString());
            assertTrue(joined.at("/clock/startedAt").asLong() > 0);
            assertEquals(300000, joined.at("/clock/black").asLong());
        }
    }

    @Test
    void oldUntimedRoomFilesStillLoad() throws Exception {
        UUID id = UUID.randomUUID();
        Files.writeString(roomData.resolve(id + ".json"), """
                {"whiteSeatHash":"host","blackSeatHash":null,"history":[],"drawClaimed":false}
                """);
        try (var guest = new RoomSocket()) {
            guest.enter("join", id, UUID.randomUUID());
            JsonNode joined = guest.receive("state");
            assertEquals("BLACK", joined.path("color").asString());
            assertTrue(joined.path("clock").isNull());
        }
    }

    @org.springframework.beans.factory.annotation.Autowired AccountService accounts;
    @org.springframework.beans.factory.annotation.Autowired GameHistory history;

    @Test
    void signedInSeatsResumeOnAnotherDeviceAndScoreForBothPlayers() throws Exception {
        var a = accounts.google("white-player", "white@example.org");
        var b = accounts.google("black-player", "black@example.org");
        var first = tokens.resolve(a.pair().accessToken(), null);
        var other = tokens.resolve(b.pair().accessToken(), null);
        UUID id = UUID.randomUUID();
        try (var white = new RoomSocket(a); var black = new RoomSocket(b)) {
            white.enter("create", id, UUID.randomUUID());
            white.receive("state");
            black.enter("join", id, UUID.randomUUID());
            black.receive("state");
            white.receive("state");
            white.move(0, "e2", "e4");
            white.receive("state");
            black.receive("state");
            try (var another = new RoomSocket(accounts.google("white-player", "white@example.org"))) {
                another.enter("join", id, UUID.randomUUID());
                JsonNode resumed = another.receive("state");
                assertEquals("WHITE", resumed.path("color").asString());
                assertTrue(resumed.path("accountResume").asBoolean());
                another.send(Map.of("type", "resign", "revision", 1));
                assertEquals("RESIGNED", another.receive("state").at("/game/status").asString());
            }
        }
        assertEquals(1, history.stats(first.username(), other, true).wins());
        assertEquals(1, history.stats(other.username(), first, true).losses());
        assertEquals(1, history.stats(other.username(), other, false).winningStreak());
    }

    @org.springframework.beans.factory.annotation.Autowired LoginTokens tokens;

    private final class RoomSocket implements WebSocket.Listener, AutoCloseable {
        private final LinkedBlockingQueue<String> messages = new LinkedBlockingQueue<>();
        private final StringBuilder fragments = new StringBuilder();
        private final WebSocket socket;

        private RoomSocket() throws Exception { this(null); }

        private RoomSocket(LoginTokens.Login login) throws Exception {
            var builder = http.newWebSocketBuilder();
            if (login != null) builder.header("Authorization", "Bearer " + login.pair().accessToken());
            socket = builder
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
