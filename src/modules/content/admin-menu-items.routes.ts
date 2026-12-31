/**
 * Menu links — routes. Staff edit the website's menu here.
 */

import { Router } from 'express';
import { defineRoute } from '../../lib/openapi/define-route.js';
import { ok } from '../../lib/http.js';
import * as service from './admin-menu-items.service.js';
import { menuIdParam, menuLinks } from './admin-menu-items.schemas.js';

export const adminMenuItemsRouter: Router = Router();

defineRoute(adminMenuItemsRouter, {
  method: 'get',
  path: '/v1/admin/menus/:menuId/links',
  surface: 'admin',
  operationId: 'adminGetMenuLinks',
  summary: 'List the links of a menu',
  description: 'Every link with its sub-links, in order. Hidden links are included.',
  tags: ['Admin / Content'],
  auth: 'staff',
  permission: { module: 'content', action: 'view' },
  request: { params: menuIdParam },
  responses: {
    200: { description: 'The links.', schema: menuLinks },
    404: { description: 'No such menu.' },
  },
  handler: async ({ params }) => ok(await service.getLinks(params.menuId)),
});

defineRoute(adminMenuItemsRouter, {
  method: 'put',
  path: '/v1/admin/menus/:menuId/links',
  surface: 'admin',
  operationId: 'adminReplaceMenuLinks',
  summary: 'Replace the links of a menu',
  description: 'Saves the whole list. Links that are not sent are removed.',
  tags: ['Admin / Content'],
  auth: 'staff',
  permission: { module: 'content', action: 'edit' },
  request: { params: menuIdParam, body: menuLinks },
  responses: {
    200: { description: 'The saved links.', schema: menuLinks },
    404: { description: 'No such menu.' },
  },
  handler: async ({ params, body }) => ok(await service.replaceLinks(params.menuId, body)),
});
