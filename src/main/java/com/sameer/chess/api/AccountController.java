package com.sameer.chess.api;

import com.sameer.chess.api.dto.ApiErrorDto;
import com.sameer.chess.api.error.InvalidRequestException;
import java.io.IOException;
import java.security.Principal;
import java.sql.SQLException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/auth")
final class AccountController {
    private static final Logger log = LoggerFactory.getLogger(AccountController.class);
    private final AccountStore accounts;
    private final PasswordEncoder passwords;

    AccountController(AccountStore accounts, PasswordEncoder passwords) {
        this.accounts = accounts;
        this.passwords = passwords;
    }

    record Session(String username, String csrfToken) {}
    record Registration(String username, String password) {}

    @GetMapping("/session")
    Session session(Principal principal, CsrfToken csrf) {
        return new Session(principal == null ? null : principal.getName(), csrf.getToken());
    }

    @PostMapping("/register")
    ResponseEntity<ApiErrorDto> register(@RequestBody Registration form) {
        String username = AccountStore.normalize(form.username());
        if (username == null) {
            throw new InvalidRequestException("Use 3–24 letters, numbers or underscores for your username.");
        }
        String password = form.password();
        if (password == null || password.isBlank() || password.length() < 15 || password.length() > 128) {
            throw new InvalidRequestException("Choose a password of 15–128 characters.");
        }
        try {
            if (!accounts.create(username, passwords.encode(password))) {
                return ResponseEntity.status(409).body(new ApiErrorDto("NAME_TAKEN", "That username is taken."));
            }
            return ResponseEntity.status(201).build();
        } catch (IOException | SQLException ex) {
            log.error("Could not create chess account", ex);
            return ResponseEntity.status(503).body(new ApiErrorDto("ACCOUNTS_UNAVAILABLE", "Accounts are temporarily unavailable."));
        }
    }
}
