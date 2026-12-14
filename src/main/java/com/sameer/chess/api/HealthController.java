package com.sameer.chess.api;

import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
final class HealthController {
    // A liveness probe must not wake an idle database on every poll.
    @GetMapping("/health")
    Map<String, String> health() {
        return Map.of("status", "UP");
    }
}
