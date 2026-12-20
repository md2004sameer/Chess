package com.sameer.chess.api;

import java.util.List;
import java.util.Map;
import static java.util.Map.entry;

final class Openings {
    private Openings() {}
    private static final Map<String, String> LINES = Map.ofEntries(
            entry("e4", "King's Pawn"), entry("d4", "Queen's Pawn"),
            entry("c4", "English Opening"), entry("Nf3", "Réti Opening"),
            entry("f4", "Bird's Opening"), entry("b3", "Larsen's Opening"),
            entry("e4 c5", "Sicilian Defense"), entry("e4 e6", "French Defense"),
            entry("e4 c6", "Caro-Kann Defense"), entry("e4 d5", "Scandinavian Defense"),
            entry("e4 d6", "Pirc Defense"), entry("e4 Nf6", "Alekhine's Defense"),
            entry("e4 e5", "Open Game"), entry("e4 e5 f4", "King's Gambit"),
            entry("e4 e5 Nc3", "Vienna Game"), entry("e4 e5 Nf3 Nf6", "Petrov's Defense"),
            entry("e4 e5 Nf3 d6", "Philidor Defense"), entry("e4 e5 Nf3 Nc6 Bb5", "Ruy Lopez"),
            entry("e4 e5 Nf3 Nc6 Bc4", "Italian Game"), entry("e4 e5 Nf3 Nc6 d4", "Scotch Game"),
            entry("d4 d5 c4", "Queen's Gambit"), entry("d4 d5 c4 dxc4", "Queen's Gambit Accepted"),
            entry("d4 d5 c4 e6", "Queen's Gambit Declined"), entry("d4 d5 c4 c6", "Slav Defense"),
            entry("d4 d5 Bf4", "London System"), entry("d4 Nf6 Bf4", "London System"),
            entry("d4 Nf6 c4 e6 Nc3 Bb4", "Nimzo-Indian Defense"),
            entry("d4 Nf6 c4 g6 Nc3 Bg7 e4 d6", "King's Indian Defense"),
            entry("d4 f5", "Dutch Defense"));

    static String identify(List<String> moves) {
        for (int length = Math.min(moves.size(), 8); length > 0; length--) {
            String name = LINES.get(String.join(" ", moves.subList(0, length)));
            if (name != null) return name;
        }
        return "Other";
    }
}
