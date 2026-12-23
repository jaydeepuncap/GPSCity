// Polaris web components (s-*) and App Bridge elements are custom elements
// loaded from Shopify's CDN (see index.html). React's JSX types don't know
// them, so the ones this app uses are declared here.
// Reference: https://shopify.dev/docs/api/app-home/latest/web-components

import type { DetailedHTMLProps, HTMLAttributes } from "react";

type Base = DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>;
/** Polaris attributes are plain strings/booleans on the element. */
type Props = Base & Record<string, unknown>;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      "s-app-nav": Props;
      "s-link": Props & { href?: string; rel?: string };
      "s-page": Props & { heading?: string };
      "s-section": Props & { heading?: string };
      "s-box": Props;
      "s-stack": Props;
      "s-grid": Props;
      "s-query-container": Props;
      "s-heading": Props;
      "s-paragraph": Props;
      "s-text": Props;
      "s-banner": Props & { tone?: "info" | "success" | "warning" | "critical"; heading?: string };
      "s-badge": Props & { tone?: string };
      "s-button": Props & { variant?: string; disabled?: boolean; loading?: boolean };
      "s-spinner": Props;
      "s-divider": Props;
      "s-icon": Props & { type?: string; tone?: string };
      "s-unordered-list": Props;
      "s-list-item": Props;
      "s-table": Props;
      "s-table-header-row": Props;
      "s-table-header": Props;
      "s-table-body": Props;
      "s-table-row": Props;
      "s-table-cell": Props;
      "s-select": Props & { label?: string; value?: string };
      "s-option": Props & { value?: string; selected?: boolean };
      "s-search-field": Props & { label?: string; value?: string; placeholder?: string };
      "s-text-field": Props & { label?: string; value?: string; placeholder?: string; error?: string; details?: string };
      "s-checkbox": Props & { label?: string; checked?: boolean; details?: string; disabled?: boolean };
      "s-popover": Props;
      "s-chip": Props;
      "s-switch": Props & { label?: string; checked?: boolean };
      "ui-save-bar": Props & { id?: string };
      "s-choice-list": Props & { label?: string; multiple?: boolean };
      "s-choice": Props & { value?: string; selected?: boolean };
      "s-clickable-chip": Props & { removable?: boolean };
      "s-clickable": Props & { href?: string };
      "s-tooltip": Props & { id?: string };
      "s-modal": Props & { heading?: string };
      "s-thumbnail": Props & { src?: string; alt?: string; size?: string };
      "s-number-field": Props & { label?: string; value?: string; min?: number; max?: number };
    }
  }
}
