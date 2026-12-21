package com.sameer.chess.api;

import com.sameer.chess.api.dto.GameActivity;
import com.sameer.chess.api.dto.MoveDto;
import com.sameer.chess.api.dto.MoveRequest;
import com.sameer.chess.game.Game;
import com.sameer.chess.model.Color;
import com.sameer.chess.model.GameStatus;
import java.util.List;
import java.util.UUID;

/** No session identifiers, credentials or private rejoin links belong in the archive. */
record SavedGame(UUID id, String mode, long revision, List<MoveDto> moves, List<String> san,
                 GameStatus status, GameActivity activity, Color color, String white, String black,
                 String result, ComputerGame.Settings settings, RoomClock clock) {
    static SavedGame capture(UUID id, String mode, Game game, GameActivity activity, long revision,
                             Color color, String white, String black, Color resigned,
                             ComputerGame.Settings settings, RoomClock clock) {
        Color loser = resigned == null ? game.activeColor() : resigned;
        String result = switch (game.status()) {
            case ACTIVE, CHECK -> "*";
            case TIMEOUT, RESIGNED, CHECKMATE -> loser == Color.WHITE ? "0-1" : "1-0";
            default -> "1/2-1/2";
        };
        return new SavedGame(id, mode, revision, GameService.moveHistory(game), game.getSanHistory(),
                game.status(), activity, color, white, black, result, settings, clock);
    }

    Game restore() {
        Game game = Game.newGame();
        for (MoveDto move : moves) {
            GameService.playMove(game, GameService.toMove(new MoveRequest(move.from(), move.to(), move.promotion())));
        }
        if (!game.isOver()) {
            switch (status) {
                case RESIGNED -> game.resign();
                case DRAW_THREEFOLD_REPETITION, DRAW_FIFTY_MOVE -> game.claimDraw();
                case TIMEOUT, DRAW_TIMEOUT -> game.timeout();
                default -> { }
            }
        }
        return game;
    }

    String outcome() {
        if (mode.equals("IMPORT")) return "IMPORTED";
        if (result.equals("*")) return "ACTIVE";
        if (result.equals("1/2-1/2")) return "DRAW";
        boolean whiteWon = result.equals("1-0");
        if (color == null) return whiteWon ? "WHITE_WIN" : "BLACK_WIN";
        return whiteWon == (color == Color.WHITE) ? "WIN" : "LOSS";
    }

    String opponent() {
        if (mode.equals("LOCAL")) return "Local";
        return color == Color.BLACK ? white : black;
    }

    long duration() {
        if (clock != null) {
            long initial = clock.minutes() * 60_000L;
            return Math.max(0, initial * 2 - clock.white() - clock.black());
        }
        return activity.startedAt() == 0 ? 0 : Math.max(0, activity.lastPlayedAt() - activity.startedAt());
    }

    Long deadline() {
        if (clock == null || clock.startedAt() == 0 || status.isTerminal()) return null;
        return clock.startedAt() + (moves.size() % 2 == 0 ? clock.white() : clock.black());
    }
}
