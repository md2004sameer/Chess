package com.sameer.chess.api.dto;

import java.util.List;

/** Board position at the start of the game or after a recorded move. */
public record PositionDto(int ply, String activeColor, String status,
                          List<List<PieceDto>> board, List<PieceDto> capturedPieces, List<String> checkers) {}
