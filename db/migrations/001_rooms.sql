CREATE TABLE IF NOT EXISTS chess_rooms (
    id uuid PRIMARY KEY,
    snapshot jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chess_rooms_updated_at_idx ON chess_rooms (updated_at);
