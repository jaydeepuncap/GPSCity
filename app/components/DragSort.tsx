import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

// Drag to change an order (approved): Ranking order, Question flow questions and
// pinned answers. Polaris web components have no reorder list, and the browser's
// own drag and drop can get lost inside Shopify's table, so the app follows the
// pointer itself (mouse, pen or finger): press the handle, move, let go.
//
// Rows that can take a drop carry data-drag-group and data-drag-index (from
// rowProps). While dragging, the row under the pointer is found with
// document.elementFromPoint and closest(); a row inside Shopify's table resolves
// to its light-DOM row element, which carries those attributes.
// The up / down buttons stay next to every handle, for keyboards and screen readers.

export type DropMark = "dragging" | "above" | "below" | null;

export function useDragSort({
  group,
  onMove,
  canDrop = () => true,
  onBlocked,
}: {
  group: string;
  /** Move the item at `from` to position `to` (both 0-based). */
  onMove: (from: number, to: number) => void;
  /** Whether the item at `from` may land at `to`; a blocked drop changes nothing. */
  canDrop?: (from: number, to: number) => boolean;
  /** Called when the item is let go on a row it can't move to. */
  onBlocked?: (from: number, to: number) => void;
}) {
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null);
  // The latest callbacks, so a drag that started before a re-render uses current data.
  const latest = useRef({ onMove, canDrop, onBlocked });
  latest.current = { onMove, canDrop, onBlocked };

  const start = (from: number) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const id = e.pointerId;
    try {
      handle.setPointerCapture(id);
    } catch {
      /* the pointer is already gone */
    }
    let over: number | null = null;
    setDrag({ from, over: null });
    const move = (ev: PointerEvent) => {
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(`[data-drag-group="${group}"]`);
      const at = hit ? Number(hit.getAttribute("data-drag-index")) : NaN;
      const next = Number.isInteger(at) ? at : null;
      if (next !== over) {
        over = next;
        setDrag({ from, over: next });
      }
    };
    const end = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      setDrag(null);
      if (ev.type !== "pointerup" || over === null || over === from) return;
      if (latest.current.canDrop(from, over)) latest.current.onMove(from, over);
      else latest.current.onBlocked?.(from, over);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  /** How a row should look right now: the one being dragged, or where the dragged one would land. */
  const mark = (i: number): DropMark => {
    if (!drag) return null;
    if (drag.from === i) return "dragging";
    if (drag.over !== i || !canDrop(drag.from, i)) return null;
    return drag.from < i ? "below" : "above";
  };

  return {
    dragging: drag !== null,
    start,
    mark,
    /** Spread on each row that can take a drop. */
    rowProps: (i: number) => ({ "data-drag-group": group, "data-drag-index": i }),
  };
}

/** Faded while dragged; a blue line above or below where the dragged item would land. */
export function markStyle(m: DropMark) {
  return {
    opacity: m === "dragging" ? 0.4 : 1,
    boxShadow: m === "above" ? "inset 0 2px 0 #005bd3" : m === "below" ? "inset 0 -2px 0 #005bd3" : undefined,
  };
}

/** The grab handle: Shopify's drag-handle icon. Hidden from screen readers' tab order; the arrows do the same job. */
export function DragHandle({ onPointerDown, name }: { onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void; name: string }) {
  return (
    <span
      role="img"
      aria-label={`Drag to change the order: ${name}`}
      data-drag-handle={name}
      onPointerDown={onPointerDown}
      style={{ cursor: "grab", touchAction: "none", userSelect: "none", display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none", minWidth: 20, minHeight: 20 }}
    >
      <s-icon type="drag-handle" color="subdued" />
    </span>
  );
}
