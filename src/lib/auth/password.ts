import { compare, hash } from "bcryptjs";

const ROUNDS = 12;

// A valid hash of a random string, compared against when an email isn't found
// so a failed sign-in takes the same time whether or not the account exists.
const DECOY_HASH = "$2b$12$C6UzMDM.H6dfI/f/IKcEeO1wQyB4qlPqPGXw3Kx4hUZgR0/F8b4Wy";

export function hashPassword(password: string): Promise<string> {
  return hash(password, ROUNDS);
}

export async function verifyPassword(password: string, passwordHash: string | null): Promise<boolean> {
  const ok = await compare(password, passwordHash ?? DECOY_HASH);
  return passwordHash !== null && ok;
}
