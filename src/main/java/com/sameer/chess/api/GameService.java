package com.sameer.chess.api;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import com.sameer.chess.api.dto.GameActivity;
import com.sameer.chess.api.dto.GameDto;
import com.sameer.chess.api.dto.MoveDto;
import com.sameer.chess.api.dto.MoveRequest;
import com.sameer.chess.api.dto.PieceDto;
import com.sameer.chess.api.dto.PositionDto;
import com.sameer.chess.api.error.GameConflictException;
import com.sameer.chess.api.error.GameNotFoundException;
import com.sameer.chess.api.error.IllegalMoveException;
import com.sameer.chess.api.error.InvalidRequestException;
import com.sameer.chess.board.Board;
import com.sameer.chess.engine.AttackDetector;
import com.sameer.chess.game.Game;
import com.sameer.chess.game.MoveResult;
import com.sameer.chess.model.Color;
import com.sameer.chess.model.GameStatus;
import com.sameer.chess.model.Move;
import com.sameer.chess.model.Piece;
import com.sameer.chess.model.PieceType;
import com.sameer.chess.model.Position;

/** Caches private games and translates engine values into stable API DTOs. */
@Service
public final class GameService {
    private final ConcurrentMap<UUID, GameSession> games = new ConcurrentHashMap<>();

    private final GameOwner owner;

    private final GameArchive archive;

    GameService(GameOwner owner) { this(owner, null); }

    @org.springframework.beans.factory.annotation.Autowired
    GameService(GameOwner owner, GameArchive archive) {
        this.archive = archive;
        this.owner = owner;
    }

    public GameDto createGame() {
        UUID gameId;
        GameSession session = new GameSession(Game.newGame(), owner.current());
        do {
            gameId = UUID.randomUUID();
        } while (games.putIfAbsent(gameId, session) != null);
        synchronized (session) {
            persist(gameId, session, -1);
            return toGameDto(gameId, session.game, session.activity);
        }
    }

    // Looking at the home page should not extend a board's lifetime.
    RecentGame recent() {
        String account = owner.current();
        if (GameArchive.account(account) != null) {
            UUID id = archive.recent(account, "LOCAL");
            return id == null ? null : summary(id, findSession(id));
        }
        return games.entrySet().stream()
                .filter(entry -> entry.getValue().owner.equals(account))
                .sorted(java.util.Comparator.<java.util.Map.Entry<UUID, GameSession>>comparingLong(
                        entry -> entry.getValue().lastUsed).reversed())
                .map(entry -> summary(entry.getKey(), entry.getValue()))
                .filter(java.util.Objects::nonNull).findFirst().orElse(null);
    }

    private RecentGame summary(UUID id, GameSession session) {
        synchronized (session) {
            Game game = session.game;
            return game.isOver() ? null : new RecentGame(id, game.getHistory().size(),
                    game.activeColor().name(), null, toBoard(game.board()), session.activity);
        }
    }

    public record Snapshot(GameDto game, List<MoveDto> moves, List<MoveDto> legal) {}

    // Board, history and destinations must always describe the same position.
    public Snapshot snapshot(UUID gameId) {
        GameSession session = findSession(gameId);
        synchronized (session) {
            Game game = session.game;
            return new Snapshot(toGameDto(gameId, game, session.activity), moveHistory(game), legalMoves(game));
        }
    }

    public GameDto getGame(UUID gameId) {
        GameSession session = findSession(gameId);
        synchronized (session) {
            return toGameDto(gameId, session.game, session.activity);
        }
    }

    public List<MoveDto> getLegalMoves(UUID gameId) {
        GameSession session = findSession(gameId);
        synchronized (session) {
            return legalMoves(session.game);
        }
    }

    public GameDto playMove(UUID id, MoveRequest request) { return playMove(id, request, null); }
    public GameDto claimDraw(UUID id) { return claimDraw(id, null); }
    public GameDto resign(UUID id) { return resign(id, null); }

    GameDto playMove(UUID id, MoveRequest request, Long revision) {
        Move move = toMove(request);
        return mutate(id, revision, game -> playMove(game, move));
    }

    GameDto claimDraw(UUID id, Long revision) { return mutate(id, revision, GameService::claimDraw); }
    GameDto resign(UUID id, Long revision) { return mutate(id, revision, GameService::resign); }

    private GameDto mutate(UUID id, Long expected, java.util.function.Consumer<Game> action) {
        GameSession session = findSession(id);
        synchronized (session) {
            if (games.get(id) != session) throw new StalePosition();
            long previous = session.game.getHistory().size();
            if (expected != null && expected != previous) throw new StalePosition();
            action.accept(session.game);
            session.activity = session.activity.played(System.currentTimeMillis());
            persist(id, session, previous);
            return toGameDto(id, session.game, session.activity);
        }
    }

    private void persist(UUID id, GameSession session, long previous) {
        if (archive == null) return;
        try {
            archive.save(session.owner, SavedGame.capture(id, "LOCAL", session.game, session.activity,
                    previous + 1, null, "White", "Black", null, null, null), previous);
        } catch (RuntimeException error) {
            games.remove(id, session);
            throw error;
        }
    }

    public List<MoveDto> getMoveHistory(UUID gameId) {
        GameSession session = findSession(gameId);
        synchronized (session) {
            return moveHistory(session.game);
        }
    }

    public PositionDto getPosition(UUID gameId, int ply) {
        GameSession session = findSession(gameId);
        synchronized (session) {
            return position(session.game, ply);
        }
    }

    static PositionDto position(Game game, Integer ply) {
        if (ply == null || ply < 0 || ply > game.getSanHistory().size()) {
            throw new InvalidRequestException("Choose a position in the recorded game.");
        }
        var position = game.positionAfter(ply);
        List<PieceDto> captures = game.getCapturedPieces().subList(0, position.captureCount()).stream()
                .map(GameService::toPieceDto).toList();
        return new PositionDto(ply, position.activeColor().name(), position.status().name(),
                toBoard(position.board()), captures,
                checkers(position.board(), position.activeColor(), position.status()));
    }

    static void playMove(Game game, Move move) {
        if (game.isOver()) throw gameEnded(game);
        MoveResult result = game.play(move);
        if (!result.accepted()) throw new IllegalMoveException(result.message());
    }

    static void claimDraw(Game game) {
        if (game.isOver()) throw gameEnded(game);
        if (!game.claimDraw()) {
            throw new IllegalMoveException(
                    "A draw cannot be claimed under the fifty-move or threefold-repetition rules.");
        }
    }

    static void resign(Game game) {
        if (!game.resign()) throw gameEnded(game);
    }

    private static GameConflictException gameEnded(Game game) {
        return new GameConflictException("The game has ended with status " + game.status() + ".");
    }

    static List<MoveDto> legalMoves(Game game) {
        return game.legalMoves().stream().map(GameService::toMoveDto).toList();
    }

    static List<MoveDto> moveHistory(Game game) {
        return game.getHistory().stream().map(GameService::toMoveDto).toList();
    }

    @Scheduled(fixedDelay = 600000)
    void removeIdleGames() {
        long cutoff = System.nanoTime() - Duration.ofHours(24).toNanos();
        games.forEach((id, session) -> {
            if (session.lastUsed < cutoff) {
                games.computeIfPresent(id, (key, current) -> current.lastUsed < cutoff ? null : current);
            }
        });
    }

    private GameSession findSession(UUID gameId) {
        if (gameId == null) {
            throw new InvalidRequestException("A game UUID is required.");
        }
        GameSession session = games.compute(gameId, (id, existing) -> {
            if (existing == null) {
                if (archive == null) throw new GameNotFoundException(id);
                var restored = archive.restore(owner, id, "LOCAL");
                existing = new GameSession(restored.game().restore(), restored.owner());
                existing.activity = restored.game().activity();
            }
            if (!owner.owns(existing.owner)) throw new GameNotFoundException(gameId);
            if (existing.owner.startsWith("guest:") && GameArchive.expired(existing.activity)) return null;
            existing.lastUsed = System.nanoTime();
            return existing;
        });
        if (session == null) {
            throw new GameNotFoundException(gameId);
        }
        return session;
    }

    static Move toMove(MoveRequest request) {
        if (request == null) {
            throw new InvalidRequestException("A move request body is required.");
        }
        Position from = parsePosition(request.from(), "from");
        Position to = parsePosition(request.to(), "to");
        PieceType promotion = parsePromotion(request.promotion());
        return new Move(from, to, promotion);
    }

    private static Position parsePosition(String square, String field) {
        try {
            return Position.parse(square);
        } catch (IllegalArgumentException exception) {
            throw new InvalidRequestException(
                    "Field '" + field + "' must be an algebraic square from a1 through h8.");
        }
    }

    private static PieceType parsePromotion(String promotion) {
        if (promotion == null) return null;
        if (promotion.length() != 1) {
            throw new InvalidRequestException("Promotion must be one of q, r, b, or n.");
        }
        try {
            return PieceType.fromPromotionChar(promotion.charAt(0));
        } catch (IllegalArgumentException exception) {
            throw new InvalidRequestException("Promotion must be one of q, r, b, or n.");
        }
    }

    static GameDto toGameDto(UUID gameId, Game game, GameActivity activity) {
        Board board = game.board();
        return new GameDto(
                gameId.toString(),
                game.status().name(),
                game.activeColor().name(),
                toBoard(board),
                game.getHistory().size(),
                game.canClaimDraw(),
                game.getSanHistory(),
                game.getCapturedPieces().stream().map(GameService::toPieceDto).toList(),
                checkers(board, game.activeColor(), game.status()), activity);
    }

    private static List<String> checkers(Board board, Color defender, GameStatus status) {
        if (status != GameStatus.CHECK && status != GameStatus.CHECKMATE) return List.of();
        return new AttackDetector().checkingPieces(board, defender).stream().map(Position::toString).toList();
    }

    static List<List<PieceDto>> toBoard(Board board) {
        List<List<PieceDto>> rows = new ArrayList<>(8);
        for (int row = 0; row < 8; row++) {
            List<PieceDto> cells = new ArrayList<>(8);
            for (int col = 0; col < 8; col++) {
                Piece piece = board.getPiece(new Position(row, col));
                cells.add(piece == null ? null : toPieceDto(piece));
            }
            rows.add(cells);
        }
        return rows;
    }

    private static PieceDto toPieceDto(Piece piece) {
        return new PieceDto(
                piece.color().name(),
                piece.type().name(),
                String.valueOf(piece.displaySymbol()));
    }

    private static MoveDto toMoveDto(Move move) {
        String promotion = move.promotionType() == null
                ? null
                : String.valueOf(Character.toLowerCase(move.promotionType().symbol()));
        return new MoveDto(move.from().toString(), move.to().toString(), promotion);
    }

    private static final class GameSession {
        private final Game game;
        private final String owner;
        private volatile GameActivity activity = GameActivity.waiting();
        private volatile long lastUsed = System.nanoTime();

        private GameSession(Game game, String owner) {
            this.owner = owner;
            this.game = game;
        }
    }
}
