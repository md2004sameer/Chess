package com.sameer.chess.api;

import com.sameer.chess.api.LoginTokens.Player;
import com.sameer.chess.api.dto.MoveDto;
import com.sameer.chess.api.dto.PositionDto;
import com.sameer.chess.api.error.InvalidRequestException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
final class HistoryController {
    private final GameHistory history;
    private final GameArchive archive;

    HistoryController(GameHistory history, GameArchive archive) {
        this.history = history;
        this.archive = archive;
    }

    @GetMapping("/games/history")
    GameHistory.Page history(@AuthenticationPrincipal Player viewer,
            @RequestParam(name="opponent", defaultValue="") String opponent,
            @RequestParam(name="result", defaultValue="") String result,
            @RequestParam(name="mode", defaultValue="") String mode,
            @RequestParam(name="from", required=false) LocalDate from,
            @RequestParam(name="to", required=false) LocalDate to,
            @RequestParam(name="page", defaultValue="0") int page,
            @RequestParam(name="size", defaultValue="20") int size) {
        return history.page(viewer.id(), false, opponent, result, mode, from, to, page, size);
    }

    @GetMapping("/games/active")
    GameHistory.Page active(@AuthenticationPrincipal Player viewer,
            @RequestParam(name="mode", defaultValue="") String mode,
            @RequestParam(name="page", defaultValue="0") int page,
            @RequestParam(name="size", defaultValue="20") int size) {
        return history.page(viewer.id(), true, "", "", mode, null, null, page, size);
    }

    record Replay(GameHistory.Item game, List<String> san, List<MoveDto> moves, PositionDto position) {}

    @GetMapping("/games/{id}/replay")
    Replay replay(@AuthenticationPrincipal Player viewer, @PathVariable("id") UUID id,
                  @RequestParam(name="ply", required=false) Integer ply) {
        history.settle(viewer.id());
        var saved = archive.load(viewer.id(), id, null);
        var frame = GameService.position(saved.restore(), ply == null ? saved.moves().size() : ply);
        return new Replay(GameHistory.Item.of(saved), saved.san(), saved.moves(), frame);
    }

    @GetMapping(value="/games/{id}/pgn", produces="application/x-chess-pgn;charset=UTF-8")
    ResponseEntity<String> pgn(@AuthenticationPrincipal Player viewer, @PathVariable("id") UUID id) {
        history.settle(viewer.id());
        return ResponseEntity.ok().header("Content-Disposition", "attachment; filename=\"" + id + ".pgn\"")
                .body(Pgn.export(archive.load(viewer.id(), id, null)));
    }

    @PostMapping(value={"/games/import", "/games/pgn"}, consumes={"application/x-chess-pgn","text/plain"})
    @ResponseStatus(HttpStatus.CREATED)
    GameHistory.Item upload(@AuthenticationPrincipal Player viewer, jakarta.servlet.http.HttpServletRequest request)
            throws IOException {
        byte[] data = request.getInputStream().readNBytes(65537);
        if (data.length > 65536) throw new InvalidRequestException("PGN must fit in 64 KiB.");
        var saved = Pgn.parse(new String(data, StandardCharsets.UTF_8));
        archive.save("account:" + viewer.id(), saved, -1);
        return GameHistory.Item.of(saved);
    }

    @GetMapping("/users/{username}/stats")
    GameHistory.Stats stats(@AuthenticationPrincipal Player viewer, @PathVariable("username") String username) {
        return history.stats(username, viewer, false);
    }

    @GetMapping("/users/{username}/head-to-head")
    GameHistory.Stats versus(@AuthenticationPrincipal Player viewer, @PathVariable("username") String username) {
        return history.stats(username, viewer, true);
    }
}
