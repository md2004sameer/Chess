package com.sameer.chess.api;

import java.util.List;
import java.util.Set;
import java.util.UUID;
import com.sameer.chess.api.dto.GameDto;
import com.sameer.chess.api.dto.MoveDto;
import com.sameer.chess.api.dto.MoveRequest;
import com.sameer.chess.api.dto.PositionDto;
import com.sameer.chess.api.error.InvalidRequestException;
import com.sameer.chess.game.Game;
import com.sameer.chess.model.Color;

/** A single-player session. The browser runs Stockfish and the server validates both sides. */
final class ComputerGame {
    record Settings(Color color, int level, int minutes) {
        Settings {
            if (color == null || level < 1 || level > 5 || !Set.of(0, 3, 5, 10, 15).contains(minutes)) {
                throw new InvalidRequestException("Choose a color, level 1–5 and a supported time control.");
            }
        }
    }
    record Action(String type, Long revision, MoveRequest move) {
        Action {
            if (type == null || revision == null) {
                throw new InvalidRequestException("Provide an action and the current game revision.");
            }
        }
    }
    record Snapshot(GameDto game, List<MoveDto> moves, List<MoveDto> legal,
                    Settings settings, long revision, RoomClock clock) {}

    private final UUID id = UUID.randomUUID();
    private final Settings settings;
    private Game game = Game.newGame();
    private RoomClock clock;
    private long revision;
    private volatile long lastUsed = System.currentTimeMillis();

    ComputerGame(Settings settings) {
        this.settings = settings;
        clock = RoomClock.waiting(settings.minutes());
    }

    UUID id() { return id; }
    long lastUsed() { return lastUsed; }

    synchronized RecentGame summary() {
        if (game.isOver() || (clock != null && clock.due(game.activeColor(), System.currentTimeMillis()))) return null;
        return new RecentGame(id, game.getHistory().size(), settings.color().name(), settings.level());
    }

    synchronized PositionDto position(int ply) {
        lastUsed = System.currentTimeMillis();
        return GameService.position(game, ply);
    }

    synchronized Snapshot update(Action action) {
        return update(action, System.currentTimeMillis());
    }

    Snapshot update(Action action, long now) {
        lastUsed = now;
        Color active = game.activeColor();
        if (clock != null && clock.due(active, now)) {
            clock = clock.settle(active, now, true);
            game.timeout();
            revision++;
        }
        // A delayed engine reply, retry or second tab receives the current board.
        if (action != null && !game.isOver() && action.revision() == revision) {
            boolean pause = action.type().equals("pause-engine");
            switch (action.type()) {
                case "pause-engine" -> {
                    if (clock == null || active == settings.color() || clock.startedAt() == 0) {
                        throw new InvalidRequestException("Only a running computer turn can be paused.");
                    }
                }
                case "move" -> GameService.playMove(game, GameService.toMove(action.move()));
                case "draw" -> GameService.claimDraw(game);
                case "resign" -> GameService.resign(game);
                case "undo" -> takeBack();
                default -> throw new InvalidRequestException("Unknown computer game action.");
            }
            revision++;
            if (clock != null) {
                // On retry the engine's first valid move starts the human clock again.
                clock = clock.settle(active, now, pause || game.isOver());
                if (!pause && !game.isOver()) clock = clock.start(now);
            }
        }
        RoomClock display = clock == null ? null : clock.settle(game.activeColor(), now, game.isOver());
        return new Snapshot(GameService.toGameDto(id, game), GameService.moveHistory(game),
                GameService.legalMoves(game), settings, revision, display);
    }

    private void takeBack() {
        var moves = game.getHistory();
        int keep = moves.size() - (game.activeColor() == settings.color() ? 2 : 1);
        if (clock != null || keep < 0) {
            throw new InvalidRequestException("Only a player's move in untimed practice can be taken back.");
        }
        // Replay also restores castling rights, en passant and draw counters.
        Game restored = Game.newGame();
        for (var move : moves.subList(0, keep)) GameService.playMove(restored, move);
        game = restored;
    }
}
