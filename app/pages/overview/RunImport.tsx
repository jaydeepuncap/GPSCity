import { useEffect, useState } from "react";
import { Select } from "../../components/Select";
import { apiGet, apiSend } from "../../lib/api";
import { bytes, num, when } from "../../lib/format";

interface FileInfo {
  key: string;
  feedType: string;
  name: string;
  bytes: number;
  uploadedAt: number;
}
interface RunResult {
  status: "live" | "rejected" | "failed";
  productsTotal: number | null;
  added: number | null;
  changed: number | null;
  removed: number | null;
  blocking: string[];
  warnings: string[];
}

/** "Run import now" from a RAM file already uploaded to storage. */
export function RunImport({ onDone }: { onDone: () => void }) {
  const [files, setFiles] = useState<FileInfo[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [state, setState] = useState<{ kind: "idle" } | { kind: "running" } | { kind: "done"; result: RunResult } | { kind: "error"; message: string }>({ kind: "idle" });

  useEffect(() => {
    apiGet<{ files: FileInfo[] }>("/imports/files")
      .then((r) => {
        setFiles(r.files);
        setChosen(r.files[0]?.key ?? "");
      })
      .catch((e: Error) => setState({ kind: "error", message: e.message }));
  }, []);

  const run = () => {
    const file = files?.find((f) => f.key === chosen);
    if (!file) return;
    setState({ kind: "running" });
    // The server allows up to 5 minutes of work for this request.
    apiSend<RunResult>("POST", "/imports/run", { feedType: file.feedType, fileKey: file.key }, 6 * 60 * 1000)
      .then((result) => {
        setState({ kind: "done", result });
        onDone();
      })
      .catch((e: Error) => setState({ kind: "error", message: e.message }));
  };

  if (files === null && state.kind !== "error") return <s-paragraph>Looking for uploaded RAM files…</s-paragraph>;
  if (files && files.length === 0) {
    return (
      <s-paragraph>
        No RAM file has been uploaded yet. A developer can upload one with “npm run import:file”. Once RAM's API key arrives, the nightly import
        will fetch the file itself.
      </s-paragraph>
    );
  }

  return (
    <s-stack gap="base">
      {/* The picker takes the room and the button lines up with it when wide; stacked when narrow. */}
      <s-query-container>
        <s-grid gridTemplateColumns={files ? "@container (inline-size > 500px) 1fr auto, 1fr" : "auto"} gap="base" alignItems="end" justifyItems="start">
          {files && (
            <s-box inlineSize="100%">
              <Select
                label="RAM file to import"
                value={chosen}
                disabled={state.kind === "running"}
                onChange={setChosen}
                options={files.map((f) => ({ value: f.key, label: `${f.name} · ${bytes(f.bytes)} · uploaded ${when(f.uploadedAt)}` }))}
              />
            </s-box>
          )}
          <s-button variant="primary" onClick={run} loading={state.kind === "running" || undefined} disabled={!chosen || state.kind === "running" || undefined}>
            Run import now
          </s-button>
        </s-grid>
      </s-query-container>
      {state.kind === "running" && <s-paragraph>Importing… this can take a few minutes. Yesterday's data stays live until the new file passes every check.</s-paragraph>}
      {state.kind === "error" && <s-banner tone="critical" heading="The import didn't run"><s-paragraph>{state.message}</s-paragraph></s-banner>}
      {state.kind === "done" && state.result.status === "live" && (
        <s-banner tone="success" heading="Import finished and is now live">
          <s-paragraph>
            {num(state.result.productsTotal)} products: {num(state.result.added)} added, {num(state.result.changed)} changed, {num(state.result.removed)} removed.
          </s-paragraph>
          {state.result.warnings.map((w) => (
            <s-paragraph key={w}>{w}</s-paragraph>
          ))}
        </s-banner>
      )}
      {state.kind === "done" && state.result.status !== "live" && (
        <s-banner tone="critical" heading={state.result.status === "rejected" ? "The file was rejected. Yesterday's data is still live." : "The import failed. Yesterday's data is still live."}>
          {state.result.blocking.map((b) => (
            <s-paragraph key={b}>{b}</s-paragraph>
          ))}
        </s-banner>
      )}
    </s-stack>
  );
}
