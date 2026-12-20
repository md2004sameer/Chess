package com.sameer.chess.api;

import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
final class HealthController {
    private final AccountStore database;
    private final LoginTokens tokens;

    HealthController(AccountStore database, LoginTokens tokens) {
        this.database = database;
        this.tokens = tokens;
    }

    @GetMapping({"/health/ready", "/ready"})
    org.springframework.http.ResponseEntity<Map<String, String>> ready() {
        boolean db = database.ready();
        String redis = tokens.readiness();
        boolean ready = db && !"DOWN".equals(redis);
        return org.springframework.http.ResponseEntity.status(ready ? 200 : 503)
                .body(Map.of("status", ready ? "UP" : "DOWN", "database", db ? "UP" : "DOWN", "redis", redis));
    }

    // A liveness probe must not wake an idle database on every poll.
    @GetMapping("/health")
    Map<String, String> health() {
        return Map.of("status", "UP");
    }
}
