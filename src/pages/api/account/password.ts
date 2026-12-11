import type { APIRoute } from 'astro';
import { jsonObject } from '../../../utils/json-object';
import { env } from "cloudflare:workers";

import { verifyPassword, hashPassword, isValidNewPassword, PASSWORD_LENGTH_ERROR } from '../../../utils/password';
import { createSignedSession, getSessionSecret } from '../../../utils/session';

export const PUT: APIRoute = async ({ request, cookies, locals }) => {
  if (!locals.user) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }

  try {
    const { oldPassword, newPassword } = jsonObject(await request.json().catch(() => null));
    if (!isValidNewPassword(newPassword)) {
      return Response.json({ error: PASSWORD_LENGTH_ERROR }, { status: 400 });
    }

    const db = env.DB;
    const user = await db.prepare('SELECT password_hash, token_version FROM users WHERE id = ?')
      .bind(locals.user.id).first<{ password_hash: string | null; token_version: number | null }>();
    if (!user) {
      return Response.json({ error: '用户不存在' }, { status: 404 });
    }
    if (Number(user.token_version ?? 1) !== locals.user.token_version) {
      return Response.json({ error: '会话已更新，请重新登录后重试' }, { status: 409 });
    }

    if (user.password_hash) {
      if (typeof oldPassword !== 'string' || !oldPassword) {
        return Response.json({ error: '请提供原密码' }, { status: 400 });
      }
      if (!(await verifyPassword(oldPassword, user.password_hash)).isValid) {
        return Response.json({ error: '原密码错误' }, { status: 400 });
      }
    }

    const sessionSecret = getSessionSecret(env);
    const newHash = await hashPassword(newPassword);
    const updated = await db.prepare(`
      UPDATE users SET password_hash = ?, token_version = COALESCE(token_version, 1) + 1
      WHERE id = ? AND password_hash IS ? AND token_version IS ?
      RETURNING token_version
    `).bind(newHash, locals.user.id, user.password_hash, user.token_version)
      .first<{ token_version: number }>();

    if (!updated) {
      return Response.json({ error: '账号凭据已变更，请重新登录后重试' }, { status: 409 });
    }

    const newToken = await createSignedSession(locals.user.id, sessionSecret, updated.token_version);
    cookies.set('user_session', newToken, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7
    });

    return new Response(JSON.stringify({ 
      success: true, 
      message: user.password_hash ? '密码修改成功' : '初始密码设置成功'
    }), { status: 200 });
  } catch (err: any) {
    console.error('Change password error:', err);
    return new Response(JSON.stringify({ error: '服务器内部错误' }), { status: 500 });
  }
};
