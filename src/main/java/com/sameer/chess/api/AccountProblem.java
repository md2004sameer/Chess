package com.sameer.chess.api;

import com.sameer.chess.api.error.ApiException;
import org.springframework.http.HttpStatus;

final class AccountProblem extends ApiException {
    AccountProblem(HttpStatus status, String code, String message) {
        super(status, code, message);
    }

    static AccountProblem conflict() {
        return new AccountProblem(HttpStatus.CONFLICT, "ACCOUNT_EXISTS", "That username or email is already in use.");
    }

    static AccountProblem unavailable() {
        return new AccountProblem(HttpStatus.SERVICE_UNAVAILABLE, "ACCOUNTS_UNAVAILABLE", "Accounts are temporarily unavailable.");
    }

    static AccountProblem missing() {
        return new AccountProblem(HttpStatus.NOT_FOUND, "PROFILE_NOT_FOUND", "Player not found.");
    }

    static AccountProblem unauthorized() {
        return new AccountProblem(HttpStatus.UNAUTHORIZED, "INVALID_TOKEN", "Sign in again to continue.");
    }
}
