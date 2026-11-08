import type { Role } from "../../db/schema";

// Two independent axes decide what a role may do:
//
//   RANK    — how much it may change. A linear ladder, checked with can().
//   SURFACE — which app it may open at all: the office app, or the field app.
//
// They are independent on purpose. A technician outranks nobody, yet is the only
// role that records what happened on a visit, and the only role that cannot open
// the office app. A single ladder cannot express that: every attempt to squeeze
// "technician" onto it either hands them the viewer's financial pages or takes
// away their own. Keep the two checks separate and each one stays obvious.

const ROLE_RANK: Record<Role, number> = {
  technician: 0,
  viewer: 1,
  manager: 2,
  admin: 3,
  owner: 4,
};

/** Office = dispatch and the financial pages. Field = the technician PWA. */
export type Surface = "office" | "field";

const ROLE_SURFACES: Record<Role, readonly Surface[]> = {
  owner: ["office", "field"],
  admin: ["office", "field"],
  manager: ["office", "field"],
  // A viewer has read-only financial access and no reason to be in the field app.
  viewer: ["office"],
  // The only role locked out of the office app.
  technician: ["field"],
};

/** Highest first. The order roles are listed in Settings. */
export const ROLE_ORDER: readonly Role[] = ["owner", "admin", "manager", "viewer", "technician"];

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  manager: "Manager",
  viewer: "Viewer",
  technician: "Technician",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: "Everything, including billing settings and removing admins",
  admin: "Manage team, customers, technicians, price book, and imports",
  manager: "Dispatch work, approve quotes, pay invoices, log savings, edit assets",
  viewer: "Read-only access to the office app",
  technician: "The field app only: their own jobs, time, parts, photos, and sign-offs",
};

export function can(role: Role, minimum: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export function hasSurface(role: Role, surface: Surface): boolean {
  return ROLE_SURFACES[role].includes(surface);
}

/** Where this role belongs after signing in, or when it lands somewhere it may not be. */
export function landingFor(role: Role): string {
  // The board is the office's home: a contractor's day starts with who is
  // going where, not with a summary of it.
  return hasSurface(role, "office") ? "/dispatch" : "/field";
}
