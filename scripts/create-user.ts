// Creates a sign-in inside an existing organization.
//
//   npm run db:user -- --email jo@acme.test --password 'something long' --role manager --name "Jo Patel"
//
// This is how you hand out logins while public sign-up stays closed, which is
// what it should be in production: a stranger who finds /signup gets nowhere,
// and everybody you actually want in gets their own account from here.
//
// With more than one organization in the database, name which: --org takes an
// id or an exact name.
//
// Nothing is printed that should not be. The password is read from the
// argument, never echoed, and never written to the audit log — only the fact
// that the account was created.
//
// Stop `npm run dev` first when using the built-in local database: only one
// program can have it open at a time. (An admin can do the same thing in the
// app, in Settings -> Team, which does not need the app stopped.)

import { and, asc, eq } from "drizzle-orm";
import { getDb, schema, type Db } from "../src/db";
import { hashPassword } from "../src/lib/auth/password";

const ROLES = ["owner", "admin", "manager", "viewer", "technician"] as const;
type Role = (typeof ROLES)[number];

/** The shortest password the sign-up form accepts, so this cannot undercut it. */
const MIN_PASSWORD = 10;

interface Args {
  email: string;
  password: string;
  role: Role;
  name: string;
  org: string | null;
}

function usage(message: string): never {
  console.error(`${message}

  npm run db:user -- --email <address> --password <password> --role <role> [--name "Full Name"] [--org <id or name>]

  --role  one of ${ROLES.join(", ")}
          owner and admin can change settings; manager runs the board and
          can bill; viewer reads the office app; technician gets the field
          app only and nothing else.
  --name  defaults to the part of the address before the @.
  --org   only needed when the database holds more than one organization.`);
  process.exit(1);
}

function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) usage(`Unexpected argument "${arg}".`);
    // Split on the first = only, so a password containing one survives.
    const body = arg.slice(2);
    const split = body.indexOf("=");
    const name = split === -1 ? body : body.slice(0, split);
    const inline = split === -1 ? undefined : body.slice(split + 1);
    const value = inline ?? argv[++i];
    if (value === undefined) usage(`--${name} needs a value.`);
    flags.set(name, value);
  }

  const email = (flags.get("email") ?? "").trim().toLowerCase();
  const password = flags.get("password") ?? "";
  const role = flags.get("role") ?? "";

  if (!email) usage("--email is required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) usage(`"${email}" does not look like an email address.`);
  if (!password) usage("--password is required.");
  if (password.length < MIN_PASSWORD) usage(`--password needs at least ${MIN_PASSWORD} characters.`);
  if (!ROLES.includes(role as Role)) usage(`--role must be one of ${ROLES.join(", ")}.`);

  return {
    email,
    password,
    role: role as Role,
    name: (flags.get("name") ?? email.split("@")[0]).trim(),
    org: flags.get("org") ?? null,
  };
}

/**
 * Which organization the account goes into.
 *
 * Refuses to guess when there is a choice. Putting a prospect's login into the
 * wrong workspace means handing them somebody else's data, which is not a
 * mistake worth being convenient about.
 */
async function resolveOrg(db: Db, wanted: string | null): Promise<{ id: string; name: string }> {
  const orgs = await db
    .select({ id: schema.organizations.id, name: schema.organizations.name })
    .from(schema.organizations)
    .orderBy(asc(schema.organizations.name));

  if (orgs.length === 0) {
    console.error("There are no organizations yet. Run `npm run db:seed`, or sign up in the app, first.");
    process.exit(1);
  }

  if (wanted) {
    const match = orgs.find((o) => o.id === wanted || o.name === wanted);
    if (!match) {
      console.error(`No organization called "${wanted}". These exist:`);
      for (const o of orgs) console.error(`  ${o.id}  ${o.name}`);
      process.exit(1);
    }
    return match;
  }

  if (orgs.length > 1) {
    console.error("More than one organization, so --org is required. These exist:");
    for (const o of orgs) console.error(`  ${o.id}  ${o.name}`);
    process.exit(1);
  }

  return orgs[0];
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const db = await getDb();
  const org = await resolveOrg(db, args.org);
  const passwordHash = await hashPassword(args.password);

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: schema.users.id, name: schema.users.name })
      .from(schema.users)
      .where(eq(schema.users.email, args.email))
      .limit(1);

    // An account is a person, and one person can work for two contractors, so
    // the user row is global and the role lives on the membership. Reusing an
    // existing account is therefore the right thing when the address is
    // already known, not an error.
    const userId =
      existing?.id ??
      (
        await tx
          .insert(schema.users)
          .values({ email: args.email, name: args.name, passwordHash })
          .returning({ id: schema.users.id })
      )[0].id;

    if (existing) {
      // The password was given, so it was meant: set it. Said out loud below
      // rather than done quietly, because resetting somebody's sign-in is not
      // what you expect from a command that creates one.
      await tx.update(schema.users).set({ passwordHash }).where(eq(schema.users.id, userId));
    }

    const [membership] = await tx
      .select({ id: schema.memberships.id, role: schema.memberships.role })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.organizationId, org.id), eq(schema.memberships.userId, userId)))
      .limit(1);

    if (membership) {
      if (membership.role !== args.role) {
        await tx.update(schema.memberships).set({ role: args.role }).where(eq(schema.memberships.id, membership.id));
      }
    } else {
      await tx.insert(schema.memberships).values({ organizationId: org.id, userId, role: args.role });
    }

    await tx.insert(schema.auditLog).values({
      organizationId: org.id,
      userId: null,
      action: existing
        ? `Set ${args.email} to ${args.role} and reset their password (command line)`
        : `Created ${args.email} as ${args.role} (command line)`,
      entityType: "users",
      entityId: userId,
    });

    return { existed: Boolean(existing), hadMembership: Boolean(membership), previousRole: membership?.role ?? null };
  });

  console.log("");
  if (!result.existed) {
    console.log(`Created ${args.email} as ${args.role} in ${org.name}.`);
  } else if (!result.hadMembership) {
    console.log(`${args.email} already had an account. Added them to ${org.name} as ${args.role}, and reset their password.`);
  } else if (result.previousRole !== args.role) {
    console.log(`${args.email} was already in ${org.name} as ${result.previousRole}. Changed to ${args.role}, and reset their password.`);
  } else {
    console.log(`${args.email} was already in ${org.name} as ${args.role}. Password reset.`);
  }

  if (args.role === "technician") {
    console.log("");
    console.log("Technicians get the field app at /field and nothing else. For the jobs to");
    console.log("reach them, link this account to a name on the roster in Settings -> Technicians.");
  }

  console.log("");
  console.log(`They sign in at /login with ${args.email} and the password you passed.`);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
