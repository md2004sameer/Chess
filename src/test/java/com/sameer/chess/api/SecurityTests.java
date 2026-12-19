package com.sameer.chess.api;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(properties = "chess.jdbc.url=false")
@AutoConfigureMockMvc
class SecurityTests {
    private static final String PASSWORD = "a long test password";
    private static final String TOKEN = "X-CSRF-TOKEN";
    private static final String SESSION = "/api/auth/session";
    private static final String COMPUTER = "{\"color\":\"WHITE\",\"level\":2,\"minutes\":0}";

    @TempDir static Path directory;
    @Autowired MockMvc mvc;
    @Autowired JsonMapper json;
    @Autowired AccountStore accounts;

    @DynamicPropertySource
    static void configure(DynamicPropertyRegistry properties) {
        properties.add("app.rooms.directory", directory::toString);
    }

    private String token(MockHttpSession session) throws Exception {
        var result = mvc.perform(get(SESSION).session(session))
                .andExpect(status().isOk()).andExpect(jsonPath("$.csrfToken").isNotEmpty())
                .andExpect(header().string("X-Frame-Options", "DENY")).andReturn();
        return json.readTree(result.getResponse().getContentAsString()).path("csrfToken").asString();
    }

    private MockHttpServletRequestBuilder register(MockHttpSession session, String name, String password) throws Exception {
        return post("/api/auth/register").session(session).header(TOKEN, token(session))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"" + name + "\",\"email\":\"" + name + "@example.org\",\"password\":\"" + password + "\"}");
    }

    private String storedHash(String username) {
        return accounts.tx(db -> AccountStore.one(db, "SELECT password_hash FROM chess_accounts WHERE username=?",
                r -> r.getString(1), username));
    }

    private void verify(String username) throws Exception {
        try (var messages = Files.list(directory.resolve("outbox"))) {
            for (var message : messages.toList()) {
                var content = Files.readString(message);
                if (content.startsWith("To: " + username + "@example.org")) {
                    String token = content.split("#verify=")[1].strip().substring(0, 43);
                    mvc.perform(post("/api/v1/auth/verify-email").contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(java.util.Map.of("token", token)))).andExpect(status().isNoContent());
                    return;
                }
            }
        }
        throw new AssertionError("Missing verification message");
    }

    private MockHttpServletRequestBuilder login(MockHttpSession session, String name, String password) throws Exception {
        return post("/api/auth/login").contentType(MediaType.APPLICATION_FORM_URLENCODED).session(session).header(TOKEN, token(session))
                .with(request -> {
                    request.setRequestedSessionId(session.getId());
                    request.setRequestedSessionIdValid(true);
                    return request;
                })
                .param("username", name).param("password", password);
    }

    @Test
    void rejectsMissingOrWrongSessionTokensBeforeMutations() throws Exception {
        var guest = new MockHttpSession();
        String otherToken = token(new MockHttpSession());
        for (String path : new String[]{"/api/auth/register", "/api/auth/login", "/api/auth/logout",
                "/api/games", "/api/computer"}) {
            mvc.perform(post(path).session(guest)).andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.code").value("CSRF_INVALID"));
        }
        mvc.perform(post("/api/games").session(guest).header(TOKEN, otherToken)).andExpect(status().isForbidden());
        mvc.perform(get("/api/games/recent").session(guest)).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/computer/recent").session(guest)).andExpect(status().isUnauthorized());
    }

    @Test
    void guestBoardsArePrivateEvenIfAnotherPlayerKnowsTheId() throws Exception {
        var guest = new MockHttpSession();
        var stranger = new MockHttpSession();
        var local = mvc.perform(post("/api/games").session(guest).header(TOKEN, token(guest)))
                .andExpect(status().isCreated()).andReturn().getResponse().getHeader("Location");
        mvc.perform(get(local + "/snapshot").session(stranger)).andExpect(status().isNotFound());
        mvc.perform(post(local + "/resign").session(stranger).header(TOKEN, token(stranger)))
                .andExpect(status().isNotFound());
        mvc.perform(get(local).session(guest)).andExpect(jsonPath("$.status").value("ACTIVE"));
        var computer = mvc.perform(post("/api/computer").session(guest).header(TOKEN, token(guest))
                        .contentType(MediaType.APPLICATION_JSON).content(COMPUTER))
                .andExpect(status().isCreated()).andReturn();
        String path = "/api/computer/" + json.readTree(computer.getResponse().getContentAsString()).at("/game/gameId").asString();
        mvc.perform(get(path).session(stranger)).andExpect(status().isNotFound());
        mvc.perform(post(path).session(stranger).header(TOKEN, token(stranger))
                .contentType(MediaType.APPLICATION_JSON).content("{\"type\":\"resign\",\"revision\":0}"))
                .andExpect(status().isNotFound());
        mvc.perform(get(path + "/positions/0").session(stranger)).andExpect(status().isNotFound());
        mvc.perform(get(path).session(guest)).andExpect(jsonPath("$.game.status").value("ACTIVE"));
    }

    @Test
    void registrationValidatesNamesAndStoresOnlySaltedHashes() throws Exception {
        var session = new MockHttpSession();
        mvc.perform(register(session, "../bad", PASSWORD)).andExpect(status().isBadRequest());
        mvc.perform(register(session, "knight", "tiny")).andExpect(status().isBadRequest());
        mvc.perform(register(session, "Knight", PASSWORD)).andExpect(status().isCreated());
        mvc.perform(register(session, "knight", PASSWORD)).andExpect(status().isConflict());
        mvc.perform(register(session, "rook", PASSWORD)).andExpect(status().isCreated());
        String hash = storedHash("knight");
        assertFalse(hash.contains(PASSWORD));
        assertTrue(hash.startsWith("$2"));
        assertNotEquals(hash, storedHash("rook"));
        mvc.perform(login(session, "Knight", "wrong")).andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_LOGIN"));
    }

    @Test
    void signInRotatesSessionAndTokenAndOnlyTheSameAccountCanResume() throws Exception {
        var session = new MockHttpSession();
        var guestGame = mvc.perform(post("/api/games").session(session).header(TOKEN, token(session)))
                .andReturn().getResponse().getHeader("Location");
        String oldId = session.getId();
        String oldToken = token(session);
        mvc.perform(register(session, "Bishop", PASSWORD)).andExpect(status().isCreated());
        mvc.perform(login(session, "BISHOP", PASSWORD)).andExpect(status().isForbidden());
        verify("bishop");
        mvc.perform(login(session, "BISHOP", PASSWORD)).andExpect(status().isNoContent());
        assertNotEquals(oldId, session.getId());
        mvc.perform(get(SESSION).session(session)).andExpect(jsonPath("$.username").value("bishop"));
        mvc.perform(get(guestGame).session(session)).andExpect(status().isOk());
        mvc.perform(post("/api/games").session(session).header(TOKEN, oldToken)).andExpect(status().isForbidden());
        String board = mvc.perform(post("/api/games").session(session).header(TOKEN, token(session)))
                .andExpect(status().isCreated()).andReturn().getResponse().getHeader("Location");
        mvc.perform(post("/api/auth/logout").session(session).header(TOKEN, token(session)))
                .andExpect(status().isNoContent());
        assertTrue(session.isInvalid());
        var other = new MockHttpSession();
        mvc.perform(register(other, "pawn", PASSWORD)).andExpect(status().isCreated());
        verify("pawn");
        mvc.perform(login(other, "pawn", PASSWORD)).andExpect(status().isNoContent());
        mvc.perform(get(board).session(other)).andExpect(status().isNotFound());
        var resumed = new MockHttpSession();
        mvc.perform(login(resumed, "bishop", PASSWORD)).andExpect(status().isNoContent());
        mvc.perform(get(board).session(resumed)).andExpect(status().isOk());
        mvc.perform(get("/api/games/recent").session(resumed)).andExpect(jsonPath("$.id").value(board.substring("/api/games/".length())));
        mvc.perform(get(guestGame).session(resumed)).andExpect(status().isNotFound());
    }

    @Test
    void loginAndRegistrationShareAnAddressBudget() throws Exception {
        var session = new MockHttpSession();
        String csrf = token(session);
        for (int i = 0; i < 16; i++) {
            var request = post(i == 15 ? "/api/auth/login" : "/api/auth/register")
                    .session(session).header(TOKEN, csrf).contentType(MediaType.APPLICATION_JSON).content("{}")
                    .with(req -> { req.setRemoteAddr("192.0.2.40"); return req; });
            mvc.perform(request).andExpect(i == 15 ? status().isTooManyRequests() : status().isBadRequest());
        }
    }
}
