import { isSafeUrl } from './validation.ts';

export const SELECTED_WRITING_IDS: readonly number[] = [11, 10, 7];
export const DEFAULT_SITE_ORIGIN = 'https://andrewwangdev.com';

export interface HomePostSummary {
  id: number;
  title: string;
  author?: string | null;
  summary?: string | null;
  thumbnail_url?: string | null;
  created_at: string;
}

export interface ShowcaseItem {
  id?: number;
  image_url: string;
  link_url: string;
  display_order?: number;
  title?: string | null;
}

export type ShowcaseLayoutMode = 'empty' | 'dual' | 'standard';

export function getShowcaseLayoutMode(count: number): ShowcaseLayoutMode {
  if (count <= 0) return 'empty';
  if (count === 2) return 'dual';
  return 'standard';
}

export function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

export function extractShowcaseResourceId(
  rawUrl: unknown,
  siteOrigin: string = DEFAULT_SITE_ORIGIN,
): number | null {
  const safeHref = isSafeUrl(rawUrl);
  if (!safeHref) return null;

  let canonicalOrigin: string;
  let parsed: URL;
  try {
    canonicalOrigin = new URL(siteOrigin).origin;
    parsed = new URL(safeHref, canonicalOrigin);
  } catch {
    return null;
  }

  if (parsed.origin !== canonicalOrigin) return null;

  const match = /^\/resources\/([1-9]\d*)\/?$/.exec(parsed.pathname);
  if (!match) return null;

  const resourceId = Number(match[1]);
  return Number.isSafeInteger(resourceId) ? resourceId : null;
}

export function formatShowcaseProjectAriaLabel(
  actionLabel: string,
  projectName: unknown,
  fallbackLabel: string,
): string {
  const trimmedName = typeof projectName === 'string' ? projectName.trim() : '';
  if (trimmedName) {
    return `${actionLabel} — ${trimmedName}`;
  }
  return fallbackLabel;
}

export function selectFeaturedPosts<T extends { id: number | string }>(
  posts: readonly T[],
  selectedIds: readonly number[] = SELECTED_WRITING_IDS,
): T[] {
  if (!posts.length || !selectedIds.length) return [];

  const postById = new Map<number, T>();
  for (const post of posts) {
    const numericId = Number(post.id);
    if (Number.isInteger(numericId) && !postById.has(numericId)) {
      postById.set(numericId, post);
    }
  }

  const seen = new Set<number>();
  const selected: T[] = [];
  for (const rawId of selectedIds) {
    const numericId = Number(rawId);
    if (!Number.isInteger(numericId) || seen.has(numericId)) continue;
    seen.add(numericId);
    const match = postById.get(numericId);
    if (match) selected.push(match);
  }
  return selected;
}
