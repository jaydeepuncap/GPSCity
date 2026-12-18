// The product page's form (R.3): the values on screen, what changed, and the
// ONE Update request (R.1: POST /api/products/ram/:sku/update) that saves them
// all with one reason. Only changed things are sent.
//
// "Use RAM's value" (backToRam) puts RAM's value on screen and, on Update, sends null for
// that field, which undoes the staff correction (the server's rule).

import { useCallback, useMemo, useState } from "react";
import { FIELD_LABEL, type Device, type FieldName, type Location } from "../parts/types";
import type { RamProductDetail } from "../products/types";

export const FIELDS: FieldName[] = ["partTypes", "ballSize", "holePatterns", "locations", "drilling", "devices"];

export interface Picked {
  variantId: string;
  title: string;
  sku: string | null;
}
export type LinkChoice = { kind: "keep" } | { kind: "pick"; picked: Picked } | { kind: "remove" };

export interface FormValues {
  partTypes: string[];
  ballSize: string | null;
  holePatterns: string[];
  drilling: string;
  locations: Location[];
  devices: Device[];
  show: boolean;
  link: LinkChoice;
}

type FieldValues = Pick<FormValues, FieldName>;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Hidden everywhere (not just for one device)? */
export const hiddenEverywhere = (p: RamProductDetail) => p.pinsHides.some((x) => x.action === "hide" && !x.device);

export function initialValues(p: RamProductDetail): FormValues {
  const inUse = Object.fromEntries(p.fields.map((f) => [f.field, f.inUse])) as Record<FieldName, unknown>;
  return {
    partTypes: (inUse.partTypes as string[] | null) ?? [],
    ballSize: (inUse.ballSize as string | null) ?? null,
    holePatterns: (inUse.holePatterns as string[] | null) ?? [],
    drilling: (inUse.drilling as string | null) ?? "unknown",
    locations: ((inUse.locations as Location[] | null) ?? []).map((l) => ({ area: l.area, spot: l.spot ?? null })),
    devices: ((inUse.devices as Device[] | null) ?? []).map((d) => ({ make: d.make, model: d.model, types: d.types ?? [] })),
    show: !hiddenEverywhere(p),
    link: { kind: "keep" },
  };
}

export interface UpdateBody {
  reason: string;
  fields?: Partial<Record<FieldName, unknown>>;
  showInBuilder?: boolean;
  link?: { variantId: string } | { remove: true };
}

export function useProductForm(p: RamProductDetail) {
  const initial = useMemo(() => initialValues(p), [p]);
  const [values, setValues] = useState<FormValues>(initial);
  const [reverted, setReverted] = useState<Set<FieldName>>(new Set());
  const info = useMemo(() => Object.fromEntries(p.fields.map((f) => [f.field, f])) as Record<FieldName, RamProductDetail["fields"][number]>, [p]);

  const set = useCallback(<K extends keyof FormValues>(key: K, value: FormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    if ((FIELDS as string[]).includes(key)) {
      setReverted((r) => {
        if (!r.has(key as FieldName)) return r;
        const next = new Set(r);
        next.delete(key as FieldName);
        return next;
      });
    }
  }, []);

  /** Put RAM's own value back (saved as "undo the correction"). */
  const backToRam = useCallback(
    (field: FieldName) => {
      const ram = info[field]?.ram;
      const value = field === "drilling" ? ram ?? "unknown" : field === "ballSize" ? ram ?? null : Array.isArray(ram) ? ram : [];
      setValues((v) => ({ ...v, [field]: value }));
      setReverted((r) => new Set(r).add(field));
    },
    [info],
  );

  const discard = useCallback(() => {
    setValues(initial);
    setReverted(new Set());
  }, [initial]);

  /** Fields that will be sent: a new value, or null for "back to RAM's value". */
  const fieldChanges = useMemo(() => {
    const out: Partial<Record<FieldName, unknown>> = {};
    for (const f of FIELDS) {
      if (reverted.has(f) && info[f]?.source === "correction") out[f] = null;
      else if (!same((values as FieldValues)[f], (initial as FieldValues)[f])) out[f] = (values as FieldValues)[f];
    }
    return out;
  }, [values, initial, reverted, info]);

  const changes = useMemo(() => {
    const words = (Object.keys(fieldChanges) as FieldName[]).map((f) => FIELD_LABEL[f]);
    if (values.show !== initial.show) words.push(values.show ? "Show in the Builder" : "Hide from the Builder");
    if (values.link.kind !== "keep") words.push("GPS City product");
    return words;
  }, [fieldChanges, values, initial]);

  const request = useCallback(
    (reason: string): UpdateBody => {
      const body: UpdateBody = { reason };
      if (Object.keys(fieldChanges).length) body.fields = fieldChanges;
      if (values.show !== initial.show) body.showInBuilder = values.show;
      if (values.link.kind === "pick") body.link = { variantId: values.link.picked.variantId };
      if (values.link.kind === "remove") body.link = { remove: true };
      return body;
    },
    [fieldChanges, values, initial],
  );

  return { values, initial, info, reverted, fieldChanges, set, backToRam, discard, changes, dirty: changes.length > 0, request };
}

export type ProductForm = ReturnType<typeof useProductForm>;
