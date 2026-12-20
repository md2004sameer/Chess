package com.sameer.chess.api;

import com.zaxxer.hikari.HikariDataSource;
import org.flywaydb.core.Flyway;

final class Migrations {
    private Migrations() {}

    static void apply(HikariDataSource pool, String baseline) {
        // Flyway may need a separate schema-history connection even with a one-slot runtime pool.
        Flyway.configure().dataSource(pool.getJdbcUrl(), pool.getUsername(), pool.getPassword())
                .locations("classpath:db")
                .sqlMigrationPrefix("").sqlMigrationSeparator("_")
                .baselineOnMigrate(true).baselineVersion(baseline)
                .cleanDisabled(true).load().migrate();
    }
}
