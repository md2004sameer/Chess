package com.sameer.chess.api;

import com.sameer.chess.model.Color;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import com.sameer.chess.api.dto.PositionDto;
import com.sameer.chess.api.error.GameNotFoundException;

@RestController
@RequestMapping("/api/computer")
public final class ComputerGameController {
    private record Board(String owner, String player, ComputerGame game) {
        static Board restore(String owner, SavedGame saved) {
            String player = saved.color() == Color.WHITE ? saved.white() : saved.black();
            return new Board(owner, player, new ComputerGame(saved));
        }
    }
    private final GameOwner owner;
    private final ConcurrentHashMap<UUID, Board> games = new ConcurrentHashMap<>();

    private final GameArchive archive;

    ComputerGameController(GameOwner owner) { this(owner, null); }

    @org.springframework.beans.factory.annotation.Autowired
    ComputerGameController(GameOwner owner, GameArchive archive) {
        this.archive = archive;
        this.owner = owner;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public ComputerGame.Snapshot create(@RequestBody ComputerGame.Settings settings) {
        var game = new ComputerGame(settings);
        String key = owner.current();
        var board = new Board(key, owner.username(), game);
        if (archive != null) archive.save(key, game.save(board.player()), -1);
        games.put(game.id(), board);
        return game.update(null);
    }

    @GetMapping("/recent")
    RecentGame recent() {
        String account = owner.current();
        if (GameArchive.account(account) != null) {
            while (true) {
                UUID id = archive.recent(account, "COMPUTER");
                if (id == null) return null;
                var board = find(id);
                update(board, null);
                var summary = board.game().summary();
                if (summary != null) return summary;
            }
        }
        return games.values().stream()
                .filter(board -> board.owner().equals(account))
                .map(Board::game)
                .sorted(java.util.Comparator.comparingLong(ComputerGame::lastUsed).reversed())
                .map(ComputerGame::summary).filter(java.util.Objects::nonNull).findFirst().orElse(null);
    }

    @GetMapping("/{id}")
    public ComputerGame.Snapshot read(@PathVariable("id") UUID id) {
        return update(find(id), null);
    }

    @PostMapping("/{id}")
    public ComputerGame.Snapshot play(@PathVariable("id") UUID id, @RequestBody ComputerGame.Action action) {
        return update(find(id), action);
    }

    private ComputerGame.Snapshot update(Board board, ComputerGame.Action action) {
        ComputerGame game = board.game();
        synchronized (game) {
            if (games.get(game.id()) != board) throw new StalePosition();
            long previous = game.revision();
            var result = game.update(action);
            if (previous != game.revision() && archive != null) {
                try {
                    archive.save(board.owner(), game.save(board.player()), previous);
                } catch (RuntimeException error) {
                    games.remove(game.id(), board);
                    throw error;
                }
            }
            return result;
        }
    }

    @GetMapping("/{id}/positions/{ply}")
    public PositionDto position(@PathVariable("id") UUID id, @PathVariable("ply") int ply) {
        return find(id).game().position(ply);
    }

    private Board find(UUID id) {
        var board = games.computeIfAbsent(id, key -> {
            if (archive == null) throw new GameNotFoundException(id);
            var restored = archive.restore(owner, id, "COMPUTER");
            return Board.restore(restored.owner(), restored.game());
        });
        if (!owner.owns(board.owner())) throw new GameNotFoundException(id);
        if (board.owner().startsWith("guest:") && board.game().expired()) {
            games.remove(id, board);
            throw new GameNotFoundException(id);
        }
        return board;
    }

    void settle(String account, UUID id) {
        var board = games.computeIfAbsent(id, key -> Board.restore("account:" + account,
                archive.load(account, id, "COMPUTER")));
        update(board, null);
    }

    @Scheduled(fixedDelay = 600000)
    void removeIdleGames() {
        long cutoff = System.currentTimeMillis() - Duration.ofHours(24).toMillis();
        games.values().removeIf(board -> board.game().lastUsed() < cutoff);
    }
}
