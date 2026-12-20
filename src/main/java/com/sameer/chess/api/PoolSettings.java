package com.sameer.chess.api;

import com.zaxxer.hikari.HikariConfig;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
record PoolSettings(@Value("${chess.pool.max:4}") int maximum,
                    @Value("${chess.pool.min:0}") int minimum,
                    @Value("${chess.pool.idle:60000}") long idle,
                    @Value("${chess.pool.timeout:8000}") long timeout) {
    static PoolSettings defaults() { return new PoolSettings(4, 0, 60000, 8000); }

    void apply(HikariConfig config) {
        if (minimum < 0 || maximum < 1 || minimum > maximum) throw new IllegalArgumentException("Invalid chess pool sizes");
        config.setMaximumPoolSize(maximum);
        config.setMinimumIdle(minimum);
        config.setIdleTimeout(idle);
        config.setConnectionTimeout(timeout);
    }
}
