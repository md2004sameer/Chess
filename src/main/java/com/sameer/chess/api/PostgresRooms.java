package com.sameer.chess.api;

import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import java.io.IOException;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

@Component
@ConditionalOnProperty(name = "chess.jdbc.url")
final class PostgresRooms implements AutoCloseable {
    private final HikariDataSource pool;

    PostgresRooms(String url, String user, String password) throws SQLException {
        this(url, user, password, PoolSettings.defaults());
    }

    @org.springframework.beans.factory.annotation.Autowired
    PostgresRooms(@Value("${chess.jdbc.url}") String url, @Value("${chess.jdbc.user}") String user,
                  @Value("${chess.jdbc.password}") String password, PoolSettings settings) throws SQLException {
        var config = new HikariConfig();
        config.setJdbcUrl(url);
        config.setUsername(user);
        config.setPassword(password);
        settings.apply(config);
        config.addDataSourceProperty("socketTimeout", "8");
        pool = new HikariDataSource(config);
        // Existing manually provisioned schemas safely replay idempotent 001–003.
        try {
            Migrations.apply(pool, "0");
        } catch (RuntimeException e) {
            pool.close();
            throw e;
        }
        try (var connection = pool.getConnection(); var check = connection.createStatement()) {
            check.execute("SELECT id, snapshot, updated_at FROM chess_rooms LIMIT 0");
        } catch (SQLException ex) {
            pool.close();
            throw ex;
        }
    }

    java.sql.Connection connection() throws SQLException {
        return pool.getConnection();
    }

    String read(UUID id) throws IOException {
        try (var connection = pool.getConnection();
             var statement = connection.prepareStatement("SELECT snapshot FROM chess_rooms WHERE id = ?")) {
            statement.setObject(1, id);
            try (var rows = statement.executeQuery()) {
                return rows.next() ? rows.getString(1) : null;
            }
        } catch (SQLException ex) {
            throw new IOException("Room read failed", ex);
        }
    }

    void write(UUID id, String payload) throws IOException {
        try (var connection = pool.getConnection()) {
            write(connection, id, payload);
        } catch (SQLException ex) {
            throw new IOException("Room write failed", ex);
        }
    }

    void write(java.sql.Connection connection, UUID id, String payload) throws SQLException, IOException {
        try (var statement = connection.prepareStatement("""
                INSERT INTO chess_rooms (id, snapshot) VALUES (?, ?::jsonb)
                ON CONFLICT (id) DO UPDATE SET snapshot = EXCLUDED.snapshot, updated_at = now()
                WHERE (chess_rooms.snapshot->>'whiteSeatHash' IS NULL
                       OR chess_rooms.snapshot->>'whiteSeatHash' = EXCLUDED.snapshot->>'whiteSeatHash')
                  AND (chess_rooms.snapshot->>'blackSeatHash' IS NULL
                       OR chess_rooms.snapshot->>'blackSeatHash' = EXCLUDED.snapshot->>'blackSeatHash')
                """)) {
            statement.setObject(1, id);
            statement.setString(2, payload);
            if (statement.executeUpdate() != 1) throw new IOException("Room ownership changed");
        }
    }

    void expire(Instant cutoff, Set<UUID> retained) throws IOException {
        try (var connection = pool.getConnection(); var statement = connection.prepareStatement(
                "DELETE FROM chess_rooms WHERE updated_at < ? AND NOT (id = ANY (?))")) {
            statement.setTimestamp(1, Timestamp.from(cutoff));
            statement.setArray(2, connection.createArrayOf("uuid", retained.toArray()));
            statement.executeUpdate();
        } catch (SQLException ex) {
            throw new IOException("Room cleanup failed", ex);
        }
    }

    @Override
    public void close() {
        pool.close();
    }
}
