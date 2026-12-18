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

    ComputerGameController(GameOwner owner) {
        this.owner = owner;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public ComputerGame.Snapshot create(@RequestBody ComputerGame.Settings settings) {
        var game = new ComputerGame(settings);
        games.put(game.id(), new Board(owner.current(), game));
        return game.update(null);
    }

    @GetMapping("/recent")
    RecentGame recent() {
        String account = owner.current();
        return games.values().stream()
                .filter(board -> board.owner().equals(account))
                .map(Board::game)
                .max(java.util.Comparator.comparingLong(ComputerGame::lastUsed))
                .map(ComputerGame::summary).orElse(null);
    }

    @GetMapping("/{id}")
    public ComputerGame.Snapshot read(@PathVariable("id") UUID id) {
        return find(id).update(null);
    }

    @PostMapping("/{id}")
    public ComputerGame.Snapshot play(@PathVariable("id") UUID id, @RequestBody ComputerGame.Action action) {
        return find(id).update(action);
    }

    @GetMapping("/{id}/positions/{ply}")
    public PositionDto position(@PathVariable("id") UUID id, @PathVariable("ply") int ply) {
        return find(id).position(ply);
    }

    private ComputerGame find(UUID id) {
        var board = games.get(id);
        if (board == null || !owner.owns(board.owner())) throw new GameNotFoundException(id);
        return board.game();
    }

    @Scheduled(fixedDelay = 600000)
    void removeIdleGames() {
        long cutoff = System.currentTimeMillis() - Duration.ofHours(24).toMillis();
        games.values().removeIf(board -> board.game().lastUsed() < cutoff);
    }
}
