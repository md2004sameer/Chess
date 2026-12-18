CREATE TABLE IF NOT EXISTS chess_accounts (
    username varchar(24) PRIMARY KEY,
    password_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
