// src/utils/credentials.ts
// Utility to evaluate user credentials and enforce security invariants

export interface CredentialSummary {
  hasPassword: boolean;
  oauthProviders: string[];
  passkeyCount: number;
  totalCredentials: number;
  canUnbindOrDelete: boolean;
}

export async function getUserCredentialSummary(db: D1Database, userId: string): Promise<CredentialSummary> {
  if (!db || !userId) {
    return {
      hasPassword: false,
      oauthProviders: [],
      passkeyCount: 0,
      totalCredentials: 0,
      canUnbindOrDelete: false
    };
  }

  // 1. Check password
  const user = await db.prepare('SELECT password_hash FROM users WHERE id = ?').bind(userId).first();
  const hasPassword = Boolean(user && user.password_hash);

  // 2. Check linked OAuth accounts
  const { results: oauthRows } = await db.prepare(
    'SELECT provider FROM user_oauth_accounts WHERE user_id = ?'
  ).bind(userId).all<{ provider: string }>();
  const oauthProviders = (oauthRows || []).map(r => r.provider);

  // 3. Check passkeys
  const passkeyRow = await db.prepare(
    'SELECT COUNT(*) as count FROM user_passkeys WHERE user_id = ?'
  ).bind(userId).first();
  const passkeyCount = Number(passkeyRow?.count || 0);

  // Total count of independent login methods
  const totalCredentials = (hasPassword ? 1 : 0) + oauthProviders.length + passkeyCount;
  const canUnbindOrDelete = totalCredentials > 1;

  return {
    hasPassword,
    oauthProviders,
    passkeyCount,
    totalCredentials,
    canUnbindOrDelete
  };
}

export async function removeCredential(
  db: D1Database,
  userId: string,
  credential: 'passkey' | 'oauth',
  id: string,
): Promise<'removed' | 'missing' | 'last'> {
  const table = credential === 'passkey' ? 'user_passkeys' : 'user_oauth_accounts';
  const column = credential === 'passkey' ? 'id' : 'provider';
  const target = `user_id = ?1 AND ${column} = ?2`;

  const [removed, remaining] = await db.batch([
    db.prepare(`
      DELETE FROM ${table} WHERE ${target}
        AND EXISTS (
          SELECT 1 FROM users u WHERE u.id = ?1 AND (
            u.password_hash <> '' OR
            (SELECT COUNT(*) FROM user_passkeys WHERE user_id = u.id) +
            (SELECT COUNT(*) FROM user_oauth_accounts WHERE user_id = u.id) > 1
          )
        )
      RETURNING user_id
    `).bind(userId, id),
    db.prepare(`SELECT 1 FROM ${table} WHERE ${target}`).bind(userId, id),
  ]);

  if (removed.results.length) return 'removed';
  return remaining.results.length ? 'last' : 'missing';
}
