CREATE TABLE IF NOT EXISTS session_revocations (
    session_id TEXT PRIMARY KEY NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_revocations_expiration ON session_revocations(expires_at);
