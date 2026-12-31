import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { SELECTED_WRITING_IDS, getShowcaseLayoutMode, selectFeaturedPosts } from '../src/utils/home.ts';
import { formatMessage, getLocaleForLang } from '../src/utils/i18n-helpers.ts';
import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH } from '../src/utils/password.ts';
import { startBlogWorker } from './helpers/blog-worker.mjs';

function loadUiDictionary() {
  const source = readFileSync('src/i18n/ui.ts', 'utf8')
    .replace(/^import\s+[^\r\n]+;?\r?\n/, '')
    .replace(/export const /g, 'const ')
    .replace(/as const;?/, ';');
  return runInNewContext(`${source}\nui;`, { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH });
}
const ui = loadUiDictionary();

test('R04: selectFeaturedPosts preserves config order, deduplicates, skips missing, and handles empty inputs', () => {
  assert.deepEqual([...SELECTED_WRITING_IDS], [11, 10, 7]);

  const samplePosts = [
    { id: 12, title: 'Newest 12' },
    { id: 7, title: 'Post 7' },
    { id: 11, title: 'Post 11' },
    { id: 10, title: 'Post 10' },
    { id: 3, title: 'Oldest 3' },
  ];

  // Normal order differs from source post order
  assert.deepEqual(
    selectFeaturedPosts(samplePosts).map(p => p.id),
    [11, 10, 7],
  );

  // Duplicates keep first occurrence only
  assert.deepEqual(
    selectFeaturedPosts(samplePosts, [10, 11, 10, 7, 11]).map(p => p.id),
    [10, 11, 7],
  );

  // Partial missing skipped
  assert.deepEqual(
    selectFeaturedPosts(samplePosts, [99, 10, 88, 7]).map(p => p.id),
    [10, 7],
  );

  // All missing returns empty
  assert.deepEqual(selectFeaturedPosts(samplePosts, [99, 100]), []);

  // Empty config or empty posts returns empty
  assert.deepEqual(selectFeaturedPosts(samplePosts, []), []);
  assert.deepEqual(selectFeaturedPosts([], [11, 10, 7]), []);
});

test('R01: showcase layout mode activates dual mode only for exactly two items', () => {
  assert.equal(getShowcaseLayoutMode(0), 'empty');
  assert.equal(getShowcaseLayoutMode(1), 'standard');
  assert.equal(getShowcaseLayoutMode(2), 'dual');
  assert.equal(getShowcaseLayoutMode(3), 'standard');
  assert.equal(getShowcaseLayoutMode(4), 'standard');
  assert.equal(getShowcaseLayoutMode(5), 'standard');
});

test('R06: all 5 languages share identical keys, placeholders, and interpolation order', () => {
  const langs = ['en', 'zh', 'zh-tw', 'ja', 'de'];
  const baseKeys = Object.keys(ui.en).sort();

  for (const lang of langs) {
    const dict = ui[lang];
    assert.ok(dict, `Missing dictionary for ${lang}`);
    assert.deepEqual(Object.keys(dict).sort(), baseKeys, `Key mismatch in ${lang}`);

    for (const key of baseKeys) {
      const enPlaceholders = [...ui.en[key].matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
      const langPlaceholders = [...dict[key].matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
      assert.deepEqual(langPlaceholders, enPlaceholders, `Placeholder mismatch for ${lang}.${key}`);
    }
  }

  assert.equal(ui.en['home.view_project'], 'View Project');
  assert.equal(ui.en['home.selected_writing'], 'Selected Engineering Writing');
  assert.equal(ui.en['home.read_more'], 'Read More');
  assert.equal(ui.en['res.download'], 'Open Project');
  assert.equal(ui.en['res.github'], 'View on GitHub');
  assert.equal(ui.en['admin.setting_show_guestbook_nav'], 'Show Guestbook in navigation');

  assert.equal(formatMessage(ui.en['home.showcase_link'], { index: 1, total: 2 }), 'View project 1 of 2');
  assert.equal(formatMessage(ui.ja['home.showcase_link'], { index: 1, total: 2 }), '全2件中1件目のプロジェクトを見る');
  assert.equal(formatMessage(ui.de['res.card_link'], { name: 'NanoMesh' }), 'NanoMesh ansehen');
  assert.equal(getLocaleForLang('de'), 'de-DE');
  assert.equal(getLocaleForLang('ja'), 'ja-JP');
  assert.equal(getLocaleForLang('zh-tw'), 'zh-TW');
});

const fixture = await startBlogWorker();
const { db, account, request, statement } = fixture;

try {
  await test('R01 & R02: showcase renders 0..5 items correctly, dual equal-weight mode for 2 items, and follows order/targets', async () => {
    await db.prepare('DELETE FROM showcase').run();
    const emptyHtml = await (await request('/', { cookie: 'lang=en' })).text();
    assert.ok(!emptyHtml.includes('data-showcase-mode='));

    const insertItems = async (items) => {
      await db.prepare('DELETE FROM showcase').run();
      for (const item of items) {
        await statement(
          'INSERT INTO showcase (image_url, link_url, display_order) VALUES (?, ?, ?)',
          item.image, item.link, item.order,
        ).run();
      }
    };

    // 2 items -> dual mode
    await insertItems([
      { image: '/img/a.png', link: '/resources/6', order: 1 },
      { image: '/img/b.png', link: '/resources/4', order: 2 },
    ]);
    const dualHtml = await (await request('/', { cookie: 'lang=en' })).text();
    assert.ok(dualHtml.includes('data-showcase-mode="dual"'));
    assert.equal(dualHtml.match(/View Project/g)?.length, 2);
    assert.ok(!dualHtml.includes('Showcase Hero'));
    assert.ok(!dualHtml.includes('Showcase Sub'));
    assert.ok(dualHtml.includes('aria-label="View project 1 of 2"'));
    assert.ok(dualHtml.includes('aria-label="View project 2 of 2"'));
    const idx6 = dualHtml.indexOf('href="/resources/6"');
    const idx4 = dualHtml.indexOf('href="/resources/4"');
    assert.ok(idx6 > 0 && idx4 > idx6);

    // Swap order -> targets follow DB
    await insertItems([
      { image: '/img/b.png', link: '/resources/4', order: 1 },
      { image: '/img/a.png', link: '/resources/6', order: 2 },
    ]);
    const swappedHtml = await (await request('/', { cookie: 'lang=en' })).text();
    assert.ok(swappedHtml.indexOf('href="/resources/4"') < swappedHtml.indexOf('href="/resources/6"'));

    // 1, 3, 4, 5 items -> standard layout preserved without truncation
    for (const count of [1, 3, 4, 5]) {
      const items = Array.from({ length: count }, (_, i) => ({
        image: `/img/s${i + 1}.png`,
        link: `/resources/${i + 10}`,
        order: i + 1,
      }));
      await insertItems(items);
      const html = await (await request('/', { cookie: 'lang=en' })).text();
      assert.ok(html.includes('data-showcase-mode="standard"'), `count=${count}`);
      assert.equal(html.match(/class="showcase-card /g)?.length, count, `count=${count}`);
      assert.ok(!html.includes('Showcase Hero'));
      assert.ok(!html.includes('Showcase Sub'));
    }
  });

  await test('R03: show_guestbook_nav enforces strict 0/1 validation, atomic batching, admin auth, and nav toggle', async () => {
    const userCookie = await account('r03-user');
    const adminCookie = await account('r03-admin');
    await statement("UPDATE users SET role = 'admin' WHERE id = ?", 'r03-admin').run();

    // Non-admin rejected
    assert.equal((await request('/api/admin/settings')).status, 401);
    assert.equal((await request('/api/admin/settings', { cookie: userCookie })).status, 403);
    assert.equal((await request('/api/admin/settings', {
      method: 'POST', cookie: userCookie, json: { settings: { show_guestbook_nav: '1' } },
    })).status, 403);

    // Default value is '0' -> nav hidden, /guestbook still reachable
    const initialGet = await (await request('/api/admin/settings', { cookie: adminCookie })).json();
    assert.equal(initialGet.success, true);
    assert.equal(initialGet.settings.show_guestbook_nav, '0');

    const hiddenHtml = await (await request('/', { cookie: 'lang=en' })).text();
    assert.ok(!hiddenHtml.includes('href="/guestbook"'));
    assert.equal((await request('/guestbook', { cookie: 'lang=en' })).status, 200);

    // Missing key falls back to hidden
    await db.prepare("DELETE FROM settings WHERE key = 'show_guestbook_nav'").run();
    const missingHtml = await (await request('/', { cookie: 'lang=en' })).text();
    assert.ok(!missingHtml.includes('href="/guestbook"'));

    // Invalid values and unknown keys rejected
    for (const badPayload of [
      { show_guestbook_nav: 2 },
      { show_guestbook_nav: '2' },
      { show_guestbook_nav: -1 },
      { show_guestbook_nav: 'true' },
      { show_guestbook_nav: true },
      { show_guestbook_nav: '01' },
      { show_guestbook_nav: '' },
      { unknown_setting_key: '1' },
    ]) {
      const res = await request('/api/admin/settings', {
        method: 'POST', cookie: adminCookie, json: { settings: badPayload },
      });
      assert.equal(res.status, 400, JSON.stringify(badPayload));
    }

    // Mixed valid + invalid batch must NOT partially write
    const mixed1 = await request('/api/admin/settings', {
      method: 'POST', cookie: adminCookie,
      json: { settings: { max_user_complaints_daily: '9', show_guestbook_nav: '2' } },
    });
    assert.equal(mixed1.status, 400);
    assert.equal(
      await db.prepare("SELECT value FROM settings WHERE key = 'max_user_complaints_daily'").first('value'),
      '5',
    );

    const mixed2 = await request('/api/admin/settings', {
      method: 'POST', cookie: adminCookie,
      json: { settings: { show_guestbook_nav: '1', max_user_complaints_daily: '-3' } },
    });
    assert.equal(mixed2.status, 400);
    assert.equal(
      await db.prepare("SELECT value FROM settings WHERE key = 'show_guestbook_nav'").first('value'),
      null,
    );

    // Valid numeric 1 stores string '1' and enables desktop + mobile nav
    const enableRes = await request('/api/admin/settings', {
      method: 'POST', cookie: adminCookie, json: { settings: { show_guestbook_nav: 1 } },
    });
    assert.equal(enableRes.status, 200);
    assert.equal(
      await db.prepare("SELECT value FROM settings WHERE key = 'show_guestbook_nav'").first('value'),
      '1',
    );
    const shownHtml = await (await request('/', { cookie: 'lang=en' })).text();
    assert.equal(shownHtml.match(/href="\/guestbook"/g)?.length, 2);

    // Valid numeric 0 stores string '0' and hides nav again
    const disableRes = await request('/api/admin/settings', {
      method: 'POST', cookie: adminCookie, json: { settings: { show_guestbook_nav: 0 } },
    });
    assert.equal(disableRes.status, 200);
    assert.equal(
      await db.prepare("SELECT value FROM settings WHERE key = 'show_guestbook_nav'").first('value'),
      '0',
    );
    const hiddenAgainHtml = await (await request('/', { cookie: 'lang=en' })).text();
    assert.ok(!hiddenAgainHtml.includes('href="/guestbook"'));
  });

  await test('R04: Selected Engineering Writing renders between showcase and Latest Posts in configured order', async () => {
    await db.prepare('DELETE FROM blog_posts').run();
    await db.prepare('DELETE FROM showcase').run();
    await statement(
      'INSERT INTO showcase (image_url, link_url, display_order) VALUES (?, ?, ?)',
      '/img/p1.png', '/resources/6', 1,
    ).run();
    await statement(
      'INSERT INTO showcase (image_url, link_url, display_order) VALUES (?, ?, ?)',
      '/img/p2.png', '/resources/4', 2,
    ).run();

    // No matching selected IDs -> section hidden
    await statement(
      "INSERT INTO blog_posts (id, title, summary, content, created_at) VALUES (20, 'Unselected Post', 'Sum', 'Body', '2026-06-01 00:00:00')",
    ).run();
    const noSelectedHtml = await (await request('/', { cookie: 'lang=en' })).text();
    assert.ok(!noSelectedHtml.includes('id="selected-writing"'));
    assert.ok(noSelectedHtml.includes('Unselected Post'));

    // Insert 7, 10, 11 with chronological order opposite to [11, 10, 7]
    await db.batch([
      statement("INSERT INTO blog_posts (id, title, summary, thumbnail_url, content, created_at) VALUES (7, 'Article Seven', 'Sum 7', '/thumb7.png', 'Body 7', '2026-09-01 00:00:00')"),
      statement("INSERT INTO blog_posts (id, title, summary, thumbnail_url, content, created_at) VALUES (10, 'Article Ten', NULL, NULL, 'Body 10', '2026-08-01 00:00:00')"),
      statement("INSERT INTO blog_posts (id, title, summary, thumbnail_url, content, created_at) VALUES (11, 'Article Eleven', 'Sum 11', '/thumb11.png', 'Body 11', '2026-07-01 00:00:00')"),
    ]);

    const html = await (await request('/', { cookie: 'lang=en' })).text();
    const showcasePos = html.indexOf('data-showcase-mode="dual"');
    const selectedPos = html.indexOf('id="selected-writing"');
    const latestPos = html.indexOf('Latest Posts');
    assert.ok(showcasePos > 0 && selectedPos > showcasePos && latestPos > selectedPos);

    const selectedBlock = html.slice(selectedPos, latestPos);
    assert.ok(selectedBlock.indexOf('Article Eleven') < selectedBlock.indexOf('Article Ten'));
    assert.ok(selectedBlock.indexOf('Article Ten') < selectedBlock.indexOf('Article Seven'));

    // Latest Posts still includes all posts in descending created_at order: 7 -> 10 -> 11 -> 20
    const latestBlock = html.slice(latestPos);
    assert.ok(latestBlock.indexOf('Article Seven') < latestBlock.indexOf('Article Ten'));
    assert.ok(latestBlock.indexOf('Article Ten') < latestBlock.indexOf('Article Eleven'));
    assert.ok(latestBlock.indexOf('Article Eleven') < latestBlock.indexOf('Unselected Post'));
  });

  await test('R05 & R06: project detail actions validate independently and catalog removes legacy English labels', async () => {
    await db.prepare('DELETE FROM resources').run();
    await db.batch([
      statement("INSERT INTO resources (id, name, author, summary, github_url, download_url, created_at) VALUES (401, 'Both Links', 'Andrew', 'Has both', 'https://github.com/example/a', 'https://app.example.invalid', '2026-04-01 00:00:00')"),
      statement("INSERT INTO resources (id, name, author, summary, github_url, download_url, created_at) VALUES (402, 'Only Project', 'Andrew', 'Has project', NULL, '/downloads/tool.zip', '2026-04-02 00:00:00')"),
      statement("INSERT INTO resources (id, name, author, summary, github_url, download_url, created_at) VALUES (403, 'Only GitHub', 'Andrew', 'Has github', 'https://github.com/example/c', NULL, '2026-04-03 00:00:00')"),
      statement("INSERT INTO resources (id, name, author, summary, github_url, download_url, created_at) VALUES (404, 'No Watermark', 'Andrew', 'Invalid links', 'javascript:alert(1)', '/\\\\evil.com', '2026-04-04 00:00:00')"),
    ]);

    const bothHtml = await (await request('/resources/401', { cookie: 'lang=en' })).text();
    assert.ok(bothHtml.includes('Open Project'));
    assert.ok(bothHtml.includes('View on GitHub'));
    assert.ok(bothHtml.includes('href="https://app.example.invalid"'));
    assert.ok(bothHtml.includes('href="https://github.com/example/a"'));
    assert.ok(!bothHtml.includes('M4 16v1a2 2 0 002 2h12a2 2 0 002-2v-1'));
    assert.ok(!bothHtml.includes('Resource Logo'));

    const onlyProjectHtml = await (await request('/resources/402', { cookie: 'lang=en' })).text();
    assert.ok(onlyProjectHtml.includes('Open Project'));
    assert.ok(onlyProjectHtml.includes('href="/downloads/tool.zip"'));
    assert.ok(!onlyProjectHtml.includes('View on GitHub'));

    const onlyGithubHtml = await (await request('/resources/403', { cookie: 'lang=en' })).text();
    assert.ok(onlyGithubHtml.includes('View on GitHub'));
    assert.ok(!onlyGithubHtml.includes('Open Project'));

    const noneHtml = await (await request('/resources/404', { cookie: 'lang=en' })).text();
    assert.ok(!noneHtml.includes('Open Project'));
    assert.ok(!noneHtml.includes('View on GitHub'));
    assert.ok(!noneHtml.includes('javascript:alert'));

    // Catalog page in English & German: no hardcoded legacy labels, No Watermark preserved, newest first
    const listEn = await (await request('/resources', { cookie: 'lang=en' })).text();
    assert.ok(listEn.includes('Open Source Projects'));
    assert.ok(listEn.includes('No Watermark'));
    assert.ok(listEn.includes('aria-label="View No Watermark"'));
    assert.ok(!listEn.includes('Search Resources'));
    assert.ok(!listEn.includes('Sort Menu'));
    assert.ok(!listEn.includes('Go to No Watermark'));
    assert.ok(!listEn.includes('Resource Logo'));
    assert.ok(listEn.indexOf('No Watermark') < listEn.indexOf('Only GitHub'));
    assert.ok(listEn.indexOf('Only GitHub') < listEn.indexOf('Only Project'));
    assert.ok(listEn.indexOf('Only Project') < listEn.indexOf('Both Links'));

    const listDe = await (await request('/resources', { cookie: 'lang=de' })).text();
    assert.ok(listDe.includes('Open-Source-Projekte'));
    assert.ok(listDe.includes('aria-label="No Watermark ansehen"'));

    const detailDe = await (await request('/resources/401', { cookie: 'lang=de' })).text();
    assert.ok(detailDe.includes('Projekt öffnen'));
    assert.ok(detailDe.includes('Auf GitHub ansehen'));
  });
} finally {
  await fixture.close();
}
