# Dev-store checks: Products redesign (R.1–R.4, T.1–T.2) and the Question flow screen

Everything below was checked automatically outside Shopify (on a copy of the
real data, with the Shopify parts stood in). These items can **only** be checked
inside the Shopify admin on the **development store**. Never use GPS City's
live store for this.

Tick each box. If something fails, write what you saw (a screenshot helps).

## Before you start (Jaydeep)

The set-up steps that come before this list are in [`handover-developer.md`](handover-developer.md) (steps 1–8).

- [ ] `ALLOWED_SHOP_DOMAIN` under `[previews.vars]` in `wrangler.toml` set to the dev store's `….myshopify.com` address. If the app says **"This app is only for GPS City's store."**, this is missing or mistyped.
- [ ] Database changes (migrations 0001–0010) applied to the dev store's database **before** the new code.
- [ ] Branch `claude/nice-johnson-75o1lz` deployed to the dev store (the menu shows **Products** and **RAM updates**, not "Part data" / "Product matching").
- [ ] A RAM update has run (RAM updates → Run RAM update) and products have been read from Shopify (Products → Read products from Shopify).

## 1. Look

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 1.1 | Open **Products** | Read products from Shopify and Run RAM update at the top right. No grey summary lines above the card (RAM product counts, dates and matching figures are on **Overview**). One card, like the Uncap Quote app's Quotes list: underline tabs (All, Kits, Parts, GPS City only, Link problems, Hidden, each with a grey count; All bold and underlined); a full-width search box with **Filter** and **Export** beside it; a table with one line per product; a thin line, then "1–10 of N" in grey with **‹ Previous** (off) and **Next ›** | |
| 1.2 | Press **Filter** | A small pop-over with three groups (Type, GPS City, Attention) and counts | |
| 1.3 | Pick a filter | A removable chip under the search box; the list and counts change | |
| 1.4 | Open any product | The type (e.g. "Complete kit") as a badge beside the SKU in the title bar. Main column starts with the product card: the RAM product's title in bold, then the SKU as a grey chip and any Corrected / Hidden from Builder / Link problem badges (no picture on this row); then Basic information (5 small bordered tiles, 3 across, each only as tall as its text: Barcode (UPC), In RAM's data, Last RAM update, RAM group, Sold by GPS City; with "From RAM's data. These can't be changed here." in grey under the title), Connects, Mounting, Devices it fits, Vehicles it fits, Kit parts (kits only), (no reason card at the bottom: the reason is asked for in a pop-up when you press Update). Side column: Builder, History. On a phone the side column comes after the main column | |
| 1.4a | On that product, look at Connects, Mounting and Devices it fits; then make any change | Each field is in its own bordered box (Part types; Ball size with Arm length; Screw-hole patterns; Mounting method with Drilling; Where it mounts; Device type; Devices), never a box inside a box; "Part types", "Screw-hole patterns", "Where it mounts" and "Devices" each have a **+ Add** button at the end of their heading line; each opens a pop-up ("Add a part type", "Add a hole pattern", "Add a place", "Add a device") with **Add** and **Cancel**; after Add the pop-up closes and the new chip shows (saved only with Update); there is no reason card at the bottom of the page (Discard is in the save bar) | |
| 1.4c | On a linked product, look at the top card, the side column and the parts | The top card has the bold title, SKU chip and badges on the left and **Open in Shopify** (opens the product in Shopify), **Select product** and the red bin icon at the right end (under the title on a phone); under a thin line, "GPS City product" laid out like a line item: its own picture on the left (Shopify's grey placeholder when it has no image), its name, SKU/MPN/barcode and badges beside it, and "Only products from a RAM vendor…" in grey (no "Linked by …" line: how it was linked is in History) (with two or more linked products, each has its own **Open in Shopify** on its line; with none, only **Select product** shows, and "Not sold by GPS City…" under the line). The side column has only Builder and, at the bottom, a **History** card like the Uncap Quote app's Activity: a coloured dot and a grey connecting line per change (purple = staff, blue = RAM update, teal = Shopify, red = removed or deleted, grey = other), the change, then "date · who" in grey; the 5 newest show, with **View 5 more** under them (fewer when fewer are left; gone when all show); Kit parts / "Listed as a part of" are bordered rows with a blue SKU link | |
| 1.4e | Press **Read products from Shopify** once (after migrations 0008 and 0009), then open a linked product whose Shopify variant has its own picture (e.g. one of several variants with different photos); then, in Shopify, change that variant's picture and open the page again | The GPS City product's picture (under "GPS City product" in the top card) is **that variant's own** picture (the product's main picture only when the variant has none); after the change in Shopify, the new image shows within a minute (product update notification) and **no** new History line is added; a product with no image shows the grey placeholder | |
| 1.4f | Run **RAM updates → Run RAM update** once (after migration 0010), then open a **Not sold** product from **Products**; then open a product GPS City sells | On the Not sold product's page, RAM's picture is at the left of the top card's title (grey placeholder if RAM has none); the Products table itself shows no pictures; pages of products GPS City sells show **no** RAM picture, only the GPS City product's own. The RAM update adds **no** "Changed in RAM's data" History lines just for pictures | |
| 1.4d | Click the **GPS City only** tab and open a product | "GPS City only" badge beside the name; a top card like the RAM product page's: the product's own picture (grey placeholder when it has no image), bold title, its SKU as a grey chip, and **Open in Shopify** and **Link to a RAM product** at the right end (under the title on a phone); under a thin line, the grey line "This GPS City product has no RAM match…"; then **Basic information** ("From Shopify. Change these in Shopify." in grey) with tiles SKU, MPN, Barcode, Vendor, Availability, Read from Shopify ("—" when empty); the History card (dots and line, 5 at a time) in the right-hand column. **Link to a RAM product** opens the form in a bordered box inside the top card and reads **Cancel** while it's open | |
| 1.4b | Open a kit with vehicles | "From RAM's data. These can't be changed here." in grey under "Vehicles it fits"; one bordered box per brand, 2 across (1 on a phone) | |
| 1.5 | Look at a row's icons | Eye (View) and a red hide icon (Hide); a hidden product shows a **Show** button instead. Point at each icon: a small tooltip says "View" / "Hide from the Builder" | |
| 1.6 | Click the **Kits** tab, then **All** | Kits is bold and underlined, the button reads "Filter (1)", a "Type: Complete kits" chip shows under the search and only kits are listed; All clears it again | |
| 1.6a | Click an empty part of a row (e.g. its Type or Fits) | The product's page opens. Back, then press a row's red hide icon: only the Hide window opens, not the product's page | |
| 1.7 | With the mouse, point at a row's dotted-underlined text (description, ball size, place, GPS City SKU) | A tooltip with the full description / hole patterns and mounting / every place / the GPS City product, how it's linked and any link problem. Clicking the text opens the product's page | |
| 1.7a | Look at the **Product** and **GPS City product** columns | **No pictures** anywhere in the table: the GPS City product shows only its SKU (title and how it's linked in the tooltip), "Not sold" rows only "Not sold", the RAM SKU only the SKU. Pictures are on the product pages | |
| 1.8 | Press **Next**, then **Previous** | "11–20 of N", then "1–10 of N"; Previous is off on the first page and Next is off on the last | |
| 1.9 | On a phone, open **Products** and tap a row's ball size | The product's page opens (tooltips don't open on touch screens; the page has every detail) | |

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
| 3.4 | Change something, press **Update** (or **Save** in the save bar) | A pop-up "Save changes to *SKU*" opens, with "Changing: …" in grey and the box "Why are you making these changes? (required)"; its **Update** is off until a reason is typed; **Cancel** closes it and nothing is saved | |
| 3.5 | Write a reason in the pop-up and press its **Update** | The pop-up closes; a green notice at the top "*SKU* updated — N changes added to the history." (close it with ×); the History card shows one line per change. If saving fails, a red "Not saved" message shows inside the pop-up, which stays open with the reason kept | |

## 4. Linking a GPS City product (Shopify's product picker)

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 4.1 | On a RAM product, press **Select product** | Shopify's own product picker opens, showing only RAM-brand products: each product by name with its picture, and its variants listed under it | |
| 4.1a | Tick **two** variants of one product (or tick a whole product that has several variants) and press **Select** | A red message "Choose one variant only: tick the one variant under its product, then Select."; nothing changes | |
| 4.2 | Tick **one** variant under its product, press **Select**, then **Update** and write a reason in the pop-up | Before Update: "Will be linked when you update" with "Product title – variant title (SKU …)"; after: the product shows under "GPS City product" (no "Linked chosen by staff" line); takes 2–3 seconds; History shows "Staff linked this product…" | |
| 4.3 | Pick a product that was never read from Shopify | A plain message asking to read products from Shopify first; nothing saved | |
| 4.4 | Press the bin icon, then **Update** with a reason | "Not sold by GPS City"; the old product shows under GPS City only | |

## 5. Builder switch

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 5.1 | On a part used in kits, switch "Show in the Builder" off | A warning with how many kits it also hides | |
| 5.2 | **Update** with a reason | "Hidden" badge; the top button now says **Show in Builder**; beside "Show in the Builder" a small **ⓘ** button: pointing at it with the mouse shows "Hidden everywhere: *reason* (*who*, *when*)." (no grey line under the switch; on a phone the same facts are in History) | |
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

## 8. Wide tables, page bar, devices and the Rules page (T.1–T.2)

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| 8.1 | Open **Products** on a normal laptop screen | **No sideways scrollbar** under the table; 8 columns: Product, Type, Connects & mounting, Where it mounts, Fits, GPS City product, Availability, Actions | |
| 8.2 | Look at a product with a long description | The text wraps onto 2–4 lines under the SKU; places show as chips, one under another when there's no room | |
| 8.3 | Open **RAM updates**, **Rules and ranking**, **Kit tester** | Their tables use the full width of the page | |
| 8.3a | **RAM updates** | **Run RAM update** is the blue button at the top right; it opens a "Run RAM update" pop-up (the same one as on Products). Each history row is on one line; "+12 / ~30 / −2" shows "12 added, 30 changed, 2 removed" when you point at it. The eye button (tooltip **View**) opens that import's own page | |
| 8.3b | On an import's page | "‹ RAM updates" back link; title "Import of …" with its badge (e.g. **Live**) next to it; the file line, any problems or warnings, and the counts as small tiles; "What changed" with tabs **Added / Changed / Removed** (each with its number; just a sentence for the very first import). On an older import, **Roll back to this import** is at the top right and asks in a pop-up first: press **Cancel** unless you mean it | |
| 8.3c | **Kit tester** | One card at the top with two underline tabs, **All answers at once** (underlined first, with the grey "Try any set of shopper answers…" line) and **Question by question (as a shopper)**; there is no "How to test" drop-down. Click each tab: its form opens below. Question flow → **Preview in Kit tester** opens on **Question by question** | |
| 8.3d | Kit tester → **All answers at once**: pick a device type, then run | The answers are in three bordered boxes. "What the Builder found" shows five tiles (RAM kits checked, Fit these answers, Sold as a kit, Sold as a kit or as parts, Can be offered) and "Took … ms" in grey. "Every kit that can be offered" has one line per kit. "Kits that were not offered, and why (N)" is folded: **Show** opens the list, **Hide** folds it. Rules and ranking → **Check one shopper's question** shows the same three boxes in its pop-up | |
| 8.3e | Kit tester → **Question by question** | Grey intro; **Path** and **Shopper's market** side by side in a bordered box; with a saved draft, **Compare with the draft** is a switch with a grey line under it. The question card's heading ("… kits left") has **Back** and **Start over** at its right; answer one question, press **Back**, then **Start over**. With the comparison on, its **Back** and **Start over** sit at the right of the difference sentence | |
| 8.3f | **Settings** → Builder | Each setting in its own bordered box; the ways a shopper can start, Hide "(Legacy)" products and the arm-length setting are switches; drilling methods are still tick boxes; no "Save settings" card at the bottom. Flip **Hide "(Legacy)" products**: Shopify's save bar appears at the top. Press **Discard**: the switch goes back and the bar disappears. Flip it again and press **Save**: "Settings saved." shows at the top. Flip it back and save again to restore it. Leaving with unsaved changes asks first | |
| 8.3f1 | Settings → What counts as drilling | A method used by one product reads "(1 product)", not "(1 products)" | |
| 8.3g | **Settings** → Nightly RAM import | The four limits are boxes in a 2×2 grid, each with its explanation and default; the vendor names have their own box; one box shows **RAM's API key** with its **Set / Not set** badge and, when set, **Test key** at the right of that line, the grey explanation under it, and the test result inside the box. Change a limit: the save bar appears (press **Discard**) | |
| 8.4 | Make the window narrow (or open on a phone) | The Products table turns into a list; each item starts with the SKU and description | |
| 8.5 | Look at the Products page bar | 10 products a page; the back arrow is off on page 1; the right arrow goes to page 2 | |
| 8.6 | Type **3** in "Go to" and wait a second | Page 3 opens. **If typing does nothing, note it**: the fix is inside the shared page bar and needs Nil's approval | |
| 8.7 | Type a very big number in "Go to" | The last page opens; the right arrow is off there | |
| 8.8 | Look at the "Go to" box | A small box, not stretched across the bar | |
| 8.9 | Open and close each pop-up: **Run RAM update**, **Read products from Shopify**, a row's **Hide** and **Show** | Each closes with ×, Esc and Cancel; nothing stays stuck on screen | |
| 8.10 | Open **RAM-101U-2461** (or any product with no devices) → "Devices it fits" | A blue note "No devices on the list"; **+ Add** beside "Devices" opens "Add a device" with **Brand** and **Model** drop-downs; Model is off until a brand is chosen; Add is off until both are chosen | |
| 8.11 | Choose a brand and model, **Add**, then **Update** with a reason | The device shows as a chip; History has the reason; it's still there after reloading | |
| 8.12 | In **Kit tester**, choose that device | The product can now show for it (unless something else blocks it, such as a hidden part or not sold) | |
| 8.13 | Open a product with more than 10 devices | A count line, a search box and the device chips; searching narrows them | |
| 8.14 | Undo 8.11: remove the chip (×), reason, **Update** | The note from 8.10 is back | |
| 8.15 | On a Mac, switch on VoiceOver (**Cmd+F5**) and press **Tab** through the Products page bar | It says "Previous page, button" and "Next page, button". Switch VoiceOver off with Cmd+F5 again | |
| 8.16 | Open **RAM-B-138-GDS-DOCK-V1CPU** (or any kit with vehicles) | Right after "Devices it fits": **Vehicles it fits** with "N vehicles from N brands", "Cars & trucks", brands A–Z, lines like "F-650 · 2000–2025", green **Best fit** badges; nothing can be edited | |
| 8.17 | In its search box type **2020 F-150** | "F-150 · 2015–2027" shows (2020 is inside the years) | |
| 8.18 | Open a product with no vehicles (e.g. **RAM-101U-2461**) | "RAM lists no vehicles for this product…" | |
| 8.19 | **Rules and ranking** → Ranking order | A card with **Ranking order** and its grey explanation; a table: number, the step's name with a small **ⓘ** (pointing at it shows what the step does), and small **↑**, **↓** and red **bin** icon buttons, greyed out where they can't be used; the last row "RAM SKU, A to Z" with its ⓘ and "Always last". Press the bin on a step: it goes, and **+ Add step** appears at the card's top right; press it, choose the step, **Add step**: it comes back at the bottom and **+ Add step** goes. With VoiceOver on (Cmd+F5), Tab to the buttons: it says e.g. "Move up: In stock first, button" | |
| 8.19a | Same card, with a mouse (and on a tablet or phone with a finger) | Each step except "RAM SKU, A to Z" has Shopify's grey drag-handle icon before its number. Press the handle and move onto another step: the step fades, a blue line shows where it will land; let go and it moves there, the numbers update and the save bar appears. Letting go on "RAM SKU, A to Z" changes nothing. The ↑ / ↓ buttons still work. Press **Discard** | |
| 8.20 | Same page, top | One grey line "Changes to rules and ranking reach the Builder only when you save. Pins and hides save straight away." (no blue box); sections without numbers: **How parts connect** (each rule in its own bordered box with an on/off switch and its explanation in grey), **Ranking order**, **Check before saving** (with two buttons: **Quick check: the 20 devices with the most kits** and **Check one shopper's question**), then **Pins and hides**. No Save button on the page while nothing changed | |
| 8.21 | Press **↓** (Move down) on step 1 | **Shopify's save bar** (Save / Discard) slides in at the top; "Check before saving" says "You have unsaved changes" | |
| 8.22 | Click **Products** in the app menu while the bar shows | Shopify stops you and asks to save or discard first | |
| 8.23 | Press **Discard** in the bar | The saved order is back and the bar goes away. **Don't press Save** unless Uncap and GPS City agreed the change | |
| 8.24 | Narrow the window (or open on a phone) | The ranking table turns into a list: number above the step name, the icon buttons below (the ⓘ explanations open with a mouse only) | |
| 8.25 | Remove every step except **Lower price first** (don't save), then press **Quick check: the 20 devices with the most kits** | Right under the button: "N of 20 devices would get a different top 3", then a table: Device · **Now (saved settings)** · **With your changes**, each with 1st/2nd/3rd, SKU and product name, and badges **New in top 3**, **Was 2nd**, **Drops out** | |
| 8.26 | Change something else (e.g. untick a rule) | An **Out of date** warning above the result; tick it back and the warning goes | |
| 8.27 | Press **Check one shopper's question**, choose a device brand and model in the pop-up, press **Check these answers** | The pop-up closes and the result shows in the **Check before saving** card, in place of any earlier result: one row with the question in words (e.g. "Apple iPhone 15 Pro · US") and the before/after top 3. Press the button again: the pop-up keeps your last answers; **Cancel** closes it without checking | |
| 8.28 | With unsaved changes still showing, add or remove a **pin or hide** at the bottom | The pin/hide is saved (message at the top), your unsaved ranking stays as it was and the save bar is still there. Then press **Discard** in the bar | |
| 8.28a | Look at **Pins and hides** (bottom card) | **+ Add** at the card's top right; no form open on the page. With pins or hides: a table — the kit's SKU with a dotted underline (opens its product page; pointing at it shows its title, or "No longer in RAM's data"), a badge **Pinned #1/#2/#3** or **Hidden**, Where (Everywhere or the device), Why (pointing at it shows who and when), and a red **bin** icon. With none: "No kits or parts are pinned or hidden." | |
| 8.28b | Press the **bin** on a row | A pop-up "**Remove this pin?**" (or "Remove this hide?") naming the kit and where, with red **Remove** and **Cancel**. **Cancel** changes nothing. **Remove** saves straight away: the row goes and a message shows at the top. If it fails, the red message shows inside the pop-up | |
| 8.28c | Press **+ Add** | A pop-up "Add a pin or hide" with the note about hiding parts from Products, RAM kit SKU, Pin or hide, Position (off for Hide), brand and model (optional), Reason; **Add pin** / **Add hide** and **Cancel**. A missing SKU or reason, or only a brand, shows a red message inside the pop-up and keeps what you typed. A good one closes the pop-up and the new row shows | |
| 8.29 | **Kit tester** (and **Rules and ranking** → Check one shopper's question): look at the questions | "How does the shopper choose their device?" with **A specific device (brand and model)** or **Only a device type, no model**. Only one set of boxes shows at a time | |
| 8.30 | Choose **A specific device**, brand **Cobra** | Models read e.g. "25 LTD — no complete kits, 1 part" and "ESD 7570 — 2 complete kits" (no "(0 kits)") | |
| 8.31 | Switch to **Only a device type**, choose **Phone**, press **Test** | Brand and model disappear; results are for any phone. Press Test with no type chosen: "Choose a device type first." | |
| 8.32 | Choose **Their vehicle** | Brand, model, year and an optional **Device type** ("Any device"); no "How does the shopper choose…" box | |
| 8.33 | Open **RAM-B-138-GDS-DOCK-V1CPU** → Devices it fits | First line: **Device type [Phone]** "From RAM. Used when a shopper picks only a device type…"; then the devices under **Phone · 4** | |
| 8.34 | Press **+ Add** beside "Devices" and choose brand **Apple** | Models show their type, e.g. "iPad (10th Gen) — Tablet", "iPhone 15 — Phone". Add an iPad: it appears under a new **Tablet · 1** group. Then press **Discard** in the save bar | |
| 8.35 | Open **RAM-107BU** (a device type but no device list) | Device type [Fish Finder/Chartplotter]; a blue box "No specific devices listed … still shows when a shopper picks only a device type" | |
| 8.36 | Open **RAP-SB-178-300U** (a kit without its own type) | Device type [GPS] "Taken from its holder RAP-300U…" | |
| 8.37 | Open **RAM-101B2-TAB20U** and search **tablet** | "35 of 67 devices match." and only the **Tablet** group | |
| 8.38 | Open **RAM-101U-B-TD1** (a kit whose base sits inside a smaller kit) | **Where it mounts**: Boat › Flat Surface and Kayak › Flat Surface, with "Taken from its parts (RAM gives none for this product)". In **Products**, search RAM-101U-B-TD1: the "Where it mounts" column shows the same two places | |

## 9. Speed (as staff will feel it)

| # | Do this | Expected | Pass / Fail |
|---|---|---|---|
| 9.1 | List, filters, paging | About a second or less | |
| 9.2 | Open a product / save an edit | About a second or less | |
| 9.3 | Link or unlink a GPS City product | 2–3 seconds (every link is checked again) | |
| 9.4 | Export everything | A few seconds | |
| 9.5 | Question flow: **Publish…** → **Publish** (first check for a new draft) | Up to about half a minute of "Checking every answer…" in the pop-up, then it publishes or lists what to fix | |
| 9.6 | Question flow: **Publish…** → **Publish** again on the same draft (check reused) | About a second | |

## 10. Question flow screen (Q.1–Q.18, with Q.1a, Q.1b and Q.15a)

Start with no draft (if a blue **Draft** badge shows next to the page title, press
**Discard draft** first). Use any answers; the names below are examples.

| # | Do this | Expected | Pass / Fail |
|---|---|---|---|
| Q.1 | Open **Question flow** | Next to the page title "Question flow", a green **Live v1** badge. At the top of the card, a grey line ("Shoppers see version 1, published … by …") and the grey intro, then underline tabs **Device**, **Vehicle**, **Other (Component, not available yet)**, **Flow settings**, **History**: the chosen tab is underlined and its questions show inside the same card | |
| Q.1a | Device tab: look at the questions table | Each question is on one line: its number in grey, the name, and for Device type, Make and Model a grey **Locked** badge. Pointing at a row's **ⓘ** shows its notes, and for locked ones why (e.g. "Locked: Make depends on it… Can't be moved or hidden."). Locked rows' ↑ / ↓ / eye icons are greyed out. Other rows: ↑ / ↓ move the question, the eye icon hides or shows it (**Shown** / **Hidden** badge) | |
| Q.1b | Press **Edit** on **Where** | A large pop-up "Edit: Where" opens over the page (not under the list): one bordered box each for the question, the help line, "Select automatically…" (a switch) and "Offer Not sure / show all" (a switch, with its wording box when on); then the answers. Empty the question box: a red "These changes can't be saved yet" box shows at the top of the pop-up; type it back. **Done** (bottom right), ✕ or Esc closes it; your changes stay until **Save draft** | |
| Q.2 | Device tab: change a question's wording | Shopify's save bar appears. Press **Discard**: the old wording is back | |
| Q.3 | Change the wording again and press **Save draft** | The bar goes; the badge next to the title turns into a blue **Draft**, and the grey line at the top of the card says shoppers still see version 1 and when the draft was saved, with the **Preview in Kit tester** link under it | |
| Q.4 | **Edit** on **Where**; in the pop-up's answers, **Hide** one | A "Hide this answer?" box opens inside that answer's row and says what shoppers would lose ("…would no longer find it"). Confirm; the answer shows **Hidden** | |
| Q.5 | **Rename** an answer, **Pin** another | The wording box opens **inside that answer's row**, under its wording; the rows above don't move. **Renamed** and **Pinned 1** badges; "RAM's value: …" shows in grey under the new wording. Each row's actions fit on one line: **Rename**, **Pin** / **Unpin** and (for a hidden answer) **Show** as plain words; ↑ / ↓ for a pinned answer and an eye icon to hide, each named in a tooltip when you point at it | |
| Q.6 | Long lists (Make and Model) | A search box, pages of 50 with "1–50 of …" and ‹ Previous / Next › under the table (like the Products list), and a separate list of hidden answers | |
| Q.7 | **Other (Component…)** tab: **+ Create group** (top right of "Component types"), add a part type, then **Merge into…** on a group | The create form opens just under the heading; **Rename** and **Merge into…** open inside that group's row. "Unmapped RAM part types" is in its own bordered box. Counts update; there is no Delete button; **Remove** is greyed out on a group's last part type | |
| Q.7a | Question flow → **Other (Component)** → **Unmapped RAM part types (N)** | One short line per part type: its name, parts, then the drop-down (no "Group for …" label above it) with **Add** beside it. 10 rows per page with **‹ / ›** and "1–10 of N" under the list. Choose a group and press **Add** on any page: that row leaves the list and the type shows in the group above | |
| Q.7b | Question flow → **Device** tab, with a mouse | Questions that aren't **Locked** have the drag-handle icon; locked ones have none. Drag "With case or without" below the next question: it moves and the numbers update. Drag a question above a locked one: nothing moves and a yellow note says "Can't move it there: …". Press **Discard** in the save bar | |
| Q.7c | Question flow → **Edit** on Device type → Answers | Pin two answers: only pinned answers have the drag-handle icon. Drag "Pinned 2" onto "Pinned 1": their pin numbers swap. Press **Done**, then **Discard** in the save bar | |
| Q.7d | Question flow → **Edit** on Where → Answers → **Choose picture** on one answer | Shopify's own file window opens on top of the pop-up. Tick one picture and confirm: its small preview shows and the button says **Change**. **Change** opens with that picture ticked; closing the window changes nothing. The bin removes it. **Save draft**, reload: the picture is still there. Then **Discard draft** | |
| Q.7e | Question flow → **Edit** on Make | No Picture column: shoppers pick makes, models and years from a drop-down | |
| Q.8 | Save the draft, then **Preview in Kit tester** | The Kit tester opens on **Question by question** with **Compare with the draft** ticked and two columns, **Live (version 1)** and **Draft** | |
| Q.9 | Answer in either column | Both columns move on; a line above says where they differ (e.g. the draft asks another question here, or which kits are only in one list) | |
| Q.10 | Choose, in the Live column, the answer you hid in Q.4 | The Draft column says **Not offered in the draft: "…"** | |
| Q.11 | Back on Question flow | There is no **Check for dead ends** button and no "Last checked" line. **Publish…** (blue) and **Discard draft** are at the top right of the page, next to the title | |
| Q.12 | **Publish…** | A pop-up "Publish this draft as version 2?" lists what changes for shoppers, with **Publish** and **Cancel**. Press **Cancel**: nothing changes | |
| Q.13 | **Publish…** → **Publish** | "Checking every answer…" in the pop-up (note how long: ______). If it lists **things to look at** (yellow), read them and press **Publish anyway**; if it lists **problems** (red), nothing is published: press **Go to it** on one: the Publish pop-up closes and that question's Edit pop-up opens. Otherwise it makes version 2. The badge next to the title reads **Live v2** again | |
| Q.14 | Within a minute, Kit tester → Question by question (switch off) | Shows **Question list version 2** with your change | |
| Q.15 | **History** tab | A timeline, newest first: a dot per version (green for the live one), "Version 2" with a **Live** badge, what changed, then "Published … by You" in grey, and **Restore as draft** on the right | |
| Q.14a | **Vehicle** tab: the ⓘ of the vehicle's model question, then its **Edit** | The note says "Always asked."; in the pop-up, "Always asked, even when only one model is left…" stands where other questions have the "Select automatically…" switch | |
| Q.15a | **Flow settings** tab | Two bordered boxes: "Stop asking when this many kits or fewer are left" (a number box) and "Show kit counts to shoppers" (a switch, with 'e.g. "Car & Truck (49)". Default off.' in grey). Change either: Shopify's save bar appears; press **Discard** | |
| Q.16 | **Restore as draft** on version 1 (if there's a draft, a pop-up asks "Replace the draft with version 1?": press **Replace the draft**), then **Publish…** | Version 3, the same as version 1; History says "Restored from version 1". Shoppers are back to the original questions | |
| Q.17 | Make a change, save, then **Discard draft** (top right) → **Delete the draft** in the pop-up | The draft is gone; the page shows the live list | |
| Q.18 | Two browser tabs: save a draft in one, then save in the other | The second tab is told someone else saved first and nothing is overwritten | |

## 11. Storefront door (app proxy, P7)

Needs the dev app released (`npm run deploy:shopify:dev`) and its accesses
approved. Changed or replayed requests are covered by the automatic tests
(`worker/lib/app-proxy.test.ts`, `worker/routes/proxy.test.ts`).

| # | Do this | Expected | Pass / Fail |
|---|---|---|---|
| A.1 | In a private browser window, open `https://<dev store>/apps/ram-builder/v1/ping` | `{"ok":true,"loggedIn":false}` | |
| A.2 | Log in as a **test** customer on the dev store, open the same address | `{"ok":true,"loggedIn":true}` (no customer number shown) | |
| A.3 | Open `https://development-gpscity.uncap.workers.dev/proxy/v1/ping` directly | 401: "This request didn't come through GPS City's store." | |
| A.4 | Reload A.1 quickly more than 60 times in a minute | Eventually "Too many requests. Please wait a moment and try again." Note whether it happened per browser or for everyone: ______ (whether Shopify passes on the shopper's address) | |
| A.5 | Shopify admin → Settings → Apps → the app → **App Proxy URL** → **Customize URL**: change the subpath to `ram-test`, open `/apps/ram-test/v1/ping`, then change it back | Works at the new address | |
| A.6 | Kit tester → Question by question, answer to the end → **See other options (preview)**: choose a kit and its arm, **Show other options** | A "Preview only" note, then up to 10 arms with "Why it fits" (each join named), or a plain "No other part…" message. Choosing another kit clears the answer | |
| A.7 | Open `https://<dev store>/apps/ram-builder/v1/parts/search?q=…` with a RAM part number GPS City sells, typed in lower case with spaces instead of dashes and without its final "U" | `"status":"results"`, that part first or among the results, `"callUs":false` and a variant ID | |
| A.8 | The same with `q=ZZZ-404` | `"status":"not_found"`, `"callUs":true` | |
| A.8a | The same with a RAM kit GPS City doesn't sell as one product but sells every part of (Kit tester: "sold as parts") | `"soldAs":"parts"`, `"callUs":false`, one entry in `lines` and in `parts` per part | |
| A.8b | The same with a common arm's part number | `usedIn` lists up to 5 kits and how many `more` | |
| A.8c | The same with a "(Legacy)" product's part number (Settings hides Legacy) | That product isn't in the results | |
| A.8d | Builder page, start screen: type `zz` in the part-number box, then a part number GPS City sells, then `ZZZ-404` | "Type at least 3 characters…"; then a list with the exact match first, with prices as on the product pages; then "No match for…" with the phone number | |
| A.8e | In that list, open "What's in this kit" and press a part's number; then the browser's Back twice; then refresh on the list | That part's results; the list again; the start screen. Refresh brings the list back | |
| A.8f | Press **Add to cart** twice quickly on something in stock | "Adding…", then "Added to your cart.", once in the cart | |
| A.8g | On a kit's results, on a computer: press **Share**, then paste the link in a new tab | "Link copied. Paste it anywhere to share this kit."; the new tab opens the same kit. On a phone the phone's own share menu opens | |
| A.8h | Untick a part, then press **Print parts list** | One clean page without the store's header and footer: only the ticked parts, "Left out by you: …", the date of the prices, the link | |
| A.8i | Press **Email parts list** | Your own email app opens with the same list, nobody filled in. The page says "Nothing happened? Copy the parts list" | |
| A.8j | In a kit's link, change what stands after `kit=` to `NOT-A-KIT` and open it | "The kit in that link isn't one of the best options now…" above the current options | |
| A.8k | Draft theme's homepage (theme editor: **Add section** → **Apps** → **Builder shortcuts**): press **Phone** | The Builder opens on "Select Make and Model of Your Device", with Phone already chosen. If it opens a page without the Builder, fill in **Mount Builder page** in the block's settings | |
| A.8l | In the theme editor, set one button to another device and one to **No button** | The buttons change at once; "No button" leaves no gap. A device no kit fits is named in a note only staff see | |
| A.8m | Untick a part (Remove), then add `#top` to the end of the page's address and press Enter | The kit stays on screen and the part stays unticked | |
| A.8n | Open the Builder page with `&device=banana` at the end | "We couldn't use the choice in that link. Please start here." above the title | |
| A.8o | Shop by Device → **Scanner** → make **Honeywell** | It asks for the model, also when only a few kits are left | |
| A.8p | On a phone 360 pixels wide, go through the questions | "Next step: …" in the bar is never cut off, and nothing scrolls sideways | |
| A.8q | Press **Restart** with a double click | The question "Restart?" stays open: the second press doesn't answer it | |
| A.8s | On a kit's results, press a part's photo, then its name | Its product page opens in a new tab; the kit is still there in the first tab, with the same parts ticked. A part the store doesn't sell on its own has no underline and opens nothing | |
| A.8r | Question flow: choose a picture for one device type, **Save draft**, then **Publish**. After half a minute open the Builder → Device, then the homepage | The card and that device's homepage button show the picture; the others keep their drawings. Before publishing, nothing changes for shoppers | |
| A.9 | In the browser console on the dev store (a developer can do this), `fetch("/apps/ram-builder/v1/cart/check", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({kind:"part", sku:"<a part GPS City sells>"})}).then(r=>r.json())` | `{"ok":true,"lines":[…]}` with that part's variant | |
| A.9a | Repeat A.9 with the kit from A.8a: `{kind:"part", sku:"<that kit's RAM SKU>"}` | `"ok":true` and **one line per part** (the same parts as A.8a), each with `"_kit":"<that kit's RAM SKU>"` and the same `"_kit_id"` in its `properties`. No line for the kit itself | |
| A.10 | Mark that part's Shopify product **Draft** in the dev store, wait a few seconds, repeat A.9 | `"ok":false`, "… is no longer sold." (or "isn't sold online" once the app has heard about the change); then set it back to Active | |
| A.11 | A developer, with curl: call the store's `…/apps/ram-builder/v1/ping` address 61 times in a minute, then once more with a made-up `X-Forwarded-For: 1.2.3.4` header | "Too many requests" after 60, **and still** with the made-up header (faking an address doesn't give a fresh limit). Wait a minute before other checks | |

## 12. Builder rules on the store (P1, P4)

| # | Do this | You should see | Pass / Fail |
|---|---|---|---|
| B.1 | Kit tester: answer until a kit shows and note its RAM SKU. In the dev store, set that kit's Shopify product (or, for a kit sold as parts, one part's product) to **Draft**, wait a minute, test the same answers again | That kit is no longer offered. Set the product back to **Active** afterwards and it returns | |
| B.2 | The same with **Archived** instead of Draft | The same as B.1 | |
| B.3 | Settings → **Test key** with no RAM key saved | "Not set" | |
| B.4 | Save a made-up key (e.g. `abc`), **Test key** | "Rejected", and the key is never shown on screen | |
| B.5 | Once GPS City shares RAM's real key: save it, **Test key** | "Working" with the name and date of RAM's latest file | |

## 13. Acceptance tests 1–14: where each one is proven

**Dev-store run, 23 Dec 2026: every check in sections 1–12 passed** (reported
by Uncap). A.11: refused after 60 requests a minute, also with a made-up
address. Two shoppers get separate limits: while a laptop was refused, a
phone on mobile data still got `{"ok":true,…}` (reported by Uncap, 23 Dec
2026).

"Automated" means it runs with `npm test` on made-up data. "Real files" means
it runs only with the private files (`RAM_FEED_FILE`, `GPS_PRODUCTS_FILE`,
`REAL_EXPECTED_FILE`); without them it is reported as **skipped**, never as
passed.

| # | Test | Proven by |
|---|---|---|
| 1 | All tests pass; test E stays as recorded | Automated + real files (`worker/builder/engine-data.test.ts`) |
| 2 | A Draft or Archived product is never offered | Automated (`worker/builder/engine-data.test.ts`, "P1") + dev store B.1–B.2 |
| 3 | A wrong or missing signature is refused | Automated (`worker/lib/app-proxy.test.ts`, `worker/routes/proxy.test.ts`) + dev store A.3 |
| 4 | A customer ID from the browser is ignored | Automated (`worker/routes/proxy.test.ts`). The second half (saved kits) is **not applicable**: saved kits were skipped by Uncap's decision |
| 5 | No prices, staff IDs, staff notes or draft questions in shopper answers | Automated (`worker/routes/proxy-builder.test.ts`, all fields checked against a fixed list) |
| 6 | Shopper answers match the Kit tester, same order | Automated (made-up walk) + real files (every step of every path) |
| 7 | Every "See other options" part passes the connection rules | Automated (`engine/swap.test.ts`) + dev store A.6 |
| 8–10 | Part-number search | Automated (shapes, made-up numbers) + real files (the real numbers, from `REAL_EXPECTED_FILE`) + dev store A.7 |
| 11 | Unknown part number: "not found" + Call us | Automated (`worker/routes/proxy-search.test.ts`) + dev store A.8 |
| 12 | One part sold out: named, no partial kit | Automated (`worker/routes/proxy-cart.test.ts`) + dev store A.9–A.10 |
| 13 | A rejected nightly file sends one alert email | **Not applicable**: alert emails were skipped by Uncap's decision (P3) |
| 14 | customers/redact deletes only that customer's kits | **Not applicable**: saved kits were skipped by Uncap's decision (P12); the app stores no customer data |

## Known open items (not failures)

- Shopify's real styling couldn't be loaded in the automatic checks, so the look
  of every screen is only confirmed here.
- The dead-end check's memory use was measured outside Cloudflare and looks
  well within a Worker's limit; Q.11 confirms it on Cloudflare. If the check
  fails with an error instead of a result, write down what it said.

Checked by: ____________  Date: ____________
