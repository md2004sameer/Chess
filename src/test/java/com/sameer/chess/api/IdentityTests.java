package com.sameer.chess.api;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.crypto.password.Pbkdf2PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(properties = "chess.jdbc.url=false")
@AutoConfigureMockMvc
class IdentityTests {
    @TempDir static Path directory;
    @Autowired MockMvc mvc;
    @Autowired JsonMapper json;
    @Autowired AccountStore store;
    @Autowired AccountService accounts;
    @Autowired PasswordEncoder bcrypt;
    private static final String AUTH = "/api/v1/auth/";
    private static final String USERS = "/api/v1/users";
    private static final String ME = USERS + "/me";
    private static final String PASSWORD = "chess long password";
    private String address;

    @DynamicPropertySource static void config(DynamicPropertyRegistry props) {
        props.add("app.rooms.directory", directory::toString);
    }

    private MockHttpServletRequestBuilder body(MockHttpServletRequestBuilder request, Map<String, ?> fields) {
        return request.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(fields))
                .with(req -> { req.setRemoteAddr(address); return req; });
    }

    private String link(String email, String action) throws Exception {
        try (var files = Files.list(directory.resolve("outbox"))) {
            for (Path path : files.toList()) {
                String message = Files.readString(path);
                if (message.startsWith("To: " + email + "\n") && message.contains("#" + action + "=")) {
                    return message.split("#" + action + "=")[1].substring(0, 43);
                }
            }
        }
        throw new AssertionError("Missing mail");
    }

    private void verify(String email) throws Exception {
        String token = link(email, "verify");
        mvc.perform(body(post(AUTH+"verify-email"), Map.of("token", token))).andExpect(status().isNoContent());
        mvc.perform(body(post(AUTH+"verify-email"), Map.of("token", token))).andExpect(status().isBadRequest());
    }

    private JsonNode login(String id, String password) throws Exception {
        var result = mvc.perform(body(post(AUTH+"login"), Map.of("identifier", id, "password", password)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.accessToken").isNotEmpty())
                .andExpect(jsonPath("$.refreshToken").isNotEmpty()).andReturn();
        return json.readTree(result.getResponse().getContentAsString());
    }

    private JsonNode signup(String name) throws Exception {
        String email = name + "@example.org";
        mvc.perform(body(post(AUTH+"signup"), Map.of("username", name, "email", email, "password", PASSWORD)))
                .andExpect(status().isCreated());
        verify(email);
        return login(email.toUpperCase(), PASSWORD);
    }

    private String bearer(JsonNode tokens) { return "Bearer " + tokens.get("accessToken").asString(); }

    @Test void legacyFileImportsOnceAndUpgradesOnLogin(@TempDir Path rooms) throws Exception {
        var legacy = new Pbkdf2PasswordEncoder("", 16, 600_000,
                Pbkdf2PasswordEncoder.SecretKeyFactoryAlgorithm.PBKDF2WithHmacSHA256);
        var files = Files.createDirectories(rooms.resolve("accounts"));
        Files.writeString(files.resolve("player-returning.hash"), legacy.encode(PASSWORD));
        var local = new AccountStore(Optional.empty(), rooms.toString());
        try {
            var tokens = new LoginTokens(local, "");
            var mail = new AccountMail(Optional.empty(), "http://localhost", "test@example.org", rooms.toString());
            var service = new AccountService(local, tokens, mail, bcrypt);
            var login = service.login("Returning", PASSWORD);
            var player = tokens.resolve(login.pair().accessToken(), null);
            assertEquals("returning", player.username());
            String hash = local.tx(db -> AccountStore.one(db,
                    "SELECT password_hash FROM chess_accounts WHERE username=? AND private_profile",
                    row -> row.getString(1), player.username()));
            assertTrue(bcrypt.matches(PASSWORD, hash));
            service.delete(player, PASSWORD);
        } finally {
            local.close();
        }
        var restarted = new AccountStore(Optional.empty(), rooms.toString());
        try {
            long count = restarted.tx(db -> AccountStore.one(db, "SELECT count(*) FROM chess_accounts", r -> r.getLong(1)));
            assertEquals(0, count);
        } finally {
            restarted.close();
        }
    }

    @Test void googleUsesStableSubjectAndDoesNotLinkByEmail() throws Exception {
        address = "192.0.2.58";
        signup("existing");
        var conflict = assertThrows(AccountProblem.class,
                () -> accounts.google("new-subject", "existing@example.org"));
        assertEquals("ACCOUNT_EXISTS", conflict.code());
        var first = accounts.google("new-subject", "google@example.org");
        var returning = accounts.google("new-subject", "renamed@example.org");
        for (var login : List.of(first, returning)) {
            mvc.perform(get(ME).header("Authorization", "Bearer " + login.pair().accessToken()))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.email").value("google@example.org"))
                    .andExpect(jsonPath("$.emailVerified").value(true));
        }
    }

    @Test void rotationReplayAndLogoutRevokeTheRightFamily() throws Exception {
        address = "192.0.2.51";
        var original = signup("player_one");
        var independent = login("PLAYER_ONE", PASSWORD);
        var refresh = Map.of("refreshToken", original.get("refreshToken").asString());
        var result = mvc.perform(body(post(AUTH+"refresh"), refresh)).andExpect(status().isOk()).andReturn();
        var next = json.readTree(result.getResponse().getContentAsString());
        assertNotEquals(bearer(original), bearer(next));
        mvc.perform(get(ME).header("Authorization", bearer(original))).andExpect(status().isUnauthorized());
        mvc.perform(get(ME).header("Authorization", bearer(next))).andExpect(status().isOk());
        mvc.perform(body(post(AUTH+"refresh"), refresh)).andExpect(status().isUnauthorized());
        mvc.perform(get(ME).header("Authorization", bearer(next))).andExpect(status().isUnauthorized());
        mvc.perform(post(AUTH+"logout").header("Authorization", bearer(independent))).andExpect(status().isNoContent());
        mvc.perform(get(ME).header("Authorization", bearer(independent))).andExpect(status().isUnauthorized());
        mvc.perform(body(post(AUTH+"refresh"), Map.of("refreshToken", independent.get("refreshToken").asString())))
                .andExpect(status().isUnauthorized());
    }

    @Test void verifiesEmailChangeResetsPasswordAndRejectsExpiredLinks() throws Exception {
        address = "192.0.2.52";
        String auth = bearer(signup("knight2"));
        String email = "newknight@example.org";
        mvc.perform(body(patch(ME+"/email").header("Authorization", auth), Map.of("newEmail", email, "currentPassword", PASSWORD)))
                .andExpect(status().isAccepted());
        mvc.perform(get(ME).header("Authorization", auth)).andExpect(jsonPath("$.email").value("knight2@example.org"));
        verify(email);
        mvc.perform(get(ME).header("Authorization", auth)).andExpect(status().isUnauthorized());
        String old = bearer(login(email, PASSWORD));
        mvc.perform(body(post(AUTH+"forgot-password"), Map.of("email", email))).andExpect(status().isAccepted());
        var reset = Map.of("token", link(email, "reset"), "newPassword", PASSWORD + " changed");
        mvc.perform(body(post(AUTH+"reset-password"), reset)).andExpect(status().isNoContent());
        mvc.perform(body(post(AUTH+"reset-password"), reset)).andExpect(status().isBadRequest());
        mvc.perform(get(ME).header("Authorization", old)).andExpect(status().isUnauthorized());
        String changed = bearer(login("knight2", PASSWORD+" changed"));
        mvc.perform(body(patch(ME+"/password").header("Authorization", changed),
                Map.of("currentPassword", PASSWORD+" changed", "newPassword", PASSWORD))).andExpect(status().isNoContent());
        mvc.perform(get(ME).header("Authorization", changed)).andExpect(status().isUnauthorized());
        mvc.perform(body(post(AUTH+"forgot-password"), Map.of("email", "nobody@example.org"))).andExpect(status().isAccepted());
    }

    @Test void expiredChallengeAndDuplicateEmailAreRejected() throws Exception {
        address = "192.0.2.54";
        String email = "expiry@example.org";
        mvc.perform(body(post(AUTH+"signup"), Map.of("username","expiry","email",email,"password",PASSWORD)))
                .andExpect(status().isCreated());
        mvc.perform(body(post(AUTH+"signup"), Map.of("username","other","email",email.toUpperCase(),"password",PASSWORD)))
                .andExpect(status().isConflict());
        store.tx(c -> AccountStore.update(c, "UPDATE chess_challenges SET expires=0 WHERE email=?", email));
        mvc.perform(body(post(AUTH+"verify-email"), Map.of("token",link(email,"verify")))).andExpect(status().isBadRequest());
        mvc.perform(body(post(AUTH+"login"), Map.of("username","expiry","password",PASSWORD))).andExpect(status().isForbidden());
    }

    @Test void publicProfilesSearchFollowsAvatarAndDeletion() throws Exception {
        address = "192.0.2.53";
        var alice = bearer(signup("alice_a"));
        var bob = bearer(signup("bob_a"));
        var details = Map.of("displayName","Alice","bio","Chess fan","location","Delhi",
                "links",List.of("https://example.org/chess"), "privateProfile",false);
        mvc.perform(body(put(ME).header("Authorization", alice), details)).andExpect(status().isOk())
                .andExpect(jsonPath("$.displayName").value("Alice"));
        mvc.perform(get(USERS+"/alice_a")).andExpect(jsonPath("$.email").doesNotExist())
                .andExpect(jsonPath("$.links[0]").value("https://example.org/chess"));
        mvc.perform(get(USERS+"?q=_a&size=1&page=1")).andExpect(jsonPath("$.items.length()").value(1));
        String follow = USERS+"/alice_a/follow";
        mvc.perform(post(follow).header("Authorization",alice)).andExpect(status().isBadRequest());
        for (int i=0; i<2; i++) mvc.perform(post(follow).header("Authorization",bob)).andExpect(status().isNoContent());
        mvc.perform(get(ME).header("Authorization",alice)).andExpect(jsonPath("$.followersCount").value(1));
        mvc.perform(get(ME).header("Authorization",bob)).andExpect(jsonPath("$.followingCount").value(1));
        mvc.perform(delete(follow).header("Authorization",bob)).andExpect(status().isNoContent());
        mvc.perform(get(ME).header("Authorization",bob)).andExpect(jsonPath("$.followingCount").value(0));
        var png = Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
        mvc.perform(multipart(HttpMethod.PATCH,ME+"/avatar").file(new MockMultipartFile("avatar",png))
                .header("Authorization",alice)).andExpect(status().isOk()).andExpect(jsonPath("$.avatarUrl").isNotEmpty());
        mvc.perform(get(USERS+"/alice_a/avatar")).andExpect(content().contentType("image/png"));
        mvc.perform(multipart(HttpMethod.PATCH,ME+"/avatar").file(new MockMultipartFile("avatar", "<svg/>".getBytes()))
                .header("Authorization",alice)).andExpect(status().isBadRequest());
        mvc.perform(body(put(ME).header("Authorization",alice), Map.of("privateProfile",true))).andExpect(status().isOk());
        mvc.perform(get(USERS+"/alice_a")).andExpect(status().isNotFound());
        mvc.perform(get(USERS+"/alice_a/avatar")).andExpect(status().isNotFound());
        mvc.perform(get(USERS+"?q=alice_a")).andExpect(jsonPath("$.total").value(0));
        mvc.perform(body(delete(ME).header("Authorization",alice),Map.of("currentPassword",PASSWORD))).andExpect(status().isNoContent());
        mvc.perform(get(ME).header("Authorization",alice)).andExpect(status().isUnauthorized());
    }
}
