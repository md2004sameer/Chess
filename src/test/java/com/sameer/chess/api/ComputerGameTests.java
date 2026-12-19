package com.sameer.chess.api;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter;
import com.sameer.chess.api.ComputerGame.Action;
import com.sameer.chess.api.ComputerGame.Settings;
import com.sameer.chess.api.dto.MoveRequest;
import com.sameer.chess.api.error.IllegalMoveException;
import com.sameer.chess.api.error.InvalidRequestException;
import com.sameer.chess.model.Color;

class ComputerGameTests {
    @Test
    void bothSidesCanMoveResumeAndReviewWithoutCompilerParameterNames() throws Exception {
        var controller = new ComputerGameController(new GameOwner(new MockHttpServletRequest()));
        var mvc = MockMvcBuilders.standaloneSetup(controller).build();
        // Editor builds can omit the -parameters metadata supplied by Gradle.
        mvc.getDispatcherServlet().getWebApplicationContext()
                .getBean(RequestMappingHandlerAdapter.class).setParameterNameDiscoverer(null);
        var id = controller.create(new Settings(Color.WHITE, 2, 0)).game().gameId();
        String path = "/api/computer/{id}";
        mvc.perform(post(path, id).contentType(MediaType.APPLICATION_JSON).content("""
                {"type":"move","revision":0,"move":{"from":"e2","to":"e4"}}
                """)).andExpect(status().isOk()).andExpect(jsonPath("$.game.activeColor").value("BLACK"));
        mvc.perform(post(path, id).contentType(MediaType.APPLICATION_JSON).content("""
                {"type":"move","revision":1,"move":{"from":"e7","to":"e5"}}
                """)).andExpect(status().isOk()).andExpect(jsonPath("$.game.activeColor").value("WHITE"));
        mvc.perform(get(path, id)).andExpect(status().isOk()).andExpect(jsonPath("$.game.moveCount").value(2));
        mvc.perform(get(path + "/positions/{ply}", id, 1))
                .andExpect(status().isOk()).andExpect(jsonPath("$.activeColor").value("BLACK"));
    }

    private Action move(long revision, String from, String to) {
        return new Action("move", revision, new MoveRequest(from, to, null));
    }

    @Test
    void invalidSettingsAndMovesAreRejected() {
        assertThrows(InvalidRequestException.class, () -> new Settings(Color.WHITE, 6, 0));
        assertThrows(InvalidRequestException.class, () -> new Settings(Color.BLACK, 0, 5));
        assertThrows(InvalidRequestException.class, () -> new Settings(Color.WHITE, 1, -1));
        var match = new ComputerGame(new Settings(Color.BLACK, 1, 0));
        assertThrows(IllegalMoveException.class, () -> match.update(move(0, "a2", "a6")));
        assertEquals(0, match.update(null).revision());
    }

    @Test
    void undoRestoresTheHumanTurnAndRejectsStaleReplies() {
        var match = new ComputerGame(new Settings(Color.BLACK, 3, 0));
        match.update(move(0, "e2", "e4"));
        assertThrows(InvalidRequestException.class, () -> match.update(new Action("undo", 1L, null)));
        match.update(move(1, "d7", "d5"));
        assertEquals(1, match.update(move(2, "e4", "d5")).game().capturedPieces().size());
        var undo = match.update(new Action("undo", 3L, null));
        assertEquals("BLACK", undo.game().activeColor());
        assertEquals(List.of("e4"), undo.game().sanHistory());
        assertTrue(undo.game().capturedPieces().isEmpty());
        assertEquals(20, undo.legal().size());
        match.update(move(4, "e7", "e5"));
        var pending = match.update(new Action("undo", 5L, null));
        assertEquals(2, undo.undoFrame().ply());
        assertEquals("PAWN", undo.undoFrame().board().get(3).get(3).type());
        assertNull(pending.undoFrame());
        assertEquals(undo.game().board(), pending.game().board());
        assertEquals(undo.game().sanHistory(), pending.game().sanHistory());
        assertEquals(undo.game().activeColor(), pending.game().activeColor());
        assertEquals(undo.game().capturedPieces(), pending.game().capturedPieces());
        assertEquals(pending, match.update(move(5, "g1", "f3")));
    }

    @Test
    void firstMoveStartsClockAndLateMoveCannotBeatTimeout() {
        var match = new ComputerGame(new Settings(Color.WHITE, 4, 3));
        assertEquals(0, match.update(null, 1000).clock().startedAt());
        match.update(move(0, "e2", "e4"), 2000);
        assertThrows(InvalidRequestException.class, () -> match.update(new Action("undo", 1L, null), 2100));
        var reply = match.update(move(1, "c7", "c5"), 3000);
        assertEquals(2000, reply.game().activity().startedAt());
        assertEquals(3000, match.update(null, 5000).game().activity().lastPlayedAt());
        assertEquals(179000, reply.clock().black());
        assertEquals(170000, match.update(null, 13000).clock().white());
        var end = match.update(move(2, "g1", "f3"), 183000);
        assertEquals("TIMEOUT", end.game().status());
        assertEquals("WHITE", end.game().activeColor());
        assertEquals(0, end.clock().startedAt());
        assertEquals(2, end.game().moveCount());
        assertTrue(end.legal().isEmpty());
        assertEquals(end, match.update(null, 200000));
    }

    @Test
    void failedEngineFreezesOnlyItsOwnTimeUntilAReplyArrives() {
        var match = new ComputerGame(new Settings(Color.WHITE, 2, 3));
        Action pause = new Action("pause-engine", 1L, null);
        match.update(move(0, "e2", "e4"), 1000);
        var paused = match.update(pause, 2000);
        assertEquals(0, paused.clock().startedAt());
        assertEquals(179000, paused.clock().black());
        assertEquals(paused, match.update(null, 500000));
        assertEquals(paused, match.update(move(1, "e7", "e5"), 500001));
        var resumed = match.update(move(2, "e7", "e5"), 500002);
        assertEquals(500002, resumed.clock().startedAt());
        assertEquals(179000, resumed.clock().black());
        assertThrows(InvalidRequestException.class,
                () -> match.update(new Action("pause-engine", 3L, null), 500003));
    }

    @Test
    void mateStopsGameAndReviewStillWorks() {
        var match = new ComputerGame(new Settings(Color.WHITE, 2, 0));
        match.update(move(0, "f2", "f3"));
        match.update(move(1, "e7", "e5"));
        match.update(move(2, "g2", "g4"));
        var mate = match.update(move(3, "d8", "h4"));
        assertEquals("CHECKMATE", mate.game().status());
        assertEquals(mate, match.update(new Action("undo", 4L, null)));
        assertEquals(2, match.position(2).ply());
    }
}
