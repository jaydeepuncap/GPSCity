import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import { parseRawQuery, signedString, verifyAppProxy } from "./app-proxy";

// P7 / acceptance test 3: Shopify's app proxy signature check.
// The two fixed examples are Shopify's own (secret "hush"), from
// https://shopify.dev/docs/apps/build/online-store/app-proxies/authenticate-app-proxies

const NOW = 1317327555;
const SHOPIFY_LOGGED_IN =
  "extra=1&extra=2&shop=shop-name.myshopify.com&logged_in_customer_id=1&path_prefix=%2Fapps%2Fawesome_reviews&timestamp=1317327555&signature=4c68c8624d737112c91818c11017d24d334b524cb5c2b8ba08daa056f7395ddb";
const SHOPIFY_GUEST =
  "extra=1&extra=2&shop=shop-name.myshopify.com&logged_in_customer_id=&path_prefix=%2Fapps%2Fawesome_reviews&timestamp=1317327555&signature=e072b6d7e6622d85912a5214b860d3100dc1e73d9bc29f43796ac8c9ff8093cb";
const hush = { current: "hush" };

/** Sign a raw query the way Shopify does (test helper; the signed string itself is pinned by Shopify's examples). */
function sign(rawQuery: string, secret = "hush"): string {
  const sig = createHmac("sha256", secret).update(signedString(parseRawQuery(rawQuery)!)).digest("hex");
  return `${rawQuery}&signature=${sig}`;
}
const base = (extra = "", ts = NOW) =>
  `${extra ? `${extra}&` : ""}shop=shop-name.myshopify.com&logged_in_customer_id=&path_prefix=%2Fapps%2Fram-builder&timestamp=${ts}`;

describe("Shopify's own examples", () => {
  test("logged-in customer: accepted, customer 1", async () => {
    expect(await verifyAppProxy(SHOPIFY_LOGGED_IN, hush, NOW)).toEqual({
      ok: true, shop: "shop-name.myshopify.com", customerId: "1", pathPrefix: "/apps/awesome_reviews", secretUsed: "current",
    });
  });

  test("guest: accepted, no customer", async () => {
    const r = await verifyAppProxy(SHOPIFY_GUEST, hush, NOW);
    expect(r.ok && r.customerId).toBeNull();
  });

  test("the signed string matches Shopify's", () => {
    expect(signedString(parseRawQuery(SHOPIFY_LOGGED_IN)!)).toBe(
      "extra=1,2logged_in_customer_id=1path_prefix=/apps/awesome_reviewsshop=shop-name.myshopify.comtimestamp=1317327555",
    );
  });
});

describe("refused (401)", () => {
  const refused = async (q: string, now = NOW, secrets: { current?: string; old?: string } = hush) => {
    const r = await verifyAppProxy(q, { current: secrets.current, old: secrets.old }, now);
    return r.ok ? "accepted" : `${r.status} ${r.reason}`;
  };

  test("a wrong or missing signature, or any changed value", async () => {
    expect(await refused(SHOPIFY_LOGGED_IN, NOW, { current: "not-hush" })).toBe("401 wrong signature");
    expect(await refused(SHOPIFY_LOGGED_IN.replace("&signature=4c68", "&signature=4c69"))).toBe("401 wrong signature");
    expect(await refused(SHOPIFY_LOGGED_IN.replace("logged_in_customer_id=1", "logged_in_customer_id=2"))).toBe("401 wrong signature");
    expect(await refused(SHOPIFY_LOGGED_IN.replace("extra=2", "extra=3"))).toBe("401 wrong signature");
    expect(await refused(SHOPIFY_LOGGED_IN.replace(/&signature=.*$/, ""))).toBe("401 missing or repeated signature");
    expect(await refused(`${SHOPIFY_LOGGED_IN}&signature=abc`)).toBe("401 missing or repeated signature");
    expect(await refused(SHOPIFY_LOGGED_IN.replace(/signature=.*$/, "signature=é✓"))).toBe("401 wrong signature");
    expect(await refused(SHOPIFY_LOGGED_IN.replace(/signature=.*$/, "signature="))).toBe("401 wrong signature");
    expect(await refused("")).toBe("401 missing or bad timestamp");
  });

  test("a customer ID added by the browser is a repeated parameter", async () => {
    expect(await refused(`logged_in_customer_id=999&${SHOPIFY_GUEST}`)).toBe("401 repeated Shopify parameter");
    expect(await refused(`${SHOPIFY_LOGGED_IN}&shop`)).toBe("401 repeated Shopify parameter");
    expect(await refused(`${SHOPIFY_LOGGED_IN}&timestamp=${NOW}`)).toBe("401 repeated Shopify parameter");
    expect(await refused(`${SHOPIFY_LOGGED_IN}&path_prefix=%2Fapps%2Fx`)).toBe("401 repeated Shopify parameter");
  });

  test("timestamps: digits only, at most 90 seconds away", async () => {
    expect(await refused(SHOPIFY_LOGGED_IN, NOW + 90)).toBe("accepted");
    expect(await refused(SHOPIFY_LOGGED_IN, NOW - 90)).toBe("accepted");
    expect(await refused(SHOPIFY_LOGGED_IN, NOW + 91)).toBe("401 stale timestamp");
    expect(await refused(SHOPIFY_LOGGED_IN, NOW - 91)).toBe("401 stale timestamp");
    expect(await refused(sign(base().replace(`timestamp=${NOW}`, `timestamp=${NOW}.0`)))).toBe("401 missing or bad timestamp");
    expect(await refused(sign(base().replace(`timestamp=${NOW}`, "timestamp=-1")))).toBe("401 missing or bad timestamp");
  });

  test("Shopify's ambiguity table", async () => {
    expect(await refused(sign(base("start_timestamp=1")))).toBe("401 ambiguous signed string");
    expect(await refused(sign(base("r=1shop=b.myshopify.com")))).toBe("401 ambiguous signed string");
    for (const ok of ["r=1shop=b", "q=workshop=woodworking", "pet_shop=1", "customer_timestamp=1", "myshop=1", "shopper=1"]) {
      expect([ok, await refused(sign(base(ok)))]).toEqual([ok, "accepted"]);
    }
    // A missing Shopify parameter's name may not appear followed by "=".
    const noCustomer = base("note=logged_in_customer_id=5").replace("&logged_in_customer_id=", "");
    expect(await refused(sign(noCustomer))).toBe("401 ambiguous signed string");
  });

  test("a signed but invalid shop or customer ID", async () => {
    expect(await refused(sign(base().replace("shop-name.myshopify.com", "shop-name.example.com")))).toBe("401 missing or bad shop");
    expect(await refused(sign(base().replace("shop-name.myshopify.com", "-bad.myshopify.com")))).toBe("401 missing or bad shop");
    expect(await refused(sign(base().replace("shop-name.myshopify.com", "shop-name.myshopify.com%0A")))).toBe("401 missing or bad shop");
    expect(await refused(sign(base().replace("logged_in_customer_id=", "logged_in_customer_id=12a")))).toBe("401 bad customer ID");
    expect(await refused(sign(base().replace("shop=shop-name.myshopify.com&", "")))).toBe("401 missing or bad shop");
  });

  test("undecodable text is refused, not crashed on", async () => {
    expect(await refused(`${SHOPIFY_LOGGED_IN}&x=%E0%A4%A`)).toBe("401 unreadable query");
    expect(await refused(`${SHOPIFY_LOGGED_IN}&x=%FF`)).toBe("401 unreadable query");
  });

  test("no client secret configured → 500, never verified", async () => {
    expect(await refused(SHOPIFY_LOGGED_IN, NOW, { current: "" })).toBe("500 The app's client secret isn't set.");
    expect(await refused(SHOPIFY_LOGGED_IN, NOW, { current: undefined, old: "hush" })).toBe("500 The app's client secret isn't set.");
  });
});

describe("details", () => {
  test("secret rotation: the new secret first, then the old one", async () => {
    expect(await verifyAppProxy(SHOPIFY_LOGGED_IN, { current: "new-secret", old: "hush" }, NOW)).toMatchObject({ ok: true, secretUsed: "old" });
    expect(await verifyAppProxy(SHOPIFY_LOGGED_IN, { current: "hush", old: "other" }, NOW)).toMatchObject({ ok: true, secretUsed: "current" });
  });

  test("parameter names are case-sensitive: 'Signature' is signed like any other value", async () => {
    const q = sign(base("Signature=x"));
    expect(signedString(parseRawQuery(q)!)).toContain("Signature=x");
    expect((await verifyAppProxy(q, hush, NOW)).ok).toBe(true);
  });

  test("'+' is a space, values are decoded once, entries sorted by bytes", () => {
    const p = parseRawQuery("q=a+b%2Bc&q=%2541&flag&a-b=2&a=1")!;
    expect(p.get("q")).toEqual(["a b+c", "%41"]);
    expect(p.get("flag")).toEqual([""]);
    expect(signedString(parseRawQuery("a=1&a-b=2")!)).toBe("a-b=2a=1");
  });

  test("an upper-case shop domain is accepted and stored in lower case", async () => {
    const r = await verifyAppProxy(sign(base().replace("shop-name", "Shop-Name")), hush, NOW);
    expect(r.ok && r.shop).toBe("shop-name.myshopify.com");
  });
});
