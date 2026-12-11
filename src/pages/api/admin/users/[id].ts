import type { APIRoute } from 'astro';
import { jsonObject } from '../../../../utils/json-object';
import { env } from "cloudflare:workers";

import { hashPassword, isValidNewPassword, PASSWORD_LENGTH_ERROR } from '../../../../utils/password';
import { normalizeEmail } from '../../../../utils/validation';
import { deleteAccount, getDeletionAccount } from '../../../../utils/account-deletion';

// PUT: Update user details
export const PUT: APIRoute = async ({ params, request, locals }) => {
  if (!locals.user || locals.user.role !== 'admin') {
    return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
  }

  const userId = params.id;
  if (!userId) {
    return new Response(JSON.stringify({ error: '缺少用户 ID' }), { status: 400 });
  }

  try {
    const db = env.DB;
    const { email, newPassword } = jsonObject(await request.json().catch(() => null));
    const passwordRequested = newPassword !== undefined && newPassword !== '';
    if (passwordRequested && !isValidNewPassword(newPassword)) {
      return Response.json({ error: PASSWORD_LENGTH_ERROR }, { status: 400 });
    }

    const user = await getDeletionAccount(db, userId);
    if (!user) {
      return Response.json({ error: '用户不存在' }, { status: 404 });
    }

    const newEmail = typeof email === 'string' && email.trim() ? normalizeEmail(email) : user.email;
    if (passwordRequested || newEmail !== user.email) {
      const newHash = passwordRequested ? await hashPassword(newPassword) : user.password_hash;
      const updated = await db.prepare(`
        UPDATE users SET email = ?, password_hash = ?, token_version = COALESCE(token_version, 1) + 1
        WHERE id = ? AND email = ? AND password_hash IS ? AND token_version IS ?
        RETURNING id
      `).bind(newEmail, newHash, userId, user.email, user.password_hash, user.token_version).first();

      if (!updated) {
        return Response.json({ error: '用户信息已变更，请刷新后重试' }, { status: 409 });
      }
    }

    return new Response(JSON.stringify({ success: true, message: '用户信息已更新' }), { status: 200 });
  } catch (err: any) {
    console.error('Admin update user error:', err);
    return new Response(JSON.stringify({ error: '服务器内部错误' }), { status: 500 });
  }
};

// DELETE: Delete (deactivate) user account
export const DELETE: APIRoute = async ({ params, locals }) => {
  if (!locals.user || locals.user.role !== 'admin') {
    return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
  }

  const userId = params.id;
  if (!userId) {
    return new Response(JSON.stringify({ error: '缺少用户 ID' }), { status: 400 });
  }

  // Prevent admin self-deletion
  if (userId === locals.user.id) {
    return new Response(JSON.stringify({ error: '不能注销自己的管理员账号' }), { status: 400 });
  }

  try {
    const db = env.DB;

    const user = await getDeletionAccount(db, userId);
    if (!user) {
      return Response.json({ error: '用户不存在' }, { status: 404 });
    }
    if (!await deleteAccount(db, userId, user)) {
      return Response.json({ error: '账号状态已变更，请刷新后重试' }, { status: 409 });
    }

    return new Response(JSON.stringify({ success: true, message: '用户已注销' }), { status: 200 });
  } catch (err: any) {
    console.error('Admin delete user error:', err);
    return new Response(JSON.stringify({ error: '服务器内部错误' }), { status: 500 });
  }
};
