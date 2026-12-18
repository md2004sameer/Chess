package com.sameer.chess.api;

import java.io.IOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.Locale;
import java.util.Optional;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.authentication.InternalAuthenticationServiceException;
import org.springframework.security.core.userdetails.User;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.stereotype.Service;

@Service
final class AccountStore implements UserDetailsService {
    private final Optional<PostgresRooms> database;
    private final Path directory;

    AccountStore(Optional<PostgresRooms> database, @Value("${app.rooms.directory}") String rooms) {
        this.database = database;
        this.directory = Path.of(rooms).resolve("accounts");
    }

    static String normalize(String input) {
        if (input == null || !input.strip().matches("[a-zA-Z0-9_]{3,24}")) return null;
        return input.strip().toLowerCase(Locale.ROOT);
    }

    @Override
    public UserDetails loadUserByUsername(String input) {
        String username = normalize(input);
        try {
            String hash = username == null ? null : read(username);
            if (hash == null) throw new UsernameNotFoundException("Unknown player");
            return User.withUsername(username).password(hash).roles("PLAYER").build();
        } catch (IOException | SQLException ex) {
            throw new InternalAuthenticationServiceException("Account storage unavailable", ex);
        }
    }

    private String read(String username) throws IOException, SQLException {
        if (database.isEmpty()) {
            try {
                return Files.readString(file(username));
            } catch (NoSuchFileException ex) {
                return null;
            }
        }
        try (var connection = database.get().connection();
             var statement = connection.prepareStatement("SELECT password_hash FROM chess_accounts WHERE username = ?")) {
            statement.setString(1, username);
            try (var rows = statement.executeQuery()) {
                return rows.next() ? rows.getString(1) : null;
            }
        }
    }

    boolean create(String username, String hash) throws IOException, SQLException {
        if (database.isEmpty()) {
            return createFile(username, hash);
        }
        try (var connection = database.get().connection();
             var statement = connection.prepareStatement(
                     "INSERT INTO chess_accounts (username, password_hash) VALUES (?, ?) ON CONFLICT DO NOTHING")) {
            statement.setString(1, username);
            statement.setString(2, hash);
            return statement.executeUpdate() == 1;
        }
    }

    // Publish a complete, owner-only file on POSIX systems. Serialize local writes on this single instance.
    private synchronized boolean createFile(String username, String hash) throws IOException {
        Files.createDirectories(directory);
        Path temporary = Files.createTempFile(directory, ".signup-", ".tmp");
        try {
            Files.writeString(temporary, hash);
            Files.move(temporary, file(username));
            return true;
        } catch (FileAlreadyExistsException duplicate) {
            return false;
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    private Path file(String username) {
        if (!username.equals(normalize(username))) throw new IllegalArgumentException("Invalid username");
        return directory.resolve("player-" + username + ".hash");
    }
}
