-- Rebuild settings to ensure legacy databases include updated_at matching schema.sql.
CREATE TABLE settings_with_updated_at (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- SQLite resolves the unqualified updated_at in the subquery against the
-- original row first (including NULL). Only a missing column falls back
-- to the single outer timestamp supplied for two-column installations.
INSERT INTO settings_with_updated_at (key, value, updated_at)
SELECT s.key, s.value,
       (SELECT updated_at FROM settings AS original WHERE original.rowid = s.rowid)
FROM settings AS s
CROSS JOIN (SELECT CURRENT_TIMESTAMP AS updated_at) AS legacy;

DROP TABLE settings;
ALTER TABLE settings_with_updated_at RENAME TO settings;
