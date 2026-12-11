-- Copy rowid into the named key for legacy tables. Existing INTEGER PRIMARY KEY values are rowid aliases.
CREATE TABLE email_logs_with_id (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    domain TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    request_id TEXT,
    request_lang TEXT,
    delivery_status TEXT NOT NULL DEFAULT 'accepted',
    lease_until INTEGER
);

INSERT INTO email_logs_with_id (
    id, email, domain, created_at, request_id, request_lang, delivery_status, lease_until
)
SELECT rowid, email, domain, created_at, request_id, request_lang, delivery_status, lease_until
FROM email_logs;

-- Preserve the original AUTOINCREMENT high-water mark even if later rows were deleted.
INSERT INTO sqlite_sequence (name, seq)
SELECT 'email_logs_with_id', seq
FROM sqlite_sequence
WHERE name = 'email_logs'
  AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'email_logs_with_id');

UPDATE sqlite_sequence
SET seq = MAX(seq, COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'email_logs'), 0))
WHERE name = 'email_logs_with_id';

DROP TABLE email_logs;
ALTER TABLE email_logs_with_id RENAME TO email_logs;

CREATE UNIQUE INDEX idx_email_logs_request ON email_logs(request_id);
CREATE INDEX idx_email_logs_created_at ON email_logs(created_at);
CREATE INDEX idx_email_logs_email ON email_logs(email);
