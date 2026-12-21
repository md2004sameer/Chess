package com.sameer.chess.api;

import java.util.ArrayDeque;
import java.util.concurrent.CompletableFuture;
import org.slf4j.LoggerFactory;

/** One ordered writer per active room. The queue monitor never covers JDBC, disk or socket I/O. */
final class RoomTasks {
    private static final int MAX_COMMANDS = 64;
    private final ArrayDeque<Runnable> pending = new ArrayDeque<>();
    private boolean running;

    synchronized boolean idle() { return !running; }

    synchronized boolean offer(Runnable command) {
        if (pending.size() >= MAX_COMMANDS) return false;
        enqueue(command);
        return true;
    }

    // A disconnect must always be processed, even when the command queue is full.
    synchronized void enqueue(Runnable task) {
        pending.addLast(task);
        if (!running) {
            running = true;
            Thread.startVirtualThread(this::drain);
        }
    }

    void await(Runnable task) {
        var done = new CompletableFuture<Void>();
        if (!offer(() -> {
            try {
                task.run();
                done.complete(null);
            } catch (RuntimeException error) {
                done.completeExceptionally(error);
            }
        })) throw AccountProblem.unavailable();
        done.join();
    }

    private void drain() {
        while (true) {
            Runnable task;
            synchronized (this) {
                task = pending.pollFirst();
                if (task == null) {
                    running = false;
                    return;
                }
            }
            try {
                task.run();
            } catch (RuntimeException error) {
                LoggerFactory.getLogger(RoomTasks.class).error("Room operation failed", error);
            }
        }
    }
}
