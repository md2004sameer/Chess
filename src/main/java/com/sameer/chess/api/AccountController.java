package com.sameer.chess.api;

import static com.sameer.chess.api.LoginTokens.*;
import static org.springframework.http.HttpStatus.*;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.security.Principal;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.security.web.csrf.HttpSessionCsrfTokenRepository;
import org.springframework.web.bind.annotation.*;

@RestController
final class AccountController {
    private final AccountService accounts;
    private final LoginTokens tokens;
    private final boolean google;

    AccountController(AccountService accounts, LoginTokens tokens, ObjectProvider<ClientRegistrationRepository> clients) {
        this.accounts = accounts;
        this.tokens = tokens;
        this.google = clients.getIfAvailable() != null && clients.getObject().findByRegistrationId("google") != null;
    }

    record Session(String username, String csrfToken, boolean google) {}
    record Registration(String username, String email, String password) {}
    record Credentials(String identifier, String username, String email, String password) {}
    record Refresh(String refreshToken) {}
    record Address(String email) {}
    record Verify(String token) {}
    record Reset(String token, String newPassword) {}

    @GetMapping("/api/auth/session")
    Session session(Principal principal, CsrfToken csrf) {
        return new Session(principal == null ? null : principal.getName(), csrf.getToken(), google);
    }

    @PostMapping({"/api/auth/register", "/api/v1/auth/signup", "/api/v1/auth/register"})
    @ResponseStatus(CREATED)
    void register(@RequestBody Registration form) {
        accounts.signup(form.username(), form.email(), form.password());
    }

    @PostMapping("/api/v1/auth/login")
    Pair login(@RequestBody Credentials form) {
        String id = form.identifier() != null ? form.identifier() : form.username() != null ? form.username() : form.email();
        return accounts.login(id, form.password()).pair();
    }

    // Browser clients keep only the server-side family reference in their HttpOnly session.
    @PostMapping(value="/api/auth/login", consumes="application/x-www-form-urlencoded")
    @ResponseStatus(NO_CONTENT)
    void browserLogin(@RequestParam("username") String username, @RequestParam("password") String password,
                      HttpServletRequest request, HttpServletResponse response) {
        if (request.getQueryString() != null) throw new com.sameer.chess.api.error.InvalidRequestException("Use form data to sign in.");
        bind(request, response, accounts.login(username, password));
    }

    static void bind(HttpServletRequest request, HttpServletResponse response, Login login) {
        var session = request.getSession();
        request.changeSessionId();
        session.setAttribute(SESSION_KEY, login.family());
        new HttpSessionCsrfTokenRepository().saveToken(null, request, response);
    }

    @PostMapping("/api/v1/auth/refresh")
    Pair refresh(@RequestBody Refresh input) {
        return tokens.refresh(input.refreshToken());
    }

    @PostMapping({"/api/auth/logout", "/api/v1/auth/logout"})
    @ResponseStatus(NO_CONTENT)
    void logout(@AuthenticationPrincipal Player player, HttpServletRequest request, HttpServletResponse response) {
        if (player != null) tokens.logout(player);
        if (request.getHeader("Authorization") == null) {
            GameOwner.guestCookie(request, response, null);
            if (request.getSession(false) != null) request.getSession().invalidate();
        }
    }

    @PostMapping("/api/v1/auth/verify-email")
    @ResponseStatus(NO_CONTENT)
    void verify(@RequestBody Verify form) {
        accounts.redeem(form.token(), false, null);
    }

    @PostMapping("/api/v1/auth/resend-verification")
    @ResponseStatus(ACCEPTED)
    void resend(@RequestBody Address form) {
        accounts.requestLink(form.email(), false);
    }

    @PostMapping("/api/v1/auth/forgot-password")
    @ResponseStatus(ACCEPTED)
    void forgot(@RequestBody Address form) {
        accounts.requestLink(form.email(), true);
    }

    @PostMapping("/api/v1/auth/reset-password")
    @ResponseStatus(NO_CONTENT)
    void reset(@RequestBody Reset form) {
        accounts.redeem(form.token(), true, form.newPassword());
    }
}
