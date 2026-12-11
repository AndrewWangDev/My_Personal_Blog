import type { APIRoute } from 'astro';
import { env } from "cloudflare:workers";
import { getSessionSecret, verifySignedSession } from "../../../utils/session";

export const POST: APIRoute = async ({ cookies, request }) => {
  const origin = request.headers.get('origin');
  const expectedOrigin = new URL(request.url).origin;
  const fetchSite = request.headers.get('sec-fetch-site');

  if (origin && origin !== expectedOrigin) {
    return new Response(JSON.stringify({ error: 'Forbidden cross-origin logout' }), { status: 403 });
  }
  if (!origin && fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return new Response(JSON.stringify({ error: 'Forbidden cross-site logout' }), { status: 403 });
  }

  const currentSession = cookies.get('user_session')?.value;
  if (currentSession) {
    try {
      const session = await verifySignedSession(currentSession, getSessionSecret(env));
      if (session) {
        const db = env.DB;
        if (!db) throw new Error('Session database unavailable');
        await db.batch([
          db.prepare(`
            DELETE FROM session_revocations WHERE session_id IN (
              SELECT session_id FROM session_revocations WHERE expires_at <= ? ORDER BY expires_at LIMIT 100
            )
          `).bind(Date.now()),
          db.prepare('INSERT INTO session_revocations (session_id, expires_at) VALUES (?, ?) ON CONFLICT(session_id) DO NOTHING')
            .bind(session.sessionId, session.expiresAt)
        ]);
      }
    } catch {
      console.error('Unable to revoke the current session');
      return Response.json({ error: 'Session revocation unavailable. Please try again.' }, { status: 503 });
    }
  }

  cookies.delete('user_session', { path: '/' });
  cookies.delete('passkey_reg_ch', { path: '/' });
  cookies.delete('passkey_auth_ch', { path: '/' });
  cookies.delete('passkey_auth_session', { path: '/' });
  cookies.delete('oauth_state_google', { path: '/' });
  cookies.delete('oauth_state_github', { path: '/' });
  cookies.delete('github_oauth_state', { path: '/' });
  cookies.delete('github_oauth_action', { path: '/' });

  return new Response(JSON.stringify({
    success: true,
    message: '已成功退出登录'
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
};
