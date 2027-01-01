import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { test } from 'node:test';

const read = file => readFileSync(file, 'utf8');
const migrations = readdirSync('migrations').filter(name => name.endsWith('.sql')).sort();
const baseline = read('docs/d1-baseline.sql');

function snapshot(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(read('schema.sql'));
  return db;
}

function integrity(db) {
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
}

test('fresh snapshot records the exact migration chain once and rejects nonempty databases', t => {
  const db = snapshot(t);
  db.exec(baseline);
  db.exec(baseline);
  assert.deepEqual(db.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(r => r.name), migrations);
  integrity(db);
  const used = snapshot(t);
  used.exec("INSERT INTO blog_posts(title,content) VALUES ('Synthetic','Local')");
  used.exec(baseline);
  assert.equal(used.prepare('SELECT count(*) AS n FROM d1_migrations').get().n, 0);
});

// Only the tables touched by the published migrations are needed for the old installation.
function legacyDatabase(t, namedId) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT UNIQUE);
    CREATE TABLE deleted_users(email TEXT PRIMARY KEY, expires_at DATETIME);
    CREATE TABLE email_verifications(email TEXT PRIMARY KEY);
    CREATE TABLE user_oauth_accounts(provider_email TEXT);
    CREATE TABLE comments(id INTEGER PRIMARY KEY, post_id TEXT, user_id TEXT, parent_id INTEGER,
      content TEXT, is_deleted INTEGER, created_at DATETIME);
    CREATE TABLE complaints(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT,
      target_type TEXT NOT NULL, target_id TEXT NOT NULL, reason TEXT NOT NULL, details TEXT NOT NULL,
      status TEXT DEFAULT 'pending', result TEXT, is_deleted_by_user INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE SET NULL);
    CREATE TABLE news(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, author TEXT DEFAULT 'Andrew Wang',
      thumbnail_url TEXT, cover_url TEXT, content TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO settings(key, value) VALUES ('max_user_complaints_daily', '5'), ('max_total_complaints_daily', '100');
    CREATE TABLE email_logs(${namedId ? 'id INTEGER PRIMARY KEY AUTOINCREMENT,' : ''}
      email TEXT NOT NULL, domain TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO email_logs(rowid,email,domain) VALUES
      (8,' Test@example.invalid ','example.invalid'),(15,'removed@example.invalid','example.invalid');
    DELETE FROM email_logs WHERE rowid=15;
    INSERT INTO news(title,content) VALUES ('Historical','Legacy');
    INSERT INTO complaints(target_type,target_id,reason,details,result) VALUES ('blog','1','r1','Body','Notes');
  `);
  return db;
}

function columnsAndIndexes(db, table) {
  const columns = db.prepare('SELECT * FROM pragma_table_info(?) ORDER BY cid').all(table);
  const foreignKeys = db.prepare('SELECT * FROM pragma_foreign_key_list(?)').all(table);
  const indexes = db.prepare(`SELECT name, sql FROM sqlite_schema
    WHERE type='index' AND tbl_name=? AND sql IS NOT NULL ORDER BY name`).all(table);
  return { columns, foreignKeys, indexes: indexes.map(({ sql }) => sql.replace(/\s+/g, ' ')) };
}

test('0007 preserves each existing settings timestamp, including NULL', t => {
  const db = snapshot(t);
  db.exec(`
    UPDATE settings SET value = '1', updated_at = '2020-01-02 03:04:05' WHERE key = 'show_guestbook_nav';
    UPDATE settings SET value = '7', updated_at = '2021-02-03 04:05:06' WHERE key = 'max_user_complaints_daily';
    UPDATE settings SET value = '140', updated_at = NULL WHERE key = 'max_total_complaints_daily';
    INSERT INTO settings VALUES ('email_daily_limit', '28', '2022-03-04 05:06:07.123');
  `);
  const rows = () => db.prepare('SELECT key, value, updated_at FROM settings ORDER BY key').all();
  const before = rows();
  const schema = columnsAndIndexes(db, 'settings');
  db.exec(read('migrations/0007_settings_updated_at.sql'));
  assert.deepEqual(rows(), before);
  assert.deepEqual(columnsAndIndexes(db, 'settings'), schema);
  integrity(db);
});

for (const namedId of [false, true]) {
  test('legacy upgrade and backup restore with ' + (namedId ? 'named id' : 'implicit rowid'), async t => {
    const fresh = snapshot(t);
    const db = legacyDatabase(t, namedId);
    for (const file of migrations) db.exec(read(join('migrations', file)));
    assert.deepEqual(db.prepare('SELECT key FROM settings WHERE datetime(updated_at) IS NULL').all(), []);
    integrity(db);
    for (const table of ['comments', 'complaints', 'news', 'email_logs', 'deleted_users',
      'session_revocations', 'webauthn_challenges', 'settings']) {
      assert.deepEqual(columnsAndIndexes(db, table), columnsAndIndexes(fresh, table), table);
    }
    const folder = mkdtempSync(join(tmpdir(), 'blog-backup-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, 'restored.sqlite');
    await backup(db, file);
    const restored = new DatabaseSync(file);
    try {
      integrity(restored);
      const row = restored.prepare('SELECT * FROM email_logs').all();
      assert.equal(row.length, 1);
      assert.equal(row[0].id, 8);
      assert.equal(row[0].email, 'test@example.invalid');
      assert.equal(row[0].delivery_status, 'accepted');
      assert.equal(restored.prepare("INSERT INTO email_logs(email,domain) VALUES ('a@example.invalid','example.invalid')")
        .run().lastInsertRowid, namedId ? 16 : 9);
      const article = restored.prepare('SELECT * FROM news').get();
      assert.equal(article.content_kind, 'legacy');
      assert.equal(article.source_url, null);
      const complaint = restored.prepare('SELECT * FROM complaints').get();
      assert.ok(complaint.retention_until);
      assert.equal(complaint.details, 'Body');
      assert.equal(complaint.result, 'Notes');
      const settingsRows = Object.fromEntries(
        restored.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]),
      );
      assert.equal(settingsRows.show_guestbook_nav, '0');
      assert.equal(settingsRows.max_user_complaints_daily, '5');
      assert.equal(settingsRows.max_total_complaints_daily, '100');
      // Settings update with updated_at must succeed on upgraded legacy tables, and 0006 must not overwrite it
      restored.exec("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('show_guestbook_nav', '1', CURRENT_TIMESTAMP)");
      restored.exec(read('migrations/0006_guestbook_nav_setting.sql'));
      const updatedToggle = restored.prepare("SELECT value, updated_at FROM settings WHERE key = 'show_guestbook_nav'").get();
      assert.equal(updatedToggle.value, '1');
      assert.ok(updatedToggle.updated_at);
    } finally {
      restored.close();
    }
  });
}

test('document links resolve and the declared Node minimum matches Astro', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json')).packages;
  assert.equal(pkg.engines.node, lock[''].engines.node);
  assert.equal(pkg.engines.node, lock['node_modules/astro'].engines.node);
  for (const file of ['README.md', 'docs/d1.md', '.github/CONTRIBUTING.md']) {
    for (const [, href] of read(file).matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https?:/.test(href)) continue;
      const [path, anchor] = href.split('#');
      const target = path ? resolve(dirname(file), path) : file;
      assert.ok(statSync(target), href);
      if (anchor) {
        const headings = [...read(target).matchAll(/^#+ (.+)$/gm)].map(m => m[1].toLowerCase().replaceAll(' ', '-'));
        assert.ok(headings.includes(anchor), href);
      }
    }
  }
});

// Run the actual CLI in an empty cwd with an isolated environment and a mock-only fetch.
test('news CLI distinguishes publication, duplicates and failures, retaining feed attribution', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'blog-feed-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = new URL('../scripts/fetch-daily-news.mjs', import.meta.url).href;
  for (const [status, exit, message] of [
    [201, 0, 'Published news ID'], [200, 0, 'already exist'], [503, 1, 'Publication failed'],
  ]) {
    const mock = `
      globalThis.fetch = async (url, options) => {
        if (url.startsWith('https://feeds.arstechnica.com/')) {
          return new Response('<item><title>AI news</title><link>https://arstechnica.com/fixture</link>' +
            '<description>Local sample</description><pubDate>2026-01-02T00:00:00Z</pubDate></item>');
        }
        if (url.startsWith('https://generativelanguage.googleapis.com/')) {
          return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Summary' }] } }] });
        }
        if (url !== 'https://example.invalid/api/internal/news') throw Error('Unexpected destination');
        console.log(options.body);
        return Response.json({ success: ${status < 400}, id: 1, skipped: ${status === 200} }, { status: ${status} });
      };
      await import(${JSON.stringify(script)});
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', mock], {
      cwd, encoding: 'utf8', timeout: 10000,
      env: { SITE_URL: 'https://example.invalid', CRON_SECRET: 'fixture', GEMINI_API_KEY: 'fixture' },
    });
    assert.equal(result.status, exit, result.stderr);
    assert.ok((result.stdout + result.stderr).includes(message));
    const payload = JSON.parse(result.stdout.split('\n').find(line => line.startsWith('{')));
    assert.equal(payload.source_name, 'Ars Technica');
    assert.equal(payload.source_url, 'https://arstechnica.com/fixture');
    assert.equal(payload.source_published_at, '2026-01-02T00:00:00.000Z');
    assert.equal(payload.content_kind, 'ai_digest');
    assert.equal(payload.content, 'Summary');
  }
});

test('news CLI advances only after an explicit duplicate, even if a committed response is lost', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'blog-feed-outcome-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = new URL('../scripts/fetch-daily-news.mjs', import.meta.url).href;
  for (const [outcomes, exit, attempts, writes] of [
    [['lost', 'published'], 1, 1, 1],
    [['failed', 'published'], 1, 1, 0],
    [['invalid', 'published'], 1, 1, 0],
    [['duplicate', 'lost', 'published'], 1, 2, 1],
    [['duplicate', 'failed', 'published'], 1, 2, 0],
    [['duplicate', 'published', 'published'], 0, 2, 1],
    [['duplicate', 'duplicate'], 0, 2, 0],
  ]) {
    const mock = `
      const outcomes = ${JSON.stringify(outcomes)};
      globalThis.fetch = async (url, options) => {
        if (url.startsWith('https://feeds.arstechnica.com/')) {
          return new Response(outcomes.map((_, i) =>
            '<item><title>AI update</title><link>https://arstechnica.com/item-' + i + '</link></item>'
          ).join(''));
        }
        if (url !== 'https://example.invalid/api/internal/news') throw Error('Unexpected destination');
        console.log('attempt ' + JSON.parse(options.body).source_url);
        const outcome = outcomes.shift();
        if (outcome === 'failed') return new Response(null, { status: 503 });
        if (outcome === 'invalid') return new Response('incomplete', { status: 201 });
        if (outcome === 'duplicate') return Response.json({ success: true, skipped: true, id: 1 });
        console.log('committed');
        if (outcome === 'lost') throw Error('Lost response after commit');
        return Response.json({ success: true, id: 2 }, { status: 201 });
      };
      await import(${JSON.stringify(script)});
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', mock], {
      cwd, encoding: 'utf8', timeout: 10000,
      env: { SITE_URL: 'https://example.invalid', CRON_SECRET: 'fixture' },
    });
    assert.equal(result.status, exit, outcomes.join(', ') + ' ' + result.stderr);
    assert.deepEqual(result.stdout.match(/^attempt .+$/gm),
      Array.from({ length: attempts }, (_, i) => 'attempt https://arstechnica.com/item-' + i));
    assert.equal(result.stdout.match(/^committed$/gm)?.length ?? 0, writes);
    if (exit) assert.doesNotMatch(result.stdout, /Published news ID|already exist/);
  }
});
