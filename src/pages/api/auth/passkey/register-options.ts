import type { APIRoute } from 'astro';
import { env } from "cloudflare:workers";
import { generateRandomChallenge, base64UrlEncode, storeWebAuthnChallenge } from '../../../../utils/webauthn';

export const POST: APIRoute = async ({ request, cookies, locals }) => {
  const user = locals.user;
  if (!user) {
    return new Response(JSON.stringify({ error: "请先登录" }), { status: 401 });
  }

  try {
    const url = new URL(request.url);
    const rpId = url.hostname;
    const challenge = generateRandomChallenge(32);

    const registrationId = crypto.randomUUID();
    await storeWebAuthnChallenge(env.DB, `passkey_reg_v2_${user.id}_${registrationId}`, challenge);
    cookies.set('passkey_reg_ch', registrationId, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 300
    });

    const userIdBytes = new TextEncoder().encode(user.id);
    const userHandle = base64UrlEncode(userIdBytes);

    const options = {
      challenge,
      rp: {
        name: "Andrew Wang Dev",
        id: rpId
      },
      user: {
        id: userHandle,
        name: user.username || user.id,
        displayName: user.username || user.id
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },   // ES256 (P-256)
        { type: "public-key", alg: -257 }  // RS256
      ],
      timeout: 60000,
      authenticatorSelection: {
        residentKey: "preferred",
        requireResidentKey: false,
        userVerification: "preferred"
      },
      attestation: "none"
    };

    return new Response(JSON.stringify({ success: true, options }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });

  } catch (err: any) {
    console.error("Passkey register options error:", err);
    return new Response(JSON.stringify({ error: "初始化通行密钥注册失败" }), { status: 500 });
  }
};
