"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { DEFICIENCY_SEVERITY_LABEL } from "@/lib/domain/pricing";
import { newId, send, SyncError } from "@/lib/field/client";

const SEVERITIES = ["safety", "failing", "worn", "advisory"] as const;

/**
 * Writing up a machine that is not the one the job is on.
 *
 * "While I was there, the other condenser is going too." Deliberately shorter
 * than the write-up on the job screen: that one prices the work, with parts and
 * hours, because it is the thing the technician was sent to deal with. This one
 * is flagging something noticed in passing, and asking for a parts list would
 * mean most of them never get written down at all.
 *
 * It still carries the visit, so the office knows who saw it and when.
 */
export function AssetWriteUp({ visitId, assetId }: { visitId: string; assetId: string }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [intent, setIntent] = useState(() => newId());

  async function submit(form: FormData) {
    const title = String(form.get("title") ?? "").trim();
    if (title.length < 3) return;
    setBusy(true);
    setError(null);
    try {
      await send({
        id: intent,
        type: "deficiency.add",
        visitId,
        payload: {
          clientId: intent,
          title,
          detail: String(form.get("detail") ?? ""),
          severity: String(form.get("severity") ?? "worn"),
          assetId,
        },
      });
      setIntent(newId());
      setOpen(false);
      startTransition(() => router.refresh());
    } catch (e) {
      setError(e instanceof SyncError ? e.message : "Something went wrong saving that.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="btn btn-secondary min-h-[48px] w-full">
        Write up a problem with this
      </button>
    );
  }

  return (
    <form action={submit} className="space-y-2">
      {error && <p className="text-sm text-bad">{error}</p>}
      <input
        name="title"
        required
        className="input"
        placeholder="Compressor drawing high amps"
        aria-label="What is wrong"
      />
      <label className="label">
        How bad
        <select name="severity" className="input mt-1" defaultValue="worn">
          {SEVERITIES.map((severity) => (
            <option key={severity} value={severity}>
              {DEFICIENCY_SEVERITY_LABEL[severity]}
            </option>
          ))}
        </select>
      </label>
      <textarea
        name="detail"
        rows={3}
        className="input"
        placeholder="What you saw, and what it will take to fix"
        aria-label="Detail"
      />
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="btn btn-primary min-h-[48px] flex-1">
          Write it up
        </button>
        <button type="button" onClick={() => setOpen(false)} disabled={busy} className="btn btn-secondary min-h-[48px]">
          Cancel
        </button>
      </div>
    </form>
  );
}
