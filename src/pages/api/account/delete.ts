import type { APIRoute } from 'astro';
import { jsonObject } from '../../../utils/json-object';
import { env } from "cloudflare:workers";
import { verifyPassword } from '../../../utils/password';
import { deleteAccount, getDeletionAccount } from '../../../utils/account-deletion';

export const DELETE: APIRoute = async ({ request, cookies, locals }) => {
  if (!locals.user) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }

  // 防御性拦截：禁止管理员账号通过公开个人中心自助注销
  if (locals.user.role === 'admin') {
    return new Response(JSON.stringify({
      error: '管理员账号受系统保护，无法通过自助通道注销，请联系系统运维人员'
    }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const userId = locals.user.id;

  try {
    const db = env.DB;
    if (!db) {
      throw new Error("DB not found");
    }

    // 1. 获取用户信息以验证密码/身份
    const user = await getDeletionAccount(db, userId);
    if (!user || !user.email) {
      return new Response(JSON.stringify({ error: '用户不存在' }), { status: 400 });
    }

    if (user.role === 'admin') {
      return Response.json({ error: '管理员账号不能自助注销' }, { status: 403 });
    }
    if (Number(user.token_version ?? 1) !== locals.user.token_version) {
      return Response.json({ error: '会话已更新，请重新登录后重试' }, { status: 409 });
    }

    // 2. 检查二次认证凭证 (密码或 OAuth 确认标记)
    const body = jsonObject(await request.json().catch(() => ({})));
    const { password, confirmation } = body;

    if (user.password_hash) {
      if (typeof password !== 'string' || !password) {
        return new Response(JSON.stringify({ error: '请提供当前账号密码以验证注销' }), { status: 400 });
      }
      const { isValid } = await verifyPassword(password, user.password_hash);
      if (!isValid) {
        return new Response(JSON.stringify({ error: '密码错误，无法注销账号' }), { status: 400 });
      }
    } else {
      if (confirmation !== 'DELETE' && confirmation !== user.email) {
        return new Response(JSON.stringify({ error: '第三方登录用户请输入 DELETE 以确认注销' }), { status: 400 });
      }
    }

    if (!await deleteAccount(db, userId, user)) {
      return Response.json({ error: '账号状态已变更，请刷新后重试' }, { status: 409 });
    }

    // 7. 清除 Cookie
    cookies.delete('user_session', { path: '/' });

    return new Response(JSON.stringify({ success: true, message: '账号已永久注销' }), { status: 200 });
  } catch (err: any) {
    console.error('Delete account error:', err);
    return new Response(JSON.stringify({ error: '服务器内部错误' }), { status: 500 });
  }
};
