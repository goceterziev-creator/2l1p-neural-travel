"use strict";
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const puppeteer = require("puppeteer");
const { buildLegacyOfferPrintInput } = require("../gt63-core/legacy-offer-print-input");

async function historical() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aya-pr81-historical-"));
  const dbFile = path.join(temp, "db.json");
  let app, browser;
  const server = http.createServer((req, res) => app(req, res));
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const secret = "local-pr81-history";
    Object.assign(process.env, {
      DATA_DIR: temp, DB_FILE: dbFile, LIVE_BASE_URL: origin, AUTH_SECRET: secret,
      BETA_AUTH_BYPASS: "false", GEMINI_API_KEY: "", SERPAPI_KEY: "",
      AIRPORT_CONFIG_FILE: path.join(temp, "airports.json"),
      OCR_PATTERN_CONFIG_FILE: path.join(temp, "ocr.json"), SOURCE_EVIDENCE_DIR: path.join(temp, "evidence")
    });
    const offer = {
      id: "QA-PR81-HISTORICAL", agencyId: "QA", createdBy: "QA", status: "draft",
      destination: "Synthetic", clientName: "QA", currency: "EUR", guests: "2 adults",
      travelDates: "08.12.2099 - 15.12.2099", notes: "Before Notes edit",
      finalPrice: 104.12, basePrice: 101, hotelPrice: 101, markupPercent: 0.5,
      flightPrice: 0, transferPrice: 0,
      flights: [{ airline: "Synthetic Air", route: "SOF -> IST / IST -> SOF", price: 40,
        departure: "08.12.2099 16:00", arrival: "15.12.2099 15:10",
        outboundSegments: [{ from: "SOF", to: "IST", departure: "2099-12-08T16:00", arrival: "2099-12-08T18:30" }],
        inboundSegments: [{ from: "IST", to: "SOF", departure: "2099-12-15T14:55", arrival: "2099-12-15T15:10" }] }],
      hotels: [{ id: "qa-history-hotel", name: "Synthetic Hotel", price: 101, selected: true,
        occupancy: { adults: 2, children: 0, rooms: 1, childAges: [], confirmed: true } }]
    };
    offer.proposalInput = buildLegacyOfferPrintInput(offer);
    offer.proposalTemplate = offer.proposalInput.proposalTemplate;
    const user = { id: "QA", agencyId: "QA", role: "admin", name: "Synthetic QA", email: "qa@example.test" };
    const alternate = { ...offer, id: "QA-PR81-MULTI", hotels: [
      ...offer.hotels, { id: "qa-history-hotel-2", name: "Synthetic Alternate 2", price: 109, selected: false },
      { id: "qa-history-hotel-3", name: "Synthetic Alternate 3", price: 128, selected: false }
    ] };
    alternate.proposalInput = buildLegacyOfferPrintInput(alternate);
    const sparse = { ...offer, id: "QA-PR81-MISSING", finalPrice: 141.71, basePrice: 141 };
    delete sparse.flightPrice;
    sparse.proposalInput = buildLegacyOfferPrintInput(sparse);
    fs.writeFileSync(dbFile, JSON.stringify({ offers: [offer, alternate, sparse], users: [user], activities: [] }));
    const filename = path.resolve(__dirname, "../server.js");
    const harness = new Module(filename, module);
    harness.filename = filename;
    harness.paths = Module._nodeModulePaths(path.dirname(filename));
    harness._compile(fs.readFileSync(filename, "utf8") + "\nmodule.exports.fixtureApp = app;\n", filename);
    app = harness.exports.fixtureApp;

    const data = Buffer.from(JSON.stringify({ userId: user.id, exp: Date.now() + 120000 })).toString("base64url");
    const token = `${data}.${createHmac("sha256", secret).update(data).digest("base64url")}`;
    browser = await puppeteer.launch({ headless: true, pipe: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const page = await browser.newPage();
    const dialogs = [];
    page.on("dialog", dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
    await page.setCookie({ name: "aya_session", value: token, url: origin });
    await page.setRequestInterception(true);
    page.on("request", req => void (req.url().startsWith(origin + "/") || req.url().startsWith("data:") ? req.continue() : req.abort()));
    const record = id => JSON.parse(fs.readFileSync(dbFile, "utf8")).offers.find(row => row.id === id);
    const ui = () => page.evaluate(() => ({
      final: calculatePricing().final, flight: Number($("flightPrice").value), notes: $("notes").value
    }));
    const open = async id => {
      await page.evaluate(id => editOffer(id), id);
      await page.waitForFunction(id => editingOfferId === id, { timeout: 10000 }, id);
      return ui();
    };
    const field = (id, value) => page.$eval("#" + id, (input, value) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
    const save = async id => {
      const pending = page.waitForResponse(item => item.url() === origin + "/api/offers/" + id &&
        item.request().method() === "PUT", { timeout: 10000 });
      const [response] = await Promise.all([pending, page.evaluate(() => saveOffer())]).catch(error => {
        throw new Error(error.message + "; dialogs: " + JSON.stringify(dialogs));
      });
      const body = await response.json();
      assert.equal(response.status(), 200, JSON.stringify(body));
      await page.waitForFunction(() => !editingOfferId);
      return { payload: JSON.parse(response.request().postData()), body };
    };
    const stable = ({ notes, updatedAt, editorialRevision, ...other }) => other;
    const initial = record(offer.id);
    await page.goto(origin + "/admin");
    await page.waitForFunction(id => Boolean(getOfferById(id)), { timeout: 10000 }, offer.id);
    assert.deepEqual(await open(offer.id), { final: 104.12, flight: 0, notes: initial.notes });
    // Builder round-trips must not replace the explicit zero with the unchanged component.
    await page.evaluate(() => updateAutoPrice());
    assert.equal((await ui()).flight, 0);
    for (const [index, notes] of [initial.notes, "First Notes edit", "Second Notes edit", "Third Notes edit"].entries()) {
      if (index) await field("notes", notes);
      const { payload, body } = await save(offer.id);
      assert.deepEqual(Object.keys(payload).sort(), ["expectedVersion", "notes"]);
      assert.deepEqual(stable(record(offer.id)), stable(initial));
      assert.equal(record(offer.id).editorialRevision, index + 1);
      assert.equal(body.offer.notes, notes);
      assert.equal(body.offer.flights[0].price, 40);
      assert.equal(Object.hasOwn(body.offer, "finalOverride"), false);
      assert.deepEqual(await open(offer.id), { final: 104.12, flight: 0, notes });
      console.log(index ? "PASS Notes-only Save " + index + ", DB and Reopen" : "PASS no-op Save, DB and Reopen");
    }

    await page.evaluate(() => cancelEdit());
    const previousMulti = record(alternate.id);
    await open(alternate.id);
    await field("notes", "Multi-hotel note");
    await save(alternate.id);
    assert.deepEqual(stable(record(alternate.id)), stable(previousMulti));
    assert.deepEqual(record(alternate.id).hotels.map(x => x.price), [101, 109, 128]);
    console.log("PASS multi-hotel persisted-record identity");

    await open(offer.id);
    await field("finalPrice", "123.45");
    assert.equal((await ui()).final, 123.45);
    const explicit = await save(offer.id);
    assert.equal(explicit.payload.flightPrice, 0);
    assert.equal(record(offer.id).flightPrice, 0);
    assert.equal(record(offer.id).flights[0].price, 40);
    assert.equal(record(offer.id).finalPrice, 123.45);
    assert.equal(record(offer.id).finalOverride, true);
    console.log("PASS explicit operator override preserves flight zero");

    await open(offer.id);
    await field("flightPrice", "20");
    assert.equal((await ui()).flight, 20);
    const flightEdit = await save(offer.id);
    assert.equal(flightEdit.payload.flightPrice, 20);
    assert.equal(record(offer.id).flightPrice, 20);
    assert.equal(record(offer.id).flights[0].price, 40);
    console.log("PASS explicit operator flight change");

    assert.equal((await open(sparse.id)).flight, 40);
    await field("notes", "Missing amount note");
    await save(sparse.id);
    assert.equal(Object.hasOwn(record(sparse.id), "flightPrice"), false);
    assert.equal((await open(sparse.id)).flight, 40);
    await field("markupPercent", "1");
    assert.equal((await ui()).final, 142.41);
    await save(sparse.id);
    assert.equal(record(sparse.id).flightPrice, 40);
    assert.equal(record(sparse.id).finalPrice, 142.41);
    const normalized = harness.exports.normalizeOffer({ ...sparse, flightPrice: null }, sparse);
    assert.equal(normalized.flightPrice, 40);
    console.log("PASS truly missing flight amount falls back to component");

    const bound = { ...offer, flights: [{ ...offer.flights[0], importedFlightPrice: { kind: "source-total" } }] };
    assert.equal(harness.exports.normalizeOffer(bound, bound).flightPrice, 0);
    assert.throws(() => harness.exports.normalizeOffer({ ...bound, flightPrice: 20 }, bound),
      error => error.status === 422 && error.details?.code === "FLIGHT_PRICE_TOTAL_MISMATCH");
    const put = async (version, cookie) => fetch(origin + "/api/offers/" + offer.id, {
      method: "PUT", headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
      body: JSON.stringify({ expectedVersion: version, notes: "must not save" })
    });
    const guarded = record(offer.id);
    assert.equal((await put("stale-version", `aya_session=${token}`)).status, 409);
    assert.equal((await put("stale-version")).status, 401);
    assert.deepEqual(record(offer.id), guarded);
    console.log("PASS newer versions and authorization guard Notes-only Save");
    return 0;
  } finally {
    try { if (browser) await browser.close(); } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
}

historical().then(code => { process.exitCode = code; }).catch(error => {
  console.error(JSON.stringify({ step: "Verdict", status: "FAIL", reason: error.stack }));
  process.exitCode = 1;
});
