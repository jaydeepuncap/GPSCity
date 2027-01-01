# RAM Mount Builder on the store: notes for staff

For staff who look after a store with the app. No code needed. The Builder is two
app blocks you add in the theme editor, like any other section:

- **Mount Builder**: the Builder itself. Shoppers answer a few questions, or type a
  part number, and get up to three kits.
- **Builder shortcuts**: 8 device buttons for the homepage. Each opens the Builder
  with that device already chosen.

Always try a change on an **unpublished copy** of the theme first.

## Where to change what

| To change | Go to |
|---|---|
| Start screen: headings, the two cards' text and pictures, part-number box | Theme editor → **Mount Builder** block → Start screen, Part-number box |
| Phone number and help lines | The same block → **Help**. `[phone]` in a line becomes the phone link. Each store enters its own number; without one, no phone number or help line is shown |
| The line under each part of a kit; the Contact us page | The same block → **Results screen** |
| Words in the pop-ups (Restart, unticking a part, no drilling) | The same block → **Pop-ups and notes** |
| The questions: wording, order, answer names, which answers are hidden | RAM Builder app → **Question flow** (then publish the changes) |
| The picture on each answer card, and on the homepage buttons | RAM Builder app → **Question flow** → Edit → Answers → **Choose picture** (then publish) |
| Which paths shoppers see (Device, Vehicle), special orders | RAM Builder app → **Settings** |
| Which kits come first, or never | RAM Builder app → **Ranking**, pins and hides |
| Product names, pictures, prices, stock | The Shopify product, as always |
| Homepage heading and the 8 buttons | Theme editor → **Builder shortcuts** block |
| Small fixed words ("Add to cart", "Out of stock", "Filter…") | They come with the app: ask the developer |

Good to know:
- Pictures for the two start cards: 480 x 220 pixels or larger. Without one, shoppers
  see a grey placeholder.
- Pictures for answer cards: square, 400 x 400 pixels or larger. Without one, shoppers see
  the Builder's own drawing, or a grey placeholder. Use one style within a question.
- The Device and Vehicle paths each have their own pictures. The homepage buttons use the
  ones from the Device path's "Device type".
- On a kit's results, a part's photo and name open its product page in a new tab. This
  only happens when the store sells that part to this shopper; there is nothing to set.
- A device button is hidden from shoppers while no kit fits that device. In the
  theme editor a note tells you which.
- Question flow doesn't offer "Not sure / show all" for make, model and year: shoppers
  answer those in dropdowns, which don't have it.
- Question flow → Device → Make or Model → **When to ask** → **Ask only when it changes the kits**:
  choose it for a device type to skip make and model while every model gets the same
  kits in the same order. The pop-up says what the model changes right now. A new RAM kit,
  or a pin or hide for one model, brings the question back by itself.
- The same list has a row **Vehicle year, make and model**, which laptops are asked instead. Its
  **When to ask** can switch that off: laptop shoppers then see only kits that aren't for certain
  vehicles, and the pop-up says how many they stop seeing. While every laptop kit is for
  certain vehicles, they are asked all the same. On the Vehicle path these questions are
  always asked.
- Question flow → **When to ask**, on any question that isn't locked: always ask, skip it for
  certain earlier answers, ask it only for certain answers, or hide it. Skipping a question
  never removes a kit. When an answer a condition uses is no longer offered, or the earlier
  question wasn't asked, shoppers are asked. Try a saved draft in the Kit tester before
  publishing it.
- Question flow → **Add question**, on the Device and Vehicle paths: a question of your own,
  up to 3 on each path. You write the question, a short name for the step bar and 2 to 12
  answers, and tick which kits each answer keeps: by mounting method, ball size or arm
  length, as RAM gives them. The number of kits is shown as you tick; only
  kits that shoppers can reach on that path count.
  - Or choose **Only decide later questions**: every answer keeps all kits, and you use the
    answers in **When to ask** on later questions. Until one of them does, shoppers aren't
    asked it ("Not asked yet"). They are asked it only while the answer can change which
    questions come. It has no "Not sure / show all": add an answer of your own if shoppers may
    not know.
  - It can't come before the locked questions, because those decide which kits fit.
  - When its answers narrow the kits, "Not sure / show all" is always the last one. Kits that are in none of your answers
    are found only there.
  - Shoppers aren't asked it when few kits are left, or when its answers would change nothing.
  - It can be used in **When to ask** on later questions. While it is, it can't be removed:
    change that condition first.
  - Links shoppers already have still open after you change or remove it.
- The step bar at the top follows the question order of Question flow. A step a shopper
  doesn't need is left out once they are past it, or as soon as a condition (When to ask)
  skips it, so the bar can get shorter on the way.
- A link or an earlier answer for a question that is now skipped by a condition still works:
  the answer is left out, and a line above the question or the kits says so.
- When a shopper was never asked about drilling, a kit that may need it says so: on the kit,
  and on its printed and emailed parts list. When a condition skips the place or the exact
  spot, or you hide that question, "Why this fits" lists where the kit mounts.
- Don't change **App address** in either block, unless the app proxy address was
  changed in Shopify.

## Adding the blocks to a theme

1. Online Store → Themes → the unpublished copy → **Customize**.
2. Open the page made for the Builder (on the test store: "Build a mount", template
   `mount-builder`).
3. **Add section** → **Apps** → **Mount Builder**. Turn **Make section full width** off
   and save.
4. Open the homepage. **Add section** → **Apps** → **Builder shortcuts**. If its page
   isn't at the address `build-a-mount`, choose it at **Mount Builder page**. Save.
5. In the preview, press a device button. The Builder should open with that device
   chosen.

To take a block off, remove its section. Nothing is left behind in the theme.

## A new store: first set-up

Each store does this once. The app's **Overview** shows the same steps in "Set up this
store" for the first 14 days, and for as long as no product is matched.

1. **Settings** → "RAM vendor name(s) in Shopify": the vendor name must be exactly what
   the store's RAM products have in Shopify.
2. **Overview** → **Read products from Shopify**. It takes a few minutes and changes
   nothing in Shopify. After that the app keeps itself up to date.
3. **Kit tester**: try a few devices and vehicles. The questions, the ranking and the
   settings start with the standard ones; what you change is for this store only.
4. Create a page for the Builder: Online Store → Pages → Add page. With the address
   `build-a-mount`, the homepage buttons find it by themselves.
5. Add the blocks to an unpublished copy of the theme (above): open that page in the theme
   editor first, because Mount Builder is only offered on pages. A page template of its own
   keeps it off your other pages. Enter the store's
   **phone number** under **Help**.

RAM's own data is shared: a RAM update, and the import limits in Settings, count for
every store.

## When a shopper reports a problem

| They see | It means | Do this |
|---|---|---|
| "Out of stock" and the button is off | At least one ticked part is sold out in Shopify | Check that part's stock. The Builder names it |
| "… Please contact us" | The store doesn't sell the part online, or it is hidden or discontinued | Sell or link the product in the app (Products), if it should be sold |
| A message with the phone number and **Try again** | The app or Shopify didn't answer | Try it yourself. If it stays, tell the developer |
| "The kit in that link isn't one of the best options now" | An old link; the best kits have changed | Nothing: the current kits are shown below it |
| "We couldn't use the choice in that link" | The link names a device or answer that no longer exists | Correct the link, if it is ours |
| A kit that shouldn't be there | RAM's data says it fits | App → **Kit tester**: give the same answers, see why it is offered, then hide or correct it |

## Before launch

To do:
- [ ] Pictures for the two start cards.
- [ ] The homepage tile "Build your own mount kit" now links to nothing (`#`). Link it to
      the Builder's page.
- [ ] The cart shows the placeholder text "[chosen model]". It comes from the theme, not
      from the Builder.
- [ ] The theme's cart must not show the kit's hidden notes (names that start with `_`).
      Check with a kit that is sold as parts; if they show, a theme developer hides them.
- [ ] Try it on real phones (iPhone and Android) and with a screen reader. This hasn't
      been done.
- [ ] Try prices and stock for Canada and for a B2B customer. The test store has neither.
- [ ] Try it with GPS City's real stock. Most products on the test store have none.

To decide (Nil / GPS City):
- [ ] Some kits sold as separate parts may be missing a part. Hide them until
      staff have checked them?
- [ ] Buying the parts one by one often costs more than the kit as one product. Is that OK?
- [ ] **Question flow: Stop asking when this many kits or fewer are left** is 3. The device's make
      and model, and the vehicle, are always asked. With 0, every question that still makes
      a difference is asked.
- [ ] A laptop shopper who skips the vehicle can still be shown kits made for one vehicle.
      Hide those?
- [ ] A "Hardware" part of the kit (bolts and so on) needs more of RAM's data. Import it?

Left out of this version: saving a kit, Add-ons, "See other options", quantities other
than 1, and a "See all devices" button.
