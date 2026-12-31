/**
 * Menu links — request and response schemas.
 */

import { z } from 'zod';

export const menuIdParam = z.object({ menuId: z.uuid().describe('`menus.id`') });

/** A page of the website, or a full web address. Nothing else may reach an `href`. */
const target = z
  .string()
  .trim()
  .max(500)
  .regex(/^(\/(?![/\\])\S*|https:\/\/[^\s/]\S*)$/, 'Use a page such as /collections, or an address that starts with https://.');

const link = z.object({
  label: z.string().trim().min(1).max(60).describe('Link text.'),
  url: target.describe('Where the link goes.'),
  isVisible: z.boolean().describe('Hidden links stay here but not on the website.'),
});

export const menuLinkGroup = link.extend({
  url: target.nullable().describe('Null when the heading only opens its sub-links.'),
  children: z.array(link).max(30).describe('Sub-links, in order.'),
});

export const menuLinks = z.object({
  links: z.array(menuLinkGroup).max(15).describe('Top links, in order.'),
});

export type MenuLinks = z.infer<typeof menuLinks>;
