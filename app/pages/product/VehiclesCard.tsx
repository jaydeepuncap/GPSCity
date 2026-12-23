// "Vehicles it fits" on the product page: RAM's vehicle list, read-only (staff
// can't correct vehicles). RAM's rows are merged for display: one line per
// vehicle model, all its year ranges together, and a "Best fit" badge when RAM
// also lists it as a best fit (a separate row in RAM's data).

import { useCallback, useMemo, useState } from "react";
import { TextField } from "../../components/TextField";
import { num } from "../../lib/format";
import { plural } from "../products/labels";
import type { RamProductDetail } from "../products/types";

/** Lines shown before searching. */
const SHOW_VEHICLES = 50;
/** Show the search box only when there are more vehicles than this. */
const SEARCH_FROM = 10;

type Row = RamProductDetail["vehicles"][number];

interface Vehicle {
  kind: Row["kind"];
  make: string;
  model: string;
  years: string;
  /** The year ranges shown; null when RAM gives no years (fits any year) */
  ranges: Array<[number, number]> | null;
  /** null = not a best fit; "" = best fit for the same years; else the best-fit years */
  best: string | null;
}

/** Brand boxes: 2 across when the card is wider than 500px, else 1. */
const BRAND_COLUMNS = "@container (inline-size > 500px) 1fr 1fr, 1fr";
const KIND_LABEL: Record<Row["kind"], string> = { car_truck: "Cars & trucks", motorcycle: "Motorcycles" };

/** "2019", "2019–2020", or "Any year" when RAM gives no years. */
function rangeText(rows: Row[]): string {
  if (rows.some((r) => r.yearFrom === null)) return "Any year (RAM gives no years)";
  return rows.map((r) => (r.yearFrom === r.yearTo ? String(r.yearFrom) : `${r.yearFrom}–${r.yearTo}`)).join(", ");
}

/** One entry per vehicle model (rows arrive sorted by kind, brand, model, years). */
export function mergeVehicles(rows: Row[]): Vehicle[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = `${r.kind}|${r.make}|${r.model}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()].map((g) => {
    const normal = g.filter((r) => !r.best);
    const best = g.filter((r) => r.best);
    const main = normal.length ? normal : best;
    const years = rangeText(main);
    const ranges = main.some((r) => r.yearFrom === null) ? null : main.map((r) => [r.yearFrom!, r.yearTo ?? r.yearFrom!] as [number, number]);
    const bestYears = best.length ? rangeText(best) : null;
    return { kind: g[0].kind, make: g[0].make, model: g[0].model, years, ranges, best: bestYears === null ? null : bestYears === years ? "" : bestYears };
  });
}

/** A 4-digit word is a year: it matches when the vehicle covers it (2020 matches 2015–2027). Other words match the text. */
function matchesWord(v: Vehicle, w: string): boolean {
  if (/^(19|20)\d\d$/.test(w)) {
    const y = Number(w);
    if (v.ranges === null || v.ranges.some(([from, to]) => y >= from && y <= to)) return true;
  }
  return `${v.make} ${v.model}`.toLowerCase().includes(w);
}

export function VehiclesCard({ p }: { p: RamProductDetail }) {
  const all = useMemo(() => mergeVehicles(p.vehicles), [p.vehicles]);
  const brands = useMemo(() => new Set(all.map((v) => v.make)).size, [all]);
  const [search, setSearch] = useState("");
  const onSearch = useCallback((x: string) => setSearch(x), []);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = all.filter((v) => words.every((w) => matchesWord(v, w)));
  const shown = matches.slice(0, SHOW_VEHICLES);
  const searchable = all.length > SEARCH_FROM || search.trim() !== "";

  if (all.length === 0) {
    return (
      <s-section heading="Vehicles it fits">
        <s-text color="subdued" data-no-vehicles>
          RAM lists no vehicles for this product, so it won't show when a shopper searches by vehicle.
        </s-text>
      </s-section>
    );
  }

  // Group the shown lines: kind, then brand.
  const groups: Array<{ kind: Row["kind"]; brands: Array<{ make: string; lines: Vehicle[] }> }> = [];
  for (const v of shown) {
    let k = groups.find((g) => g.kind === v.kind);
    if (!k) groups.push((k = { kind: v.kind, brands: [] }));
    let b = k.brands.find((x) => x.make === v.make);
    if (!b) k.brands.push((b = { make: v.make, lines: [] }));
    b.lines.push(v);
  }

  return (
    <s-section heading="Vehicles it fits" subheading="From RAM's data. These can't be changed here.">
      <s-stack gap="base">
        <s-stack gap="small-200">
          <s-text color="subdued" data-vehicles-count>
            {search.trim()
              ? `${num(matches.length)} of ${plural(all.length, "vehicle")} match.`
              : all.length > SHOW_VEHICLES
                ? `Showing ${num(SHOW_VEHICLES)} of ${plural(all.length, "vehicle")} from ${plural(brands, "brand")}. Search to find the rest.`
                : `${plural(all.length, "vehicle")} from ${plural(brands, "brand")}.`}
          </s-text>
        </s-stack>
        {searchable && <TextField label="Search the vehicles" value={search} onChange={onSearch} placeholder="e.g. F-150 or 2020" />}
        {shown.length === 0 && <s-text color="subdued">No vehicle matches.</s-text>}
        {groups.map((g) => (
          <s-stack key={g.kind} gap="small" data-vehicle-kind={g.kind}>
            <s-heading>{KIND_LABEL[g.kind]}</s-heading>
            {/* One bordered box per brand: 2 across on a wide card, 1 on a narrow one. */}
            <s-query-container>
              <s-grid gridTemplateColumns={BRAND_COLUMNS} gap="small" alignItems="start">
                {g.brands.map((b) => (
                  <s-box key={b.make} padding="base" border="base" borderRadius="large" data-vehicle-brand={b.make}>
                    <s-stack gap="small-300">
                      <s-text type="strong">{b.make}</s-text>
                      {b.lines.map((v) => (
                        <s-stack key={v.model} direction="inline" gap="small-200" alignItems="center" data-vehicle={`${v.make} ${v.model}`}>
                          <s-text>
                            {v.model} · {v.years}
                          </s-text>
                          {v.best !== null && <s-badge tone="success">{v.best ? `Best fit ${v.best}` : "Best fit"}</s-badge>}
                        </s-stack>
                      ))}
                    </s-stack>
                  </s-box>
                ))}
              </s-grid>
            </s-query-container>
          </s-stack>
        ))}
      </s-stack>
    </s-section>
  );
}
