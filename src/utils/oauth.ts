import type { AstroCookies } from 'astro';
import { createSignedSession } from './session';

interface OAuthIdentity {
  provider: 'google' | 'github';
  providerId: string;
  email: string;
  username: string;
}

interface OAuthState {
  id: string | null;
  username: string | null;
  role: string | null;
  email: string | null;
  token_version: number;
  owner_id: string | null;
  binding_id: string | null;
  restricted: number;
}

type OAuthSessionUser = Pick<NonNullable<App.Locals['user']>, 'id' | 'token_version'>;

const unauthorized = { status: 401, data: { error: '登录状态已变化，请重新登录' } };
const restricted = { status: 403, data: { error: '该账号目前处于封禁限制状态，无法登录或绑定' } };
const conflict = { status: 409, data: { error: '第三方账号绑定已变化或已被其他用户绑定，请重试' } };

export async function completeOAuth(
  db: D1Database,
  cookies: AstroCookies,
  secret: string,
  { provider, providerId, email, username }: OAuthIdentity,
  bind: boolean,
  sessionUser?: OAuthSessionUser,
) {
  if (bind && !sessionUser) return unauthorized;
  const selectedId = bind ? (sessionUser?.id ?? null) : null;
  const providerName = provider === 'google' ? 'Google' : 'GitHub';
  const readState = () => db.prepare(`
    WITH input(provider, provider_id, email, selected_id) AS (VALUES (?, ?, ?, ?))
    SELECT u.id, u.username, u.role, u.email, COALESCE(u.token_version, 1) AS token_version,
           owner.user_id AS owner_id, binding.provider_user_id AS binding_id,
           EXISTS (
             SELECT 1 FROM deleted_users d
             WHERE (LOWER(d.email) = input.email OR LOWER(d.email) = LOWER(u.email))
               AND d.expires_at > datetime('now')
           ) AS restricted
    FROM input
    LEFT JOIN user_oauth_accounts owner ON owner.provider = input.provider
      AND owner.provider_user_id = input.provider_id
    LEFT JOIN users u ON u.id = COALESCE(input.selected_id, owner.user_id, (
      SELECT id FROM users WHERE LOWER(email) = input.email ORDER BY id LIMIT 1
    ))
    LEFT JOIN user_oauth_accounts binding ON binding.user_id = u.id
      AND binding.provider = input.provider
  `).bind(provider, providerId, email, selectedId);

  const publishLogin = async (state: OAuthState, message: string, status = 200) => {
    if (state.restricted) return restricted;
    if (!state.id || state.owner_id !== state.id) return unauthorized;

    // A later password change or revocation must invalidate this snapshot's cookie.
    const token = await createSignedSession(state.id, secret, state.token_version);
    cookies.set('user_session', token, {
      path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 60 * 60 * 24 * 7,
    });
    return {
      status,
      data: { success: true, message, user: { id: state.id, username: state.username, role: state.role } },
    };
  };

  const initial = await readState().first<OAuthState>();
  if (!initial) throw new Error('Could not read OAuth binding state');
  if (initial.restricted) return restricted;
  if (bind && (!initial.id || initial.token_version !== (sessionUser?.token_version ?? 1))) return unauthorized;
  if (!bind && initial.owner_id) return publishLogin(initial, providerName + ' 登录成功');

  let target = initial;
  if (!target.id) {
    const newId = crypto.randomUUID();
    const [, , read] = await db.batch<OAuthState>([
      db.prepare(`
        INSERT INTO users (id, email, username, role, token_version)
        SELECT ?, ?, ?, 'user', 1
        WHERE NOT EXISTS (SELECT 1 FROM users WHERE LOWER(email) = ?)
          AND NOT EXISTS (
            SELECT 1 FROM user_oauth_accounts WHERE provider = ? AND provider_user_id = ?
          )
          AND NOT EXISTS (
            SELECT 1 FROM deleted_users WHERE LOWER(email) = ? AND expires_at > datetime('now')
          )
        ON CONFLICT(email) DO NOTHING
      `).bind(newId, email, username, email, provider, providerId, email),
      db.prepare(`
        INSERT INTO user_oauth_accounts (user_id, provider, provider_user_id, provider_email)
        SELECT id, ?, ?, ? FROM users WHERE id = ?
      `).bind(provider, providerId, email, newId),
      readState(),
    ]);
    const state = read.results[0];
    if (!state) throw new Error('Could not read OAuth registration result');
    if (state.restricted) return restricted;
    if (state.id === newId) return publishLogin(state, '注册并登录成功', 201);

    // A concurrent registration can be reused only for the same verified email.
    if (!state.id || state.email?.toLowerCase() !== email) return conflict;
    if (state.owner_id === state.id) return publishLogin(state, providerName + ' 登录成功');
    if (state.binding_id) return conflict;
    target = state;
  }

  if (target.owner_id && target.owner_id !== target.id) return conflict;
  if (target.owner_id !== target.id) {
    const [, read] = await db.batch<OAuthState>([
      db.prepare(`
        INSERT INTO user_oauth_accounts (user_id, provider, provider_user_id, provider_email)
        SELECT u.id, ?, ?, ? FROM users u
        WHERE u.id = ? AND COALESCE(u.token_version, 1) = ?
          AND (? = 1 OR LOWER(u.email) = ?)
          AND (
            SELECT provider_user_id FROM user_oauth_accounts WHERE user_id = u.id AND provider = ?
          ) IS ?
          AND NOT EXISTS (
            SELECT 1 FROM deleted_users d
            WHERE (LOWER(d.email) = ? OR LOWER(d.email) = LOWER(u.email))
              AND d.expires_at > datetime('now')
          )
          AND NOT EXISTS (
            SELECT 1 FROM user_oauth_accounts
            WHERE provider = ? AND provider_user_id = ? AND user_id <> u.id
          )
        ON CONFLICT(user_id, provider) DO UPDATE SET
          provider_user_id = excluded.provider_user_id, provider_email = excluded.provider_email
      `).bind(provider, providerId, email, target.id, target.token_version, Number(bind), email,
        provider, target.binding_id, email, provider, providerId),
      readState(),
    ]);
    const state = read.results[0];
    if (!state) throw new Error('Could not read OAuth binding result');
    if (state.restricted) return restricted;
    if (state.owner_id && state.owner_id !== target.id) return conflict;
    if (state.id !== target.id || state.token_version !== target.token_version) return unauthorized;
    if (state.owner_id !== target.id) return conflict;
    target = state;
  }

  if (bind) return { status: 200, data: { success: true, message: providerName + ' 账号绑定成功' } };
  return publishLogin(target, providerName + ' 登录成功并已自动关联账户');
}
