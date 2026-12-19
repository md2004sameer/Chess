ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS account_id varchar(36);
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS private_profile boolean NOT NULL DEFAULT false;
UPDATE chess_accounts SET account_id = username, private_profile=true WHERE account_id IS NULL;
ALTER TABLE chess_accounts ALTER COLUMN account_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS chess_account_id ON chess_accounts(account_id);
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS email varchar(254);
CREATE UNIQUE INDEX IF NOT EXISTS chess_email ON chess_accounts(email);
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false;
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS google_subject varchar(255);
CREATE UNIQUE INDEX IF NOT EXISTS chess_google_subject ON chess_accounts(google_subject);
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS display_name varchar(60);
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS bio varchar(500) NOT NULL DEFAULT '';
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS location varchar(80) NOT NULL DEFAULT '';
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS links text NOT NULL DEFAULT '';
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS avatar_key varchar(100);
ALTER TABLE chess_accounts ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone NOT NULL DEFAULT current_timestamp;
CREATE TABLE IF NOT EXISTS chess_follows (
    follower varchar(36) NOT NULL REFERENCES chess_accounts(account_id) ON DELETE CASCADE,
    followed varchar(36) NOT NULL REFERENCES chess_accounts(account_id) ON DELETE CASCADE,
    PRIMARY KEY (follower, followed),
    CHECK (follower <> followed)
);
CREATE INDEX IF NOT EXISTS chess_followed ON chess_follows(followed);
CREATE TABLE IF NOT EXISTS chess_challenges (
    account_id varchar(36) NOT NULL REFERENCES chess_accounts(account_id) ON DELETE CASCADE,
    purpose varchar(12) NOT NULL,
    email varchar(254) NOT NULL,
    digest varchar(64) NOT NULL UNIQUE,
    expires bigint NOT NULL,
    PRIMARY KEY (account_id, purpose)
);
CREATE TABLE IF NOT EXISTS chess_logins (
    family varchar(36) PRIMARY KEY,
    account_id varchar(36) NOT NULL REFERENCES chess_accounts(account_id) ON DELETE CASCADE,
    access_hash varchar(64) UNIQUE NOT NULL,
    refresh_hash varchar(64) UNIQUE NOT NULL,
    access_until bigint NOT NULL,
    expires bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS chess_login_account ON chess_logins(account_id);
CREATE TABLE IF NOT EXISTS chess_used_refresh (
    digest varchar(64) PRIMARY KEY,
    family varchar(36) NOT NULL REFERENCES chess_logins(family) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS chess_refresh_family ON chess_used_refresh(family);
