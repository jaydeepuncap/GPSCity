import { ComingLater, OutsideAdmin } from "../components/states";
import { inShopifyAdmin } from "../lib/api";
import type { Screen } from "./screens";

/** A screen that a later build step delivers. */
export function Placeholder({ screen }: { screen: Screen }) {
  return (
    <s-page heading={screen.title}>
      {!inShopifyAdmin() && <OutsideAdmin />}
      <ComingLater what={`The ${screen.title} screen`} step={screen.step} />
    </s-page>
  );
}
