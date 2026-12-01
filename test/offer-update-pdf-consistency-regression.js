"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const puppeteer = require("puppeteer");
const sharp = require("sharp");
const root = path.resolve(process.env.AYA_PDF_TEST_ROOT || path.join(__dirname, ".."));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aya-pdf-consistency-"));
const port = 44000 + Math.floor(Math.random() * 4000);
const base = "http://127.0.0.1:" + port;
const secret = crypto.randomBytes(32).toString("hex");
const dbFile = path.join(temp, "db.json");
const evidenceDir = path.join(temp, "source-evidence");
const env = { ...process.env, PORT: String(port), LIVE_BASE_URL: base, DATA_DIR: temp,
  DB_FILE: dbFile, AUTH_SECRET: secret, BETA_AUTH_BYPASS: "false", SERPAPI_KEY: "", SOURCE_EVIDENCE_DIR: evidenceDir };
const intakeId = "SMART-1796078959577-d56112";
const id = "FIXTURE-BUCHAREST-PDF";
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const auth = userId => {
  const data = Buffer.from(JSON.stringify({ userId, exp: Date.now() + 3600000 })).toString("base64url");
  return data + "." + crypto.createHmac("sha256", secret).update(data).digest("base64url");
};
const colors = [[248, 25, 30], [230, 82, 29], [232, 27, 105], [45, 205, 50], [125, 232, 34],
  [25, 208, 114], [40, 50, 230], [90, 37, 220], [32, 120, 239]];
const names = ["One Lake Club II", "Best Residence", "Floreasca Towers"];
const api = "/api/offers/" + id;
async function request(route, options = {}) {
  const { method = "GET", data, user = "QA" } = options;
  return fetch(base + route, { method, headers: { Cookie: "aya_session=" + auth(user),
    ...(data && { "Content-Type": "application/json" }) }, body: data && JSON.stringify(data) });
}

async function setup() {
  Object.assign(process.env, env);
  const { normalizeOffer } = require(path.join(root, "server.js"));
  const imagesDir = path.join(temp, "HOTEL_APPROVED_IMAGES");
  fs.mkdirSync(imagesDir);
  const urls = await Promise.all(colors.map(async ([r, g, b], i) => {
    const file = digest("approved-photo-" + i) + ".jpg";
    await sharp({ create: { width: 400, height: 260, channels: 3, background: { r, g, b } } })
      .jpeg({ quality: 95 }).toFile(path.join(imagesDir, file));
    return base + "/images/hotel-cache/" + file;
  }));
  const hotels = names.map((name, i) => ({
    id: "hotel-" + i, name, address: "Street " + (i + 1), room: "Apartment", price: [980, 738, 1080][i],
    currency: "EUR", selected: i === 2, images: urls.slice(i * 3, i * 3 + 3),
    occupancy: { adults: 3, children: 0, rooms: 1, confirmed: true },
    smartImportIntakeId: intakeId
  }));
  const flight = {
    airline: "Tarom", route: "SOF -> OTP / OTP -> SOF", price: 1330, currency: "EUR",
    importedFlightPrice: { kind: "operator" }, importSelection: { intakeId },
    outboundSegments: [{ from: "SOF", to: "OTP", airline: "Tarom", flightNumber: "RO292", departure: "2026-12-01T10:55", arrival: "2026-12-01T12:00" }],
    inboundSegments: [{ from: "OTP", to: "SOF", airline: "Tarom", flightNumber: "RO291", departure: "2026-12-11T13:55", arrival: "2026-12-11T15:00" }]
  };
  const draft = normalizeOffer({ destination: "Букурещ", clientName: "QA ONLY", currency: "EUR",
    travelDates: "01.12.2026 - 11.12.2026", guests: "3 възрастни", markupPercent: 5, hotels, flights: [flight],
    smartImportIntakeId: intakeId });
  const { buildLegacyOfferPrintInput } = require(path.join(root, "gt63-core/legacy-offer-print-input.js"));
  const snapshot = buildLegacyOfferPrintInput(draft);
  // A pre-existing snapshot can lack permanent hotel IDs and approved photos.
  snapshot.hotelOptions = snapshot.hotelOptions.map((hotel, i) => ({ ...hotel, id: process.env.AYA_PDF_MATCHING_SNAPSHOT === "1" ? hotel.id : "snapshot-" + i,
    images: ["https://provider.example.test/unreviewed.jpg"] }));
  snapshot.hotel = snapshot.hotelOptions[2];
  snapshot.selectedHotelId = snapshot.hotel.id;
  const { proposalTemplate } = snapshot;
  const offer = { ...draft, id, agencyId: "AGY-AYA", createdBy: "QA", editorialRevision: 0, status: "draft",
    proposalTemplate, proposalInput: snapshot };
  const archive = path.join(evidenceDir, "offers", intakeId);
  fs.mkdirSync(path.join(archive, "original"), { recursive: true });
  const body = JSON.stringify({ intakeId, mode: "GT63_SMART_IMPORT",
    sources: [{ sourceId: "SRC-1" }], offerHotelOptions: [] });
  const original = fs.readFileSync(path.join(imagesDir, path.basename(urls[0])));
  fs.writeFileSync(path.join(archive, "original", "source_1.jpg"), original);
  fs.writeFileSync(path.join(archive, "smart_import_response.json"), body);
  fs.writeFileSync(dbFile, JSON.stringify({ offers: [offer], activities: [],
    users: [{ id: "QA", agencyId: "AGY-AYA", name: "QA", role: "admin" }, { id: "OTHER", agencyId: "AGY-OTHER", role: "admin" }],
    smartImportPriceEvidenceV1: { [intakeId]: { agencyId: "AGY-AYA", records: [], archive: {
      version: 1, responseDigest: digest(body), originals: [{ sourceId: "SRC-1", filename: "source_1.jpg", digest: digest(original) }]
    } } } }));
  return { urls, snapshot: JSON.parse(JSON.stringify(snapshot)) };
}

function compact(text) { return text.replace(/\s/g, "").replace(/,/g, "."); }

async function inspectPdf(route, selected, totals, expectedPhotos, label) {
  const response = await request(route);
  assert.equal(response.status, 200, await response.clone().text());
  const bytes = Buffer.from(await response.arrayBuffer());
  const text = execFileSync("pdftotext", ["-layout", "-", "-"], { input: bytes, encoding: "utf8" });
  if (selected) assert(compact(text).includes(compact(selected)), text);
  for (const total of totals) assert(compact(text).includes(total), text);
  assert.doesNotMatch(text, /provider\.example\.test/);
  const prefix = path.join(temp, label);
  const file = prefix + ".pdf";
  fs.writeFileSync(file, bytes);
  execFileSync("pdftoppm", ["-r", "48", "-png", file, prefix]);
  const pages = fs.readdirSync(temp).filter(name => name.startsWith(label + "-") && name.endsWith(".png"));
  const visiblePhotos = new Set();
  for (const page of pages) {
    const { data } = await sharp(path.join(temp, page)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixels = Array(colors.length).fill(0);
    for (let i = 0; i < data.length; i += 3) {
      const match = colors.findIndex(([r, g, b]) => Math.abs(r - data[i]) < 8 && Math.abs(g - data[i + 1]) < 8 && Math.abs(b - data[i + 2]) < 8);
      if (match >= 0) pixels[match]++;
    }
    pixels.forEach((count, i) => { if (count > 300) visiblePhotos.add(i); });
  }
  assert.deepEqual([...visiblePhotos].sort((a,b) => a-b), expectedPhotos, label);
  console.log("PASS raster", label, "pages", pages.length, "visible photos", expectedPhotos.join(","));
  return response.headers;
}

async function run() {
  let child;
  let browser;
  try {
    const { urls, snapshot } = await setup();
    child = spawn(process.execPath, [path.join(root, "server.js")], { env, stdio: "ignore" });
    for (let n = 0; n < 60; n++) {
      try { if ((await request("/api/health")).ok) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const before = await (await request(api)).json();
    assert.equal(before.offer.finalPrice, 2530.5);
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const page = await browser.newPage();
    await page.setViewport({ width: 360, height: 760, isMobile: true, hasTouch: true });
    await page.setCookie({ name: "aya_session", value: auth("QA"), url: base });
    page.on("dialog", dialog => dialog.accept());
    await page.goto(base + "/admin", { waitUntil: "domcontentloaded" });
    const update = async (index, price) => {
      await page.evaluate(id => editOffer(id), id);
      await page.evaluate((index, price) => {
        if (price != null) {
          const field = document.getElementById("flightPrice");
          field.value = price;
          field.dispatchEvent(new Event("input", { bubbles: true }));
          flights[0].price = price;
        }
        if (index != null) document.querySelectorAll('input[name="selectedHotel"]')[index].click();
      }, index, price);
      const saved = page.waitForResponse(r => r.url() === base + api && r.request().method() === "PUT");
      await page.evaluate(() => saveOffer());
      const response = await saved;
      assert.equal(response.status(), 200, await response.text());
      await page.evaluate(id => editOffer(id), id);
      const data = await (await request(api)).json();
      assert.equal(data.offer.id, id);
      assert.deepEqual(data.offer.hotels.flatMap(h => h.images), urls);
      assert.deepEqual(data.offer.proposalInput, snapshot);
      return data;
    };
    const oldLink = await page.evaluate(id => getPdfOfferUrl(id), id);
    const updated = await update(1, 1333);
    assert.equal(updated.offer.finalPrice, 2174.55);
    assert.equal(updated.offer.hotels.find(h => h.selected).name, names[1]);
    const client = await (await request("/api/offers/view/" + id)).text();
    const print = await (await request(api + "/print")).text();
    if (process.env.AYA_PDF_BASELINE === "1") {
      const response = await request(api + "/pdf");
      if (process.env.AYA_PDF_MATCHING_SNAPSHOT === "1") {
        assert.equal(response.status, 200);
        const pdf = execFileSync("pdftotext", ["-", "-"], { input: Buffer.from(await response.arrayBuffer()), encoding: "utf8" });
        assert.match(compact(pdf), /2171\.40/);
        assert.doesNotMatch(compact(pdf), /2174\.55/);
        console.log("REPRODUCED: saved Best Residence 2174.55, PDF used 2171.40 from the old flight price.");
      } else {
        assert.equal(response.status, 422);
        assert.equal((await response.json()).error, "AYA_HOTEL_OCCUPANCY_BLOCKED");
        assert(!print.includes(urls[3]));
        console.log("REPRODUCED: stale snapshot IDs prevented the PDF from matching saved hotels.");
      }
      assert(!response.headers.get("cache-control"));
      return;
    }
    const currentLink = await page.evaluate(id => getPdfOfferUrl(id), id);
    assert.notEqual(currentLink, oldLink);
    assert.equal(new URL(currentLink).searchParams.get("revision"), String(updated.offer.editorialRevision));
    assert.match(compact(client), /2174\.55/);
    assert.doesNotMatch(client, /provider\.example\.test/);
    assert(print.includes(urls[3]) && !print.includes(urls[6]));
    const best = await inspectPdf(api + "/pdf", names[1], ["2174.55"], [3,4,5], "best");
    assert.match(best.get("Cache-Control"), /no-store/);
    const bestName = best.get("Content-Disposition");
    const lake = await update(0, null);
    assert.equal(lake.offer.finalPrice, 2428.65);
    const latest = await inspectPdf(api + "/pdf", names[0], ["2428.65"], [0,1,2], "lake");
    assert.notEqual(latest.get("Content-Disposition"), bestName);
    const changedPrice = await update(null, 1330);
    assert.equal(changedPrice.offer.finalPrice, 2425.50);
    await inspectPdf(api + "/pdf", names[0], ["2425.50"], [0,1,2], "price-only");
    const floreasca = await update(2, 1333);
    assert.equal(floreasca.offer.finalPrice, 2533.65);
    await inspectPdf(api + "/pdf", names[2], ["2533.65"], [6,7,8], "floreasca");
    await inspectPdf(api + "/pdf?mode=comparison", null, ["2174.55", "2428.65", "2533.65"], colors.map((_, i) => i), "comparison");
    assert.equal((await request(api + "/print?version=" + updated.offerVersion)).status, 409);
    assert.equal((await request(api, { method: "PUT", user: "OTHER", data: { ...floreasca.offer, expectedVersion: floreasca.offerVersion } })).status, 403);
    const stale = await request(api, { method: "PUT", data: { ...updated.offer, expectedVersion: updated.offerVersion } });
    assert.equal(stale.status, 409);
    const sparse = structuredClone(floreasca.offer);
    sparse.hotels[2].occupancy = { adults: 2, children: 0, rooms: 1, confirmed: true };
    sparse.status = "ready";
    assert.equal((await request(api, { method: "PUT", data: { ...sparse, expectedVersion: floreasca.offerVersion } })).status, 422);
    const inconsistentFlight = structuredClone(floreasca.offer);
    inconsistentFlight.flights[0].outboundSegments[0].departure = "2020-12-01T10:55";
    assert.equal((await request(api, { method: "PUT", data: { ...inconsistentFlight, expectedVersion: floreasca.offerVersion } })).status, 422);
    console.log("PASS current selection, price-only and hotel-only updates, mobile revision link, immutable snapshot and agency/date/occupancy/version boundaries");
  } finally {
    if (browser) await browser.close();
    if (child?.exitCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      child.kill();
      await exited;
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
