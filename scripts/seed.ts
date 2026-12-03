// Creates a sample organization with a sign-in you can use right away.
//
//   npm run db:seed
//
// Stop `npm run dev` first when using the built-in local database: only one
// program can have it open at a time. (Signed-in admins can also use
// Settings → Load sample data, which doesn't need the app stopped.)
//
// The npm script runs this with --conditions=react-server, which is not
// decoration. The sample data reaches refreshSalesOrder, and every module in
// the query layer opens with `import "server-only"` — a package whose default
// export exists only to throw. Next resolves it through the react-server
// condition to an empty file; plain Node has no such condition and gets the
// throwing one. Asking for the condition is how a script says it is the
// server, rather than each of those modules having to drop a guard that is
// there for a reason.

import { and, asc, eq } from "drizzle-orm";
import { getDb, schema } from "../src/db";
import { hashPassword } from "../src/lib/auth/password";
import { seedDemoData } from "../src/lib/demo-data";
import { todayIso } from "../src/lib/domain/dates";

const EMAIL = process.env.SEED_EMAIL ?? "demo@brazely.local";
const PASSWORD = process.env.SEED_PASSWORD ?? "brazely-demo-2026";
// The sample roster is mostly technicians with no login, which is realistic for
// subcontractors. One of them gets an account so the field app can actually be
// opened and tried.
const TECH_EMAIL = process.env.SEED_TECH_EMAIL ?? "tech@brazely.local";
const TECH_PASSWORD = process.env.SEED_TECH_PASSWORD ?? "brazely-demo-2026";

async function main() {
  const db = await getDb();
  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, EMAIL)).limit(1);
  if (existing) {
    console.log(`${EMAIL} already exists; nothing to do.`);
    return;
  }

  const { orgId, userId } = await db.transaction(async (tx) => {
    const [org] = await tx.insert(schema.organizations).values({ name: "Riverside Restaurant Group (sample)" }).returning({ id: schema.organizations.id });
    const [user] = await tx
      .insert(schema.users)
      .values({ email: EMAIL, name: "Demo Owner", passwordHash: await hashPassword(PASSWORD) })
      .returning({ id: schema.users.id });
    await tx.insert(schema.memberships).values({ organizationId: org.id, userId: user.id, role: "owner" });
    return { orgId: org.id, userId: user.id };
  });
  await seedDemoData(db, orgId, userId, todayIso());

  // Give the first technician on the roster a login, and release today's work
  // to them, so the field app has something in it the moment you sign in.
  const [technician] = await db
    .select({ id: schema.technicians.id, displayName: schema.technicians.displayName })
    .from(schema.technicians)
    .where(eq(schema.technicians.organizationId, orgId))
    .orderBy(asc(schema.technicians.sortOrder))
    .limit(1);

  if (technician) {
    await db.transaction(async (tx) => {
      const [techUser] = await tx
        .insert(schema.users)
        .values({ email: TECH_EMAIL, name: technician.displayName, passwordHash: await hashPassword(TECH_PASSWORD) })
        .returning({ id: schema.users.id });
      await tx.insert(schema.memberships).values({ organizationId: orgId, userId: techUser.id, role: "technician" });
      await tx
        .update(schema.technicians)
        .set({ userId: techUser.id })
        .where(eq(schema.technicians.id, technician.id));
      // A visit only reaches the phone once dispatch releases it.
      await tx
        .update(schema.visits)
        .set({ status: "dispatched", dispatchedAt: new Date() })
        .where(
          and(
            eq(schema.visits.organizationId, orgId),
            eq(schema.visits.technicianId, technician.id),
            eq(schema.visits.status, "scheduled"),
          ),
        );
    });
  }

  console.log("Sample organization created.");
  console.log("");
  console.log("  Dispatch (the office app)");
  console.log(`    Sign in as: ${EMAIL}`);
  console.log(`    Password:   ${PASSWORD}`);
  console.log("");
  console.log(`  Field app at /field (as ${technician?.displayName ?? "a technician"})`);
  console.log(`    Sign in as: ${TECH_EMAIL}`);
  console.log(`    Password:   ${TECH_PASSWORD}`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
