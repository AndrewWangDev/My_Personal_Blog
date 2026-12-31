-- Rebuild settings to ensure legacy databases include updated_at matching schema.sql.
CREATE TABLE settings_with_updated_at (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO settings_with_updated_at (key, value)
SELECT key, value FROM settings;

DROP TABLE settings;
ALTER TABLE settings_with_updated_at RENAME TO settings;
