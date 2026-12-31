/**
 * Menu links — read and replace the whole tree of one menu.
 */

import { asc, eq, sql } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { menuItems, menus } from '../../db/schema/index.js';
import { NotFoundError } from '../../lib/errors.js';
import { handleOfCollection } from './content.repository.js';
import { invalidateContentCache } from './content.service.js';
import type { MenuLinks } from './admin-menu-items.schemas.js';

export async function getLinks(menuId: string): Promise<MenuLinks> {
  const [menu] = await db.select({ id: menus.id }).from(menus).where(eq(menus.id, menuId)).limit(1);
  if (!menu) throw new NotFoundError('Menu', menuId);

  const rows = await db
    .select({
      id: menuItems.id,
      parentId: menuItems.parentId,
      label: menuItems.label,
      url: menuItems.url,
      collection: handleOfCollection(sql`${menuItems.collectionId}`),
      isVisible: menuItems.isVisible,
    })
    .from(menuItems)
    .where(eq(menuItems.menuId, menuId))
    .orderBy(asc(menuItems.position), asc(menuItems.id));

  const toLink = (r: (typeof rows)[number]) => ({
    label: r.label,
    url: r.url ?? (r.collection ? `/collections/${r.collection}` : null),
    isVisible: r.isVisible,
  });
  return {
    links: rows
      .filter((r) => r.parentId === null)
      .map((root) => ({
        ...toLink(root),
        children: rows
          .filter((r) => r.parentId === root.id)
          .map(toLink)
          .flatMap((l) => (l.url ? [{ ...l, url: l.url }] : [])),
      })),
  };
}

export async function replaceLinks(menuId: string, input: MenuLinks): Promise<MenuLinks> {
  await db.transaction(async (tx) => {
    // Locks the menu, so two saves at once cannot mix their links.
    const [menu] = await tx
      .update(menus)
      .set({ updatedAt: new Date() })
      .where(eq(menus.id, menuId))
      .returning({ id: menus.id });
    if (!menu) throw new NotFoundError('Menu', menuId);

    await tx.delete(menuItems).where(eq(menuItems.menuId, menuId));
    for (const [position, { children, ...root }] of input.links.entries()) {
      const [saved] = await tx
        .insert(menuItems)
        .values({ ...root, menuId, position })
        .returning({ id: menuItems.id });
      if (saved && children.length > 0)
        await tx
          .insert(menuItems)
          .values(children.map((c, i) => ({ ...c, menuId, parentId: saved.id, position: i })));
    }
  });
  await invalidateContentCache();
  return getLinks(menuId);
}
