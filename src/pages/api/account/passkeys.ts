import type { APIRoute } from 'astro';
import { jsonObject } from '../../../utils/json-object';
import { env } from "cloudflare:workers";
import { removeCredential } from '../../../utils/credentials';

export const GET: APIRoute = async ({ locals }) => {
  if (!locals.user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }

  try {
    const db = env.DB;
    if (!db) return new Response(JSON.stringify({ error: "DB error" }), { status: 500 });

    const { results } = await db.prepare(
      'SELECT id, name, created_at, last_used_at FROM user_passkeys WHERE user_id = ? ORDER BY created_at DESC'
    ).bind(locals.user.id).all();

    return new Response(JSON.stringify({ success: true, passkeys: results || [] }), { status: 200 });
  } catch (err: any) {
    console.error("Fetch passkeys error:", err);
    return new Response(JSON.stringify({ error: "获取通行密钥列表失败" }), { status: 500 });
  }
};

export const DELETE: APIRoute = async ({ request, locals }) => {
  if (!locals.user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }

  try {
    const { id } = jsonObject(await request.json());
    if (typeof id !== 'string' || !id) {
      return new Response(JSON.stringify({ error: "缺少通行密钥 ID" }), { status: 400 });
    }

    const db = env.DB;
    if (!db) return new Response(JSON.stringify({ error: "DB error" }), { status: 500 });

    const result = await removeCredential(db, locals.user.id, 'passkey', id);
    if (result === 'last') {
      return new Response(JSON.stringify({ 
        error: "无法删除：这是您当前唯一的登录凭据。请先设置登录密码或绑定第三方账号后再删除。",
        code: "DELETE_FORBIDDEN_LAST_CREDENTIAL"
      }), { status: 400 });
    }

    if (result === 'removed') {
      return new Response(JSON.stringify({ success: true, message: "通行密钥已成功移除" }), { status: 200 });
    } else {
      return new Response(JSON.stringify({ error: "未找到该通行密钥" }), { status: 404 });
    }

  } catch (err: any) {
    console.error("Delete passkey error:", err);
    return new Response(JSON.stringify({ error: "删除通行密钥失败，请稍后重试" }), { status: 500 });
  }
};
