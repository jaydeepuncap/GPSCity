import { useEffect, useState } from "react";
import { Routes, Route } from "react-router";
import { apiGet, inShopifyAdmin, type ShopResponse } from "./lib/api";

// Polaris web components (s-*) are custom elements; React's JSX types don't
// know about them, so we declare the few this skeleton uses.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      "s-page": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        heading?: string;
      };
      "s-section": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
      "s-paragraph": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
      "s-banner": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        tone?: "info" | "success" | "warning" | "critical";
      };
    }
  }
}

type HomeState =
  | { status: "loading" }
  | { status: "outside" }
  | { status: "ready"; data: ShopResponse }
  | { status: "error"; message: string };

function Home() {
  const [state, setState] = useState<HomeState>(() =>
    inShopifyAdmin() ? { status: "loading" } : { status: "outside" },
  );

  useEffect(() => {
    if (!inShopifyAdmin()) return;
    apiGet<ShopResponse>("/shop")
      .then((data) => setState({ status: "ready", data }))
      .catch((err: Error) => setState({ status: "error", message: err.message }));
  }, []);

  return (
    <s-page heading="GPSCity">
      <s-section>
        {state.status === "loading" && <s-paragraph>Connecting to your store…</s-paragraph>}
        {state.status === "outside" && (
          <s-banner tone="info">Open this app from the Shopify admin to connect your store.</s-banner>
        )}
        {state.status === "error" && <s-banner tone="critical">Could not connect: {state.message}</s-banner>}
        {state.status === "ready" && (
          <>
            <s-paragraph>
              Connected to: <strong>{state.data.shop.name ?? state.data.shop.domain}</strong> ({state.data.shop.domain})
            </s-paragraph>
            <s-paragraph>
              Token: {state.data.token.fresh ? "fresh" : "needs renewal"}
              {state.data.token.refreshable ? ", renews automatically" : ""}
            </s-paragraph>
          </>
        )}
      </s-section>
    </s-page>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="*" element={<Home />} />
    </Routes>
  );
}
