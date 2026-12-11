ALTER TABLE complaints ADD COLUMN retention_until DATETIME;
CREATE INDEX IF NOT EXISTS idx_complaints_retention ON complaints(retention_until)
    WHERE details <> '' OR result IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_deleted_users_expiration ON deleted_users(expires_at);

-- Historical detached complaints have no reliable account deletion timestamp.
UPDATE complaints SET retention_until = datetime('now', '+30 days')
WHERE user_id IS NULL AND retention_until IS NULL AND (details <> '' OR result IS NOT NULL);

UPDATE comments SET content = '' WHERE user_id IS NULL AND is_deleted = 1 AND content <> '';

ALTER TABLE email_logs ADD COLUMN request_id TEXT;
ALTER TABLE email_logs ADD COLUMN request_lang TEXT;
ALTER TABLE email_logs ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'accepted';
ALTER TABLE email_logs ADD COLUMN lease_until INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_logs_request ON email_logs(request_id);
