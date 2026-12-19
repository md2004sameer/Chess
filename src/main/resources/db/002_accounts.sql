CREATE TABLE IF NOT EXISTS chess_accounts (
    username varchar(24) PRIMARY KEY,
    password_hash text NOT NULL,
    created_at timestamp with time zone NOT NULL DEFAULT now()
);
