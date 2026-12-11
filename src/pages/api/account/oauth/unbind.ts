import type { APIRoute } from 'astro';
import { jsonObject } from '../../../../utils/json-object';
import { env } from "cloudflare:workers";
import { removeCredential } from '../../../../utils/credentials';

export const POST: APIRoute = async ({ request, locals }) => {
  if (!locals.user) {
    return new Response(JSON.stringify({ error: "未授权，请先登录" }), { status: 401 });
  }

  try {
    const { provider } = jsonObject(await request.json());
    if (provider !== 'google' && provider !== 'github') {
      return new Response(JSON.stringify({ error: "无效的解绑目标" }), { status: 400 });
    }

    const db = env.DB;
    if (!db) {
      return new Response(JSON.stringify({ error: "数据库连接异常" }), { status: 500 });
    }

    const result = await removeCredential(db, locals.user.id, 'oauth', provider);
    if (result === 'last') {
      return new Response(JSON.stringify({ 
        error: "无法解绑：这是您当前唯一的登录方式。为了账号安全，请先设置登录密码或添加其他登录凭据后再尝试解绑。",
        code: "UNBIND_FORBIDDEN_LAST_CREDENTIAL"
      }), { status: 400 });
    }

    if (result === 'removed') {
      return new Response(JSON.stringify({ 
        success: true, 
        message: `${provider === 'google' ? 'Google' : 'GitHub'} 账号已成功解绑` 
      }), { status: 200 });
    } else {
      return new Response(JSON.stringify({ error: "该账号尚未绑定，无需解绑" }), { status: 404 });
    }

  } catch (error: any) {
    console.error("OAuth unbind error:", error);
    return new Response(JSON.stringify({ error: "解绑失败，请稍后重试" }), { status: 500 });
  }
};
