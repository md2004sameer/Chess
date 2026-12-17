package com.sameer.chess.api;

import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/** Per-address budgets shared by REST games, WebSocket handshakes and room messages. */
@Component
final class TrafficLimits extends OncePerRequestFilter {
    private final Map<String, Usage> clients = new HashMap<>();
    private long window = System.nanoTime();
    @Value("${app.traffic.creations-per-minute:30}")
    private int creationsPerMinute = 30;

    private static final class Usage {
        int requests;
        int creations;
    }

    synchronized boolean allow(String address, boolean create) {
        long now = System.nanoTime();
        if (now - window >= TimeUnit.MINUTES.toNanos(1)) {
            clients.clear();
            window = now;
        }
        if (clients.size() >= 16384 && !clients.containsKey(address)) return false;
        Usage usage = clients.computeIfAbsent(address, key -> new Usage());
        if (usage.requests >= 600 || (create && usage.creations >= creationsPerMinute)) return false;
        usage.requests++;
        if (create) usage.creations++;
        return true;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws IOException, ServletException {
        String path = request.getServletPath();
        boolean create = (path.equals("/api/games") || path.equals("/api/computer")) && request.getMethod().equals("POST");
        if ((path.startsWith("/api/") || path.equals("/ws/chess")) && !allow(request.getRemoteAddr(), create)) {
            response.setStatus(429);
            response.setHeader("Retry-After", "60");
            response.setContentType("application/json");
            response.getWriter().write("""
                    {"code":"RATE_LIMIT","message":"Too many requests. Try again in a minute."}
                    """);
            return;
        }
        chain.doFilter(request, response);
    }
}
