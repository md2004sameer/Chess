package com.sameer.chess.api;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import com.sameer.chess.api.dto.GameActivity;
import com.sameer.chess.model.Color;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(properties={"chess.jdbc.url=false", "chess.pool.max=1"})
@AutoConfigureMockMvc
class HistoryTests {
    @TempDir static Path directory;
    @DynamicPropertySource static void configure(DynamicPropertyRegistry props) {
        props.add("app.rooms.directory", directory::toString);
    }
    @Autowired AccountStore store;
    @Autowired RoomStore rooms;
    @Autowired GameArchive archive;
    @Autowired GameHistory history;
    @Autowired org.springframework.security.crypto.password.PasswordEncoder passwords;
    @Autowired AccountService accounts;
    @Autowired MockMvc mvc;
    @Autowired JsonMapper json;
    @Autowired LoginTokens tokens;
    private static final String GAMES = "/api/v1/games";

    @Test void mailRunsAfterCommitAndRetriesWithoutHoldingTheOnlyConnection() throws Exception {
        var attempts = new java.util.concurrent.LinkedBlockingQueue<String>();
        var sender = new org.springframework.mail.javamail.JavaMailSenderImpl() {
            private int sent;
            @Override public void send(org.springframework.mail.SimpleMailMessage message) {
                String address = message.getTo()[0];
                String committed = store.tx(db -> AccountStore.one(db,
                        "SELECT email FROM chess_challenges WHERE email=?", r -> r.getString(1), address));
                attempts.add(committed);
                if (++sent == 1) throw new org.springframework.mail.MailSendException("Temporary error");
            }
        };
        var mail = new AccountMail(java.util.Optional.of(sender), "https://test.example", "from@example.org", directory.toString());
        try {
            var service = new AccountService(store, tokens, mail, passwords);
            service.signup("mailretry", "retry@example.org", "retry password");
            for (int i = 0; i < 2; i++) {
                assertEquals("retry@example.org", attempts.poll(5, java.util.concurrent.TimeUnit.SECONDS));
            }
        } finally {
            mail.close();
        }
    }

    private String token(String name) {
        return accounts.google(name, name + "@example.org").pair().accessToken();
    }

    private String create(String auth, String path) throws Exception {
        var response = mvc.perform(post(path).header("Authorization", auth).contentType("application/json")
                .content("{\"color\":\"WHITE\",\"level\":2,\"minutes\":0}"))
                .andExpect(status().isCreated()).andReturn().getResponse();
        return json.readTree(response.getContentAsString()).at(path.endsWith("computer") ? "/game/gameId" : "/gameId").asString();
    }

    @Test void latestActiveSurvivesNewerFinishedGamesAndStaleMoves() throws Exception {
        String raw = token("resume");
        String auth = "Bearer " + raw;
        String name = tokens.resolve(raw, null).username();
        mvc.perform(get("/health/ready")).andExpect(status().isOk()).andExpect(jsonPath("$.database").value("UP"));
        String local = create(auth, "/api/games");
        String newer = create(auth, "/api/games");
        mvc.perform(post("/api/games/" + newer + "/resign").header("Authorization", auth)
                .header("X-Game-Revision", "0")).andExpect(status().isOk());
        mvc.perform(get("/api/games/recent").header("Authorization", auth)).andExpect(jsonPath("$.id").value(local));
        String path = "/api/games/" + local + "/moves";
        mvc.perform(post(path).header("Authorization", auth).header("X-Game-Revision","0")
                .contentType("application/json").content("{\"from\":\"e2\",\"to\":\"e4\"}")).andExpect(status().isOk());
        mvc.perform(post(path).header("Authorization", auth).header("X-Game-Revision","0")
                .contentType("application/json").content("{\"from\":\"e7\",\"to\":\"e5\"}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("STALE_POSITION"));
        mvc.perform(post("/api/games/" + local + "/resign").header("Authorization", auth))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("STALE_POSITION"));
        String computer = create(auth, "/api/computer");
        String ended = create(auth, "/api/computer");
        mvc.perform(post("/api/computer/" + ended).header("Authorization", auth).contentType("application/json")
                .content("{\"type\":\"resign\",\"revision\":0}")).andExpect(status().isOk());
        String otherDevice = "Bearer " + token("resume");
        mvc.perform(get("/api/computer/recent").header("Authorization", otherDevice)).andExpect(jsonPath("$.id").value(computer));
        mvc.perform(get(GAMES + "/active").header("Authorization",otherDevice)).andExpect(jsonPath("$.total").value(2));
        mvc.perform(get(GAMES + "/history?mode=computer&result=loss&opponent=Stockfish 2").header("Authorization",auth))
                .andExpect(jsonPath("$.total").value(1));
        mvc.perform(get("/api/v1/users/" + name + "/stats")).andExpect(jsonPath("$.totalGames").value(2))
                .andExpect(jsonPath("$.scoredGames").value(1)).andExpect(jsonPath("$.losses").value(1));
        mvc.perform(get(GAMES + "/" + local + "/replay?ply=0").header("Authorization",auth))
                .andExpect(jsonPath("$.position.activeColor").value("WHITE")).andExpect(jsonPath("$.san[0]").value("e4"));
    }

    @Test void cleanupKeepsActiveAccountRoomsAndReplayOutlivesTheFinishedRoom() throws Exception {
        var player = tokens.resolve(token("retained"), null);
        UUID id = UUID.randomUUID();
        var snapshot = new RoomStore.Snapshot("white", "black", List.of(), false, null, null, null, null)
                .accounts(player.id(), null);
        rooms.save(id, snapshot);
        var future = java.time.Instant.now().plusSeconds(60);
        rooms.expire(future, Set.of());
        assertNotNull(rooms.load(id));
        rooms.save(id, snapshot.updateGame(List.of(), false, Color.BLACK, null));
        rooms.expire(future, Set.of());
        assertNull(rooms.load(id));
        assertEquals("WIN", archive.load(player.id(), id, "ONLINE").outcome());
    }

    @Test void statsUseActualSideAndSeparateLongestAndCurrentStreaks() {
        var player = tokens.resolve(token("scores"), null);
        var source = Pgn.parse("1. e4 c5 2. Nf3 *");
        long end = 10000;
        for (String score : List.of("1-0", "1-0", "0-1", "1/2-1/2", "1-0")) {
            end += 5000;
            var game = new SavedGame(UUID.randomUUID(), "COMPUTER", 3, source.moves(), source.san(),
                    score.equals("1/2-1/2") ? com.sameer.chess.model.GameStatus.DRAW_TIMEOUT
                            : com.sameer.chess.model.GameStatus.RESIGNED,
                    new GameActivity(end - 2000, end), Color.WHITE, player.username(), "Stockfish 1", score,
                    new ComputerGame.Settings(Color.WHITE, 1, 0), null);
            archive.save("account:" + player.id(), game, -1);
        }
        var stats = history.stats(player.username(), player, false);
        assertEquals(5, stats.totalGames());
        assertEquals(3, stats.wins());
        assertEquals(1, stats.draws());
        assertEquals(1, stats.losses());
        assertEquals(60.0, stats.winPercentage());
        assertEquals(1, stats.winningStreak());
        assertEquals(2, stats.longestWinningStreak());
        assertEquals(10000, stats.playingTimeMs());
        assertEquals(List.of(new GameHistory.Opening("Sicilian Defense", 5)), stats.mostPlayedOpenings());
        var clock = new RoomClock(3, 176000, 175000, 0);
        var timed = SavedGame.capture(UUID.randomUUID(), "COMPUTER", source.restore(),
                new GameActivity(100, 20000), 3, Color.WHITE, "White", "Black", null,
                new ComputerGame.Settings(Color.WHITE, 1, 3), clock);
        assertEquals(9000, timed.duration());
    }

    @Test void importExportFiltersAndPrivacy() throws Exception {
        String auth = "Bearer " + token("notation");
        String pgn = """
                [Date "2025.05.03"]
                [White "Alice"]
                [Black "Bob"]
                [Result "1-0"]

                1.e4 {start} e5 2. Nf3 (2. f4 exf4) Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O 1-0
                """;
        var result = mvc.perform(post(GAMES + "/import").header("Authorization",auth).contentType("text/plain")
                .content(pgn)).andExpect(status().isCreated()).andExpect(jsonPath("$.opening").value("Ruy Lopez"))
                .andReturn().getResponse();
        String path = GAMES + "/" + json.readTree(result.getContentAsString()).get("id").asString();
        mvc.perform(get(GAMES + "/history?from=2025-05-03&to=2025-05-03&mode=import").header("Authorization",auth))
                .andExpect(jsonPath("$.total").value(1));
        mvc.perform(get(GAMES + "/history?from=2025-05-04").header("Authorization",auth)).andExpect(jsonPath("$.total").value(0));
        String exported = mvc.perform(get(path + "/pgn").header("Authorization",auth)).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertEquals(Pgn.parse(pgn).moves(), Pgn.parse(exported).moves());
        mvc.perform(get(path + "/replay?ply=9").header("Authorization",auth)).andExpect(jsonPath("$.position.ply").value(9));
        mvc.perform(get(path + "/pgn").header("Authorization","Bearer " + token("outsider"))).andExpect(status().isNotFound());
        mvc.perform(get(GAMES + "/history")).andExpect(status().isUnauthorized());
        mvc.perform(post(GAMES + "/import").header("Authorization",auth).contentType("text/plain")
                .content("1. e5 *")).andExpect(status().isBadRequest());
    }
}
