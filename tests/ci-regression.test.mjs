import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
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
  await test('concurrent imports preserve the source and digest byline in D1, pages and RSS', async () => {
    const source = 'https://example.invalid/story';
    const date = '2026-01-02T00:00:00.000Z';
    const json = {
      title: 'Synthetic article', content: 'Local summary', content_kind: 'ai_digest',
      author: 'Ignored author', source_url: source, source_name: 'Fixture News', source_published_at: date,
    };
    const publish = () => request('/api/internal/news', { method: 'POST', json, news: true });
    const replies = await Promise.all([publish(), publish()]);
    assert.deepEqual(replies.map(r => r.status).sort(), [200, 201]);
    const created = await replies.find(r => r.status === 201).json();
    const duplicate = await replies.find(r => r.status === 200).json();
    assert.equal(duplicate.skipped, true);
    assert.equal(duplicate.id, created.id);
    const author = 'AI-Generated News Digest';
    assert.deepEqual((await statement(`SELECT author,source_name,source_published_at,content_kind
      FROM news WHERE source_url=?`, source).all()).results, [{
      author, source_name: json.source_name, source_published_at: date, content_kind: 'ai_digest',
    }]);
    for (const path of ['/news/' + created.id, '/rss.xml']) {
      const response = await request(path);
      assert.equal(response.status, 200, path);
      const text = await response.text();
      for (const field of [source, json.source_name, date, author]) assert.ok(text.includes(field), path + ': ' + field);
    }
  });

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

  await test('legacy and canonical bookmarks share detail state, count and removal for each owner', async () => {
    const owner = 'legacy-saves';
    const cookie = await account(owner);
    const other = await account('other-saves');
    await db.batch([
      db.prepare("INSERT INTO blog_posts (id,title,content) VALUES (1003,'Saved','Post')"),
      db.prepare("INSERT INTO resources (id,name,summary) VALUES (1003,'Saved','Resource')"),
    ]);
    for (const [type, prefix, route, field] of [
      ['post_bookmark', 'blog_', 'bookmarks', 'posts'],
      ['resource_bookmark', 'res_', 'resource-bookmarks', 'resources'],
    ]) {
      const path = '/api/interactions';
      const canonical = prefix + '1003';
      const detail = async (id, session = cookie) => (await (await request(
        path + '?' + new URLSearchParams({ target_type: type, target_id: id }), { cookie: session },
      )).json());
      const toggle = async targetId => (await (await request(path, {
        method: 'POST', cookie, json: { targetType: type, targetId },
      })).json()).action;
      const list = async () => (await (await request('/api/account/' + route, { cookie })).json())[field];
      const save = (user, id) => statement(
        'INSERT INTO interactions(user_id,target_type,target_id) VALUES (?,?,?)', user, type, id,
      ).run();
      await save(owner, '1003');
      await save('other-saves', canonical);
      const before = (await detail('1003')).total;
      assert.equal(before, 2);
      assert.equal((await detail(canonical)).hasInteracted, true);
      assert.deepEqual((await list()).map(item => item.id), [1003]);
      assert.equal(await toggle(canonical), 'removed');
      assert.deepEqual(await list(), []);
      assert.equal((await detail('1003')).hasInteracted, false);
      assert.equal((await detail(canonical, other)).hasInteracted, true);
      assert.equal((await detail(canonical)).total, before - 1);

      assert.equal(await toggle(1003), 'added');
      assert.equal(await statement('SELECT target_id FROM interactions WHERE user_id=? AND target_type=?',
        owner, type).first('target_id'), canonical);
      await save(owner, '1003');
      assert.equal((await detail(canonical)).total, before);
      assert.deepEqual((await list()).map(item => item.id), [1003]);
      assert.equal(await toggle('1003'), 'removed');
      assert.deepEqual(await list(), []);
      assert.equal((await detail(canonical)).hasInteracted, false);
      assert.equal((await detail('1003', other)).hasInteracted, true);

      const concurrent = await Promise.all([toggle(canonical), toggle('1003')]);
      assert.deepEqual(concurrent.sort(), ['added', 'removed']);
      assert.deepEqual(await list(), []);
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

  await test('zero in any email quota pauses new and uncertain deliveries without consuming capacity', async t => {
    let sent = 0;
    const isolated = await startBlogWorker(async req => {
      const host = new URL(req.url).hostname;
      if (host === 'challenges.cloudflare.com') return Response.json({ success: true });
      if (host !== 'api.resend.com') return new Response(null, { status: 503 });
      sent++;
      return Response.json({ id: 'simulated-acceptance' });
    });
    t.after(() => isolated.close());
    const { db, account, request, statement } = isolated;
    const admin = await account('quota-admin');
    await db.prepare("UPDATE users SET role='admin' WHERE id='quota-admin'").run();
    const settings = '/api/admin/settings';
    const save = (values, cookie = admin) => request(settings, { method: 'POST', cookie, json: { settings: values } });
    const read = async () => (await (await request(settings, { cookie: admin })).json()).settings;
    const defaults = {
      email_monthly_limit: '800', email_daily_limit: '30', email_hourly_limit: '10',
      email_user_daily_limit: '3', email_domain_daily_limit: '20',
    };
    const initial = await read();
    for (const [key, value] of Object.entries(defaults)) assert.equal(initial[key], value);
    assert.equal((await save({ email_hourly_limit: 0 }, await account('quota-user'))).status, 403);
    for (const invalid of [-1, '2.5', '', '5x', null, true, '9007199254740992']) {
      assert.equal((await save({ email_hourly_limit: 1, email_daily_limit: invalid })).status, 400);
    }
    assert.deepEqual(await read(), initial);

    const email = 'pause-fixture@outlook.com';
    const retry = crypto.randomUUID();
    const send = requestId => request('/api/auth/send-code', {
      method: 'POST', json: { email, requestId, turnstileResponse: 'simulated' },
    });
    await statement(`INSERT INTO email_logs(email,domain,request_id,request_lang,delivery_status)
      VALUES (?, 'outlook.com', ?, 'en', 'uncertain')`, email, retry).run();
    for (const [key, value] of Object.entries(defaults)) {
      assert.equal((await save({ [key]: '0' })).status, 200);
      assert.equal((await read())[key], '0');
      assert.equal((await send(crypto.randomUUID())).status, 429);
      assert.equal((await send(retry)).status, 429);
      assert.equal(sent, 0);
      assert.equal((await save({ [key]: value })).status, 200);
    }
    assert.equal(await statement('SELECT COUNT(*) AS n FROM email_logs WHERE email=?', email).first('n'), 1);
    assert.equal((await send(retry)).status, 200);
    assert.equal((await save({ email_hourly_limit: 0 })).status, 200);
    assert.equal((await send(retry)).status, 200);
    assert.equal(sent, 1);
    assert.equal((await save({ email_hourly_limit: 10 })).status, 200);
    assert.equal((await send(crypto.randomUUID())).status, 200);
    assert.equal(sent, 2);
  });

  await test('account removal explains both 30-day periods in every supported language', async () => {
    const session = await account('notice-owner');
    for (const lang of ['en', 'zh', 'zh-tw', 'ja', 'de']) {
      const res = await request('/account', { cookie: session + '; lang=' + lang });
      assert.equal(res.status, 200);
      const modal = (await res.text()).split('id="delete-modal"')[1]?.split('</ul>')[0];
      assert.equal(modal?.match(/30\s*(?:days|天|日|Tage)/g)?.length, 2, lang);
    }
  });

  await test('scheduled cleanup protects complaint text and notes until the deletion deadline', async () => {
    const cookie = await account('hold-owner');
    const admin = await account('hold-admin');
    await db.prepare("UPDATE users SET role='admin' WHERE id='hold-admin'").run();
    const id = await db.prepare(`INSERT INTO complaints (user_id,target_type,target_id,reason,details,result)
      VALUES ('hold-owner','blog','review','r1','Body','Notes') RETURNING id`).first('id');
    const read = () => statement('SELECT user_id,details,result FROM complaints WHERE id=?', id).first();
    const cleanup = () => fixture.worker.scheduled({ cron: '*/15 * * * *' });
    assert.equal((await request('/api/account/delete', {
      method: 'DELETE', cookie, json: { confirmation: 'DELETE' },
    })).status, 200);
    const remaining = await statement(`SELECT unixepoch(retention_until) - unixepoch('now') AS seconds
      FROM complaints WHERE id=?`, id).first('seconds');
    assert.ok(remaining <= 30 * 86400 && remaining >= 30 * 86400 - 10);
    const path = '/api/admin/complaints';
    assert.equal((await request(path + '?id=' + id, { method: 'DELETE', cookie: admin })).status, 409);
    assert.equal((await request(path, {
      method: 'PUT', cookie: admin, json: { id, status: 'resolved', result: 'changed' },
    })).status, 409);
    await statement("UPDATE complaints SET retention_until=datetime('now','+1 minute') WHERE id=?", id).run();
    await cleanup();
    assert.deepEqual(await read(), { user_id: null, details: 'Body', result: 'Notes' });
    await statement("UPDATE complaints SET retention_until=datetime('now') WHERE id=?", id).run();
    const expired = (await (await request(path, { cookie: admin })).json()).complaints.find(c => c.id === id);
    assert.equal(expired.details, '');
    assert.equal(expired.result, null);
    await cleanup();
    assert.deepEqual(await read(), { user_id: null, details: '', result: null });
  });

  await test('password boundaries, concurrent changes and old session invalidation', async () => {
    const cookie = await account('password-owner');
    const update = (session, newPassword, oldPassword) => request('/api/account/password', {
      method: 'PUT', cookie: session, json: { newPassword, oldPassword },
    });
    const initial = 'a'.repeat(15);
    assert.equal((await update(cookie, 'a'.repeat(14))).status, 400);
    assert.equal((await update(cookie, '🔑'.repeat(129))).status, 400);
    const first = await update(cookie, initial);
    assert.equal(first.status, 200);
    const fresh = cookieFrom(first, 'user_session');
    assert.ok(fresh);
    assert.equal((await request('/api/account/passkeys', { cookie })).status, 401);
    assert.equal((await update(fresh, initial, 'wrong')).status, 400);
    const results = await Promise.all(['🔑', 'b'].map(c => update(fresh, c.repeat(128), initial)));
    const winner = results.find(r => r.status === 200);
    assert.ok(winner);
    assert.equal(results.filter(r => r.status === 200).length, 1);
    assert.ok([400, 401, 409].includes(results.find(r => r !== winner).status));
    assert.equal(await db.prepare("SELECT token_version FROM users WHERE id='password-owner'").first('token_version'), 3);
    assert.equal((await request('/api/account/passkeys', { cookie: fresh })).status, 401);
    assert.equal((await request('/api/account/passkeys', { cookie: cookieFrom(winner, 'user_session') })).status, 200);
  });

  await test('the rendered deletion form switches after first password setup and preserves whitespace', async () => {
    let cookie = await account('delete-form');
    const page = await (await request('/account', { cookie })).text();
    const script = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
      .map(match => match[1]).find(source => source.includes('confirm-delete-auth'));
    assert.ok(script);
    assert.match(page, /type="text"\s+id="confirm-delete-auth"/);

    // Run the shipped handlers against the actual Worker routes with a small DOM adapter.
    const elements = new Map();
    function element(id) {
      if (!elements.has(id)) elements.set(id, {
        value: '', classList: { add() {}, remove() {} }, querySelector() { return null; },
        addEventListener(name, handler) { this[name] = handler; }, reset() {},
      });
      return elements.get(id);
    }
    const password = '  ' + crypto.randomUUID() + ' ';
    const calls = [];
    runInNewContext(script, {
      document: {
        getElementById: element, querySelectorAll: () => [],
        addEventListener(name, handler) { if (name === 'DOMContentLoaded') handler(); },
      },
      window: { location: { search: '' }, addEventListener() {} },
      localStorage: { getItem() {}, setItem() {} }, URLSearchParams, setTimeout() {},
      FormData: class { entries() { return [['newPassword', password]]; } },
      async fetch(path, options) {
        if (!options) return Response.json({ success: false });
        const json = JSON.parse(options.body);
        const res = await request(path, { method: options.method, cookie, json });
        cookie = cookieFrom(res, 'user_session') ?? cookie;
        calls.push({ path, status: res.status });
        return res;
      },
    });
    const input = element('confirm-delete-auth');
    const check = element('confirm-delete-checkbox');
    const submit = element('btn-confirm-delete');
    input.value = 'DELETE';
    check.checked = true;
    await element('password-form').submit({ preventDefault() {} });
    assert.deepEqual(calls[0], { path: '/api/account/password', status: 200 });
    assert.equal(input.type, 'password');
    assert.ok(input.placeholder && input.placeholder !== 'DELETE');
    assert.equal(element('delete-auth-label').textContent, input.placeholder);
    assert.equal(input.value, '');
    assert.equal(check.checked, false);
    assert.equal(submit.disabled, true);
    input.value = password;
    input.input();
    assert.equal(submit.disabled, true);
    check.checked = true;
    check.change();
    assert.equal(submit.disabled, false);
    await submit.click();
    assert.deepEqual(calls[1], { path: '/api/account/delete', status: 200 });
    assert.equal(await db.prepare("SELECT id FROM users WHERE id='delete-form'").first(), null);
  });

  await test('a signed passkey assertion can consume its challenge only once', async () => {
    await account('challenge-owner');
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
    await statement(`INSERT INTO user_passkeys (id,user_id,name,public_key)
      VALUES ('test-key','challenge-owner','Local',?)`, spki).run();
    const options = await request('/api/auth/passkey/auth-options', { method: 'POST' });
    const cookie = cookieFrom(options, 'passkey_auth_session');
    const { challenge } = (await options.json()).options;
    const hash = data => createHash('sha256').update(data).digest();
    const authData = Buffer.concat([hash('127.0.0.1'), Buffer.from([1, 0, 0, 0, 0])]);
    const verify = challenge => {
      const client = Buffer.from(JSON.stringify({ challenge, origin: 'http://127.0.0.1', type: 'webauthn.get' }));
      const signature = sign('sha256', Buffer.concat([authData, hash(client)]), privateKey);
      return request('/api/auth/passkey/auth-verify', {
        method: 'POST', cookie, json: { id: 'test-key', response: {
          clientDataJSON: client.toString('base64url'), authenticatorData: authData.toString('base64url'),
          signature: signature.toString('base64url'),
        } },
      });
    };
    assert.equal((await verify('mismatch')).status, 400);
    const results = await Promise.all([verify(challenge), verify(challenge)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
    assert.equal((await verify(challenge)).status, 400);
    assert.equal(await statement('SELECT COUNT(*) AS n FROM webauthn_challenges WHERE challenge=?', challenge).first('n'), 0);
  });

  await test('mixed OAuth and passkey removals cannot delete both credentials', async () => {
    const cookie = await account('mixed-owner');
    await db.batch([
      db.prepare("INSERT INTO user_passkeys (id,user_id,name,public_key) VALUES ('mixed-key','mixed-owner','Local','fixture')"),
      db.prepare(`INSERT INTO user_oauth_accounts(user_id,provider,provider_user_id,provider_email)
        VALUES ('mixed-owner','google','mixed','mixed@example.invalid')`),
    ]);
    const pair = await Promise.all([
      request('/api/account/passkeys', { method: 'DELETE', cookie, json: { id: 'mixed-key' } }),
      request('/api/account/oauth/unbind', { method: 'POST', cookie, json: { provider: 'google' } }),
    ]);
    assert.deepEqual(pair.map(r => r.status).sort(), [200, 400]);
    assert.equal(await db.prepare(`SELECT (SELECT COUNT(*) FROM user_passkeys WHERE user_id='mixed-owner') +
      (SELECT COUNT(*) FROM user_oauth_accounts WHERE user_id='mixed-owner') AS n`).first('n'), 1);
  });

  await test('in-flight OAuth binding stops after password change, revocation or deletion', { timeout: 15000 }, async () => {
    for (const [i, action] of ['password', 'revoke-all-sessions', 'delete'].entries()) {
      const id = 'pending-' + action;
      const cookie = await account(id);
      const entered = Promise.withResolvers();
      const resume = Promise.withResolvers();
      const provider = i === 1 ? 'github' : 'google';
      identities.set(id, { id: 950 + i, email: id + '@example.invalid', beforeVerify: () => {
        entered.resolve();
        return resume.promise;
      } });
      const binding = oauth(provider, id, cookie);
      try {
        await entered.promise;
        const changed = await request('/api/account/' + action, {
          cookie, method: ['PUT', 'POST', 'DELETE'][i], json: { newPassword: 'x'.repeat(15), confirmation: 'DELETE' },
        });
        assert.equal(changed.status, 200);
      } finally {
        resume.resolve();
      }
      const response = await binding;
      assert.equal(response.status, action === 'delete' ? 403 : 401);
      assert.equal(cookieFrom(response, 'user_session'), undefined);
      assert.equal(await statement('SELECT COUNT(*) AS n FROM user_oauth_accounts WHERE user_id=?', id).first('n'), 0);
    }
  });

  for (const [route, type, prefix, list, field, other] of [
    ['blog', 'post_bookmark', 'blog_', 'bookmarks', 'posts', 'resource_bookmark'],
    ['resources', 'resource_bookmark', 'res_', 'resource-bookmarks', 'resources', 'post_bookmark'],
  ]) {
    await test('admin deletion clears both bookmark ID formats for ' + route, async () => {
      const owner = 'saved-' + route;
      const cookie = await account(owner);
      const admin = await account('admin-' + route);
      const id = route === 'blog' ? '2001' : '2002';
      const save = (user, kind, target) => statement(
        'INSERT INTO interactions(user_id,target_type,target_id) VALUES (?,?,?)', user, kind, target,
      );
      await db.batch([
        statement("UPDATE users SET role='admin' WHERE id=?", 'admin-' + route),
        statement("INSERT INTO blog_posts (id,title,content) VALUES (?,'Post','Text')", id),
        statement("INSERT INTO resources (id,name,summary) VALUES (?,'File','Text')", id),
        save(owner, type, id), save(owner, type, prefix + id), save('admin-' + route, type, id),
        save(owner, other, id), save(owner, type, prefix + '1'),
        save(owner, type.replace('_bookmark', '_like'), prefix + id),
        statement("INSERT INTO comments(post_id, user_id, content) VALUES (?, ?, 'Text')", prefix + id, owner),
      ]);
      const path = '/api/admin/' + route + '/' + id;
      const saved = async () => (await (await request('/api/account/' + list, { cookie })).json())[field]
        .map(item => item.id).sort((a, b) => a - b);
      const count = kind => statement(
        'SELECT COUNT(*) AS n FROM interactions WHERE target_type=? AND target_id IN (?,?)',
        kind, id, prefix + id,
      ).first('n');
      assert.equal((await request(path, { method: 'DELETE', cookie })).status, 403);
      assert.deepEqual(await saved(), [1, Number(id)]);
      assert.equal(await count(type), 3);
      assert.equal((await request(path, { method: 'DELETE', cookie: admin })).status, 200);
      assert.equal(await count(type), 0);
      assert.equal(await count(other), 1);
      assert.equal(await count(type.replace('_bookmark', '_like')), 0);
      assert.equal(await statement('SELECT id FROM comments WHERE post_id=?', prefix + id).first(), null);
      assert.deepEqual(await saved(), [1]);
      for (const targetId of [id, prefix + id]) {
        const state = await request('/api/interactions?' + new URLSearchParams({
          target_type: type, target_id: targetId,
        }), { cookie });
        assert.deepEqual(await state.json(), { success: true, total: 0, hasInteracted: false });
        // A stale detail page cannot recreate a bookmark after deletion.
        const late = await request('/api/interactions', {
          cookie, method: 'POST', json: { targetType: type, targetId },
        });
        assert.equal(late.status, 404);
      }
      assert.equal(await count(type), 0);
      // Rows left by older deletions must also be invisible, without a global cleanup.
      await save(owner, type, id).run();
      const orphan = await request('/api/interactions?' + new URLSearchParams({
        target_type: type, target_id: prefix + id,
      }), { cookie });
      assert.deepEqual(await orphan.json(), { success: true, total: 0, hasInteracted: false });
      assert.deepEqual(await saved(), [1]);
    });
  }

  await test('admin table marks only complaints withdrawn by their owner', async () => {
    const owner = await account('withdraw-owner');
    const admin = await account('withdraw-admin');
    await db.prepare("UPDATE users SET role='admin' WHERE id='withdraw-admin'").run();
    const create = details => statement(`
      INSERT INTO complaints(user_id,target_type,target_id,reason,details,result)
      VALUES ('withdraw-owner','blog','1','r1',?,'Notes') RETURNING id
    `, details).first('id');
    const withdrawn = await create('Withdrawn complaint');
    const active = await create('Active complaint');
    const path = '/api/complaints/delete?id=' + withdrawn;
    assert.equal((await request(path, { method: 'DELETE', cookie: admin })).status, 404);
    assert.equal((await request(path, { method: 'DELETE', cookie: owner })).status, 200);
    const mine = await (await request('/api/complaints/user', { cookie: owner })).json();
    assert.deepEqual(mine.complaints.map(row => row.id), [active]);
    const res = await request('/api/admin/complaints', { cookie: admin });
    assert.equal(res.status, 200);
    const data = await res.json();
    const row = data.complaints.find(item => item.id === withdrawn);
    assert.equal(row.is_deleted_by_user, 1);
    assert.equal(row.details, 'Withdrawn complaint');
    assert.equal(row.result, 'Notes');

    // Run the shipped admin table renderer with the actual API payload and translations.
    const page = await (await request('/admin', { cookie: admin })).text();
    const scripts = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]);
    const window = {};
    runInNewContext(scripts.find(s => s.includes('window.__ADMIN_I18N__ =')), { window });
    const badge = window.__ADMIN_I18N__['admin.user_withdrawn'];
    assert.ok(badge);
    const tbody = {};
    const control = {
      style: {}, classList: { add() {}, remove() {} }, querySelector() {}, addEventListener() {},
    };
    const fetched = [];
    runInNewContext(scripts.find(s => s.includes('function renderTable(')), {
      window, localStorage: { getItem: () => 'complaints', setItem() {} },
      document: {
        getElementById: id => id === 'data-table-body' ? tbody : control,
        querySelectorAll: () => [],
        addEventListener(name, handler) { if (name === 'DOMContentLoaded') handler(); },
      },
      async fetch(url) { fetched.push(url); return { json: async () => data }; },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fetched, ['/api/admin/complaints']);
    const rows = tbody.innerHTML.split('</tr>');
    const tableRow = id => rows.find(html => html.includes('data-id="' + id + '"'));
    assert.ok(tableRow(withdrawn).includes(badge));
    assert.ok(!tableRow(active).includes(badge));
  });
} finally {
  await fixture.close();
}
