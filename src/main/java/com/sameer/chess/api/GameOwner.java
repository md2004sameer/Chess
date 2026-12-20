package com.sameer.chess.api;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.Cookie;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.web.util.WebUtils;

/** Private boards belong to the account or to a guest session, never to a display name. */
@Component
final class GameOwner {
    private static final String GUEST = GameOwner.class.getName();
    private static final String COOKIE = "CHESSGUEST";
    private final HttpServletRequest request;
    private final HttpServletResponse response;

    GameOwner(HttpServletRequest request) { this(request, null); }

    @Autowired
    GameOwner(HttpServletRequest request, HttpServletResponse response) {
        this.response = response;
        this.request = request;
    }

    String username() {
        return request.getUserPrincipal() == null ? "Guest" : request.getUserPrincipal().getName();
    }

    static void guestCookie(HttpServletRequest request, HttpServletResponse response, String key) {
        Cookie cookie = new Cookie(COOKIE, key == null ? "" : key);
        cookie.setPath(request.getContextPath().isEmpty() ? "/" : request.getContextPath());
        cookie.setSecure(request.isSecure());
        cookie.setHttpOnly(true);
        cookie.setAttribute("SameSite", "Lax");
        if (key == null) cookie.setMaxAge(0);
        response.addCookie(cookie);
    }

    private String guest() {
        var session = request.getSession();
        synchronized (WebUtils.getSessionMutex(session)) {
            if (session.getAttribute(GUEST) == null) {
                var cookie = WebUtils.getCookie(request, COOKIE);
                String key = cookie == null ? null : cookie.getValue();
                if (key == null || !key.matches("[A-Za-z0-9_-]{43}")) {
                    key = LoginTokens.secret();
                    if (response != null) guestCookie(request, response, key);
                }
                session.setAttribute(GUEST, "guest:" + LoginTokens.digest(key));
            }
            return (String) session.getAttribute(GUEST);
        }
    }

    String current() {
        var principal = request.getUserPrincipal();
        if (principal != null) return "account:" + request.getAttribute(LoginTokens.Player.class.getName());
        return guest();
    }

    String guestKey() {
        var session = request.getSession(false);
        if (session != null && session.getAttribute(GUEST) != null) return (String) session.getAttribute(GUEST);
        return WebUtils.getCookie(request, COOKIE) == null ? null : guest();
    }

    boolean owns(String owner) {
        var principal = request.getUserPrincipal();
        if (principal != null && owner.equals(current())) return true;
        // Signing in rotates the session ID but keeps the guest's existing boards available.
        return owner.startsWith("guest:") && owner.equals(guestKey());
    }
}
