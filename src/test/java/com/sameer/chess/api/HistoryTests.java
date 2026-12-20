package com.sameer.chess.api;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import java.nio.file.Path;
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
    @Autowired AccountService accounts;
    @Autowired MockMvc mvc;
    @Autowired JsonMapper json;
    @Autowired LoginTokens tokens;
    private static final String GAMES = "/api/v1/games";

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
