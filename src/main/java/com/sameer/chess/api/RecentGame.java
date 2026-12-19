package com.sameer.chess.api;

import java.util.List;
import java.util.UUID;
import com.sameer.chess.api.dto.GameActivity;
import com.sameer.chess.api.dto.PieceDto;

record RecentGame(UUID id, int moves, String color, Integer level,
                  List<List<PieceDto>> board, GameActivity activity) {}
