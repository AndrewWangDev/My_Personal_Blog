import type { APIRoute } from 'astro';
import { jsonObject } from '../../../utils/json-object';
import { env } from "cloudflare:workers";
import { completeOAuth } from '../../../utils/oauth';
import { getSessionSecret } from '../../../utils/session';
import { normalizeEmail } from '../../../utils/validation';

export const POST: APIRoute = async ({ request, cookies, locals }) => {
  try {
    const { credential, access_token, action } = jsonObject(await request.json());

    if (![credential, access_token].some(value => typeof value === 'string' && value)) {
      return new Response(JSON.stringify({ error: "缺少 Google 凭据" }), { status: 400 });
    }

    const googleClientId = import.meta.env.PUBLIC_GOOGLE_CLIENT_ID || (env as any).PUBLIC_GOOGLE_CLIENT_ID;
    if (!googleClientId) {
      return new Response(JSON.stringify({ error: "服务器 Google OAuth 配置未就绪" }), { status: 500 });
    }

    let email: unknown = '';
    let name = '';
    let googleId: unknown = '';
    let emailVerified: unknown = false;

    if (typeof credential === 'string' && credential) {
      // 1a. 向 Google 验证 ID Token
      const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
      const googleUser = jsonObject(await verifyRes.json());

      if (!verifyRes.ok || googleUser.error || googleUser.aud !== googleClientId) {
        return new Response(JSON.stringify({ error: "Google 身份验证失败或受众不匹配" }), { status: 401 });
      }

      email = googleUser.email;
      name = typeof googleUser.name === 'string' ? googleUser.name : '';
      googleId = googleUser.sub;
      emailVerified = googleUser.email_verified;
    } else if (typeof access_token === 'string' && access_token) {
      // 1b. 向 Google 验证 Access Token (通过 Google OAuth2 Token Client 获得)
      const tokenInfoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(access_token)}`);
      const tokenInfo = jsonObject(await tokenInfoRes.json());

      if (!tokenInfoRes.ok || tokenInfo.error || (tokenInfo.aud !== googleClientId && tokenInfo.azp !== googleClientId)) {
        return new Response(JSON.stringify({ error: "Google 身份验证失败: " + (tokenInfo.error_description || tokenInfo.error || "Token 无效") }), { status: 401 });
      }

      email = tokenInfo.email || '';
      googleId = tokenInfo.sub || '';
      emailVerified = tokenInfo.email_verified;

      // 尝试获取用户基本信息（昵称等）
      try {
        const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { 'Authorization': `Bearer ${access_token}` }
        });
        if (userInfoRes.ok) {
          const userInfo = jsonObject(await userInfoRes.json());
          if (!email && userInfo.email) email = userInfo.email;
          if (!googleId && userInfo.sub) googleId = userInfo.sub;
          if (emailVerified === undefined) emailVerified = userInfo.email_verified;
          const displayName = userInfo.name || userInfo.given_name;
          if (typeof displayName === 'string') name = displayName;
        }
      } catch (e) {
        // 非致命错误，忽略
      }
    }

    const isVerified = emailVerified === true || emailVerified === "true";

    // 规则 (1): 如果第三方账号邮箱没有被验证/没有邮箱，那么拦截，不允许绑定、也不允许通过它登录/注册
    const verifiedEmail = normalizeEmail(email);
    if (!verifiedEmail || !isVerified || typeof googleId !== 'string' || !googleId) {
      return new Response(JSON.stringify({ 
        error: "Google 账号未提供已验证的有效电子邮箱，已被系统拦截，无法绑定或登录" 
      }), { status: 403 });
    }

    const db = env.DB;
    if (!db) {
      return new Response(JSON.stringify({ error: "数据库连接不可用" }), { status: 500 });
    }

    const result = await completeOAuth(db, cookies, getSessionSecret(env), {
      provider: 'google', providerId: googleId, email: verifiedEmail, username: name || verifiedEmail.split('@')[0],
    }, action === 'bind', locals.user);
    return new Response(JSON.stringify(result.data), { status: result.status });
  } catch (error: any) {
    console.error("Google Auth Error:", error);
    return new Response(JSON.stringify({ error: "Google 登录处理失败，请稍后重试" }), { status: 500 });
  }
};
