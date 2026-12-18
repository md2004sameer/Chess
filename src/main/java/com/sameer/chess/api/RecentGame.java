package com.sameer.chess.api;

import java.util.UUID;

record RecentGame(UUID id, int moves, String color, Integer level) {}
