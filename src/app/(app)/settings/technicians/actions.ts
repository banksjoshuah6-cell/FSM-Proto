"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { schema, type Db } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, logAudit, ownedId } from "@/lib/dal";
import { timeInputToMinutes } from "@/lib/domain/schedule";
import { fields, isUuid, text } from "@/lib/validation";

const PATH = "/settings/technicians";

/** The user id, if that account is a member of this organization — else null. */
async function memberOfOrg(db: Db, orgId: string, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.organizationId, orgId), eq(schema.memberships.userId, userId)))
    .limit(1);
  return row ? userId : null;
}

const timeField = (label: string) =>
  z
    .string()
    .trim()
    .refine((v) => timeInputToMinutes(v) !== null, `Enter ${label} as a time.`)
    .transform((v) => timeInputToMinutes(v) as number);

const TechnicianSchema = z
  .object({
    displayName: z.string().trim().min(2, "Enter the technician's name.").max(80),
    userId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
    phone: text(40),
    employeeRef: text(60),
    homeBaseLocationId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
    shiftStart: timeField("the shift start"),
    shiftEnd: timeField("the shift end"),
    capacityHours: z
      .string()
      .trim()
      .refine((v) => /^\d{1,2}(\.\d)?$/.test(v) && Number(v) > 0 && Number(v) <= 24, "Enter bookable hours per day, like 8.")
      .transform((v) => Math.round(Number(v) * 60)),
    active: z.string().optional().transform((v) => v === "on" || v === "true"),
  })
  .refine((t) => t.shiftEnd > t.shiftStart, {
    message: "The shift has to end after it starts.",
    path: ["shiftEnd"],
  })
  .refine((t) => t.capacityHours <= t.shiftEnd - t.shiftStart, {
    message: "Bookable hours cannot exceed the length of the shift.",
    path: ["capacityHours"],
  });

export async function saveTechnician(technicianId: string | null, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  const values = fields(formData);
  const parsed = TechnicianSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const t = parsed.data;

  // Both of these are ids off a <select> that only ever lists this
  // organization's rows, and both were stored on the strength of being
  // well-formed UUIDs. Shape is not ownership: a linked account from another
  // organization puts a stranger's real name and email on the roster page, and
  // a home base elsewhere routes the board off someone else's address.
  // Accounts are global — one person can work for two contractors — so the
  // question is not who owns the user row but whether they are a member here.
  const userId = t.userId ? await memberOfOrg(db, ctx.orgId, t.userId) : null;
  if (t.userId && !userId) return { error: "That account doesn't exist.", values };
  const homeBaseLocationId = await ownedId(db, ctx.orgId, schema.locations, t.homeBaseLocationId);
  if (t.homeBaseLocationId && !homeBaseLocationId) return { error: "That site doesn't exist.", values };

  // One user cannot hold two technician profiles in the same organization: the
  // field app looks its technician up by user, and two rows would be ambiguous.
  if (userId) {
    const [clash] = await db
      .select({ id: schema.technicians.id, displayName: schema.technicians.displayName })
      .from(schema.technicians)
      .where(and(eq(schema.technicians.organizationId, ctx.orgId), eq(schema.technicians.userId, userId)))
      .limit(1);
    if (clash && clash.id !== technicianId) {
      return { error: `That account is already linked to ${clash.displayName}.`, values };
    }
  }

  const row = {
    displayName: t.displayName,
    userId,
    phone: t.phone,
    employeeRef: t.employeeRef || null,
    homeBaseLocationId,
    shiftStartMinute: t.shiftStart,
    shiftEndMinute: t.shiftEnd,
    capacityMinutesPerDay: t.capacityHours,
    active: t.active,
  };

  const savedId = await db.transaction(async (tx) => {
    let id = technicianId;
    if (id) {
      if (!isUuid(id)) return null;
      const [updated] = await tx
        .update(schema.technicians)
        .set(row)
        .where(and(eq(schema.technicians.organizationId, ctx.orgId), eq(schema.technicians.id, id)))
        .returning({ id: schema.technicians.id });
      if (!updated) return null;
    } else {
      const [created] = await tx
        .insert(schema.technicians)
        .values({ organizationId: ctx.orgId, ...row })
        .returning({ id: schema.technicians.id });
      id = created.id;
    }

    // Trades arrive as a checkbox group; replace the set rather than diffing it.
    const tradeIds = formData.getAll("tradeIds").map(String).filter(isUuid);
    const owned = tradeIds.length
      ? await tx
          .select({ id: schema.trades.id })
          .from(schema.trades)
          .where(and(eq(schema.trades.organizationId, ctx.orgId), inArray(schema.trades.id, tradeIds)))
      : [];
    await tx
      .delete(schema.technicianTrades)
      .where(and(eq(schema.technicianTrades.organizationId, ctx.orgId), eq(schema.technicianTrades.technicianId, id)));
    if (owned.length) {
      await tx.insert(schema.technicianTrades).values(
        owned.map((o) => ({
          organizationId: ctx.orgId,
          technicianId: id as string,
          tradeId: o.id,
          level: Number(formData.get(`level-${o.id}`) ?? 2) || 2,
        })),
      );
    }
    return id;
  });

  if (!savedId) return { error: "Technician not found.", values };
  await logAudit(db, ctx, `${technicianId ? "Updated" : "Added"} technician “${t.displayName}”`, {
    type: "technician",
    id: savedId,
  });
  revalidatePath(PATH);
  return { ok: `${t.displayName} saved.` };
}

export async function setTechnicianActive(technicianId: string, active: boolean): Promise<void> {
  const { ctx, db } = await authorize("admin");
  // Coerced, not trusted: the argument arrives from the client as JSON.
  active = active === true;
  if (!isUuid(technicianId)) return;
  const [row] = await db
    .update(schema.technicians)
    .set({ active })
    .where(and(eq(schema.technicians.organizationId, ctx.orgId), eq(schema.technicians.id, technicianId)))
    .returning({ displayName: schema.technicians.displayName });
  if (row) {
    await logAudit(db, ctx, `${active ? "Reactivated" : "Deactivated"} technician “${row.displayName}”`, {
      type: "technician",
      id: technicianId,
    });
  }
  revalidatePath(PATH);
}

const TradeSchema = z.object({
  name: z.string().trim().min(2, "Enter the trade name.").max(60),
  code: z
    .string()
    .trim()
    .max(4, "Use four characters or fewer.")
    .optional()
    .transform((v) => (v ?? "").toUpperCase()),
});

export async function addTrade(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  const values = fields(formData);
  const parsed = TradeSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const t = parsed.data;

  const [existing] = await db
    .select({ id: schema.trades.id })
    .from(schema.trades)
    .where(and(eq(schema.trades.organizationId, ctx.orgId), eq(schema.trades.name, t.name)))
    .limit(1);
  if (existing) return { error: `“${t.name}” is already a trade.`, values };

  // Default the chip to the first three letters, which is right far more often
  // than it is wrong, and is editable.
  await db.insert(schema.trades).values({
    organizationId: ctx.orgId,
    name: t.name,
    code: t.code || t.name.slice(0, 3).toUpperCase(),
  });
  await logAudit(db, ctx, `Added trade “${t.name}”`);
  revalidatePath(PATH);
  return { ok: `${t.name} added.` };
}

export async function deleteTrade(tradeId: string): Promise<void> {
  const { ctx, db } = await authorize("admin");
  if (!isUuid(tradeId)) return;
  const [row] = await db
    .delete(schema.trades)
    .where(and(eq(schema.trades.organizationId, ctx.orgId), eq(schema.trades.id, tradeId)))
    .returning({ name: schema.trades.name });
  if (row) await logAudit(db, ctx, `Removed trade “${row.name}”`);
  revalidatePath(PATH);
}
