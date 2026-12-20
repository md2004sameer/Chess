package com.sameer.chess.api;

import static com.sameer.chess.api.AccountStore.*;
import static com.sameer.chess.api.LoginTokens.*;
import static org.springframework.http.HttpStatus.*;

import com.sameer.chess.api.error.InvalidRequestException;
import jakarta.mail.internet.AddressException;
import jakarta.mail.internet.InternetAddress;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Duration;
import java.util.Locale;
import java.util.UUID;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.crypto.password.Pbkdf2PasswordEncoder;
import org.springframework.stereotype.Service;

@Service
final class AccountService {
    private final AccountStore store;
    private final LoginTokens tokens;
    private final AccountMail mail;
    private final PasswordEncoder bcrypt;
    private final String dummy;
    private final PasswordEncoder legacy = new Pbkdf2PasswordEncoder("", 16, 600_000,
            Pbkdf2PasswordEncoder.SecretKeyFactoryAlgorithm.PBKDF2WithHmacSHA256);

    AccountService(AccountStore store, LoginTokens tokens, AccountMail mail, PasswordEncoder bcrypt) {
        this.store = store;
        this.tokens = tokens;
        this.mail = mail;
        this.bcrypt = bcrypt;
        this.dummy = bcrypt.encode(secret());
    }

    private record Account(String id, String hash, String email, boolean verified) {}
    private record Challenge(String id, String email, String purpose, long expires) {}

    private String email(String value) {
        String address = value == null ? "" : value.strip().toLowerCase(Locale.ROOT);
        if (address.length() <= 254 && address.matches("[a-z0-9._%+'-]+@[a-z0-9.-]+[.][a-z]{2,63}")) {
            try {
                new InternetAddress(address, true).validate();
                return address;
            } catch (AddressException ignored) { }
        }
        throw new InvalidRequestException("Enter a valid email address.");
    }

    private String hash(String password) {
        if (password == null || password.isBlank() || password.length() < 6 ||
                password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw new InvalidRequestException("Use at least 6 characters and at most 72 UTF-8 bytes.");
        }
        return bcrypt.encode(password);
    }

    private Account account(Connection c, String predicate, String key) throws SQLException {
        return one(c, "SELECT account_id,password_hash,email,verified FROM chess_accounts WHERE " + predicate + " FOR UPDATE",
                r -> new Account(r.getString(1), r.getString(2), r.getString(3), r.getBoolean(4)), key);
    }

    private void confirm(Account account, String password) {
        String encoded = account == null ? dummy : account.hash();
        boolean modern = encoded.startsWith("$2");
        if (password == null || password.length() > 128 ||
                (modern && password.getBytes(StandardCharsets.UTF_8).length > 72) ||
                !(modern ? bcrypt : legacy).matches(password, encoded) || account == null) {
            throw new AccountProblem(UNAUTHORIZED, "INVALID_LOGIN", "Incorrect username or password.");
        }
    }

    void signup(String input, String address, String password) {
        String username = normalize(input);
        if (username == null) throw new InvalidRequestException("Choose a different username using 3–24 letters, numbers or underscores.");
        String email = email(address);
        String encoded = hash(password);
        mail.dispatch(store.tx(db -> {
            String id = UUID.randomUUID().toString();
            update(db, "INSERT INTO chess_accounts(account_id,username,email,password_hash) VALUES (?,?,?,?)", id, username, email, encoded);
            return challenge(db, id, email, "verify");
        }));
    }

    Login login(String input, String password) {
        String identifier = input == null ? "" : input.strip().toLowerCase(Locale.ROOT);
        return store.tx(db -> {
            Account a = account(db, identifier.contains("@") ? "email=?" : "username=?", identifier);
            confirm(a, password);
            if (a.email() != null && !a.verified()) {
                throw new AccountProblem(FORBIDDEN, "VERIFY_EMAIL", "Verify your email before signing in.");
            }
            if (!a.hash().startsWith("$2") && password.getBytes(StandardCharsets.UTF_8).length <= 72) {
                update(db, "UPDATE chess_accounts SET password_hash=? WHERE account_id=?", bcrypt.encode(password), a.id());
            }
            return tokens.issue(db, a.id());
        });
    }

    Login google(String subject, String address) {
        String email = email(address);
        return store.tx(db -> {
            Account a = account(db, "google_subject=?", subject);
            if (a != null) return tokens.issue(db, a.id());
            // Never attach a new external identity to a password account by email alone.
            String id = UUID.randomUUID().toString();
            String username = "player_" + id.substring(0, 8);
            update(db, "INSERT INTO chess_accounts(account_id,username,email,password_hash,google_subject,verified) VALUES (?,?,?,?,?,true)",
                    id, username, email, bcrypt.encode(secret()), subject);
            return tokens.issue(db, id);
        });
    }

    private AccountMail.Delivery challenge(Connection db, String id, String email, String purpose) throws SQLException {
        String raw = secret();
        long expires = System.currentTimeMillis() + (purpose.equals("reset") ? Duration.ofMinutes(30) : Duration.ofHours(24)).toMillis();
        update(db, "DELETE FROM chess_challenges WHERE account_id=? AND purpose=?", id, purpose);
        update(db, "INSERT INTO chess_challenges(account_id,purpose,email,digest,expires) VALUES (?,?,?,?,?)",
                id, purpose, email, digest(raw), expires);
        return mail.prepare(email, purpose, raw, expires);
    }

    void requestLink(String input, boolean reset) {
        String email = email(input);
        mail.dispatch(store.tx(db -> {
            Account a = account(db, "email=?", email);
            if (a != null && a.verified() == reset) return challenge(db, a.id(), email, reset ? "reset" : "verify");
            return null;
        }));
    }

    private static void revoke(Connection db, String id) throws SQLException {
        update(db, "DELETE FROM chess_challenges WHERE account_id=?", id);
        update(db, "DELETE FROM chess_logins WHERE account_id=?", id);
    }

    void redeem(String raw, boolean reset, String password) {
        if (raw == null || raw.length() != 43) throw invalidLink();
        String digest = digest(raw);
        store.tx(db -> {
            String id = one(db, "SELECT account_id FROM chess_challenges WHERE digest=?", r -> r.getString(1), digest);
            if (id == null || account(db, "account_id=?", id) == null) throw invalidLink();
            Challenge link = one(db, "SELECT account_id,email,purpose,expires FROM chess_challenges WHERE digest=? FOR UPDATE",
                    r -> new Challenge(r.getString(1), r.getString(2), r.getString(3), r.getLong(4)), digest);
            if (link == null || link.expires() <= System.currentTimeMillis() || reset != link.purpose().equals("reset")) throw invalidLink();
            if (reset) {
                update(db, "UPDATE chess_accounts SET password_hash=?, updated_at=current_timestamp WHERE account_id=?", hash(password), id);
            } else {
                update(db, "UPDATE chess_accounts SET email=?,verified=true,updated_at=current_timestamp WHERE account_id=?", link.email(), id);
            }
            revoke(db, id);
            return null;
        });
    }

    private InvalidRequestException invalidLink() {
        return new InvalidRequestException("This link is invalid or expired. Request a new link.");
    }

    void changePassword(Player player, String current, String replacement) {
        store.tx(db -> {
            confirm(account(db, "account_id=?", player.id()), current);
            update(db, "UPDATE chess_accounts SET password_hash=?,updated_at=current_timestamp WHERE account_id=?", hash(replacement), player.id());
            revoke(db, player.id());
            return null;
        });
    }

    void changeEmail(Player player, String current, String address) {
        String target = email(address);
        mail.dispatch(store.tx(db -> {
            confirm(account(db, "account_id=?", player.id()), current);
            if (one(db, "SELECT 1 FROM chess_accounts WHERE email=?", r -> true, target) != null) throw AccountProblem.conflict();
            return challenge(db, player.id(), target, "change");
        }));
    }

    String delete(Player player, String current) {
        return store.tx(db -> {
            confirm(account(db, "account_id=?", player.id()), current);
            String key = one(db, "SELECT avatar_key FROM chess_accounts WHERE account_id=?", r -> r.getString(1), player.id());
            update(db, "DELETE FROM chess_accounts WHERE account_id=?", player.id());
            return key;
        });
    }
}
