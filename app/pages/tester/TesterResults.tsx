import { num } from "../../lib/format";
import { roleText, SOURCE_LABEL, type Candidate, type RunResult } from "./types";

const MAX_REJECTED = 100;

function OptionCard({ c }: { c: RunResult["options"][number] }) {
  return (
    <s-box padding="base" borderWidth="base" borderRadius="base">
      <s-stack gap="small">
        <s-stack direction="inline" gap="small" alignItems="center">
          <s-badge tone={c.rank === 1 ? "success" : "info"}>{c.label}</s-badge>
          <s-badge>{SOURCE_LABEL[c.source]}</s-badge>
          {c.labels.filter((l) => l !== "Assembled").map((l) => (
            <s-badge key={l} tone="warning">
              {l}
            </s-badge>
          ))}
        </s-stack>
        <s-heading>{c.title}</s-heading>
        <s-text color="subdued">
          {c.sku} · {num(c.lines.length)} cart line{c.lines.length === 1 ? "" : "s"}
          {c.facts.inStock === false ? " · out of stock" : ""}
        </s-text>
        <s-text>Parts{c.facts.isPoleKit ? " (pole kit)" : ""}:</s-text>
        <s-unordered-list>
          {c.parts.map((p) => (
            <s-list-item key={p.sku}>
              {roleText(p.roles, c.facts.isPoleKit)}: {p.sku}
              {p.title ? `, ${p.title}` : ""}
            </s-list-item>
          ))}
        </s-unordered-list>
        <s-text>Why this fits:</s-text>
        <s-unordered-list>
          {c.reasons.map((r, i) => (
            <s-list-item key={`${r.rule}-${i}`}>{r.text}</s-list-item>
          ))}
        </s-unordered-list>
      </s-stack>
    </s-box>
  );
}

const stock = (c: Candidate) => (c.facts.inStock === true ? "In stock" : c.facts.inStock === false ? "Out of stock" : "Not known");

export function TesterResults({ r }: { r: RunResult }) {
  const s = r.stages;
  return (
    <>
      <s-section heading="What the Builder found">
        <s-paragraph>
          {num(s.ramKits)} RAM kits checked → {num(s.fitting)} fit these answers → {num(s.fittingSoldAsKit)} sold as a kit, {num(s.fittingSoldAsKitOrParts)} as a kit or as
          parts → {num(s.eligible)} can be offered after every check. Took {num(r.tookMs)} ms.
        </s-paragraph>
        {r.notes.map((n) => (
          <s-banner key={n} tone="info">
            <s-paragraph>{n}</s-paragraph>
          </s-banner>
        ))}
      </s-section>

      {r.noMatch ? (
        <s-section heading="No match">
          <s-banner tone="warning" heading="No kit can be offered for these answers">
            <s-paragraph>{r.noMatch}</s-paragraph>
          </s-banner>
        </s-section>
      ) : (
        <s-section heading="What the shopper would see">
          <s-stack gap="base">
            {r.options.map((c) => (
              <OptionCard key={c.sku} c={c} />
            ))}
          </s-stack>
        </s-section>
      )}

      {r.ranked.length > 0 && (
        <s-section heading={`Every kit that can be offered, in order (${num(r.ranked.length)})`}>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Kit</s-table-header>
              <s-table-header listSlot="secondary">How it's sold</s-table-header>
              <s-table-header listSlot="labeled">Stock</s-table-header>
              <s-table-header listSlot="labeled">RAM best fit</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {r.ranked.map((c, i) => (
                <s-table-row key={c.sku}>
                  <s-table-cell>
                    {i + 1}. {c.title} ({c.sku})
                  </s-table-cell>
                  <s-table-cell>{SOURCE_LABEL[c.source]}</s-table-cell>
                  <s-table-cell>{stock(c)}</s-table-cell>
                  <s-table-cell>{c.facts.ramBestFit ? "Yes" : "No"}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      )}

      {r.duplicates.length > 0 && (
        <s-section heading={`Near-duplicates folded into another option (${num(r.duplicates.length)})`}>
          <s-unordered-list>
            {r.duplicates.map((d) => (
              <s-list-item key={d.sku}>
                {d.title} ({d.sku}): {d.why}
              </s-list-item>
            ))}
          </s-unordered-list>
        </s-section>
      )}

      {r.rejected.length > 0 && (
        <s-section heading={`Kits that were not offered, and why (${num(r.rejected.length)})`}>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Kit</s-table-header>
              <s-table-header listSlot="inline">Why not</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {r.rejected.slice(0, MAX_REJECTED).map((x) => (
                <s-table-row key={x.sku}>
                  <s-table-cell>
                    {x.title} ({x.sku})
                  </s-table-cell>
                  <s-table-cell>{x.reasons.map((y) => y.text).join(" ")}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
          {r.rejected.length > MAX_REJECTED && <s-paragraph>…and {num(r.rejected.length - MAX_REJECTED)} more.</s-paragraph>}
        </s-section>
      )}
    </>
  );
}
