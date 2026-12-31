import { describe, expect, it } from 'vitest';
import { menuLinks } from './admin-menu-items.schemas.js';

const accepts = (url: string | null) =>
  menuLinks.safeParse({ links: [{ label: 'x', url, isVisible: true, children: [] }] }).success;

describe('menu links', () => {
  it('accepts website pages, https addresses and headings', () => {
    for (const url of ['/', '/collections/candles', 'https://example.com/a?b=1', null])
      expect(accepts(url), String(url)).toBe(true);
  });

  it('refuses anything that could run code or leave the site unnoticed', () => {
    for (const url of ['', 'javascript:alert(1)', '//evil.com', '/\\evil.com', 'http://x.com', 'data:text/html,x'])
      expect(accepts(url), url).toBe(false);
  });
});
