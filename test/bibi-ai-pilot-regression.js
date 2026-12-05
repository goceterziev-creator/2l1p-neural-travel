"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash, createHmac } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const puppeteer = require("puppeteer");
const { buildLegacyOfferPrintInput } = require("../gt63-core/legacy-offer-print-input");
const { optionPackageTotal, packageTransport } = require("../gt63-core/presentation-view-model");

test("zero overrides stale components, missing amounts fall back, and adjustments survive", () => {
  const hotel = { price: 300 };
  const offer = { hotels: [hotel], flights: [{ price: 240, airline: "Synthetic Air" }],
    transfer: { price: 40, included: true }, markupPercent: 5, finalPrice: 570 };
  for (const [transferPrice, expected] of [[0, 0], [undefined, 40], [null, 40]]) {
    const input = buildLegacyOfferPrintInput({ ...offer, transferPrice });
    assert.equal(input.pricing.transferAmount, expected);
    assert.equal(optionPackageTotal(hotel, input), 570);
    assert.equal(optionPackageTotal({ price: 420 }, input), 696);
    assert.equal(packageTransport(input).externalTransfer.state, "included");
    assert.equal(optionPackageTotal(hotel, { ...input, pricing: { marginPercent: 5 } }), 609);
  }
  const input = buildLegacyOfferPrintInput({ ...offer, transferPrice: 0, flightPrice: 0, finalPrice: 0,
    transfer: { price: 40 } });
  assert.equal(optionPackageTotal(hotel, input), 315);
  assert.equal(packageTransport(input).flightIncluded, false);
  assert.equal(packageTransport(input).externalTransfer, null);
});

test("Bibi pilot: Admin Save zero transfer, reopen, choose hotels and verify prices and meals in HTML/PDF", { timeout: 90000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aya-bibi-pilot-"));
  const dbFile = path.join(temp, "db.json");
  let app;
  const server = http.createServer((req, res) => app(req, res));
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  });
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const secret = "local-bibi-fixture-only";
  const evidenceDir = path.join(temp, "evidence");
  Object.assign(process.env, {
    DATA_DIR: temp, DB_FILE: dbFile, SOURCE_EVIDENCE_DIR: evidenceDir, AUTH_SECRET: secret,
    LIVE_BASE_URL: origin, BETA_AUTH_BYPASS: "false", SERPAPI_KEY: "",
    AIRPORT_CONFIG_FILE: path.join(temp, "airports.json"), OCR_PATTERN_CONFIG_FILE: path.join(temp, "ocr.json")
  });
  const intakeId = "SMART-1234567890123-abcdef";
  const offer = {
    id: "QA-BIBI-001", agencyId: "QA", createdBy: "QA", status: "draft", destination: "Synthetic destination",
    clientName: "Synthetic client", currency: "EUR", guests: "2 adults", travelDates: "19.02.2099 - 22.02.2099",
    markupPercent: 5, flightPrice: 240, transferPrice: 40, finalPrice: 609, smartImportIntakeId: intakeId,
    flights: [{
      airline: "Synthetic Air", route: "SOF -> IST / IST -> SOF", price: 240,
      departure: "19.02.2099 16:00", arrival: "22.02.2099 15:10",
      outboundSegments: [{ from: "SOF", to: "IST", departure: "2099-02-19T16:00", arrival: "2099-02-19T18:30" }],
      inboundSegments: [{ from: "IST", to: "SOF", departure: "2099-02-22T14:55", arrival: "2099-02-22T15:10" }]
    }],
    hotels: [300, 420].map((price, i) => ({
      id: `bibi-${i}`, name: `Synthetic Hotel ${i + 1}`, price, selected: i === 0,
      meal: i === 0 ? (process.env.BIBI_UNKNOWN_MEAL === "1" ? "" : "Half Board") : "Breakfast and dinner",
      smartImportIntakeId: intakeId, occupancy: { adults: 2, children: 0, childAges: [], rooms: 1, confirmed: true }
    }))
  };
  offer.proposalInput = buildLegacyOfferPrintInput(offer);
  offer.proposalTemplate = offer.proposalInput.proposalTemplate;
  const archiveRoot = path.join(evidenceDir, "offers", intakeId);
  const originalDir = path.join(archiveRoot, "original");
  fs.mkdirSync(originalDir, { recursive: true });
  const original = "Synthetic evidence bytes";
  const archived = JSON.stringify({ mode: "GT63_SMART_IMPORT", intakeId, sources: [{ sourceId: "SRC-1" }] });
  const digest = value => createHash("sha256").update(value).digest("hex");
  fs.writeFileSync(path.join(originalDir, "source_1.txt"), original);
  fs.writeFileSync(path.join(archiveRoot, "smart_import_response.json"), archived);
  const evidence = { [intakeId]: { agencyId: "QA", records: [], archive: {
    version: 1, responseDigest: digest(archived), originals: [{ sourceId: "SRC-1", filename: "source_1.txt", digest: digest(original) }]
  } } };
  fs.writeFileSync(dbFile, JSON.stringify({
    offers: [offer], users: [{ id: "QA", agencyId: "QA", role: "admin", name: "Synthetic QA" }],
    activities: [], smartImportPriceEvidenceV1: evidence
  }));
  const filename = path.resolve(__dirname, "../server.js");
  const harness = new Module(filename, module);
  harness.filename = filename;
  harness.paths = Module._nodeModulePaths(path.dirname(filename));
  harness._compile(fs.readFileSync(filename, "utf8") + "\nmodule.exports.fixtureApp = app;\n", filename);
  app = harness.exports.fixtureApp;

  const browser = await puppeteer.launch({ headless: true, pipe: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = Buffer.from(JSON.stringify({ userId: "QA", exp: Date.now() + 120000 })).toString("base64url");
  await page.setCookie({ name: "aya_session", value: `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`, url: origin });
  await page.setRequestInterception(true);
  page.on("request", req => void (req.url().startsWith(origin + "/") ? req.continue() : req.abort()));
  page.on("dialog", dialog => void dialog.accept());
  await page.goto(origin + "/admin");
  await page.waitForFunction(id => Boolean(getOfferById(id)), { timeout: 10000 }, offer.id);
  await page.evaluate(id => editOffer(id), offer.id);
  await page.$eval("#transferPrice", input => {
    input.value = "0";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.$eval("#finalPrice", input => { input.value = ""; });
  const route = `/api/offers/${offer.id}`;
  const updated = page.waitForResponse(response => response.url() === origin + route && response.request().method() === "PUT", { timeout: 10000 });
  await page.click("#saveOfferBtn");
  const res = await updated;
  assert.equal(res.status(), 200, await res.text());
  assert.equal(res.request().postData() && JSON.parse(res.request().postData()).transferPrice, 0);
  const { offer: saved, offerVersion } = await res.json();
  assert.equal(saved.transferPrice, 0);
  assert.equal(saved.proposalInput.transfer.price, 40);
  assert.equal(saved.finalPrice, 567);
  await page.evaluate(id => editOffer(id), offer.id);
  assert.equal(await page.$eval("#transferPrice", input => input.value), "0.00");

  await page.goto(origin + "/api/offers/view/" + offer.id);
  const displayed = await page.$$eval(".v11-option-price strong", items => items.map(item => item.textContent.trim()));
  assert.deepEqual(displayed, ["567,00 EUR", "693,00 EUR"]);
  const unknown = process.env.BIBI_UNKNOWN_MEAL === "1";
  assert.match(await page.$eval(".js-selected-option-meal", el => el.textContent), unknown ? /Хранене за потвърждение/u : /Полупансион/u);
  if (unknown) {
    const query = new URLSearchParams({mode:"selected",selectedHotelId:"bibi-0",version:offerVersion});
    const result = await fetch(`${origin}${route}/pdf?${query}`);
    assert.equal(result.status,200);
    const bytes=Buffer.from(await result.arrayBuffer());
    assert.equal(bytes.subarray(0,4).toString(),"%PDF");
    const content=execFileSync("pdftotext",["-","-"],{input:bytes,encoding:"utf8"}).replace(/\s/gu,"");
    assert.match(content,/Храненезапотвърждение/u);
    console.log("Bibi unknown meal selected PDF verified");
  }
  await page.click('.v11-prefer-option[data-option-id="bibi-1"]');
  assert.match(await page.$eval(".js-selected-option-price", item => item.textContent), /693,00 EUR/u);
  assert.match(await page.$eval(".js-selected-option-meal", el => el.textContent), /Закуска и вечеря/u);
  for (const [mode, expected] of [["selected", [false, true]], ["comparison", [true, true]]]) {
    const query = new URLSearchParams({ mode, selectedHotelId: "bibi-1", version: offerVersion });
    const result = await fetch(`${origin}${route}/pdf?${query}`);
    assert.equal(result.status, 200);
    const bytes = Buffer.from(await result.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
    const content = execFileSync("pdftotext", ["-", "-"], { input: bytes, encoding: "utf8" }).replace(/\s/gu, "");
    for (const [i, price] of ["567", "693"].entries()) assert.equal(content.includes(`${price},00EUR`), expected[i]);
    assert.doesNotMatch(content, /(?:609|735),00EUR/u);
    assert.match(content, /Закускаивечеря/u, `${mode}: selected hotel meal missing`);
    if (mode === "comparison") assert.match(content, unknown ? /Храненезапотвърждение/u : /Полупансион/u, "comparison: first hotel meal missing");
    console.log(`Bibi pilot ${mode} PDF verified (${bytes.length} bytes)`);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(dbFile)).smartImportPriceEvidenceV1, evidence);
});
