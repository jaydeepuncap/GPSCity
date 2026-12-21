// One "check before saving" result: the Builder's top 3 with the saved settings
// ("Now") beside the top 3 with the unsaved changes, one row per device or
// question. Badges say what moved: "New in top 3", "Was 2nd", "Drops out".
import type { TopOption } from "./types";

const PLACE = ["1st", "2nd", "3rd"];

export interface CompareRow {
  name: string;
  before: TopOption[];
  after: TopOption[];
}

function OptionLine({ o, i, badge }: { o: TopOption; i: number; badge: { tone: string; text: string } | null }) {
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center" data-option={`${PLACE[i]} ${o.sku}`}>
      <s-text color="subdued">{PLACE[i]}</s-text>
      <s-text type="strong">{o.sku}</s-text>
      {badge && <s-badge tone={badge.tone}>{badge.text}</s-badge>}
      <div style={{ inlineSize: "100%", whiteSpace: "normal" }}>
        <s-text color="subdued">{o.title}</s-text>
      </div>
    </s-stack>
  );
}

function Options({ list, other, side }: { list: TopOption[]; other: TopOption[]; side: "before" | "after" }) {
  if (!list.length) return <s-text color="subdued">No options</s-text>;
  return (
    <s-stack gap="small-300">
      {list.map((o, i) => {
        const j = other.findIndex((x) => x.sku === o.sku);
        let badge: { tone: string; text: string } | null = null;
        if (side === "after") {
          if (j === -1) badge = { tone: "success", text: "New in top 3" };
          else if (j !== i) badge = { tone: "info", text: `Was ${PLACE[j]}` };
        } else if (j === -1) {
          badge = { tone: "warning", text: "Drops out" };
        }
        return <OptionLine key={o.sku} o={o} i={i} badge={badge} />;
      })}
    </s-stack>
  );
}

/** Rows side by side: name | Now (saved settings) | With your changes. */
export function PreviewTable({ rows, nameHeading }: { rows: CompareRow[]; nameHeading: string }) {
  return (
    <s-table data-compare>
      <s-table-header-row>
        <s-table-header listSlot="primary">{nameHeading}</s-table-header>
        <s-table-header listSlot="labeled">Now (saved settings)</s-table-header>
        <s-table-header listSlot="labeled">With your changes</s-table-header>
      </s-table-header-row>
      <s-table-body>
        {rows.map((r) => (
          <s-table-row key={r.name} data-row={r.name}>
            <s-table-cell>
              <s-text type="strong">{r.name}</s-text>
            </s-table-cell>
            <s-table-cell>
              <div style={{ minInlineSize: 200, maxInlineSize: 360 }}>
                <Options list={r.before} other={r.after} side="before" />
              </div>
            </s-table-cell>
            <s-table-cell>
              <div style={{ minInlineSize: 200, maxInlineSize: 360 }}>
                <Options list={r.after} other={r.before} side="after" />
              </div>
            </s-table-cell>
          </s-table-row>
        ))}
      </s-table-body>
    </s-table>
  );
}
