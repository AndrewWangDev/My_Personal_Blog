import type { APIRoute } from "astro";
import { jsonObject } from '../../../utils/json-object';
import { env as cfEnv } from "cloudflare:workers";
import { emailDefaults } from '../../../utils/email-delivery';

const quotaDefaults: Record<string, string> = {
  ...emailDefaults,
  max_user_complaints_daily: '5',
  max_total_complaints_daily: '100',
};

const toggleDefaults: Record<string, string> = {
  show_guestbook_nav: '0',
};

const defaultSettings: Record<string, string> = {
  ...quotaDefaults,
  ...toggleDefaults,
};

function parseSettingValue(key: string, value: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (Object.hasOwn(toggleDefaults, key)) {
    if (value === 0 || value === 1 || value === '0' || value === '1') {
      return { ok: true, value: String(value) };
    }
    return { ok: false, error: '开关配置仅接受 0 或 1' };
  }
  if (Object.hasOwn(quotaDefaults, key)) {
    if ((typeof value === 'string' || typeof value === 'number') &&
        /^[0-9]+$/.test(String(value)) && Number.isSafeInteger(Number(value))) {
      return { ok: true, value: String(Number(value)) };
    }
    return { ok: false, error: '请输入有效的非负整数额度' };
  }
  return { ok: false, error: '未知的系统配置项' };
}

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

    const settings = { ...defaultSettings };
    const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
    for (const { key, value } of results) {
      if (Object.hasOwn(settings, key)) settings[key] = value;
    }
    return Response.json({ success: true, settings });
  } catch (error: unknown) {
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
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) {
      return new Response(JSON.stringify({ error: 'Missing settings data' }), { status: 400 });
    }

    const db = cfEnv.DB;
    if (!db) return new Response(JSON.stringify({ error: "数据库绑定未找到" }), { status: 500 });

    const entries = Object.entries(jsonObject(settings));
    const validated: Array<[string, string]> = [];
    for (const [key, value] of entries) {
      const parsed = parseSettingValue(key, value);
      if (!parsed.ok) {
        return Response.json({ error: parsed.error }, { status: 400 });
      }
      validated.push([key, parsed.value]);
    }

    const statements = validated.map(([key, value]) =>
      db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)').bind(key, value)
    );

    if (statements.length > 0) {
      await db.batch(statements);
    }
    return new Response(JSON.stringify({ success: true, message: '设置已保存' }));
  } catch (error: unknown) {
    console.error("Admin Settings POST Error:", error);
    return new Response(JSON.stringify({ error: "保存系统设置失败" }), { status: 500 });
  }
};
