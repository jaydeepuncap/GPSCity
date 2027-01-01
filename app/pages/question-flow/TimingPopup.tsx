import { useState } from "react";
import { ChoiceList } from "../../components/ChoiceList";
import { Select } from "../../components/Select";
import { ErrorState, Loading } from "../../components/states";
import Modal from "../../components/ui/modal";
import { answerText } from "../../../engine/questions/conditions";
import type { FlowPath, QuestionFlow } from "../../../engine/questions/flow";
import { useApi } from "../../lib/useApi";
import { FieldBox } from "../product/ChipField";
import { isOn, makeModelNote, switched, vehicleNote, withTiming, type Timing } from "./make-model";
import type { AnswersResponse } from "./types";

// Question flow: "When to ask" for make and model, and for the vehicle laptops are
// asked for (approved 1 Jan 2027). These can't have free conditions: the kits depend
// on them. Choices stay in the pop-up until Done, and on the page until Save draft.

export const TIMING_ID = "when-to-ask-type";

export function TimingPopup({
  flow,
  path,
  kind,
  chosen,
  revision,
  onChosen,
  onDone,
  onClose,
  onHide,
}: {
  flow: QuestionFlow;
  path: FlowPath | undefined;
  kind: Timing | null;
  chosen: string[];
  /** The saved draft's revision */
  revision: number;
  onChosen: (chosen: string[]) => void;
  onDone: (f: QuestionFlow) => void;
  onClose: () => void;
  onHide: () => void;
}) {
  const [market, setMarket] = useState<"US" | "CA">("US");
  return (
    <Modal id={TIMING_ID} size="large" heading={kind === "vehicle" ? "When to ask: Vehicle" : "When to ask: Make and model"} onHide={onHide} data-dialog="When to ask by device type">
      {path && kind && (
        <s-stack gap="base" data-timing={kind}>
          <s-paragraph>
            {kind === "model"
              ? "Make and Model share this choice, because a model means nothing without its make. Choose for each device type. They can't be skipped while the kits depend on the model: shoppers would see kits that aren't listed for their device."
              : "RAM lists no models for these devices, so shoppers choose their vehicle's year, make and model instead."}
          </s-paragraph>
          <Select label="Count kits for" value={market} options={[{ value: "US", label: "United States" }, { value: "CA", label: "Canada" }]} onChange={(v) => setMarket(v === "CA" ? "CA" : "US")} />
          <s-text color="subdued">Your choice counts for both countries. The numbers are for the last saved draft.</s-text>
          <Types market={market} flow={flow} path={path} kind={kind} chosen={chosen} revision={revision} onChosen={onChosen} />
          <s-text color="subdued">Changes stay on this page until you click Save draft. Shoppers only see them after they're published.</s-text>
        </s-stack>
      )}
      <s-button slot="primary-action" variant="primary" onClick={() => path && kind && onDone(withTiming(flow, path.id, kind, chosen))} data-action="timing-done">
        Done
      </s-button>
      <s-button slot="secondary-actions" onClick={onClose} data-action="timing-cancel">
        Cancel
      </s-button>
    </Modal>
  );
}

function Types({ market, flow, path, kind, chosen, revision, onChosen }: { market: "US" | "CA"; flow: QuestionFlow; path: FlowPath; kind: Timing; chosen: string[]; revision: number; onChosen: (chosen: string[]) => void }) {
  const type = path.questions.find((q) => q.uses === "device.type")!;
  const data = useApi<AnswersResponse>(`/question-flow/answers?path=${encodeURIComponent(path.id)}&question=${encodeURIComponent(type.id)}&market=${market}&r=${revision}`);
  if (data.status === "error") return <ErrorState message={data.message} onRetry={data.reload} />;
  if (data.status !== "ready") return <Loading what="Loading the device types…" />;
  const pick = (ramValue: string) => ([v]: string[]) => v && onChosen(switched(chosen, ramValue, v === "on"));
  const rows =
    kind === "model"
      ? (data.data.makeModel ?? []).map((r) => {
          const on = isOn(chosen, r.ramValue);
          return { ramValue: r.ramValue, on, note: makeModelNote(r, on), choices: [{ value: "off", label: "Always ask" }, { value: "on", label: "Ask only when it changes the kits" }] };
        })
      : (data.data.vehicleInstead ?? []).map((r) => {
          const on = isOn(chosen, r.ramValue);
          return {
            ramValue: r.ramValue,
            on,
            note: null,
            choices: [
              { value: "off", label: "Ask for the vehicle", details: r.free ? 'Shoppers can also choose "Skip selection".' : undefined },
              { value: "on", label: "Don't ask", details: vehicleNote(r) },
            ],
          };
        });
  if (!rows.length) return <s-paragraph>No device type needs this right now. If you just changed the device types, save the draft first.</s-paragraph>;
  return (
    <s-stack gap="base">
      {rows.map((r) => {
        const label = answerText(flow, path, type, r.ramValue);
        return (
          <FieldBox key={r.ramValue} name={`timing-${r.ramValue}`}>
            <ChoiceList label={label} name={`timing-${kind}-${r.ramValue}`} values={[r.on ? "on" : "off"]} choices={r.choices} onChange={pick(r.ramValue)} />
            {r.note && <s-text color="subdued">{r.note}</s-text>}
          </FieldBox>
        );
      })}
    </s-stack>
  );
}
