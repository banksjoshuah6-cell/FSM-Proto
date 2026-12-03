// Runs the end-to-end suites against a throwaway production server.
//
//   npm run verify              build, then run the smoke test
//   npm run verify -- --no-build   reuse the existing build
//   npm run verify -- --keep       leave the server running afterwards
//
// Why not just `npm run dev` and `npm run test:e2e`? The built-in database is
// PGlite, which is single-process: pointing a second process at .data/pglite
// wedges it. This gives each run its own data directory and its own port, so it
// never touches the database you are developing against, and `next dev` can keep
// running the whole time (dev writes to .next/dev, build writes to .next).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const PORT = Number(args.find((a) => /^\d+$/.test(a)) ?? 3100);
const BASE = `http://localhost:${PORT}`;
const DATA_DIR = path.join(".data", `pglite-verify-${PORT}`);
const SUITES = ["scripts/smoke-test.mjs"];

const node = process.execPath;
// Next's JS entry point rather than the npx/next shim: Node on Windows refuses to
// spawn a .cmd without a shell, and going through a shell would mangle arguments.
const NEXT_BIN = path.join("node_modules", "next", "dist", "bin", "next");

function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

/**
 * Refuses to run when something already answers on the port.
 *
 * Without this check `next start` loses the bind, the suite happily talks to
 * whatever was already there, and a stale server reports failures for routes
 * that exist perfectly well in the build you just made. That is a genuinely
 * confusing hour to lose, so fail loudly instead.
 */
async function portIsFree() {
  try {
    await fetch(`${BASE}/login`, { redirect: "manual", signal: AbortSignal.timeout(2000) });
    return false;
  } catch {
    return true;
  }
}

async function waitForServer(server) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`server exited with code ${server.exitCode} before becoming ready`);
    try {
      const res = await fetch(`${BASE}/login`, { redirect: "manual" });
      if (res.status < 500) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server did not respond on ${BASE} within 120s`);
}

// Only one verify run at a time, whatever port it uses. `next build` rewrites
// .next in place, so building while an earlier verify server is still serving
// from it swaps the chunks out underneath that server and every page starts
// returning 500 — which looks exactly like an application bug and is not one.
const LOCK = path.join(".data", "verify.lock");
mkdirSync(".data", { recursive: true });
if (existsSync(LOCK)) {
  const holder = readFileSync(LOCK, "utf8").trim();
  console.error(
    `Another verify run is in progress (${holder}).\n` +
      "Wait for it to finish, or delete .data/verify.lock if it died.",
  );
  process.exit(1);
}
writeFileSync(LOCK, `pid ${process.pid}, started ${new Date().toISOString()}`);

let server;
let failures = 0;
try {
  if (!flag("no-build")) {
    console.log("› building");
    const code = await run(node, [NEXT_BIN, "build"]);
    if (code !== 0) process.exit(code);
  }

  if (!(await portIsFree())) {
    console.error(
      `Something is already serving ${BASE}.\n` +
        "`next start` would lose the bind and the suite would silently test that\n" +
        "server instead — which reports 404s for routes that are in your build.\n" +
        "Stop it, or pass a different port: npm run verify -- 3105",
    );
    process.exit(1);
  }

  // A fresh database every run, so migrations are exercised from 0000 upwards.
  rmSync(DATA_DIR, { recursive: true, force: true });

  console.log(`› starting a production server on ${PORT} with a fresh database`);
  server = spawn(node, [NEXT_BIN, "start", "-p", String(PORT)], {
    stdio: ["ignore", "pipe", "pipe"],
    // ALLOW_EMBEDDED_DB because this is a production build deliberately pointed
    // at a throwaway database; without it src/db/index.ts refuses to start.
    env: {
      ...process.env,
      PGLITE_DIR: DATA_DIR,
      ALLOW_SIGNUP: "true",
      ALLOW_EMBEDDED_DB: "true",
      NODE_ENV: "production",
    },
  });
  const serverLog = [];
  const capture = (chunk) => serverLog.push(chunk.toString());
  server.stdout.on("data", capture);
  server.stderr.on("data", capture);

  try {
    await waitForServer(server);
  } catch (e) {
    console.error(serverLog.join(""));
    throw e;
  }
  console.log(`› ready at ${BASE}\n`);

  for (const suite of SUITES) {
    console.log(`› ${suite}`);
    const code = await run(node, [suite, BASE]);
    if (code !== 0) failures++;
  }

  const crashes = serverLog.join("").match(/^\s*⨯.*$/gm);
  if (crashes?.length) {
    console.error(`\nServer reported ${crashes.length} errors:\n${[...new Set(crashes)].join("\n")}`);
    failures++;
  }
} finally {
  if (server && !flag("keep")) {
    server.kill();
    rmSync(DATA_DIR, { recursive: true, force: true });
  } else if (flag("keep")) {
    console.log(`\n› server left running at ${BASE} (data in ${DATA_DIR})`);
  }
  rmSync(LOCK, { force: true });
}

process.exit(failures ? 1 : 0);
