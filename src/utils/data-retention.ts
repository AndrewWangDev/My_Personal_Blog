const batchSize = 100;

export async function purgeExpiredData(db: D1Database) {
  await db.batch([
    db.prepare(`
      UPDATE complaints SET details = '', result = NULL
      WHERE id IN (
        SELECT id FROM complaints
        WHERE retention_until <= datetime('now') AND (details <> '' OR result IS NOT NULL)
        ORDER BY retention_until LIMIT ?1
      )
    `).bind(batchSize),
    db.prepare(`
      DELETE FROM deleted_users WHERE email IN (
        SELECT email FROM deleted_users WHERE expires_at <= datetime('now') ORDER BY expires_at LIMIT ?1
      )
    `).bind(batchSize),
    db.prepare(`
      DELETE FROM email_verifications WHERE email IN (
        SELECT email FROM email_verifications WHERE julianday(expires_at) <= julianday('now')
        ORDER BY julianday(expires_at) LIMIT ?1
      )
    `).bind(batchSize),
    db.prepare(`
      DELETE FROM email_logs WHERE id IN (
        SELECT id FROM email_logs WHERE created_at <= datetime('now', '-1 month') ORDER BY created_at LIMIT ?1
      )
    `).bind(batchSize),
  ]);
}
