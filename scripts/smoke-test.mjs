// End-to-end smoke test: drives the running app in Chrome the way a new
// customer would and reports anything that breaks.
//
//   npm run dev            (in one terminal)
//   node scripts/smoke-test.mjs [http://localhost:3000] [screenshot-folder]
//
// Creates a new throwaway company each run, so it's safe against a dev database.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.argv[2] ?? "http://localhost:3000";
const SHOTS = process.argv[3] ?? path.join(process.cwd(), ".data", "smoke");
mkdirSync(SHOTS, { recursive: true });

const run = Date.now().toString(36);
let quoteUrl = "";
let invoiceUrl = "";
let fieldJobUrl = "";
let standaloneQuoteUrl = "";
const owner = { email: `owner-${run}@example.com`, password: "smoke-test-pass-1" };
const results = [];
const problems = [];

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
page.setDefaultTimeout(90_000);
page.on("dialog", (d) => d.accept());
page.on("pageerror", (e) => problems.push(`page error on ${page.url()}: ${e.message}`));
page.on("console", (m) => {
  // 404s are expected where the test checks that a viewer is shown "Not found".
  if (m.type() === "error" && !/favicon|Download the React DevTools|status of 404/.test(m.text())) problems.push(`console error on ${page.url()}: ${m.text()}`);
});
page.on("response", (r) => {
  if (r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.url()}`);
});

// Each step reports as it finishes rather than at the end, so a hang is visible
// while the run is still going and shows which check it is stuck on.
async function step(name, fn) {
  const started = Date.now();
  let line;
  try {
    await fn();
    const crash = await page.getByText("Something went wrong").count();
    if (crash) throw new Error("error page shown");
    line = `PASS ${name}`;
  } catch (e) {
    line = `FAIL ${name}: ${e.message.split("\n")[0]}`;
    await page.screenshot({ path: path.join(SHOTS, `fail-${results.length + 1}.png`), fullPage: true }).catch(() => {});
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  results.push(line);
  console.log(seconds >= 5 ? `${line} (${seconds}s)` : line);
}
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
const expectText = async (text) => {
  await page.getByText(text, { exact: false }).first().waitFor({ state: "visible" });
};
const visible = (locator) => locator.filter({ visible: true }).first();

/** Posts one mutation to the sync API as whoever the page is signed in as. */
async function syncOne(mutation, request = page.request) {
  const res = await request.post(`${BASE}/api/field/sync`, {
    data: {
      deviceId: "smoke-device",
      mutations: [
        {
          id: crypto.randomUUID(),
          seq: 1,
          clientTimestamp: new Date().toISOString(),
          deviceId: "smoke-device",
          ...mutation,
        },
      ],
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: the caller decides whether that is a failure.
  }
  return { status: res.status(), body, text };
}

/**
 * Several checks sign in as a viewer or a technician, so later owner-only steps
 * have to take the session back. Dropping the cookie rather than clicking Sign
 * out: the technician app has no sign-out button on every page, and /login
 * bounces anyone already signed in.
 */
async function signInAsOwner() {
  await context.clearCookies();
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Work email").fill(owner.email);
  await page.getByLabel("Password").fill(owner.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/dispatch/);
}

// First, before anything has signed in. A platform's health checker sends no
// cookie, so the one thing that must be true of this endpoint is that it
// answers an anonymous caller — and the one thing that must not be true is that
// it tells that caller anything about the server.
await step("health check reports the database is up, with no session", async () => {
  const res = await page.request.get(`${BASE}/api/health`);
  if (res.status() !== 200) throw new Error(`expected 200, got ${res.status()}`);
  const body = await res.json();
  if (body.status !== "ok" || body.database !== "ok") throw new Error(`unexpected body ${JSON.stringify(body)}`);
  if (typeof body.ms !== "number") throw new Error("no timing reported");
  const leaks = JSON.stringify(body).match(/postgres|password|pglite|\.data|@/i);
  if (leaks) throw new Error(`public response leaks "${leaks[0]}"`);
});

await step("signed-out visitors are sent to sign-in", async () => {
  await page.goto(`${BASE}/dispatch`);
  await page.waitForURL(/\/login\?next=%2Fdispatch/);
});

await step("sign up creates a workspace", async () => {
  await page.goto(`${BASE}/signup`);
  await page.getByLabel("Company name").fill(`Smoke Test Co ${run}`);
  await page.getByLabel("Your name").fill("Sam Owner");
  await page.getByLabel("Work email").fill(owner.email);
  await page.getByLabel("Password").fill(owner.password);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(/\/dispatch/);
  await expectText("Dispatch");
});

await step("load sample data", async () => {
  await page.goto(`${BASE}/settings`);
  await page.getByRole("button", { name: "Load sample data" }).click();
  await page.waitForURL(/\/dispatch/);
  await expectText("Dispatch");
});

for (const p of ["/dispatch", "/dispatch?view=week", "/customers", "/work-orders", "/settings/technicians", "/assets", "/sales-orders", "/deficiencies", "/price-book", "/import", "/settings", "/audit-log"]) {
  await step(`page loads: ${p}`, async () => {
    const res = await page.goto(`${BASE}${p}`);
    if (!res || res.status() >= 400) throw new Error(`status ${res?.status()}`);
    await page.locator("h1").first().waitFor();
  });
}
await shot("capital");

let assetUrl = "";
await step("add an asset with a new location", async () => {
  await page.goto(`${BASE}/assets/new`);
  await page.getByLabel("Asset name").fill("Test Fryer");
  await page.getByLabel("Category").selectOption("Cooking");
  await page.getByLabel("New location (optional)").fill("Test Kitchen – Austin, TX");
  await page.getByLabel("Install date").fill("2024-05-01");
  await page.getByLabel("Replacement cost, low ($)").fill("3,000");
  await page.getByLabel("Replacement cost, high ($)").fill("4000");
  await page.getByRole("button", { name: "Save asset" }).click();
  await page.waitForURL(/\/assets\/[0-9a-f-]{36}$/);
  assetUrl = page.url();
  await expectText("Test Kitchen – Austin, TX");
});

await step("asset form rejects bad input with a message", async () => {
  await page.goto(`${BASE}/assets/new`);
  await page.getByLabel("Asset name").fill("Bad Asset");
  await page.getByLabel("Replacement cost, low ($)").fill("5000");
  await page.getByLabel("Replacement cost, high ($)").fill("100");
  await page.getByRole("button", { name: "Save asset" }).click();
  await expectText("Low estimate can't be more than the high estimate.");
});

await step("add warranty coverage", async () => {
  await page.goto(assetUrl);
  await page.getByLabel("Component").fill("Parts & Labor");
  await page.getByLabel("Expires").fill("2027-05-01");
  await page.getByRole("button", { name: "Add coverage" }).click();
  await expectText("Parts & Labor coverage added.");
});

await step("add a price book entry", async () => {
  await page.goto(`${BASE}/price-book`);
  await page.getByLabel("Part or service").fill("Fryer thermostat");
  await page.getByLabel("From ($)").fill("90");
  await page.getByLabel("To ($)").fill("140");
  await page.getByRole("button", { name: "Add to price book" }).click();
  await expectText("Added “Fryer thermostat”");
});

await step("import assets from CSV, reporting a bad row", async () => {
  const csv = path.join(SHOTS, "assets.csv");
  writeFileSync(
    csv,
    [
      "Asset Name,Category,Location,Install Date,Replacement Cost,Asset Tag,Warranty Expiration",
      `Imported Cooler,walk-in cooler,Imported Site,3/14/2020,"$8,500",IMP-${run}-1,3/14/2027`,
      `Imported Oven,oven,Imported Site,not a date,4000,IMP-${run}-2,`,
    ].join("\n"),
  );
  await page.goto(`${BASE}/import`);
  await page.getByLabel("What are you importing?").selectOption("assets");
  await page.getByLabel("File (.csv or .xlsx)").setInputFiles(csv);
  await page.getByRole("button", { name: "Import" }).click();
  await expectText("1 added, 0 updated, 1 skipped");
  await expectText("install_date isn't a date");
});

await step("template download works", async () => {
  const res = await page.request.get(`${BASE}/import/template/assets`);
  const body = await res.text();
  if (!res.ok() || !body.startsWith("name,category,location")) throw new Error(`got ${res.status()}: ${body.slice(0, 60)}`);
});

await step("asset CSV export works", async () => {
  const res = await page.request.get(`${BASE}/assets/export`);
  const body = await res.text();
  if (!res.ok() || !body.includes("Walk-in Freezer Unit")) throw new Error(`got ${res.status()}`);
});

// --- Customers --------------------------------------------------------------

async function addCustomer(name) {
  await page.goto(`${BASE}/customers/new`);
  await page.getByLabel("Customer name").fill(name);
  await page.getByRole("button", { name: "Add customer" }).click();
  await page.waitForURL(/\/customers\/[0-9a-f-]{36}$/);
  return page.url();
}

async function addSite(customerUrl, siteName) {
  await page.goto(customerUrl);
  await page.getByLabel("Site name").fill(siteName);
  await page.getByRole("button", { name: "Add site" }).click();
}

await step("add a customer", async () => {
  const url = await addCustomer(`Riverside Restaurant Group ${run}`);
  await expectText(`Riverside Restaurant Group ${run}`);
  await expectText("Active");
  if (!url.includes("/customers/")) throw new Error("not on the customer page");
});

await step("two customers can each have a site with the same name", async () => {
  // This is the whole reason the (organization_id, name) index on locations was
  // replaced: site names are only unique within one customer.
  const first = await addCustomer(`Northside Diners ${run}`);
  await addSite(first, "Main Street");
  await expectText("Main Street added.");
  const second = await addCustomer(`Southside Cafes ${run}`);
  await addSite(second, "Main Street");
  await expectText("Main Street added.");
  await page.goto(second);
  await expectText("Main Street");
  await shot("customer-detail");
});

await step("the same site name twice for one customer is refused", async () => {
  const url = await addCustomer(`Duplicate Site Co ${run}`);
  await addSite(url, "Depot");
  await expectText("Depot added.");
  await addSite(url, "Depot");
  await expectText("is already a site for");
});

await step("a duplicate customer name is refused", async () => {
  await page.goto(`${BASE}/customers/new`);
  await page.getByLabel("Customer name").fill(`Northside Diners ${run}`);
  await page.getByRole("button", { name: "Add customer" }).click();
  await expectText("is already a customer");
});

await step("customers list counts sites and equipment", async () => {
  await page.goto(`${BASE}/customers`);
  await expectText(`Northside Diners ${run}`);
  // The sample data's five locations belong to no customer, so the in-house note shows.
  await expectText("to no customer");
  await shot("customers");
});

await step("an in-house site can be moved under a customer, keeping its assets", async () => {
  const url = await addCustomer(`Claims A Site ${run}`);
  await page.goto(url);
  const moving = (await page.locator('select[name="locationId"] option').first().textContent()).trim();
  await page.getByRole("button", { name: "Move here" }).click();
  // The moved site now appears under Sites, still carrying its equipment count.
  await page.getByRole("link", { name: /asset/ }).first().waitFor({ state: "visible" });
  await expectText(moving);
});

await step("the asset site picker labels sites with their customer", async () => {
  await page.goto(`${BASE}/assets/new`);
  const options = await page.locator("#locationId option").allTextContents();
  if (!options.some((o) => o.includes(" — "))) throw new Error(`no customer-labelled site in: ${options.join(" / ")}`);
});

await step("archiving a customer hides it from the active list", async () => {
  const url = await addCustomer(`Archive Me ${run}`);
  await addSite(url, `Archived Site ${run}`);
  await page.goto(url);
  await page.getByRole("button", { name: "Archive" }).click();
  await expectText("Archived");
  await page.goto(`${BASE}/customers`);
  if (await page.getByRole("link", { name: `Archive Me ${run}` }).count()) throw new Error("archived customer still listed");
  await page.goto(`${BASE}/customers?archived=1`);
  await expectText(`Archive Me ${run}`);
});

await step("an archived customer's sites leave the work order picker", async () => {
  // A site you can no longer bill must not be bookable by accident.
  await page.goto(`${BASE}/work-orders/new`);
  const options = await page.locator("#locationId option").allTextContents();
  if (options.some((o) => o.includes(`Archived Site ${run}`))) throw new Error("an archived customer's site is still offered");
});

let viewerPassword = "";
await step("add a view-only teammate", async () => {
  await page.goto(`${BASE}/settings`);
  await page.getByLabel("Name", { exact: true }).fill("Val Viewer");
  await page.getByLabel("Work email").fill(`viewer-${run}@example.com`);
  await page.getByLabel("Role", { exact: true }).last().selectOption("viewer");
  await page.getByRole("button", { name: "Add teammate" }).click();
  await expectText("temporary password");
  const text = await page.getByText("temporary password").first().textContent();
  viewerPassword = text.match(/temporary password (\S+)\./)[1];
});

await step("sign out", async () => {
  await visible(page.getByRole("button", { name: "Sign out" })).click();
  await page.waitForURL(/\/login/);
});

await step("a crafted sign-in link cannot bounce someone off the site", async () => {
  // Browsers read "/\\evil.com" as "//evil.com". After signing in the person
  // must land on the dashboard, never on another origin.
  await page.goto(`${BASE}/login?next=${encodeURIComponent("/\\evil.com")}`);
  await page.getByLabel("Work email").fill(owner.email);
  await page.getByLabel("Password").fill(owner.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.origin === new URL(BASE).origin && url.pathname === "/dispatch", { timeout: 20_000 });
  await visible(page.getByRole("button", { name: "Sign out" })).click();
  await page.waitForURL(/\/login/);
});

await step("wrong password is rejected", async () => {
  await page.getByLabel("Work email").fill(`viewer-${run}@example.com`);
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expectText("Email or password is incorrect.");
});

await step("viewer can sign in but not edit", async () => {
  await page.getByLabel("Password").fill(viewerPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/dispatch/);
  await page.goto(`${BASE}/work-orders`);
  if (await page.getByRole("link", { name: "New work order" }).count()) throw new Error("viewer sees New work order");
  await page.goto(`${BASE}/assets/new`);
  await expectText("Not found");
  await page.goto(`${BASE}/import`);
  await expectText("Not found");
});

await step("a viewer's comment stays in the office whatever audience they picked", async () => {
  // Anyone may talk to the office; deciding the customer reads it is a
  // manager's call, and posting straight to "customer" must not skip that.
  await page.goto(`${BASE}/work-orders`);
  await page.getByRole("link", { name: /^WO-/ }).first().click();
  await page.waitForURL(/\/work-orders\/[0-9a-f-]{36}/);
  await page.getByLabel("Comment", { exact: true }).fill("Viewer here: can the customer see this?");
  await page.locator("#comment-visibility").selectOption("customer");
  await page.getByRole("button", { name: "Post comment" }).click();
  await expectText("Only a manager can share");
  await expectText("Viewer here: can the customer see this?");
  // The chip on the comment says office-only, not customer.
  const entry = page.locator("li", { hasText: "Viewer here: can the customer see this?" }).first();
  if (await entry.getByText("Customer can see").count()) throw new Error("a viewer published a customer-visible comment");
});

// --- Trades and technicians -------------------------------------------------

// The sample data already defines Refrigeration, HVAC, Cooking and Plumbing, so
// this adds one of its own rather than colliding with them.
const tradeName = `Glasswash ${run}`;

await step("add a trade", async () => {
  // The viewer checks above left someone read-only signed in, and this page is
  // admin-only.
  await signInAsOwner();
  await page.goto(`${BASE}/settings/technicians`);
  await expectText("Refrigeration");
  await page.getByLabel("Trade", { exact: true }).fill(tradeName);
  await page.getByLabel("Code", { exact: true }).fill("GLS");
  await page.getByRole("button", { name: "Add trade" }).click();
  await expectText(`${tradeName} added.`);
});

await step("a duplicate trade is refused", async () => {
  await page.getByLabel("Trade", { exact: true }).fill(tradeName);
  await page.getByRole("button", { name: "Add trade" }).click();
  await expectText("is already a trade");
});

await step("add a technician with trades and a shift", async () => {
  await page.goto(`${BASE}/settings/technicians?add=1`);
  await page.getByLabel("Name on the board").fill("Zed Tester");
  await page.getByLabel("Phone").fill("512-555-0101");
  await page.getByLabel("Shift starts").fill("06:00");
  await page.getByLabel("Shift ends").fill("16:00");
  await page.getByLabel("Bookable hours a day").fill("8");
  await page.getByRole("checkbox", { name: /Refrigeration/ }).check();
  await page.getByRole("button", { name: "Add technician" }).click();
  await expectText("Zed Tester saved.");
  await page.goto(`${BASE}/settings/technicians`);
  await expectText("6:00 AM – 4:00 PM");
  await expectText("REF · Journeyman");
  await expectText("No account");
  await shot("technicians");
});

await step("a shift that ends before it starts is refused", async () => {
  await page.goto(`${BASE}/settings/technicians?add=1`);
  await page.getByLabel("Name on the board").fill("Backwards Shift");
  await page.getByLabel("Shift starts").fill("16:00");
  await page.getByLabel("Shift ends").fill("06:00");
  await page.getByLabel("Bookable hours a day").fill("8");
  await page.getByRole("button", { name: "Add technician" }).click();
  await expectText("has to end after it starts");
});

await step("bookable hours longer than the shift is refused", async () => {
  await page.goto(`${BASE}/settings/technicians?add=1`);
  await page.getByLabel("Name on the board").fill("Too Many Hours");
  await page.getByLabel("Shift starts").fill("09:00");
  await page.getByLabel("Shift ends").fill("13:00");
  await page.getByLabel("Bookable hours a day").fill("8");
  await page.getByRole("button", { name: "Add technician" }).click();
  await expectText("cannot exceed the length of the shift");
});

await step("a technician can be deactivated and reactivated", async () => {
  await page.goto(`${BASE}/settings/technicians`);
  const row = () => page.locator("tr", { hasText: "Zed Tester" }).first();
  await row().getByRole("button", { name: "Deactivate" }).click();
  await expectText("Not scheduled");
  await row().getByRole("button", { name: "Activate" }).click();
  // Wait for the button to flip back rather than counting straight away: the
  // form posts and revalidates, and count() does not wait for anything.
  await row().getByRole("button", { name: "Deactivate" }).waitFor({ state: "visible" });
  // Scoped to this row: the sample roster deliberately contains an inactive
  // technician of its own, so a page-wide count would always be non-zero.
  if (await row().getByText("Not scheduled").count()) throw new Error("still inactive after reactivating");
});

// --- Work orders and the schedule board -------------------------------------

let workOrderUrl = "";
let workOrderNumber = "";
/** The visit deliberately scheduled for tomorrow, which must stay off the phone. */
let tomorrowVisitId = "";
let stretchedMinutes = 0;
let techWorkOrderNumber = "";

/**
 * The board carries the sample data's jobs too, so every assertion below finds
 * its own card by work order number rather than by position. The number is in
 * each card's title attribute.
 */
const ourCard = () => page.locator(`[data-visit][title*="${workOrderNumber}"]`).first();

await step("open a work order, which allocates the next number in sequence", async () => {
  // Read where the counter is before creating anything, so this proves the
  // number really is allocated in sequence rather than guessing at WO-1001.
  await page.goto(`${BASE}/work-orders?show=all`);
  const existing = (await page.locator("tbody a.link").allTextContents())
    .map((t) => Number(t.replace("WO-", "")))
    .filter(Number.isFinite);
  const expected = `WO-${(existing.length ? Math.max(...existing) : 1000) + 1}`;

  await page.goto(`${BASE}/work-orders/new`);
  await page.getByLabel("What needs doing").fill("Walk-in cooler not holding temperature");
  await page.getByLabel("Site").selectOption({ index: 1 });
  await page.getByLabel("Priority").selectOption("urgent");
  await page.getByLabel("What the customer reported").fill("Running warm since Friday.");
  await page.getByRole("button", { name: "Open work order" }).click();
  await page.waitForURL(/\/work-orders\/[0-9a-f-]{36}$/);
  workOrderUrl = page.url();
  const heading = await page.locator("h1").first().textContent();
  workOrderNumber = heading.match(/WO-\d+/)[0];
  if (workOrderNumber !== expected) throw new Error(`expected ${expected}, got ${workOrderNumber}`);
  await expectText("Waiting in the dispatch backlog");
  await shot("work-order");
});

await step("the new work order's visit is in the dispatch backlog", async () => {
  await page.goto(`${BASE}/dispatch`);
  await page.locator(`a[href*="visit="]`).filter({ hasText: workOrderNumber }).first().waitFor({ state: "visible" });
  await shot("dispatch-day");
});

await step("schedule the visit onto the board from the drawer", async () => {
  // The drawer form, not a simulated drag: this is the assertion that matters,
  // and it is also the path that works with JavaScript switched off.
  await page.goto(`${BASE}/dispatch`);
  await page.locator(`a[href*="visit="]`).filter({ hasText: workOrderNumber }).first().click();
  await page.waitForURL(/visit=/);
  await page.locator("#drawer-tech").selectOption({ label: "Zed Tester" });
  await page.locator("#drawer-time").fill("09:00");
  await page.locator("#drawer-hours").fill("2");
  await page.getByRole("button", { name: "Schedule job" }).click();
  await page.waitForURL(/\/dispatch/);
  await page.goto(`${BASE}/dispatch`);
  await ourCard().waitFor({ state: "visible" });
  if ((await ourCard().getAttribute("data-start-minute")) !== "540") throw new Error("card is not at 9:00");
  // It has left the backlog rail.
  const stillQueued = await page.locator(`a[href*="visit="]`).filter({ hasText: workOrderNumber }).count();
  if (stillQueued) throw new Error("the visit is still in the backlog");
});

await step("the board card sits in the technician's own row", async () => {
  const tech = await ourCard().evaluate((el) => el.closest("[data-zone]").getAttribute("data-tech"));
  const rowName = await page.evaluate((id) => {
    const zone = document.querySelector(`[data-zone][data-tech="${id}"]`);
    return zone?.previousElementSibling?.textContent ?? "";
  }, tech);
  if (!rowName.includes("Zed Tester")) throw new Error(`card is in ${rowName || "an unknown"} row, not Zed Tester's`);
});

await step("nudging a card with the arrow keys moves it 30 minutes", async () => {
  await page.goto(`${BASE}/dispatch`);
  await ourCard().focus();
  await ourCard().press("ArrowRight");
  await page.locator(`[data-visit][title*="${workOrderNumber}"][data-start-minute="555"]`).first().waitFor({ state: "visible" });
  await ourCard().press("ArrowRight");
  await page.locator(`[data-visit][title*="${workOrderNumber}"][data-start-minute="570"]`).first().waitFor({ state: "visible" });
});

await step("dragging a card with real pointer events moves it", async () => {
  // One drag, as a regression canary for the pointer handler: the threshold
  // needs more than one intermediate move to promote a press into a drag.
  await page.goto(`${BASE}/dispatch`);
  const box = await ourCard().boundingBox();
  const before = await ourCard().getAttribute("data-start-minute");
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(
    ({ number, was }) => {
      const el = document.querySelector(`[data-visit][title*="${number}"]`);
      return el && el.getAttribute("data-start-minute") !== was;
    },
    { number: workOrderNumber, was: before },
    { timeout: 20_000 },
  );
});

/** The scheduled window on our card, straight off the board. */
async function cardWindow() {
  return ourCard().evaluate((el) => ({
    start: Number(el.getAttribute("data-start-minute")),
    duration: Number(el.getAttribute("data-duration-minutes")),
  }));
}

/** Drags one edge of our card by a number of pixels. */
async function stretch(edge, byPx) {
  const box = await ourCard().boundingBox();
  // Aimed at the middle of the handle. The card clips its own children and
  // its left edge is a 4px status border, so the handle starts just inside it.
  const x = edge === "end" ? box.x + box.width - 6 : box.x + 9;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Two intermediate moves: the first has to clear the 4px threshold that
  // keeps a tap a tap.
  await page.mouse.move(x + byPx / 2, y, { steps: 4 });
  await page.mouse.move(x + byPx, y, { steps: 4 });
  await page.mouse.up();
}

await step("stretching a card's right edge books more time on the job", async () => {
  await page.goto(`${BASE}/dispatch`);
  await ourCard().waitFor({ state: "visible" });
  const before = await cardWindow();
  // 1.6px per minute, so 80px is about 50 minutes, snapped to the quarter hour.
  await stretch("end", 80);
  await page.waitForFunction(
    ({ number, was }) => {
      const el = document.querySelector(`[data-visit][title*="${number}"]`);
      return el && Number(el.getAttribute("data-duration-minutes")) !== was;
    },
    { number: workOrderNumber, was: before.duration },
    { timeout: 30_000 },
  );
  const after = await cardWindow();
  if (after.duration <= before.duration) throw new Error(`duration went ${before.duration} → ${after.duration}`);
  if (after.start !== before.start) throw new Error("stretching the right edge moved the start time");
  stretchedMinutes = after.duration;
});

await step("the stretched time is the time booked against the work order", async () => {
  // The point of stretching: it edits the job, not just the picture. The
  // drawer's own Hours field is where the office would otherwise type it.
  await ourCard().click();
  await page.waitForURL(/visit=/);
  const hours = await page.locator("#drawer-hours").inputValue();
  if (Number(hours) !== stretchedMinutes / 60) {
    throw new Error(`the board says ${stretchedMinutes} minutes, the job says ${hours} hours`);
  }
  await shot("dispatch-stretched");
});

await step("stretching the left edge moves the start and leaves the end alone", async () => {
  await page.goto(`${BASE}/dispatch`);
  await ourCard().waitFor({ state: "visible" });
  const before = await cardWindow();
  await stretch("start", -48);
  await page.waitForFunction(
    ({ number, was }) => {
      const el = document.querySelector(`[data-visit][title*="${number}"]`);
      return el && Number(el.getAttribute("data-start-minute")) !== was;
    },
    { number: workOrderNumber, was: before.start },
    { timeout: 30_000 },
  );
  const after = await cardWindow();
  if (after.start >= before.start) throw new Error(`start went ${before.start} → ${after.start}`);
  // The end of the job is what has to stay put.
  if (after.start + after.duration !== before.start + before.duration) {
    throw new Error(`the end moved: ${before.start + before.duration} → ${after.start + after.duration}`);
  }
});

await step("a second visit can be added and double-booked, and the row reports it", async () => {
  await page.goto(workOrderUrl);
  await page.getByLabel("Expected hours").fill("2");
  await page.getByRole("button", { name: "Add visit" }).click();
  await expectText("Visit 2 added to the backlog");

  await page.goto(`${BASE}/dispatch`);
  // Deliberately land it on top of the first visit, wherever the earlier drag
  // and keyboard steps left that one — reading the drawer's default start would
  // book a free slot instead and prove nothing.
  const firstStart = Number(await ourCard().getAttribute("data-start-minute"));
  const tech = await ourCard().evaluate((el) => el.closest("[data-zone]").getAttribute("data-tech"));
  const clash = `${String(Math.floor(firstStart / 60)).padStart(2, "0")}:${String(firstStart % 60).padStart(2, "0")}`;
  await page.locator(`a[href*="visit="]`).filter({ hasText: workOrderNumber }).first().click();
  await page.waitForURL(/visit=/);
  await page.locator("#drawer-tech").selectOption({ label: "Zed Tester" });
  await page.locator("#drawer-time").fill(clash);
  await page.getByRole("button", { name: "Schedule job" }).click();
  await page.waitForURL(/\/dispatch/);
  await page.goto(`${BASE}/dispatch`);
  // Overlaps are allowed on purpose, and stack into lanes rather than hiding.
  const lanes = await page.locator(`[data-zone][data-tech="${tech}"]`).first().getAttribute("data-lanes");
  if (Number(lanes) < 2) throw new Error(`expected the row to stack 2 lanes, got ${lanes}`);
  await expectText("overlap");
  await shot("dispatch-overlap");
});

await step("the dispatch board is a dark ops console", async () => {
  // A theme that silently stops applying passes every other check in this
  // suite, so this asserts the computed colour rather than the attribute: it
  // proves the token override actually reaches the utilities on a real card.
  await page.goto(BASE + "/dispatch");
  await ourCard().waitFor({ state: "visible" });
  const luminance = (rgb) => {
    const [r, g, b] = (rgb.match(/\d+(\.\d+)?/g) ?? []).map(Number).map((c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const board = await page.locator("[data-board]").evaluate((el) => ({
    theme: el.getAttribute("data-theme"),
    bg: getComputedStyle(el).backgroundColor,
  }));
  if (board.theme !== "dark") throw new Error("the board is not set to the dark theme");
  if (luminance(board.bg) > 0.1) throw new Error("the board background is " + board.bg + ", which is not dark");

  // Every painted surface inside the board, not just the page behind it. A
  // literal `bg-white` left anywhere in here does not follow the token
  // override and shows up as a white slab with invisible text on it, which is
  // exactly what happened to the backlog rail and the time axis.
  //
  // The test is "near-white or pale grey", not "bright": the board is supposed
  // to have vivid phosphor buttons and status dots on it. A stray light-theme
  // surface always has every channel high, and none of the brand colours do.
  const leaked = await page.evaluate(() => {
    const offenders = [];
    for (const el of document.querySelectorAll("[data-board] *")) {
      const bg = getComputedStyle(el).backgroundColor;
      // Transparent elements inherit whatever is behind them, which is fine.
      if (!bg || bg === "transparent" || bg.endsWith(", 0)")) continue;
      const [r, g, b] = (bg.match(/\d+(\.\d+)?/g) ?? []).map(Number);
      if (Math.min(r, g, b) > 225) offenders.push((el.className || el.tagName).toString().slice(0, 60) + " → " + bg);
    }
    return [...new Set(offenders)].slice(0, 5);
  });
  if (leaked.length) throw new Error("light surfaces on the dark board: " + leaked.join(" | "));
});

await step("a dispatcher can put the board back to light, and it sticks", async () => {
  await page.getByRole("button", { name: "Light board" }).click();
  await page.waitForFunction(() => document.querySelector("[data-board]").getAttribute("data-theme") === "light");
  await page.reload();
  await page.locator("[data-board][data-theme=\"light\"]").waitFor({ state: "attached", timeout: 30_000 });
  // Back to dark for the screenshots and the steps that follow.
  await page.getByRole("button", { name: "Dark board" }).click();
  await page.waitForFunction(() => document.querySelector("[data-board]").getAttribute("data-theme") === "dark");
  await shot("dispatch-dark");
});

await step("the week view shows seven days with load bars", async () => {
  await page.goto(`${BASE}/dispatch?view=week`);
  const cells = await page.locator('[data-zone][data-reads-time="false"]').count();
  if (cells % 7 !== 0 || cells === 0) throw new Error(`expected a multiple of 7 day cells, got ${cells}`);
  await shot("dispatch-week");
});

await step("a visit can be sent to the technician and recalled", async () => {
  await page.goto(`${BASE}/dispatch`);
  await ourCard().click();
  await page.waitForURL(/visit=/);
  await page.getByRole("button", { name: "Send to technician" }).click();
  await expectText("Dispatched");
  await page.getByRole("button", { name: "Recall" }).click();
  await expectText("Scheduled");
});

await step("a visit can be sent back to the backlog", async () => {
  await page.getByRole("button", { name: "Back to backlog" }).click();
  await page.goto(`${BASE}/dispatch`);
  await page.locator(`a[href*="visit="]`).filter({ hasText: workOrderNumber }).first().waitFor({ state: "visible" });
});

await step("the work order rolls its status up from its visits", async () => {
  await page.goto(workOrderUrl);
  // One visit scheduled, one back in the backlog: the work order is Scheduled.
  await expectText("Scheduled");
});

// --- Field Service Management ---------------------------------------------
// A technician may only ever see the field app. These checks cover the two
// Route Handlers as well, because handlers never run the (app) layout and so
// are not protected by the one gate that covers every page.

let techPassword = "";
await step("add a technician teammate", async () => {
  await signInAsOwner();
  await page.goto(`${BASE}/settings`);
  await page.getByLabel("Name", { exact: true }).fill("Tess Tech");
  await page.getByLabel("Work email").fill(`tech-${run}@example.com`);
  await page.getByLabel("Role", { exact: true }).last().selectOption("technician");
  await page.getByRole("button", { name: "Add teammate" }).click();
  await expectText("temporary password");
  const text = await page.getByText("temporary password").first().textContent();
  techPassword = text.match(/temporary password (\S+)\./)[1];
});

await step("link the technician profile to that account", async () => {
  // The field app finds a technician by the signed-in user, so this link is what
  // turns a schedulable name on the board into someone who can use the app.
  await page.goto(`${BASE}/settings/technicians`);
  await page.locator("tr", { hasText: "Zed Tester" }).first().getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Signs in as").selectOption({ label: `Tess Tech (tech-${run}@example.com)` });
  await page.getByRole("button", { name: "Save technician" }).click();
  await expectText("Zed Tester saved.");
  await page.goto(`${BASE}/settings/technicians`);
  // Scoped to this row: the sample roster is full of technicians with no login,
  // which is a legitimate state for a subcontractor.
  const row = page.locator("tr", { hasText: "Zed Tester" }).first();
  if (await row.getByText("No account").count()) throw new Error("technician still shows no account");
});

await step("an already-linked account is not offered to a second technician", async () => {
  await page.goto(`${BASE}/settings/technicians?add=1`);
  const options = await page.locator("#userId option").allTextContents();
  if (options.some((o) => o.includes(`tech-${run}@example.com`))) {
    throw new Error("a linked account is still offered for another technician");
  }
  // It is still offered when editing the technician it belongs to, or saving
  // that technician would silently unlink them.
  await page.goto(`${BASE}/settings/technicians`);
  await page.locator("tr", { hasText: "Zed Tester" }).first().getByRole("link", { name: "Edit" }).click();
  // Wait for the edit form to actually be on screen: reading options straight
  // after the click races the navigation and finds an empty list.
  await page.waitForURL(/edit=/);
  await page.locator("#userId").waitFor({ state: "visible" });
  const own = await page.locator("#userId option").allTextContents();
  if (!own.some((o) => o.includes(`tech-${run}@example.com`))) {
    throw new Error("a technician's own account is missing from their edit form");
  }
});

await step("scheduling a job for today puts it on the technician's phone, with no send step", async () => {
  await page.goto(`${BASE}/dispatch`);
  await page.locator(`a[href*="visit="]`).filter({ hasText: workOrderNumber }).first().click();
  await page.waitForURL(/visit=/);
  await page.locator("#drawer-tech").selectOption({ label: "Zed Tester" });
  await page.locator("#drawer-time").fill("10:00");
  await page.getByRole("button", { name: "Schedule job" }).click();
  await page.waitForURL(/\/dispatch/);
  // The board says so outright, so a dispatcher never has to guess whether the
  // job was actually delivered.
  await page.goto(`${BASE}/dispatch`);
  await ourCard().click();
  await page.waitForURL(/visit=/);
  await expectText("phone now");
});

await step("a job dated tomorrow stays off the phone until that morning", async () => {
  await page.goto(workOrderUrl);
  await page.getByLabel("Expected hours").fill("1");
  await page.getByRole("button", { name: "Add visit" }).click();
  await expectText("added to the backlog");

  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await page.goto(`${BASE}/dispatch`);
  await page.locator(`a[href*="visit="]`).filter({ hasText: workOrderNumber }).first().click();
  await page.waitForURL(/visit=/);
  tomorrowVisitId = new URL(page.url()).searchParams.get("visit");
  await page.locator("#drawer-tech").selectOption({ label: "Zed Tester" });
  await page.locator("#drawer-date").fill(tomorrow);
  await page.locator("#drawer-time").fill("09:00");
  await page.getByRole("button", { name: "Schedule job" }).click();
  await page.waitForURL(/\/dispatch/);

  await page.goto(`${BASE}/dispatch?date=${tomorrow}`);
  await page.locator("[data-visit]").first().click();
  await page.waitForURL(/visit=/);
  await expectText("lands on the morning of");
});

let heldVisitId = "";
await step("dispatch can park a job, taking it off the technician's queue", async () => {
  // Parking is not cancelling: the job stays open and assigned, it just stops
  // nagging a technician who cannot do anything about it yet.
  await page.goto(`${BASE}/dispatch`);
  await ourCard().click();
  await page.waitForURL(/visit=/);
  heldVisitId = new URL(page.url()).searchParams.get("visit");
  // A job that is not on hold says so, rather than showing a reason dropdown
  // that reads like a status. The reasons are behind the disclosure.
  await expectText("Not on hold");
  await page.getByText("put it on hold").click();
  // Nothing is pre-selected, so a mis-submitted form cannot quietly take a job
  // off somebody's queue under a vague "other".
  if ((await page.locator("#hold-reason").inputValue()) !== "") throw new Error("a hold reason is pre-selected");
  await page.locator("#hold-reason").selectOption("awaiting_parts");
  await page.getByLabel("Hold note").fill("Compressor on order, due Thursday.");
  await page.getByRole("button", { name: /Take off the technician/ }).click();
  await expectText("On hold — Waiting on parts");
  await expectText("Compressor on order");
  await shot("dispatch-held");
});

await step("a parked job is still on the board, marked as parked", async () => {
  await page.goto(`${BASE}/dispatch`);
  const card = page.locator(`[data-visit="${heldVisitId}"]`).first();
  await card.waitFor({ state: "visible" });
  const held = await card.evaluate((el) => el.className.includes("board-card-held"));
  if (!held) throw new Error("the parked job does not read as parked on the board");
});

// --- the job thread ---------------------------------------------------------

await step("the office can comment on a work order", async () => {
  await page.goto(workOrderUrl);
  await page.getByLabel("Comment", { exact: true }).fill("Parts desk: coil is on back order until Thursday.");
  await page.locator("#comment-visibility").selectOption("office");
  await page.getByRole("button", { name: "Post comment" }).click();
  await expectText("Comment added.");
  await expectText("Parts desk: coil is on back order");
  // Office-only by default. A manager sees the audience as a control rather
  // than a chip, so the value is what to check.
  const posted = page.locator("li", { hasText: "Parts desk: coil is on back order" }).first();
  if ((await posted.getByLabel("Audience for this comment").inputValue()) !== "office") throw new Error("comment is not office-only");
  // Attributed to whoever wrote it, with a time.
  await expectText("Sam Owner");
});

await step("the thread shows what happened, not just what was said", async () => {
  // The job was parked a moment ago, so that event has to be sitting in the
  // same list as the comment. Merging the two is the whole point.
  await expectText("Job parked");
  await expectText("Compressor on order");
});

await step("a comment can be shared with the technician", async () => {
  await page.getByLabel("Comment", { exact: true }).fill("Dispatch: customer approved the overtime, carry on.");
  await page.locator("#comment-visibility").selectOption("technician");
  await page.getByRole("button", { name: "Post comment" }).click();
  await expectText("Dispatch: customer approved the overtime");
  const shared = page.locator("li", { hasText: "Dispatch: customer approved the overtime" }).first();
  if ((await shared.getByLabel("Audience for this comment").inputValue()) !== "technician") throw new Error("comment is not shared with the technician");
  await shot("work-order-thread");
});

await step("the office can change who reads a comment after it was posted", async () => {
  const entry = page.locator("li", { hasText: "Dispatch: customer approved the overtime" }).first();
  const control = entry.getByLabel("Audience for this comment");
  await control.selectOption("customer");
  // Reloaded, not just re-rendered: the point is that the change was saved.
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll("select[aria-label='Audience for this comment']")).some((s) => s.value === "customer"),
    undefined,
    { timeout: 30_000 },
  );
  await page.reload();
  const saved = await page.locator("li", { hasText: "Dispatch: customer approved the overtime" }).first().getByLabel("Audience for this comment").inputValue();
  if (saved !== "customer") throw new Error(`visibility is ${saved} after reload, expected customer`);
  // Back to technician-only so the later phone checks see what they expect.
  await page.locator("li", { hasText: "Dispatch: customer approved the overtime" }).first().getByLabel("Audience for this comment").selectOption("technician");
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll("select[aria-label='Audience for this comment']")).some((s) => s.value === "technician"),
    undefined,
    { timeout: 30_000 },
  );
});

let otherVisitId = "";
await step("note a job on the board that belongs to another technician", async () => {
  await page.goto(`${BASE}/dispatch`);
  const cards = await page.locator("[data-visit]").evaluateAll((els) =>
    els.map((el) => ({ id: el.getAttribute("data-visit"), title: el.getAttribute("title") ?? "" })),
  );
  const other = cards.find((c) => !c.title.includes(workOrderNumber));
  if (!other) throw new Error("the sample data has no other technician's job on today's board");
  otherVisitId = other.id;
});

await step("a technician signs in to the field app, not the dashboard", async () => {
  await visible(page.getByRole("button", { name: "Sign out" })).click();
  await page.waitForURL(/\/login/);
  await page.getByLabel("Work email").fill(`tech-${run}@example.com`);
  await page.getByLabel("Password").fill(techPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/field$/);
});

await step("a technician cannot open the office app", async () => {
  for (const p of ["/dispatch", "/work-orders", "/sales-orders", "/customers", "/assets", "/settings", "/"]) {
    await page.goto(`${BASE}${p}`);
    await page.waitForURL(/\/field$/, { timeout: 15_000 });
  }
});

await step("a technician cannot download the asset CSV or an import template", async () => {
  const csv = await page.request.get(`${BASE}/assets/export`);
  if (csv.status() !== 401) throw new Error(`asset export returned ${csv.status()}, expected 401`);
  const tpl = await page.request.get(`${BASE}/import/template/assets`);
  if (tpl.status() !== 401) throw new Error(`import template returned ${tpl.status()}, expected 401`);
});

await step("the sync API answers a signed-out phone with JSON, not a sign-in page", async () => {
  // The proxy must leave the API alone: a 307 to /login would be read as a
  // successful upload by a client that only checks res.ok.
  const fresh = await browser.newContext();
  const { status, body } = await syncOne({ type: "note.add", visitId: crypto.randomUUID(), payload: {} }, fresh.request);
  await fresh.close();
  if (status !== 401) throw new Error(`signed-out sync returned ${status}, expected 401`);
  if (body?.code !== "AUTH") throw new Error(`signed-out sync body was ${JSON.stringify(body)}`);
});

await step("a job that no longer exists is rejected on its own, not as a crash", async () => {
  // A crash is a 500, and a 500 makes the phone resend the whole batch forever.
  const { status, body } = await syncOne({
    type: "note.add",
    visitId: crypto.randomUUID(),
    payload: { clientId: crypto.randomUUID(), body: "ghost", visibility: "internal" },
  });
  if (status !== 200) throw new Error(`sync returned ${status}, expected 200`);
  const result = body?.results?.[0];
  if (result?.status !== "rejected" || result?.code !== "NOT_FOUND") throw new Error(`result was ${JSON.stringify(result)}`);
});

await step("a technician cannot write to someone else's job", async () => {
  const { status, body } = await syncOne({
    type: "note.add",
    visitId: otherVisitId,
    payload: { clientId: crypto.randomUUID(), body: "not mine", visibility: "internal" },
  });
  if (status !== 200) throw new Error(`sync returned ${status}, expected 200`);
  const result = body?.results?.[0];
  if (result?.status !== "rejected" || result?.code !== "FORBIDDEN") throw new Error(`result was ${JSON.stringify(result)}`);
});

// --- The technician app -----------------------------------------------------

await step("the technician sees the job dispatch sent them", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/field`);
  await expectText("Zed Tester");
  // Only dispatched work reaches the phone. A merely "scheduled" visit is still
  // dispatch's draft, and the other visit on this work order is exactly that,
  // so finding one job here also proves the draft is not leaking.
  await page.getByRole("link", { name: /Accept job/ }).first().waitFor({ state: "visible" });
  // Count distinct jobs, not links: the "Next up" card links to the same job
  // the list below it does.
  const hrefs = await page.locator('a[href^="/field/jobs/"]').evaluateAll((els) => [
    ...new Set(els.map((e) => e.getAttribute("href"))),
  ]);
  if (hrefs.length === 0) throw new Error("the technician has no jobs at all");
  await shot("field-my-day");
});

await step("the technician sees only the comment meant for them", async () => {
  // Starts from the day list every time, so one failed step cannot strand the next on a job page.
  await page.goto(`${BASE}/field`);
  await page.locator('a[href^="/field/jobs/"]').first().click();
  await page.waitForURL(/\/field\/jobs\//);
  await expectText("Job thread");
  await expectText("Dispatch: customer approved the overtime");
  // The office-only comment must not be on the phone at all.
  if (await page.getByText("back order until Thursday").count()) {
    throw new Error("an office-only comment reached the technician");
  }
  await page.goto(`${BASE}/field`);
});

await step("a technician can message the office back", async () => {
  // Starts from the day list every time, so one failed step cannot strand the next on a job page.
  await page.goto(`${BASE}/field`);
  await page.locator('a[href^="/field/jobs/"]').first().click();
  await page.waitForURL(/\/field\/jobs\//);
  // Which job the phone actually opened, so the office can be checked against
  // the same one rather than against whichever work order the test made.
  techWorkOrderNumber = (await page.locator("header").first().innerText()).match(/WO-\d+/)[0];
  await page.getByRole("button", { name: "Add to the thread" }).click();
  await page.getByLabel("Message to the office").fill("Need the gate code, nobody on site.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectText("Need the gate code");
  await page.goto(`${BASE}/field`);
});

await step("the job screen shows the site, the equipment, and what to do next", async () => {
  // Starts from the day list every time, so one failed step cannot strand the next on a job page.
  await page.goto(`${BASE}/field`);
  await page.locator('a[href^="/field/jobs/"]').first().click();
  await page.waitForURL(/\/field\/jobs\//);
  await expectText("The job");
  await expectText("Time");
  await expectText("Parts off the van");
  await expectText("Deficiencies");
  await expectText("What you did");
  await shot("field-job");
});

await step("the phone shows today only, not the week ahead", async () => {
  await page.goto(`${BASE}/field`);
  const jobs = await page.locator('a[href^="/field/jobs/"]').evaluateAll((els) => [
    ...new Set(els.map((e) => e.getAttribute("href"))),
  ]);
  if (jobs.length === 0) throw new Error("the technician has no jobs at all");
  // Naming the tomorrow job explicitly rather than counting: the count moves
  // around as earlier checks schedule things, and what matters is that this
  // particular job is not on the phone yet.
  if (jobs.some((h) => h.includes(tomorrowVisitId))) throw new Error("tomorrow job is on the phone already");
  // The parked job is open and assigned to this technician, and still must not
  // be here.
  if (jobs.some((h) => h.includes(heldVisitId))) throw new Error("a parked job is still on the technician's queue");
  // Scoped to the nav and exact: an unaccepted job carries a "Scheduled" badge,
  // and Playwright matches accessible names by substring.
  const tabs = page.getByRole("navigation", { name: "Field app" });
  if (await tabs.getByRole("link", { name: "Schedule", exact: true }).count()) {
    throw new Error("the schedule tab is still there");
  }
  if (!(await tabs.getByRole("link", { name: "Today", exact: true }).count())) {
    throw new Error("the Today tab is missing");
  }
});

await step("a parked job can't be opened by its address either", async () => {
  await page.goto(`${BASE}/field/jobs/${heldVisitId}`);
  await expectText("on hold");
  if (await page.getByRole("button", { name: "Accept job" }).count()) throw new Error("a parked job still offers its actions");
});

await step("a technician can see who they are and sign out", async () => {
  await page.goto(`${BASE}/field/me`);
  await expectText("Technician");
  await expectText("On the board as");
});

await step("the field app has no horizontal scroll on a phone", async () => {
  await page.goto(`${BASE}/field`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 1) throw new Error(`page is ${overflow}px wider than the screen`);
  // The bottom bar has to be reachable with a thumb.
  await page.getByRole("navigation", { name: "Field app" }).waitFor({ state: "visible" });
  await page.setViewportSize({ width: 1440, height: 1000 });
});

// --- the technician actually doing the work ---------------------------------

await step("what to do next and the clock are above the paperwork", async () => {
  // The complaint this guards: the accept and travel buttons were at the foot
  // of the page, under the parts list, where nobody standing at a gate finds
  // them. They belong directly under the job information.
  await page.goto(`${BASE}/field`);
  await page.locator('a[href^="/field/jobs/"]').first().click();
  await page.waitForURL(/\/field\/jobs\//);
  const topOf = async (locator) => (await locator.boundingBox()).y;
  const accept = await topOf(page.getByRole("button", { name: "Accept job" }));
  const clock = await topOf(page.getByRole("heading", { name: "Time", exact: true }));
  const parts = await topOf(page.getByRole("heading", { name: "Parts off the van" }));
  if (!(accept < clock)) throw new Error(`Accept job is at ${accept}, below the clock at ${clock}`);
  if (!(clock < parts)) throw new Error(`the clock is at ${clock}, below the parts list at ${parts}`);
  // Finishing stays at the bottom, under the write-up it summarises.
  const writeUp = await topOf(page.getByRole("heading", { name: "What you did" }));
  if (await page.getByRole("button", { name: "Complete job" }).count()) {
    throw new Error("Complete job is offered before the technician has even accepted");
  }
  if (!(parts < writeUp)) throw new Error("the write-up is above the parts list");
});

await step("the technician accepts, travels, and arrives on site", async () => {
  await page.goto(`${BASE}/field`);
  await page.locator('a[href^="/field/jobs/"]').first().click();
  await page.waitForURL(/\/field\/jobs\//);
  await page.getByRole("button", { name: "Accept job" }).click();
  await page.getByRole("button", { name: "Start travel" }).waitFor({ state: "visible", timeout: 30_000 });
  await page.getByRole("button", { name: "Start travel" }).click();
  await page.getByRole("button", { name: "I've arrived" }).waitFor({ state: "visible", timeout: 30_000 });
  await page.getByRole("button", { name: "I've arrived" }).click();
  await expectText("On site");
});

await step("travel time is logged by the clock", async () => {
  // Travel is clocked on, then switching to Work stops it, which is the
  // invariant: only one clock runs at a time.
  await page.getByRole("button", { name: /^Travel/ }).click();
  await page.waitForFunction(() => document.body.innerText.includes("running"), undefined, { timeout: 30_000 });
  await page.getByRole("button", { name: /^Work/ }).click();
  // Wait for Work to be the pressed clock, not merely for one "running": Travel
  // alone already satisfies that before the switch has landed.
  await page.locator('button[aria-pressed="true"]', { hasText: "Work" }).waitFor({ state: "visible", timeout: 30_000 });
  if ((await page.locator('button[aria-pressed="true"]').count()) !== 1) throw new Error("more than one clock is running");
});

await step("stopping the clock closes the running entry rather than adding a copy", async () => {
  // The bug this guards against: a stop that did not name the running entry
  // inserted a second, closed row and left the original running, so every tap
  // of Stop added the whole elapsed time again.
  const rows = page.locator("section", { has: page.getByRole("heading", { name: "Time", exact: true }) }).first().locator("ul li");
  // Travel (closed) and Work (running) are both on the list by now.
  await page.waitForFunction(() => document.querySelectorAll("section ul li").length >= 2, undefined, { timeout: 30_000 });
  const beforeCount = await rows.count();
  await page.getByRole("button", { name: "Stop the clock" }).click();
  await page.getByRole("button", { name: "Stop the clock" }).waitFor({ state: "hidden", timeout: 30_000 });
  await page.waitForFunction(() => !document.body.innerText.includes("running"), undefined, { timeout: 30_000 });
  const afterCount = await rows.count();
  if (afterCount !== beforeCount) throw new Error(`${beforeCount} time entries before stopping, ${afterCount} after`);
});

await step("time forgotten on the way can be added by hand", async () => {
  await page.getByRole("button", { name: "Add time you forgot to clock" }).click();
  await page.getByLabel("Minutes").fill("20");
  await page.getByRole("button", { name: "Add time" }).click();
  await expectText("billable");
});

await step("a part off the van is logged from the price book", async () => {
  await page.getByLabel("Search parts").fill("Compressor");
  const option = page.locator("ul li button", { hasText: /Compressor/ }).first();
  await option.waitFor({ state: "visible", timeout: 30_000 });
  const partName = (await option.textContent()).trim().split("per ")[0].trim();
  await option.click();
  await page.getByText(`1 × ${partName}`, { exact: false }).first().waitFor({ state: "visible", timeout: 30_000 });
});

await step("a part that isn't in the price book can still be logged", async () => {
  await page.getByLabel("Search parts").fill("Odd bracket zz");
  await page.getByRole("button", { name: /add .Odd bracket zz. anyway/ }).click();
  await page.getByRole("button", { name: "Add part" }).click();
  await expectText("Odd bracket zz");
});

await step("a made-up price book reference is taken as an off-book part, not a crash", async () => {
  const visitId = page.url().match(/\/field\/jobs\/([0-9a-f-]{36})/)[1];
  const clientId = crypto.randomUUID();
  const added = await syncOne({
    type: "part.add",
    visitId,
    payload: { clientId, description: "Probe part", quantity: 1, kind: "part", priceBookItemId: crypto.randomUUID() },
  });
  if (added.status !== 200 || added.body?.results?.[0]?.status !== "applied") throw new Error(`part.add gave ${added.status} ${added.text.slice(0, 200)}`);
  // Taken off again so the sales order checks later see only what the
  // technician logged by hand.
  const removed = await syncOne({ type: "part.remove", visitId, payload: { clientId } });
  if (removed.body?.results?.[0]?.status !== "applied") throw new Error(`part.remove gave ${removed.text.slice(0, 200)}`);
});

await step("anything else for the office goes on the one thread", async () => {
  // There used to be a separate notes box as well as the thread and the
  // write-up: three places to type prose and no way to tell which one the
  // office would read. Only the two remain.
  if (await page.getByRole("button", { name: "Add a note" }).count()) {
    throw new Error("the separate notes section is still on the job screen");
  }
  await page.getByRole("button", { name: "Add to the thread" }).click();
  await page.getByLabel("Message to the office").fill("Customer asked us to come back before service on Friday.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectText("come back before service");
});

await step("a deficiency is written up for the office", async () => {
  await page.getByRole("button", { name: "Write up a deficiency" }).click();
  await page.getByLabel("What is wrong").fill("Condenser coil badly corroded");
  await page.getByLabel("How bad").selectOption("failing");
  await page.getByLabel("Detail").fill("Will fail within the year. Needs a replacement coil and a day on site.");
  // Each part the technician looked up, with the number that actually gets
  // ordered and what they found it for.
  await page.getByRole("button", { name: "Add a part" }).click();
  await page.getByLabel("Part 1 description").fill("Condenser coil");
  await page.getByLabel("Part 1 number").fill("CC-4471");
  await page.getByLabel("Part 1 cost").fill("1200");
  await page.getByRole("button", { name: "Add another part" }).click();
  await page.getByLabel("Part 2 description").fill("Contactor");
  await page.getByLabel("Part 2 number").fill("CN-22");
  await page.getByLabel("Part 2 quantity").fill("2");
  await page.getByLabel("Part 2 cost").fill("85");
  await page.getByLabel("Estimated hours").fill("3");
  await page.getByLabel("Rough cost").fill("2400");
  await page.getByRole("button", { name: "Write it up" }).click();
  await expectText("Condenser coil badly corroded");
  // Read back on the phone, so the technician can see what they committed to.
  await expectText("Condenser coil (CC-4471)");
  await expectText("2 x Contactor (CN-22)");
  await expectText("About 3 h of labour");
});

await step("a technician can correct a deficiency they already wrote up", async () => {
  const entry = page.locator("li", { hasText: "Condenser coil badly corroded" }).first();
  await entry.getByRole("button", { name: "Edit" }).click();
  // Opens with what was written, including the rough cost, so a correction is
  // an edit rather than typing it all again.
  const form = page.locator("form", { has: page.getByLabel("What is wrong") }).first();
  if ((await form.getByLabel("Rough cost").inputValue()) !== "2400.00") {
    throw new Error(`the estimate came back as ${await form.getByLabel("Rough cost").inputValue()}`);
  }
  // The parts list comes back as rows, not as text to retype.
  if ((await form.getByLabel("Part 1 number").inputValue()) !== "CC-4471") throw new Error("part number did not come back");
  if ((await form.getByLabel("Part 2 quantity").inputValue()) !== "2") throw new Error("part quantity did not come back");
  if ((await form.getByLabel("Estimated hours").inputValue()) !== "3") throw new Error("estimated hours did not come back");
  await form.getByLabel("What is wrong").fill("Condenser coil badly corroded — rechecked, worse than first thought");
  await form.getByLabel("How bad").selectOption("safety");
  await form.getByLabel("Rough cost").fill("3150");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expectText("rechecked, worse than first thought");
  await expectText("Safety");
  // Saved, not just re-rendered.
  await page.reload();
  await expectText("rechecked, worse than first thought");
});

await step("the write-up is saved", async () => {
  await page.getByLabel("What you did").fill("Replaced the failed contactor and tested the unit through a full cycle.");
  await page.getByRole("button", { name: "Save write-up" }).click();
  await page.getByRole("button", { name: "Save write-up" }).waitFor({ state: "hidden", timeout: 30_000 });
});

let completedVisitId = "";
await step("the job is completed with an outcome", async () => {
  completedVisitId = page.url().match(/\/field\/jobs\/([0-9a-f-]{36})/)[1];
  await page.getByRole("button", { name: "Complete job" }).first().click();
  await page.getByLabel("How did it end").selectOption("resolved");
  await page.getByRole("button", { name: "Complete job" }).last().click();
  await expectText("Completed");
});

await step("the office has a sales order with the parts, labour and travel on it", async () => {
  await signInAsOwner();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${BASE}/sales-orders`);
  await page.getByRole("link", { name: /^SO-/ }).first().click();
  await page.waitForURL(/\/sales-orders\/[0-9a-f-]{36}/);
  // Everything the technician recorded has turned into something chargeable.
  await expectText("Parts");
  await expectText("Labour");
  await expectText("Travel");
  await expectText("Odd bracket zz");
  // The off-book part arrives unpriced rather than quietly unbilled.
  await expectText("needs a price");
  await shot("sales-order");
});

await step("the office can price the line the technician couldn't", async () => {
  const row = page.locator("tr", { hasText: "Odd bracket zz" }).first();
  await row.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Unit price").fill("48.50");
  await page.getByRole("button", { name: "Save" }).click();
  // Wait for the read-only row to come back, not just the confirmation: while
  // the form is open the price is an input value, and asserting against that
  // would pass even if nothing had been saved.
  await page.getByText("$48.50", { exact: false }).first().waitFor({ state: "visible", timeout: 30_000 });
  if (await page.getByText("needs a price").count()) throw new Error("line is still unpriced");
});

await step("a repriced line survives a rebuild", async () => {
  // The whole point of the overridden flag: regenerating from the visits must
  // not undo what a person decided.
  await page.getByRole("button", { name: "Rebuild from the visits" }).click();
  await page.getByText("$48.50", { exact: false }).first().waitFor({ state: "visible", timeout: 30_000 });
});

await step("the sales order can be marked ready to charge", async () => {
  await page.getByRole("button", { name: "Ready to charge" }).click();
  await expectText("Ready to charge");
});

await step("the office sees what the technician put on the thread", async () => {
  // Reached through the drawer rather than by hunting the list, so the step
  // cannot land on the wrong work order.
  await page.goto(`${BASE}/dispatch?visit=${completedVisitId}`);
  await page.getByRole("link", { name: techWorkOrderNumber }).first().click();
  await page.waitForURL(/\/work-orders\/[0-9a-f-]{36}/);
  // Both messages, on the one timeline, attributed to whoever wrote them.
  await expectText("Need the gate code");
  await expectText("come back before service");
  const entry = page.locator("li", { hasText: "Need the gate code" }).first();
  await entry.getByText("Tess Tech").first().waitFor({ state: "visible" });
  // The office can widen either of them to the customer.
  if (!(await entry.getByLabel("Audience for this comment").count())) {
    throw new Error("the office has no way to change who reads the technician's message");
  }
  await shot("work-order-thread-from-tech");
});

await step("a finished visit has no stretch handles", async () => {
  await page.goto(`${BASE}/dispatch`);
  const card = page.locator(`[data-visit="${completedVisitId}"]`).first();
  await card.waitFor({ state: "visible" });
  if (await card.locator("[data-grip]").count()) {
    throw new Error("a completed visit can still be stretched");
  }
});

await step("a finished visit can't be moved around the board", async () => {
  await page.goto(`${BASE}/dispatch?visit=${completedVisitId}`);
  await expectText("can't be moved");
  if (await page.getByRole("button", { name: /Move job|Schedule job/ }).count()) throw new Error("a completed visit still offers the move form");
});

await step("the deficiency is waiting in the office triage queue", async () => {
  await page.goto(`${BASE}/deficiencies`);
  await expectText("Condenser coil badly corroded");
  // The severity the technician corrected it to, not the one first written:
  // this is what proves the edit reached the office.
  await expectText("Safety");
  // The parts the technician priced up, reaching the office as a list rather
  // than a sentence somebody has to interpret.
  await expectText("Condenser coil (CC-4471)");
  await expectText("2 x Contactor (CN-22)");
  await expectText("About 3 h of labour");
  await shot("deficiencies");
});

await step("a write-up can be quoted, and the quote is addressed to the right customer", async () => {
  await page.locator("section", { hasText: "Condenser coil badly corroded" })
    .first()
    .getByRole("button", { name: "Quote this" })
    .click();
  await page.waitForURL(/\/quotes\/[0-9a-f-]{36}$/);
  quoteUrl = page.url();
  await expectText("Condenser coil badly corroded");
  await expectText("Draft");
  // The write-up it came from is named on the quote, so the office can see
  // which of the technician's findings this is pricing.
  await expectText("Raised from the write-up");
});

await step("the quoted write-up no longer sits in the queue as untriaged", async () => {
  await page.goto(`${BASE}/deficiencies`);
  await expectText("Quoted");
});

await step("every part the technician listed arrives as its own quote line", async () => {
  await page.goto(quoteUrl);
  // Not one lump of "$2,400 of work": the customer gets a list they can read,
  // each part carrying the number it will be ordered under.
  await expectText("Condenser coil (CC-4471)");
  await expectText("$1,200.00");
  await expectText("Contactor (CN-22)");
  await expectText("$170.00");
  // The hours came over too, unpriced: the technician estimates time, the
  // office decides what an hour is worth.
  await expectText("Labour (estimated)");
});

await step("the office prices the labour the technician could not", async () => {
  const labour = page.locator("tr", { hasText: "Labour (estimated)" }).first();
  await labour.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Unit price").fill("95");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expectText("$285.00");
});

await step("the quote comes with an email ready to send", async () => {
  // The whole sending mechanism is copy-and-paste into the office's own mail
  // client, so the text itself is the feature and has to be right.
  const body = await page.locator("#quote-body").inputValue();
  // Both parts by name and number, the hours at the rate the office set, and
  // a total that adds up: 1,200 + (2 x 85) + (3 x 95). Stated to the cent,
  // because this is the figure the customer is agreeing to.
  for (const expected of [
    "Here is our quote for",
    "Condenser coil (CC-4471): $1,200.00",
    "2 x Contactor (CN-22): $170.00",
    "3 x Labour (estimated): $285.00",
    "Total: $1,655.00",
    "Reply to this email to approve",
  ]) {
    if (!body.includes(expected)) throw new Error(`quote email is missing ${JSON.stringify(expected)}`);
  }
  if (/<[a-z/]/i.test(body)) throw new Error("quote email contains markup");
  const subject = await page.locator("#quote-subject").inputValue();
  // Number, then the work, then the company — the title carries the
  // technician's own correction, so match its start rather than the whole of it.
  if (!/^QT-\d+ - Condenser coil badly corroded/.test(subject)) throw new Error(`unexpected subject: ${subject}`);
  if (!subject.endsWith(`Smoke Test Co ${run}`)) throw new Error(`subject does not name the company: ${subject}`);
  await shot("quote");
});

await step("marking it sent moves it to awaiting a decision", async () => {
  await page.getByLabel("Sent to").fill("dana@riverside.example");
  await page.getByRole("button", { name: "Mark as sent" }).click();
  await expectText("Awaiting decision");
  await expectText("dana@riverside.example");
});

await step("a quote awaiting a decision cannot have its lines changed", async () => {
  // It has left the building; the customer is deciding on these numbers.
  if (await page.getByRole("button", { name: "Add line" }).count()) {
    throw new Error("a sent quote still offers an Add line form");
  }
});

await step("the customer's answer is recorded against the quote", async () => {
  await page.getByLabel("Who approved it").fill("Dana Pike");
  await page.getByLabel("Note").fill("Approved by reply, go ahead");
  await page.getByRole("button", { name: "Record approval" }).click();
  await expectText("Approved");
  await expectText("Dana Pike");
  await expectText("Approved by reply, go ahead");
});

await step("approving the quote marks the write-up approved too", async () => {
  // One answer, two places it matters: the triage queue must not still show
  // this as waiting to be priced.
  await page.goto(`${BASE}/deficiencies`);
  await expectText("Approved");
});

await step("a quote can be raised from nothing, for work nobody has written up", async () => {
  await page.goto(`${BASE}/quotes/new`);
  await page.getByLabel("What are you quoting for?").fill(`Annual service contract ${run}`);
  await page.getByLabel("Covering note").fill("Four visits a year, filters and belts included.");
  await page.getByRole("button", { name: "Start quote" }).click();
  await page.waitForURL(/\/quotes\/[0-9a-f-]{36}$/);
  standaloneQuoteUrl = page.url();
  await expectText(`Annual service contract ${run}`);
});

await step("an approved quote turns into a job with the agreed price as its ceiling", async () => {
  await page.getByLabel("What").fill("Service contract, year one");
  await page.getByLabel("Quantity").fill("4");
  await page.getByLabel("Price each ($)").fill("600");
  await page.getByRole("button", { name: "Add line" }).click();
  await expectText("$2,400.00");

  await page.getByRole("button", { name: "Mark as sent" }).click();
  await expectText("Awaiting decision");
  await page.getByLabel("Who approved it").fill("Lou Marsh");
  await page.getByRole("button", { name: "Record approval" }).click();
  await expectText("Approved");

  await page.getByRole("button", { name: "Raise work order" }).click();
  await page.waitForURL(/\/work-orders\/[0-9a-f-]{36}$/);
  await expectText(`Annual service contract ${run}`);
  // What the customer agreed to pay became the job's not-to-exceed, so a
  // technician cannot quietly run past the number somebody signed off.
  // Whole dollars here: that is how the work order renders money.
  await expectText("$2,400");
  await expectText("Waiting in the dispatch backlog");
});

await step("work can only be raised from a quote once", async () => {
  await page.goto(standaloneQuoteUrl);
  await expectText("Work raised as");
  if (await page.getByRole("button", { name: "Raise work order" }).count()) {
    throw new Error("a quote that has already produced a job still offers Raise work order");
  }
});

await step("raising a work order from a deficiency creates a job in the backlog", async () => {
  await page.goto(`${BASE}/deficiencies`);
  await page.locator("section", { hasText: "Condenser coil badly corroded" })
    .first()
    .getByRole("button", { name: "Raise work order" })
    .click();
  await page.waitForURL(/\/work-orders\/[0-9a-f-]{36}$/);
  await expectText("Condenser coil badly corroded");
  await expectText("Waiting in the dispatch backlog");
  await page.goto(`${BASE}/deficiencies?show=all`);
  await expectText("Work raised");
});

await step("a deficiency the office has picked up is no longer the technician's to edit", async () => {
  // Work was raised from it a moment ago, so the wording is now part of a
  // decision somebody else made and the Edit button is gone.
  await context.clearCookies();
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Work email").fill(`tech-${run}@example.com`);
  await page.getByLabel("Password").fill(techPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/field$/);
  await page.goto(`${BASE}/field/jobs/${completedVisitId}`);
  const entry = page.locator("li", { hasText: "rechecked, worse than first thought" }).first();
  await entry.waitFor({ state: "visible" });
  await expectText("with the office");
  if (await entry.getByRole("button", { name: "Edit" }).count()) {
    throw new Error("a deficiency the office has raised work from is still editable");
  }
});
await step("releasing a parked job puts it straight back on the queue", async () => {
  await signInAsOwner();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${BASE}/dispatch?visit=${heldVisitId}`);
  await page.getByRole("button", { name: "Put back on the queue" }).click();
  await expectText("phone now");
});

await step("the new wordmark and mark are on screen, not a stale PNG", async () => {
  await page.goto(BASE + "/dispatch");
  // Drawn in code: no /logo.png request, and the name is selectable text.
  const logo = await page.request.get(BASE + "/logo.png");
  if (logo.status() !== 404) throw new Error("the old logo.png is still being served: " + logo.status());
  await page.getByText("Brazely", { exact: true }).first().waitFor({ state: "visible" });
});

await step("the app is installable: manifest and icons are served", async () => {
  const res = await page.request.get(`${BASE}/manifest.webmanifest`);
  if (!res.ok()) throw new Error(`manifest returned ${res.status()}`);
  const manifest = JSON.parse(await res.text());
  if (manifest.start_url !== "/field") throw new Error(`start_url is ${manifest.start_url}`);
  // Scope has to cover /login, or an expired session throws the installed app
  // out into a browser tab.
  if (manifest.scope !== "/") throw new Error(`scope is ${manifest.scope}`);
  if (!manifest.icons?.some((i) => i.purpose === "maskable")) throw new Error("no maskable icon");
  for (const icon of [...manifest.icons.map((i) => i.src), "/apple-touch-icon.png"]) {
    const iconRes = await page.request.get(`${BASE}${icon}`);
    if (!iconRes.ok()) throw new Error(`${icon} returned ${iconRes.status()}`);
  }
});

await step("a signed-out visitor can still fetch the manifest", async () => {
  // An installed app that opens with an expired session must be able to boot.
  const fresh = await browser.newContext();
  const res = await fresh.request.get(`${BASE}/manifest.webmanifest`);
  const ok = res.ok();
  await fresh.close();
  if (!ok) throw new Error(`manifest returned ${res.status()} when signed out`);
});

await step("a price book part can be marked as something you keep stock of", async () => {
  await signInAsOwner();
  await page.goto(`${BASE}/price-book`);
  await page.locator("tr", { hasText: "Fryer thermostat" }).first().getByRole("link", { name: "Edit" }).click();
  await page.waitForURL(/\/price-book\/[0-9a-f-]{36}\/edit$/);
  // Part number and cost only appear for a part: a balance against an hour of
  // labour is meaningless, so the fields follow the type.
  await page.getByLabel("Part number").fill("FT-900");
  await page.getByLabel("Cost ($)").fill("45");
  await page.getByLabel("Keep stock of this").check();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expectText("Saved “Fryer thermostat”");
});

await step("editing a price keeps the item rather than replacing it", async () => {
  // Before stock existed the only way to fix a price was delete-and-re-add,
  // which nulled the reference on every job line that had used it.
  await page.goto(`${BASE}/price-book`);
  const row = page.locator("tr", { hasText: "Fryer thermostat" }).first();
  await row.getByText("Stocked").waitFor({ state: "visible" });
  await expectText("FT-900");
});

await step("a stocked part is on the inventory list before any of it exists", async () => {
  // The regression that mattered: the list used to be built from the movement
  // ledger, so a part with no stock yet had no row, no link, and therefore no
  // way to ever receive its first one. Reaching it needed a typed URL.
  await page.getByRole("link", { name: "Inventory", exact: true }).click();
  await page.waitForURL(/\/inventory$/);
  const row = page.locator("tr", { hasText: "Fryer thermostat" }).first();
  await row.waitFor({ state: "visible" });
  await row.getByText("0", { exact: true }).first().waitFor({ state: "visible" });
});

await step("a warehouse and a van can be set up", async () => {
  await page.getByRole("link", { name: "Vans & warehouses" }).click();
  await page.waitForURL(/\/inventory\/locations$/);

  await page.getByLabel("Name", { exact: true }).fill("Main store");
  await page.getByLabel("Kind").selectOption("warehouse");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expectText("Saved “Main store”");

  await page.getByLabel("Name", { exact: true }).fill("Zed's van");
  await page.getByLabel("Kind").selectOption("van");
  await page.getByLabel("Whose van").selectOption({ label: "Zed Tester" });
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expectText("Saved “Zed's van”");
  await expectText("Zed Tester");
});

await step("a warehouse opens on its own page and takes stock", async () => {
  await page.getByRole("link", { name: "Main store" }).click();
  await page.waitForURL(/\/inventory\/locations\/[0-9a-f-]{36}$/);
  await expectText("Add stock to Main store");
  await page.getByLabel("Part", { exact: true }).selectOption({ label: "Fryer thermostat (FT-900)" });
  await page.getByLabel("How many received").fill("10");
  await page.getByRole("button", { name: "Add stock" }).click();
  await expectText("Stock added.");
  await page.locator("tr", { hasText: "Fryer thermostat" }).first().getByText("10", { exact: true }).waitFor({ state: "visible" });
});

await step("stock moves from the warehouse onto the van", async () => {
  await page.getByLabel("Part to move").selectOption({ label: "Fryer thermostat (FT-900)" });
  await page.getByLabel("Send to").selectOption({ label: "Zed's van" });
  await page.getByLabel("How many to move").fill("4");
  await page.getByRole("button", { name: "Transfer" }).click();
  await expectText("Stock moved.");
  await page.locator("tr", { hasText: "Fryer thermostat" }).first().getByText("6", { exact: true }).waitFor({ state: "visible" });
});

await step("the van shows what was sent to it", async () => {
  await page.getByRole("link", { name: "Vans & warehouses" }).click();
  await page.getByRole("link", { name: "Zed's van" }).click();
  await page.waitForURL(/\/inventory\/locations\/[0-9a-f-]{36}$/);
  await page.locator("tr", { hasText: "Fryer thermostat" }).first().getByText("4", { exact: true }).waitFor({ state: "visible" });
  await shot("inventory-van");
});

await step("the part opens from the inventory list, showing both places", async () => {
  // Ten went in and ten are still somewhere: a transfer moves stock without
  // inventing or losing any.
  await page.getByRole("link", { name: "Inventory", exact: true }).click();
  await page.waitForURL(/\/inventory$/);
  await page.getByRole("link", { name: "Fryer thermostat" }).first().click();
  await page.waitForURL(/\/inventory\/[0-9a-f-]{36}$/);
  await page.locator("tr", { hasText: "Main store" }).first().getByText("6", { exact: true }).waitFor({ state: "visible" });
  await page.locator("tr", { hasText: "Zed's van" }).first().getByText("4", { exact: true }).waitFor({ state: "visible" });
  await shot("inventory-item");
});

await step("a part logged on a job comes off that technician's van", async () => {
  // The whole feature, end to end: the technician records what they fitted and
  // the van count falls without anybody entering it twice.
  const itemId = page.url().match(/\/inventory\/([0-9a-f-]{36})$/)[1];
  await context.clearCookies();
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Work email").fill(`tech-${run}@example.com`);
  await page.getByLabel("Password").fill(techPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/field$/);

  const { body } = await syncOne({
    type: "part.add",
    visitId: completedVisitId,
    payload: { clientId: crypto.randomUUID(), description: "Fryer thermostat", quantity: 1, kind: "part", priceBookItemId: itemId },
  });
  if (body?.results?.[0]?.status !== "applied") {
    throw new Error(`part.add came back ${JSON.stringify(body?.results?.[0])}`);
  }

  await signInAsOwner();
  await page.getByRole("link", { name: "Inventory", exact: true }).click();
  await page.getByRole("link", { name: "Fryer thermostat" }).first().click();
  await page.locator("tr", { hasText: "Zed's van" }).first().getByText("3", { exact: true }).waitFor({ state: "visible" });
  await expectText("Used on a job");
});

await step("a replayed part.add does not take a second one off the van", async () => {
  // The sync ledger replays a mutation whose response was lost. The movement
  // is written only when the visit_parts insert actually inserted, so a replay
  // returns the original result and moves no stock.
  const itemId = page.url().match(/\/inventory\/([0-9a-f-]{36})$/)[1];
  const clientId = crypto.randomUUID();
  const mutationId = crypto.randomUUID();
  await context.clearCookies();
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Work email").fill(`tech-${run}@example.com`);
  await page.getByLabel("Password").fill(techPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/field$/);

  const payload = { clientId, description: "Fryer thermostat", quantity: 1, kind: "part", priceBookItemId: itemId };
  const first = await syncOne({ id: mutationId, type: "part.add", visitId: completedVisitId, payload });
  const again = await syncOne({ id: mutationId, type: "part.add", visitId: completedVisitId, payload });
  if (first.body?.results?.[0]?.status !== "applied") throw new Error("the first part.add was not applied");
  if (again.body?.results?.[0]?.status !== "replayed") {
    throw new Error(`the repeat came back ${JSON.stringify(again.body?.results?.[0])}`);
  }

  await signInAsOwner();
  await page.getByRole("link", { name: "Inventory", exact: true }).click();
  await page.getByRole("link", { name: "Fryer thermostat" }).first().click();
  // Two apiece would leave 1. One movement means 2.
  await page.locator("tr", { hasText: "Zed's van" }).first().getByText("2", { exact: true }).waitFor({ state: "visible" });
});

await step("a van can be renamed from its own page", async () => {
  // The update branch of saveStockLocation had no caller at all: once created,
  // a van could not be renamed, reassigned or corrected.
  await page.getByRole("link", { name: "Inventory", exact: true }).click();
  await page.getByRole("link", { name: "Vans & warehouses" }).click();
  await page.getByRole("link", { name: "Zed's van" }).click();
  // Wait for the detail page before touching a field: the list page behind it
  // also has a "Name" input, in its Add a place card.
  await page.waitForURL(/\/inventory\/locations\/[0-9a-f-]{36}$/);
  await page.getByLabel("Name", { exact: true }).fill("Zed's van 2");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expectText("Saved “Zed's van 2”");
});

await step("finished work shows up as waiting to be billed", async () => {
  await signInAsOwner();
  await page.getByRole("link", { name: "Invoices", exact: true }).click();
  await page.waitForURL(/\/invoices$/);
  await expectText("ready to charge and not on an invoice yet");
});

await step("an invoice is raised from the finished jobs", async () => {
  await page.getByRole("link", { name: "Raise an invoice" }).click();
  await page.waitForURL(/\/invoices\/new$/);
  await page.getByLabel("Payment terms").selectOption("net_30");
  await page.getByRole("button", { name: "Raise invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  await expectText("Draft");
  // The job it covers is named on it, so the customer can see what they are
  // being charged for rather than a bare total.
  await page.getByText(/WO-\d+ — /).first().waitFor({ state: "visible" });
});

await step("voiding an invoice puts the work back on the pile", async () => {
  // The number is kept on purpose; the jobs are released so they can be
  // billed properly on another one.
  await page.getByRole("button", { name: "Void" }).click();
  await expectText("went back to waiting to be billed");
  await page.getByRole("link", { name: "All invoices" }).click();
  await page.waitForURL(/\/invoices$/);
  await expectText("ready to charge and not on an invoice yet");
});

await step("an invoice carries terms, a due date and the work it covers", async () => {
  await page.getByRole("link", { name: "Raise an invoice" }).click();
  await page.getByLabel("Payment terms").selectOption("net_30");
  await page.getByRole("button", { name: "Raise invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  invoiceUrl = page.url();

  const body = await page.locator("#quote-body").inputValue();
  for (const expected of ["Total due: $", "Net 30 — payment is due by", "WO-"]) {
    if (!body.includes(expected)) throw new Error(`invoice email is missing ${JSON.stringify(expected)}`);
  }
  if (/<[a-z/]/i.test(body)) throw new Error("invoice email contains markup");
  const subject = await page.locator("#quote-subject").inputValue();
  if (!/^Invoice INV-\d+ - /.test(subject)) throw new Error(`unexpected subject: ${subject}`);
  await shot("invoice");
});

await step("marking it sent moves it to awaiting payment", async () => {
  await page.getByLabel("Sent to").fill("accounts@riverside.example");
  await page.getByRole("button", { name: "Mark as sent" }).click();
  await expectText("Awaiting payment");
  await expectText("accounts@riverside.example");
});

await step("a sent invoice cannot be re-raised from the same work", async () => {
  // The jobs on it are invoiced and frozen, so they must not appear as
  // billable again — that is how a customer gets billed twice.
  await page.getByRole("link", { name: "All invoices" }).click();
  if (await page.getByText("ready to charge and not on an invoice yet").count()) {
    throw new Error("an invoiced job is still being offered as billable");
  }
});

await step("payment is recorded against the invoice", async () => {
  await page.goto(invoiceUrl);
  await page.getByLabel("Reference").fill("Cheque 1182");
  await page.getByRole("button", { name: "Mark paid" }).click();
  await expectText("Paid");
  await expectText("Cheque 1182");
});

await step("the job it billed is frozen and says so", async () => {
  await page.getByRole("link", { name: /^SO-/ }).first().click();
  await page.waitForURL(/\/sales-orders\/[0-9a-f-]{36}$/);
  await expectText("That is why nothing on this job can be changed any more");
  if (await page.getByRole("button", { name: "Add line" }).count()) {
    throw new Error("an invoiced sales order still offers an Add line form");
  }
});

await step("a technician can see all the equipment at the site, grouped by type", async () => {
  await context.clearCookies();
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Work email").fill(`tech-${run}@example.com`);
  await page.getByLabel("Password").fill(techPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/field$/);
  await page.locator('a[href^="/field/jobs/"]').first().click();
  await page.waitForURL(/\/field\/jobs\/[0-9a-f-]{36}$/);
  fieldJobUrl = page.url();

  await page.getByRole("link", { name: "All equipment here" }).click();
  await page.waitForURL(/\/field\/sites\/[0-9a-f-]{36}/);
  // The register is grouped by equipment type, which is how somebody standing
  // in a plant room looks for a machine.
  await page.getByText(/piece(s)? of equipment on the register here/).waitFor({ state: "visible" });
});

await step("a technician can open one machine and see what is written up against it", async () => {
  await page.locator('a[href^="/field/assets/"]').first().click();
  await page.waitForURL(/\/field\/assets\/[0-9a-f-]{36}/);
  await expectText("Written up");
});

await step("a technician can write up a machine that is not the one on the job", async () => {
  // "While I was there, the other unit is going too." It still records which
  // visit it was seen on.
  await page.getByRole("button", { name: "Write up a problem with this" }).click();
  await page.getByLabel("What is wrong").fill("Noticed in passing: door gasket perished");
  await page.getByLabel("How bad").selectOption("worn");
  await page.getByRole("button", { name: "Write it up" }).click();
  await expectText("door gasket perished");
  await page.reload();
  await expectText("door gasket perished");
});

await step("a technician can register equipment that was never on the books", async () => {
  await page.goto(fieldJobUrl);
  await page.getByRole("button", { name: /Change equipment|Pick the equipment/ }).click();
  await page.getByRole("button", { name: "Not on this list" }).click();
  await page.getByLabel("Equipment name").fill(`Found unit ${run}`);
  await page.getByLabel("Serial").fill("NP-55512");
  await page.getByRole("button", { name: "Add and put the job on it" }).click();
  // Added at this site, and the job moved onto it in the same tap.
  await expectText(`Found unit ${run}`);
  await expectText("NP-55512");
});

await step("a technician can move the job onto a different machine", async () => {
  await page.getByRole("button", { name: "Change equipment" }).click();
  const other = page.locator("button", { hasText: /Walk-in|Fryer|Cooler|Freezer|Condenser/ }).first();
  if (await other.count()) {
    const label = (await other.innerText()).split("\n")[0].trim();
    await other.click();
    await expectText(label);
    // And it stuck: this is a write to the work order, not local state.
    await page.reload();
    await expectText(label);
  } else {
    throw new Error("no other equipment at the site to move the job onto");
  }
});

await step("the office sees the equipment the technician registered", async () => {
  await signInAsOwner();
  await page.goto(`${BASE}/assets`);
  await expectText(`Found unit ${run}`);
});

await step("mobile layout", async () => {
  await signInAsOwner();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/work-orders`);
  await page.getByText("Menu").click();
  await visible(page.getByRole("link", { name: "Dispatch" })).waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 1) throw new Error(`page is ${overflow}px wider than the screen`);
  await shot("mobile-menu");
});

await browser.close();
const failed = results.filter((r) => r.startsWith("FAIL"));
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
if (failed.length) console.log(failed.join("\n"));
console.log(problems.length ? `\n${problems.length} browser/server problems:\n${[...new Set(problems)].join("\n")}` : "\nNo browser or server errors.");
process.exit(results.some((r) => r.startsWith("FAIL")) || problems.length ? 1 : 0);
