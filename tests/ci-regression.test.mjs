import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addSavedItems, oauthClientId, startBlogWorker } from './helpers/blog-worker.mjs';

let mailCalls = 0;
const pausedMail = new Map();
const identities = new Map();
const fixture = await startBlogWorker(async request => {
  const host = new URL(request.url).hostname;
  if (host === 'challenges.cloudflare.com') return Response.json({ success: true });
  if (host === 'api.resend.com') {
    mailCalls += 1;
    const pending = pausedMail.get(request.headers.get('Idempotency-Key'));
    if (pending) {
      pending.arrive();
      await pending.resume;
    }
    return Response.json({ id: 'simulated-acceptance' });
  }

  const url = new URL(request.url);
  if (host === 'oauth2.googleapis.com') {
    const identity = identities.get(url.searchParams.get('id_token'));
    if (!identity) return new Response(null, { status: 401 });
    await identity.beforeVerify?.();
    return Response.json({
      aud: oauthClientId, sub: String(identity.id), email: identity.email, email_verified: true,
    });
  }
  if (host === 'github.com' && url.pathname === '/login/oauth/access_token') {
    const { code } = await request.json();
    return Response.json(identities.has(code) ? { access_token: code } : { error: 'unknown_fixture' });
  }
  if (host === 'api.github.com') {
    const identity = identities.get(request.headers.get('Authorization')?.slice('Bearer '.length));
    if (!identity) return new Response(null, { status: 401 });
    if (url.pathname === '/user') return Response.json({ id: identity.id, login: 'fixture' });
    if (url.pathname === '/user/emails') {
      await identity.beforeVerify?.();
      return Response.json([{ email: identity.email, primary: true, verified: true }]);
    }
  }
  return new Response(null, { status: 503 });
});
const { db, account, request, statement } = fixture;

function cookieFrom(response, name) {
  return response.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';', 1)[0];
}

async function oauth(provider, code, cookie) {
  const path = '/api/auth/' + provider;
  const action = cookie ? 'bind' : undefined;
  if (provider === 'google') {
    return request(path, { cookie, method: 'POST', json: { credential: code, action } });
  }
  const initiate = await request(path, { cookie });
  assert.equal(initiate.status, 302);
  const state = new URL(initiate.headers.get('Location')).searchParams.get('state');
  const stateCookie = cookieFrom(initiate, 'github_oauth_state');
  assert.ok(state && stateCookie);
  return request(path, {
    cookie: [cookie, stateCookie].filter(Boolean).join('; '), method: 'POST', json: { code, state, action },
  });
}

function verifyTogether() {
  const ready = Promise.withResolvers();
  let arrivals = 0;
  return () => {
    if (++arrivals === 2) ready.resolve();
    return ready.promise;
  };
}

try {
  await test('post and resource bookmark pages retain ordering, ownership and legacy IDs', async () => {
    const cookie = await account('bookmarks-owner');
    const other = await account('bookmarks-other');
    const empty = await account('bookmarks-empty');
    await addSavedItems(fixture, 'bookmarks-owner', 95);
    await db.batch([
      db.prepare('DELETE FROM blog_posts WHERE id = 17'),
      db.prepare('DELETE FROM resources WHERE id = 17'),
      db.prepare("INSERT INTO interactions (user_id,target_type,target_id) VALUES ('bookmarks-owner','post_bookmark','999')"),
      db.prepare("INSERT INTO interactions (user_id,target_type,target_id) VALUES ('bookmarks-owner','resource_bookmark','res_999')"),
      db.prepare("INSERT INTO interactions (user_id,target_type,target_id) VALUES ('bookmarks-owner','post_bookmark','4')"),
      db.prepare("INSERT INTO interactions (user_id,target_type,target_id) VALUES ('bookmarks-other','post_bookmark','blog_1')"),
      db.prepare("INSERT INTO interactions (user_id,target_type,target_id) VALUES ('bookmarks-other','resource_bookmark','res_1')"),
      db.prepare("INSERT INTO interactions (user_id,target_type,target_id) VALUES ('bookmarks-other','resource_like','res_95')"),
    ]);
    const expected = Array.from({ length: 95 }, (_, i) => 95 - i).filter(id => id !== 17);

    for (const [route, field] of [['bookmarks', 'posts'], ['resource-bookmarks', 'resources']]) {
      const path = '/api/account/' + route;
      assert.equal((await request(path)).status, 401);
      assert.equal((await request(path + '?cursor=invalid', { cookie })).status, 400);
      assert.deepEqual(await (await request(path, { cookie: empty })).json(), {
        success: true, [field]: [], nextCursor: null,
      });
      const observed = [];
      let cursor = null;
      let pages = 0;
      do {
        const query = cursor === null ? '' : '?' + new URLSearchParams({ cursor });
        const response = await request(path + query, { cookie });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
        const page = await response.json();
        assert.equal(page[field].length, pages < 3 ? 30 : 4);
        if (field === 'resources' && pages === 0) assert.equal(page.resources[0].likes_count, 1);
        observed.push(...page[field].map(item => item.id));
        cursor = page.nextCursor;
        assert.ok(++pages <= 4);
      } while (cursor !== null);
      assert.deepEqual(observed, expected);
      const anotherPage = await (await request(path, { cookie: other })).json();
      assert.deepEqual(anotherPage[field].map(item => item.id), [1]);
    }
  });

  await test('session revocation and last credential checks apply on protected routes', async () => {
    const cookie = await account('session-owner');
    const other = await account('session-other');
    await db.batch([
      db.prepare("INSERT INTO user_passkeys (id,user_id,name,public_key) VALUES ('owner-key','session-owner','Local','fixture')"),
      db.prepare("INSERT INTO user_passkeys (id,user_id,name,public_key) VALUES ('second-key','session-owner','Backup','fixture')"),
    ]);
    const path = '/api/account/passkeys';
    const remove = (cookie, id) => request(path, { cookie, method: 'DELETE', json: { id } });
    assert.equal((await remove(other, 'owner-key')).status, 404);
    assert.deepEqual((await Promise.all([remove(cookie, 'owner-key'), remove(cookie, 'second-key')]))
      .map(res => res.status).sort(), [200, 400]);
    assert.equal((await request('/api/auth/logout', { cookie, method: 'POST' })).status, 200);
    assert.equal((await request(path, { cookie })).status, 401);
    assert.equal((await request(path, { cookie: other })).status, 200);
  });

  await test('all-device revocation invalidates sessions issued for a legacy NULL version', async () => {
    const id = 'legacy-session-owner';
    const cookie = await account(id);
    await db.prepare('UPDATE users SET token_version = NULL WHERE id = ?').bind(id).run();

    const protectedPath = '/api/account/passkeys';
    assert.equal((await request(protectedPath, { cookie })).status, 200);
    const revoked = await request('/api/account/revoke-all-sessions', { cookie, method: 'POST' });
    assert.equal(revoked.status, 200);
    assert.equal(await db.prepare('SELECT token_version FROM users WHERE id = ?').bind(id).first('token_version'), 2);
    assert.equal((await request(protectedPath, { cookie })).status, 401);
  });

  await test('deletion preserves the complaint hold and email quota is applied before sending', async () => {
    const cookie = await account('deletion-owner');
    await db.batch([
      db.prepare("INSERT INTO complaints (user_id,target_type,target_id,reason,details,result) VALUES ('deletion-owner','blog','1','r1','Body','Notes')"),
      db.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('email_hourly_limit','1')"),
    ]);
    const deletion = await request('/api/account/delete', { cookie, method: 'DELETE', json: { confirmation: 'DELETE' } });
    assert.equal(deletion.status, 200);
    assert.deepEqual(await db.prepare(`
      SELECT user_id, details, result, retention_until >= datetime('now', '+29 days') AS active
      FROM complaints WHERE target_id = '1'
    `).first(), { user_id: null, details: 'Body', result: 'Notes', active: 1 });
    const responses = await Promise.all(Array.from({ length: 4 }, (_, i) => request('/api/auth/send-code', {
      method: 'POST', json: { email: 'quota-fixture-' + i + '@gmail.com', turnstileResponse: 'simulated' },
    })));
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 429, 429, 429]);
    assert.equal(mailCalls, 1);
  });

  await test('complaint user and site quotas condition the same D1 insert', async () => {
    const owner = 'complaint-quota-owner';
    const cookie = await account(owner);
    await db.batch([
      statement("UPDATE settings SET value = '1' WHERE key = 'max_user_complaints_daily'"),
      statement("UPDATE settings SET value = '100' WHERE key = 'max_total_complaints_daily'"),
      statement(`
        INSERT INTO complaints (user_id,target_type,target_id,reason,details,created_at)
        VALUES (?,'blog','old','r1','Yesterday',datetime('now','-1 day'))
      `, owner),
    ]);
    const submit = (session, id) => {
      const form = new FormData();
      for (const [key, value] of Object.entries({
        target_type: 'blog', target_id: id, reason: 'r1', details: 'Fixture', 'cf-turnstile-response': 'simulated',
      })) form.set(key, value);
      return request('/api/complaints/submit', { cookie: session, method: 'POST', form });
    };
    const own = await Promise.all(Array.from({ length: 5 }, (_, i) => submit(cookie, 'personal-' + i)));
    assert.deepEqual(own.map(response => response.status).sort(), [200, 403, 403, 403, 403]);
    assert.equal((await own.find(response => response.status === 403).json()).error, 'limit_exceeded');
    assert.equal(await statement("SELECT COUNT(*) AS n FROM complaints WHERE user_id=? AND date(created_at)=date('now')", owner).first('n'), 1);

    const dailyCount = () => statement("SELECT COUNT(*) AS n FROM complaints WHERE date(created_at)=date('now')").first('n');
    const siteLimit = await dailyCount() + 2;
    await statement("UPDATE settings SET value=? WHERE key='max_total_complaints_daily'", String(siteLimit)).run();
    const accounts = await Promise.all(Array.from({ length: 5 }, (_, i) => account('complaint-site-' + i)));
    const site = await Promise.all(accounts.map((session, i) => submit(session, 'site-' + i)));
    assert.deepEqual(site.map(response => response.status).sort(), [200, 200, 403, 403, 403]);
    assert.equal(await dailyCount(), siteLimit);
  });

  await test('an accepted mail retry succeeds only while its own verification is active', { timeout: 15000 }, async () => {
    await statement("UPDATE settings SET value='10' WHERE key='email_hourly_limit'").run();
    const email = 'verification-order-fixture@gmail.com';
    const older = crypto.randomUUID();
    const newer = crypto.randomUUID();
    const key = 'registration-code/' + older;
    const reachedProvider = Promise.withResolvers();
    const finishOlder = Promise.withResolvers();
    pausedMail.set(key, { arrive: reachedProvider.resolve, resume: finishOlder.promise });
    const send = requestId => request('/api/auth/send-code', {
      method: 'POST', json: { email, requestId, turnstileResponse: 'simulated' },
    });

    const before = mailCalls;
    const first = send(older);
    try {
      await reachedProvider.promise;
      assert.equal((await send(newer)).status, 200);
    } finally {
      finishOlder.resolve();
      pausedMail.delete(key);
    }
    assert.equal((await first).status, 409);
    assert.deepEqual((await statement(`
      SELECT request_id, delivery_status FROM email_logs WHERE email=? ORDER BY id
    `, email).all()).results, [
      { request_id: older, delivery_status: 'accepted' },
      { request_id: newer, delivery_status: 'accepted' },
    ]);

    const stale = await send(older);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).retryable, false);
    assert.deepEqual(await (await send(newer)).json(), { success: true });
    await statement("UPDATE email_verifications SET expires_at=datetime('now','-1 second') WHERE email=?", email).run();
    const expired = await send(newer);
    assert.equal(expired.status, 409);
    assert.equal((await expired.json()).retryable, false);
    assert.equal(mailCalls - before, 2);
  });

  await test('Google and GitHub resolve concurrent OAuth bindings against D1', { timeout: 15000 }, async () => {
    const protectedPath = '/api/account/passkeys';
    for (const [provider, id] of [['google', 801], ['github', 802]]) {
      const local = 'oauth-owner-' + provider;
      const email = local + '@example.invalid';
      await account(local, email);
      await statement('UPDATE users SET token_version=4 WHERE id=?', local).run();
      identities.set(local, { id, email, beforeVerify: verifyTogether() });

      const replies = await Promise.all([oauth(provider, local), oauth(provider, local)]);
      for (const reply of replies) {
        assert.equal(reply.status, 200);
        assert.equal((await reply.json()).user.id, local);
        const session = cookieFrom(reply, 'user_session');
        assert.ok(session);
        assert.equal((await request(protectedPath, { cookie: session })).status, 200);
      }
      assert.deepEqual((await statement(`
        SELECT user_id, provider_user_id FROM user_oauth_accounts WHERE provider=?
      `, provider).all()).results, [{ user_id: local, provider_user_id: String(id) }]);

      const other = await account('oauth-other-' + provider);
      const conflict = await oauth(provider, local, other);
      assert.equal(conflict.status, 409);
      assert.equal(cookieFrom(conflict, 'user_session'), undefined);
    }

    const email = 'shared-oauth-new@example.invalid';
    const beforeVerify = verifyTogether();
    identities.set('new-google', { id: 901, email, beforeVerify });
    identities.set('new-github', { id: 902, email, beforeVerify });
    const replies = await Promise.all([oauth('google', 'new-google'), oauth('github', 'new-github')]);
    assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 201]);
    const rows = await statement('SELECT id FROM users WHERE email=?', email).all();
    assert.equal(rows.results.length, 1);
    const userId = rows.results[0].id;
    for (const reply of replies) {
      assert.equal((await reply.json()).user.id, userId);
      assert.equal((await request(protectedPath, { cookie: cookieFrom(reply, 'user_session') })).status, 200);
    }
    assert.deepEqual((await statement(`
      SELECT provider,provider_user_id FROM user_oauth_accounts WHERE user_id=? ORDER BY provider
    `, userId).all()).results, [
      { provider: 'github', provider_user_id: '902' }, { provider: 'google', provider_user_id: '901' },
    ]);
  });
} finally {
  await fixture.close();
}
