import type { APIRoute, AstroCookies } from 'astro';
import { jsonObject } from '../../../utils/json-object';
import { env } from "cloudflare:workers";
import { completeOAuth } from '../../../utils/oauth';
import { getSessionSecret } from '../../../utils/session';
import { normalizeEmail } from '../../../utils/validation';

async function processGitHubAuth(
  githubToken: string, action: unknown, db: D1Database, cookies: AstroCookies,
  sessionSecret: string, sessionUser?: App.Locals['user'],
) {
  // 1. Fetch GitHub User Profile
  const userRes = await fetch('https://api.github.com/user', {
    headers: {
      'Authorization': `Bearer ${githubToken}`,
      'User-Agent': 'AndrewWangDev-Website',
      'Accept': 'application/vnd.github.v3+json'
    }
  });
  if (!userRes.ok) {
    throw new Error('获取 GitHub 用户信息失败');
  }
  const githubUser = jsonObject(await userRes.json());
  if (typeof githubUser.id !== 'number' || !Number.isSafeInteger(githubUser.id) || githubUser.id <= 0) {
    return { status: 401, data: { error: 'GitHub 未返回有效账号标识' } };
  }
  const githubId = String(githubUser.id);
  const githubUsername = typeof githubUser.login === 'string' && githubUser.login ? githubUser.login : 'GitHubUser';

  // 2. Fetch GitHub Verified Emails
  const emailsRes = await fetch('https://api.github.com/user/emails', {
    headers: {
      'Authorization': `Bearer ${githubToken}`,
      'User-Agent': 'AndrewWangDev-Website',
      'Accept': 'application/vnd.github.v3+json'
    }
  });

  let primaryVerifiedEmail = '';
  if (emailsRes.ok) {
    const emails = await emailsRes.json();
    if (Array.isArray(emails)) {
      // Find primary verified email first
      const emailRecords = emails.map(jsonObject);
      const primary = emailRecords.find(email => email.primary === true && email.verified === true);
      if (primary && typeof primary.email === 'string') {
        primaryVerifiedEmail = primary.email.trim();
      } else {
        // Fallback to any verified email
        const anyVerified = emailRecords.find(email => email.verified === true);
        if (anyVerified && typeof anyVerified.email === 'string') {
          primaryVerifiedEmail = anyVerified.email.trim();
        }
      }
    }
  }

  // 规则 (1): 如果第三方账号邮箱没有被验证/没有邮箱，那么拦截，不允许绑定、也不允许通过它登录/注册
  if (!primaryVerifiedEmail) {
    return {
      status: 403,
      data: { error: "GitHub 账号未提供已验证的有效电子邮箱，已被系统拦截，无法绑定或登录" }
    };
  }

  primaryVerifiedEmail = normalizeEmail(primaryVerifiedEmail);

  return completeOAuth(db, cookies, sessionSecret, {
    provider: 'github', providerId: githubId, email: primaryVerifiedEmail, username: githubUsername,
  }, action === 'bind', sessionUser);
}

export const GET: APIRoute = async ({ request, cookies, redirect, locals }) => {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const action = url.searchParams.get('action') || '';
  const clientId = (env as any).GITHUB_CLIENT_ID || import.meta.env.PUBLIC_GITHUB_CLIENT_ID;
  const clientSecret = (env as any).GITHUB_CLIENT_SECRET;

  // 1. If no code provided, redirect to GitHub authorization
  if (!code) {
    if (!clientId) {
      return new Response("GitHub Client ID 未配置", { status: 500 });
    }
    const state = crypto.randomUUID();
    cookies.set('github_oauth_state', state, { path: '/', maxAge: 600, httpOnly: true, secure: true, sameSite: 'lax' });
    if (action) {
      cookies.set('github_oauth_action', action, { path: '/', maxAge: 600, httpOnly: true, secure: true, sameSite: 'lax' });
    } else {
      cookies.delete('github_oauth_action', { path: '/' });
    }

    const redirectUri = `${url.origin}/api/auth/github`;
    const githubAuthUrl = `https://github.com/login/oauth/authorize?client_id=${clientId}&scope=user:email&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`;
    return redirect(githubAuthUrl, 302);
  }

  // 2. Validate state parameter to prevent OAuth CSRF / account hijacking
  const state = url.searchParams.get('state');
  const savedState = cookies.get('github_oauth_state')?.value;
  cookies.delete('github_oauth_state', { path: '/' });

  const cookieAction = cookies.get('github_oauth_action')?.value || action;
  cookies.delete('github_oauth_action', { path: '/' });
  if (!state || !savedState || state !== savedState) {
    const errorMsg = 'OAuth 验证状态已失效或存在安全风险，请重新登录';
    const target = cookieAction === 'bind' ? '/account?error=' : '/login?error=';
    return redirect(target + encodeURIComponent(errorMsg), 302);
  }

  // 3. Exchange code for access token
  try {
    if (!clientSecret || !clientId) {
      return redirect('/login?error=' + encodeURIComponent('GitHub OAuth 未完成密钥配置'), 302);
    }

    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code
      })
    });

    const tokenData = jsonObject(await tokenRes.json());
    if (!tokenRes.ok || typeof tokenData.access_token !== 'string' || !tokenData.access_token || tokenData.error) {
      return redirect('/login?error=' + encodeURIComponent('GitHub 授权失败: ' + (tokenData.error_description || tokenData.error)), 302);
    }

    const db = env.DB;
    const sessionSecret = getSessionSecret(env);

    const result = await processGitHubAuth(tokenData.access_token, cookieAction, db, cookies, sessionSecret, locals.user);

    if (result.status >= 400) {
      const errTarget = cookieAction === 'bind' ? '/account?error=' : '/login?error=';
      const message = 'error' in result.data ? result.data.error : 'GitHub 认证失败';
      return redirect(errTarget + encodeURIComponent(message), 302);
    }

    if (cookieAction === 'bind') {
      return redirect('/account?success=' + encodeURIComponent('GitHub 绑定成功'), 302);
    }

    return redirect('/', 302);
  } catch (err: any) {
    console.error('GitHub OAuth Callback Error:', err);
    return redirect('/login?error=' + encodeURIComponent('GitHub 授权处理失败，请稍后重试'), 302);
  }
};

export const POST: APIRoute = async ({ request, cookies, locals }) => {
  try {
    const { code, state, action } = jsonObject(await request.json());
    if (typeof code !== 'string' || !code) {
      return new Response(JSON.stringify({ error: "缺少 GitHub 授权 Code" }), { status: 400 });
    }

    // 严格校验 State 防范 CSRF
    const savedState = cookies.get('github_oauth_state')?.value;
    cookies.delete('github_oauth_state', { path: '/' });
    cookies.delete('github_oauth_action', { path: '/' });
    if (!state || !savedState || state !== savedState) {
      return new Response(JSON.stringify({ error: "OAuth State 状态不匹配或已失效，请重新登录" }), { status: 400 });
    }

    const clientId = (env as any).GITHUB_CLIENT_ID || import.meta.env.PUBLIC_GITHUB_CLIENT_ID;
    const clientSecret = (env as any).GITHUB_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      return new Response(JSON.stringify({ error: "服务器 GitHub OAuth 配置未就绪" }), { status: 500 });
    }

    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code })
    });

    const tokenData = jsonObject(await tokenRes.json());
    if (!tokenRes.ok || typeof tokenData.access_token !== 'string' || !tokenData.access_token || tokenData.error) {
      return new Response(JSON.stringify({ error: tokenData.error_description || "换取 Token 失败" }), { status: 401 });
    }

    const db = env.DB;
    const sessionSecret = getSessionSecret(env);

    const result = await processGitHubAuth(tokenData.access_token, action, db, cookies, sessionSecret, locals.user);
    return new Response(JSON.stringify(result.data), { status: result.status });
  } catch (error: any) {
    console.error("GitHub Auth Error:", error);
    return new Response(JSON.stringify({ error: "GitHub 授权处理失败，请稍后重试" }), { status: 500 });
  }
};
