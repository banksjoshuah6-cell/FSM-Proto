import { CommentVisibilityControl } from "@/components/comment-visibility";
import { Icon, type IconName } from "@/components/icons";
import type { CommentVisibility } from "@/db/schema";
import { cx } from "@/components/ui";
import { formatTimestamp } from "@/lib/domain/dates";
import { COMMENT_VISIBILITY_CHIP, type TimelineEntry, type TimelineKind } from "@/lib/domain/timeline";

// One list, read top to bottom, telling you where a job stands.
//
// A comment looks like somebody said it — attributed, with a bubble. An event
// looks like something that happened — quieter, with a glyph. Keeping the two
// visually distinct is the whole point: a reader skimming for "what went wrong"
// should not have to parse each line to work out whether it is a fact or an
// opinion.

const KIND_ICON: Record<TimelineKind, IconName> = {
  comment: "list",
  status: "check",
  note: "pen",
  part: "boxes",
  deficiency: "alert",
  hold: "clock",
  release: "truck",
  sales_order: "dollar",
  opened: "clipboard",
};

const KIND_TONE: Partial<Record<TimelineKind, string>> = {
  deficiency: "text-warn",
  hold: "text-warn",
  sales_order: "text-ok",
};

export function JobTimeline({
  entries,
  emptyText = "Nothing has happened on this job yet.",
  visibilityAction,
}: {
  entries: TimelineEntry[];
  emptyText?: string;
  /** When given, each comment gets a control to change who may read it. */
  visibilityAction?: (commentId: string, visibility: CommentVisibility) => Promise<void>;
}) {
  if (entries.length === 0) {
    return <p className="text-sm text-ink-soft">{emptyText}</p>;
  }

  return (
    <ol className="space-y-3">
      {entries.map((entry) =>
        entry.kind === "comment" ? (
          <li key={entry.id} className="rounded-md border border-line bg-paper px-3 py-2">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-sm font-semibold text-ink">{entry.actor}</span>
              <span className="text-[11px] text-ink-faint">{formatTimestamp(new Date(entry.at))}</span>
              {entry.visitSeq != null && <span className="chip">visit {entry.visitSeq}</span>}
              {visibilityAction && entry.commentId ? (
                <CommentVisibilityControl
                  commentId={entry.commentId}
                  value={entry.visibility ?? "office"}
                  action={visibilityAction}
                />
              ) : (
                <span
                  className={cx(
                    "chip ml-auto",
                    entry.visibility === "customer" && "!bg-ok-pale !text-ok",
                    entry.visibility === "technician" && "!bg-brand-pale !text-brand-deep",
                  )}
                >
                  {COMMENT_VISIBILITY_CHIP[entry.visibility ?? "office"]}
                </span>
              )}
            </div>
            <p className="mt-1 whitespace-pre-wrap text-sm text-ink">{entry.title}</p>
          </li>
        ) : (
          <li key={entry.id} className="flex gap-2.5">
            <Icon
              name={KIND_ICON[entry.kind]}
              size={14}
              className={cx("mt-0.5 shrink-0", KIND_TONE[entry.kind] ?? "text-ink-faint")}
            />
            <div className="min-w-0">
              <p className="text-sm text-ink">
                {entry.title}
                {entry.actor && <span className="text-ink-soft"> · {entry.actor}</span>}
              </p>
              <p className="text-[11px] text-ink-faint">
                {formatTimestamp(new Date(entry.at))}
                {entry.visitSeq != null && ` · visit ${entry.visitSeq}`}
              </p>
              {entry.detail && <p className="mt-0.5 whitespace-pre-wrap text-xs text-ink-soft">{entry.detail}</p>}
            </div>
          </li>
        ),
      )}
    </ol>
  );
}
