const OPT_DIST_WEBP_RE = /^\.\/assets\/opt\/(.+)\.[0-9a-f]{8}\.webp$/;

/**
 * Restore the original unoptimized `.png` path for a build-time lossless WebP
 * asset emitted by `scripts/deploy/optimize-dist.mjs`, leaving all other URLs
 * (unoptimized `.png`, native `.webp`, remote URLs, query strings) untouched.
 */
export function resolvePartDownloadHref(src: string): string {
  return src.replace(OPT_DIST_WEBP_RE, './$1.png');
}
