import { useCallback } from "react";
import { Switch } from "../../components/Switch";
import { TextField } from "../../components/TextField";
import type { FlowQuestion } from "../../../engine/questions/flow";
import { FieldBox } from "../product/ChipField";
import { Answers } from "./Answers";

const DEFAULT_NOT_SURE = "Not sure / show all";

/** The edit panel for one question: wording and its two switches. Changes stay on the page until Save draft. */
export function EditQuestion({ q, name, pathId, revision, onChange, onClose }: { q: FlowQuestion; name: string; pathId: string; revision: number; onChange: (q: FlowQuestion) => void; onClose: () => void }) {
  const set = useCallback((patch: Partial<FlowQuestion>) => onChange({ ...q, ...patch }), [q, onChange]);
  const onTitle = useCallback((v: string) => set({ title: { ...q.title, en: v } }), [q, set]);
  const onHelp = useCallback(
    (v: string) => {
      if (v.trim()) set({ help: { ...(q.help ?? {}), en: v } as FlowQuestion["help"] });
      else {
        const { help: _drop, ...rest } = q;
        onChange(rest as FlowQuestion);
      }
    },
    [q, set, onChange],
  );
  const onNotSureLabel = useCallback((v: string) => set({ notSureLabel: { ...(q.notSureLabel ?? {}), en: v } as FlowQuestion["notSureLabel"] }), [q, set]);
  const onAuto = useCallback((v: boolean) => set({ autoSelect: v }), [set]);
  const onNotSure = useCallback((v: boolean) => set(v ? { notSure: true, notSureLabel: q.notSureLabel?.en ? q.notSureLabel : ({ en: DEFAULT_NOT_SURE } as FlowQuestion["notSureLabel"]) } : { notSure: false }), [q, set]);

  // Redesigned (approved, step 3): a heading line with Done at the top right,
  // one bordered box per field, and switches instead of tick boxes.
  return (
    <s-section data-edit={q.id}>
      <s-stack gap="base">
        <s-grid gridTemplateColumns="1fr auto" alignItems="center">
          <s-heading>{`Edit: ${name}`}</s-heading>
          <s-button onClick={onClose} data-action="close-edit">
            Done
          </s-button>
        </s-grid>
        <FieldBox name="title">
          <TextField label="Question shoppers read" value={q.title.en} onChange={onTitle} details="Up to 120 characters." />
        </FieldBox>
        <FieldBox name="help">
          <TextField label="Help line (optional)" value={q.help?.en ?? ""} onChange={onHelp} details="A short hint under the question. Leave empty for none." />
        </FieldBox>
        <FieldBox name="autoSelect">
          <Switch label="Select automatically when only one answer is possible" checked={q.autoSelect} onChange={onAuto} />
          <s-text color="subdued">The answer still shows in the shopper's breadcrumb.</s-text>
        </FieldBox>
        <FieldBox name="notSure">
          <Switch label='Offer "Not sure / show all"' checked={q.notSure} onChange={onNotSure} />
          <s-text color="subdued">Lets shoppers skip this question and keep every kit, including kits RAM gives no value for.</s-text>
          {q.notSure && <TextField label='Wording for "Not sure / show all"' value={q.notSureLabel?.en ?? ""} onChange={onNotSureLabel} />}
        </FieldBox>
        <Answers pathId={pathId} q={q} onChange={onChange} revision={revision} />
        <s-text color="subdued">Changes stay on this page until you click Save draft. Shoppers only see them after they're published.</s-text>
      </s-stack>
    </s-section>
  );
}
