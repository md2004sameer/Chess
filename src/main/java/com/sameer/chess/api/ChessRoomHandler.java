package com.sameer.chess.api;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadLocalRandom;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.ConcurrentWebSocketSessionDecorator;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import com.sameer.chess.api.dto.GameDto;
import com.sameer.chess.api.RoomStore.Snapshot;
import com.sameer.chess.api.dto.MoveDto;
import com.sameer.chess.api.dto.MoveRequest;
import com.sameer.chess.api.dto.PositionDto;
import com.sameer.chess.api.error.ApiException;
import com.sameer.chess.game.Game;
import com.sameer.chess.model.Color;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/** Owns online rooms and serializes seat changes, game actions, and broadcasts within each room. */
@Component
public final class ChessRoomHandler extends TextWebSocketHandler {
    private static final Logger LOG = LoggerFactory.getLogger(ChessRoomHandler.class);
    private static final String CLIENT_ATTRIBUTE = ChessRoomHandler.class.getName() + ".client";
    private final Map<UUID, Room> rooms = new ConcurrentHashMap<>();
    private final JsonMapper json;
    private final RoomStore store;
    private final TrafficLimits limits;

    ChessRoomHandler(JsonMapper json, RoomStore store, TrafficLimits limits) {
        this.limits = limits;
        this.json = json;
        this.store = store;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        session.setTextMessageSizeLimit(2048);
        session.getAttributes().put(CLIENT_ATTRIBUTE, new Client(
                new ConcurrentWebSocketSessionDecorator(session, 5000, 128 * 1024)));
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        Client client = (Client) session.getAttributes().get(CLIENT_ATTRIBUTE);
        var remote = session.getRemoteAddress();
        String address = remote == null ? "unknown" : remote.getHostString();
        Command command;
        try {
            command = json.readValue(message.getPayload(), Command.class);
        } catch (JacksonException exception) {
            command = null;
        }
        boolean createsGame = command != null && ("create".equals(command.type()) || "rematch".equals(command.type()));
        if (!limits.allow(address, createsGame)) {
            client.send(problem("RATE_LIMIT", "Too many requests. Try again in a minute."));
            return;
        }
        if (command == null || command.type() == null) {
            client.send(problem("INVALID_REQUEST", "Send a valid JSON room message with a type."));
            return;
        }
        switch (command.type()) {
            case "ping" -> ping(client, command.quality());
            case "create", "join", "resume" -> enter(client, command);
            case "move", "draw", "resign" -> play(client, command);
            case "review", "name", "rematch", "cancel-rematch" -> roomDetails(client, command);
            default -> client.send(problem("INVALID_REQUEST", "Unknown room action."));
        }
    }

    // Heartbeats carry only coarse, self-reported latency bands. They never
    // affect a clock or a game revision, and aren't written to the room store.
    private void ping(Client client, Integer quality) {
        Membership member = client.membership;
        client.quality = quality != null && quality >= 1 && quality <= 3 ? quality : 0;
        int opponent = member == null ? 0 : member.room().connections.get(member.color().opposite()).stream()
                .filter(other -> other.session.isOpen()).mapToInt(other -> other.quality).max().orElse(0);
        client.send(json.writeValueAsString(Map.of("type", "pong", "quality", opponent,
                "serverTime", System.currentTimeMillis())));
    }

    private void submit(Room room, Client client, Runnable command) {
        if (!room.tasks.offer(() -> {
            try {
                command.run();
            } catch (RuntimeException failure) {
                storageFailure(client, room.id, failure);
            }
        })) client.send(problem("ROOM_BUSY", "The room is busy. Please try again."));
    }

    private void enter(Client client, Command command) {
        if (client.membership != null) {
            client.send(problem("ALREADY_JOINED", "This connection already belongs to a room."));
            return;
        }
        if (command.roomId() == null || command.token() == null) {
            client.send(problem("INVALID_REQUEST", "A room ID and player token are required."));
            return;
        }
        boolean create = command.type().equals("create");
        boolean join = command.type().equals("join");
        Preferences preferences = command.preferences() == null ? new Preferences("WHITE", 0, "") : command.preferences();
        if (create && !preferences.valid()) {
            client.send(problem("INVALID_PREFERENCES", "Check the player name, color and time limit."));
            return;
        }
        String seatHash = hashSeat(command.token());
        String account = client.session.getPrincipal() instanceof org.springframework.security.core.Authentication auth
                && auth.getPrincipal() instanceof LoginTokens.Player player ? player.id() : null;
        Room room;
        try {
            room = openRoom(command.roomId(), create, seatHash, preferences, account);
        } catch (IOException | RuntimeException exception) {
            storageFailure(client, command.roomId(), exception);
            return;
        }
        if (room == null) {
            client.send(problem("ROOM_NOT_FOUND", "This room is no longer available. Ask for a new invite."));
            return;
        }
        try {
            room.tasks.await(() -> {
                if (!client.session.isOpen()) return;
                Color color;
                Snapshot next = room.saved;
                if (seatHash.equals(next.whiteSeatHash())) {
                    color = Color.WHITE;
                } else if (seatHash.equals(next.blackSeatHash())) {
                    color = Color.BLACK;
                } else if (account != null && account.equals(next.whiteAccount())) {
                    color = Color.WHITE;
                } else if (account != null && account.equals(next.blackAccount())) {
                    color = Color.BLACK;
                } else if (join && (!next.hasSeat(Color.WHITE) || !next.hasSeat(Color.BLACK))) {
                    color = next.hasSeat(Color.WHITE) ? Color.BLACK : Color.WHITE;
                    next = next.reserve(color, seatHash).accounts(
                            color == Color.WHITE ? account : next.whiteAccount(),
                            color == Color.BLACK ? account : next.blackAccount());
                } else {
                    if (command.type().equals("resume")) {
                        client.send(problem("INVALID_REJOIN", "This private rejoin link does not match a player seat."));
                    } else {
                        client.send(problem("ROOM_FULL", "Both seats are taken. Use your private rejoin link or ask for a new room."));
                    }
                    return;
                }
                RoomClock clock = next.clock();
                if (clock != null && clock.startedAt() == 0 && !room.game.isOver() && room.connected(color.opposite())) {
                    next = next.withClock(clock.start(System.currentTimeMillis()));
                }
                if (next != room.saved) {
                    try {
                        store.save(room.id, next, room.game);
                        room.saved = next;
                    } catch (IOException | JacksonException exception) {
                        storageFailure(client, room.id, exception);
                        return;
                    }
                }
                client.accountResume = !seatHash.equals(color == Color.WHITE ? next.whiteSeatHash() : next.blackSeatHash());
                client.membership = new Membership(room, color);
                if (client.session.isOpen()) room.connections.get(color).add(client);
                if (!expireClock(room, System.currentTimeMillis())) broadcast(room);
            });
        } catch (RuntimeException e) {
            storageFailure(client, room.id, e);
        }
    }

    private Room openRoom(UUID id, boolean create, String seatHash, Preferences preferences, String account) throws IOException {
        // Serialize a load with eviction for this ID only.
        try {
            return rooms.compute(id, (key, room) -> {
                if (room != null) {
                    room.lastUse = Instant.now();
                    return room;
                }
                try {
                    Snapshot snapshot = store.load(key);
                    if (snapshot == null) {
                        if (!create) return null;
                        Color side = preferences.hostColor();
                        String name = preferences.name() == null ? "" : preferences.name().strip();
                        snapshot = new Snapshot(side == Color.WHITE ? seatHash : null, side == Color.BLACK ? seatHash : null,
                                List.of(), false, null, null, null, RoomClock.waiting(preferences.minutes()))
                                .withName(side, name.isBlank() ? null : name)
                                .accounts(side == Color.WHITE ? account : null, side == Color.BLACK ? account : null);
                        store.save(key, snapshot);
                    }
                    return new Room(key, snapshot);
                } catch (IOException e) {
                    throw new java.io.UncheckedIOException(e);
                }
            });
        } catch (java.io.UncheckedIOException e) {
            throw e.getCause();
        }
    }

    @Scheduled(fixedDelay = 600000)
    void evictIdleRooms() {
        Instant cutoff = Instant.now().minus(Duration.ofMinutes(30));
        rooms.forEach((id, candidate) -> {
            if (!candidate.lastUse.isBefore(cutoff)) return;
            rooms.computeIfPresent(id, (key, room) -> {
                return room.tasks.idle() && room.lastUse.isBefore(cutoff)
                        && room.connections.values().stream().allMatch(Set::isEmpty) ? null : room;
            });
        });
    }

    @Scheduled(initialDelay = 60000, fixedDelay = 86400000)
    void expireSnapshots() throws IOException {
        store.expire(Instant.now().minus(Duration.ofDays(30)), Set.copyOf(rooms.keySet()));
    }

    void settle(UUID id) {
        try {
            Room room = openRoom(id, false, null, null, null);
            if (room == null) return;
            room.tasks.await(() -> expireClock(room, System.currentTimeMillis()));
        } catch (IOException e) {
            throw AccountProblem.unavailable();
        }
    }

    @Scheduled(fixedDelay = 250)
    void checkClocks() {
        long now = System.currentTimeMillis();
        for (Room room : rooms.values()) {
            Snapshot saved = room.saved;
            RoomClock clock = saved.clock();
            Color turn = saved.history().size() % 2 == 0 ? Color.WHITE : Color.BLACK;
            if (clock == null || !clock.due(turn, now) || !room.checkQueued.compareAndSet(false, true)) continue;
            room.tasks.enqueue(() -> {
                try {
                    if (rooms.get(room.id) == room) expireClock(room, now);
                } finally {
                    room.checkQueued.set(false);
                }
            });
        }
    }

    // Always check on receipt too, so a late move cannot beat the scheduler.
    private boolean expireClock(Room room, long now) {
        RoomClock clock = room.saved.clock();
        if (clock == null || !clock.due(room.game.activeColor(), now)) return false;
        if (now < room.retryAfter) return true;
        long deadline = clock.startedAt() + (room.game.activeColor() == Color.WHITE ? clock.white() : clock.black());
        Snapshot ended = room.saved.withClock(clock.settle(room.game.activeColor(), now, true)).timedOut(deadline);
        try {
            store.save(room.id, ended);
        } catch (IOException | JacksonException ex) {
            room.retryAfter = now + 5000;
            LOG.error("Failed to persist timeout for {}", room.id, ex);
            for (var clients : room.connections.values()) {
                for (Client client : List.copyOf(clients)) {
                    client.send(problem("ROOM_STORAGE", "Saving the clock result failed. Retrying…"));
                }
            }
            return true;
        }
        room.saved = ended;
        room.game.timeout();
        broadcast(room);
        return true;
    }

    private void play(Client client, Command command) {
        Membership membership = client.membership;
        if (membership == null) {
            client.send(problem("JOIN_REQUIRED", "Join a room before playing."));
            return;
        }
        Room room = membership.room();
        Color color = membership.color();
        long now = System.currentTimeMillis();
        submit(room, client, () -> {
            if (!room.connections.get(color).contains(client) || !client.session.isOpen()) return;
            if (expireClock(room, now)) return;
            Color active = room.game.activeColor();
            RoomClock clock = room.saved.clock();
            if (command.revision() == null || command.revision() != room.saved.revision()) {
                client.send(problem("STALE_POSITION", "The position changed. Try again from the updated board."));
                return;
            }
            boolean resigning = command.type().equals("resign");
            if (!room.saved.hasSeat(color.opposite())) {
                client.send(problem("WAITING_FOR_OPPONENT", "Wait for your opponent to join."));
                return;
            }
            if (!resigning && !room.connected(color.opposite()) && (clock == null || clock.startedAt() == 0)) {
                client.send(problem("OPPONENT_OFFLINE", "Wait for your opponent to reconnect."));
                return;
            }
            if (!resigning && room.game.activeColor() != color) {
                client.send(problem("NOT_YOUR_TURN", "It is your opponent's turn."));
                return;
            }
            try {
                switch (command.type()) {
                    case "move" -> GameService.playMove(room.game,
                            GameService.toMove(new MoveRequest(command.from(), command.to(), command.promotion())));
                    case "draw" -> GameService.claimDraw(room.game);
                    case "resign" -> GameService.resign(room.game);
                }
            } catch (ApiException exception) {
                client.send(problem(exception.code(), exception.getMessage()));
                return;
            }
            Snapshot updated = room.saved.updateGame(GameService.moveHistory(room.game),
                    command.type().equals("draw"), resigning ? color : null,
                    clock == null ? null : clock.settle(active, now, room.game.isOver()));
            try {
                store.save(room.id, updated, room.game);
                room.saved = updated;
            } catch (IOException | JacksonException exception) {
                room.game = restoreGame(room.saved);
                storageFailure(client, room.id, exception);
                return;
            }
            broadcast(room);
        });
    }

    private void roomDetails(Client client, Command command) {
        Membership membership = client.membership;
        if (membership == null) {
            client.send(problem("JOIN_REQUIRED", "Join a room first."));
            return;
        }
        Room room = membership.room();
        submit(room, client, () -> {
            if (!client.session.isOpen() || !room.connections.get(membership.color()).contains(client)) return;
            if (command.type().equals("review")) {
                try {
                    PositionDto position = GameService.position(room.game, command.ply());
                    client.send(json.writeValueAsString(new Review("position", position)));
                } catch (ApiException exception) {
                    client.send(problem("REVIEW_FAILED", exception.getMessage()));
                }
                return;
            }
            if (!command.type().equals("name")) {
                rematch(room, membership.color(), client, command.type().equals("cancel-rematch"));
                return;
            }
            String name = command.name() == null ? "" : command.name().strip();
            if (name.length() > 24 || name.chars().anyMatch(Character::isISOControl)) {
                client.send(problem("INVALID_NAME", "Enter a name of up to 24 characters."));
                return;
            }
            Snapshot renamed = room.saved.withName(membership.color(), name.isBlank() ? null : name);
            try {
                store.save(room.id, renamed, room.game);
                room.saved = renamed;
            } catch (IOException | JacksonException exception) {
                LOG.error("Could not save player name in room {}", room.id, exception);
                client.send(problem("NAME_SAVE_FAILED", "The name could not be saved. Please try again."));
                return;
            }
            client.send(json.writeValueAsString(Map.of("type", "name-saved")));
            broadcast(room);
        });
    }

    private void rematch(Room room, Color color, Client client, boolean cancel) {
        if (!room.game.isOver() || !room.connected(color.opposite())) {
            client.send(problem("REMATCH_UNAVAILABLE", "Finish the game and reconnect both players first."));
            return;
        }
        if (cancel || room.offer != color.opposite()) {
            if (!cancel) room.offer = color;
            else if (room.offer == color) room.offer = null;
            broadcast(room);
            return;
        }
        UUID id = UUID.randomUUID();
        UUID white = UUID.randomUUID();
        UUID black = UUID.randomUUID();
        Snapshot next = new Snapshot(hashSeat(white), hashSeat(black), List.of(), false, null,
                room.saved.blackName(), room.saved.whiteName(),
                room.saved.clock() == null ? null : RoomClock.waiting(room.saved.clock().minutes()))
                .accounts(room.saved.blackAccount(), room.saved.whiteAccount());
        try {
            store.save(id, next);
        } catch (IOException | JacksonException exception) {
            storageFailure(client, id, exception);
            return;
        }
        room.offer = null;
        for (var entry : room.connections.entrySet()) {
            UUID token = entry.getKey() == Color.BLACK ? white : black;
            String event = json.writeValueAsString(Map.of("type", "rematch", "roomId", id, "token", token));
            for (Client player : List.copyOf(entry.getValue())) player.send(event);
        }
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        Client client = (Client) session.getAttributes().get(CLIENT_ATTRIBUTE);
        if (client == null) return;
        Membership membership = client.membership;
        if (membership == null) return;
        Room room = membership.room();
        room.tasks.enqueue(() -> {
            room.connections.get(membership.color()).remove(client);
            client.membership = null;
            room.lastUse = Instant.now();
            if (!room.connected(membership.color())) room.offer = null;
            broadcast(room);
        });
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) throws IOException {
        if (session.isOpen()) session.close(CloseStatus.SERVER_ERROR);
    }

    private void broadcast(Room room) {
        GameDto game = GameService.toGameDto(room.id, room.game, room.saved.activity());
        RoomClock clock = room.saved.clock();
        long serverTime = System.currentTimeMillis();
        if (clock != null) clock = clock.settle(room.game.activeColor(), serverTime, room.game.isOver());
        List<MoveDto> legalMoves = GameService.legalMoves(room.game);
        for (var entry : room.connections.entrySet()) {
            if (entry.getValue().isEmpty()) continue;
            Color color = entry.getKey();
            String[] messages = new String[2];
            for (Client client : List.copyOf(entry.getValue())) {
                int variant = client.accountResume ? 1 : 0;
                if (messages[variant] == null) {
                    messages[variant] = json.writeValueAsString(new RoomState("state", color,
                            room.saved.hasSeat(color.opposite()), room.connected(color.opposite()),
                            room.saved.revision(), game, legalMoves, room.saved.history(), room.saved.resignedColor(),
                            room.saved.whiteName(), room.saved.blackName(), room.offer, clock, client.accountResume, serverTime));
                }
                client.send(messages[variant]);
            }
        }
    }

    private String problem(String code, String message) {
        return json.writeValueAsString(new Problem("error", code, message));
    }

    private void storageFailure(Client client, UUID id, Exception exception) {
        LOG.error("Could not read or save online room {}", id, exception);
        client.send(problem("ROOM_STORAGE", "The room could not be loaded or saved. Please try again."));
    }

    private static String hashSeat(UUID token) {
        try {
            byte[] bytes = token.toString().getBytes(StandardCharsets.US_ASCII);
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException(exception);
        }
    }

    static Game restoreGame(Snapshot snapshot) {
        Game game = Game.newGame();
        for (MoveDto move : snapshot.history()) {
            GameService.playMove(game, GameService.toMove(new MoveRequest(move.from(), move.to(), move.promotion())));
        }
        if (snapshot.drawClaimed()) GameService.claimDraw(game);
        if (snapshot.resignedColor() != null) GameService.resign(game);
        if (snapshot.clock() != null && snapshot.clock().expired()) game.timeout();
        return game;
    }

    private record Preferences(String side, int minutes, String name) {
        boolean valid() {
            return side != null && Set.of("WHITE", "BLACK", "RANDOM").contains(side)
                    && Set.of(0, 3, 5, 10, 15).contains(minutes)
                    && (name == null || name.length() <= 24 && name.chars().noneMatch(Character::isISOControl));
        }

        Color hostColor() {
            if (side.equals("RANDOM")) return ThreadLocalRandom.current().nextBoolean() ? Color.WHITE : Color.BLACK;
            return Color.valueOf(side);
        }
    }

    private record Command(String type, UUID roomId, UUID token, Long revision,
                           String from, String to, String promotion, Integer ply, String name, Preferences preferences, Integer quality) {}

    private record Review(String type, PositionDto position) {}

    private record Problem(String type, String code, String message) {}

    private record RoomState(String type, Color color, boolean opponentJoined, boolean opponentConnected,
                             long revision, GameDto game, List<MoveDto> legalMoves, List<MoveDto> history,
                             Color resignedColor, String whiteName, String blackName, Color offer, RoomClock clock, boolean accountResume, long serverTime) {}

    private record Membership(Room room, Color color) {}

    private static final class Room {
        private final UUID id;
        private final RoomTasks tasks = new RoomTasks();
        private final AtomicBoolean checkQueued = new AtomicBoolean();
        private final Map<Color, Set<Client>> connections = new EnumMap<>(Color.class);
        private volatile Instant lastUse = Instant.now();
        private Color offer;
        private Game game;
        private volatile Snapshot saved;
        private long retryAfter;

        private Room(UUID id, Snapshot saved) {
            this.id = id;
            this.saved = saved;
            game = restoreGame(saved);
            connections.put(Color.WHITE, ConcurrentHashMap.newKeySet());
            connections.put(Color.BLACK, ConcurrentHashMap.newKeySet());
        }

        private boolean connected(Color color) {
            return connections.get(color).stream().anyMatch(client -> client.session.isOpen());
        }
    }

    private static final class Client {
        private final ConcurrentWebSocketSessionDecorator session;
        private volatile Membership membership;
        private volatile int quality;
        private boolean accountResume;

        private Client(ConcurrentWebSocketSessionDecorator session) {
            this.session = session;
        }

        private void send(String message) {
            if (!session.isOpen()) return;
            try {
                session.sendMessage(new TextMessage(message));
            } catch (IOException | IllegalStateException exception) {
                try {
                    session.close(CloseStatus.SERVER_ERROR);
                } catch (IOException ignored) {
                    // A failed transport will also be removed by the close callback.
                }
            }
        }
    }
}
