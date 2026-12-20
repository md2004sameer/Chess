CREATE TABLE chess_guest_boards (
    game_id uuid PRIMARY KEY,
    owner_hash varchar(64) NOT NULL,
    mode varchar(12) NOT NULL,
    revision bigint NOT NULL,
    expires bigint NOT NULL,
    payload text NOT NULL
);
CREATE INDEX chess_guest_expiry ON chess_guest_boards(expires);
