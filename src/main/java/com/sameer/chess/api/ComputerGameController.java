package com.sameer.chess.api;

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
    private record Board(String owner, ComputerGame game) {}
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
        if (archive != null) archive.save(key, game.save(owner.username()), -1);
        games.put(game.id(), new Board(key, game));
        return game.update(null);
    }

    @GetMapping("/recent")
    RecentGame recent() {
        String account = owner.current();
        if (GameArchive.account(account) != null) {
            while (true) {
                UUID id = archive.recent(account, "COMPUTER");
                if (id == null) return null;
                update(id, null);
                var summary = find(id).summary();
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
        return update(id, null);
    }

    @PostMapping("/{id}")
    public ComputerGame.Snapshot play(@PathVariable("id") UUID id, @RequestBody ComputerGame.Action action) {
        return update(id, action);
    }

    private ComputerGame.Snapshot update(UUID id, ComputerGame.Action action) {
        ComputerGame game = find(id);
        synchronized (game) {
            long previous = game.revision();
            var result = game.update(action);
            Board board = games.get(id);
            if (board != null && previous != game.revision() && archive != null) {
                try {
                    archive.save(board.owner(), game.save(owner.username()), previous);
                } catch (RuntimeException error) {
                    games.remove(id, board);
                    throw error;
                }
            }
            return result;
        }
    }

    @GetMapping("/{id}/positions/{ply}")
    public PositionDto position(@PathVariable("id") UUID id, @PathVariable("ply") int ply) {
        return find(id).position(ply);
    }

    private ComputerGame find(UUID id) {
        var board = games.computeIfAbsent(id, key -> {
            if (archive == null) throw new GameNotFoundException(id);
            var restored = archive.restore(owner, id, "COMPUTER");
            return new Board(restored.owner(), new ComputerGame(restored.game()));
        });
        if (board == null || !owner.owns(board.owner())) throw new GameNotFoundException(id);
        return board.game();
    }

    void settle(String account, UUID id) {
        var board = games.computeIfAbsent(id, key -> new Board("account:" + account,
                new ComputerGame(archive.load(account, id, "COMPUTER"))));
        ComputerGame game = board.game();
        synchronized (game) {
            long previous = game.revision();
            var result = game.update(null);
            if (game.revision() != previous) {
                var saved = archive.load(account, id, "COMPUTER");
                String player = saved.color() == com.sameer.chess.model.Color.WHITE ? saved.white() : saved.black();
                try {
                    archive.save(board.owner(), game.save(player), previous);
                } catch (RuntimeException error) {
                    games.remove(id, board);
                    throw error;
                }
            }
        }
    }

    @Scheduled(fixedDelay = 600000)
    void removeIdleGames() {
        long cutoff = System.currentTimeMillis() - Duration.ofHours(24).toMillis();
        games.values().removeIf(board -> board.game().lastUsed() < cutoff);
    }
}
