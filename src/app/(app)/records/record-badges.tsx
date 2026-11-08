import { Badge, type BadgeTone } from "@/components/ui";
import type { RecordKind, RecordStatus } from "@/db/schema";
import { RECORD_STATUS_LABEL } from "@/lib/labels";

const TONE: Record<RecordStatus, BadgeTone> = {
  pending: "amber",
  approved: "green",
  declined: "gray",
  unpaid: "red",
  paid: "green",
};

export function RecordStatusBadge({ kind, status }: { kind: RecordKind; status: RecordStatus }) {
  return (
    <Badge tone={TONE[status]}>
      {kind === "quote" ? "Quote" : "Invoice"} · {RECORD_STATUS_LABEL[status]}
    </Badge>
  );
}
