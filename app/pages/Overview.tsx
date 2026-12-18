import { ComingLater, ErrorState, Loading, OutsideAdmin } from "../components/states";
import type { ShopResponse } from "../lib/api";
import { useApi } from "../lib/useApi";

/** Overview (R6). The status content arrives in build step 5.3. */
export function Overview() {
  const shop = useApi<ShopResponse>("/shop");
  return (
    <s-page heading="Overview">
      {shop.status === "outside" && <OutsideAdmin />}
      <ComingLater what="The status summary" step={5} />
      <s-section>
        {shop.status === "loading" && <Loading what="Connecting to your store…" />}
        {shop.status === "error" && <ErrorState message={shop.message} onRetry={shop.reload} />}
        {shop.status === "ready" && (
          <s-text color="subdued">
            Connected to {shop.data.shop.name ?? shop.data.shop.domain} ({shop.data.shop.domain}). Store access{" "}
            {shop.data.token.fresh ? "is working" : "needs renewing"}
            {shop.data.token.refreshable ? " and renews automatically" : ""}.
          </s-text>
        )}
      </s-section>
    </s-page>
  );
}
