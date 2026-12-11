import type { APIRoute } from 'astro';
import { jsonObject } from '../../../utils/json-object';
import { env } from 'cloudflare:workers';
import { timingSafeEqualStr } from '../../../utils/password';
import { isSafeUrl } from '../../../utils/validation';

const digestAuthors = {
  ai_digest: 'AI-Generated News Digest',
  feed_digest: 'News Feed Digest'
};

export const POST: APIRoute = async ({ request }) => {
  const authHeader = request.headers.get('Authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const providedSecret = bearerToken || request.headers.get('x-cron-secret');
  if (!env.CRON_SECRET) return Response.json({ error: 'Ingestion is unavailable' }, { status: 500 });
  if (!providedSecret || !timingSafeEqualStr(providedSecret, env.CRON_SECRET)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const data = jsonObject(await request.json().catch(() => null));
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  const content = typeof data.content === 'string' ? data.content.trim() : '';
  const sourceName = typeof data.source_name === 'string' ? data.source_name.trim() : '';
  const kind = data.content_kind;
  if (!title || title.length > 200 || !content || content.length > 100000 ||
      !sourceName || sourceName.length > 200 || (kind !== 'ai_digest' && kind !== 'feed_digest')) {
    return Response.json({ error: 'Invalid news title, content, source, or kind' }, { status: 400 });
  }

  const sourceUrl = typeof data.source_url === 'string' && data.source_url.length <= 2048
    ? URL.parse(data.source_url)
    : null;
  if (!sourceUrl || !['https:', 'http:'].includes(sourceUrl.protocol) || sourceUrl.username || sourceUrl.password) {
    return Response.json({ error: 'Invalid original source URL' }, { status: 400 });
  }
  sourceUrl.hash = '';

  const sourcePublished = data.source_published_at;
  const date = typeof sourcePublished === 'string' ? Date.parse(sourcePublished) : NaN;
  if (sourcePublished != null && !Number.isFinite(date)) {
    return Response.json({ error: 'Invalid source publication date' }, { status: 400 });
  }
  const sourceDate = Number.isFinite(date) ? new Date(date).toISOString() : null;
  const thumbnail = data.thumbnail_url ? isSafeUrl(data.thumbnail_url) : null;
  const cover = data.cover_url ? isSafeUrl(data.cover_url) : thumbnail;
  if ((data.thumbnail_url && !thumbnail) || (data.cover_url && !cover)) {
    return Response.json({ error: 'Invalid image URL' }, { status: 400 });
  }

  try {
    const db = env.DB;
    const [inserted, existing] = await db.batch<{ id: number }>([
      db.prepare(`
        INSERT INTO news (title, author, thumbnail_url, cover_url, content, content_kind,
                          source_name, source_url, source_published_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_url) DO NOTHING RETURNING id
      `).bind(title, digestAuthors[kind], thumbnail, cover, content, kind, sourceName, sourceUrl.href, sourceDate),
      db.prepare('SELECT id FROM news WHERE source_url = ?').bind(sourceUrl.href)
    ]);
    if (inserted.results[0]) {
      return Response.json({ success: true, id: inserted.results[0].id }, { status: 201 });
    }
    if (existing.results[0]) {
      return Response.json({ success: true, skipped: true, id: existing.results[0].id });
    }
  } catch {
    console.error('Failed to persist incoming news');
  }
  return Response.json({ error: 'News publication failed' }, { status: 500 });
};
