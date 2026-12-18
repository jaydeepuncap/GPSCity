import { useState } from "react";
import { ErrorState, Loading } from "../../components/states";
import { apiSend } from "../../lib/api";
import { when, who } from "../../lib/format";
import { useApi } from "../../lib/useApi";
import { FieldEditor } from "./FieldEditor";
import { FIELD_LABEL, roleText, show, SOURCE_LABEL, type FieldName, type PartDetail as Detail } from "./types";

/** One RAM part or kit: RAM's values beside the values in use, corrections and history. */
export function PartDetail({ sku, onOpen, onChanged }: { sku: string; onOpen: (sku: string) => void; onChanged: () => void }) {
  const detail = useApi<{ part: Detail }>(`/parts/${encodeURIComponent(sku)}`);
  const [editing, setEditing] = useState<FieldName | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "critical"; text: string } | null>(null);

  if (detail.status === "loading") return <Loading what={`Loading ${sku}…`} />;
  if (detail.status === "error") return <ErrorState message={detail.message} onRetry={detail.reload} />;
  if (detail.status !== "ready") return null;
  const p = detail.data.part;

  const save = async (field: FieldName, value: unknown, reason: string) => {
    await apiSend("POST", `/parts/${encodeURIComponent(sku)}/corrections`, { field, value, reason });
    setEditing(null);
    setMessage({ tone: "success", text: `${FIELD_LABEL[field]} corrected. The Builder uses it from now on.` });
    detail.reload();
    onChanged();
  };
  const undo = (field: FieldName, id: string) => {
    apiSend("DELETE", `/parts/${encodeURIComponent(sku)}/corrections/${id}`)
      .then(() => {
        setMessage({ tone: "success", text: `${FIELD_LABEL[field]}: the correction was undone. RAM's value is used again.` });
        detail.reload();
        onChanged();
      })
      .catch((e: Error) => setMessage({ tone: "critical", text: e.message }));
  };

  return (
    <s-section heading={`${p.title} (${p.sku})`}>
      <s-stack gap="base">
        <s-stack direction="inline" gap="small">
          <s-badge>{p.isKit ? "Complete kit" : p.solutionType ?? "Part"}</s-badge>
          {!p.isKit && <s-badge>{roleText(p.roles)}</s-badge>}
          {p.isLegacy && <s-badge tone="warning">(Legacy)</s-badge>}
          <s-badge tone={p.soldByGpsCity ? "success" : "neutral"}>{p.soldByGpsCity ? "Sold by GPS City" : "Not sold by GPS City"}</s-badge>
        </s-stack>
        <s-text color="subdued">
          RAM's mounting method: {p.mountMethods.join(", ") || "not given"}
          {p.armLength ? ` · Arm length: ${p.armLength}` : ""}
        </s-text>
        {message && (
          <s-banner tone={message.tone}>
            <s-paragraph>{message.text}</s-paragraph>
          </s-banner>
        )}
        {p.ignoredCorrections.length > 0 && (
          <s-banner tone="warning" heading="Some corrections couldn't be applied">
            {p.ignoredCorrections.map((x) => (
              <s-paragraph key={x.id}>{x.reason}</s-paragraph>
            ))}
          </s-banner>
        )}

        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">What</s-table-header>
            <s-table-header>RAM says</s-table-header>
            <s-table-header>In use</s-table-header>
            <s-table-header>Comes from</s-table-header>
            <s-table-header />
          </s-table-header-row>
          <s-table-body>
            {p.fields.map((f) => (
              <s-table-row key={f.field}>
                <s-table-cell>{FIELD_LABEL[f.field]}</s-table-cell>
                <s-table-cell>{show(f.field, f.ram)}</s-table-cell>
                <s-table-cell>{show(f.field, f.inUse)}</s-table-cell>
                <s-table-cell>
                  <s-badge tone={f.source === "correction" ? "info" : "neutral"}>{SOURCE_LABEL[f.source]}</s-badge>
                </s-table-cell>
                <s-table-cell>
                  <s-stack direction="inline" gap="small">
                    <s-button
                      variant="tertiary"
                      onClick={() => {
                        setMessage(null);
                        setEditing(f.field);
                      }}
                    >
                      Edit {FIELD_LABEL[f.field].toLowerCase()}
                    </s-button>
                    {f.correctionId && (
                      <s-button variant="tertiary" tone="critical" onClick={() => undo(f.field, f.correctionId!)}>
                        Undo {FIELD_LABEL[f.field].toLowerCase()} correction
                      </s-button>
                    )}
                  </s-stack>
                </s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>

        {editing && (
          <FieldEditor
            key={editing}
            field={editing}
            current={p.fields.find((f) => f.field === editing)!.inUse}
            onSave={(value, reason) => save(editing, value, reason)}
            onCancel={() => setEditing(null)}
          />
        )}

        {p.parts.length > 0 && (
          <>
            <s-heading>Parts in this kit</s-heading>
            <s-unordered-list>
              {p.parts.map((x) => (
                <s-list-item key={x.sku}>
                  {roleText(x.roles)}: {x.sku}
                  {x.title ? `, ${x.title}` : ""}
                  {x.inRamData ? (
                    <s-button variant="tertiary" onClick={() => onOpen(x.sku)}>
                      Open {x.sku}
                    </s-button>
                  ) : (
                    " (not in RAM's data)"
                  )}
                </s-list-item>
              ))}
            </s-unordered-list>
          </>
        )}
        {p.usedIn.length > 0 && (
          <>
            <s-heading>Kits that use this part</s-heading>
            <s-unordered-list>
              {p.usedIn.map((k) => (
                <s-list-item key={k.sku}>
                  {k.sku}, {k.title}{" "}
                  <s-button variant="tertiary" onClick={() => onOpen(k.sku)}>
                    Open {k.sku}
                  </s-button>
                </s-list-item>
              ))}
            </s-unordered-list>
          </>
        )}

        <s-heading>History</s-heading>
        {p.history.length === 0 ? (
          <s-paragraph>No corrections yet: the Builder uses RAM's values.</s-paragraph>
        ) : (
          <s-unordered-list>
            {p.history.map((h) => (
              <s-list-item key={h.id}>
                {when(h.at)}, {who(h.by)} set {FIELD_LABEL[h.field].toLowerCase()} to “{show(h.field, h.value)}”{h.reason ? ` because: ${h.reason}` : ""}.{" "}
                {h.active ? "In use." : `Replaced or undone by ${who(h.undoneBy)}, ${when(h.undoneAt)}.`}
              </s-list-item>
            ))}
          </s-unordered-list>
        )}
      </s-stack>
    </s-section>
  );
}
