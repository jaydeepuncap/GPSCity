import type { ReactNode } from "react";
import { num } from "../../lib/format";
import { plural } from "../products/labels";
import type { SetupInfo } from "./types";

/** One numbered step: what to do, why, and its button (right when wide, underneath when narrow). */
function Step({ n, title, done, children, button }: { n: number; title: string; done?: boolean; children: ReactNode; button?: ReactNode }) {
  return (
    <s-box padding="base" border="base" borderRadius="large" data-setup-step={n}>
      <s-query-container>
        <s-grid gridTemplateColumns="@container (inline-size > 440px) 1fr auto, 1fr" gap="small" alignItems="center" justifyItems="start">
          <s-stack gap="small-400">
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-text type="strong">
                {n}. {title}
              </s-text>
              {done && <s-badge tone="success">Done</s-badge>}
            </s-stack>
            <s-text color="subdued">{children}</s-text>
          </s-stack>
          {button}
        </s-grid>
      </s-query-container>
    </s-box>
  );
}

/** What to do on a store that has just got the app. Each store does this once. */
export function SetupCard({ setup, readButton, readMessages }: { setup: SetupInfo; readButton: ReactNode; readMessages: ReactNode }) {
  const vendors = setup.vendors.map((v) => `“${v}”`).join(" or ");
  return (
    <s-section heading="Set up this store" subheading="RAM's own data is already here: every store shares it. These steps are for this store only.">
      <s-stack gap="small">
        <Step n={1} title="Check the RAM vendor name" done={setup.read} button={<s-button href="/settings">Open Settings</s-button>}>
          The app looks for products whose vendor in Shopify is {vendors}. If your store writes it differently, change it in Settings.
        </Step>
        <Step n={2} title="Read your products from Shopify" done={setup.read && setup.matched > 0} button={readButton}>
          {setup.read ? `${num(setup.matched)} of ${plural(setup.products, "RAM product")} matched to RAM's data.` : "Finds your RAM products and matches them to RAM's data. Nothing changes in Shopify."}
        </Step>
        {readMessages}
        <Step n={3} title="Try it as staff" button={<s-button href="/tester">Open Kit tester</s-button>}>
          Give a shopper's answers and check the kits. Questions and ranking start with the standard ones; change them if this store needs its own.
        </Step>
        <Step n={4} title="Add the Builder to the theme">
          Create a page (Online Store → Pages) for the Builder. In an unpublished copy of your theme, open that page: Add section → Apps → Mount Builder. Enter this store's phone number under Help; until then no phone number is shown.
        </Step>
      </s-stack>
    </s-section>
  );
}
