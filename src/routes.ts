import { Router } from 'express';
import { healthRouter } from './modules/health/health.routes.js';
import { catalogueRouter } from './modules/catalogue/catalogue.routes.js';
import { searchRouter } from './modules/search/search.routes.js';
import { contentRouter } from './modules/content/content.routes.js';
import { cartRouter } from './modules/cart/cart.routes.js';
import { checkoutRouter } from './modules/checkout/checkout.routes.js';
import { ordersRouter } from './modules/orders/orders.routes.js';
import { paymentsRouter } from './modules/payments/payments.routes.js';
import { webhooksRouter } from './modules/webhooks/webhooks.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { accountRouter } from './modules/account/account.routes.js';
import { addressesRouter } from './modules/addresses/addresses.routes.js';
import { leadsRouter } from './modules/leads/leads.routes.js';
import { adminAuthRouter } from './modules/admin-auth/admin-auth.routes.js';
import { rbacRouter } from './modules/rbac/rbac.routes.js';
import { adminStaffRouter } from './modules/admin-staff/admin-staff.routes.js';
import { adminApiKeysRouter } from './modules/admin-api-keys/admin-api-keys.routes.js';
import { adminResourceRouter } from './modules/admin-resources/admin-resources.routes.js';
import { adminInventoryRouter } from './modules/admin-inventory/admin-inventory.routes.js';
import { adminWarehousingRouter } from './modules/admin-warehousing/admin-warehousing.routes.js';
import { adminPurchasingRouter } from './modules/admin-purchasing/admin-purchasing.routes.js';
import { adminBundlesRouter } from './modules/admin-bundles/admin-bundles.routes.js';
import { adminProductionRouter } from './modules/admin-production/admin-production.routes.js';
import { adminBuilderRouter } from './modules/admin-builder/admin-builder.routes.js';
import { adminStockCountsRouter } from './modules/admin-stock-counts/admin-stock-counts.routes.js';
import { adminBarcodesRouter } from './modules/admin-barcodes/admin-barcodes.routes.js';
import { adminBulkOrdersRouter } from './modules/admin-bulk-orders/admin-bulk-orders.routes.js';
import { adminOrdersRouter } from './modules/admin-orders/admin-orders.routes.js';
import { productMediaRouter } from './modules/admin-catalogue/product-media.routes.js';
import { collectionProductsRouter } from './modules/admin-catalogue/collection-products.routes.js';
import { adminCmsItemsRouter } from './modules/content/admin-cms-items.routes.js';
import { adminMenuItemsRouter } from './modules/content/admin-menu-items.routes.js';
import { adminPaymentsRouter } from './modules/payments/admin-payments.routes.js';
import { adminInvoicesRouter } from './modules/payments/admin-invoices.routes.js';
import { adminCartsRouter } from './modules/admin-orders/admin-carts.routes.js';
import { adminReturnsRouter } from './modules/admin-orders/admin-returns.routes.js';
import { adminExchangesRouter } from './modules/admin-orders/admin-exchanges.routes.js';
import { adminSettingsRouter } from './modules/admin-settings/admin-settings.routes.js';
import { mediaRouter } from './modules/media/media.routes.js';
import { geoRouter } from './modules/geo/geo.routes.js';
import { reviewsRouter } from './modules/catalogue/reviews.routes.js';

/**
 * The single mount point.
 *
 * Every module exports one Router built entirely from `defineRoute` calls. Adding
 * a module means one import and one `use()` here — and because `defineRoute` is
 * the only way to mount a handler, the OpenAPI document gains the endpoints at
 * the same instant the server does.
 *
 * Feature modules are added below as they land. Keep them alphabetical within a
 * surface so merge conflicts are trivial to resolve.
 *
 * This router is mounted at ROOT. Every route declares its own full path
 * including the `/v1` prefix — see the note in app.ts.
 */
export const apiRouter: Router = Router();

// ── system ───────────────────────────────────────────────────────────────
apiRouter.use(healthRouter);

// ── storefront (public + customer) ───────────────────────────────────────
apiRouter.use(catalogueRouter);
apiRouter.use(contentRouter);
apiRouter.use(searchRouter);
apiRouter.use(cartRouter);
apiRouter.use(checkoutRouter);
apiRouter.use(ordersRouter);
apiRouter.use(paymentsRouter);
apiRouter.use(authRouter);
apiRouter.use(accountRouter);
apiRouter.use(addressesRouter);
apiRouter.use(leadsRouter);





import { adminReportsRouter } from './modules/admin-reports/admin-reports.routes.js';

import { adminNotificationsRouter } from './modules/admin-notifications/admin-notifications.routes.js';
import { adminActivityLogsRouter } from './modules/admin-activity-logs/admin-activity-logs.routes.js';

// ── admin (staff) ────────────────────────────────────────────────────────
apiRouter.use(adminAuthRouter);
apiRouter.use(rbacRouter);
apiRouter.use(adminStaffRouter);
apiRouter.use(adminNotificationsRouter);
apiRouter.use(adminActivityLogsRouter);
apiRouter.use(adminApiKeysRouter); // Must come before adminResourceRouter to intercept POST /v1/admin/api-keys
apiRouter.use(productMediaRouter); // Before adminResourceRouter: /products/:id/media must not be swallowed by the generic engine.
apiRouter.use(collectionProductsRouter); // Before adminResourceRouter: /collections/:id/products must not be swallowed by the generic engine.
apiRouter.use(adminMenuItemsRouter);
apiRouter.use(adminCmsItemsRouter); // Before adminResourceRouter: /cms/sections/:id/items must not be swallowed by the generic engine.
apiRouter.use(adminResourceRouter);
apiRouter.use(adminOrdersRouter);
apiRouter.use(adminCartsRouter);
apiRouter.use(adminReturnsRouter);
apiRouter.use(adminExchangesRouter);
apiRouter.use(adminPaymentsRouter);
apiRouter.use(adminInvoicesRouter);
apiRouter.use(adminInventoryRouter);
apiRouter.use(adminWarehousingRouter);
apiRouter.use(adminPurchasingRouter);
apiRouter.use(adminBundlesRouter);
apiRouter.use(adminProductionRouter);
apiRouter.use(adminStockCountsRouter);
apiRouter.use(adminBarcodesRouter);
apiRouter.use(adminBulkOrdersRouter);
apiRouter.use(adminBuilderRouter);
apiRouter.use(adminReportsRouter);   // phase 7 — the 10 report aggregates
apiRouter.use(adminSettingsRouter);
apiRouter.use(mediaRouter);
apiRouter.use(reviewsRouter); // before the catalogue router: /products/:handle/reviews must not be read as a handle
apiRouter.use(geoRouter);

// ── webhooks (raw body, signature verified) ──────────────────────────────
// Mounted last: app.ts installs the raw-body parser on /v1/webhooks before the
// JSON parser, so these handlers see req.rawBody for signature verification.
apiRouter.use(webhooksRouter);
