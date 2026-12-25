import { afterEach, expect, it, vi } from 'vitest';
import * as repo from '../src/modules/content/content.repository.js';
import { invalidateContentCache, listCmsSections } from '../src/modules/content/content.service.js';

const section = (key: string, isVisible: boolean): repo.CmsSectionRow => ({
  id: `id-${key}`,
  key,
  pageKey: 'home',
  title: `Title of ${key}`,
  layout: 'carousel',
  position: 0,
  isVisible,
  settings: { note: `Settings of ${key}` },
});

afterEach(async () => {
  vi.restoreAllMocks();
  await invalidateContentCache();
});

// The website could not tell "staff hid this" from "never set up", so switching
// "Shop by category" off in the admin brought the automatic one back.
it('lists a hidden homepage section by key only, without its unpublished content', async () => {
  await invalidateContentCache();
  vi.spyOn(repo, 'listCmsSections').mockResolvedValue({
    rows: [section('shown', true), section('hidden', false)],
    total: 2,
  });
  const tiles = vi.spyOn(repo, 'listCmsSectionItems').mockResolvedValue([]);

  const { items } = await listCmsSections({ page: 1, perPage: 20, pageKey: 'home' } as never);

  expect(tiles).toHaveBeenCalledWith(['id-shown']);
  expect(items[0]).toMatchObject({ key: 'shown', isVisible: true, title: 'Title of shown' });
  expect(items[1]).toMatchObject({ key: 'hidden', isVisible: false, title: '', settings: {}, items: [] });
});
