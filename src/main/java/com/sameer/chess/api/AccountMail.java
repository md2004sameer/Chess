package com.sameer.chess.api;

import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.mail.MailException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Service;
import java.util.Optional;

@Service
final class AccountMail {
    private final JavaMailSender sender;
    private final String origin;
    private final String from;
    private final Path outbox;

    AccountMail(Optional<JavaMailSender> sender, @Value("${chess.public.url:http://localhost:8080}") String origin,
                @Value("${chess.mail.from:no-reply@localhost}") String from,
                @Value("${app.rooms.directory}") String rooms) {
        this.sender = sender.orElse(null);
        this.origin = origin.replaceAll("/+$", "");
        this.from = from;
        this.outbox = Path.of(rooms).resolve("outbox");
        URI base = URI.create(this.origin);
        if (!base.isAbsolute() || base.getHost() == null || base.getFragment() != null || base.getQuery() != null ||
                (!"https".equals(base.getScheme()) && !("http".equals(base.getScheme()) && isLocal()))) {
            throw new IllegalArgumentException("Set CHESS_PUBLIC_URL to an HTTPS origin");
        }
    }

    private boolean isLocal() {
        String host = URI.create(origin).getHost();
        return "localhost".equals(host) || "127.0.0.1".equals(host);
    }

    void send(String address, String purpose, String token, long expires) {
        boolean reset = purpose.equals("reset");
        String title = reset ? "Reset your Square One password" : "Verify your Square One email";
        String body = title + " by opening this link before " + Instant.ofEpochMilli(expires) + ".\n\n"
                + origin + "/#" + (reset ? "reset" : "verify") + "=" + token
                + "\n\nIf you did not request this, ignore this message.";
        try {
            if (sender == null) {
                if (!isLocal()) throw AccountProblem.unavailable();
                Files.createDirectories(outbox);
                Files.writeString(Files.createTempFile(outbox, "mail-", ".txt"), "To: " + address + "\n" + body);
                return;
            }
            var message = new SimpleMailMessage();
            message.setFrom(from);
            message.setTo(address);
            message.setSubject(title);
            message.setText(body);
            sender.send(message);
        } catch (IOException | MailException e) {
            throw AccountProblem.unavailable();
        }
    }
}
