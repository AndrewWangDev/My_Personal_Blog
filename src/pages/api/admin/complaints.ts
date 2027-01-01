import type { APIRoute } from 'astro';
import { jsonObject } from '../../../utils/json-object';
import { env } from "cloudflare:workers";

export const GET: APIRoute = async ({ locals }) => {
  if (!locals.user || locals.user.role !== 'admin') {
    return new Response(JSON.stringify({ error: "Forbidden: Admin access required" }), { status: 403 });
  }
  try {
    const db = env.DB;
    // 连接 users 表查询投诉人用户名和邮箱。用 LEFT JOIN 以防用户注销
    const complaints = await db.prepare(`
      SELECT c.id, c.user_id, c.target_type, c.target_id, c.reason, c.status, c.is_deleted_by_user,
        c.created_at, c.retention_until, u.username, u.email,
        CASE WHEN c.retention_until <= datetime('now') THEN '' ELSE c.details END AS details,
        CASE WHEN c.retention_until <= datetime('now') THEN NULL ELSE c.result END AS result
      FROM complaints c
      LEFT JOIN users u ON c.user_id = u.id
      ORDER BY c.created_at DESC
    `).all();

    return new Response(JSON.stringify({ complaints: complaints.results || [] }), { status: 200 });
  } catch (error) {
    console.error("【管理员拉取投诉报错】:", error instanceof Error ? error.message : 'Unknown error');
    return new Response(JSON.stringify({ error: "服务器内部错误" }), { status: 500 });
  }
};

export const PUT: APIRoute = async ({ request, locals }) => {
  if (!locals.user || locals.user.role !== 'admin') {
    return new Response(JSON.stringify({ error: "Forbidden: Admin access required" }), { status: 403 });
  }
  try {
    const data = jsonObject(await request.json());
    const id = data.id;
    const status = data.status;
    const result = data.result;

    if (!id || !status) {
      return new Response(JSON.stringify({ error: "参数不完整" }), { status: 400 });
    }

    const db = env.DB;
    const updated = await db.prepare(`
      UPDATE complaints
      SET status = ?, result = CASE WHEN retention_until IS NULL THEN ? ELSE result END
      WHERE id = ? AND (retention_until IS NULL OR retention_until > datetime('now'))
        AND (retention_until IS NULL OR result IS ?)
      RETURNING id
    `).bind(status, result || null, id, result || null).first();
    if (!updated) {
      return Response.json({ error: "投诉不存在或注销留存期间的备注无法修改" }, { status: 409 });
    }

    return new Response(JSON.stringify({ success: true }), { status: 200 });
  } catch (error) {
    console.error("【管理员更新投诉报错】:", error instanceof Error ? error.message : 'Unknown error');
    return new Response(JSON.stringify({ error: "更新失败" }), { status: 500 });
  }
};

export const DELETE: APIRoute = async ({ request, locals }) => {
  if (!locals.user || locals.user.role !== 'admin') {
    return new Response(JSON.stringify({ error: "Forbidden: Admin access required" }), { status: 403 });
  }
  try {
    const url = new URL(request.url);
    const id = url.searchParams.get('id');
    if (!id) {
      return new Response(JSON.stringify({ error: "Missing id" }), { status: 400 });
    }

    const db = env.DB;
    const [removed, existing] = await db.batch([
      db.prepare("DELETE FROM complaints WHERE id = ? AND (retention_until IS NULL OR retention_until <= datetime('now')) RETURNING id").bind(id),
      db.prepare('SELECT id FROM complaints WHERE id = ?').bind(id),
    ]);
    if (!removed.results.length) {
      return existing.results.length
        ? Response.json({ error: "账号注销后，投诉正文与处理备注须保留满 30 天" }, { status: 409 })
        : Response.json({ error: "投诉不存在" }, { status: 404 });
    }

    return new Response(JSON.stringify({ success: true }), { status: 200 });
  } catch (error) {
    console.error("【管理员删除投诉报错】:", error instanceof Error ? error.message : 'Unknown error');
    return new Response(JSON.stringify({ error: "删除失败" }), { status: 500 });
  }
};
