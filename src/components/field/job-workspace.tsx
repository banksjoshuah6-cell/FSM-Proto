"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Icon } from "@/components/icons";
import { cx } from "@/components/ui";
import type { VisitStatus } from "@/db/schema";
import { newId, send, SyncError, minutesBetween, now } from "@/lib/field/client";
import { centsToInput, formatMoney } from "@/lib/domain/money";
import {
  describePart,
  hoursInputToMinutes,
  minutesToHoursInput,
  type ProposedPart,
} from "@/lib/domain/deficiency-parts";
import { DEFICIENCY_SEVERITY_LABEL, DEFICIENCY_STATUS_LABEL } from "@/lib/domain/pricing";
import { formatDuration } from "@/lib/domain/schedule";
import { nextTechnicianActions } from "@/lib/domain/visits";
import { TIME_ENTRY_KIND_LABEL, type TimeEntryInput } from "@/lib/domain/time-entries";
import type { TimelineEntry } from "@/lib/domain/timeline";
import { JobTimeline } from "@/components/job-timeline";
import { rollupVisitTime } from "@/lib/domain/time-entries";

// The screen a technician actually works from.
//
// Every action is one tap, writes immediately, and then refreshes the page's
// server data rather than keeping a second copy of the truth on the client.
// That costs a round trip per action today; when the offline queue lands, the
// write becomes local and this is the layer that stops waiting for the network.

export interface WorkData {
  timeEntries: { id: string; clientId: string; kind: "travel" | "labor" | "break"; startedAt: string; endedAt: string | null; minutes: number | null; billable: boolean; note: string }[];
  parts: { id: string; description: string; kind: string; quantity: number; unitPriceCents: number | null; source: string }[];
  deficiencies: {
    id: string;
    clientId: string;
    title: string;
    detail: string;
    severity: string;
    status: string;
    estimateCents: number | null;
    partsNeeded: string;
    proposedParts: ProposedPart[];
    estimatedLaborMinutes: number | null;
  }[];
}

export interface PriceBookChoice {
  id: string;
  name: string;
  kind: "part" | "labor" | "travel" | "other";
  unit: string;
}

export function JobWorkspace({
  visitId,
  status,
  workPerformed,
  work,
  priceBook,
  timeline,
}: {
  visitId: string;
  status: VisitStatus;
  workPerformed: string;
  work: WorkData;
  priceBook: PriceBookChoice[];
  timeline: TimelineEntry[];
}) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Buttons stay disabled until the refreshed page data has landed, not just
  // until the request returned: in the gap between the two, the screen still
  // shows the old state and a second tap would act on it.
  const busy = sending ?? (refreshing ? "refresh" : null);

  /** One place that writes, reports, and refreshes. True when it saved. */
  async function act(label: string, run: () => Promise<{ warning?: string } | void>): Promise<boolean> {
    setSending(label);
    setError(null);
    setNotice(null);
    try {
      const result = await run();
      if (result && "warning" in result && result.warning) setNotice(result.warning);
      startTransition(() => router.refresh());
      return true;
    } catch (e) {
      setError(e instanceof SyncError ? e.message : "Something went wrong saving that.");
      return false;
    } finally {
      setSending(null);
    }
  }

  return (
    <>
      {error && (
        <p role="alert" className="mb-3 rounded-md bg-bad-pale px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-3 rounded-md bg-warn-pale px-3 py-2 text-sm text-warn">
          {notice}
        </p>
      )}

      {/* Where the job stands and the clock come first, straight under the
          address and the equipment. They are what a technician reaches for in
          the van and on the doorstep; everything below is filled in later,
          standing in front of the unit. Finishing the job is the exception and
          stays at the foot of the page, after the write-up it summarises. */}
      <StatusAdvance visitId={visitId} status={status} busy={busy} act={act} />
      <TimeClock visitId={visitId} entries={work.timeEntries} busy={busy} act={act} />
      <PartsUsed visitId={visitId} parts={work.parts} priceBook={priceBook} busy={busy} act={act} />
      <Deficiencies visitId={visitId} deficiencies={work.deficiencies} busy={busy} act={act} />
      <WriteUp visitId={visitId} workPerformed={workPerformed} busy={busy} act={act} />
      <Discussion visitId={visitId} entries={timeline} busy={busy} act={act} />
      <FinishJob visitId={visitId} status={status} work={work} busy={busy} act={act} />
    </>
  );
}

type Act = (label: string, run: () => Promise<{ warning?: string } | void>) => Promise<boolean>;

/**
 * An id decided when the technician starts doing something, and kept until it
 * saves. Sending the same id on a retry is what lets the office recognise a
 * write whose first response was lost, instead of recording it twice.
 */
function useIntentId(): [string, () => void] {
  const [id, setId] = useState(() => newId());
  return [id, () => setId(newId())];
}

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="card mb-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

// --- time -------------------------------------------------------------------

const CLOCK_KINDS = ["travel", "labor", "break"] as const;

function TimeClock({
  visitId,
  entries,
  busy,
  act,
}: {
  visitId: string;
  entries: WorkData["timeEntries"];
  busy: string | null;
  act: Act;
}) {
  const open = entries.find((e) => e.endedAt === null && e.minutes === null) ?? null;
  const totals = rollupVisitTime(entries as TimeEntryInput[]);
  const [elapsed, setElapsed] = useState(0);
  const [manual, setManual] = useState(false);

  // A running clock ticks locally. The server is never asked what time it is:
  // the entry carries absolute instants, so a phone that was asleep still
  // reports the right duration when it wakes.
  useEffect(() => {
    if (!open) return;
    const tick = () => setElapsed(minutesBetween(open.startedAt, now()));
    tick();
    const timer = setInterval(tick, 10_000);
    return () => clearInterval(timer);
  }, [open]);

  /** Closes the running entry. Carries its own id, so the office updates it rather than adding a copy. */
  function stopPayload(entry: NonNullable<typeof open>) {
    const endedAt = now();
    return {
      clientId: entry.clientId,
      kind: entry.kind,
      startedAt: entry.startedAt,
      endedAt,
      minutes: minutesBetween(entry.startedAt, endedAt),
    };
  }

  async function switchTo(kind: (typeof CLOCK_KINDS)[number]) {
    await act(`clock-${kind}`, async () => {
      // Starting one clock stops the other on the server as well, so a dropped
      // request can never leave two going; the explicit stop keeps the
      // recorded end time exact rather than "whenever the next one started".
      if (open) await send({ type: "time.stop", visitId, payload: stopPayload(open) });
      if (!open || open.kind !== kind) {
        return send({ type: "time.start", visitId, payload: { clientId: newId(), kind, startedAt: now() } });
      }
    });
  }

  async function stop() {
    if (!open) return;
    await act("clock-stop", () => send({ type: "time.stop", visitId, payload: stopPayload(open) }));
  }

  const [manualId, nextManualId] = useIntentId();

  async function addManual(form: FormData) {
    const kind = String(form.get("kind") ?? "labor") as (typeof CLOCK_KINDS)[number];
    const minutes = Number(form.get("minutes") ?? 0);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 24 * 60) return;
    const endedAt = now();
    const startedAt = new Date(Date.now() - minutes * 60_000).toISOString();
    const saved = await act("clock-manual", () =>
      send({
        id: manualId,
        type: "time.manual",
        visitId,
        payload: { clientId: manualId, kind, startedAt, endedAt, minutes, note: String(form.get("note") ?? "") },
      }),
    );
    // The form stays open with what was typed when the send fails.
    if (saved) {
      nextManualId();
      setManual(false);
    }
  }

  return (
    <Section
      title="Time"
      aside={
        <span className="text-xs text-ink-soft">
          {formatDuration(totals.billableMinutes)} billable
          {totals.breakMinutes > 0 && ` · ${formatDuration(totals.breakMinutes)} break`}
        </span>
      }
    >
      <div className="grid grid-cols-3 gap-1.5">
        {CLOCK_KINDS.map((kind) => {
          const running = open?.kind === kind;
          return (
            <button
              key={kind}
              type="button"
              disabled={busy !== null}
              onClick={() => switchTo(kind)}
              aria-pressed={running}
              className={cx(
                "min-h-[52px] rounded-md border px-2 text-sm font-semibold",
                running ? "border-ok bg-ok text-on-fill" : "border-line bg-surface text-ink",
                busy !== null && "opacity-60",
              )}
            >
              {TIME_ENTRY_KIND_LABEL[kind]}
              {running && <span className="block text-xs font-normal">{formatDuration(elapsed)}</span>}
            </button>
          );
        })}
      </div>

      {open && (
        <button
          type="button"
          disabled={busy !== null}
          onClick={stop}
          className="btn btn-secondary mt-2 min-h-[44px] w-full"
        >
          Stop the clock
        </button>
      )}

      {entries.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-line pt-2 text-sm">
          {entries.map((e) => (
            <li key={e.id} className="flex justify-between gap-2">
              <span className="text-ink-soft">{TIME_ENTRY_KIND_LABEL[e.kind]}</span>
              <span className="text-ink">
                {e.endedAt || e.minutes !== null ? formatDuration(e.minutes ?? 0) : "running"}
              </span>
            </li>
          ))}
        </ul>
      )}

      {manual ? (
        <form action={addManual} className="mt-3 space-y-2 border-t border-line pt-3">
          <div className="grid grid-cols-2 gap-2">
            <label className="label">
              What
              <select name="kind" className="input mt-1">
                {CLOCK_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {TIME_ENTRY_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="label">
              Minutes
              <input name="minutes" inputMode="numeric" required className="input mt-1" placeholder="45" />
            </label>
          </div>
          <input name="note" className="input" placeholder="What it was for (optional)" />
          <div className="flex gap-2">
            <button type="submit" disabled={busy !== null} className="btn btn-primary min-h-[44px] flex-1">
              Add time
            </button>
            <button type="button" onClick={() => setManual(false)} className="btn btn-secondary min-h-[44px]">
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setManual(true)} className="mt-2 text-xs text-brand-deep underline">
          Add time you forgot to clock
        </button>
      )}
    </Section>
  );
}

// --- parts ------------------------------------------------------------------

function PartsUsed({
  visitId,
  parts,
  priceBook,
  busy,
  act,
}: {
  visitId: string;
  parts: WorkData["parts"];
  priceBook: PriceBookChoice[];
  busy: string | null;
  act: Act;
}) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [intentId, nextIntentId] = useIntentId();

  const matches = query.trim()
    ? priceBook.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8)
    : [];

  async function addFromBook(item: PriceBookChoice, quantity: number) {
    const saved = await act(`part-${item.id}`, () =>
      send({
        id: intentId,
        type: "part.add",
        visitId,
        payload: {
          clientId: intentId,
          description: item.name,
          quantity,
          kind: item.kind,
          priceBookItemId: item.id,
        },
      }),
    );
    if (!saved) return;
    nextIntentId();
    setQuery("");
    setAdding(false);
  }

  async function addFreeText(form: FormData) {
    const description = String(form.get("description") ?? "").trim();
    const quantity = Number(form.get("quantity") ?? 1);
    if (!description || !Number.isFinite(quantity) || quantity <= 0) return;
    const saved = await act("part-manual", () =>
      send({ id: intentId, type: "part.add", visitId, payload: { clientId: intentId, description, quantity, kind: "part" } }),
    );
    if (!saved) return;
    nextIntentId();
    setQuery("");
    setAdding(false);
  }

  return (
    <Section title="Parts off the van" aside={<span className="text-xs text-ink-soft">{parts.length} used</span>}>
      {parts.length > 0 && (
        <ul className="mb-3 space-y-1 text-sm">
          {parts.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2">
              <span className="text-ink">
                {p.quantity} × {p.description}
              </span>
              {p.source === "manual" && <span className="chip shrink-0">off book</span>}
            </li>
          ))}
        </ul>
      )}

      <input
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAdding(false);
        }}
        className="input"
        placeholder="Search the price book"
        aria-label="Search parts"
      />

      {matches.length > 0 && (
        <ul className="mt-2 divide-y divide-line rounded-md border border-line">
          {matches.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => addFromBook(item, 1)}
                className="flex min-h-[48px] w-full items-center justify-between gap-2 px-3 text-left text-sm active:bg-paper"
              >
                <span className="truncate text-ink">{item.name}</span>
                <span className="shrink-0 text-xs text-ink-faint">per {item.unit}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {query.trim() && matches.length === 0 && !adding && (
        <button type="button" onClick={() => setAdding(true)} className="mt-2 text-xs text-brand-deep underline">
          Not in the price book — add “{query.trim()}” anyway
        </button>
      )}

      {adding && (
        <form action={addFreeText} className="mt-2 space-y-2">
          <input name="description" defaultValue={query.trim()} required className="input" aria-label="Part description" />
          <div className="flex gap-2">
            <input name="quantity" defaultValue="1" inputMode="decimal" className="input w-24" aria-label="Quantity" />
            <button type="submit" disabled={busy !== null} className="btn btn-primary min-h-[44px] flex-1">
              Add part
            </button>
          </div>
          <p className="text-xs text-ink-faint">The office will price this one before the customer is charged.</p>
        </form>
      )}
    </Section>
  );
}

// --- deficiencies -----------------------------------------------------------

const SEVERITIES = ["safety", "failing", "worn", "advisory"] as const;

type Deficiency = WorkData["deficiencies"][number];

/**
 * The first dollars-and-cents figure in whatever was typed.
 *
 * "1.2.3" or "about $2,400" both give a number rather than NaN, which would
 * have been sent as null and quietly thrown the estimate away.
 */
/**
 * The parts list, which the form carries as JSON in one hidden field.
 *
 * A repeatable list does not fit FormData's flat key/value shape without
 * inventing indexed names and parsing them back out, and the list is already
 * React state because rows are added and removed as the technician types.
 * Serialising it once at the boundary keeps both sides simple.
 */
function parseProposedParts(value: FormDataEntryValue | null): ProposedPart[] {
  try {
    const parsed = JSON.parse(String(value ?? "[]")) as unknown;
    return Array.isArray(parsed) ? (parsed as ProposedPart[]) : [];
  } catch {
    return [];
  }
}

function parseEstimate(value: FormDataEntryValue | null): number | null {
  const figure = String(value ?? "")
    .replace(/,/g, "")
    .match(/\d+(?:\.\d{1,2})?/)?.[0];
  return figure ? Math.round(Number(figure) * 100) : null;
}

function Deficiencies({
  visitId,
  deficiencies,
  busy,
  act,
}: {
  visitId: string;
  deficiencies: Deficiency[];
  busy: string | null;
  act: Act;
}) {
  // One of: nothing open, writing a new one, or correcting an existing one,
  // addressed by the id the phone gave it.
  const [editing, setEditing] = useState<"new" | string | null>(null);
  const [intentId, nextIntentId] = useIntentId();

  async function add(form: FormData) {
    const title = String(form.get("title") ?? "").trim();
    if (title.length < 3) return;
    const saved = await act("deficiency", () =>
      send({
        id: intentId,
        type: "deficiency.add",
        visitId,
        payload: {
          clientId: intentId,
          title,
          detail: String(form.get("detail") ?? ""),
          severity: String(form.get("severity") ?? "worn"),
          estimateCents: parseEstimate(form.get("estimate")),
          partsNeeded: String(form.get("partsNeeded") ?? ""),
          proposedParts: parseProposedParts(form.get("proposedParts")),
          estimatedLaborMinutes: hoursInputToMinutes(String(form.get("laborHours") ?? "")),
        },
      }),
    );
    if (!saved) return;
    nextIntentId();
    setEditing(null);
  }

  async function save(deficiency: Deficiency, form: FormData) {
    const title = String(form.get("title") ?? "").trim();
    if (title.length < 3) return;
    // Addressed by the row's own clientId, and carrying every field, so this
    // is the same write whether it lands once or twice.
    const saved = await act("deficiency-edit", () =>
      send({
        type: "deficiency.update",
        visitId,
        payload: {
          clientId: deficiency.clientId,
          title,
          detail: String(form.get("detail") ?? ""),
          severity: String(form.get("severity") ?? "worn"),
          estimateCents: parseEstimate(form.get("estimate")),
          partsNeeded: String(form.get("partsNeeded") ?? ""),
          proposedParts: parseProposedParts(form.get("proposedParts")),
          estimatedLaborMinutes: hoursInputToMinutes(String(form.get("laborHours") ?? "")),
        },
      }),
    );
    if (saved) setEditing(null);
  }

  return (
    <Section
      title="Deficiencies"
      aside={<span className="text-xs text-ink-soft">{deficiencies.length} written up</span>}
    >
      <p className="mb-2 text-xs text-ink-faint">
        Anything wrong you are not fixing today. The office decides whether to quote it or book it in.
      </p>

      {deficiencies.length > 0 && (
        <ul className="mb-3 space-y-2.5">
          {deficiencies.map((d) => {
            // Editable until the office acts on it. After that the wording is
            // part of a quote somebody sent, so changing it would rewrite what
            // the customer was told.
            const mine = d.status === "open";
            return (
              <li key={d.id}>
                {editing === d.clientId ? (
                  <DeficiencyForm
                    deficiency={d}
                    busy={busy}
                    submitLabel="Save changes"
                    onSubmit={(form) => save(d, form)}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <div className="flex items-start gap-2 text-sm">
                    <Icon name="alert" size={14} className="mt-0.5 shrink-0 text-warn" />
                    <div className="min-w-0 flex-1">
                      <p className="text-ink">{d.title}</p>
                      <p className="text-xs text-ink-faint">
                        {DEFICIENCY_SEVERITY_LABEL[d.severity as keyof typeof DEFICIENCY_SEVERITY_LABEL] ?? d.severity}
                        {!mine && ` · ${DEFICIENCY_STATUS_LABEL[d.status as keyof typeof DEFICIENCY_STATUS_LABEL] ?? d.status}`}
                      </p>
                      {d.detail && <p className="mt-0.5 whitespace-pre-wrap text-xs text-ink-soft">{d.detail}</p>}
                      {d.partsNeeded && <p className="text-xs text-ink-soft">Parts: {d.partsNeeded}</p>}
                      {d.proposedParts.length > 0 && (
                        <ul className="mt-1 space-y-0.5">
                          {d.proposedParts.map((part, index) => (
                            <li key={index} className="text-xs text-ink-soft">
                              {part.quantity > 1 && `${part.quantity} x `}
                              {describePart(part)}
                              {part.unitCostCents > 0 && ` — ${formatMoney(part.unitCostCents, { exact: true })}`}
                            </li>
                          ))}
                        </ul>
                      )}
                      {d.estimatedLaborMinutes !== null && d.estimatedLaborMinutes > 0 && (
                        <p className="text-xs text-ink-soft">
                          About {minutesToHoursInput(d.estimatedLaborMinutes)} h of labour
                        </p>
                      )}
                    </div>
                    {mine ? (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => setEditing(d.clientId)}
                        className="shrink-0 px-2 py-1 text-xs text-brand-deep underline"
                      >
                        Edit
                      </button>
                    ) : (
                      <span className="shrink-0 text-[11px] text-ink-faint">with the office</span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {editing === "new" ? (
        <DeficiencyForm
          busy={busy}
          submitLabel="Write it up"
          onSubmit={add}
          onCancel={() => setEditing(null)}
        />
      ) : (
        editing === null && (
          <button type="button" onClick={() => setEditing("new")} className="btn btn-secondary min-h-[48px] w-full">
            <Icon name="alert" size={15} /> Write up a deficiency
          </button>
        )
      )}
    </Section>
  );
}

/** One form for writing a deficiency up and for correcting it afterwards. */
interface PartRow {
  partNumber: string;
  description: string;
  quantity: string;
  cost: string;
}

const EMPTY_ROW: PartRow = { partNumber: "", description: "", quantity: "1", cost: "" };

/**
 * The parts a technician looked up, one row each.
 *
 * Every row becomes its own line on the quote, which is the whole reason this
 * is a list and not a sentence: a customer can agree to "float switch,
 * $94.50" and query the hours, where a single "$900 of work" leaves them
 * nothing to engage with except the total.
 *
 * Rows live in React state and go out as JSON in one hidden field. Blank rows
 * are dropped on the way, so tapping Add and changing your mind costs nothing.
 */
function PartsEditor({ initial }: { initial: ProposedPart[] }) {
  const [rows, setRows] = useState<PartRow[]>(
    initial.length
      ? initial.map((part) => ({
          partNumber: part.partNumber,
          description: part.description,
          quantity: String(part.quantity),
          cost: centsToInput(part.unitCostCents),
        }))
      : [],
  );

  const update = (index: number, patch: Partial<PartRow>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const payload: ProposedPart[] = rows
    .filter((row) => row.description.trim())
    .map((row) => ({
      partNumber: row.partNumber.trim(),
      description: row.description.trim(),
      quantity: Number(row.quantity) > 0 ? Number(row.quantity) : 1,
      unitCostCents: parseEstimate(row.cost) ?? 0,
    }));

  return (
    <div className="space-y-2">
      <input type="hidden" name="proposedParts" value={JSON.stringify(payload)} />
      <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">Parts you will need</p>

      {rows.map((row, index) => (
        <div key={index} className="rounded-md border border-line p-2">
          <input
            value={row.description}
            onChange={(event) => update(index, { description: event.target.value })}
            className="input"
            placeholder="What it is, e.g. Float switch"
            aria-label={`Part ${index + 1} description`}
          />
          <input
            value={row.partNumber}
            onChange={(event) => update(index, { partNumber: event.target.value })}
            className="input mt-2"
            placeholder="Part number"
            aria-label={`Part ${index + 1} number`}
          />
          <div className="mt-2 flex gap-2">
            <input
              value={row.quantity}
              onChange={(event) => update(index, { quantity: event.target.value })}
              inputMode="decimal"
              className="input w-20"
              placeholder="Qty"
              aria-label={`Part ${index + 1} quantity`}
            />
            <input
              value={row.cost}
              onChange={(event) => update(index, { cost: event.target.value })}
              inputMode="decimal"
              className="input flex-1"
              placeholder="Cost each, $"
              aria-label={`Part ${index + 1} cost`}
            />
            <button
              type="button"
              onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
              className="btn btn-secondary min-h-[44px]"
              aria-label={`Remove part ${index + 1}`}
            >
              Remove
            </button>
          </div>
        </div>
      ))}

      <button
        type="button"
        onClick={() => setRows((current) => [...current, { ...EMPTY_ROW }])}
        className="btn btn-secondary min-h-[44px] w-full"
      >
        {rows.length ? "Add another part" : "Add a part"}
      </button>
    </div>
  );
}

function DeficiencyForm({
  deficiency,
  busy,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  deficiency?: Deficiency;
  busy: string | null;
  submitLabel: string;
  onSubmit: (form: FormData) => Promise<void>;
  onCancel: () => void;
}) {
  return (
    <form action={onSubmit} className="space-y-2">
      <input
        name="title"
        required
        defaultValue={deficiency?.title ?? ""}
        className="input"
        placeholder="Compressor drawing high amps"
        aria-label="What is wrong"
      />
      <label className="label">
        How bad
        <select name="severity" className="input mt-1" defaultValue={deficiency?.severity ?? "worn"}>
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {DEFICIENCY_SEVERITY_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      <textarea
        name="detail"
        rows={3}
        defaultValue={deficiency?.detail ?? ""}
        className="input"
        placeholder="What you saw, and what it will take to fix"
        aria-label="Detail"
      />
      <PartsEditor initial={deficiency?.proposedParts ?? []} />

      <label className="label">
        Hours you think it will take
        <input
          name="laborHours"
          inputMode="decimal"
          defaultValue={minutesToHoursInput(deficiency?.estimatedLaborMinutes)}
          className="input mt-1"
          placeholder="2.5"
          aria-label="Estimated hours"
        />
      </label>

      <input
        name="estimate"
        inputMode="decimal"
        defaultValue={deficiency?.estimateCents != null ? centsToInput(deficiency.estimateCents) : ""}
        className="input"
        placeholder="Rough cost, $ — only if you are not listing parts"
        aria-label="Rough cost"
      />
      <div className="flex gap-2">
        <button type="submit" disabled={busy !== null} className="btn btn-primary min-h-[48px] flex-1">
          {submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="btn btn-secondary min-h-[48px]">
          Cancel
        </button>
      </div>
    </form>
  );
}

// --- the write-up -----------------------------------------------------------

function WriteUp({
  visitId,
  workPerformed,
  busy,
  act,
}: {
  visitId: string;
  workPerformed: string;
  busy: string | null;
  act: Act;
}) {
  const [value, setValue] = useState(workPerformed);
  const dirty = value !== workPerformed;

  return (
    <Section title="What you did">
      <p className="mb-2 text-xs text-ink-faint">
        The record of this visit. It goes on the customer&apos;s paperwork, so write it for them. Anything meant
        for the office goes in the job thread below.
      </p>
      <textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        rows={5}
        className="input"
        placeholder="The work performed, in words the customer will read"
        aria-label="What you did"
      />
      {dirty && (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => act("writeup", () => send({ type: "visit.work", visitId, payload: { workPerformed: value } }))}
          className="btn btn-primary mt-2 min-h-[44px] w-full"
        >
          Save write-up
        </button>
      )}
    </Section>
  );
}

// --- status -----------------------------------------------------------------

const OUTCOMES = [
  { value: "resolved", label: "Fixed — nothing outstanding" },
  { value: "parts_needed", label: "Needs parts — return trip" },
  { value: "follow_up_needed", label: "Needs a follow-up" },
  { value: "no_access", label: "Couldn't get access" },
  { value: "customer_declined", label: "Customer declined the work" },
] as const;

/**
 * Moving the job along: accept it, set off, arrive, pause.
 *
 * At the top of the screen, because these are pressed in the van and on the
 * doorstep — one-handed, often in the cold — and hunting for them past the
 * parts list is exactly the wrong thing to ask of someone standing at a gate.
 * Finishing is deliberately not here: see FinishJob.
 */
function StatusAdvance({
  visitId,
  status,
  busy,
  act,
}: {
  visitId: string;
  status: VisitStatus;
  busy: string | null;
  act: Act;
}) {
  const actions = nextTechnicianActions(status).filter((a) => a.to !== "completed");
  if (actions.length === 0) return null;

  return (
    <div className="mb-3 space-y-2">
      {actions.map((a, index) => (
        <button
          key={a.to}
          type="button"
          disabled={busy !== null}
          onClick={() => act(`status-${a.to}`, () => send({ type: "visit.status", visitId, payload: { to: a.to, at: now() } }))}
          className={cx(
            "btn min-h-[56px] w-full text-base",
            index === 0 ? "btn-primary" : "btn-secondary",
            busy === `status-${a.to}` && "opacity-60",
          )}
        >
          {busy === `status-${a.to}` ? "Saving…" : a.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Closing the job off, at the foot of the page.
 *
 * This one stays at the bottom on purpose: it is the last thing done, it reads
 * back the time and parts it is about to send to the office, and it sits under
 * the write-up it summarises. Putting it up with the travel buttons would
 * invite a mis-tap that ends a job that is still being worked.
 */
function FinishJob({
  visitId,
  status,
  work,
  busy,
  act,
}: {
  visitId: string;
  status: VisitStatus;
  work: WorkData;
  busy: string | null;
  act: Act;
}) {
  const [completing, setCompleting] = useState(false);
  const canFinish = nextTechnicianActions(status).some((a) => a.to === "completed");
  const totals = rollupVisitTime(work.timeEntries as TimeEntryInput[]);
  if (!canFinish) return null;

  async function complete(form: FormData) {
    const outcome = String(form.get("outcome") ?? "resolved");
    const saved = await act("status-completed", async () => {
      await send({ type: "visit.work", visitId, payload: { outcome } });
      return send({ type: "visit.status", visitId, payload: { to: "completed", at: now() } });
    });
    if (saved) setCompleting(false);
  }

  if (!completing) {
    return (
      <div className="mb-3">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => setCompleting(true)}
          className="btn btn-success min-h-[56px] w-full text-base"
        >
          Complete job
        </button>
      </div>
    );
  }

  return (
    <form action={complete} className="card mb-3 space-y-3">
      <h2 className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">Finish the job</h2>
      <p className="text-sm text-ink-soft">
        {formatDuration(totals.billableMinutes)} billable, {work.parts.length}{" "}
        {work.parts.length === 1 ? "part" : "parts"}. This goes to the office to be charged.
      </p>
      <label className="label">
        How did it end
        <select name="outcome" className="input mt-1" defaultValue="resolved">
          {OUTCOMES.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" disabled={busy !== null} className="btn btn-success min-h-[56px] w-full text-base">
        Complete job
      </button>
      <button type="button" onClick={() => setCompleting(false)} className="btn btn-secondary min-h-[44px] w-full">
        Not yet
      </button>
    </form>
  );
}

// --- the job thread ---------------------------------------------------------

/**
 * The conversation about this job, as the office has chosen to share it.
 *
 * Also where anything a technician wants on the record that is not part of the
 * write-up goes. There used to be a separate notes section for that, which
 * meant three boxes to type prose into and no way to tell which one the office
 * would actually read. Everything here reaches them as soon as it is sent.
 *
 * Filtered on the server: a comment the office marked internal never reaches
 * the phone at all, rather than being sent and hidden.
 */
function Discussion({
  visitId,
  entries,
  busy,
  act,
}: {
  visitId: string;
  entries: TimelineEntry[];
  busy: string | null;
  act: Act;
}) {
  const [open, setOpen] = useState(false);
  const [intentId, nextIntentId] = useIntentId();

  async function add(form: FormData) {
    const body = String(form.get("body") ?? "").trim();
    if (!body) return;
    const saved = await act("comment", () =>
      send({ id: intentId, type: "comment.add", visitId, payload: { clientId: intentId, body } }),
    );
    if (!saved) return;
    nextIntentId();
    setOpen(false);
  }

  return (
    <Section title="Job thread">
      <p className="mb-2 text-xs text-ink-faint">
        Questions, what you are seeing, anything the office should know. They see it straight away.
      </p>
      {entries.length === 0 ? (
        <p className="mb-2 text-sm text-ink-soft">Nothing on the thread yet.</p>
      ) : (
        <div className="mb-3">
          <JobTimeline entries={entries} />
        </div>
      )}

      {open ? (
        <form action={add} className="space-y-2">
          <textarea
            name="body"
            rows={3}
            required
            className="input"
            placeholder="Ask the office something, or tell them what you're seeing"
            aria-label="Message to the office"
          />
          <p className="text-xs text-ink-faint">
            The office will see this. The customer will not, unless the office decides to share it.
          </p>
          <div className="flex gap-2">
            <button type="submit" disabled={busy !== null} className="btn btn-primary min-h-[48px] flex-1">
              Send
            </button>
            <button type="button" onClick={() => setOpen(false)} className="btn btn-secondary min-h-[48px]">
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="btn btn-secondary min-h-[48px] w-full">
          Add to the thread
        </button>
      )}
    </Section>
  );
}
