"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const puppeteer = require("puppeteer");
const sharp = require("sharp");
const smartSelection = process.env.AYA_SMART_IMAGE_SELECTION === "1";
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
const names = ["One Lake Club II", "Best Residence", "ONE Luxury Apartments - Floreasca Towers"];
// Exact titles reported in the production export tail. URLs below are synthetic.
const observedFloreasca = [
  "Luxury apartment |One Floreasca Towers| Parking - Condominiums for Rent in Bucharest, Bucharest, Romania - Airbnb",
  "Luxury Apartment One Floreasca Towers Entire apartment (Bucharest) - Deals, Photos & Reviews",
  "ONE Luxury Apartments - Floreasca Towers, Bucharest (updated prices 2027)",
  "One Floreasca Towers - Residential Complex, 2nd District, Bucharest"
];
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
    currency: "EUR", selected: i === 2, images: smartSelection && i === 2 ? [] : urls.slice(i * 3, i * 3 + 3),
    occupancy: { adults: 3, children: 0, rooms: 1, confirmed: true },
    smartImportIntakeId: intakeId,
    ...(smartSelection ? { propertySourceIds: [`SRC-${i + 2}`],
      importedPrice: { kind: "operator", propertySourceId: `SRC-${i + 2}` },
      sourcePrice: [980, 738, 1080][i], sourceCurrency: "EUR", exchangeRate: 1 } : {})
  }));
  const candidateUrls = [];
  const archivedOptions = smartSelection ? await Promise.all(hotels.map(async (hotel, i) => {
    const source = k => `https://photos.example.test/hotel-${i}/${k}.jpg`;
    const labels = ["Exterior", "Lobby", "Apartment interior"];
    const imageCandidates = Array.from({ length: 15 }, (_, j) => {
      const wrongName = names[(i + 1) % names.length];
      let title = j < 3 ? `${hotel.name} — ${i === 1 && j > 0 ? "Photo" : labels[j]}`
        : j === 3 ? `${hotel.name} — Lobby`
        : j === 4 ? `${hotel.name} — Exterior and room`
        : `${wrongName} — Exterior`;
      if (i === 2) {
        title = ({ 2: observedFloreasca[2], 5: observedFloreasca[0], 6: observedFloreasca[1], 7: observedFloreasca[3],
          8: hotel.name + " II — Exterior", 9: hotel.name + " — 99 Other Street",
          10: hotel.name + " — Different penthouse room" })[j] || title;
      }
      const imageUrl = j === 3 ? source(0) + "?duplicate=1" : source(j);
      return { id: digest(imageUrl), imageUrl, thumbnailUrl: i === 2 ? source(0) : j === 3 ? source(0) : imageUrl,
        title, source: j === 3 ? "Aggregator" : hotel.name,
        sourcePage: "https://photos.example.test/listing/" + i, status: "CANDIDATE" };
    });
    candidateUrls[i] = await Promise.all(imageCandidates.slice(0, 3).map(async (candidate, j) => {
      const file = digest(candidate.imageUrl) + ".jpg";
      fs.copyFileSync(path.join(imagesDir, path.basename(urls[i * 3 + j])), path.join(imagesDir, file));
      return base + "/images/hotel-cache/" + file;
    }));
    return { ...hotel, propertyRate: { sourceId: `SRC-${i + 2}`, currency: "EUR" }, imageCandidates };
  })) : [];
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
  const sources = Array.from({ length: smartSelection ? 4 : 1 }, (_, i) => ({ sourceId: `SRC-${i + 1}` }));
  const body = JSON.stringify({ intakeId, mode: "GT63_SMART_IMPORT", sources, offerHotelOptions: archivedOptions });
  const originals = sources.map(({ sourceId }, i) => {
    const original = fs.readFileSync(path.join(imagesDir, path.basename(urls[i])));
    const filename = `source_${i + 1}.jpg`;
    fs.writeFileSync(path.join(archive, "original", filename), original);
    return { sourceId, filename, digest: digest(original) };
  });
  fs.writeFileSync(path.join(archive, "smart_import_response.json"), body);
  fs.writeFileSync(dbFile, JSON.stringify({ offers: [offer], activities: [],
    users: [{ id: "QA", agencyId: "AGY-AYA", name: "QA", role: "admin" }, { id: "OTHER", agencyId: "AGY-OTHER", role: "admin" }],
    smartImportPriceEvidenceV1: { [intakeId]: { agencyId: "AGY-AYA", records: [], archive: {
      version: 1, responseDigest: digest(body), originals
    } } } }));
  return { urls, candidateUrls, snapshot: JSON.parse(JSON.stringify(snapshot)) };
}

function compact(text) { return text.replace(/\s/g, "").replace(/,/g, "."); }

async function inspectPdf(route, selected, totals, expectedPhotos, label) {
  const response = await request(route);
  assert.equal(response.status, 200, await response.clone().text());
  const bytes = Buffer.from(await response.arrayBuffer());
  const text = execFileSync("pdftotext", ["-layout", "-", "-"], { input: bytes, encoding: "utf8" });
  if (selected) assert(compact(text).includes(compact(selected)), text);
  // Comparison prices may wrap within the last column beside longer hotel names.
  const textLines = text.split("\n");
  const priceColumn = textLines.find(line => line.includes("ОПЦИЯ") && line.includes("КРАЙНА"))?.indexOf("КРАЙНА");
  const comparisonPrices = priceColumn == null ? "" : textLines.map(line => line.slice(priceColumn - 1)).join("\n");
  for (const total of totals) assert(compact(text).includes(total) || compact(comparisonPrices).includes(total), text);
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
  const selectionActions = [];
  try {
    const { urls, candidateUrls, snapshot } = await setup();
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
    if (smartSelection) {
      await page.setRequestInterception(true);
      page.on("request", req => req.url().startsWith(base) ? req.continue() : req.abort());
      await page.evaluate(id => editOffer(id), id);
      for (let i = 0; i < names.length; i++) {
        const route = api + "/hotel-persistence/";
        const result = await (await request(route + "hotel-" + i + "/candidates")).json();
        assert.equal(result.candidates.length, 15);
        const expected = result.candidates.slice(0, 3).map(c => c.id).sort();
        assert.deepEqual(result.suggestions.map(c => c.candidateId).sort(), expected);
        assert(!result.suggestions.some(c => c.subject === "room"));
        const unknown = result.suggestions.filter(c => c.subject === "unknown");
        assert.equal(unknown.length, i === 1 ? 2 : i === 2 ? 1 : 0);
        if (i === 2) {
          const { suggestHotelImages } = require("../server/hotel-image-persistence-plan");
          const observed = [5, 6, 2, 7].map(index => result.candidates[index]);
          const hotel = { name: names[i] };
          const replay = suggestHotelImages(hotel, observed, "Букурещ");
          assert.deepEqual(replay, [{ candidateId: observed[2].id, subject: "unknown" }]);
          for (const candidate of result.candidates.slice(8, 11)) {
            assert.deepEqual(suggestHotelImages(hotel, [candidate], "Букурещ"), []);
          }
          console.log("PASS observed Floreasca titles: 1 plausible/unknown, 3 without exact property label; synthetic wrong property/address/room: 0/3");
        }
        const open = async () => {
          const button = `[data-persist-hotel-id="hotel-${i}"]`;
          await page.waitForSelector(button, { visible: true });
          await page.tap(button);
          await page.waitForSelector("dialog.hotel-image-review[open]");
        };
        await open();
        assert(await page.$eval("dialog[open]", dialog => dialog.scrollWidth <= dialog.clientWidth &&
          dialog.getBoundingClientRect().width <= innerWidth && getComputedStyle(dialog).color === "rgb(15, 23, 42)"));
        assert.equal(await page.$$eval("dialog[open] [data-image-candidate]", inputs => inputs.filter(input => input.value).length), 3 - unknown.length);
        assert.equal(await page.$$eval("dialog[open] [data-approved-gallery] img", imgs => imgs.length), i === 2 ? 0 : 3);
        if (i === 2) assert.match(await page.$eval("dialog[open] [data-approved-gallery]", el => el.textContent), /Няма одобрени снимки/);
        if (i === 0) {
          await page.tap('dialog[open] button[value="cancel"]');
          await page.waitForSelector("dialog.hotel-image-review", { hidden: true });
          assert.deepEqual((await (await request(api)).json()).offer.hotels[0].images, urls.slice(0, 3));
          await open();
        }
        const actions = 1 + unknown.length;
        for (const candidate of unknown) {
          assert.equal(await page.select(`[data-image-candidate="${candidate.candidateId}"]`, "interior").then(values => values[0]), "interior");
        }
        const saved = page.waitForResponse(r => r.url() === base + route + "images" && r.request().method() === "POST");
        await page.tap('dialog[open] button[value="save"]');
        const resultResponse = await saved;
        assert.equal(resultResponse.status(), 200, await resultResponse.text());
        const confirmation = resultResponse.request().postData();
        const body = JSON.parse(confirmation);
        assert.equal(body.confirmedHotelIdentity, true);
        assert.equal(body.replaceGallery, i !== 2);
        assert.deepEqual(body.candidates.map(item => item.candidateId).sort(),
          result.candidates.slice(0, 3).map(candidate => candidate.id).sort());
        const receipts = JSON.parse(fs.readFileSync(dbFile, "utf8")).activities
          .filter(event => event.metadata?.operationId === body.operationId);
        assert.equal(receipts.length, 1);
        assert.deepEqual(receipts[0].metadata.verifiedImages,
          body.candidates.map(({ candidateId, subject }) => ({ candidateId, subject })));
        selectionActions.push(actions);
        const confirmed = await resultResponse.json();
        assert.deepEqual(confirmed.offer.hotels[i].images.toSorted(), candidateUrls[i].toSorted());
        await page.waitForFunction(version => editingOfferVersion === version, {}, confirmed.offerVersion);
        const reopened = await (await request(route + "hotel-" + i + "/candidates")).json();
        assert.equal(reopened.candidates.filter(c => c.status === "VERIFIED").length, 3);
        assert.deepEqual(reopened.suggestions, []);
        await open();
        assert.match(await page.$eval("dialog[open]", dialog => dialog.textContent), /Няма нови предложения/);
        assert.equal(await page.$$eval("dialog[open] [data-approved-gallery] img", imgs => imgs.length), 3);
        await page.tap('dialog[open] button[value="cancel"]');
        await page.waitForSelector("dialog.hotel-image-review", { hidden: true });
      }
      urls.splice(0, urls.length, ...candidateUrls.flatMap(images => images));
      const saved = await (await request(api)).json();
      const foreign = { ...saved.offer, expectedVersion: saved.offerVersion };
      foreign.hotels[0].images = ["https://photos.example.test/bypass.jpg"];
      assert.equal((await request("/api/offers", { method: "POST", data: foreign })).status, 422);
      assert.equal((await request(api, { method: "PUT", data: foreign })).status, 422);
      const crossProperty = await (await request(api + "/hotel-persistence/hotel-1/candidates")).json();
      const specialized = { offerId: id, operationId: "cross-property-candidate-test", expectedVersion: saved.offerVersion,
        confirmedHotelIdentity: true, hotelId: "hotel-0", replaceGallery: true,
        candidates: [{ candidateId: crossProperty.candidates[0].id, hotelId: "hotel-0", subject: "exterior" }] };
      assert.equal((await request(api + "/hotel-persistence/images", { method: "POST", data: specialized })).status, 422);
      assert.deepEqual((await (await request(api)).json()).offer.hotels[0].images.toSorted(), candidateUrls[0].toSorted());
      assert.deepEqual(selectionActions, [1, 3, 2]);
      console.log("PASS shortlist 3/3/3, cancellation, replacement, mobile touch, 3 bypass guards");
      console.log("Actions after opening: baseline 5 per hotel, shortlist", selectionActions.join("/"));
    }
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
      assert.deepEqual(data.offer.hotels.flatMap(h => h.images).toSorted(), urls.toSorted());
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
    assert.doesNotMatch(client, /(?:provider|photos)\.example\.test/);
    if (smartSelection) assert(urls.every(url => client.includes(url)));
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
