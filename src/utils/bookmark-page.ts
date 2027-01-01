import type { APIContext } from 'astro';
import { env } from 'cloudflare:workers';

const pageSize = 30;
const headers = { 'Cache-Control': 'private, no-store' };
const bookmarkQueries = {
  posts: {
    type: 'post_bookmark',
    prefix: 'blog_',
    table: 'blog_posts',
    columns: 'item.id, item.title, item.author, item.summary, item.thumbnail_url, item.created_at',
  },
  resources: {
    type: 'resource_bookmark',
    prefix: 'res_',
    table: 'resources',
    columns: `item.id, item.name, item.author, item.summary, item.logo_url, item.tags, item.created_at,
      (SELECT COUNT(*) FROM interactions likes
       WHERE likes.target_type = 'resource_like' AND likes.target_id = 'res_' || item.id) AS likes_count`,
  },
} as const;

// Detail pages and the saved list must agree on historical numeric IDs.
export function bookmarkIds(type: string, value: unknown) {
  const query = Object.values(bookmarkQueries).find(entry => entry.type === type);
  if (!query) return undefined;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = String(value);
  const legacy = raw.startsWith(query.prefix) ? raw.slice(query.prefix.length) : raw;
  if (!/^[1-9][0-9]*$/.test(legacy) || !Number.isSafeInteger(Number(legacy))) return null;
  return { canonical: query.prefix + legacy, legacy, table: query.table };
}

type Cursor = [string, number];

function parseCursor(value: string): Cursor | null {
  if (value.length > 160) return null;
  try {
    const decoded: unknown = JSON.parse(value);
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [time, id] = decoded;
    if (typeof time !== 'string' || time.length > 64 || !Number.isSafeInteger(id) || id <= 0) return null;
    return [time, id];
  } catch {
    return null;
  }
}

export async function getBookmarkPage(
  { locals, url }: APIContext,
  kind: keyof typeof bookmarkQueries,
): Promise<Response> {
  const userId = locals.user?.id;
  if (!userId) return Response.json({ error: '请先登录' }, { status: 401, headers });

  const requestedCursor = url.searchParams.get('cursor');
  const cursor = requestedCursor === null ? null : parseCursor(requestedCursor);
  if (requestedCursor !== null && !cursor) {
    return Response.json({ error: '收藏分页游标无效' }, { status: 400, headers });
  }

  const { type, table, prefix, columns } = bookmarkQueries[kind];
  try {
    const { results } = await env.DB.prepare(`
      SELECT ` + columns + `, COALESCE(bookmark.created_at, '') AS saved_at, bookmark.id AS saved_id
      FROM interactions bookmark
      JOIN ` + table + ` item
        ON item.id = CAST(
          CASE WHEN SUBSTR(bookmark.target_id, 1, LENGTH(?3)) = ?3
            THEN SUBSTR(bookmark.target_id, LENGTH(?3) + 1)
            ELSE bookmark.target_id
          END AS INTEGER
        )
      WHERE bookmark.user_id = ?1 AND bookmark.target_type = ?2
        AND (
          bookmark.target_id = ?3 || item.id
          OR (bookmark.target_id = CAST(item.id AS TEXT) AND NOT EXISTS (
            SELECT 1 FROM interactions canonical
            WHERE canonical.user_id = ?1 AND canonical.target_type = ?2
              AND canonical.target_id = ?3 || item.id
          ))
        )
        AND (?4 IS NULL OR (COALESCE(bookmark.created_at, ''), bookmark.id) < (?4, ?5))
      ORDER BY saved_at DESC, saved_id DESC LIMIT ?6
    `).bind(userId, type, prefix, cursor?.[0] ?? null, cursor?.[1] ?? null, pageSize + 1)
      .all<Record<string, unknown> & { saved_at: string; saved_id: number }>();

    const page = results.slice(0, pageSize);
    const last = page.at(-1);
    const nextCursor = results.length > pageSize && last ? JSON.stringify([last.saved_at, last.saved_id]) : null;
    const entries = page.map(row => {
      const item: Record<string, unknown> = { ...row };
      delete item.saved_at;
      delete item.saved_id;
      return item;
    });
    return Response.json({ success: true, [kind]: entries, nextCursor }, { headers });
  } catch {
    console.error('Unable to read saved ' + kind);
    return Response.json({ error: '服务器内部错误' }, { status: 500, headers });
  }
}
