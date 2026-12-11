import type { APIRoute } from 'astro';
import { jsonObject } from '../../../../utils/json-object';
import { env } from "cloudflare:workers";
import {
  parseClientDataJSON,
  verifySignature,
  parseAuthenticatorData,
  verifyRpIdHash,
  consumeWebAuthnChallenge
} from '../../../../utils/webauthn';
import { createSignedSession, getSessionSecret } from '../../../../utils/session';

export const POST: APIRoute = async ({ request, cookies }) => {
  try {
    const data = jsonObject(await request.json());
    const { id } = data;
    const { clientDataJSON, authenticatorData, signature } = jsonObject(data.response);

    if (typeof id !== 'string' || !id || typeof clientDataJSON !== 'string' || !clientDataJSON ||
        typeof authenticatorData !== 'string' || !authenticatorData || typeof signature !== 'string' || !signature) {
      return new Response(JSON.stringify({ error: "缺少通行密钥签名数据" }), { status: 400 });
    }

    const db = env.DB;
    if (!db) {
      return new Response(JSON.stringify({ error: "数据库不可用" }), { status: 500 });
    }

    const authSessionId = cookies.get('passkey_auth_session')?.value;
    if (!authSessionId) {
      return new Response(JSON.stringify({ error: "挑战码已失效，请重新登录" }), { status: 400 });
    }

    const clientData = parseClientDataJSON(clientDataJSON);
    if (clientData.type !== 'webauthn.get') {
      return new Response(JSON.stringify({ error: "凭据请求类型不匹配" }), { status: 400 });
    }

    // Origin verification
    const url = new URL(request.url);
    if (clientData.origin !== url.origin) {
      return new Response(JSON.stringify({ error: "来源域名校验失败" }), { status: 403 });
    }

    if (!await consumeWebAuthnChallenge(db, `passkey_auth_v2_${authSessionId}`, clientData.challenge)) {
      return new Response(JSON.stringify({ error: "挑战码不存在、已使用或不匹配，请重新登录" }), { status: 400 });
    }
    cookies.delete('passkey_auth_session', { path: '/' });
    cookies.delete('passkey_auth_ch', { path: '/' });

    // 2. Fetch passkey and user from DB
    const passkey = await db.prepare(
      'SELECT user_id, public_key FROM user_passkeys WHERE id = ?'
    ).bind(id).first<{ user_id: string; public_key: string }>();

    if (!passkey) {
      return new Response(JSON.stringify({ error: "未找到该通行密钥，可能已被注销" }), { status: 404 });
    }

    // 3. Cryptographic signature check
    const isValid = await verifySignature(
      passkey.public_key,
      authenticatorData,
      clientDataJSON,
      signature
    );

    if (!isValid) {
      return new Response(JSON.stringify({ error: "通行密钥生物/PIN 签名校验失败" }), { status: 401 });
    }

    // 4. Counter, rpIdHash and flags verification (anti-replay & origin binding)
    const authData = parseAuthenticatorData(authenticatorData);
    if (!(await verifyRpIdHash(authData.rpIdHash, url.hostname))) {
      return new Response(JSON.stringify({ error: "通行密钥域名哈希校验失败" }), { status: 403 });
    }
    if (!(authData.flags & 0x01)) {
      return new Response(JSON.stringify({ error: "未通过用户存在性校验 (User Presence)" }), { status: 401 });
    }

    const [updated, users] = await db.batch([
      db.prepare(`
        UPDATE user_passkeys SET last_used_at = CURRENT_TIMESTAMP, counter = ?1
        WHERE id = ?2 AND user_id = ?3 AND public_key = ?4
          AND (?1 > COALESCE(counter, 0) OR (?1 = 0 AND COALESCE(counter, 0) = 0))
        RETURNING id
      `).bind(authData.signCount, id, passkey.user_id, passkey.public_key),
      db.prepare(`
        SELECT u.id, u.username, u.role, COALESCE(u.token_version, 1) AS token_version,
               EXISTS (SELECT 1 FROM deleted_users d WHERE LOWER(d.email) = LOWER(u.email)
                 AND d.expires_at > datetime('now')) AS is_restricted
        FROM users u WHERE u.id = ?
      `).bind(passkey.user_id),
    ]);
    const user = users.results[0] as {
      id: string; username: string; role: string; token_version: number; is_restricted: number;
    } | undefined;

    if (!user) {
      return new Response(JSON.stringify({ error: "关联用户不存在" }), { status: 404 });
    }

    if (user.is_restricted) {
      return new Response(JSON.stringify({ error: "该账号目前处于封禁限制状态，无法登录" }), { status: 403 });
    }

    if (!updated.results.length) {
      return new Response(JSON.stringify({ error: "通行密钥已变化或计数器未递增，请重新登录" }), { status: 403 });
    }

    const sessionSecret = getSessionSecret(env);
    const sessionToken = await createSignedSession(user.id, sessionSecret, user.token_version);
    cookies.set('user_session', sessionToken, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7
    });

    return new Response(JSON.stringify({
      success: true,
      message: "通行密钥登录成功",
      user: { id: user.id, username: user.username, role: user.role }
    }), { status: 200 });

  } catch (err: any) {
    console.error("Passkey auth verification error:", err);
    return new Response(JSON.stringify({ error: "通行密钥验证失败" }), { status: 500 });
  }
};
