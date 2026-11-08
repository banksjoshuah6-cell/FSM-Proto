import type { Metadata } from "next";
import { SubmitButton } from "@/components/forms";
import { getFieldContext } from "@/lib/dal";
import { minutesToLabel } from "@/lib/domain/schedule";
import { ROLE_LABELS } from "@/lib/dal";
import { signOut } from "../../../(auth)/actions";

export const metadata: Metadata = { title: "Me · Brazely Field" };

export default async function MePage() {
  const { ctx, technician } = await getFieldContext();

  return (
    <>
      <h1 className="mb-3 text-xl font-semibold tracking-tight text-ink">{ctx.userName}</h1>

      <section className="card mb-3">
        <dl className="space-y-1.5 text-sm">
          <Row label="Company">{ctx.orgName}</Row>
          <Row label="Email">{ctx.email}</Row>
          <Row label="Role">{ROLE_LABELS[ctx.role]}</Row>
          {technician ? (
            <>
              <Row label="On the board as">{technician.displayName}</Row>
              <Row label="Shift">
                {minutesToLabel(technician.shiftStartMinute ?? 0)} – {minutesToLabel(technician.shiftEndMinute ?? 0)}
              </Row>
            </>
          ) : (
            <Row label="Technician profile">Not set up yet</Row>
          )}
        </dl>
      </section>

      <form action={signOut}>
        <SubmitButton variant="secondary" className="min-h-[48px] w-full">
          Sign out
        </SubmitButton>
      </form>
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 text-ink-soft">{label}</dt>
      <dd className="min-w-0 flex-1 text-right text-ink">{children}</dd>
    </div>
  );
}
