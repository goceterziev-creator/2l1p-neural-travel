"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { Duplex } = require("node:stream");
const { test } = require("node:test");
const vm = require("node:vm");
const puppeteer = require("puppeteer");
const view = require("../gt63-core/presentation-view-model");
const { buildLegacyOfferPrintInput } = require("../gt63-core/legacy-offer-print-input");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aya-commercial-"));
const dbFile = path.join(temp, "db.json");
const secret = crypto.randomBytes(32).toString("hex");
Object.assign(process.env, {
  DATA_DIR: temp,
  SOURCE_EVIDENCE_DIR: path.join(temp, "evidence"),
  DB_FILE: dbFile,
  AIRPORT_CONFIG_FILE: path.join(temp, "airports.json"),
  OCR_PATTERN_CONFIG_FILE: path.join(temp, "ocr.json"),
  SERPAPI_KEY: "",
  AUTH_SECRET: secret,
  BETA_AUTH_BYPASS: "false",
  LIVE_BASE_URL: "https://aya.example.test"
});
process.on("exit", () => fs.rmSync(temp, { recursive: true, force: true }));

const filename = path.resolve(__dirname, "../server.js");
const harness = new Module(filename, module);
harness.filename = filename;
harness.paths = Module._nodeModulePaths(path.dirname(filename));
harness._compile(fs.readFileSync(filename, "utf8") + `
module.exports.commercial = { app, normalizeHotelTextToBulgarian, enrichHotelImportFallbacks,
  normalizeOffer, withBulgarianOfferFlightDisplay, renderOfferHtml, renderGt63PrintOfferHtml,
  extractFlightBaggageSummary };
`, filename);
const api = harness.exports.commercial;
const technical = "Return the rooms left as JSON; the required property is missing.";
const baggage = "2 personal items; 2 carry-on bags Max weight: 8 kg, 23 × 40 × 55 cm; 2 checked bags Max weight: 23 kg";
const occupancy = { adults: 2, children: 0, rooms: 1, confirmed: true };
const hotels = [
  { id: "p", name: "Synthetic Hotel A", roomsLeft: technical, price: 4087.21, stars: "4", selected: true },
  { id: "a", name: "Synthetic Apartment B", roomsLeft: "Only 2 rooms left", price: 3339.25, stars: "4", rating: "9.4" },
  { id: "s", name: "Synthetic Resort C", roomsLeft: "<null />", price: 6367.17 }
].map(hotel => ({ ...hotel, area: "Synthetic", meal: "Breakfast", occupancy }));

function offerFixture() {
  return {
    id: "QA-COMMERCIAL", destination: "Synthetic", status: "draft", markupPercent: 5,
    travelDates: "08.12.2099 - 15.12.2099", guests: "2 adults", currency: "EUR", flightPrice: 620.17,
    flights: [{
      airline: "QA Airline", baggage, price: 620.17, route: "SOF -> MXP / MXP -> SOF",
      outboundSegments: [{ from: "SOF", to: "MXP", departure: "2099-12-08T07:30", arrival: "2099-12-08T09:00" }],
      inboundSegments: [{ from: "MXP", to: "SOF", departure: "2099-12-15T10:00", arrival: "2099-12-15T13:00" }]
    }],
    hotels: structuredClone(hotels)
  };
}

test("Smart Import normalization, save and legacy readback keep only evidenced availability", () => {
  const parsed = hotels.map(hotel => api.enrichHotelImportFallbacks(api.normalizeHotelTextToBulgarian(hotel), hotel));
  assert.deepEqual(parsed.map(hotel => hotel.roomsLeft), ["", "2", ""]);
  const source = offerFixture();
  source.proposalInput = buildLegacyOfferPrintInput(source);
  const saved = api.normalizeOffer(source);
  assert.deepEqual(saved.hotels.map(hotel => hotel.roomsLeft), ["", "2", ""]);
  assert.deepEqual(saved.proposalInput.hotelOptions.map(hotel => hotel.roomsLeft), ["", "2", ""]);
  const before = structuredClone(source);
  const reopened = api.withBulgarianOfferFlightDisplay(source);
  assert.deepEqual(reopened.hotels.map(hotel => hotel.roomsLeft), ["", "2", ""]);
  assert.deepEqual(source, before);
  for (const value of [null, undefined, "", [], {}, false, "null", "<null />", "Not specified", technical]) {
    assert.equal(view.normalizeRoomsLeft(value), "");
  }
  assert.equal(view.roomsLeftLabel(0), "Няма свободни стаи");
  assert.equal(view.roomsLeftLabel("sold out"), "Няма свободни стаи");
  assert.equal(view.roomsLeftLabel("Only 2 left"), "Остават 2 стаи");
  assert.equal(view.numericStars({ name: "Anonymous Property", accommodationType: "apartment", stars: 4, qualityRating: 4 }), "");
  assert.equal(view.numericStars({ name: "Anonymous Property", rating: 4, qualityRating: 4 }), "");
});

test("client HTML, selected print and comparison preserve price, selection, baggage and category", async () => {
  const source = offerFixture();
  source.proposalInput = buildLegacyOfferPrintInput(source);
  source.proposalInput.proposalTemplate.selected = "multi-hotel";
  source.proposalTemplate = { selected: "multi-hotel" };
  const saved = api.normalizeOffer(source);
  for (const token of ["8 кг", "23 × 40 × 55 см", "23 кг"]) {
    assert.ok(api.extractFlightBaggageSummary(baggage).includes(token));
    assert.ok(saved.flights[0].baggage.includes(token));
  }
  for (const [index, amount] of [4942.75, 4157.39, 7336.71].entries()) {
    const selection = { selectedHotelId: hotels[index].id };
    const formatted = view.money(amount).replace(/\s/gu, "");
    const client = await api.renderOfferHtml(saved, selection);
    const print = api.renderGt63PrintOfferHtml(saved, selection);
    for (const document of [client, print]) {
      assert.ok(document.includes(hotels[index].name));
      assert.ok(document.replace(/\s/gu, "").includes(formatted), formatted);
      assert.ok(document.includes("8 кг") && document.includes("23 кг"));
      assert.doesNotMatch(document, /required property is missing|&lt;null\s*\/&gt;/iu);
    }
    if (index === 1) {
      assert.ok(print.includes("Остават 2 стаи"));
      assert.ok(print.includes("Категорията не е посочена"));
      assert.doesNotMatch(print, /Категория: 4 звезди/u);
    }
  }
  const legacy = api.renderGt63PrintOfferHtml(source, { selectedHotelId: "s" });
  assert.doesNotMatch(legacy, /required property is missing|&lt;null\s*\/&gt;/iu);
  const compare = api.renderGt63PrintOfferHtml(saved, { mode: "comparison", selectedHotelId: "a" });
  for (const hotel of hotels) assert.ok(compare.includes(hotel.name));
  assert.ok(compare.includes("Сравнително издание"));
});

test("selected print produces an actual PDF from synthetic content without network", async () => {
  const source = api.normalizeOffer(offerFixture());
  const print = api.renderGt63PrintOfferHtml(source, { selectedHotelId: "a" });
  const browser = await puppeteer.launch({ headless: true, pipe: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const page = await browser.newPage();
    const clientSource = offerFixture();
    clientSource.proposalInput = buildLegacyOfferPrintInput(clientSource);
    clientSource.proposalInput.proposalTemplate.selected = "multi-hotel";
    clientSource.proposalTemplate = { selected: "multi-hotel" };
    const client = await api.renderOfferHtml(api.normalizeOffer(clientSource));
    const clientUrl = "https://aya.example.test/offer/QA-COMMERCIAL";
    await page.setRequestInterception(true);
    page.on("request", request => {
      if (request.url() === clientUrl) return request.respond({ contentType: "text/html; charset=utf-8", body: client });
      return request.url().startsWith("data:") ? request.continue() : request.abort();
    });
    await page.goto(clientUrl);
    await page.click('.v11-prefer-option[data-option-id="a"]');
    assert.equal(new URL(page.url()).searchParams.get("selectedHotelId"), "a");
    const whatsapp = await page.$eval(".js-selected-option-whatsapp", link => link.href);
    const link = new URL(whatsapp);
    assert.equal(link.hostname, "wa.me");
    const message = link.searchParams.get("text");
    assert.ok(message.includes("Synthetic Apartment B"));
    assert.ok(message.includes("selectedHotelId=a"));
    assert.ok(message.replace(/\s/gu, "").includes("4157,39"));
    assert.ok(message.includes("08.12.2099") && message.includes("15.12.2099"));
    await page.setContent(print);
    const bytes = Buffer.from(await page.pdf({ printBackground: true }));
    assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
    const script = fs.readFileSync(path.resolve(__dirname, "../scripts/print-presentation-route-regression.js"), "utf8");
    const pdf = vm.createContext({ Buffer, zlib: require("node:zlib") });
    vm.runInContext(script.slice(script.indexOf("function flateStreams("), script.indexOf("function assertValidPdf(")), pdf);
    const rendered = pdf.extractPdfText(bytes).compactText;
    for (const token of ["SyntheticApartmentB", "8кг", "23кг", "23×40×55см", "4157,39"]) assert.ok(rendered.includes(token), token);
    assert.doesNotMatch(rendered, /requiredpropertyismissing|<null\s*\/>/iu);
  } finally {
    await browser.close();
  }
});

// Feed the real HTTP parser with an in-memory stream. Express runs its normal
// routing, auth, and persistence stack without binding to a network port.
function request(method, url, userId, payload) {
  const body = payload ? JSON.stringify(payload) : "";
  const session = userId && Buffer.from(JSON.stringify({ userId, exp: Date.now() + 60000 })).toString("base64url");
  const cookie = session && `aya_session=${session}.${crypto.createHmac("sha256", secret).update(session).digest("base64url")}`;
  const headers = [`${method} ${url} HTTP/1.1`, "Host: aya.example.test", "Connection: close",
    ...(cookie ? [`Cookie: ${cookie}`] : []),
    ...(body ? ["Content-Type: application/json", `Content-Length: ${Buffer.byteLength(body)}`] : [])];
  return new Promise((resolve, reject) => {
    const chunks = [];
    const stream = new Duplex({
      read() {},
      write(chunk, encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      }
    });
    const timer = setTimeout(() => stream.destroy(new Error(`Request stalled: ${method} ${url}`)), 3000);
    stream.on("error", reject);
    stream.on("finish", () => {
      clearTimeout(timer);
      const [head, ...parts] = Buffer.concat(chunks).toString("utf8").split("\r\n\r\n");
      const responseBody = parts.join("\r\n\r\n");
      const status = Number(head.split(" ")[1]);
      resolve({ status, body: responseBody, json: /content-type: application\/json/i.test(head) ? JSON.parse(responseBody) : null });
      stream.destroy();
    });
    const server = http.createServer(api.app);
    server.emit("connection", stream);
    stream.push(headers.join("\r\n") + "\r\n\r\n" + body);
  });
}

test("authenticated readback and sale stay agency-scoped and the removed public route cannot write", async () => {
  const offer = { ...api.normalizeOffer(offerFixture()), id: "QA-COMMERCIAL", agencyId: "QA", createdBy: "QA" };
  offer.hotels[0].roomsLeft = technical;
  const other = { ...offer, id: "QA-OTHER", agencyId: "OTHER", createdBy: "OTHER" };
  const users = ["QA", "OTHER"].map(id => ({ id, agencyId: id, role: "admin", name: id, email: `${id}@example.test` }));
  fs.writeFileSync(dbFile, JSON.stringify({ offers: [offer, other], users, activities: [] }));
  const snapshot = () => fs.readFileSync(dbFile, "utf8");
  const route = "/api/offers/QA-COMMERCIAL";
  const stats = "/api/offers/stats/summary";
  const before = snapshot();
  assert.equal((await request("GET", route, "QA")).json.offer.hotels[0].roomsLeft, "");
  for (const [user, expected] of [[null, 401], ["QA", 404], ["OTHER", 404]]) {
    const result = await request("POST", route + "/book", user);
    assert.equal(result.status, expected);
    assert.doesNotMatch(result.body, /bookedRevenue|markupPercent|flightPrice|editorialRevision/);
  }
  assert.equal((await request("GET", stats)).status, 401);
  assert.equal((await request("PATCH", route + "/status", null, { status: "booked" })).status, 401);
  assert.equal((await request("PATCH", route + "/status", "OTHER", { status: "booked" })).status, 403);
  assert.equal(snapshot(), before);
  const otherStats = (await request("GET", stats, "OTHER")).json;
  const updated = await request("PUT", route, "QA", {
    ...offerFixture(), expectedVersion: (await request("GET", route, "QA")).json.offerVersion
  });
  assert.equal(updated.status, 200, updated.body);
  assert.deepEqual(updated.json.offer.hotels.map(hotel => hotel.roomsLeft), ["", "2", ""]);
  const comparison = await request("GET", route + "/print?mode=comparison&selectedHotelId=a");
  assert.equal(comparison.status, 200, comparison.body);
  assert.match(comparison.body, /Сравнително издание/u);
  const sold = await request("PATCH", route + "/status", "QA", { status: "booked" });
  assert.equal(sold.status, 200, sold.body);
  assert.ok(sold.json.offer.bookedAt);
  assert.equal((await request("GET", stats, "QA")).json.bookedRevenue, 4942.75);
  assert.deepEqual((await request("GET", stats, "OTHER")).json, otherStats);
  const saved = JSON.parse(snapshot());
  assert.equal(saved.offers[1].status, "draft");
  assert.equal(saved.activities.filter(event => event.type === "status_changed").length, 1);
});

test("checkout Save and Reopen preserve evidence while accepting confirmed zero-child completion", async () => {
  const { checkoutRecord } = require("../server/smart-import-price-binding");
  const intakeId = "SMART-1234567890123-abcdef";
  const agencyId = "QA";
  const records = [];
  const offer = offerFixture();
  offer.hotels = offer.hotels.map((hotel, index) => {
    const sourceId = `SRC-${index + 1}`;
    const parsed = {
      ...hotel, sourceId, room: "Synthetic double", nights: 14, priceRole: "stay_total",
      priceLabel: "Total", priceText: `EUR ${hotel.price}`, pageKind: "checkout", currency: "EUR",
      occupancy: { adults: 2, rooms: 1, children: index === 2 ? 0 : null, childAges: index === 0 ? null : [] }
    };
    const record = checkoutRecord({ hotel: parsed, parsed, intakeId, agencyId, source: { sourceId, sourceType: "hotel" } });
    assert.ok(record);
    records.push(record);
    return {
      ...parsed, sourcePrice: parsed.price, sourceCurrency: "EUR", exchangeRate: 1,
      importedPrice: { kind: "checkout", version: record.version, referenceId: record.referenceId, intakeId, sourceId }
    };
  });

  offer.smartImportIntakeId = intakeId;
  const archiveRoot = path.join(temp, "evidence", "offers", intakeId);
  fs.mkdirSync(path.join(archiveRoot, "original"), { recursive: true });
  const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
  const originals = records.map(({ sourceId }, index) => {
    const filename = `source_${index + 1}.txt`;
    const content = `Synthetic checkout evidence for ${sourceId}`;
    fs.writeFileSync(path.join(archiveRoot, "original", filename), content);
    return { sourceId, filename, digest: digest(content) };
  });
  const archived = JSON.stringify({
    intakeId, mode: "GT63_SMART_IMPORT", sources: originals.map(({ sourceId }) => ({ sourceId }))
  });
  const archiveFile = path.join(archiveRoot, "smart_import_response.json");
  fs.writeFileSync(archiveFile, archived);
  const evidence = { [intakeId]: { agencyId, records, archive: { version: 1, originals, responseDigest: digest(archived) } } };
  const users = [agencyId, "OTHER"].map(id => ({ id, agencyId: id, role: "admin", name: id }));
  fs.writeFileSync(dbFile, JSON.stringify({ offers: [], users, activities: [], smartImportPriceEvidenceV1: evidence }));

  // Clearing the visually empty ages input produces null even with [] in the source.
  offer.hotels[1].occupancy.childAges = null;
  const created = await request("POST", "/api/offers", agencyId, offer);
  assert.equal(created.status, 200, created.body);
  const route = `/api/offers/${created.json.offer.id}`;
  const read = await request("GET", route, agencyId);
  assert.equal(read.status, 200, read.body);
  assert.deepEqual(read.json.offer.hotels.map(hotel => hotel.occupancy.children), [null, null, 0]);
  const update = { ...read.json.offer, expectedVersion: read.json.offerVersion };
  const updateHotel = (body, index, occupancy) => Object.assign(body.hotels[index].occupancy, occupancy);

  async function rejected(method, url, user, change, status, code, index, fields) {
    const before = fs.readFileSync(dbFile);
    const body = structuredClone(update);
    change(body);
    const result = await request(method, url, user, body);
    assert.equal(result.status, status, result.body);
    if (code) assert.deepEqual(result.json.details, { code, ...(index !== undefined && { hotelIndex: index }), ...(fields && { fields }) });
    assert.deepEqual(fs.readFileSync(dbFile), before);
  }

  const mismatch = "CHECKOUT_COMMERCIAL_SCOPE_MISMATCH";
  await rejected("POST", "/api/offers", agencyId,
    body => updateHotel(body, 0, { children: 0 }), 422, mismatch, 0, ["children", "childAges"]);
  await rejected("PUT", route, agencyId,
    body => updateHotel(body, 0, { children: 0 }), 422, mismatch, 0, ["children", "childAges"]);
  await rejected("PUT", route, agencyId,
    body => updateHotel(body, 0, { children: 0, childAges: [7], confirmed: true }), 422, mismatch, 0, ["children", "childAges"]);
  await rejected("PUT", route, agencyId,
    body => updateHotel(body, 2, { children: 1, childAges: [7], confirmed: true }), 422, mismatch, 2, ["children", "childAges"]);
  await rejected("PUT", route, agencyId, body => {
    [body.hotels[0].importedPrice, body.hotels[1].importedPrice] =
      [body.hotels[1].importedPrice, body.hotels[0].importedPrice];
  }, 422, "CHECKOUT_HOTEL_RATE_MISMATCH", 0);
  await rejected("PUT", route, agencyId,
    body => { body.hotels[0].price += 1; }, 422, "CHECKOUT_AMOUNT_OR_FX_MISMATCH", 0);
  await rejected("PUT", route, agencyId,
    body => { body.hotels[0].exchangeRate = 2; }, 422, "CHECKOUT_AMOUNT_OR_FX_MISMATCH", 0);
  await rejected("POST", "/api/offers", "OTHER", () => {}, 403, "SMART_IMPORT_INTAKE_AGENCY_MISMATCH");
  await rejected("PUT", route, "OTHER", () => {}, 403);

  for (const index of [0, 1]) updateHotel(update, index, { children: 0, confirmed: true });
  const saved = await request("PUT", route, agencyId, update);
  assert.equal(saved.status, 200, saved.body);
  const reopened = await request("GET", route, agencyId);
  assert.equal(reopened.status, 200, reopened.body);
  assert.deepEqual(reopened.json.offer.hotels.map(hotel => [hotel.occupancy.children, hotel.occupancy.confirmed]),
    [[0, true], [0, true], [0, false]]);
  assert.deepEqual(reopened.json.offer.hotels.map(hotel => hotel.importedPrice.referenceId),
    records.map(record => record.referenceId));
  const resaved = await request("PUT", route, agencyId, {
    ...reopened.json.offer, expectedVersion: reopened.json.offerVersion
  });
  assert.equal(resaved.status, 200, resaved.body);
  assert.deepEqual(JSON.parse(fs.readFileSync(dbFile)).smartImportPriceEvidenceV1, evidence);
  assert.equal(fs.readFileSync(archiveFile, "utf8"), archived);
  for (const original of originals) {
    assert.equal(digest(fs.readFileSync(path.join(archiveRoot, "original", original.filename))), original.digest);
  }
});

test("commercial transport is consistent in client HTML and both PDF modes", async () => {
  const vendorHotel = 308.54;
  const vendorFlight = 246.03;
  const vendorTransfer = 80;
  const source = offerFixture();
  source.destination = "Synthetic Istanbul";
  source.travelDates = "19.02.2027 - 22.02.2027";
  source.flightPrice = source.flights[0].price = vendorFlight;
  source.flights[0].baggage = "2 carry-on bags 8 kg 55 × 40 × 23 cm";
  source.flights[0].route = "SOF -> IST / IST -> SOF";
  source.flights[0].outboundSegments = [{ from: "SOF", to: "IST", flightNumber: "QA1032",
    departure: "2027-02-19T16:00", arrival: "2027-02-19T18:30" }];
  source.flights[0].inboundSegments = [{ from: "IST", to: "SOF", flightNumber: "QA1031",
    departure: "2027-02-22T14:55", arrival: "2027-02-22T15:10" }];
  source.transferPrice = vendorTransfer;
  source.hotels = [
    { ...source.hotels[0], price: vendorHotel, transferOnRequest: true },
    { ...source.hotels[1], price: 350 }
  ];
  source.proposalTemplate = { selected: "multi-hotel" };
  source.proposalInput = buildLegacyOfferPrintInput(source);
  const saved = api.normalizeOffer(source);
  assert.equal(saved.basePrice, 634.57);
  assert.equal(saved.finalPrice, 666.30);
  const before = JSON.stringify(saved);

  const price = "666,30 EUR";
  const flight = "Самолетни билети";
  const transfer = "Включен в офертната цена";
  const onRequest = "При заявка, извън включените услуги";
  const browser = await puppeteer.launch({ headless: true, pipe: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", request => void request.abort());

    function assertPublicAmounts(value) {
      const decimal = value.replace(/\s/gu, "").replace(/,/g, ".");
      assert.doesNotMatch(decimal, /308\.54|246\.03|634\.57|(?<!\d)80(?:\.00)?EUR/iu);
    }

    const client = await api.renderOfferHtml(saved, { selectedHotelId: "p" });
    assertPublicAmounts(client);
    await page.setContent(client);
    assert.ok((await page.$eval(".js-selected-option-price", node => node.textContent)).includes(price));
    const included = await page.$eval(".v11-package-summary", node => node.textContent);
    assert.ok(included.includes(flight) && included.includes("Външен трансфер"));
    assert.ok(!included.includes(onRequest));
    assert.match(await page.$eval(".js-selected-booking-facts", node => node.textContent), /Хотелски трансфер.*При заявка/u);
    await page.click('.v11-prefer-option[data-option-id="a"]');
    assert.match(await page.$eval(".js-selected-option-price", node => node.textContent), /709,83 EUR/u);
    assert.ok(!(await page.$eval(".js-selected-booking-facts", node => node.textContent)).includes(onRequest));
    assert.equal(await page.$eval(".v11-package-summary", node => node.textContent), included);
    const legacyHtml = await api.renderOfferHtml({ ...saved, proposalInput: null, proposalTemplate: null });
    assert.ok(legacyHtml.includes(flight) && legacyHtml.includes("Външен трансфер"));
    assertPublicAmounts(legacyHtml);

    for (const mode of ["selected", "comparison"]) {
      const print = api.renderGt63PrintOfferHtml(saved, { mode, selectedHotelId: "p" });
      assertPublicAmounts(print);
      await page.setContent(print);
      const buffer = Buffer.from(await page.pdf({ format: "A4", preferCSSPageSize: true }));
      assert.equal(buffer.subarray(0, 4).toString(), "%PDF");
      const pdfText = require("node:child_process").execFileSync("pdftotext", ["-", "-"], {
        input: buffer, encoding: "utf8"
      }).replace(/\s+/gu, " ");
      for (const fact of [price, flight, transfer, "Външен трансфер", "Хотелски трансфер", onRequest]) {
        assert.ok(pdfText.toLocaleLowerCase("bg-BG").includes(fact.toLocaleLowerCase("bg-BG")), `${mode}: ${fact}`);
      }
      assert.ok(!pdfText.includes("Двупосочен") && !pdfText.includes("летище →"));
      if (mode === "comparison") assert.ok(pdfText.includes("709,83 EUR"));
      assertPublicAmounts(pdfText);
      console.log(`Commercial consistency ${mode} PDF verified (${buffer.length} bytes)`);
    }
  } finally {
    await browser.close();
  }
  assert.equal(JSON.stringify(saved), before);

  const cases = [
    [{ status: "Airport transfer included", type: "private" }, 0, true, "pending"],
    [{ route: "IST → Synthetic Hotel" }, 0, true, "pending"],
    [null, 0, true, null],
    [null, 0, false, null],
    [{ included: true, route: "IST → Synthetic Hotel → IST" }, 0, true, "included"]
  ];
  for (const [transfer, transferAmount, withFlight, expected] of cases) {
    const input = {
      ...saved.proposalInput, transfer,
      flight: withFlight ? saved.proposalInput.flight : null,
      pricing: { ...saved.proposalInput.pricing, transferAmount,
        flightAmount: withFlight ? vendorFlight : 0 }
    };
    const services = view.packageTransport(input);
    assert.equal(services.externalTransfer?.state ?? null, expected);
    assert.equal(services.flightIncluded, withFlight);
    const documents = [
      require("../gt63-core/renderers/multi-hotel").renderMultiHotelProposal(input),
      ...["selected", "comparison"].map(mode =>
        require("../gt63-core/renderers/print-presentation").renderPrintProposal(input, { mode }))
    ];
    for (const html of documents) {
      assert.equal(html.includes("Самолетни билети"), withFlight);
      assert.equal(html.includes("Включен в офертната цена"), expected === "included");
      assert.ok(html.includes("Хотелски трансфер") && html.includes("извън включените услуги"));
      if (expected === "pending") assert.match(html, /потвърждение/u);
      if (expected === "included") assert.ok(html.includes(transfer.route));
      assert.ok(!html.includes("Airport transfer included"));
    }
  }
});

test("commercial transport uses component prices only when pricing amounts are missing", async () => {
  const { renderMultiHotelProposal } = require("../gt63-core/renderers/multi-hotel");
  const { renderPrintProposal } = require("../gt63-core/renderers/print-presentation");
  const source = offerFixture();
  source.flights[0].price = source.flightPrice = 246.03;
  const baseline = buildLegacyOfferPrintInput(source);
  const documents = [
    ["HTML", input => renderMultiHotelProposal(input)],
    ["Selected PDF", input => renderPrintProposal(input, { mode: "selected" })],
    ["Comparison PDF", input => renderPrintProposal(input, { mode: "comparison" })]
  ];
  const cases = [
    ["zero flight", { flightAmount: 0 }, false, true],
    ["zero transfer", { transferAmount: 0 }, true, false],
    ["missing amounts", {}, true, true]
  ];
  const browser = await puppeteer.launch({ headless: true, pipe: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", request => void request.abort());
    for (const [scenario, amounts, flightIncluded, transferIncluded] of cases) {
      const input = {
        ...baseline, transfer: { price: 80, route: "MXP → Synthetic Hotel" },
        pricing: { currency: "EUR", ...amounts }
      };
      for (const [label, render] of documents) {
        const html = render(input);
        await page.setContent(html);
        const output = label === "HTML"
          ? await page.$eval("body", node => node.innerText)
          : require("node:child_process").execFileSync("pdftotext", ["-", "-"], {
            input: Buffer.from(await page.pdf({ format: "A4", preferCSSPageSize: true })), encoding: "utf8"
          });
        const text = output.replace(/\s+/gu, " ").toLocaleLowerCase("bg-BG");
        assert.equal(text.includes("самолетни билети"), flightIncluded, `${scenario}: ${label} flight`);
        assert.equal(text.includes("включен в офертната цена"), transferIncluded, `${scenario}: ${label} transfer`);
        if (!transferIncluded) assert.match(text, /външен трансфер[\s·:—-]+за потвърждение/u, `${scenario}: ${label} pending`);
      }
    }
  } finally {
    await browser.close();
  }
});
