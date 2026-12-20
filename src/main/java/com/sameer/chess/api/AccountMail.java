package com.sameer.chess.api;

import jakarta.annotation.PreDestroy;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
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

    private final ScheduledThreadPoolExecutor workers = new ScheduledThreadPoolExecutor(2,
            Thread.ofPlatform().daemon().name("account-mail-", 0).factory());
    private final Semaphore capacity = new Semaphore(512);

    @PreDestroy void close() { workers.shutdownNow(); }

    // Keep raw verification links out of database rows and logs.
    final class Delivery {
        private final SimpleMailMessage message;
        private final long expires;

        Delivery(SimpleMailMessage message, long expires) {
            this.message = message;
            this.expires = expires;
        }

        void attempt(int number) {
            try {
                if (System.currentTimeMillis() < expires) sender.send(message);
            } catch (MailException failure) {
                if (number < 3 && !workers.isShutdown()) {
                    workers.schedule(() -> attempt(number + 1), 1L << (2 * number), TimeUnit.SECONDS);
                    return;
                }
                org.slf4j.LoggerFactory.getLogger(AccountMail.class).warn("Account mail retries exhausted");
            }
            capacity.release();
        }
    }

    // Called only after the challenge transaction has committed and released its connection.
    void dispatch(Delivery delivery) {
        if (delivery == null) return;
        if (sender == null) {
            try {
                Files.createDirectories(outbox);
                Files.writeString(Files.createTempFile(outbox, "mail-", ".txt"),
                        "To: " + delivery.message.getTo()[0] + "\n" + delivery.message.getText());
            } catch (IOException e) {
                throw AccountProblem.unavailable();
            }
            return;
        }
        if (!capacity.tryAcquire()) throw AccountProblem.unavailable();
        workers.execute(() -> delivery.attempt(0));
    }

    Delivery prepare(String address, String purpose, String token, long expires) {
        boolean reset = purpose.equals("reset");
        String title = reset ? "Reset your Square One password" : "Verify your Square One email";
        String body = title + " by opening this link before " + Instant.ofEpochMilli(expires) + ".\n\n"
                + origin + "/#" + (reset ? "reset" : "verify") + "=" + token
                + "\n\nIf you did not request this, ignore this message.";
        if (sender == null && !isLocal()) throw AccountProblem.unavailable();
        var message = new SimpleMailMessage();
        message.setFrom(from);
        message.setTo(address);
        message.setSubject(title);
        message.setText(body);
        return new Delivery(message, expires);
    }
}
