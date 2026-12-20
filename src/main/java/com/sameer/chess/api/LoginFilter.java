package com.sameer.chess.api;

import static com.sameer.chess.api.LoginTokens.*;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.List;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

final class LoginFilter extends OncePerRequestFilter {
    private final LoginTokens tokens;

    LoginFilter(LoginTokens tokens) { this.tokens = tokens; }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !request.getRequestURI().startsWith(request.getContextPath() + "/api/")
                && !request.getRequestURI().equals(request.getContextPath() + "/ws/chess");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String header = request.getHeader("Authorization");
        var session = request.getSession(false);
        String family = session == null ? null : (String) session.getAttribute(SESSION_KEY);
        Player player;
        try {
            if (header != null && !header.startsWith("Bearer ")) throw AccountProblem.unauthorized();
            player = tokens.resolve(header == null ? null : header.substring(7), family);
            if (player == null && header != null) throw AccountProblem.unauthorized();
        } catch (AccountProblem e) {
            SecurityConfiguration.reject(response, e.status().value(), e.code(), e.getMessage());
            return;
        }
        if (player != null) {
            var auth = UsernamePasswordAuthenticationToken.authenticated(player, null,
                    List.of(new SimpleGrantedAuthority("ROLE_PLAYER")));
            SecurityContextHolder.getContext().setAuthentication(auth);
            request.setAttribute(Player.class.getName(), player.id());
        } else if (family != null) {
            session.removeAttribute(SESSION_KEY);
        }
        chain.doFilter(request, response);
    }
}
