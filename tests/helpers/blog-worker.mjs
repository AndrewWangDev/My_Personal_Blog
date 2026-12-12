import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { createSignedSession } from '../../src/utils/session.ts';

const workerName = 'isolated-blog-ci';
const origin = 'http://127.0.0.1';
export const oauthClientId = 'isolated-oauth-client';

export async function startBlogWorker(outboundService = async () => new Response(null, { status: 503 })) {
  const root = resolve('dist/server');
  const config = JSON.parse(await readFile(resolve(root, 'wrangler.json'), 'utf8'));
  const main = resolve(root, config.main);
  const chunks = (await readdir(root, { recursive: true })).map(name => resolve(root, name))
    .filter(file => file.endsWith('.mjs') && file !== main);
  const secret = randomUUID();
  const newsSecret = randomUUID();
  const mf = new Miniflare(convertV4MiniflareOptions({
    name: workerName,
    modules: [main, ...chunks].map(path => ({ type: 'ESModule', path })),
    modulesRoot: root,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags ?? [],
    d1Databases: { DB: 'isolated-blog-ci-db' },
    kvNamespaces: { SESSION: 'isolated-blog-ci-kv' },
    bindings: {
      SESSION_SECRET: secret,
      CRON_SECRET: newsSecret,
      RESEND_API_KEY: randomUUID(),
      TURNSTILE_SECRET_KEY: randomUUID(),
      PUBLIC_GOOGLE_CLIENT_ID: oauthClientId,
      GITHUB_CLIENT_ID: oauthClientId,
      GITHUB_CLIENT_SECRET: randomUUID(),
    },
    assets: { directory: resolve(root, config.assets.directory), binding: 'ASSETS', run_worker_first: true },
    outboundService,
    host: '127.0.0.1',
    cf: false,
  }));

  try {
    const db = await mf.getD1Database('DB');
    const worker = await mf.getWorker(workerName);
    const schema = (await readFile('schema.sql', 'utf8')).replace(/--[^\r\n]*/g, '');
    await db.batch(schema.split(';').map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
    const statement = (sql, ...params) => db.prepare(sql).bind(...params);
    let requests = 0;

    return {
      db,
      statement,
      worker,
      close: () => mf.dispose(),
      async account(id, email = id + '@example.invalid') {
        await statement('INSERT INTO users (id, email, username) VALUES (?, ?, ?)', id, email, 'Test account').run();
        return 'user_session=' + await createSignedSession(id, secret);
      },
      async request(path, { cookie, method = 'GET', json, form, news = false } = {}) {
        const headers = { Origin: origin, 'CF-Connecting-IP': '192.0.2.' + (++requests % 240 + 1) };
        if (cookie) headers.Cookie = cookie;
        if (news) headers.Authorization = 'Bearer ' + newsSecret;
        let body;
        if (json) {
          headers['Content-Type'] = 'application/json';
          body = JSON.stringify(json);
        } else if (form) {
          const multipart = new Request(origin + path, { method, body: form });
          headers['Content-Type'] = multipart.headers.get('Content-Type');
          body = await multipart.arrayBuffer();
        }
        return worker.fetch(origin + path, { method, headers, redirect: 'manual', body });
      },
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

export async function addSavedItems(fixture, owner, count) {
  const { db, statement } = fixture;
  // The two kinds have separate cursors even when all saves have the same timestamp.
  for (let id = 1; id <= count; id += 1) {
    await db.batch([
      statement("INSERT INTO blog_posts (id, title, content) VALUES (?, ?, 'Test')", id, 'Saved post ' + id),
      statement("INSERT INTO resources (id, name, summary) VALUES (?, ?, 'Test')", id, 'Saved resource ' + id),
      statement("INSERT INTO interactions (user_id, target_type, target_id, created_at) VALUES (?, 'post_bookmark', ?, '2025-01-01 00:00:00')",
        owner, id === 3 ? '3' : 'blog_' + id),
      statement("INSERT INTO interactions (user_id, target_type, target_id, created_at) VALUES (?, 'resource_bookmark', ?, '2025-01-01 00:00:00')",
        owner, id === 3 ? '3' : 'res_' + id),
    ]);
  }
}
