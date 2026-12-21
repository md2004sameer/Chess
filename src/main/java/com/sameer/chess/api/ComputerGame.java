package com.sameer.chess.api;

import java.util.List;
import java.util.Set;
import java.util.UUID;
import com.sameer.chess.api.dto.GameActivity;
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
                    Settings settings, long revision, RoomClock clock, PositionDto undoFrame) {}

    private final UUID id;
    private final Settings settings;
    private Game game = Game.newGame();
    private RoomClock clock;
    private long revision;
    private GameActivity activity = GameActivity.waiting();
    private volatile long lastUsed = System.currentTimeMillis();

    ComputerGame(SavedGame saved) {
        id = saved.id();
        settings = saved.settings();
        game = saved.restore();
        activity = saved.activity();
        revision = saved.revision();
        clock = saved.clock();
    }

    SavedGame save(String player) {
        String engine = "Stockfish " + settings.level();
        boolean white = settings.color() == Color.WHITE;
        return SavedGame.capture(id, "COMPUTER", game, activity, revision, settings.color(),
                white ? player : engine, white ? engine : player,
                game.status() == com.sameer.chess.model.GameStatus.RESIGNED ? settings.color() : null, settings, clock);
    }

    long revision() { return revision; }

    ComputerGame(Settings settings) {
        id = UUID.randomUUID();
        this.settings = settings;
        clock = RoomClock.waiting(settings.minutes());
    }

    UUID id() { return id; }
    long lastUsed() { return lastUsed; }
    synchronized boolean expired() { return GameArchive.expired(activity); }

    synchronized RecentGame summary() {
        if (game.isOver() || (clock != null && clock.due(game.activeColor(), System.currentTimeMillis()))) return null;
        return new RecentGame(id, game.getHistory().size(), settings.color().name(), settings.level(),
                GameService.toBoard(game.board()), activity);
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
        PositionDto undoFrame = null;
        Color active = game.activeColor();
        // A browser crash can prevent the pagehide pause from reaching us.
        // The Stockfish worker has a 30-second search timeout.
        if (clock != null && active != settings.color() && clock.startedAt() > 0
                && now - clock.startedAt() > 30_000 && !clock.due(active, clock.startedAt() + 30_000)) {
            clock = clock.settle(active, clock.startedAt() + 30_000, true);
            revision++;
        }
        if (clock != null && clock.due(active, now)) {
            long deadline = clock.startedAt() + (active == Color.WHITE ? clock.white() : clock.black());
            clock = clock.settle(active, now, true);
            game.timeout();
            activity = activity.played(deadline);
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
                case "resume-engine" -> {
                    if (clock == null || active == settings.color() || clock.startedAt() != 0 || game.getHistory().isEmpty()) {
                        throw new InvalidRequestException("Only a suspended computer turn can be resumed.");
                    }
                }
                case "move" -> GameService.playMove(game, GameService.toMove(action.move()));
                case "draw" -> GameService.claimDraw(game);
                case "resign" -> GameService.resign(game);
                case "undo" -> undoFrame = takeBack();
                default -> throw new InvalidRequestException("Unknown computer game action.");
            }
            if (!pause && !action.type().equals("resume-engine")) activity = activity.played(now);
            revision++;
            if (clock != null) {
                // On retry the engine's first valid move starts the human clock again.
                clock = clock.settle(active, now, pause || game.isOver());
                if (!pause && !game.isOver()) clock = clock.start(now);
            }
        }
        RoomClock display = clock == null ? null : clock.settle(game.activeColor(), now, game.isOver());
        return new Snapshot(GameService.toGameDto(id, game, activity), GameService.moveHistory(game),
                GameService.legalMoves(game), settings, revision, display, undoFrame);
    }

    private PositionDto takeBack() {
        var moves = game.getHistory();
        int keep = moves.size() - (game.activeColor() == settings.color() ? 2 : 1);
        if (clock != null || keep < 0) {
            throw new InvalidRequestException("Only a player's move in untimed practice can be taken back.");
        }
        // Replay also restores castling rights, en passant and draw counters.
        Game restored = Game.newGame();
        for (var move : moves.subList(0, keep)) GameService.playMove(restored, move);
        PositionDto intermediate = keep + 2 == moves.size() ? GameService.position(game, keep + 1) : null;
        game = restored;
        return intermediate;
    }
}
