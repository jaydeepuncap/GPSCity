import { useCallback, useEffect, useState } from "react";
import { apiGet, inShopifyAdmin } from "./api";

export type Loadable<T> =
  | { status: "outside" }
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: "error"; message: string };

/**
 * Load GET /api{path} with the shared loading / error / outside-Shopify states.
 * reload() refreshes in the background: the page keeps its current data meanwhile.
 */
export function useApi<T>(path: string | null): Loadable<T> & { reload: () => void } {
  const [state, setState] = useState<Loadable<T>>(() => (inShopifyAdmin() ? { status: "loading" } : { status: "outside" }));
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!inShopifyAdmin() || path === null) return;
    let cancelled = false;
    // A reload keeps showing the current data until the new data arrives, so
    // messages on the page (e.g. an import result) aren't wiped out.
    setState((prev) => (prev.status === "ready" ? prev : { status: "loading" }));
    apiGet<T>(path)
      .then((data) => !cancelled && setState({ status: "ready", data }))
      .catch((err: Error) => !cancelled && setState({ status: "error", message: err.message || "The app couldn't load this page." }));
    return () => {
      cancelled = true;
    };
  }, [path, tick]);

  return { ...state, reload };
}
