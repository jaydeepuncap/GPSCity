// "Export" (R.2): downloads every product that matches the current search and
// filters as a CSV file (GET /api/products/export, R.1), signed with the
// session token. The file is handed to the browser as a download.
// Needs checking on the dev store: that Shopify's admin frame lets the download start.

import { useState } from "react";
import { apiDownload } from "../../lib/api";
import { num } from "../../lib/format";

export function ExportButton({ query, onMessage, slot }: { query: string; onMessage: (message: string, isError?: boolean) => void; slot?: string }) {
  const [busy, setBusy] = useState(false);
  const run = () => {
    setBusy(true);
    apiDownload(`/products/export${query ? `?${query}` : ""}`)
      .then(({ blob, filename, rows }) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        onMessage(rows === null ? "Export ready." : `Exported ${num(rows)} product${rows === 1 ? "" : "s"}.`);
      })
      .catch((e: Error) => onMessage(e.message || "The export didn't work. Try again.", true))
      .finally(() => setBusy(false));
  };
  return (
    <s-button slot={slot} icon="export" onClick={run} loading={busy || undefined} data-action="export">
      Export
    </s-button>
  );
}
