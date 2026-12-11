CREATE TABLE listener (
  account TEXT PRIMARY KEY NOT NULL,
  cursor TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  forwarded INTEGER NOT NULL DEFAULT 0
);
