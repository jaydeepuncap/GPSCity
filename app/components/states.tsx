// Shared states for every screen (brief: "Every screen needs empty, loading and
// error states, and plain labels with no field names").

import type { ReactNode } from "react";

export function Loading({ what = "Loading…" }: { what?: string }) {
  return (
    <s-section>
      <s-stack direction="inline" gap="base" alignItems="center">
        <s-spinner accessibilityLabel={what} size="base" />
        <s-text>{what}</s-text>
      </s-stack>
    </s-section>
  );
}

export function Empty({ heading, children }: { heading: string; children?: ReactNode }) {
  return (
    <s-section>
      <s-heading>{heading}</s-heading>
      {children && <s-paragraph>{children}</s-paragraph>}
    </s-section>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <s-banner tone="critical" heading="Something went wrong">
      <s-paragraph>{message}</s-paragraph>
      {onRetry && (
        <s-button slot="secondary-actions" onClick={onRetry}>
          Try again
        </s-button>
      )}
    </s-banner>
  );
}

export function OutsideAdmin() {
  return <s-banner tone="info">Open this app from the Shopify admin to see your store's data.</s-banner>;
}
