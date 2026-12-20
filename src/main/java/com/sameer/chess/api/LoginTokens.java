package com.sameer.chess.api;

import static com.sameer.chess.api.AccountStore.*;

import jakarta.annotation.PreDestroy;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Duration;
import java.util.Base64;
import java.util.HexFormat;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import redis.clients.jedis.RedisClient;
import redis.clients.jedis.params.SetParams;
import redis.clients.jedis.exceptions.JedisException;

/** Only digests are persisted. One login family per device, with a fixed maximum lifetime. */
@Service
final class LoginTokens {
    static final String SESSION_KEY = LoginTokens.class.getName();
    private static final long ACCESS = Duration.ofMinutes(15).toMillis();
    private static final long REFRESH = Duration.ofDays(30).toMillis();
    private static final SecureRandom RANDOM = new SecureRandom();
    private final AccountStore store;
    private final RedisClient redis;

    LoginTokens(AccountStore store, @Value("${chess.redis.url:}") String redisUrl) {
        this.store = store;
        redis = redisUrl.isBlank() ? null : RedisClient.create(redisUrl);
    }

    String readiness() {
        if (redis == null) return "DISABLED";
        try {
            return "PONG".equals(redis.ping()) ? "UP" : "DOWN";
        } catch (JedisException ex) {
            return "DOWN";
        }
    }

    @PreDestroy void close() { if (redis != null) redis.close(); }

    record Player(String id, String username, String family) implements java.security.Principal {
        @Override public String getName() { return username; }
    }
    record Pair(String accessToken, String refreshToken, String tokenType, long expiresIn, long refreshExpiresAt) {}
    record Login(String family, Pair pair) {}
    private record Family(String id, long expires) {}

    static String secret() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    static String digest(String token) {
        if (token == null || token.length() != 43) throw AccountProblem.unauthorized();
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    Login issue(Connection db, String id) throws SQLException {
        String family = UUID.randomUUID().toString();
        long now = System.currentTimeMillis();
        Pair pair = new Pair(secret(), secret(), "Bearer", ACCESS / 1000, now + REFRESH);
        update(db, "INSERT INTO chess_logins(family,account_id,access_hash,refresh_hash,access_until,expires) VALUES (?,?,?,?,?,?)",
                family, id, digest(pair.accessToken()), digest(pair.refreshToken()), now + ACCESS, pair.refreshExpiresAt());
        return new Login(family, pair);
    }

    Pair refresh(String input) {
        String hash = digest(input);
        Pair result = store.tx(db -> {
            Family family = one(db, "SELECT family,expires FROM chess_logins WHERE refresh_hash=? FOR UPDATE",
                    row -> new Family(row.getString(1), row.getLong(2)), hash);
            long now = System.currentTimeMillis();
            if (family == null) {
                // A spent token was presented again. Commit revocation before returning 401.
                update(db, "DELETE FROM chess_logins WHERE family IN (SELECT family FROM chess_used_refresh WHERE digest=?)", hash);
                return null;
            }
            if (family.expires() <= now) return null;
            long until = Math.min(now + ACCESS, family.expires());
            var pair = new Pair(secret(), secret(), "Bearer", (until - now) / 1000, family.expires());
            update(db, "INSERT INTO chess_used_refresh(digest,family) VALUES (?,?)", hash, family.id());
            update(db, "UPDATE chess_logins SET access_hash=?,refresh_hash=?,access_until=? WHERE family=?",
                    digest(pair.accessToken()), digest(pair.refreshToken()), until, family.id());
            return pair;
        });
        if (result == null) throw AccountProblem.unauthorized();
        return result;
    }

    Player resolve(String bearer, String family) {
        if (bearer == null && family == null) return null;
        String key = bearer == null ? family : digest(bearer);
        if (bearer != null && redis != null) {
            try {
                if (redis.exists("chess:revoked:" + key)) return null;
            } catch (JedisException ex) {
                throw AccountProblem.unavailable();
            }
        }
        String condition = bearer == null ? "family=? AND expires>?" : "access_hash=? AND access_until>?";
        return store.tx(db -> one(db, "SELECT l.account_id,a.username,l.family FROM chess_logins l JOIN chess_accounts a ON a.account_id=l.account_id WHERE " + condition,
                r -> new Player(r.getString(1), r.getString(2), r.getString(3)), key, System.currentTimeMillis()));
    }

    void logout(Player player) {
        String hash = store.tx(db -> {
            String access = one(db, "SELECT access_hash FROM chess_logins WHERE family=? FOR UPDATE", r -> r.getString(1), player.family());
            update(db, "DELETE FROM chess_logins WHERE family=?", player.family());
            return access;
        });
        if (hash != null && redis != null) {
            try {
                redis.set("chess:revoked:" + hash, "1", SetParams.setParams().ex(ACCESS / 1000));
            } catch (JedisException error) {
                // SQL deletion already invalidated the entire family, even if Redis is offline.
                org.slf4j.LoggerFactory.getLogger(LoginTokens.class).warn("Redis unavailable during logout");
            }
        }
    }

    @Scheduled(fixedDelay = 3600000)
    void expire() {
        store.tx(db -> {
            update(db, "DELETE FROM chess_logins WHERE expires<=?", System.currentTimeMillis());
            return update(db, "DELETE FROM chess_challenges WHERE expires<=?", System.currentTimeMillis());
        });
    }
}
