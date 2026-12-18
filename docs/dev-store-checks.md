# Dev-store checks: Products redesign (R.1–R.4)

Everything below was checked automatically outside Shopify (on a copy of the
real data, with the Shopify parts stood in). These items can **only** be checked
inside the Shopify admin on the **development store**. Never use GPS City's
live store for this.

Tick each box. If something fails, write what you saw (a screenshot helps).

## Before you start (Jaydeep)

The set-up steps that come before this list are in [`handover-developer.md`](handover-developer.md) (steps 1–8).

- [ ] `ALLOWED_SHOP_DOMAIN` under `[previews.vars]` in `wrangler.toml` set to the dev store's `….myshopify.com` address. If the app says **"This app is only for GPS City's store."**, this is missing or mistyped.
- [ ] Database changes (migrations 0001–0004) applied to the dev store's database **before** the new code.
- [ ] Branch `claude/nice-johnson-75o1lz` deployed to the dev store (the menu shows **Products** and **RAM updates**, not "Part data" / "Product matching").
- [ ] A RAM update has run (RAM updates → Run RAM update) and products have been read from Shopify (Products → Read products from Shopify).

## 1. Look

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 1.1 | Open **Products** | Shopify-style page: buttons at the top right, search box, "Add filter", a table, "Page 1 of N" at the bottom | |
| 1.2 | Press **Add filter** | A small pop-over with three groups (Type, GPS City, Attention) and counts | |
| 1.3 | Pick a filter | A removable chip under the search box; the list and counts change | |
| 1.4 | Open any product | Cards in this order: Basic information, Connects, Mounting, Devices it fits, Kit parts (kits only), Reason for this update, GPS City product, Builder, History | |
| 1.5 | Look at a row's icons | Eye (View), pencil (Edit) and a red hide icon (Hide); a hidden product shows a **Show** button instead | |

## 2. Moving around

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 2.1 | Click a RAM SKU, View or Edit | The product's page opens **inside** the admin (the Shopify menu stays) | |
| 2.2 | Filter the list, open a product, press **‹ Products** | The list comes back with the same search and filters | |
| 2.3 | Use the browser's Back button | Same as 2.2 | |
| 2.4 | Press **Open in Shopify** on a linked product | That product opens in Shopify's own product page | |
| 2.5 | Open an old bookmark like `/products?filter=gps_only` | Products, filtered to GPS City only | |

## 3. Saving changes (Shopify's save bar)

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 3.1 | On a product, change the ball size | Shopify's grey save bar appears at the top; **Update** turns on | |
| 3.2 | Press **Discard** in the save bar | The old value is back; the save bar goes away | |
| 3.3 | Change something, then click **Products** in the menu | Shopify asks if you want to leave without saving | |
| 3.4 | Change something, press **Update** with no reason | "Please write why you made these changes…"; nothing saved | |
| 3.5 | Write a reason, press **Update** (or **Save** in the save bar) | A short message at the bottom ("… saved: N changes added to the history"); the History card shows one line per change | |

## 4. Linking a GPS City product (Shopify's product picker)

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 4.1 | On a RAM product, press **Select product** | Shopify's own product picker opens, showing only RAM-brand products | |
| 4.2 | Pick a product, write a reason, **Update** | "Linked chosen by staff"; takes 2–3 seconds; History shows "Staff linked this product…" | |
| 4.3 | Pick a product that was never read from Shopify | A plain message asking to read products from Shopify first; nothing saved | |
| 4.4 | Press the bin icon, write a reason, **Update** | "Not sold by GPS City"; the old product shows under GPS City only | |

## 5. Builder switch

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 5.1 | On a part used in kits, switch "Show in the Builder" off | A warning with how many kits it also hides | |
| 5.2 | Write a reason, **Update** | "Hidden" badge; the top button now says **Show in Builder** | |
| 5.3 | Press **Show in Builder**, reason, **Update** | Shown again; both lines in History | |

## 6. Export (the one real unknown)

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 6.1 | Filter the list, press **Export** (try Chrome **and** Safari) | A file `gps-city-products-YYYY-MM-DD.csv` downloads; message "Exported N products" | |
| 6.2 | Compare | The number of rows in the file = the number of items the list shows | |
| 6.3 | Open the file in Excel | Symbols such as ® ™ ° " show correctly; 16 columns | |

If **6.1 fails** (nothing downloads inside the admin), note the browser. The fix
(a one-time download link) is **OUT OF SCOPE – needs Nil's approval**.

## 7. Only GPS City's store (10.2) and Shopify access renewal (10.3)

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 7.1 | Open the app on a **different** test store (if one is available) | "This app is only for GPS City's store." and nothing else | |
| 7.2 | **The next day** (the app's access to Shopify lasts about an hour), open **Settings** | "Store access is working and renews automatically" | |
| 7.3 | Same day, open **Overview** | Last night's product re-check finished without "Shopify access has expired" | |

## 8. Speed (as staff will feel it)

| # | Do this | Expected | Pass / Fail |
|---|---|---|---|
| 8.1 | List, filters, paging | About a second or less | |
| 8.2 | Open a product / save an edit | About a second or less | |
| 8.3 | Link or unlink a GPS City product | 2–3 seconds (every link is checked again) | |
| 8.4 | Export everything | A few seconds | |

Checked by: ____________  Date: ____________
