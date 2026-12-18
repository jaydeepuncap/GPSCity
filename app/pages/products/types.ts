// Shapes from /api/products (worker/routes/products.ts). Taken straight from
// the server code as TYPES ONLY ("import type" is removed when the admin is
// built, so no server code reaches the browser). If the server's answer ever
// changes shape, the typecheck fails here instead of the screen breaking.

export type { Availability, Filter, LinkedProduct, ProductList, ProductRow } from "../../../worker/products/list";
