"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/forms";
import { Field, Notice } from "@/components/ui";
import type { ImportKind } from "@/lib/import/columns";
import type { ImportState } from "./actions";

export function ImportForm({
  action,
  kinds,
}: {
  action: (prev: ImportState, formData: FormData) => Promise<ImportState>;
  kinds: { key: ImportKind; title: string }[];
}) {
  const [state, formAction] = useActionState(action, undefined);
  const r = state?.result;

  return (
    <div className="space-y-4">
      <form action={formAction} className="space-y-3">
        <Field label="What are you importing?" htmlFor="kind">
          <select id="kind" name="kind" className="input" defaultValue={state?.kind ?? "assets"}>
            {kinds.map((k) => (
              <option key={k.key} value={k.key}>
                {k.title}
              </option>
            ))}
          </select>
        </Field>
        <Field label="File (.csv or .xlsx)" htmlFor="file" hint="The first row must be column headers. Only the first sheet of a workbook is read.">
          <input id="file" name="file" type="file" required accept=".csv,.xlsx,.xls,text/csv" className="input" />
        </Field>
        <SubmitButton pendingText="Importing…">Import</SubmitButton>
      </form>

      {state?.error && <Notice tone="red">{state.error}</Notice>}
      {r && (
        <div className="space-y-2">
          <Notice tone={r.errors.length ? "amber" : "green"}>
            {r.imported} added, {r.updated} updated, {r.skipped} skipped{r.total ? ` of ${r.total}` : ""}.
            {r.skipped > 0 && r.errors.length === 0 && " Skipped rows were already in Brazely."}
          </Notice>
          {r.errors.length > 0 && (
            <div className="rounded-md border border-line bg-surface p-3">
              <p className="mb-1 text-sm font-semibold">Rows that need fixing</p>
              <ul className="max-h-64 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-ink-soft">
                {r.errors.slice(0, 100).map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
              {r.errors.length > 100 && <p className="mt-1 text-xs text-ink-faint">…and {r.errors.length - 100} more.</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
