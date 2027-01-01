import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInContext, runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import {
  SELECTED_WRITING_IDS,
  extractShowcaseResourceId,
  formatShowcaseProjectAriaLabel,
  getShowcaseLayoutMode,
  selectFeaturedPosts,
} from '../src/utils/home.ts';
import { parseResourceTags } from '../src/utils/resource-tags.ts';
import { createSortMenuController } from '../src/utils/sort-menu.ts';
import { resolveOgImageMetadata } from '../src/utils/og-image.ts';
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

test('R08: extractShowcaseResourceId and formatShowcaseProjectAriaLabel strictly validate origin and resource path', () => {
  assert.equal(extractShowcaseResourceId('/resources/6'), 6);
  assert.equal(extractShowcaseResourceId('/resources/6/'), 6);
  assert.equal(extractShowcaseResourceId('/resources/4?ref=home#top'), 4);
  assert.equal(extractShowcaseResourceId('https://andrewwangdev.com/resources/6'), 6);
  assert.equal(extractShowcaseResourceId('https://andrewwangdev.com/resources/4/?v=1#sec'), 4);
  // Reject foreign origin, spoofed domain substring, http downgrade, non-resource routes, invalid URLs
  assert.equal(extractShowcaseResourceId('https://evil.example/resources/6'), null);
  assert.equal(extractShowcaseResourceId('https://andrewwangdev.com.evil.example/resources/6'), null);
  assert.equal(extractShowcaseResourceId('http://andrewwangdev.com/resources/6'), null);
  assert.equal(extractShowcaseResourceId('/blog/6'), null);
  assert.equal(extractShowcaseResourceId('/resources'), null);
  assert.equal(extractShowcaseResourceId('/resources/0'), null);
  assert.equal(extractShowcaseResourceId('/resources/6/edit'), null);
  assert.equal(extractShowcaseResourceId('/resources/abc'), null);
  assert.equal(extractShowcaseResourceId('javascript:alert(1)'), null);
  assert.equal(extractShowcaseResourceId('/\\evil.com/resources/6'), null);

  assert.equal(
    formatShowcaseProjectAriaLabel('View Project', 'NanoMesh', 'View project 1 of 2'),
    'View Project — NanoMesh',
  );
  assert.equal(
    formatShowcaseProjectAriaLabel('View Project', '   ', 'View project 1 of 2'),
    'View project 1 of 2',
  );
  assert.equal(
    formatShowcaseProjectAriaLabel('View Project', null, 'View project 2 of 2'),
    'View project 2 of 2',
  );
});

test('R09: parseResourceTags handles malformed, non-array, and mixed inputs', () => {
  for (const bad of [null, undefined, '', '   ', '{broken', 'null', '123', 'true', 'false', '"str"', '{"a":1}', '[]']) {
    assert.deepEqual(parseResourceTags(bad), [], `Expected empty for ${String(bad)}`);
  }
  assert.deepEqual(
    parseResourceTags('[1, "Alpha", null, "Beta", {"x":1}, true, "Gamma", "Delta"]'),
    ['Alpha', 'Beta', 'Gamma', 'Delta'],
  );
});

test('R10: createSortMenuController prevents stale close timers, cancels RAF, and manages focus/a11y state', () => {
  function createFakeClock() {
    let now = 0;
    let nextId = 1;
    const timeouts = new Map();
    const rafs = new Map();
    return {
      timers: {
        setTimeout: (fn, ms) => {
          const id = nextId++;
          timeouts.set(id, { fn, runAt: now + ms });
          return id;
        },
        clearTimeout: (id) => { timeouts.delete(id); },
        requestAnimationFrame: (fn) => {
          const id = nextId++;
          rafs.set(id, fn);
          return id;
        },
        cancelAnimationFrame: (id) => { rafs.delete(id); },
      },
      pendingTimeouts: () => timeouts.size,
      pendingRafs: () => rafs.size,
      advance(ms) {
        now += ms;
        for (const [id, entry] of [...timeouts.entries()]) {
          if (entry.runAt <= now) {
            timeouts.delete(id);
            entry.fn();
          }
        }
      },
      flushRafs() {
        for (const [id, fn] of [...rafs.entries()]) {
          rafs.delete(id);
          fn();
        }
      },
    };
  }

  function makeEl(initialClasses = []) {
    const classes = new Set(initialClasses);
    const attrs = new Map();
    let focused = 0;
    return {
      attrs,
      get focusCount() { return focused; },
      focus() { focused += 1; },
      setAttribute(k, v) { attrs.set(k, v); },
      removeAttribute(k) { attrs.delete(k); },
      classList: {
        add: (...t) => t.forEach((x) => classes.add(x)),
        remove: (...t) => t.forEach((x) => classes.delete(x)),
        contains: (t) => classes.has(t),
      },
    };
  }

  const clock = createFakeClock();
  const trigger = makeEl();
  const menu = makeEl(['hidden', 'opacity-0', 'translate-y-2']);
  const opt1 = { tabIndex: 0, dataset: { value: 'likes-desc' } };
  const opt2 = { tabIndex: 0, dataset: { value: 'time-asc' } };
  const insideNode = { id: 'inside' };
  const outsideNode = { id: 'outside' };
  const selections = [];

  const ctrl = createSortMenuController({
    dropdown: { contains: (n) => n === insideNode },
    trigger,
    menu,
    options: [opt1, opt2],
    timers: clock.timers,
    onSelect: (v) => selections.push(v),
  });

  // Initial closed state
  assert.equal(ctrl.isOpen(), false);
  assert.equal(trigger.attrs.get('aria-expanded'), 'false');
  assert.equal(menu.attrs.get('aria-hidden'), 'true');
  assert.equal(opt1.tabIndex, -1);

  // Scenario 1: closed -> click blank -> open within 100ms -> pass 300ms -> stays open
  ctrl.handleDocumentClick(outsideNode);
  assert.equal(clock.pendingTimeouts(), 0);
  clock.advance(80);
  ctrl.open();
  clock.flushRafs();
  assert.equal(ctrl.isOpen(), true);
  assert.equal(menu.classList.contains('hidden'), false);
  assert.equal(menu.classList.contains('opacity-0'), false);
  assert.equal(opt1.tabIndex, 0);
  clock.advance(350);
  assert.equal(ctrl.isOpen(), true);
  assert.equal(menu.classList.contains('hidden'), false);

  // Scenario 2: close -> immediate reopen within 100ms -> pass old 300ms deadline -> stays open
  ctrl.close();
  assert.equal(ctrl.isOpen(), false);
  assert.equal(opt1.tabIndex, -1);
  assert.equal(clock.pendingTimeouts(), 1);
  clock.advance(100);
  ctrl.open();
  assert.equal(clock.pendingTimeouts(), 0);
  clock.flushRafs();
  clock.advance(300);
  assert.equal(ctrl.isOpen(), true);
  assert.equal(menu.classList.contains('hidden'), false);

  // Scenario 3: option select closes once + restores focus -> immediate reopen stays open
  const focusBeforeSelect = trigger.focusCount;
  ctrl.selectOption(opt1);
  assert.deepEqual(selections, ['likes-desc']);
  assert.equal(ctrl.isOpen(), false);
  assert.equal(trigger.focusCount, focusBeforeSelect + 1);
  assert.equal(clock.pendingTimeouts(), 1);
  ctrl.handleDocumentClick(outsideNode); // already closed -> no duplicate timer
  assert.equal(clock.pendingTimeouts(), 1);
  clock.advance(50);
  ctrl.open();
  clock.flushRafs();
  clock.advance(350);
  assert.equal(ctrl.isOpen(), true);
  assert.equal(menu.classList.contains('hidden'), false);

  // Scenario 4: rapid consecutive toggles
  ctrl.toggle();
  ctrl.toggle();
  ctrl.toggle();
  ctrl.toggle();
  clock.flushRafs();
  clock.advance(400);
  assert.equal(ctrl.isOpen(), true);
  assert.equal(menu.classList.contains('hidden'), false);

  // Scenario 5: close before open RAF executes cancels RAF
  ctrl.close();
  clock.advance(350);
  assert.equal(menu.classList.contains('hidden'), true);
  ctrl.open();
  ctrl.open(); // A repeated open must leave the first frame scheduled.
  assert.equal(clock.pendingRafs(), 1);
  ctrl.close();
  assert.equal(clock.pendingRafs(), 0);
  clock.flushRafs();
  assert.equal(menu.classList.contains('opacity-0'), true);
  clock.advance(300);
  assert.equal(menu.classList.contains('hidden'), true);

  // Scenario 6: Escape closes & returns focus; outside click does NOT steal focus
  ctrl.open();
  clock.flushRafs();
  const focusBeforeEsc = trigger.focusCount;
  assert.equal(ctrl.handleKeyDown('Escape'), true);
  assert.equal(ctrl.isOpen(), false);
  assert.equal(trigger.focusCount, focusBeforeEsc + 1);
  clock.advance(300);

  ctrl.open();
  clock.flushRafs();
  const focusBeforeOutside = trigger.focusCount;
  ctrl.handleDocumentClick(outsideNode);
  assert.equal(ctrl.isOpen(), false);
  assert.equal(trigger.focusCount, focusBeforeOutside);
  // A fading option may still deliver a click after the menu has closed.
  for (const delay of [0, 90, 299]) {
    ctrl.open();
    clock.flushRafs();
    ctrl.handleKeyDown('Escape');
    clock.advance(delay);
    const count = selections.length;
    ctrl.selectOption(opt2);
    assert.equal(selections.length, count);
    assert.equal(menu.attrs.has('inert'), true);
    ctrl.open();
    assert.equal(menu.attrs.has('inert'), false);
    ctrl.selectOption(opt2);
    assert.equal(selections.length, count + 1);
    assert.equal(selections.at(-1), 'time-asc');
  }
  ctrl.destroy();
});

test('R11: resolveOgImageMetadata outputs verified dimensions only for default card and secureUrl only for HTTPS', () => {
  const def = resolveOgImageMetadata(undefined, 'https://andrewwangdev.com');
  assert.deepEqual(def, {
    url: 'https://andrewwangdev.com/og-card-2026.png',
    secureUrl: 'https://andrewwangdev.com/og-card-2026.png',
    width: 1200,
    height: 630,
    type: 'image/png',
    isDefault: true,
  });

  const webp = resolveOgImageMetadata('https://cdn.andrewwangdev.com/thumb-10.webp', 'https://andrewwangdev.com');
  assert.deepEqual(webp, {
    url: 'https://cdn.andrewwangdev.com/thumb-10.webp',
    secureUrl: 'https://cdn.andrewwangdev.com/thumb-10.webp',
    isDefault: false,
  });

  const rel = resolveOgImageMetadata('/images/custom.png', 'https://andrewwangdev.com');
  assert.deepEqual(rel, {
    url: 'https://andrewwangdev.com/images/custom.png',
    secureUrl: 'https://andrewwangdev.com/images/custom.png',
    isDefault: false,
  });

  const httpOnly = resolveOgImageMetadata('http://example.invalid/cover.png', 'https://andrewwangdev.com');
  assert.deepEqual(httpOnly, {
    url: 'http://example.invalid/cover.png',
    isDefault: false,
  });

  for (const invalid of ['', '   ', 'javascript:alert(1)', '/\\evil.com/x.png', 'data:image/png;base64,abc']) {
    const fb = resolveOgImageMetadata(invalid, 'https://andrewwangdev.com');
    assert.equal(fb.url, 'https://andrewwangdev.com/og-card-2026.png');
    assert.equal(fb.width, 1200);
    assert.equal(fb.height, 630);
    assert.equal(fb.type, 'image/png');
  }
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

    // 2 items -> dual mode (unmatched resource IDs keep localized ordinal fallback)
    await db.prepare('DELETE FROM resources').run();
    await insertItems([
      { image: '/img/a.png', link: '/resources/6', order: 1 },
      { image: '/img/b.png', link: '/resources/4', order: 2 },
    ]);
    const dualHtml = await (await request('/', { cookie: 'lang=en' })).text();
    const dualSection = dualHtml.match(/<section[^>]*data-showcase-mode="dual"[\s\S]*?<\/section>/)?.[0] || '';
    assert.ok(dualSection.includes('data-showcase-mode="dual"'));
    assert.equal(dualSection.match(/<span>View Project<\/span>/g)?.length, 2);
    assert.equal(dualSection.match(/<a\b[^>]*class="showcase-card /g)?.length, 2);
    assert.ok(!dualHtml.includes('Showcase Hero'));
    assert.ok(!dualHtml.includes('Showcase Sub'));
    assert.ok(dualSection.includes('aria-label="View project 1 of 2"'));
    assert.ok(dualSection.includes('aria-label="View project 2 of 2"'));
    const idx6 = dualSection.indexOf('href="/resources/6"');
    const idx4 = dualSection.indexOf('href="/resources/4"');
    assert.ok(idx6 > 0 && idx4 > idx6);

    // R08: when matching resources exist, dual showcase announces localized action + project name
    await db.batch([
      statement("INSERT INTO resources (id, name, summary) VALUES (6, 'NanoMesh', 'Mesh')"),
      statement("INSERT INTO resources (id, name, summary) VALUES (4, 'Panic Design', 'Chaos')"),
      statement("INSERT INTO resources (id, name, summary) VALUES (9, '   ', 'Blank name')"),
    ]);
    await insertItems([
      { image: '/img/a.png', link: 'https://andrewwangdev.com/resources/6', order: 0 },
      { image: '/img/b.png', link: '/resources/4/?ref=home#top', order: 3 },
    ]);
    const namedDualHtml = await (await request('/', { cookie: 'lang=en' })).text();
    const namedSection = namedDualHtml.match(/<section[^>]*data-showcase-mode="dual"[\s\S]*?<\/section>/)?.[0] || '';
    assert.equal(namedSection.match(/<span>View Project<\/span>/g)?.length, 2);
    assert.equal(namedSection.match(/<a\b[^>]*class="showcase-card /g)?.length, 2);
    assert.ok(namedSection.includes('aria-label="View Project — NanoMesh"'));
    assert.ok(namedSection.includes('aria-label="View Project — Panic Design"'));
    assert.ok(namedSection.includes('href="https://andrewwangdev.com/resources/6"'));
    assert.ok(namedSection.includes('href="/resources/4/?ref=home#top"'));

    // Swap order + rename -> accessible names follow DB
    await statement("UPDATE resources SET name = 'NanoMesh Core' WHERE id = 6").run();
    await insertItems([
      { image: '/img/b.png', link: '/resources/4', order: 1 },
      { image: '/img/a.png', link: '/resources/6', order: 2 },
    ]);
    const swappedHtml = await (await request('/', { cookie: 'lang=en' })).text();
    const swappedSection = swappedHtml.match(/<section[^>]*data-showcase-mode="dual"[\s\S]*?<\/section>/)?.[0] || '';
    assert.ok(swappedSection.indexOf('aria-label="View Project — Panic Design"') < swappedSection.indexOf('aria-label="View Project — NanoMesh Core"'));
    assert.ok(swappedSection.indexOf('href="/resources/4"') < swappedSection.indexOf('href="/resources/6"'));

    // Foreign origin same path, blank name, and invalid URL fall back safely
    await insertItems([
      { image: '/img/a.png', link: 'https://evil.example/resources/6', order: 1 },
      { image: '/img/b.png', link: '/resources/9', order: 2 },
    ]);
    const fallbackHtml = await (await request('/', { cookie: 'lang=en' })).text();
    const fallbackSection = fallbackHtml.match(/<section[^>]*data-showcase-mode="dual"[\s\S]*?<\/section>/)?.[0] || '';
    assert.ok(fallbackSection.includes('aria-label="View project 1 of 2"'));
    assert.ok(fallbackSection.includes('aria-label="View project 2 of 2"'));

    await insertItems([
      { image: '/img/a.png', link: 'javascript:alert(1)', order: 1 },
      { image: '/img/b.png', link: '/resources/6', order: 2 },
    ]);
    const invalidLinkHtml = await (await request('/', { cookie: 'lang=en' })).text();
    const invalidSection = invalidLinkHtml.match(/<section[^>]*data-showcase-mode="dual"[\s\S]*?<\/section>/)?.[0] || '';
    assert.equal(invalidSection.match(/<a\b[^>]*class="showcase-card /g)?.length, 1);
    assert.ok(!invalidSection.includes('javascript:alert'));

    // 1, 3, 4, 5 items -> standard layout preserved without dual project-name rewrite
    for (const count of [1, 3, 4, 5]) {
      const items = Array.from({ length: count }, (_, i) => ({
        image: `/img/s${i + 1}.png`,
        link: i === 0 ? '/resources/6' : `/resources/${i + 10}`,
        order: i + 1,
      }));
      await insertItems(items);
      const html = await (await request('/', { cookie: 'lang=en' })).text();
      assert.ok(html.includes('data-showcase-mode="standard"'), `count=${count}`);
      assert.equal(html.match(/class="showcase-card /g)?.length, count, `count=${count}`);
      assert.ok(!html.includes('View Project — NanoMesh Core'), `count=${count}`);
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

  await test('R07, R09, R10, R11: Worker integration verifies unclamped selected summaries, malformed tags tolerance, sort a11y, and verified OG metadata', async () => {
    // R07: selected summaries have no line-clamp-2 while Latest Posts retains line-clamp-2
    await db.prepare('DELETE FROM blog_posts').run();
    await db.batch([
      statement(
        "INSERT INTO blog_posts (id, title, summary, thumbnail_url, content, created_at) VALUES (11, ?, ?, ?, 'Body 11', '2026-12-28 00:00:00')",
        'What “the first two photos” taught me about building NanoMesh',
        'Both models said the shortlist was complete, yet one of the two photos I’d asked for was missing. I replayed 33 requests in NanoMesh to see what changed when I reversed the model order.',
        'https://cdn.andrewwangdev.com/thumb-11.webp',
      ),
      statement(
        "INSERT INTO blog_posts (id, title, summary, thumbnail_url, content, created_at) VALUES (10, ?, ?, ?, 'Body 10', '2026-12-25 00:00:00')",
        'Three Bugs in Panic Design, Starting with a Refund at 14:01',
        'An empty hourly counter blocked a daily quota refund in Panic Design. The database query completed without an error.',
        'https://cdn.andrewwangdev.com/thumb-10.webp',
      ),
      statement(
        "INSERT INTO blog_posts (id, title, summary, thumbnail_url, content, created_at) VALUES (7, ?, ?, ?, 'Body 7', '2026-12-10 00:00:00')",
        'Debugging a Three-Second Chrome Freeze on One Laptop',
        'Chrome froze for three seconds on one laptop. Deferring Turnstile moved the pause from page load to the moment the dashboard looked ready.',
        null,
      ),
    ]);
    const homeHtml = await (await request('/', { cookie: 'lang=en' })).text();
    const selectedStart = homeHtml.indexOf('id="selected-writing"');
    const latestStart = homeHtml.indexOf('Latest Posts');
    const selectedSection = homeHtml.slice(selectedStart, latestStart);
    const latestSection = homeHtml.slice(latestStart);
    assert.ok(selectedSection.includes('replayed 33 requests in NanoMesh'));
    assert.ok(selectedSection.includes('completed without an error.'));
    assert.ok(selectedSection.includes('moment the dashboard looked ready.'));
    assert.ok(!/<p[^>]*line-clamp-2/.test(selectedSection), 'Selected writing summaries must not use line-clamp-2');
    assert.ok(/<p[^>]*line-clamp-2/.test(latestSection), 'Latest Posts summaries must retain line-clamp-2');

    // R09 & R10: malformed/non-array/mixed tags do not crash /resources or /resources/:id, 4th tag searchable, sort trigger a11y updated
    await db.prepare('DELETE FROM resources').run();
    const tagCases = [
      [501, 'TagNull', null],
      [502, 'TagEmpty', ''],
      [503, 'TagBroken', '{not-json'],
      [504, 'TagJsonNull', 'null'],
      [505, 'TagNumber', '42'],
      [506, 'TagBool', 'true'],
      [507, 'TagString', '"single"'],
      [508, 'TagObject', '{"a":1}'],
      [509, 'TagEmptyArr', '[]'],
      [510, 'TagMixed', '[1, "Alpha", null, "Beta", false, "Gamma", "DeltaSearchable"]'],
    ];
    for (const [id, name, tags] of tagCases) {
      await statement(
        "INSERT INTO resources (id, name, author, logo_url, cover_image_url, summary, tags, created_at) VALUES (?, ?, 'Andrew', ?, ?, 'Summary', ?, '2026-10-01 00:00:00')",
        id,
        name,
        id === 501 ? 'https://cdn.andrewwangdev.com/logo.webp' : null,
        id === 502 ? 'https://cdn.andrewwangdev.com/cover.webp' : (id === 503 ? 'javascript:alert(1)' : null),
        tags,
      ).run();
    }
    const catalogRes = await request('/resources', { cookie: 'lang=en' });
    assert.equal(catalogRes.status, 200);
    const catalogHtml = await catalogRes.text();
    for (const [, name] of tagCases) {
      assert.ok(catalogHtml.includes(name), `Missing resource ${name}`);
    }
    assert.ok(catalogHtml.includes('data-tags="alpha,beta,gamma,deltasearchable"'));
    assert.ok(!catalogHtml.includes('>DeltaSearchable<'));
    assert.ok(catalogHtml.includes('aria-controls="sort-menu"'));
    assert.ok(!catalogHtml.includes('aria-haspopup="listbox"'));

    const mixedDetailRes = await request('/resources/510', { cookie: 'lang=en' });
    assert.equal(mixedDetailRes.status, 200);
    const mixedDetailHtml = await mixedDetailRes.text();
    for (const expectedTag of ['Alpha', 'Beta', 'Gamma', 'DeltaSearchable']) {
      assert.ok(mixedDetailHtml.includes(`>${expectedTag}<`), `Detail missing tag ${expectedTag}`);
    }
    const objDetailRes = await request('/resources/508', { cookie: 'lang=en' });
    assert.equal(objDetailRes.status, 200);

    // R11: OG image metadata across home, about, blog #10, resource without cover (logo present), resource with cover, resource with invalid cover, and news
    const extractMeta = (html, attr, key) => {
      const m = html.match(new RegExp(`<meta\\s+${attr}="${key}"\\s+content="([^"]*)"`, 'g')) || [];
      return m.map((tag) => tag.match(/content="([^"]*)"/)?.[1]);
    };

    // Home -> default card 1200x630 image/png
    assert.deepEqual(extractMeta(homeHtml, 'property', 'og:image'), ['https://andrewwangdev.com/og-card-2026.png']);
    assert.deepEqual(extractMeta(homeHtml, 'property', 'og:image:secure_url'), ['https://andrewwangdev.com/og-card-2026.png']);
    assert.deepEqual(extractMeta(homeHtml, 'property', 'og:image:width'), ['1200']);
    assert.deepEqual(extractMeta(homeHtml, 'property', 'og:image:height'), ['630']);
    assert.deepEqual(extractMeta(homeHtml, 'property', 'og:image:type'), ['image/png']);
    assert.deepEqual(extractMeta(homeHtml, 'name', 'twitter:image'), ['https://andrewwangdev.com/og-card-2026.png']);

    // Blog #10 -> dynamic WebP omits unverified width/height/type
    const blog10Html = await (await request('/blog/10', { cookie: 'lang=en' })).text();
    assert.deepEqual(extractMeta(blog10Html, 'property', 'og:image'), ['https://cdn.andrewwangdev.com/thumb-10.webp']);
    assert.deepEqual(extractMeta(blog10Html, 'property', 'og:image:secure_url'), ['https://cdn.andrewwangdev.com/thumb-10.webp']);
    assert.deepEqual(extractMeta(blog10Html, 'name', 'twitter:image'), ['https://cdn.andrewwangdev.com/thumb-10.webp']);
    assert.deepEqual(extractMeta(blog10Html, 'property', 'og:image:width'), []);
    assert.deepEqual(extractMeta(blog10Html, 'property', 'og:image:height'), []);
    assert.deepEqual(extractMeta(blog10Html, 'property', 'og:image:type'), []);

    // Resource 501 (no cover, has logo) -> uses default card, NOT logo
    const resNoCoverHtml = await (await request('/resources/501', { cookie: 'lang=en' })).text();
    assert.deepEqual(extractMeta(resNoCoverHtml, 'property', 'og:image'), ['https://andrewwangdev.com/og-card-2026.png']);
    assert.deepEqual(extractMeta(resNoCoverHtml, 'property', 'og:image:width'), ['1200']);
    assert.ok(resNoCoverHtml.includes('https://cdn.andrewwangdev.com/logo.webp'), 'In-page logo must remain visible');

    // Resource 502 (valid cover) -> uses cover, omits width/height/type
    const resCoverHtml = await (await request('/resources/502', { cookie: 'lang=en' })).text();
    assert.deepEqual(extractMeta(resCoverHtml, 'property', 'og:image'), ['https://cdn.andrewwangdev.com/cover.webp']);
    assert.deepEqual(extractMeta(resCoverHtml, 'name', 'twitter:image'), ['https://cdn.andrewwangdev.com/cover.webp']);
    assert.deepEqual(extractMeta(resCoverHtml, 'property', 'og:image:width'), []);

    // Resource 503 (invalid cover) -> falls back safely to default card
    const resBadCoverHtml = await (await request('/resources/503', { cookie: 'lang=en' })).text();
    assert.deepEqual(extractMeta(resBadCoverHtml, 'property', 'og:image'), ['https://andrewwangdev.com/og-card-2026.png']);
    assert.deepEqual(extractMeta(resBadCoverHtml, 'property', 'og:image:width'), ['1200']);

    // News with invalid cover + valid thumbnail -> falls back to valid thumbnail
    await db.prepare('DELETE FROM news').run();
    await statement(
      "INSERT INTO news (id, title, author, cover_url, thumbnail_url, content) VALUES (701, 'News Fallback', 'Andrew', 'javascript:alert(1)', '/images/news-thumb.webp', 'Body')",
    ).run();
    const newsHtml = await (await request('/news/701', { cookie: 'lang=en' })).text();
    assert.deepEqual(extractMeta(newsHtml, 'property', 'og:image'), ['https://andrewwangdev.com/images/news-thumb.webp']);
    assert.deepEqual(extractMeta(newsHtml, 'name', 'twitter:image'), ['https://andrewwangdev.com/images/news-thumb.webp']);
    assert.deepEqual(extractMeta(newsHtml, 'property', 'og:image:width'), []);
  });

  await test('R09: full PUT preserves blank columns and still clears populated fields', async () => {
    const cookie = await account('r09-put');
    await statement("UPDATE users SET role = 'admin' WHERE id = ?", 'r09-put').run();
    const url = '/api/admin/resources';
    const row = () => db.prepare('SELECT * FROM resources WHERE id = 801').first();
    const put = (json) => request(url + '/801', { cookie, method: 'PUT', json });
    const defaults = {
      author: 'Andrew Wang', logo_url: null, cover_image_url: null, details: null,
      tags: '[]', github_url: null, download_url: null,
    };
    const blank = Object.fromEntries(Object.keys(defaults).map(key => [key, '']));
    const required = { name: 'Keep', summary: 'Summary' };
    const populated = {
      author: 'Author', logo_url: '/logo', cover_image_url: '/cover', details: '## Text  ',
      tags: '["Old"]', github_url: '/source', download_url: '/release',
    };
    const fields = Object.keys(defaults);
    const nulls = Object.fromEntries(fields.map(key => [key, null]));
    const seed = async (values) => {
      await statement(
        'INSERT OR REPLACE INTO resources (id, name, summary, author, logo_url, cover_image_url, details, tags, github_url, download_url, created_at) VALUES (801, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        required.name, required.summary, ...fields.map(key => values[key]), '2026-01-02 03:04:05',
      ).run();
    };

    for (const oldValue of ['', null, '   ']) {
      await seed(Object.fromEntries(fields.map(key => [key, oldValue])));
      const before = await row();
      const input = Object.fromEntries(fields.map(key => [key, oldValue ?? '']));
      assert.equal((await put({ ...required, ...input, summary: 'Updated' })).status, 200);
      assert.deepEqual(await row(), { ...before, summary: 'Updated' });
      const list = await (await request(url, { cookie })).json();
      assert.deepEqual(list.resources.find(item => item.id === 801), await row());
    }

    assert.equal((await put({ ...required, ...populated })).status, 200);
    const full = await row();
    assert.deepEqual(full, { ...required, ...populated, id: 801, created_at: '2026-01-02 03:04:05' });
    for (const input of [blank, {}, nulls]) {
      await seed(populated);
      assert.equal((await put({ ...required, ...input })).status, 200);
      assert.deepEqual(await row(), { ...full, ...defaults });
    }
    // Only an explicit empty string triggers preservation on a blank column.
    for (const input of [{}, nulls]) {
      await seed(blank);
      assert.equal((await put({ ...required, ...input })).status, 200);
      assert.deepEqual(await row(), { ...full, ...defaults });
    }
    assert.equal((await put({ tags: '[]' })).status, 400);
    const ordinary = await account('r09-user');
    assert.equal((await request(url + '/801', {
      cookie: ordinary, method: 'PUT', json: { ...required, ...populated },
    })).status, 403);
    assert.deepEqual(await row(), { ...full, ...defaults });
  });

  await test('R09: submit the rendered admin form and read the saved project back', async (t) => {
    const cookie = await account('r09-form');
    await statement("UPDATE users SET role = 'admin' WHERE id = ?", 'r09-form').run();
    const originals = ['[\r\n1, "OK"\r\n]', '[\n"A",\n"B"\n]', '{broken\njson', 'not-json', '{"legacy":1}', '["normal"]'];
    for (const [i, tags] of originals.entries()) {
      await statement(
        "INSERT INTO resources (id, name, summary, tags, cover_image_url, details) VALUES (?, 'Project', 'Before', ?, '', ?)",
        810 + i, tags, '## Notes  \r\n[Source](https://example.org)  ',
      ).run();
    }

    await db.prepare("UPDATE resources SET logo_url = ' https://example.org/icon.png ' WHERE id = 810").run();
    const response = await request('/admin', { cookie: cookie + '; lang=en' });
    assert.equal(response.status, 200);
    const dom = new JSDOM(await response.text(), {
      url: 'http://127.0.0.1/admin', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    const { window } = dom;
    t.after(() => window.close());
    const { document } = window;
    const form = document.getElementById('data-form');
    const save = document.getElementById('btn-submit');
    const writes = [];
    let toast;
    window.__ADMIN_I18N__ = ui.en;
    window.showToast = (message, level) => { toast = { message, level }; };
    window.fetch = (path, { method = 'GET', body } = {}) => {
      if (method !== 'GET') writes.push({ path, method });
      return request(path, { method, cookie, json: body && JSON.parse(body) });
    };
    // Run only the dashboard's own script. All requests go to the isolated Worker.
    const script = document.getElementById('admin-dashboard');
    runInContext(script.textContent, dom.getInternalVMContext());
    const edit = id => document.querySelector('.btn-edit[data-id="' + id + '"]');
    const read = id => statement('SELECT * FROM resources WHERE id = ?', id).first();
    const open = async id => {
      await t.waitFor(() => assert.ok(edit(id)));
      edit(id).click();
      await t.waitFor(() => assert.equal(form.elements.id.value, String(id)));
    };
    const submit = async (success) => {
      const count = writes.length;
      toast = null;
      form.requestSubmit();
      await t.waitFor(() => assert.ok(toast && !save.disabled));
      assert.equal(toast.level, success ? 'success' : 'error', toast.message);
      assert.equal(writes.length, count + Number(success));
      if (!success) assert.equal(toast.message, ui.en['admin.msg_invalid_tags']);
      assert.equal(save.textContent, ui.en['admin.btn_save']);
    };

    for (const [i, tags] of originals.entries()) {
      const id = 810 + i;
      const before = await read(id);
      await open(id);
      const fields = form.elements;
      assert.equal(fields.tags.value, tags.replace(/[\r\n]/g, ''));
      if (i === 0) {
        const initial = fields.tags.value;
        fields.tags.value = '["edited"]';
        fields.tags.value = initial;
      }
      fields.summary.value = 'After';
      await submit(true);
      assert.deepEqual(writes.at(-1), { path: '/api/admin/resources/' + id, method: 'PUT' });
      assert.deepEqual(await read(id), { ...before, summary: 'After' });
    }

    await open(810);
    const before = await read(810);
    const fields = form.elements;
    for (const bad of ['[1,2]', '["ok", 2]', 'null', '123', 'true', '"str"', '{"a":1}', '{broken', '   ']) {
      fields.tags.value = bad;
      await submit(false);
      assert.equal(fields.tags.value, bad);
      assert.equal(fields.summary.value, 'After');
    }
    assert.deepEqual(await read(810), before);
    fields.tags.value = '["TypeScript","Workers"]';
    await submit(true);
    assert.deepEqual(await read(810), { ...before, tags: '["TypeScript","Workers"]' });
    await open(811);
    fields.tags.value = '[]';
    await submit(true);
    assert.equal((await read(811)).tags, '[]');
    await open(812);
    fields.tags.value = '';
    await submit(true);
    assert.equal((await read(812)).tags, '[]');
    await open(810);
    assert.equal(fields.tags.value, '["TypeScript","Workers"]');
    assert.equal(fields.summary.value, 'After');

    document.getElementById('btn-create').click();
    await t.waitFor(() => assert.equal(fields.id.value, ''));
    fields.name.value = 'New project';
    fields.summary.value = 'New summary';
    fields.tags.value = '[1]';
    await submit(false);
    fields.tags.value = '';
    await submit(true);
    assert.deepEqual(writes.at(-1), { path: '/api/admin/resources', method: 'POST' });
    const created = await db.prepare("SELECT * FROM resources WHERE name = 'New project'").first();
    assert.equal(created.tags, '[]');
    assert.equal(created.cover_image_url, null);
    assert.equal(created.author, 'Andrew Wang');
    await t.waitFor(() => assert.ok(edit(created.id)));
  });
} finally {
  await fixture.close();
}
