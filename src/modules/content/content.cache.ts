/**
 * Invalidation for the public content read-through cache.
 *
 * `content.service.ts` caches `/v1/cms/sections` for five minutes and
 * `/v1/banners` for one. Without this, a staff member who edits the homepage in
 * the Admin Panel sees the old storefront until the TTL runs out and reasonably
 * concludes the save did nothing.
 *
 * Kept apart from the service so the admin resource registry can import it
 * without pulling the whole content service (and its repository) into its
 * module graph.
 *
 * Best effort: a Redis failure is logged and swallowed. The write that
 * triggered it already succeeded, and the TTL still bounds how stale a read can
 * be.
 */
import { cache } from '../../config/redis.js';
import { logger } from '../../config/logger.js';

/** Must match `CACHE_PREFIX` + `cacheKey(resource, …)` in content.service.ts. */
const CACHE_PREFIX = 'content:v1';

export type CachedContentResource = 'sections' | 'banners';

export function contentCachePattern(resource: CachedContentResource): string {
  return `${CACHE_PREFIX}:${resource}:*`;
}

export async function invalidateContentCache(resource: CachedContentResource): Promise<void> {
  try {
    const keys = await cache.keys(contentCachePattern(resource));
    if (keys.length > 0) await cache.del(...keys);
  } catch (err) {
    logger.warn({ err, resource }, 'Failed to invalidate content cache');
  }
}
