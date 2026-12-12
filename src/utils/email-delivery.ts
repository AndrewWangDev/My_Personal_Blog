const leaseDurationMs = 15_000;
const forAvailableEmail = `NOT EXISTS (SELECT 1 FROM users WHERE LOWER(email) = ?1)
  AND NOT EXISTS (
    SELECT 1 FROM deleted_users WHERE LOWER(email) = ?1 AND expires_at > datetime('now')
  )`;

interface Delivery {
  id: number;
  request_lang: string;
  delivery_status: 'sending' | 'uncertain' | 'accepted';
  active_code: number;
  enabled: number;
  retryable: number;
}

export const emailDefaults = {
  email_monthly_limit: '800',
  email_daily_limit: '30',
  email_hourly_limit: '10',
  email_user_daily_limit: '3',
  email_domain_daily_limit: '20',
};

// Only static keys enter the SQL. Read limits in the same statement as the claim.
// Missing settings use defaults. Malformed stored values pause delivery.
function quota(key: keyof typeof emailDefaults) {
  return `COALESCE((SELECT CASE
    WHEN value <> '' AND value NOT GLOB '*[^0-9]*' THEN CAST(value AS INTEGER)
    ELSE 0 END FROM settings WHERE key = '${key}'), ${emailDefaults[key]})`;
}

const deliveryEnabled = (Object.keys(emailDefaults) as Array<keyof typeof emailDefaults>)
  .map(key => quota(key) + ' > 0').join(' AND ');

export async function reserveEmailDelivery(db: D1Database, email: string, domain: string, requestId: string, lang: string, code: string) {
  const now = Date.now();
  const lease = now + leaseDurationMs;
  const inserted = await db.prepare(`
    INSERT INTO email_logs (email, domain, request_id, request_lang, delivery_status, lease_until)
    SELECT ?1, ?2, ?3, ?4, 'sending', ?5
    WHERE ` + forAvailableEmail + `
      AND (SELECT COUNT(*) FROM email_logs WHERE created_at > datetime('now', '-1 month')) < ${quota('email_monthly_limit')}
      AND (SELECT COUNT(*) FROM email_logs WHERE created_at > datetime('now', '-1 day')) < ${quota('email_daily_limit')}
      AND (SELECT COUNT(*) FROM email_logs WHERE created_at > datetime('now', '-1 hour')) < ${quota('email_hourly_limit')}
      AND (SELECT COUNT(*) FROM email_logs WHERE LOWER(email) = ?1 AND created_at > datetime('now', '-1 day')) < ${quota('email_user_daily_limit')}
      AND (SELECT COUNT(*) FROM email_logs WHERE domain = ?2 AND created_at > datetime('now', '-1 day')) < ${quota('email_domain_daily_limit')}
    ON CONFLICT(request_id) DO NOTHING
    RETURNING id
  `).bind(email, domain, requestId, lang, lease).first<{ id: number }>();

  if (inserted) {
    return { state: 'claimed', id: inserted.id, lease, lang, firstAttempt: true } as const;
  }

  // A coincidentally identical code cannot make an older delivery current.
  const existing = await db.prepare(`
    SELECT id, request_lang, delivery_status, created_at > datetime('now', '-5 minutes') AS retryable,
           (${deliveryEnabled}) AS enabled,
           EXISTS (
             SELECT 1 FROM email_verifications
             WHERE email = ?1 AND code = ?3 AND julianday(expires_at) > julianday('now')
           ) AND NOT EXISTS (
             SELECT 1 FROM email_logs newer
             WHERE newer.email = ?1 AND newer.delivery_status = 'accepted' AND newer.id > delivery.id
           ) AS active_code
    FROM email_logs delivery WHERE email = ?1 AND request_id = ?2 AND ` + forAvailableEmail
  ).bind(email, requestId, code).first<Delivery>();
  if (!existing) return { state: 'limit' } as const;
  if (!existing.retryable) return { state: 'expired' } as const;
  if (existing.delivery_status === 'accepted') {
    return existing.active_code ? { state: 'accepted' } as const : { state: 'inactive' } as const;
  }

  // An accepted retry above does not send mail. A new lease can send again.
  if (!existing.enabled) return { state: 'limit' } as const;
  const resumed = await db.prepare(`
    UPDATE email_logs SET delivery_status = 'sending', lease_until = ?3
    WHERE email = ?1 AND request_id = ?2 AND delivery_status <> 'accepted'
      AND (lease_until IS NULL OR lease_until <= ?4)
      AND ${deliveryEnabled}
      AND created_at > datetime('now', '-5 minutes') AND ` + forAvailableEmail + `
    RETURNING id
  `).bind(email, requestId, lease, now).first<{ id: number }>();

  return resumed
    ? { state: 'claimed', id: resumed.id, lease, lang: existing.request_lang, firstAttempt: false } as const
    : { state: 'busy' } as const;
}

type Claim = Extract<Awaited<ReturnType<typeof reserveEmailDelivery>>, { state: 'claimed' }>;

export async function recordEmailFailure(db: D1Database, claim: Claim, rejected: boolean) {
  const scope = " WHERE id = ? AND delivery_status = 'sending' AND lease_until = ?";
  const statement = rejected && claim.firstAttempt
    ? 'DELETE FROM email_logs'
    : "UPDATE email_logs SET delivery_status = 'uncertain', lease_until = NULL";
  await db.prepare(statement + scope).bind(claim.id, claim.lease).run();
}

export async function acceptEmailDelivery(db: D1Database, email: string, claim: Claim, otp: string) {
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const [verification] = await db.batch([
    db.prepare(`
      INSERT INTO email_verifications (email, code, expires_at)
      SELECT ?1, ?2, ?3
      WHERE ` + forAvailableEmail + `
        AND EXISTS (
          SELECT 1 FROM email_logs WHERE id = ?4 AND email = ?1
            AND delivery_status = 'sending' AND lease_until = ?5
        )
        AND NOT EXISTS (
          SELECT 1 FROM email_logs WHERE email = ?1 AND delivery_status = 'accepted' AND id > ?4
        )
      ON CONFLICT(email) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at
      RETURNING email
    `).bind(email, otp, expiresAt, claim.id, claim.lease),
    db.prepare(`
      UPDATE email_logs SET delivery_status = 'accepted', lease_until = NULL
      WHERE id = ? AND email = ? AND delivery_status = 'sending' AND lease_until = ?
    `).bind(claim.id, email, claim.lease),
  ]);
  return verification.results.length === 1;
}

export async function createDeliveryCode(email: string, requestId: string, secret: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  // A retry needs the same message body. The unconfirmed code need not be stored.
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode('email-verification:' + requestId + ':' + email));
  return String(100000 + (new DataView(digest).getUint32(0) % 900000));
}
