import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addSavedItems, startBlogWorker } from './helpers/blog-worker.mjs';

let mailCalls = 0;
const fixture = await startBlogWorker(async request => {
  const host = new URL(request.url).hostname;
  if (host === 'challenges.cloudflare.com') return Response.json({ success: true });
  if (host === 'api.resend.com') {
    mailCalls += 1;
    return Response.json({ id: 'simulated-acceptance' });
  }
  return new Response(null, { status: 503 });
});
const { db, account, request } = fixture;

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
} finally {
  await fixture.close();
}
