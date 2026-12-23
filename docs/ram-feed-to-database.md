# RAM feed → database: which key is stored where

This is a reference for developers. It shows, for every key in one product of
RAM's feed file, the database table and column it ends up in, or that it is not
stored. All example values are **made up**. This repository is public, so
never paste real feed data here.

Source of truth (check these if anything below looks out of date):

| What | File |
|---|---|
| Reading the file, header checks | `worker/import/read-feed.ts` |
| Cleaning one product (every key below) | `worker/import/normalise.ts` (`normaliseProduct`, `CleanProduct`) |
| Writing to the database | `worker/import/write.ts` |
| Table definitions | `migrations/0001_ram_import.sql`, `migrations/0004_products_and_history.sql`, `worker/lib/schema.ts` |

## 1. How one product is saved

1. **Read**: the file is `{ "metadata": {...}, "products": [ ... ] }`. Each
   product is read one at a time (the file is streamed, never loaded whole).
2. **Clean**: `normaliseProduct()` turns one raw product into a `CleanProduct`.
   Only the **first variant** is used (`variants[0]`). Metafields are read **by
   key**, from both namespaces (`ss_context` and `variant_attrs`); the first
   metafield with a key wins.
3. **Fingerprint**: the clean record is hashed (SHA-256 of its JSON). This
   `hash` is the version id.
4. **Write**: if this `hash` was never seen, a new version is written:
   one row in `ram_product_versions` plus its rows in the four child tables. If
   it was seen before (the product didn't change), nothing new is written: the
   import just points at the old version.
5. **Every import** always writes one row per product in `import_products`
   (`import_id`, `sku`, `hash`) and makes sure the SKU has a row in `ram_products`.
6. **Go live**: the import is validated, then the setting
   `settings.key = 'live_import:shopify'` is set to its id. Screens and the
   Builder only read the **live** import's products.

```text
feed_imports (1 row per RAM update)
   └─ import_products (import_id, sku, hash)      1 row per product per update
         └─ ram_product_versions (hash = version) 1 row per DIFFERENT version
               ├─ ram_version_devices    (hash, make, model, ...)
               ├─ ram_version_vehicles   (hash, make, model, years, ...)
               ├─ ram_version_locations  (hash, area, spot)
               └─ ram_version_parts      (hash, part_sku, position)
ram_products (sku, first_seen_at)                  1 row per SKU, ever
```

## 2. Made-up example product (shortened)

```json
{
  "handle": "ram-example-1",
  "title": "Example Phone Mount Kit",
  "vendor": "RAM Mounts",
  "product_type": "Phone Mounts",
  "tags": ["Complete kits", "Phone"],
  "variants": [{
    "sku": "RAM-EXAMPLE-1",
    "barcode": "000000000001",
    "price": "10.00",
    "map_price": "9.00",
    "metafields": [
      { "namespace": "ss_context", "key": "solution_type", "value": "Complete kits" },
      { "namespace": "ss_context", "key": "part_type", "value": "Base|Socket Arm" },
      { "namespace": "ss_context", "key": "hole_pattern", "value": "AMPS 4-Hole" },
      { "namespace": "ss_context", "key": "mount_function", "value": "Drill-Down" },
      { "namespace": "ss_context", "key": "vehicle", "value": "Car & Truck>Dashboard" },
      { "namespace": "ss_context", "key": "device", "value": "Phone" },
      { "namespace": "ss_context", "key": "device_make_model", "value": "Phone>Acme>Phone 11|Phone>Acme>Phone 12" },
      { "namespace": "ss_context", "key": "make_model_year", "value": "Acme>Truck A>2019|Acme>Truck A>2020" },
      { "namespace": "variant_attrs", "key": "ball_and_arm", "value": { "ball_size": "B", "socket_arm_length": "Medium" } },
      { "namespace": "variant_attrs", "key": "components", "value": { "RAM-EXAMPLE-BASE": "111", "RAM-EXAMPLE-ARM": "222" } }
    ]
  }]
}
```

## 3. Every key: where it goes

Legend for **Stored in**:

- `table.column`: its own column (searchable with plain SQL).
- `child table`: one row per item, see section 4.
- `data_json.<field>`: only inside the full clean record (`ram_product_versions.data_json`), see section 5.
- **Not stored**: read by nobody (section 6).

### File header

| Feed key | Stored in | Notes |
|---|---|---|
| `metadata.generated_at` | `feed_imports.file_generated_at` | Shown as "RAM data from …" and "Last RAM update" |
| `metadata.total_products` | checked only | If the number of products doesn't match, the file counts as incomplete: the import is rejected and the live data stays |
| `metadata.feed_type` | Not stored | `feed_imports.feed_type` is set by the import itself (`shopify`) |
| `metadata.brand` | Not stored | |

### Pictures

| Feed key | Stored in | Notes |
|---|---|---|
| `images[].src`, `images[].position` | `import_products.image_url` | The first picture by `position` (ties keep RAM's order); https links up to 2000 characters only. Not part of the clean record or its fingerprint: a changed picture isn't a new version and adds no History line. Shown in the admin only for products GPS City has no product for. `images[].alt` is not stored |

### Product and variant fields

| Feed key | Example | Stored in | How it is cleaned |
|---|---|---|---|
| `variants[0].sku` | `RAM-EXAMPLE-1` | `ram_product_versions.sku`, `import_products.sku`, `ram_products.sku` | Trimmed. A product without a SKU is skipped and counted as a problem in the import's checks |
| `variants[0].barcode` | `000000000001` | `ram_product_versions.barcode` | Required; a product without one is skipped like a missing SKU. Used for matching to GPS City's Shopify products (by barcode) |
| `title` | `Example Phone Mount Kit` | `ram_product_versions.title` | Falls back to the SKU when empty |
| `title` (contains "(legacy)") | — | `ram_product_versions.is_legacy` (1/0) | Worked out from the title |
| `handle` | `ram-example-1` | `data_json.handle` | Falls back to the SKU |
| `product_type` | `Phone Mounts` | `data_json.productType` | |
| `tags` | `["Complete kits","Phone"]` | `data_json.tags` | Duplicates removed |
| `tags` (contains `best`) | — | `data_json.ramBestTag` | Stored, **not used for ranking** until RAM explains it |
| `variants[0].price` | `10.00` | `data_json.ramPrice` | RAM's price, **never shown to shoppers** |
| `variants[1…]` | — | Not stored | Only the first variant is used (a warning is recorded) |

### Metafields (`variants[0].metafields[]`, by `key`)

| Metafield key | Example value | Stored in | How it is cleaned |
|---|---|---|---|
| `solution_type` | `Complete kits` | `ram_product_versions.solution_type` | "Complete kits" = a kit |
| `part_type` | `Base\|Socket Arm` | `data_json.partTypes` | Split on `\|`. Staff can correct it (`corrections`, field `partTypes`) |
| `ball_and_arm` → `ball_size` | `B` | `ram_product_versions.ball_size`, `data_json.ballSize` | **First choice** for ball size. Values A–E or `SNAP-LINK`. `data_json.ballSizeSource = "ball_and_arm"` |
| `ball_and_socket_size` | `B Size 1" (Holds 2 lbs)` | same as above | **Only if** `ball_and_arm` has no ball size. `ballSizeSource = "ball_and_socket_size"`. A disagreement is recorded as a warning |
| `ball_and_arm` → `socket_arm_length` | `Medium` | `data_json.armLength` | |
| `hole_pattern` | `AMPS 4-Hole` | `data_json.holePatterns` | Split on `\|` |
| `mount_function` | `Drill-Down` | `data_json.mountMethods` | Split on `\|` |
| `mount_function` (worked out) | — | `ram_product_versions.drilling` | `required` if any method is Drill-Down; `not_needed` if there are methods but no Drill-Down; **`unknown` if empty** (the Builder treats unknown as drilling) |
| `vehicle` | `Car & Truck>Dashboard` | child table `ram_version_locations` (area, spot) and `data_json.locations` | **Despite its name, this is a mounting place**, not a vehicle. `Area>Spot`; spot is stored as `''` when missing |
| `device` | `Phone` | `data_json.deviceTypes` | Device types, e.g. Phone, Laptop |
| `device_make_model` | `Phone>Acme>Phone 11` | child table `ram_version_devices` and `data_json.devices` | Order is **Type>Make>Model** |
| `make_device_model` | `Acme>Phone>Phone 11` | same | Order is **Make>Type>Model** (same devices, other order) |
| `device_make_model_best` | `Acme>Phone>Phone 11` | same, sets `best = 1` | Order **Make>Type>Model**. A device only here gets `listed = 0` |
| `compatible` → `compatible_devices` | `{ "Acme": ["Phone 11"] }` | same | Brand → models; adds no type |
| `make_model_year` | `Acme>Truck A>2019` | child table `ram_version_vehicles` and `data_json.vehicles` | Order **Make>Model>Year**. Single years are joined into ranges |
| `year_make_model` | `2019>Acme>Truck A` | same | Order **Year>Make>Model** (same vehicles, other order) |
| `make_model_motorcycle` | `2021>Zoom>Bike 1` | same, `kind = 'motorcycle'` | Order **Year>Make>Model** |
| `make_model_year_best` | `Acme>Truck A>2020` | same, `best = 1` | **Its own rows**, next to the normal ones |
| `compatible` → `compatible_vehicles` | `{ "Acme": ["Truck A (2019-2020)"] }` | same | Years inside the model text; no years = `year_from` / `year_to` NULL |
| `components` | `{ "RAM-EXAMPLE-BASE": "111" }` | child table `ram_version_parts` and `data_json.components` | **Only the keys (part SKUs) are kept.** The values are RAM's own Shopify ids (RAM's store, not GPS City's) and are dropped. A kit listing itself is ignored |
| `part_variation` | `{ "arm_length": ["RAM-X_Medium Arm"] }` | `data_json.partVariations` | `SKU_Label` split into sku and label |
| `three_month` | `5` | `data_json.threeMonth` | Stored, **not used** until RAM explains it |
| `three_year` | `2` | `data_json.threeYear` | Stored, **not used** until RAM explains it |

## 4. Child tables: one row per what

All four are linked to the version by `hash` (= `ram_product_versions.hash`).
To get the rows of a SKU's **live** version, join through `import_products`
(see the queries in section 8).

### `ram_version_devices`: one row per device (brand + model)

The four device keys are **merged**: a device listed in several keys is one row.

| Column | Filled from |
|---|---|
| `make`, `model` | The brand and model in any of the four device keys |
| `types` | Device types seen for it, joined with `\|` (e.g. `Phone`). Empty when it only came from `compatible_devices` |
| `best` | 1 if it is in `device_make_model_best` |
| `listed` | 1 if it is in a main list (not **only** in the best list). The Kit tester's device choices use `listed = 1` |

### `ram_version_vehicles`: one row per vehicle **year range**

| Column | Filled from |
|---|---|
| `make`, `model` | Vehicle keys above |
| `year_from`, `year_to` | Single years joined into ranges: 2015, 2016, 2017, 2019 → **2015–2017** and **2019–2019** (two rows) |
| `kind` | `car_truck`, or `motorcycle` from `make_model_motorcycle` |
| `best` | 1 for rows from `make_model_year_best` |

> One vehicle can have **several rows**: one per year range, plus separate
> `best = 1` rows. To count vehicles, count distinct `kind + make + model`
> (as `countVehicles()` in `worker/products/list.ts` does), not rows.

### `ram_version_locations`: one row per mounting place

| Column | Filled from |
|---|---|
| `area` | Before `>` in the `vehicle` metafield (e.g. `Car & Truck`) |
| `spot` | After `>` (e.g. `Dashboard`); `''` when there is none |

### `ram_version_parts`: one row per kit part

| Column | Filled from |
|---|---|
| `part_sku` | Each key of the `components` metafield |
| `position` | Its order in that list (0, 1, 2 …) |

## 5. `ram_product_versions.data_json`: the full clean record

The whole `CleanProduct` (see `worker/import/normalise.ts`) as JSON. The
screens and the Builder read products from here
(`JSON.parse(data_json)`); the separate columns and child tables exist so SQL can
**search and filter** quickly (by device, vehicle, place, part, ball size…).

| `data_json` field | From |
|---|---|
| `sku`, `barcode`, `handle`, `title`, `isLegacy`, `productType` | Section 3 |
| `solutionType`, `partTypes`, `ballSize`, `ballSizeSource`, `armLength`, `holePatterns` | Section 3 |
| `mountMethods`, `drilling`, `locations`, `deviceTypes` | Section 3 |
| `devices[]` | `{ make, model, types[], best, listed, sources[] }`; `sources` names the keys it came from |
| `vehicles[]` | `{ make, model, yearFrom, yearTo, kind, best }` (same rows as the table) |
| `components[]`, `rawComponentCount` | Part SKUs, and how many entries RAM's `components` had before cleaning |
| `partVariations[]` | `{ kind, sku, label }` |
| `tags[]`, `ramBestTag`, `threeMonth`, `threeYear`, `ramPrice` | Stored, not used for ranking |
| `warnings[]` | Oddities found while cleaning (shown in the import report) |

Reading one field with SQL: `json_extract(v.data_json, '$.holePatterns')`.

## 6. Keys that are NOT stored

These keys are in RAM's file but nothing reads them, so they are **not in the
database**. Product photos, descriptions and GPS City's prices come from GPS
City's own Shopify products instead. Using any of these is a scope decision.

| Where in the product | Keys |
|---|---|
| Product | `vendor`, `description_html`, `seo`, `product_line`, `images` |
| `variants[0]` | `map_price`, `weight`, `weight_unit` |
| Metafields (`ss_context`) | `product_line`, `product_features` |
| Metafields (`variant_attrs`) | `bundle_components`, `complete_solution`, `titled_complete_solution`, `product_upsells`, `eng_date`, `features`, `notify`, `overview`, `patented`, `resources`, `specs`, `warranty`, `web_title` |

Any metafield key **not named in section 3** is ignored.

## 7. Other tables (not filled from RAM's file)

| Table | Filled by | What |
|---|---|---|
| `feed_imports` | each RAM update | One row per update: `source` (api/file), `file_key` (the stored copy), `file_name`, `file_bytes`, `status`, product counts, `counts_json`, `problems_json`, who started it, when |
| `ram_products` | each RAM update | `first_seen_at`: when a SKU first appeared ("In RAM's data: since …") |
| `corrections` | staff, product page | Staff changes to `partTypes`, `ballSize`, `holePatterns`, `locations`, `drilling`, `devices` (`value_json`), with reason; `undone_at` when "Use RAM's value". **RAM's own data is never overwritten** |
| `pins_hides` | staff | Hide from Builder (everywhere or for one device) and pins |
| `shopify_products`, `shopify_variants` | "Read products from Shopify" and Shopify webhooks | GPS City's products: title, vendor, status, `mpn` (Shopify metafield `mm-google-shopping.mpn`), availability, SKU, barcode, `available_for_sale`, US/CA price |
| `product_links` | the app (matching) | GPS City variant → RAM SKU, `method`: `mpn` (GPS City's MPN = RAM SKU), `barcode` (same barcode) or `manual` (chosen by staff), and `problems` |
| `manual_links` | staff | Links chosen by staff, with reason |
| `product_history` | the app and staff | Every change per product, newest first |
| `product_syncs` | the app | Each Shopify read (bulk operation) and its result |
| `settings` | the app and staff | e.g. `live_import:shopify` (the live import id), Builder settings, rules |
| `shops`, `webhook_events`, `audit_log` | Shopify install, webhooks, the app | Store access, received webhooks, staff actions |

## 8. Useful queries

The live import id:

```sql
SELECT json_extract(value_json, '$') AS live_import_id FROM settings WHERE key = 'live_import:shopify';
```

Everything stored for one SKU in the live import:

```sql
SELECT v.* FROM import_products i
JOIN ram_product_versions v ON v.hash = i.hash
WHERE i.import_id = :live AND i.sku = 'RAM-EXAMPLE-1';
```

Its devices, vehicles, places and parts:

```sql
SELECT d.make, d.model, d.types, d.best, d.listed FROM import_products i JOIN ram_version_devices d ON d.hash = i.hash WHERE i.import_id = :live AND i.sku = 'RAM-EXAMPLE-1';
SELECT x.kind, x.make, x.model, x.year_from, x.year_to, x.best FROM import_products i JOIN ram_version_vehicles x ON x.hash = i.hash WHERE i.import_id = :live AND i.sku = 'RAM-EXAMPLE-1' ORDER BY x.kind, x.make, x.model, x.year_from;
SELECT l.area, l.spot FROM import_products i JOIN ram_version_locations l ON l.hash = i.hash WHERE i.import_id = :live AND i.sku = 'RAM-EXAMPLE-1';
SELECT p.part_sku, p.position FROM import_products i JOIN ram_version_parts p ON p.hash = i.hash WHERE i.import_id = :live AND i.sku = 'RAM-EXAMPLE-1' ORDER BY p.position;
```

Products that list one device:

```sql
SELECT DISTINCT i.sku FROM import_products i JOIN ram_version_devices d ON d.hash = i.hash
WHERE i.import_id = :live AND d.make = 'Acme' AND d.model = 'Phone 11' AND d.listed = 1;
```

Products that fit a vehicle in a year:

```sql
SELECT DISTINCT i.sku FROM import_products i JOIN ram_version_vehicles x ON x.hash = i.hash
WHERE i.import_id = :live AND x.make = 'Acme' AND x.model = 'Truck A'
  AND (x.year_from IS NULL OR 2020 BETWEEN x.year_from AND x.year_to);
```

Staff changes in use for one SKU (these win over RAM's values):

```sql
SELECT field, value_json, reason, created_by, created_at FROM corrections
WHERE sku = 'RAM-EXAMPLE-1' AND undone_at IS NULL ORDER BY created_at;
```

One field from the full record:

```sql
SELECT json_extract(v.data_json, '$.holePatterns') FROM import_products i
JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = :live AND i.sku = 'RAM-EXAMPLE-1';
```
