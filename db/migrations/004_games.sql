CREATE TABLE chess_games (
    account_id varchar(36) NOT NULL REFERENCES chess_accounts(account_id) ON DELETE CASCADE,
    game_id uuid NOT NULL,
    mode varchar(12) NOT NULL,
    revision bigint NOT NULL,
    played_at bigint NOT NULL,
    duration_ms bigint NOT NULL,
    outcome varchar(12) NOT NULL,
    opponent varchar(80) NOT NULL,
    opponent_id varchar(36) REFERENCES chess_accounts(account_id) ON DELETE SET NULL,
    opening varchar(80) NOT NULL,
    deadline bigint,
    payload text NOT NULL,
    PRIMARY KEY (account_id, game_id)
);
CREATE INDEX chess_games_recent ON chess_games(account_id, mode, outcome, played_at DESC);
CREATE INDEX chess_games_history ON chess_games(account_id, played_at DESC);
CREATE INDEX chess_games_opponent ON chess_games(account_id, opponent_id);
CREATE INDEX chess_games_due ON chess_games(deadline);
