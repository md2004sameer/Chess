package com.sameer.chess.api;

import jakarta.servlet.http.HttpServletRequest;
import java.util.UUID;
import org.springframework.stereotype.Component;
import org.springframework.web.util.WebUtils;

/** Private boards belong to the account or to a guest session, never to a display name. */
@Component
final class GameOwner {
    private static final String GUEST = GameOwner.class.getName();
    private final HttpServletRequest request;

    GameOwner(HttpServletRequest request) {
        this.request = request;
    }

    String current() {
        var principal = request.getUserPrincipal();
        if (principal != null) return "account:" + request.getAttribute(LoginTokens.Player.class.getName());
        var session = request.getSession();
        synchronized (WebUtils.getSessionMutex(session)) {
            if (session.getAttribute(GUEST) == null) {
                session.setAttribute(GUEST, "guest:" + UUID.randomUUID());
            }
            return (String) session.getAttribute(GUEST);
        }
    }

    boolean owns(String owner) {
        var principal = request.getUserPrincipal();
        if (principal != null && owner.equals(current())) return true;
        // Signing in rotates the session ID but keeps the guest's existing boards available.
        var session = request.getSession(false);
        return session != null && owner.equals(session.getAttribute(GUEST));
    }
}
