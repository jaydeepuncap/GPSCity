import { Switch } from "../../components/Switch";
import { isWhenNeeded, makeModelNote, switched, type MakeModelRow } from "./make-model";

/** Question flow, Device type: for which types the make and model are asked only when they change the kits. */
export function MakeModel({ rows, labelOf, chosen, onChange }: { rows: MakeModelRow[]; labelOf: (ramValue: string) => string; chosen: string[]; onChange: (chosen: string[]) => void }) {
  return (
    <s-box padding="base" border="base" borderRadius="large" data-make-model>
      <s-stack gap="base">
        <s-heading>Ask make and model only when it changes the kits</s-heading>
        <s-paragraph>
          Off: shoppers with this device are always asked. On: they aren't asked while every model gets the same kits. If RAM's data changes, the question comes back by itself.
        </s-paragraph>
        {rows.map((row) => {
          const on = isWhenNeeded(chosen, row.ramValue);
          return (
            <s-stack key={row.ramValue} gap="small-300" data-make-model-row={row.ramValue}>
              <Switch label={labelOf(row.ramValue)} checked={on} onChange={(v) => onChange(switched(chosen, row.ramValue, v))} />
              <s-text color="subdued">{makeModelNote(row, on)}</s-text>
            </s-stack>
          );
        })}
      </s-stack>
    </s-box>
  );
}
