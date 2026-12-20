package com.sameer.chess.api;

import com.sameer.chess.api.error.ApiException;
import org.springframework.http.HttpStatus;

final class StalePosition extends ApiException {
    StalePosition() {
        super(HttpStatus.CONFLICT, "STALE_POSITION", "The position changed. Refresh the board before trying again.");
    }
}
