package com.sameer.chess.api.dto;

/** Wall-clock play times in milliseconds. Reading or reviewing a game does not count as a move. */
public record GameActivity(long startedAt, long lastPlayedAt) {
    public static GameActivity waiting() {
        return new GameActivity(0, System.currentTimeMillis());
    }

    public GameActivity played(long now) {
        return new GameActivity(startedAt == 0 ? now : startedAt, now);
    }
}
