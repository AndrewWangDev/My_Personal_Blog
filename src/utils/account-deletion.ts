import { normalizeEmail } from './validation';

interface DeletionAccount {
  email: string;
  password_hash: string | null;
  token_version: number | null;
  role: string | null;
}

export function getDeletionAccount(db: D1Database, userId: string) {
  return db.prepare('SELECT email, password_hash, token_version, role FROM users WHERE id = ?')
    .bind(userId).first<DeletionAccount>();
}

export async function deleteAccount(db: D1Database, userId: string, account: DeletionAccount) {
  const match = 'id = ?1 AND email = ?2 AND password_hash IS ?3 AND token_version IS ?4 AND role IS ?5';
  const current = 'EXISTS (SELECT 1 FROM users WHERE ' + match + ')';
  const guarded = (sql: string, ...values: string[]) =>
    db.prepare(sql).bind(userId, account.email, account.password_hash, account.token_version, account.role, ...values);
  const email = normalizeEmail(account.email);

  // Guard every statement with the same snapshot. D1 rolls back the batch on failure.
  const results = await db.batch([
    guarded("UPDATE comments SET content = '', is_deleted = 1, user_id = NULL WHERE user_id = ?1 AND " + current),
    guarded('DELETE FROM interactions WHERE user_id = ?1 AND ' + current),
    guarded('DELETE FROM user_oauth_accounts WHERE user_id = ?1 AND ' + current),
    guarded('DELETE FROM user_passkeys WHERE user_id = ?1 AND ' + current),
    guarded("UPDATE complaints SET user_id = NULL, retention_until = datetime('now', '+30 days') WHERE user_id = ?1 AND " + current),
    guarded('DELETE FROM email_verifications WHERE LOWER(email) = ?6 AND ' + current, email),
    guarded(`
      UPDATE email_logs SET email = '', request_id = NULL, request_lang = NULL
      WHERE LOWER(email) = ?6 AND ` + current, email),
    guarded(`
      INSERT INTO deleted_users (email, expires_at)
      SELECT ?6, datetime('now', '+30 days') WHERE ` + current + `
      ON CONFLICT(email) DO UPDATE SET expires_at = MAX(COALESCE(expires_at, excluded.expires_at), excluded.expires_at)
    `, email),
    guarded('DELETE FROM users WHERE ' + match + ' RETURNING id'),
  ]);
  return results.at(-1)?.results.length === 1;
}
