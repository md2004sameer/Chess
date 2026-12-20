package com.sameer.chess.api;

import static com.sameer.chess.api.AccountStore.*;
import static org.springframework.http.HttpStatus.*;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.sameer.chess.api.LoginTokens.Player;
import com.sameer.chess.api.error.InvalidRequestException;
import jakarta.servlet.ServletContext;
import java.net.URI;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import org.springframework.http.MediaType;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/v1/users")
final class ProfileController {
    private final AccountStore store;
    private final AccountService accounts;
    private final AvatarStorage avatars;
    private final String contextPath;

    ProfileController(AccountStore store, AccountService accounts, AvatarStorage avatars, ServletContext servlet) {
        this.store = store;
        this.accounts = accounts;
        this.avatars = avatars;
        this.contextPath = servlet.getContextPath();
    }

    record Details(String displayName, String bio, String location, List<String> links, boolean privateProfile) {}
    record Password(String currentPassword, String newPassword) {}
    record Email(String currentPassword, String newEmail) {}
    record Delete(String currentPassword) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Profile(String username, String displayName, String bio, String avatarUrl, String location,
                   List<String> links, boolean privateProfile, Instant createdAt, Instant updatedAt,
                   long followersCount, long followingCount, boolean following, String email, Boolean emailVerified) {}
    record Page(List<Profile> items, int page, int size, long total) {}

    private static final String SELECT = """
            SELECT a.*,
             (SELECT count(*) FROM chess_follows WHERE followed=a.account_id) AS followers_count,
             (SELECT count(*) FROM chess_follows WHERE follower=a.account_id) AS following_count,
             EXISTS(SELECT 1 FROM chess_follows WHERE follower=? AND followed=a.account_id) AS following
            FROM chess_accounts a WHERE
            """;
    private static final String PUBLIC = "NOT private_profile AND (verified OR email IS NULL)";

    private Profile map(ResultSet row, boolean owner) throws SQLException {
        String name = row.getString("username");
        String key = row.getString("avatar_key");
        String links = row.getString("links");
        String display = row.getString("display_name");
        return new Profile(name, display == null ? name : display, row.getString("bio"),
                key == null ? null : contextPath + "/api/v1/users/" + name + "/avatar?v=" + key,
                row.getString("location"), links.isEmpty() ? List.of() : Arrays.asList(links.split("\n")),
                row.getBoolean("private_profile"), row.getTimestamp("created_at").toInstant(),
                row.getTimestamp("updated_at").toInstant(), row.getLong("followers_count"),
                row.getLong("following_count"), row.getBoolean("following"),
                owner ? row.getString("email") : null, owner ? row.getBoolean("verified") : null);
    }

    private static String viewer(Player player) { return player == null ? "" : player.id(); }

    private Profile own(Connection db, Player player) throws SQLException {
        Profile profile = one(db, SELECT + "account_id=?", r -> map(r, true), player.id(), player.id());
        if (profile == null) throw AccountProblem.unauthorized();
        return profile;
    }

    @GetMapping("/me")
    Profile me(@AuthenticationPrincipal Player player) {
        return store.tx(db -> own(db, player));
    }

    @GetMapping("/{username}")
    Profile profile(@PathVariable("username") String username, @AuthenticationPrincipal Player player) {
        return store.tx(db -> {
            Profile profile = one(db, SELECT + "username=? AND (" + PUBLIC + " OR account_id=?)",
                    r -> map(r, false), viewer(player), normalize(username), viewer(player));
            if (profile == null) throw AccountProblem.missing();
            return profile;
        });
    }

    @GetMapping("")
    Page search(@RequestParam(name="q", defaultValue="") String query,
                @RequestParam(name="page", defaultValue="0") int page,
                @RequestParam(name="size", defaultValue="20") int size, @AuthenticationPrincipal Player player) {
        if (!query.matches("[A-Za-z0-9_]{0,24}") || page < 0 || size < 1 || size > 50) {
            throw new InvalidRequestException("Use a username, a non-negative page and a size from 1 to 50.");
        }
        String condition = PUBLIC + " AND username LIKE ? ESCAPE '!'";
        String pattern = "%" + query.toLowerCase(java.util.Locale.ROOT).replace("_", "!_") + "%";
        return store.tx(db -> {
            long total = one(db, "SELECT count(*) FROM chess_accounts WHERE " + condition, r -> r.getLong(1), pattern);
            var results = list(db, SELECT + condition + " ORDER BY username LIMIT ? OFFSET ?",
                    r -> map(r, false), viewer(player), pattern, size, (long) page * size);
            return new Page(results, page, size, total);
        });
    }

    @GetMapping(value="/search", params="q")
    Page searchByName(@RequestParam("q") String query,
                      @RequestParam(name="page", defaultValue="0") int page,
                      @RequestParam(name="size", defaultValue="20") int size, @AuthenticationPrincipal Player player) {
        return search(query, page, size, player);
    }

    private String field(String value, int max) {
        String text = value == null ? "" : value.strip();
        if (text.length() > max || text.indexOf(0) >= 0) throw new InvalidRequestException("Check profile field lengths.");
        return text;
    }

    private String link(String value) {
        try {
            URI url = URI.create(field(value, 500));
            if ("https".equalsIgnoreCase(url.getScheme()) && url.getHost() != null && url.getUserInfo() == null) return url.toString();
        } catch (IllegalArgumentException ignored) { }
        throw new InvalidRequestException("Use full HTTPS links.");
    }

    @PutMapping("/me")
    Profile edit(@AuthenticationPrincipal Player player, @RequestBody Details details) {
        List<String> links = details.links() == null ? List.of() : details.links();
        if (links.size() > 5) throw new InvalidRequestException("Add up to five links.");
        String name = field(details.displayName(), 60);
        return store.tx(db -> {
            update(db, """
                    UPDATE chess_accounts SET display_name=?,bio=?,location=?,links=?,private_profile=?,
                        updated_at=current_timestamp WHERE account_id=?
                    """, name.isEmpty() ? null : name, field(details.bio(), 500), field(details.location(), 80),
                    String.join("\n", links.stream().map(this::link).toList()), details.privateProfile(), player.id());
            return own(db, player);
        });
    }

    @PatchMapping(value="/me/avatar", consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    Profile avatar(@AuthenticationPrincipal Player player, @RequestParam("avatar") MultipartFile file) {
        String key = avatars.save(file);
        String previous;
        try {
            previous = store.tx(db -> {
                String old = one(db, "SELECT avatar_key FROM chess_accounts WHERE account_id=? FOR UPDATE",
                        r -> r.getString(1), player.id());
                if (update(db, "UPDATE chess_accounts SET avatar_key=?,updated_at=current_timestamp WHERE account_id=?",
                        key, player.id()) != 1) throw AccountProblem.unauthorized();
                return old;
            });
        } catch (RuntimeException e) {
            avatars.discard(key);
            throw e;
        }
        avatars.discard(previous);
        return me(player);
    }

    @GetMapping(value="/{username}/avatar", produces=MediaType.IMAGE_PNG_VALUE)
    byte[] avatar(@PathVariable("username") String username, @AuthenticationPrincipal Player player) {
        String key = store.tx(db -> one(db, "SELECT avatar_key FROM chess_accounts WHERE username=? AND (" + PUBLIC
                + " OR account_id=?)", r -> r.getString(1), normalize(username), viewer(player)));
        return avatars.read(key);
    }

    @PostMapping("/{username}/follow")
    @ResponseStatus(NO_CONTENT)
    void follow(@AuthenticationPrincipal Player player, @PathVariable("username") String username) {
        store.tx(db -> {
            String target = one(db, "SELECT account_id FROM chess_accounts WHERE username=? AND " + PUBLIC + " FOR UPDATE",
                    r -> r.getString(1), normalize(username));
            if (target == null) throw AccountProblem.missing();
            if (target.equals(player.id())) throw new InvalidRequestException("You cannot follow yourself.");
            return update(db, """
                    INSERT INTO chess_follows(follower,followed) SELECT ?,?
                    WHERE NOT EXISTS (SELECT 1 FROM chess_follows WHERE follower=? AND followed=?)
                    """, player.id(), target, player.id(), target);
        });
    }

    @DeleteMapping("/{username}/follow")
    @ResponseStatus(NO_CONTENT)
    void unfollow(@AuthenticationPrincipal Player player, @PathVariable("username") String username) {
        store.tx(db -> update(db, "DELETE FROM chess_follows WHERE follower=? AND followed IN "
                + "(SELECT account_id FROM chess_accounts WHERE username=?)", player.id(), normalize(username)));
    }

    @PatchMapping("/me/password")
    @ResponseStatus(NO_CONTENT)
    void password(@AuthenticationPrincipal Player player, @RequestBody Password form) {
        accounts.changePassword(player, form.currentPassword(), form.newPassword());
    }

    @PatchMapping("/me/email")
    @ResponseStatus(ACCEPTED)
    void email(@AuthenticationPrincipal Player player, @RequestBody Email form) {
        accounts.changeEmail(player, form.currentPassword(), form.newEmail());
    }

    @DeleteMapping("/me")
    @ResponseStatus(NO_CONTENT)
    void delete(@AuthenticationPrincipal Player player, @RequestBody Delete form) {
        avatars.discard(accounts.delete(player, form.currentPassword()));
    }
}
