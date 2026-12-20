package com.sameer.chess.api;

import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;

/** PostgreSQL in production. Embedded H2 uses the same account schema for local play. */
@Service
final class AccountStore {
    private final PostgresRooms postgres;
    private final HikariDataSource local;

    AccountStore(Optional<PostgresRooms> database, String rooms) throws IOException, SQLException {
        this(database, rooms, PoolSettings.defaults());
    }

    @org.springframework.beans.factory.annotation.Autowired
    AccountStore(Optional<PostgresRooms> database, @Value("${app.rooms.directory}") String rooms, PoolSettings settings)
            throws IOException, SQLException {
        postgres = database.orElse(null);
        if (postgres != null) {
            local = null;
            try (var c = postgres.connection(); var check = c.createStatement()) {
                check.execute("SELECT account_id FROM chess_accounts LIMIT 0");
            }
            return;
        }
        Path dir = Path.of(rooms).resolve("accounts").toAbsolutePath();
        Files.createDirectories(dir);
        var config = new HikariConfig();
        config.setJdbcUrl("jdbc:h2:file:" + dir.resolve("players") + ";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE");
        settings.apply(config);
        local = new HikariDataSource(config);
        try (var c = local.getConnection(); var st = c.createStatement()) {
            for (String script : List.of("002_accounts.sql", "003_identity.sql")) {
                String sql = new ClassPathResource("db/" + script).getContentAsString(StandardCharsets.UTF_8);
                // H2 requires a named unique constraint for a foreign key target.
                if (script.startsWith("002")) st.execute(sql);
                else {
                    st.execute("ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS account_id varchar(36)");
                    st.execute("ALTER TABLE chess_accounts ADD CONSTRAINT IF NOT EXISTS account_id_unique UNIQUE (account_id)");
                    for (String command : sql.split(";")) if (!command.isBlank()) st.execute(command);
                }
            }
            st.execute("CREATE TABLE IF NOT EXISTS chess_file_imports (username varchar(24) PRIMARY KEY)");
        }
        // H2 bootstraps the legacy account schema above. Later migrations are shared.
        Migrations.apply(local, "3");

        // A marker prevents deleted accounts from reappearing on the next restart.
        try (var files = Files.newDirectoryStream(dir, "player-*.hash")) {
            for (Path file : files) {
                String name = normalize(file.getFileName().toString().replaceFirst("^player-", "").replaceFirst("[.]hash$", ""));
                if (name == null) continue;
                tx(db -> {
                    if (one(db, "SELECT username FROM chess_file_imports WHERE username=?", r -> r.getString(1), name) == null) {
                        update(db, "INSERT INTO chess_accounts(username, account_id, password_hash, private_profile) VALUES (?,?,?,true)",
                                name, name, Files.readString(file));
                        update(db, "INSERT INTO chess_file_imports VALUES (?)", name);
                    }
                    return null;
                });
            }
        }
    }

    boolean ready() {
        try (var c = postgres == null ? local.getConnection() : postgres.connection()) {
            return c.isValid(2);
        } catch (SQLException e) {
            return false;
        }
    }

    @PreDestroy
    void close() {
        if (local != null) local.close();
    }

    static String normalize(String input) {
        if (input == null || !input.strip().matches("[a-zA-Z0-9_]{3,24}")) return null;
        return input.strip().toLowerCase(Locale.ROOT);
    }

    interface Work<T> { T run(Connection db) throws SQLException, IOException; }
    interface Row<T> { T map(ResultSet row) throws SQLException; }

    <T> T tx(Work<T> work) {
        try (var c = postgres == null ? local.getConnection() : postgres.connection()) {
            c.setAutoCommit(false);
            try {
                T result = work.run(c);
                c.commit();
                return result;
            } catch (SQLException | IOException | RuntimeException e) {
                c.rollback();
                throw e;
            }
        } catch (SQLException | IOException e) {
            if (e instanceof SQLException sql && "23505".equals(sql.getSQLState())) throw AccountProblem.conflict();
            LoggerFactory.getLogger(AccountStore.class).error("Account store operation failed ({})", e instanceof SQLException sql ? sql.getSQLState() : e.getClass().getSimpleName());
            throw AccountProblem.unavailable();
        }
    }

    private static PreparedStatement prepare(Connection c, String sql, Object... args) throws SQLException {
        var statement = c.prepareStatement(sql);
        for (int i = 0; i < args.length; i++) statement.setObject(i + 1, args[i]);
        return statement;
    }

    static int update(Connection c, String sql, Object... args) throws SQLException {
        try (var statement = prepare(c, sql, args)) {
            return statement.executeUpdate();
        }
    }

    static <T> List<T> list(Connection c, String sql, Row<T> mapper, Object... args) throws SQLException {
        try (var statement = prepare(c, sql, args); var rows = statement.executeQuery()) {
            List<T> values = new ArrayList<>();
            while (rows.next()) values.add(mapper.map(rows));
            return values;
        }
    }

    static <T> T one(Connection c, String sql, Row<T> mapper, Object... args) throws SQLException {
        List<T> values = list(c, sql, mapper, args);
        return values.isEmpty() ? null : values.getFirst();
    }
}
