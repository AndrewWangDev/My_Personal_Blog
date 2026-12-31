-- Run once, immediately after schema.sql on an empty D1 database.
-- The snapshot includes the effects of these migrations through 0007.
-- Existing installations must follow the upgrade procedure in d1.md.
CREATE TABLE IF NOT EXISTS d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

WITH snapshot(name) AS (
    VALUES ('0001_security_and_comments_fix.sql'),
           ('0002_news_attribution.sql'),
           ('0003_session_revocations.sql'),
           ('0004_data_retention.sql'),
           ('0005_email_logs_legacy_id.sql'),
           ('0006_guestbook_nav_setting.sql'),
           ('0007_settings_updated_at.sql')
)
INSERT INTO d1_migrations (name)
SELECT name FROM snapshot
WHERE NOT EXISTS (SELECT 1 FROM d1_migrations)
  AND NOT EXISTS (SELECT 1 FROM users)
  AND NOT EXISTS (SELECT 1 FROM user_passkeys)
  AND NOT EXISTS (SELECT 1 FROM user_oauth_accounts)
  AND NOT EXISTS (SELECT 1 FROM deleted_users)
  AND NOT EXISTS (SELECT 1 FROM email_verifications)
  AND NOT EXISTS (SELECT 1 FROM notifications)
  AND NOT EXISTS (SELECT 1 FROM notification_reads)
  AND NOT EXISTS (SELECT 1 FROM interactions)
  AND NOT EXISTS (SELECT 1 FROM resources)
  AND NOT EXISTS (SELECT 1 FROM showcase)
  AND NOT EXISTS (SELECT 1 FROM blog_posts)
  AND NOT EXISTS (SELECT 1 FROM comments)
  AND NOT EXISTS (SELECT 1 FROM news)
  AND NOT EXISTS (SELECT 1 FROM complaints)
  AND NOT EXISTS (SELECT 1 FROM email_logs)
  AND NOT EXISTS (SELECT 1 FROM webauthn_challenges)
  AND NOT EXISTS (SELECT 1 FROM session_revocations)
  AND (SELECT COUNT(*) FROM settings) = 3
  AND EXISTS (SELECT 1 FROM settings WHERE key = 'max_user_complaints_daily' AND value = '5')
  AND EXISTS (SELECT 1 FROM settings WHERE key = 'max_total_complaints_daily' AND value = '100')
  AND EXISTS (SELECT 1 FROM settings WHERE key = 'show_guestbook_nav' AND value = '0')
  AND EXISTS (SELECT 1 FROM pragma_table_info('settings') WHERE name = 'updated_at')
  AND EXISTS (SELECT 1 FROM pragma_table_info('email_logs') WHERE name = 'id' AND pk = 1)
  AND EXISTS (SELECT 1 FROM pragma_table_info('complaints') WHERE name = 'retention_until')
  AND EXISTS (SELECT 1 FROM pragma_index_list('news') WHERE name = 'idx_news_source_url' AND [unique] = 1)
  AND EXISTS (SELECT 1 FROM pragma_index_list('email_logs') WHERE name = 'idx_email_logs_request' AND [unique] = 1)
ORDER BY name;
