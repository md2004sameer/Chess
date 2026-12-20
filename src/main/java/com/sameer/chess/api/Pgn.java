package com.sameer.chess.api;

import com.sameer.chess.api.dto.GameActivity;
import com.sameer.chess.api.error.InvalidRequestException;
import com.sameer.chess.game.Game;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.HashMap;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

/** One standard starting position and one main line. Variations are not played. */
final class Pgn {
    private static final Pattern TAG = Pattern.compile("^\\[(\\w+)\\s+\"((?:[^\"\\\\]|\\\\.)*+)\"\\s*]$");
    private static final Set<String> RESULTS = Set.of("*", "1-0", "0-1", "1/2-1/2");
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("uuuu.MM.dd")
            .withResolverStyle(java.time.format.ResolverStyle.STRICT);
    private Pgn() {}

    static SavedGame parse(String input) {
        if (input == null || input.length() > 65536 || input.indexOf(0) >= 0) throw invalid();
        var tags = new HashMap<String, String>();
        var text = new StringBuilder();
        for (var line : input.replace("\uFEFF", "").lines().toList()) {
            String clean = line.strip();
            if (clean.isEmpty() || clean.startsWith("%")) continue;
            if (!clean.startsWith("[")) {
                text.append(clean).append('\n');
                continue;
            }
            var matcher = TAG.matcher(clean);
            if (!text.isEmpty() || !matcher.matches()) throw invalid();
            String value = matcher.group(2).replace("\\\"", "\"").replace("\\\\", "\\");
            if (tags.put(matcher.group(1), value) != null) throw invalid();
        }
        if (tags.containsKey("FEN") || "1".equals(tags.get("SetUp"))) {
            throw new InvalidRequestException("Import a game from the standard starting position.");
        }
        String white = tags.getOrDefault("White", "White"), black = tags.getOrDefault("Black", "Black");
        if (white.length() > 80 || black.length() > 80) throw invalid();
        var game = Game.newGame();
        int ply = 0;
        String result = null;
        for (String token : mainLine(text).split("\\s+")) {
            String san = token.replaceFirst("^\\d+\\.{1,3}", "").replaceFirst("[!?]+$", "");
            if (san.isBlank() || san.equals("...") || san.equals("e.p.")) continue;
            if (result != null) throw invalid();
            if (RESULTS.contains(san)) {
                result = san;
                continue;
            }
            if (++ply > 600 || san.length() > 12 || !game.playSan(san.replace('0', 'O'))) {
                throw new InvalidRequestException("Invalid or unsupported PGN move at ply " + ply + ".");
            }
            if ((san.endsWith("+") || san.endsWith("#")) && !game.getSanHistory().getLast().equals(san.replace('0','O'))) {
                throw invalid();
            }
        }
        if (ply == 0 || result != null && !result.equals(tags.getOrDefault("Result", result))) throw invalid();
        long date = System.currentTimeMillis();
        String tag = tags.get("Date");
        if (tag != null && !tag.contains("?")) {
            try {
                date = LocalDate.parse(tag, DATE).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli();
            } catch (java.time.DateTimeException ex) { throw invalid(); }
        }
        var saved = SavedGame.capture(UUID.randomUUID(), "IMPORT", game, new GameActivity(0, date),
                ply, null, white, black, null, null, null);
        if (result == null) result = tags.getOrDefault("Result", saved.result());
        if (!RESULTS.contains(result) || game.isOver() && !saved.result().equals(result)) throw invalid();
        return new SavedGame(saved.id(), saved.mode(), ply, saved.moves(), saved.san(), saved.status(),
                saved.activity(), null, white, black, result, null, null);
    }

    private static String mainLine(CharSequence text) {
        var line = new StringBuilder();
        int depth = 0;
        boolean brace = false, comment = false;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (comment) { if (c == '\n') comment = false; continue; }
            if (brace) { if (c == '}') brace = false; continue; }
            switch (c) {
                case '{' -> brace = true;
                case ';' -> comment = true;
                case '(' -> depth++;
                case ')' -> { if (--depth < 0) throw invalid(); }
                default -> { if (depth == 0) line.append(c); continue; }
            }
            line.append(' ');
        }
        if (brace || depth != 0) throw invalid();
        return line.toString().replaceAll("\\$[0-9]+", " ");
    }

    private static InvalidRequestException invalid() {
        return new InvalidRequestException("Use a single valid PGN game up to 64 KiB and 600 plies.");
    }

    static String export(SavedGame game) {
        String date = DATE.format(Instant.ofEpochMilli(game.activity().lastPlayedAt()).atZone(ZoneOffset.UTC));
        StringBuilder out = new StringBuilder("[Event \"Square One Chess\"]\n[Site \"?\"]\n");
        out.append("[Date \"").append(date).append("\"]\n[Round \"-\"]\n")
                .append("[White \"").append(escape(game.white())).append("\"]\n")
                .append("[Black \"").append(escape(game.black())).append("\"]\n")
                .append("[Result \"").append(game.result()).append("\"]\n\n");
        for (int i = 0; i < game.san().size(); i++) {
            if (i % 2 == 0) out.append(i / 2 + 1).append(". ");
            out.append(game.san().get(i)).append(' ');
        }
        return out.append(game.result()).append('\n').toString();
    }

    private static String escape(String name) {
        return name.replace("\\", "\\\\").replace("\"", "\\\"").replaceAll("\\p{Cntrl}", " ");
    }
}
