package com.sameer.chess.api;

import com.sameer.chess.model.Color;

/** Milliseconds left at the start of a turn. A zero start means waiting or game over. */
record RoomClock(int minutes, long white, long black, long startedAt) {
    static RoomClock waiting(int minutes) {
        if (minutes == 0) return null;
        long budget = minutes * 60_000L;
        return new RoomClock(minutes, budget, budget, 0);
    }

    boolean expired() {
        return white == 0 || black == 0;
    }

    boolean due(Color active, long now) {
        return startedAt > 0 && now - startedAt >= (active == Color.WHITE ? white : black);
    }

    RoomClock start(long now) {
        return new RoomClock(minutes, white, black, now);
    }

    RoomClock settle(Color active, long now, boolean stop) {
        if (startedAt == 0) return this;
        long elapsed = Math.max(0, now - startedAt);
        long w = active == Color.WHITE ? Math.max(0, white - elapsed) : white;
        long b = active == Color.BLACK ? Math.max(0, black - elapsed) : black;
        return new RoomClock(minutes, w, b, stop || w == 0 || b == 0 ? 0 : now);
    }
}
