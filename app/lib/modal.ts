// Open and close a pop-up window (Polaris s-modal) by its id, the way Shopify
// documents it (App Home v2.0 Modal API: shopify.modal.show(id) / hide(id)),
// never from an effect. Outside the admin, the window's own method is used.
// Shared by the Products list (Hide, Show, Run RAM update, Read products) and
// the product page's "Add" pop-ups.

type OverlayElement = HTMLElement & { showOverlay?: () => void; hideOverlay?: () => void };
type ModalApi = { show?: (id: string) => Promise<void>; hide?: (id: string) => Promise<void> };
const modalApi = () => (window.shopify as { modal?: ModalApi } | undefined)?.modal;
const overlay = (id: string) => document.getElementById(id) as OverlayElement | null;

/** Open a pop-up window by its id. */
export function showModal(id: string) {
  const api = modalApi();
  if (typeof api?.show === "function") void api.show(id).catch(() => overlay(id)?.showOverlay?.());
  else overlay(id)?.showOverlay?.();
}

/** Close a pop-up window by its id (same rules as showModal). */
export function hideModal(id: string) {
  const api = modalApi();
  if (typeof api?.hide === "function") void api.hide(id).catch(() => overlay(id)?.hideOverlay?.());
  else overlay(id)?.hideOverlay?.();
}
