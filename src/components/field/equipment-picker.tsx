"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState, useTransition } from "react";
import { newId, send, SyncError } from "@/lib/field/client";
import type { SiteAsset } from "@/lib/fsm/field";

/**
 * What the job is on, and how a technician corrects it.
 *
 * Dispatch writes down what the caller said, and the caller says "the cooler"
 * when there are three. The technician is the first person to see which one it
 * actually is, and the correction is worth having: warranty cover, service
 * history and the price book's category all hang off the asset.
 *
 * Only equipment at this site is offered, and equipment added here lands at
 * this site. A job pointed at a machine on somebody else's premises would take
 * its history with it, which is not something a mistyped tap should be able to
 * do.
 */
export function EquipmentPicker({
  visitId,
  locationId,
  current,
  siteEquipment,
  categories,
}: {
  visitId: string;
  locationId: string | null;
  current: { id: string; name: string; category: string | null; manufacturer: string | null; model: string | null; serial: string | null } | null;
  siteEquipment: SiteAsset[];
  categories: string[];
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [mode, setMode] = useState<"idle" | "pick" | "add">("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [intent, setIntent] = useState(() => newId());

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      setIntent(newId());
      setMode("idle");
      startTransition(() => router.refresh());
    } catch (e) {
      setError(e instanceof SyncError ? e.message : "Something went wrong saving that.");
    } finally {
      setBusy(false);
    }
  }

  const choose = (assetId: string | null) =>
    run(() => send({ id: intent, type: "visit.asset", visitId, payload: { assetId } }));

  async function addEquipment(form: FormData) {
    const name = String(form.get("name") ?? "").trim();
    if (name.length < 2) return;
    await run(() =>
      send({
        id: intent,
        type: "asset.create",
        visitId,
        payload: {
          name,
          category: String(form.get("category") ?? ""),
          manufacturer: String(form.get("manufacturer") ?? ""),
          model: String(form.get("model") ?? ""),
          serial: String(form.get("serial") ?? ""),
          attachToJob: true,
        },
      }),
    );
  }

  const others = siteEquipment.filter((asset) => asset.id !== current?.id);

  return (
    <div>
      {current ? (
        <>
          <p className="text-sm font-medium text-ink">{current.name}</p>
          <p className="text-xs text-ink-soft">
            {[current.category, current.manufacturer, current.model].filter(Boolean).join(" · ")}
          </p>
          {current.serial && <p className="text-xs text-ink-faint">Serial {current.serial}</p>}
        </>
      ) : (
        <p className="text-sm text-ink-soft">No equipment on this job yet.</p>
      )}

      {error && <p className="mt-2 text-sm text-bad">{error}</p>}

      {mode === "idle" && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setMode("pick")}
            disabled={busy || !locationId}
            className="btn btn-secondary min-h-[44px]"
          >
            {current ? "Change equipment" : "Pick the equipment"}
          </button>
          {locationId && (
            <Link href={`/field/sites/${locationId}?visit=${visitId}`} className="btn btn-secondary min-h-[44px]">
              All equipment here
            </Link>
          )}
        </div>
      )}

      {!locationId && (
        <p className="mt-2 text-xs text-ink-faint">
          This job has no site on it, so there is no equipment list to choose from.
        </p>
      )}

      {mode === "pick" && (
        <div className="mt-3 space-y-2">
          {others.length === 0 ? (
            <p className="text-sm text-ink-soft">Nothing else is registered at this site yet.</p>
          ) : (
            <ul className="space-y-1.5">
              {others.map((asset) => (
                <li key={asset.id}>
                  <button
                    type="button"
                    onClick={() => choose(asset.id)}
                    disabled={busy}
                    className="flex min-h-[48px] w-full items-center justify-between gap-2 rounded-md border border-line bg-surface px-3 py-2 text-left"
                  >
                    <span>
                      <span className="block text-sm font-medium text-ink">{asset.name}</span>
                      <span className="block text-xs text-ink-soft">
                        {[asset.category, asset.serial && `Serial ${asset.serial}`].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    {asset.openDeficiencies > 0 && (
                      <span className="chip bg-warn-pale text-warn">{asset.openDeficiencies}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" onClick={() => setMode("add")} disabled={busy} className="btn btn-secondary min-h-[44px]">
              Not on this list
            </button>
            {current && (
              <button type="button" onClick={() => choose(null)} disabled={busy} className="btn btn-secondary min-h-[44px]">
                Not about one machine
              </button>
            )}
            <button type="button" onClick={() => setMode("idle")} disabled={busy} className="btn btn-secondary min-h-[44px]">
              Cancel
            </button>
          </div>
        </div>
      )}

      {mode === "add" && (
        <form action={addEquipment} className="mt-3 space-y-2">
          <p className="text-xs text-ink-soft">
            Copy it off the nameplate. It goes on the register at this site and on this job.
          </p>
          <input name="name" required className="input" placeholder="What it is, e.g. Walk-in cooler 3" aria-label="Equipment name" />
          <label className="label">
            Type
            <select name="category" className="input mt-1" defaultValue={categories[0]}>
              {categories.map((category) => (
                <option key={category}>{category}</option>
              ))}
            </select>
          </label>
          <input name="manufacturer" className="input" placeholder="Make (optional)" aria-label="Make" />
          <input name="model" className="input" placeholder="Model (optional)" aria-label="Model" />
          <input name="serial" className="input" placeholder="Serial (optional)" aria-label="Serial" />
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="btn btn-primary min-h-[48px] flex-1">
              Add and put the job on it
            </button>
            <button type="button" onClick={() => setMode("pick")} disabled={busy} className="btn btn-secondary min-h-[48px]">
              Back
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
