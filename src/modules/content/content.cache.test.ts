import { beforeEach, describe, expect, it, vi } from 'vitest';

const keys = vi.fn<(pattern: string) => Promise<string[]>>();
const del = vi.fn<(...k: string[]) => Promise<number>>();

vi.mock('../../config/redis.js', () => ({ cache: { keys, del } }));

const { contentCachePattern, invalidateContentCache } = await import('./content.cache.js');

describe('invalidateContentCache', () => {
  beforeEach(() => {
    keys.mockReset();
    del.mockReset();
  });

  it('targets the same keys content.service writes', () => {
    expect(contentCachePattern('sections')).toBe('content:v1:sections:*');
    expect(contentCachePattern('banners')).toBe('content:v1:banners:*');
  });

  it('deletes every cached page of homepage sections', async () => {
    keys.mockResolvedValue(['content:v1:sections:pageKey=home', 'content:v1:sections:']);
    del.mockResolvedValue(2);

    await invalidateContentCache('sections');

    expect(keys).toHaveBeenCalledWith('content:v1:sections:*');
    expect(del).toHaveBeenCalledWith('content:v1:sections:pageKey=home', 'content:v1:sections:');
  });

  it('skips DEL when nothing is cached', async () => {
    keys.mockResolvedValue([]);
    await invalidateContentCache('banners');
    expect(del).not.toHaveBeenCalled();
  });

  it('never fails the admin write over a Redis outage', async () => {
    keys.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(invalidateContentCache('banners')).resolves.toBeUndefined();
  });
});
