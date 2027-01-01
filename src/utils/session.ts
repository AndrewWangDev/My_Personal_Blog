const textEncoder = new TextEncoder();
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 60_000;
const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function getSessionSecret(env: Pick<Cloudflare.Env, 'SESSION_SECRET'>): string {
  const secret = env?.SESSION_SECRET || import.meta.env?.SESSION_SECRET;
  if (!secret) {
    if (import.meta.env.DEV) {
      console.warn('⚠️ [DEV ONLY] SESSION_SECRET is not set in environment. Using temporary local dev key.');
      return 'dev-local-session-secret-key-32b-only-for-local-dev!';
    }
    throw new Error('CRITICAL SECURITY ERROR: SESSION_SECRET is not configured in production environment bindings!');
  }
  return secret;
}

async function getHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function createSignedSession(userId: string, secret: string, tokenVersion = 1): Promise<string> {
  const payload = [userId, Date.now(), tokenVersion || 1, crypto.randomUUID()].join('.');
  const key = await getHmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload));
  return payload + '.' + toHex(signature);
}

export interface VerifiedSession {
  userId: string;
  tokenVersion: number;
  sessionId: string;
  expiresAt: number;
  legacy: boolean;
}

export async function verifySignedSession(
  token: string | undefined | null,
  secret: string,
  maxAgeMs = SESSION_MAX_AGE_MS
): Promise<VerifiedSession | null> {
  if (!token || token.length > 1024) return null;
  const parts = token.split('.');
  if (parts.length !== 3 && parts.length !== 4 && parts.length !== 5) return null;

  const [userId, timestamp] = parts;
  const version = parts.length === 3 ? '1' : parts[2];
  const signature = parts[parts.length - 1];
  const legacy = parts.length < 5;
  if (!userId || !/^[1-9][0-9]{0,15}$/.test(timestamp) || !/^[1-9][0-9]{0,15}$/.test(version) ||
      signature.length !== 64 || /[^0-9a-f]/.test(signature) ||
      (!legacy && (parts[3].length !== 36 || !sessionIdPattern.test(parts[3])))) {
    return null;
  }

  const issuedAt = Number(timestamp);
  const tokenVersion = Number(version);
  const expiresAt = issuedAt + maxAgeMs;
  const now = Date.now();
  if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(tokenVersion) ||
      String(issuedAt) !== timestamp || String(tokenVersion) !== version ||
      expiresAt <= now || issuedAt > now + CLOCK_SKEW_MS) {
    return null;
  }

  const signatureBytes = Uint8Array.from(signature.match(/.{2}/g)!, hex => Number.parseInt(hex, 16));
  const payload = parts.slice(0, -1).join('.');
  const key = await getHmacKey(secret);
  if (!await crypto.subtle.verify('HMAC', key, signatureBytes, textEncoder.encode(payload))) return null;

  // Uses the canonical cookie digest so old KV revocation entries stay effective.
  const sessionId = legacy
    ? toHex(await crypto.subtle.digest('SHA-256', textEncoder.encode(token)))
    : parts[3];
  return { userId, tokenVersion, sessionId, expiresAt, legacy };
}
