/*
 * RAM Mount Builder: prices and stock. Fetched together with ram-builder-steps.js.
 * They come straight from the store, at each product's own address, so they are the
 * ones this shopper sees on the product page: for their country and their account.
 * They never come from RAM or from our app.
 * Shoppers can read this file: never put a secret in it.
 */
(() => {
  "use strict";

  const TIMEOUT_MS = 8000;
  const numberOf = (variantId) => Number(String(variantId).split("/").pop());

  /** The block says which currency and language this shopper has. */
  function prices(block) {
    const { currency = "USD", language = "en", country = "US" } = block.dataset;
    const products = new Map();
    const pageOf = (handle) => `${window.Shopify?.routes?.root ?? "/"}products/${encodeURIComponent(handle)}`;

    /** The product, null when this shopper can't buy it, or an error when the store didn't answer. */
    function product(handle) {
      if (!products.has(handle)) {
        const answer = fetch(`${pageOf(handle)}.js`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) }).then((res) => {
          if (res.status === 404) return null;
          if (!res.ok) throw new Error(`The store answered ${res.status}`);
          return res.json();
        });
        answer.catch(() => products.delete(handle)); // Ask again next time.
        products.set(handle, answer);
      }
      return products.get(handle);
    }

    /**
     * What one costs now: { state: "ok", amount, inStock }, amount in hundredths.
     * "none": not sold online to this shopper. "failed": the store didn't answer.
     */
    async function offer({ handle, variantId }) {
      if (!handle || !variantId) return { state: "none" };
      try {
        const found = (await product(handle))?.variants.find((one) => one.id === numberOf(variantId));
        return found ? { state: "ok", amount: found.price, inStock: found.available } : { state: "none" };
      } catch {
        return { state: "failed" };
      }
    }

    /** The product page, opened on the very part that is shown. */
    const pageFor = ({ handle, variantId }) => `${pageOf(handle)}?variant=${numberOf(variantId)}`;

    let format;
    try {
      format = new Intl.NumberFormat(`${language.split("-")[0]}-${country}`, { style: "currency", currency, currencyDisplay: "narrowSymbol" });
    } catch {
      format = new Intl.NumberFormat("en-US", { style: "currency", currency });
    }
    /** "$20.00", or "$20.00 USD" with its currency. Shopify always counts in hundredths. */
    const money = (amount, named) => format.format(amount / 100) + (named ? ` ${currency}` : "");

    return { offer, money, pageFor };
  }

  window.gcrb.prices = prices;
})();
