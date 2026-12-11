-- Preserve legacy news without guessing attribution or provenance.
ALTER TABLE news ADD COLUMN content_kind TEXT NOT NULL DEFAULT 'legacy' CHECK (content_kind IN ('legacy', 'editorial', 'ai_digest', 'feed_digest'));
ALTER TABLE news ADD COLUMN source_name TEXT;
ALTER TABLE news ADD COLUMN source_url TEXT;
ALTER TABLE news ADD COLUMN source_published_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_news_source_url ON news(source_url);
