// Shapes from /api/products (worker/routes/products.ts). Taken straight from
// the server code as TYPES ONLY ("import type" is removed when the admin is
// built, so no server code reaches the browser). If the server's answer ever
// changes shape, the typecheck fails here instead of the screen breaking.

export type { Availability, Filter, FilterGroup, GroupChoices, LinkedProduct, ProductList, ProductRow } from "../../../worker/products/list";
export type { HistoryLine, HistoryPage, LinkedDetail } from "../../../worker/products/detail";

import type { gpsProductDetail, hideImpact, ramProductDetail } from "../../../worker/products/detail";
/** GET /api/products/ram/:sku → { product } */
export type RamProductDetail = NonNullable<Awaited<ReturnType<typeof ramProductDetail>>>;
/** GET /api/products/gps/:variantId */
export type GpsProductDetail = NonNullable<Awaited<ReturnType<typeof gpsProductDetail>>>;
/** GET /api/products/ram/:sku/hide-impact */
export type HideImpact = NonNullable<Awaited<ReturnType<typeof hideImpact>>>;
