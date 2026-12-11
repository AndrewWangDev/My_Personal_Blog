import type { APIRoute } from 'astro';
import { env } from "cloudflare:workers";

export const GET: APIRoute = async () => {
  try {
    const db = (env as any).DB;
    const baseUrl = 'https://andrewwangdev.com';
    
    let items: any[] = [];

    if (db) {
      // Query blogs
      const blogsRes = await db.prepare('SELECT id, title, author, summary, content, created_at FROM blog_posts ORDER BY created_at DESC LIMIT 20').all();
      const blogs = (blogsRes.results || []).map((b: any) => ({
        title: b.title,
        link: `${baseUrl}/blog/${b.id}`,
        description: b.summary || (b.content ? b.content.substring(0, 150) + '...' : ''),
        pubDate: new Date(b.created_at).toUTCString(),
        author: b.author,
        category: 'Blog',
        guid: `blog-${b.id}`
      }));

      // Query news
      const newsRes = await db.prepare('SELECT id, title, author, content, created_at, content_kind, source_name, source_url, source_published_at FROM news ORDER BY created_at DESC LIMIT 20').all();
      const newsList = (newsRes.results || []).map((n: any) => ({
        title: n.title,
        link: `${baseUrl}/news/${n.id}`,
        description: n.content ? n.content.substring(0, 150) + '...' : '',
        pubDate: new Date(n.created_at).toUTCString(),
        author: n.author,
        category: n.content_kind === 'ai_digest' || n.content_kind === 'feed_digest' ? n.author : 'News',
        sourceName: n.source_name,
        sourceUrl: n.source_url,
        sourceDate: n.source_published_at,
        guid: `news-${n.id}`
      }));

      items = [...blogs, ...newsList];
      // Sort desc by date
      items.sort((a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime());
      // Take latest 20 overall
      items = items.slice(0, 20);
    }

    const escapeCdata = (val: unknown) =>
      String(val ?? '').replace(/\]\]>/g, ']]]]><![CDATA[>');
    const escapeXml = (val: unknown) =>
      String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const safeBaseUrl = escapeXml(baseUrl);

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">
  <channel>
    <title>Andrew Wang Dev</title>
    <link>${safeBaseUrl}</link>
    <description>Software Engineer focused on Edge Computing &amp; Distributed AI. Currently working on Cloud-Native Architecture and Edge AI &amp; LLM. Open for internships.</description>
    <atom:link href="${safeBaseUrl}/rss.xml" rel="self" type="application/rss+xml" />
    ${items.map(item => `
    <item>
      <title><![CDATA[${escapeCdata(item.title)}]]></title>
      <link>${escapeXml(item.link)}</link>
      <guid isPermaLink="false">${escapeXml(item.guid)}</guid>
      <description><![CDATA[${escapeCdata(item.description)}]]></description>
      <pubDate>${escapeXml(item.pubDate)}</pubDate>
      ${item.author ? `<dc:creator>${escapeXml(item.author)}</dc:creator>` : ''}
      <category>${escapeXml(item.category)}</category>
      ${item.sourceUrl && item.sourceName ? `<atom:link rel="via" href="${escapeXml(item.sourceUrl)}" title="${escapeXml(item.sourceName)}" />` : ''}
      ${item.sourceDate ? `<dcterms:issued>${escapeXml(item.sourceDate)}</dcterms:issued>` : ''}
    </item>`).join('')}
  </channel>
</rss>`;

    return new Response(xml, {
      headers: { 
        'Content-Type': 'application/rss+xml; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400'
      }
    });
  } catch (error) {
    console.error("RSS generation error:", error);
    return new Response("Error generating RSS feed", { status: 500 });
  }
};
