import { isSafeUrl } from './validation.ts';

export const DEFAULT_OG_IMAGE_PATH = '/og-card-2026.png';
export const DEFAULT_OG_IMAGE_WIDTH = 1200;
export const DEFAULT_OG_IMAGE_HEIGHT = 630;
export const DEFAULT_OG_IMAGE_TYPE = 'image/png';

export interface ResolvedOgImage {
  url: string;
  secureUrl?: string;
  width?: number;
  height?: number;
  type?: string;
  isDefault: boolean;
}

export function resolveOgImageMetadata(
  ogImage: unknown,
  siteBase: string | URL,
): ResolvedOgImage {
  const defaultUrl = new URL(DEFAULT_OG_IMAGE_PATH, siteBase);
  let resolved = defaultUrl;

  const safeCandidate = isSafeUrl(ogImage);
  if (safeCandidate) {
    try {
      const candidateUrl = new URL(safeCandidate, siteBase);
      if (candidateUrl.protocol === 'https:' || candidateUrl.protocol === 'http:') {
        resolved = candidateUrl;
      }
    } catch {
      resolved = defaultUrl;
    }
  }

  const isDefault =
    resolved.origin === defaultUrl.origin &&
    resolved.pathname === DEFAULT_OG_IMAGE_PATH;
  const url = resolved.toString();

  const metadata: ResolvedOgImage = {
    url,
    isDefault,
  };

  if (resolved.protocol === 'https:') {
    metadata.secureUrl = url;
  }

  if (isDefault) {
    metadata.width = DEFAULT_OG_IMAGE_WIDTH;
    metadata.height = DEFAULT_OG_IMAGE_HEIGHT;
    metadata.type = DEFAULT_OG_IMAGE_TYPE;
  }

  return metadata;
}
