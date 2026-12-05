"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHmac } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const puppeteer = require("puppeteer");
const { buildLegacyOfferPrintInput } = require("../gt63-core/legacy-offer-print-input");
const { optionPackageTotal } = require("../gt63-core/presentation-view-model");
const { offerRecordVersion } = require("../server/offer-record-version");

function documentPrices(text) {
  const lines = text.split("\n");
  const prices = new Set();
  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(/(?<![\d.,])(\d+[,.]\d{2})(?=[ \t]*EUR\b|[ \t]*$)/gu)) {
      const suffix = line.slice(match.index + match[0].length);
      const next = lines[index + 1] || "";
      // Comparison cells can wrap EUR onto the next line in the same column.
      const inline = /^[ \t]*EUR\b/u.test(suffix);
      const wrapped = [...next.matchAll(/\bEUR\b/gu)].some(currency => Math.abs(currency.index - match.index) <= 2);
      if (inline || wrapped) {
        prices.add(match[1].replace(".", ","));
      }
    }
  }
  return [...prices].sort();
}

test("PDF amount matching preserves boundaries between adjacent numbers", () => {
  assert.deepEqual(documentPrices("14\n101,51 EUR\n3\n12    101,52\nOK    EUR"), ["101,51", "101,52"]);
  assert.deepEqual(documentPrices("101,51\n                 EUR"), []);
});

test("one saved offer agrees with the half-cent oracle in Admin, HTML and all four PDFs", { timeout: 90000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aya-rounding-"));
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
  const secret = "local-rounding-fixture";
  Object.assign(process.env, {
    DATA_DIR: temp, DB_FILE: dbFile, LIVE_BASE_URL: origin, AUTH_SECRET: secret, BETA_AUTH_BYPASS: "false",
    GEMINI_API_KEY: "", SERPAPI_KEY: "", AIRPORT_CONFIG_FILE: path.join(temp, "airports.json"),
    OCR_PATTERN_CONFIG_FILE: path.join(temp, "ocr.json"), SOURCE_EVIDENCE_DIR: path.join(temp, "evidence")
  });
  const user = { id: "QA", agencyId: "QA", role: "admin", name: "Synthetic QA", email: "qa@example.test" };
  fs.writeFileSync(dbFile, JSON.stringify({ offers: [], users: [user], activities: [] }));
  const filename = path.resolve(__dirname, "../server.js");
  const harness = new Module(filename, module);
  harness.filename = filename;
  harness.paths = Module._nodeModulePaths(path.dirname(filename));
  harness._compile(fs.readFileSync(filename, "utf8") + "\nmodule.exports.fixtureApp = app;\n", filename);
  app = harness.exports.fixtureApp;

  const cents = [10099, 10100, 10101];
  const oracle = cents.map(value => Number((BigInt(value) * 1005n + 500n) / 1000n) / 100);
  assert.deepEqual(oracle, [101.49, 101.51, 101.52]);
  const hotels = cents.map((value, index) => ({
    id: `round-${index}`, name: `Round Hotel ${index}`, price: value / 100, selected: index === 0,
    occupancy: { adults: 2, children: 0, rooms: 1, childAges: [], confirmed: true }
  }));
  const source = {
    id: "QA-ROUNDING", status: "draft", flightPrice: 0, transferPrice: 0, markupPercent: 0.5,
    destination: "Synthetic", clientName: "QA", travelDates: "08.12.2099 - 15.12.2099",
    guests: "2 adults", currency: "EUR", hotels
  };
  // Supply an older proposal snapshot to prove that projection uses saved pricing.
  const proposalInput = buildLegacyOfferPrintInput(source);
  const authData = Buffer.from(JSON.stringify({ userId: user.id, exp: Date.now() + 120000 })).toString("base64url");
  const session = `${authData}.${createHmac("sha256", secret).update(authData).digest("base64url")}`;
  const create = await fetch(origin + "/api/offers", {
    method: "POST", headers: { Cookie: `aya_session=${session}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...source, proposalInput, proposalTemplate: proposalInput.proposalTemplate })
  });
  assert.equal(create.status, 200, await create.text());
  const readSaved = () => JSON.parse(fs.readFileSync(dbFile, "utf8")).offers[0];
  const saved = readSaved();
  assert.equal(saved.finalPrice, oracle[0]);
  assert.equal(saved.finalOverride, false);
  assert.deepEqual(saved.hotels.map(hotel => hotel.id), hotels.map(hotel => hotel.id));

  const { normalizeOffer } = harness.exports;
  const explicit = normalizeOffer({ ...source, finalPrice: 111.49 });
  const prices = offer => {
    const input = buildLegacyOfferPrintInput(offer);
    return input.hotelOptions.map(hotel => optionPackageTotal(hotel, input));
  };
  assert.deepEqual(prices(saved), oracle);
  assert.equal(explicit.finalOverride, true);
  assert.deepEqual(prices(explicit), [111.49, 111.51, 111.52]);
  const historical = { ...saved, finalPrice: 104.12 };
  delete historical.finalOverride;
  const original = JSON.stringify(historical);
  const legacyPrices = prices(historical).map(amount => Number(amount.toFixed(2)));
  assert.deepEqual(legacyPrices, [104.12, 104.13, 104.14]);
  assert.equal(JSON.stringify(historical), original);
  const reopened = normalizeOffer({ ...source, notes: "editorial only" }, historical);
  assert.equal(reopened.finalPrice, historical.finalPrice);
  assert.equal(Object.hasOwn(reopened, "finalOverride"), false);
  const sparseHistorical = { ...historical, flightPrice: undefined, transferPrice: undefined };
  assert.equal(normalizeOffer(source, sparseHistorical).finalPrice, historical.finalPrice);
  const repriced = normalizeOffer({ ...source, markupPercent: 1 }, historical);
  assert.equal(repriced.finalPrice, 102);
  assert.equal(repriced.finalOverride, false);
  assert.deepEqual(prices({ ...saved, flightPrice: 0, transferPrice: 0, flights: [{ price: 99 }], transfer: { price: 88 } }), oracle);
  assert.deepEqual(prices({ ...saved, flightPrice: null, transferPrice: undefined, flights: [{ price: 10 }], transfer: { price: 20 } }).slice(1), [131.66, 131.67]);

  const browser = await puppeteer.launch({ headless: true, pipe: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setCookie({ name: "aya_session", value: session, url: origin });
  await page.setRequestInterception(true);
  page.on("request", req => void (req.url().startsWith(origin + "/") || req.url().startsWith("data:") ? req.continue() : req.abort()));
  await page.goto(origin + "/admin");
  await page.waitForFunction(id => Boolean(getOfferById(id)), { timeout: 10000 }, saved.id);
  const adminPrices = await page.evaluate(values => values.map(value => {
    for (const [id, input] of Object.entries({ hotelPrice: value, flightPrice: 0, transferPrice: 0, markupPercent: 0.5, finalPrice: "" })) {
      document.getElementById(id).value = input;
    }
    return calculatePricing().final;
  }), cents.map(value => value / 100));
  assert.deepEqual(adminPrices, oracle);

  const labels = oracle.map(value => value.toFixed(2).replace(".", ","));
  await page.goto(`${origin}/api/offers/view/${saved.id}`);
  const htmlPrices = await page.$$eval(".v11-option-price strong", items => items.map(item => item.textContent.trim()));
  assert.deepEqual(htmlPrices, labels.map(value => value + " EUR"));

  for (const [mode, index] of [["selected", 0], ["selected", 1], ["selected", 2], ["comparison", 0]]) {
    const query = new URLSearchParams({ mode, version: offerRecordVersion(saved) });
    if (mode === "selected") query.set("selectedHotelId", hotels[index].id);
    const response = await fetch(`${origin}/api/offers/${saved.id}/pdf?${query}`);
    if (!response.ok) assert.fail(`${mode} ${index}: HTTP ${response.status} ${await response.text()}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
    const text = execFileSync("pdftotext", ["-layout", "-", "-"], { input: bytes, encoding: "utf8" });
    assert.deepEqual(documentPrices(text), mode === "selected" ? [labels[index]] : labels,
      text.split("\n").filter(line => /101|EUR/u.test(line)).join("\n"));
    console.log(`${mode} ${hotels[index].id}: ${documentPrices(text).join(" / ")} EUR (${bytes.length} bytes)`);
  }
  assert.equal(offerRecordVersion(readSaved()), offerRecordVersion(saved));
});
