import type { APIRoute } from "astro";
import { jsonObject } from '../../../utils/json-object';
import { env as cfEnv } from "cloudflare:workers";
import { emailDefaults } from '../../../utils/email-delivery';

const quotaDefaults: Record<string, string> = {
  ...emailDefaults,
  max_user_complaints_daily: '5',
  max_total_complaints_daily: '100',
};

export const GET: APIRoute = async (context) => {
  const { locals } = context;
  if (!locals.user || locals.user.role !== 'admin') {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }

  try {
    const db = cfEnv.DB;

    if (!db) {
      console.error("D1 Binding 'DB' not found in cloudflare:workers env");
      return new Response(JSON.stringify({ error: "数据库绑定未找到，请检查 wrangler.json 配置" }), { status: 500 });
    }

    const settings = { ...quotaDefaults };
    const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
    for (const { key, value } of results) {
      if (Object.hasOwn(settings, key)) settings[key] = value;
    }
    return Response.json({ success: true, settings });
  } catch (error: any) {
    console.error("Admin Settings GET Error:", error);
    return new Response(JSON.stringify({ error: "获取系统设置失败" }), { status: 500 });
  }
};

export const POST: APIRoute = async (context) => {
  const { locals, request } = context;
  
  if (!locals.user || locals.user.role !== 'admin') {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }

  try {
    const body = jsonObject(await request.json());
    const { settings } = body;
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return new Response(JSON.stringify({ error: 'Missing settings data' }), { status: 400 });

    const db = cfEnv.DB;
    if (!db) return new Response(JSON.stringify({ error: "数据库绑定未找到" }), { status: 500 });

    const entries = Object.entries(jsonObject(settings));
    for (const [key, value] of entries) {
      if (!Object.hasOwn(quotaDefaults, key) ||
          (typeof value !== 'string' && typeof value !== 'number') ||
          !/^[0-9]+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
        return Response.json({ error: '请输入有效的非负整数额度' }, { status: 400 });
      }
    }

    const statements = entries.map(([key, value]) =>
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(key, String(Number(value)))
    );

    if (statements.length > 0) {
      await db.batch(statements);
    }
    return new Response(JSON.stringify({ success: true, message: '设置已保存' }));
  } catch (error: any) {
    console.error("Admin Settings POST Error:", error);
    return new Response(JSON.stringify({ error: "保存系统设置失败" }), { status: 500 });
  }
};
