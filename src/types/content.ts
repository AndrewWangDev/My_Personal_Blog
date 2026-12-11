export interface NewsSummary {
  id: number;
  title: string;
  author: string | null;
  thumbnail_url: string | null;
  content: string;
  created_at: string | null;
  source_name: string | null;
}

export interface NewsDetail extends NewsSummary {
  cover_url: string | null;
  source_url: string | null;
  source_published_at: string | null;
}

export interface ResourceDetail {
  name: string;
  author: string | null;
  summary: string;
  details: string | null;
  tags: string | null;
  logo_url: string | null;
  cover_image_url: string | null;
  github_url: string | null;
  download_url: string | null;
  created_at: string | null;
}
