"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { execFileSync, spawn } = require("node:child_process");
const puppeteer = require("puppeteer");
const fixture = require("./fixtures/smart-import/istanbul-integrity.json");
const { smartHotelRecord, groupSmartHotelScreenshots, hotelBookingConditions } = require("../server/smart-import-hotel-review");

const propertyFixture = require("./fixtures/smart-import/bucharest-property-rate.json");
const propertyFiles = ["booking-bucharest.jpg", ...Object.keys(propertyFixture)];
const propertyMode = process.argv.includes("--property-rate");
const imageEnrichment = propertyMode && process.argv.includes("--image-enrichment");
const propertyFx = propertyMode && process.argv.includes("--property-fx");
const sourceDir = process.env.AYA_BUCHAREST_SOURCE_DIR;

const property = smartHotelRecord(fixture["hotel-property.jpg"], "SRC-1");
const checkout = smartHotelRecord(fixture["hotel-checkout.jpg"], "SRC-2");
assert.equal(property.price, 0);
assert.equal(smartHotelRecord({ ...fixture["hotel-checkout.jpg"], priceLabel: "Genius credits" }, "SRC-1").price, 0);
const separateRate = { ...checkout, ratePlan: "Refundable", nonRefundable: false };
assert.equal(groupSmartHotelScreenshots([property, checkout, separateRate]).hotels.length, 2);
const secondProperty = { ...property, sourceId: "SRC-5" };
assert.deepEqual(groupSmartHotelScreenshots([property, secondProperty, checkout]).hotels[0].propertySourceIds, ["SRC-1", "SRC-5"]);
const conflict = groupSmartHotelScreenshots([property, { ...secondProperty, transferOnRequest: false }, checkout]);
assert.equal(conflict.propertyReview.length, 2);
assert(conflict.propertyReview.every(item => item.conflict));
assert.equal(conflict.hotels[0].transferOnRequest, undefined);
const differentAddress = { ...checkout, address: "Beta 2", sourceId: "SRC-6" };
assert.equal(groupSmartHotelScreenshots([property, differentAddress]).hotels[0].transferOnRequest, undefined);
for (const [stars, provenance] of [
  ["3", { kind: "operator-correction", sourceStars: "4", value: "3", sourceIds: ["SRC-1"] }],
  ["", { kind: "operator-correction", sourceStars: "4", value: "", sourceIds: ["SRC-1"] }]
]) {
  const corrected = groupSmartHotelScreenshots([property, { ...checkout, stars, classificationProvenance: provenance }]).hotels[0];
  assert.equal(corrected.stars, stars);
  assert.deepEqual(corrected.classificationProvenance, provenance);
}
const ambiguousProperty = { ...property, address: "" };
const ambiguous = groupSmartHotelScreenshots([ambiguousProperty, checkout, differentAddress]);
assert.equal(ambiguous.hotels.length, 2);
assert(ambiguous.hotels.every(option => option.transferOnRequest === undefined));
assert.deepEqual(ambiguous.propertyReview[0].candidateSourceIds, ["SRC-2", "SRC-6"]);
assert.equal(smartHotelRecord({ ...fixture["hotel-checkout.jpg"], priceLabel: "Сума" }, "SRC-2").price, 0);

// Production-derived replay of a property response with missing pageKind and a mislabelled credit.
const propertyReplay = smartHotelRecord({
  ...fixture["hotel-property.jpg"], pageKind: undefined, description: "Описание и удобства на хотела.",
  priceRole: "stay_total", priceLabel: "", priceText: "225,07 лв"
}, "SRC-4");
const checkoutReplay = { ...checkout, sourceId: "SRC-3" };
const groupedReplay = groupSmartHotelScreenshots([checkoutReplay, propertyReplay]);
assert.equal(groupedReplay.hotels.length, 1);
assert.equal(groupedReplay.hotels[0].price, 190.98);
assert.equal(groupedReplay.hotels[0].stars, "4");
assert.deepEqual(groupedReplay.hotels[0].propertySourceIds, ["SRC-4"]);
assert.equal(groupSmartHotelScreenshots([checkoutReplay, separateRate, propertyReplay]).hotels.length, 2);
for (const address of ["", "Beta 2"]) {
  const result = groupSmartHotelScreenshots([checkoutReplay, { ...propertyReplay, address }]);
  assert.deepEqual(result.hotels[0].propertySourceIds, []);
  assert.equal(result.propertyReview[0].sourceId, "SRC-4");
}
for (const evidence of [{ pageKind: "checkout" }, { room: "Double" }, { occupancy: { adults: 2 } },
  { priceEvidence: { label: "Общо" } }]) {
  const result = groupSmartHotelScreenshots([checkoutReplay, { ...propertyReplay, ...evidence }]);
  assert.deepEqual(result.hotels.map(item => item.sourceId), ["SRC-3", "SRC-4"]);
}
assert.equal(smartHotelRecord({ occupancy: { adults: 2, rooms: 1 } }, "SRC-3").occupancy.children, null);
assert.equal(checkout.occupancy.children, 0);
assert.notEqual(smartHotelRecord({ amenities: ["Летищен трансфер"] }, "SRC-3").transferOnRequest, true);
assert.equal(hotelBookingConditions({ transferOnRequest: false }).transferOnRequest, false);
assert.deepEqual(hotelBookingConditions({ transferOnRequest: null }), {});
assert.equal(groupSmartHotelScreenshots([{ ...property, stars: "" }, checkout]).hotels[0].stars, "");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aya-istanbul-integrity-"));
const port = 42000 + Math.floor(Math.random() * 8000);
const base = "http://127.0.0.1:" + port;
const secret = crypto.randomBytes(32).toString("hex");
Object.assign(process.env, {
  DATA_DIR: temp, DB_FILE: path.join(temp, "db.json"), REGRESSION_LIBRARY_DIR: path.join(temp, "library"),
  SOURCE_EVIDENCE_DIR: path.join(temp, "source-evidence"),
  PORT: String(port), LIVE_BASE_URL: base, AUTH_SECRET: secret, BETA_AUTH_BYPASS: "false", SERPAPI_KEY: "",
  AIRPORT_CONFIG_FILE: path.join(temp, "airports.json"), OCR_PATTERN_CONFIG_FILE: path.join(temp, "ocr.json")
});
fs.writeFileSync(process.env.DB_FILE, JSON.stringify({
  offers: [], users: [
    { id: "QA", name: "QA", agencyId: "AGY-AYA", role: "admin", email: "qa@example.test" },
    { id: "QA2", name: "QA2", agencyId: "AGY-QA2", role: "admin", email: "qa2@example.test" },
    { id: "VIEWER", name: "Viewer", agencyId: "AGY-AYA", role: "viewer", email: "viewer@example.test" }
  ], activities: []
}));
function sessionFor(userId) {
  const data = Buffer.from(JSON.stringify({ userId, exp: Date.now() + 3600000 })).toString("base64url");
  return data + "." + crypto.createHmac("sha256", secret).update(data).digest("base64url");
}
const session = sessionFor("QA");
const cookie = "aya_session=" + session;
const quoteFile = path.join(temp, "EXCHANGE_RATES", "eur.json");
function writeQuote(rate) {
  fs.mkdirSync(path.dirname(quoteFile), { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  fs.writeFileSync(quoteFile, JSON.stringify({ result: "success", base_code: "EUR",
    time_last_update_unix: now, time_next_update_unix: now + 3600, rates: { EUR: 1, USD: rate, GBP: 0.5, RON: 5 } }));
}
writeQuote(1.3);
const filename = path.resolve(__dirname, "../server.js");
const harness = new Module(filename, module);
harness.filename = filename;
harness.paths = Module._nodeModulePaths(path.dirname(filename));
// Synthetic extraction only. Exercise real grouping, normalization, Apply and persistence.
harness._compile(fs.readFileSync(filename, "utf8") + `
  const fixtures = { ...require("./test/fixtures/smart-import/istanbul-integrity.json") };
  const propertyFixture = require("./test/fixtures/smart-import/bucharest-property-rate.json");
  for (const [name, record] of Object.entries(propertyFixture)) fixtures[name] = {
    pageKind: "property", priceRole: "stay_total", nonRefundable: true, ratePlan: "С невъзвръщаема стойност",
    nights: 10, occupancy: { adults: 3, children: 0, rooms: 1 }, ...record
  };
  if (process.argv.includes("--property-fx")) {
    ["980 USD", "738 GBP", "1080 RON"].forEach((priceText, index) => {
      fixtures[Object.keys(propertyFixture)[index]].priceText = priceText;
    });
  }
  fixtures["booking-bucharest.jpg"] = {
    outbound: { segments: [{ from: "SOF", to: "OTP", departure: "1 дек. 10:55", arrival: "1 дек. 12:00", airline: "Tarom", flightNumber: "RO292" }] },
    inbound: { segments: [
      { from: "OTP", to: "IST", departure: "11 дек. 10:00", arrival: "11 дек. 12:30", airline: "Turkish Airlines", flightNumber: "TK1044" },
      { from: "IST", to: "SOF", departure: "11 дек. 14:55", arrival: "11 дек. 15:10", airline: "Turkish Airlines", flightNumber: "TK1031" }
    ] },
    passengers: 3, provider: "Booking Flights",
    priceObservations: [{ label: "Обща цена за всички пътници", text: "1 333,00 €", amount: 1333,
      currency: "", priceUnit: "party-total", routeScope: "round-trip", componentRole: "fare-total",
      passengerScope: { count: 3, adults: 3 } }]
  };
  const knownOriginals = new Map();
  if (process.argv.includes("--property-rate") && process.env.AYA_BUCHAREST_SOURCE_DIR) {
    for (const [i, name] of ["booking-bucharest.jpg", ...Object.keys(propertyFixture)].entries()) {
      const original = fs.readFileSync(path.join(process.env.AYA_BUCHAREST_SOURCE_DIR, name));
      knownOriginals.set(crypto.createHash("sha256").update(original).digest("hex"), name);
    }
  }
  fixtures["hotel-checkout-replay.jpg"] = { ...fixtures["hotel-checkout.jpg"],
    meal: "Закуска и SPA услуги", stayDates: "25–27.11.2026", transferOnRequest: true };
  // Supplied production delta, with synthetic filename markers in place of live Vision.
  fixtures["hotel-incomplete-7237049.jpg"] = { ...fixtures["hotel-checkout.jpg"],
    occupancy: null, nights: null, stayDates: null, nonRefundable: null,
    transferOnRequest: null, amenities: ["Летищен трансфер"] };
  fixtures["hotel-property-completeness.jpg"] = { ...fixtures["hotel-property.jpg"],
    occupancy: { adults: 2, children: 0, rooms: 1 } };
  fixtures["hotel-explicit-zero-false.jpg"] = { ...fixtures["hotel-checkout-replay.jpg"],
    nonRefundable: false, transferOnRequest: false };
  fixtures["hotel-unknown-children.jpg"] = { ...fixtures["hotel-checkout-replay.jpg"],
    occupancy: { adults: 2, children: null, rooms: 1 } };
  fixtures["hotel-property-replay.jpg"] = { ...fixtures["hotel-property.jpg"], pageKind: undefined,
    description: "Описание и удобства на хотела.", transferOnRequest: undefined,
    priceRole: "stay_total", priceLabel: "", priceText: "225,07 лв" };
  fixtures["skyscanner-unknown.jpg"] = { ...fixtures["skyscanner.jpg"], totalPrice: undefined,
    priceObservations: [fixtures["skyscanner.jpg"].priceObservations[0]] };
  fixtures["hotel-child.jpg"] = { ...fixtures["hotel-checkout.jpg"], occupancy: {adults:2, children:1, rooms:1, childAges:[7]} };
  fixtures["hotel-unknown.jpg"] = { ...fixtures["hotel-checkout.jpg"], occupancy: {}, nonRefundable: null };
  fixtures["hotel-refundable.jpg"] = { ...fixtures["hotel-checkout.jpg"], nonRefundable: false };
  fixtures["hotel-rin-total.jpg"] = { ...fixtures["hotel-checkout.jpg"], name: "QA RIN reservation",
    priceText: "1444,00 €", priceLabel: "Total Reservation", meal: "Breakfast Excluded",
    mealSourceText: "Breakfast Excluded", ratePlan: "Bed Only", nights:10,
    stayDates: ["2026-12-01","2026-12-11"], occupancy:{adults:3, children:0, rooms:2} };
  fixtures["hotel-foreign.jpg"] = { ...fixtures["hotel-checkout.jpg"], priceText: "248,28 USD" };
  fixtures["hotel-no-address.jpg"] = { ...fixtures["hotel-property.jpg"], address: "" };
  fixtures["hotel-conflicting.jpg"] = { ...fixtures["hotel-property.jpg"], address: "", transferOnRequest: false };
  fixtures["hotel-other-checkout.jpg"] = { ...fixtures["hotel-checkout.jpg"], address: "Beta 2" };
  extractFlightWithAiVision = async (files, {sourceIds}) => {
    if (files.length !== 1) throw Error("Unrelated providers reached one extraction");
    const fixture = fixtures[files[0].originalname];
    const canonical = validateGeminiFlightJson({ ...fixture,
      priceObservations: fixture.priceObservations?.map(item => ({ ...item, sourceId: sourceIds[0] })) });

    return { canonical, flight: geminiCanonicalToFlight(canonical) };
  };
  let syntheticVisionCalls = 0;
  callVisionJson = async ({imageBuffer, prompt}) => {
    syntheticVisionCalls += 1;
    const name = knownOriginals.get(crypto.createHash("sha256").update(imageBuffer).digest("hex")) || imageBuffer.toString();
    if (prompt.includes("Classify this travel screenshot")) {
      return {
        sourceType: name === "mixed.jpg" ? "mixed" : name.startsWith("hotel") ? "hotel" : "flight",
        flightProvider: fixtures[name]?.provider || (name.startsWith("hotel") || name === "mixed.jpg" ? "Booking Flights" : "")
      };
    }
    if (name === "hotel-checkout-replay.jpg") {
      const example = JSON.parse(prompt.split("Return ONLY strict JSON:")[1].split("Rules:")[0]);
      if (JSON.stringify(example.occupancy) !== '{"adults":null,"children":null,"rooms":null,"childAges":null}' ||
          ["nights", "stayDates", "nonRefundable", "transferOnRequest"].some(key => example[key] !== null)) {
        throw Error("Missing checkout JSON example");
      }
    }
    if (name === "hotel-checkout-replay.jpg" && (!prompt.includes("even when unchecked") ||
        !prompt.includes("generic airport shuttle amenity is insufficient"))) throw Error("Missing transfer extraction contract");
    return structuredClone(fixtures[name]);
  };
  module.exports.istanbulQa = { classifySmartImportSource, app, buildLegacyOfferPrintInput, renderGt63RegistryOfferHtml, renderOfferHtml,
    enrichHotelImportFallbacks, bindAppliedSmartImportIntake, bindHotelClassificationCorrections,
    findHotelImagesWithSerpApi, buildSmartImportHotelOption, visionCallCount: () => syntheticVisionCalls };
`, filename);

function verifyPropertyConflicts() {
  const original = { ...Object.values(propertyFixture)[0], pageKind: "property", priceRole: "stay_total",
    ratePlan: "Refundable", occupancy: { adults: 3, children: 0, rooms: 1 }, stayDates: ["2026-12-01", "2026-12-11"] };
  const one = smartHotelRecord(original, "SRC-2");
  const assemble = change => groupSmartHotelScreenshots([one, smartHotelRecord({ ...original, ...change }, "SRC-3")]);
  for (const [field, change] of [
    ["dates", { stayDates: ["2026-12-02", "2026-12-12"] }],
    ["occupancy", { occupancy: { ...original.occupancy, adults: 4 } }],
    ["price", { priceText: "990 EUR" }]
  ]) {
    const result = assemble(change);
    assert.deepEqual(result.hotels, []);
    assert.deepEqual(result.propertyReview.map(item => [item.sourceId, item.conflict, item.conflictFields, item.candidateSourceIds]),
      [["SRC-2", true, [field], []], ["SRC-3", true, [field], []]]);
  }
  assert.equal(assemble({ ratePlan: "Non-refundable", priceText: "990 EUR" }).hotels.length, 2);
  assert.equal(assemble({ room: "Suite" }).hotels.length, 2);
  assert.deepEqual(assemble({}).hotels.map(hotel => hotel.propertySourceIds), [["SRC-2", "SRC-3"]]);
  console.log("PASS property conflicts, distinct rates/rooms and duplicates");
}

const mockGalleryHost = "https://images.example.test";
const mockGalleryUrl = i => mockGalleryHost + "/photo-" + i + ".jpg";
const mockGallerySearches = [];
const mockGalleryDownloads = [];
let galleryQuotaExhausted = false;
async function mockHotelImageNetwork() {
  const images = await Promise.all([101, 123, 145].map(width => require("sharp")({
    create: { width, height: 77, channels: 3, background: "navy" }
  }).jpeg().toBuffer()));
  process.env.GT63_PRINT_IMAGE_DNS_FIXTURES = JSON.stringify({ "images.example.test": ["8.8.8.8"] });
  const realFetch = global.fetch;
  global.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.origin === "https://serpapi.com") {
      const query = url.searchParams.get("q");
      if (!query?.endsWith("hotel exterior room")) return Response.json({ images_results: [] });
      mockGallerySearches.push(query);
      assert.equal(options.redirect, "error");
      assert(options.signal);
      if (galleryQuotaExhausted) return new Response(null, { status: 429 });
      if (query.includes("Best Residence")) throw new DOMException("fixture", "TimeoutError");
      const index = query.includes("Floreasca") ? 2 : 0;
      const relevant = { original: mockGalleryUrl(index), thumbnail: mockGalleryUrl(index),
        link: "https://source.example.test/property/" + index, title: "Fixture " + index, source: "Fixture directory", image_id: "image-" + index };
      return Response.json({ images_results: [relevant, relevant,
        { ...relevant, original: "javascript:invalid", thumbnail: mockGalleryHost + "/invalid-thumb.jpg" },
        { ...relevant, original: mockGalleryHost + "/adjacent.jpg", title: "Different apartment in same building" }
      ] });
    }
    if (url.origin === mockGalleryHost) {
      mockGalleryDownloads.push(url.href);
      const image = images.find((_, index) => mockGalleryUrl(index) === url.href);
      return image ? new Response(image, { headers: { "content-type": "image/jpeg" } }) : new Response(null, { status: 404 });
    }
    if (url.origin !== base) throw Error("Unexpected provider request in local regression");
    return realFetch(input, options);
  };
  return () => { global.fetch = realFetch; };
}

async function verifyPropertyRate(browser) {
  const page = await browser.newPage();
  if (imageEnrichment) {
    await page.setRequestInterception(true);
    page.on("request", request => {
      if (request.url().startsWith(base)) return request.continue();
      if (request.url().startsWith(mockGalleryHost)) return request.respond({ status: 200, contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64"><rect width="96" height="64" fill="navy"/></svg>' });
      return request.abort();
    });
  }
  await page.setCookie({ name: "aya_session", value: session, url: base });
  const dialogs = [];
  page.on("dialog", dialog => { dialogs.push(dialog.message()); return dialog.accept(); });
  if (imageEnrichment) await page.setViewport({ width: 360, height: 700, isMobile: true, hasTouch: true });
  await page.goto(base + "/admin", { waitUntil: "networkidle0" });
  await page.click("#createSurfaceToggle");
  await page.evaluate(names => {
    const OriginalDate = Date;
    window.Date = class extends OriginalDate {
      constructor(...args) { super(...(args.length ? args : ["2026-11-30T11:00:00Z"])); }
      static now() { return OriginalDate.now(); }
    };
    window.open = () => null;
    document.getElementById("destination").value = "Букурещ";
    document.getElementById("travelDates").value = "01.12.2026 - 11.12.2026";
    document.getElementById("guests").value = "3 възрастни";
    const transfer = new DataTransfer();
    for (const name of names) transfer.items.add(new File([name], name, { type: "image/jpeg" }));
    document.getElementById("smartImportImage").files = transfer.files;
  }, sourceDir ? [] : propertyFiles);
  if (sourceDir) await (await page.$("#smartImportImage")).uploadFile(...propertyFiles.map(name => path.join(sourceDir, name)));
  await page.evaluate(() => uploadSmartImport());
  const { intakeId, offerHotelOptions, hotel, flightCandidates } = await page.evaluate(() => latestUniversalTravelIntake);
  assert.equal(hotel.hints.length, 3);
  assert.equal(offerHotelOptions.length, 3);
  assert.equal(flightCandidates[0].priceReview.warning, "FLIGHT_PRICE_EVIDENCE_INCOMPLETE");
  const names = Object.values(propertyFixture).map(x => x.name);
  if (imageEnrichment) {
    assert.equal(mockGallerySearches.length, 3);
    assert.deepEqual(offerHotelOptions.map(h => h.imageCandidates.length), [3, 0, 3]);
    assert(offerHotelOptions.every(h => !h.images?.length));
    assert.deepEqual(offerHotelOptions[0].imageCandidates.map(item => item.status), ["CANDIDATE", "REJECTED", "CANDIDATE"]);
    assert.equal(offerHotelOptions[2].imageCandidates[0].identifiers.image_id, "image-2");
    assert.match(await page.$eval("#smartImportReview", el => el.textContent), /Кандидат-снимки/);
  }
  const originalAmounts = [980, 738, 1080];
  const currencies = propertyFx ? ["USD", "GBP", "RON"] : ["EUR", "EUR", "EUR"];
  const rates = propertyFx ? [2, 0.5, 5] : [1, 1, 1];
  const amounts = originalAmounts.map((value, index) => value / rates[index]);
  assert.deepEqual(offerHotelOptions.map(h => h.name), names);
  assert.deepEqual(offerHotelOptions.map(h => h.propertyRate.amount), originalAmounts);
  assert.deepEqual(offerHotelOptions.map(h => h.propertyRate.currency), currencies);
  assert(offerHotelOptions.every(h => h.price === 0 && !h.checkoutBinding && !h.stars && !h.occupancy.confirmed));
  const reviewText = await page.$eval("#smartImportReview", node => node.textContent);
  assert.match(reviewText, /Наблюдавана тарифа/);
  assert.match(reviewText, /Хранене за проверка/);
  if (sourceDir) for (const [i, name] of propertyFiles.entries()) {
    const source = await fetch(base + "/api/smart-import/" + intakeId + "/source/SRC-" + (i + 1), { headers: { cookie } });
    assert.equal(source.status, 200);
    assert.deepEqual(Buffer.from(await source.arrayBuffer()), fs.readFileSync(path.join(sourceDir, name)));
  }

  for (const files of imageEnrichment ? [] : [propertyFiles.slice(1, 2), propertyFiles.slice(1), propertyFiles.slice(1).reverse()]) {
    const form = new FormData();
    for (const name of files) form.append("image", new Blob([sourceDir ? fs.readFileSync(path.join(sourceDir, name)) : name],
      { type: "image/jpeg" }), name);
    const response = await fetch(base + "/api/smart-import", { method: "POST", headers: { cookie }, body: form });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.flightCandidates || [], []);
    assert.deepEqual(body.offerHotelOptions.map(h => h.name), files.map(name => propertyFixture[name].name));
    assert.equal(body.propertyReview, undefined);
  }

  await page.$eval("#reviewFlightOperatorPrice", el => { el.value = "1333"; });
  await page.evaluate(() => applyUniversalTravelIntakeResult());
  assert(dialogs.some(message => message.includes("операторската цена")));
  await page.evaluate((currencies, rates) => {
    for (let i = 0; i < 3; i++) document.getElementById("reviewHotelOperator" + i).checked = true;
    currencies.forEach((currency, i) => {
      const input = document.querySelector(`[data-source-currency="${currency}"]`);
      if (input) input.value = rates[i];
    });
    return applyUniversalTravelIntakeResult();
  }, currencies, rates);
  const applied = await page.evaluate(() => ({ hotels, flights }));
  assert.deepEqual(applied.hotels.map(h => h.price), amounts);
  assert.equal(applied.flights[0].price, 1333);
  assert.equal(applied.flights[0].outboundSegments[0].departure, "2026-12-01T10:55");
  assert.equal(applied.flights[0].importedFlightPrice.kind, "operator");

  let photos = [];
  assert(await page.$$eval('textarea[placeholder="Hotel Image URLs"]', fields => fields.every(field => field.readOnly)));
  const cardImages = () => page.$$eval('textarea[placeholder="Hotel Image URLs"]', fields => fields.map(field => field.value));
  assert.deepEqual(await cardImages(), photos.length ? photos : ["", "", ""]);

  const waitSave = method => page.waitForResponse(res => res.url().startsWith(base + "/api/offers") && res.request().method() === method);
  const create = waitSave("POST");
  await page.evaluate(() => {
    document.getElementById("clientName").value = "QA Bucharest";
    document.getElementById("markupPercent").value = "0";
    document.getElementById("finalPrice").value = "";
    for (let i = 0; i < 3; i++) confirmHotelOccupancy(i, true);
    return saveOffer();
  });
  const created = await create;
  const result = await created.json();
  assert.equal(created.status(), 200, JSON.stringify(result));
  const id = result.offer.id;
  const read = async () => {
    const response = await fetch(base + "/api/offers/" + id, { headers: { cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const verify = ({ offer }) => {
    assert.deepEqual(offer.hotels.map(h => h.name), names);
    assert.deepEqual(offer.hotels.map(h => h.price), amounts);
    assert.deepEqual(offer.hotels.map(h => h.propertySourceIds), [["SRC-2"], ["SRC-3"], ["SRC-4"]]);
    assert(offer.hotels.every(h => h.importedPrice.kind === "operator" && h.occupancy.confirmed && h.smartImportIntakeId === intakeId));
    assert.equal(offer.flightPrice, 1333);
    assert.deepEqual(offer.hotels.map(h => [h.sourcePrice, h.sourceCurrency, h.exchangeRate]),
      originalAmounts.map((amount, i) => [amount, currencies[i], rates[i]]));
    assert.deepEqual(offer.hotels.map(h => h.images), names.map((_, i) => photos[i] ? [photos[i]] : []));
  };
  verify(await read());
  await page.evaluate(id => editOffer(id), id);
  if (imageEnrichment) {
    photos = [0, null, 2].map(index => index === null ? "" : base + "/images/hotel-cache/" +
      crypto.createHash("sha256").update(mockGalleryUrl(index)).digest("hex") + ".jpg");
    for (const index of [0, 2]) {
      const { offer, offerVersion } = await read();
      const target = offer.hotels[index];
      const candidatePath = base + "/api/offers/" + id + "/hotel-persistence/";
      const denied = await fetch(candidatePath + target.id + "/candidates", {
        headers: { cookie: "aya_session=" + sessionFor("QA2") }
      });
      assert.equal(denied.status, 403);
      const current = await fetch(candidatePath + target.id + "/candidates", { headers: { cookie } });
      const { candidates } = await current.json();
      const other = offerHotelOptions[index === 0 ? 2 : 0].imageCandidates[0];
      const wrong = await fetch(candidatePath + "images", { method: "POST", headers: { cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ offerId: id, expectedVersion: offerVersion, hotelId: target.id,
          operationId: "wrong-candidate-" + crypto.randomUUID(), confirmedHotelIdentity: true,
          candidates: [{ hotelId: target.id, candidateId: other.id, subject: "exterior" }] }) });
      assert.equal(wrong.status, 422);
      for (const candidate of [{ hotelId: target.id, url: mockGalleryHost + "/outside.jpg", source: "hotel-lookup" },
        { hotelId: target.id, candidateId: candidates.find(item => item.status === "REJECTED")?.id || "rejected", subject: "exterior" }]) {
        const deniedPhoto = await fetch(candidatePath + "images", { method: "POST", headers: { cookie, "Content-Type": "application/json" },
          body: JSON.stringify({ offerId: id, expectedVersion: offerVersion, hotelId: target.id,
            operationId: crypto.randomUUID(), confirmedHotelIdentity: true, candidates: [candidate] }) });
        assert.equal(deniedPhoto.status, 422);
      }
      assert(candidates.some(candidate => candidate.status === "CANDIDATE"));
      const button = `[data-persist-hotel-id="${target.id}"]:not(:disabled)`;
      await page.waitForSelector(button, { visible: true });
      await page.$eval(button, el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.waitForFunction(selector => {
        const button = document.querySelector(selector);
        const rect = button?.getBoundingClientRect();
        return rect && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }, {}, button);
      await page.tap(button);
      await page.waitForSelector("dialog[open] [data-image-candidate]", { timeout: 8000 })
        .catch(error => { throw new Error("Image Review did not open: " + dialogs.slice(-3).join(" | "), { cause: error }); });
      const contrast = await page.$eval("dialog.hotel-image-review", dialog => {
        const luminance = color => color.match(/\d+/g).slice(0, 3).map(Number).reduce((sum, v, i) => {
          const t = v / 255;
          return sum + [0.2126, 0.7152, 0.0722][i] * (t <= 0.04045 ? t / 12.92 : ((t + 0.055) / 1.055) ** 2.4);
        }, 0);
        const bg = luminance(getComputedStyle(dialog).backgroundColor);
        return Math.min(...[...dialog.querySelectorAll("p,label,a,span,select")].map(el => {
          const fg = luminance(getComputedStyle(el).color);
          return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        }));
      });
      assert(contrast >= 4.5, "Mobile dialog contrast " + contrast);
      console.log("PASS mobile Review opened by Chromium touch, minimum contrast", contrast.toFixed(2));
      if (process.env.AYA_IMAGE_ARTIFACTS) await page.screenshot({ path: path.join(process.env.AYA_IMAGE_ARTIFACTS, "review-" + index + ".png") });
      await page.select(`[data-image-candidate="${candidates[0].id}"]`, "exterior");
      await page.click("[data-image-verification]");
      const confirmation = page.waitForResponse(res => res.url() === candidatePath + "images" && res.request().method() === "POST");
      await page.click('dialog button[value="save"]');
      assert.equal((await confirmation).status(), 200);
      await page.waitForFunction(url => [...document.querySelectorAll('textarea[placeholder="Hotel Image URLs"]')]
        .some(input => input.value === url), {}, photos[index]);
    }
    await page.waitForSelector("[data-persist-hotel-id]:not(:disabled)", { visible: true });
    verify(await read());
  }
  assert.deepEqual(await cardImages(), photos.length ? photos : ["", "", ""]);
  const update = waitSave("PUT");
  await page.evaluate(() => saveOffer());
  assert.equal((await update).status(), 200);
  verify(await read());
  const saved = await read();
  const request = async (method, body) => {
    const response = await fetch(base + "/api/offers" + (method === "PUT" ? "/" + id : ""), {
      method, headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, expectedVersion: saved.offerVersion })
    });
    return { status: response.status, ...(await response.json()) };
  };
  const payload = saved.offer;
  if (imageEnrichment) for (const method of ["POST", "PUT"]) {
    const result = await request(method, { ...payload, hotels: payload.hotels.map((hotel, i) =>
      i === 0 ? { ...hotel, images: [mockGalleryHost + "/outside.jpg"] } : hotel) });
    assert.equal(result.status, 422);
    assert.match(result.error, /Archived photo candidate required/);
  }
  for (const method of ["POST", "PUT"]) {
    for (const [change, code] of [
      [{ importedPrice: undefined }, "PROPERTY_OPERATOR_CONFIRMATION_REQUIRED"],
      [{ importedPrice: undefined, smartImportIntakeId: "", propertySourceIds: [], classificationProvenance: undefined }, "PROPERTY_OPERATOR_CONFIRMATION_REQUIRED"],
      [{ propertySourceIds: ["SRC-3"] }, "PROPERTY_SOURCE_MISMATCH"],
      [{ name: "Unrelated property", propertySourceIds: ["SRC-8"], importedPrice: undefined }, "PROPERTY_SOURCE_MISMATCH"],
      [{ sourceCurrency: "GBP" }, "PROPERTY_AMOUNT_OR_FX_MISMATCH"],
      [{ price: amounts[0] + 100 }, "PROPERTY_AMOUNT_OR_FX_MISMATCH"],
      [{ exchangeRate: rates[0] * 2 }, "PROPERTY_AMOUNT_OR_FX_MISMATCH"],
      [{ importedPrice: { kind: "checkout", version: 2, intakeId, sourceId: "SRC-2", referenceId: "fake" } },
        "PROPERTY_OPERATOR_CONFIRMATION_REQUIRED"]
    ]) {
      const result = await request(method, { ...payload, hotels: [{ ...payload.hotels[0], ...change }, ...payload.hotels.slice(1)] });
      assert.deepEqual([result.status, result.details?.code], [422, code], JSON.stringify(result));
    }
  }
  assert.equal((await read()).offerVersion, saved.offerVersion);
  const manual = await request("POST", { destination: "Букурещ", currency: "EUR", hotels: [{ name: "Manual QA", price: 500, images: ["https://images.example.test/manual.jpg"] }] });
  assert.equal(manual.status, 200);
  assert.equal(manual.offer.hotels[0].price, 500);
  assert.deepEqual(manual.offer.hotels[0].images, ["https://images.example.test/manual.jpg"]);
  const readClient = async (url, pdf = false) => {
    const response = await fetch(base + url, { headers: { cookie } });
    assert.equal(response.status, 200, url);
    return pdf ? Buffer.from(await response.arrayBuffer()) : response.text();
  };
  const pdfText = input => execFileSync("pdftotext", ["-", "-"], { input, encoding: "utf8" });
  const rawHtml = await readClient("/api/offers/view/" + id);
  const html = rawHtml.replace(/<[^>]+>/g, " ");
  const pdfRoute = "/api/offers/" + id + "/pdf";
  const selectedPdf = await readClient(pdfRoute, true);
  const comparisonPdf = await readClient(pdfRoute + "?mode=comparison", true);
  const selected = pdfText(selectedPdf);
  const comparison = pdfText(comparisonPdf);
  if (photos.length) {
    const htmlPage = await browser.newPage();
    await htmlPage.setContent(rawHtml);
    const photoOwners = await htmlPage.evaluate(urls => urls.map(url =>
      [...document.querySelectorAll(".hotel-option-card img")].filter(img => img.src === url)
        .map(img => img.closest("article").querySelector("h3").textContent.trim())), photos);
    await htmlPage.close();
    assert.deepEqual(photoOwners, names.map((name, i) => photos[i] ? [name] : []));
    const widths = input => execFileSync("pdfimages", ["-list", "-"], { input, encoding: "utf8" })
      .split("\n").filter(line => /\simage\s/.test(line)).map(line => Number(line.trim().split(/\s+/)[3]));
    const expectedWidths = [101, 123, 145];
    for (const [index, hotel] of payload.hotels.entries()) {
      const pdf = index === 0 ? selectedPdf : await readClient(pdfRoute + "?selectedHotelId=" + encodeURIComponent(hotel.id), true);
      assert.deepEqual(expectedWidths.filter(width => widths(pdf).includes(width)), photos[index] ? [expectedWidths[index]] : []);
      if (imageEnrichment) {
        assert(!pdfText(pdf).includes("images.example.test"));
        if (!photos[index]) assert.match(pdfText(pdf), /Снимка за потвърждение/);
        if (process.env.AYA_IMAGE_ARTIFACTS) fs.writeFileSync(path.join(process.env.AYA_IMAGE_ARTIFACTS, "selected-" + index + ".pdf"), pdf);
      }
    }
    const comparisonPrint = await readClient("/api/offers/" + id + "/print?mode=comparison");
    const galleries = await page.evaluate(html => [...new DOMParser().parseFromString(html, "text/html")
      .querySelectorAll(".gt63-print-comparison-gallery")].map(node => ({
        title: node.querySelector("h2")?.textContent,
        photos: [...node.querySelectorAll("img")].map(image => image.getAttribute("src"))
      })), comparisonPrint);
    assert.deepEqual(galleries, names.flatMap((title, i) => photos[i] ? [{ title, photos: [photos[i]] }] : []));
  } else {
    assert.match(rawHtml, /Няма потвърдена снимка на това настаняване/);
    assert.match(selected, /Снимка за потвърждение/);
  }
  if (imageEnrichment) {
    assert.doesNotMatch(rawHtml, /images\.example\.test|source\.example\.test|imageCandidates|image-2/);
    const placeholderPage = await browser.newPage();
    await placeholderPage.goto(base + "/api/offers/view/" + id + "?selectedHotelId=" + encodeURIComponent(payload.hotels[1].id));
    const placeholder = await placeholderPage.$eval(".hotel-option-card.selected .hotel-photo-placeholder", el => {
      const style = getComputedStyle(el);
      return [style.color, style.backgroundColor, getComputedStyle(el, "::before").color];
    });
    assert.deepEqual(placeholder, ["rgb(248, 250, 252)", "rgb(30, 41, 59)", "rgb(253, 230, 138)"]);
    if (process.env.AYA_IMAGE_ARTIFACTS) {
      await placeholderPage.screenshot({ path: path.join(process.env.AYA_IMAGE_ARTIFACTS, "placeholder.png"), fullPage: true });
      fs.writeFileSync(path.join(process.env.AYA_IMAGE_ARTIFACTS, "client.html"), rawHtml);
      fs.writeFileSync(path.join(process.env.AYA_IMAGE_ARTIFACTS, "comparison.pdf"), comparisonPdf);
    }
    await placeholderPage.close();
    const staleImage = mockGalleryHost + "/stale-proposal.jpg";
    const proposal = harness.exports.istanbulQa.buildLegacyOfferPrintInput(payload);
    proposal.hotelOptions = proposal.hotelOptions.map(option => ({ ...option, images: [staleImage] }));
    proposal.hotel = proposal.hotelOptions[0];
    const snapshotted = await request("PUT", { ...payload, proposalInput: proposal });
    assert.equal(snapshotted.status, 200);
    verify(await read());
    const snapshotHtml = await readClient("/api/offers/view/" + id);
    assert.doesNotMatch(snapshotHtml, /images\.example\.test|source\.example\.test/);
    const owners = await page.evaluate(html => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      return [...doc.querySelectorAll('img[src*="/images/hotel-cache/"]')].map(img => img.getAttribute("src"));
    }, snapshotHtml);
    assert(owners.includes(photos[0]) && owners.includes(photos[2]));
    for (const [i, h] of payload.hotels.entries()) {
      const print = await readClient("/api/offers/" + id + "/print?selectedHotelId=" + encodeURIComponent(h.id));
      assert.doesNotMatch(print, /images\.example\.test|source\.example\.test/);
      for (const [j, url] of photos.entries()) if (url) assert.equal(print.includes(url), i === j);
    }
    assert.deepEqual(mockGalleryDownloads.slice().sort(), [mockGalleryUrl(0), mockGalleryUrl(2)]);
    assert.equal(mockGallerySearches.length, 3);
    console.log("PASS visual image confirmation, cache reuse, exact property/agency binding and client isolation");
  }
  const total = (text, amount) => assert(text.replace(/(?<=\d)\s+(?=\d)/g, "").includes(String(amount)), String(amount));
  const totals = amounts.map(amount => amount + 1333);
  total(html, totals[0]);
  total(selected, totals[0]);
  for (const amount of totals) total(comparison, amount);
  for (const text of [html, selected, comparison]) assert(!text.includes(intakeId) && !text.includes("booking.com/hotel"));
  for (const name of names) assert(comparison.replace(/\s+/g, " ").includes(name), name);
  await page.evaluate(id => editOffer(id), id);
  const correction = waitSave("PUT");
  const priceIndex = imageEnrichment ? 0 : 1;
  const priceField = (await page.$$('.hotel-card input[placeholder="0.00"]'))[priceIndex];
  await priceField.focus();
  await page.keyboard.down("Control");
  await page.keyboard.press("A");
  await page.keyboard.up("Control");
  await priceField.type("750");
  await priceField.press("Tab");
  await page.evaluate(() => saveOffer());
  assert.equal((await correction).status(), 200);
  const { offer: corrected } = await read();
  assert.equal(corrected.hotels[priceIndex].price, 750);
  assert.deepEqual(corrected.hotels.map(h => h.images), payload.hotels.map(h => h.images));
  assert.equal(corrected.hotels[priceIndex].importedPrice.kind, "operator");
  assert.equal(corrected.hotels[priceIndex].importedPrice.propertyBasis, "operator-eur");
  assert.deepEqual([corrected.hotels[priceIndex].sourcePrice, corrected.hotels[priceIndex].sourceCurrency, corrected.hotels[priceIndex].exchangeRate], [750, "EUR", 1]);
  assert.deepEqual(corrected.hotels[priceIndex].propertySourceIds, ["SRC-" + (priceIndex + 2)]);
  assert.equal(corrected.hotels[priceIndex].smartImportIntakeId, intakeId);
  console.log("PASS Bucharest Review, operator Apply, Save, Reopen, Update, readback, HTML, selected PDF and comparison PDF");
  return { id, photos, hotelId: corrected.hotels[0].id };
}

async function run() {
  const skyscanner = process.argv.includes("--skyscanner");
  const flightTotal = skyscanner ? 288 : 294;
  const baseTotal = skyscanner ? 478.98 : 484.98;
  const advertisedTotal = skyscanner ? 502.93 : 509.23;
  let listener;
  let browser;
  let restarted;
  let restoreImageNetwork;
  try {
    const api = harness.exports.istanbulQa;
    assert.match(api.enrichHotelImportFallbacks({ description: "На 5 минути от летището." }, { amenities: ["Летищен трансфер"] }, "")
      .description, /Летищен трансфер/);
    for (const [name, sourceType, flightProvider] of [
      ["hotel-property.jpg", "hotel", ""],
      ["booking-flights.jpg", "flight", "Booking Flights"],
      ["mixed.jpg", "mixed", "Booking Flights"]
    ]) {
      const result = await api.classifySmartImportSource({ buffer: Buffer.from(name) }, 3);
      assert.deepEqual([result.sourceId, result.sourceType, result.flightProvider], ["SRC-4", sourceType, flightProvider]);
    }
    if (process.argv.includes("--unit-only")) {
      console.log("PASS synthetic Smart Import grouping, unknown/false transfer, unstructured transfer-claim removal and classification checks");
      return;
    }
    listener = api.app.listen(port, "127.0.0.1");
    await new Promise(resolve => listener.once("listening", resolve));
    if (propertyMode) {
      verifyPropertyConflicts();
      browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
      if (imageEnrichment) {
        restoreImageNetwork = await mockHotelImageNetwork();
        assert.deepEqual(await api.findHotelImagesWithSerpApi("No key", "Bucharest", 15, { candidates: true }), []);
        assert.equal(mockGallerySearches.length, 0);
        process.env.SERPAPI_KEY = "local-fixture-key";
      }
      const imageOffer = await verifyPropertyRate(browser);
      if (imageEnrichment) {
        galleryQuotaExhausted = true;
        assert.deepEqual(await api.findHotelImagesWithSerpApi("Quota fixture", "Bucharest", 15, { candidates: true }), []);
        assert.equal(mockGallerySearches.length, 4);
        galleryQuotaExhausted = false;
        const searches = new Map();
        const room = { name: "Hotel fixture", address: "10 Main", checkoutSourceId: "SRC-1" };
        const options = await Promise.all(["Apartment 1", "Apartment 2"].map(roomName =>
          api.buildSmartImportHotelOption({ ...room, room: roomName }, {}, "Bucharest", 0, null, searches)));
        assert.equal(mockGallerySearches.length, 5);
        assert(options.every(hotel => hotel.imageCandidates.length && !hotel.images?.length));
        console.log("PASS missing key, quota 429, timeout isolation and one search for multiple checkout rooms");
        const form = new FormData();
        form.append("image", new Blob(["hotel-checkout-replay.jpg"], { type: "image/jpeg" }), "hotel-checkout-replay.jpg");
        const intakeResponse = await fetch(base + "/api/smart-import", { method: "POST", headers: { cookie }, body: form });
        assert.equal(intakeResponse.status, 200);
        const intake = await intakeResponse.json();
        const observed = intake.offerHotelOptions.find(option => option.checkoutSourceId);
        assert(observed?.imageCandidates?.some(photo => photo.status === "CANDIDATE"));
        const payload = { destination: "Bucharest", currency: "EUR", smartImportIntakeId: intake.intakeId,
          flights: [{ price: 1333, importedFlightPrice: { kind: "operator" }, importSelection: { intakeId: intake.intakeId } }],
          hotels: [{ id: "checkout-test", name: observed.name, address: observed.address, room: observed.room,
            ratePlan: observed.ratePlan, price: 200 }, { name: "Independent Manual", images: [mockGalleryHost + "/manual.jpg"] }] };
        const write = (url, method, body, auth = cookie) => fetch(base + url, { method,
          headers: { cookie: auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const offers = "/api/offers";
        const outside = mockGalleryHost + "/outside.jpg";
        let result = await write(offers, "POST", { ...payload, hotels: [{ ...payload.hotels[0], images: [outside] }, payload.hotels[1]] });
        assert.equal(result.status, 422);
        assert.match((await result.json()).error, /Archived photo candidate required/);
        result = await write(offers, "POST", payload);
        assert.equal(result.status, 200);
        const { offer: checkoutOffer } = await result.json();
        assert.equal(checkoutOffer.hotels[0].smartImportIntakeId, intake.intakeId);
        assert.deepEqual(checkoutOffer.hotels[1].images, payload.hotels[1].images);
        const checkoutPath = offers + "/" + checkoutOffer.id;
        let current = await (await fetch(base + checkoutPath, { headers: { cookie } })).json();
        const target = current.offer.hotels[0];
        result = await write(checkoutPath, "PUT", { ...current.offer, expectedVersion: current.offerVersion,
          hotels: [{ ...payload.hotels[0], id: "altered-id", images: [outside] }, current.offer.hotels[1]] });
        assert.equal(result.status, 422);
        const candidatePath = checkoutPath + "/hotel-persistence";
        const getPhotos = () => fetch(base + candidatePath + "/" + target.id + "/candidates", { headers: { cookie } });
        const { candidates: choices } = await (await getPhotos()).json();
        const photo = choices.find(item => item.status === "CANDIDATE");
        assert(photo);
        const select = (candidate, auth = cookie) => write(candidatePath + "/images", "POST",
          { offerId: checkoutOffer.id, hotelId: target.id, expectedVersion: current.offerVersion,
            operationId: crypto.randomUUID(), confirmedHotelIdentity: true, candidates: [candidate] }, auth);
        assert.equal((await select({ hotelId: target.id, url: outside, source: "hotel-lookup" })).status, 422);
        assert.equal((await select({ hotelId: "altered-id", candidateId: photo.id, subject: "room" })).status, 422);
        assert.equal((await select({ hotelId: target.id, candidateId: photo.id, subject: "room" },
          "aya_session=" + sessionFor("QA2"))).status, 403);
        assert.equal((await select({ hotelId: target.id, candidateId: photo.id, subject: "room" })).status, 200);
        current = await (await fetch(base + checkoutPath, { headers: { cookie } })).json();
        const gallery = current.offer.hotels[0].images;
        assert.equal(gallery.length, 1);
        result = await write(checkoutPath, "PUT", { ...current.offer, expectedVersion: current.offerVersion,
          hotels: [{ ...payload.hotels[0], id: "altered-id", price: 225 }, current.offer.hotels[1]] });
        assert.equal(result.status, 200);
        const changed = (await result.json()).offer;
        assert.equal(changed.hotels[0].price, 225);
        assert.deepEqual(changed.hotels[0].images, gallery);
        assert.deepEqual(changed.hotels[1].images, payload.hotels[1].images);
        console.log("PASS checkout archive authority on POST/PUT and photo endpoint, altered IDs, mixed hotels, agency and price retention");
        const { id, photos, hotelId } = imageOffer;
        fs.rmSync(path.join(temp, "HOTEL_PRINT_IMAGES"), { recursive: true, force: true });
        assert.equal((await fetch(photos[0])).status, 200);
        console.log("PASS approved image survived removal of the print cache");
        await new Promise(resolve => {
          listener.close(resolve);
          listener.closeAllConnections();
        });
        listener = null;
        restarted = spawn(process.execPath, [filename], { stdio: "inherit", env: { ...process.env, SERPAPI_KEY: "" } });
        for (let attempts = 0; attempts < 60; attempts++) {
          try { if ((await fetch(base + "/api/health")).ok) break; } catch {}
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.equal((await fetch(photos[0])).status, 200);
        console.log("PASS approved image survived server restart");
        const detail = base + "/api/offers/" + id;
        const selectedQuery = "?selectedHotelId=" + encodeURIComponent(hotelId);
        assert((await (await fetch(detail + "/print" + selectedQuery)).text()).includes(photos[0]));
        fs.unlinkSync(path.join(temp, "HOTEL_APPROVED_IMAGES", path.basename(new URL(photos[0]).pathname)));
        assert.equal((await fetch(photos[0])).status, 404);
        const candidates = await (await fetch(detail + "/hotel-persistence/" + hotelId + "/candidates", { headers: { cookie } })).json();
        assert(candidates.candidates.some(candidate => candidate.status === "VERIFIED" && candidate.available === false));
        const admin = await (await browser.createBrowserContext()).newPage();
        await admin.setCacheEnabled(false);
        await admin.setRequestInterception(true);
        admin.on("request", request => request.url().startsWith(base) ? request.continue() : request.abort());
        admin.on("dialog", dialog => dialog.dismiss());
        await admin.setCookie({ name: "aya_session", value: session, url: base });
        await admin.goto(base + "/admin");
        await admin.evaluate(offerId => editOffer(offerId), id);
        const preview = '#hotelCards img[alt="Потвърдена снимка"]';
        await admin.waitForSelector(preview, { timeout: 5000 });
        await admin.$eval(preview, image => image.scrollIntoView({ block: "center" }));
        await admin.waitForFunction(() => [...document.querySelectorAll("#hotelCards span:not([hidden])")].some(el =>
          el.textContent === "Потвърдената снимка е недостъпна"));
        const client = await (await fetch(base + "/api/offers/view/" + id)).text();
        assert(!client.includes(photos[0]));
        assert.match(client, /Няма потвърдена снимка|data-hotel-image-placeholder="true"/);
        const print = await (await fetch(detail + "/print" + selectedQuery)).text();
        assert(!print.includes(photos[0]));
        assert.match(print, /Снимка за потвърждение/);
        const pdf = await fetch(detail + "/pdf" + selectedQuery);
        assert.equal(pdf.status, 200);
        const pdfText = execFileSync("pdftotext", ["-", "-"], { input: Buffer.from(await pdf.arrayBuffer()), encoding: "utf8" });
        assert.match(pdfText, /Снимка за потвърждение/);
        console.log("PASS durable approved photo after cache eviction and process restart; missing asset placeholders");

      }
      return;
    }
    const syntheticUpload = async (name, auth = cookie) => {
      const form = new FormData();
      form.append("image", new Blob([name], { type: "image/jpeg" }), name);
      const response = await fetch(base + "/api/smart-import", { method: "POST", headers: { cookie: auth }, body: form });
      assert.equal(response.status, 200);
      return response.json();
    };
    const boundEvidence = await syntheticUpload("hotel-checkout-replay.jpg");
    const beforeRecovery = api.visionCallCount();
    const recoveredEvidence = await fetch(base + `/api/smart-import/${boundEvidence.intakeId}`, { headers: { cookie } });
    assert.equal(recoveredEvidence.status, 200);
    const recoveredSources = (await recoveredEvidence.json()).sources;
    for (const source of recoveredSources) assert.equal((await fetch(base + `/api/smart-import/${boundEvidence.intakeId}/source/${source.sourceId}`, { headers: { cookie } })).status, 200);
    assert.equal(api.visionCallCount(), beforeRecovery, "archive recovery must not invoke Vision");
    let bindingDb = JSON.parse(fs.readFileSync(process.env.DB_FILE, "utf8"));
    const validationBody = { smartImportIntakeId: boundEvidence.intakeId,
      hotels: [{ smartImportIntakeId: boundEvidence.intakeId }] };
    assert.doesNotThrow(() => api.bindAppliedSmartImportIntake(validationBody, bindingDb, { user: { agencyId: "AGY-AYA" } }));
    const assertIntakeCode = (body, code, agency = "AGY-AYA") => assert.throws(
      () => api.bindAppliedSmartImportIntake(body, bindingDb, { user: { agencyId: agency } }), error => error.details?.code === code
    );
    assertIntakeCode({ ...validationBody, smartImportIntakeId: "SMART-1795542082853-a1b2c3" }, "SMART_IMPORT_INTAKE_UNKNOWN");
    assertIntakeCode({ smartImportIntakeId: boundEvidence.intakeId, hotels: [] }, "SMART_IMPORT_INTAKE_UNRELATED");
    const staleEvidence = await syntheticUpload("hotel-checkout-replay.jpg");
    bindingDb = JSON.parse(fs.readFileSync(process.env.DB_FILE, "utf8"));
    assertIntakeCode({ ...validationBody, smartImportIntakeId: staleEvidence.intakeId }, "SMART_IMPORT_INTAKE_STALE");
    const crossAgency = await syntheticUpload("hotel-checkout-replay.jpg", "aya_session=" + sessionFor("QA2"));
    bindingDb = JSON.parse(fs.readFileSync(process.env.DB_FILE, "utf8"));
    assertIntakeCode({ smartImportIntakeId: crossAgency.intakeId,
      hotels: [{ smartImportIntakeId: crossAgency.intakeId }] }, "SMART_IMPORT_INTAKE_AGENCY_MISMATCH");
    const stamped = api.bindHotelClassificationCorrections({ hotels: [{ stars: "", classificationProvenance: {
      kind: "operator-correction", sourceStars: "4", value: "", sourceIds: ["SRC-1"]
    } }] }, null, { user: { id: "QA" } });
    assert.equal(stamped.hotels[0].classificationProvenance.actorId, "QA");
    assert.equal(stamped.hotels[0].classificationProvenance.value, "");
    const restamped = api.bindHotelClassificationCorrections(structuredClone(stamped), stamped, { user: { id: "QA" } });
    assert.deepEqual(restamped.hotels[0].classificationProvenance, stamped.hotels[0].classificationProvenance);
    console.log("PASS authenticated Smart Import archive readback without Vision; offer intake binding rejects unknown, unrelated, stale and cross-agency IDs");
    if (process.argv.includes("--integrity-api-only")) return;
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const page = await browser.newPage();
    await page.setCookie({ name: "aya_session", value: session, url: base });
    await page.goto(base + "/admin", { waitUntil: "networkidle0" });
    page.on("dialog", dialog => dialog.accept());
    await page.evaluate(({ names, skyscanner }) => {
      const OriginalDate = Date;
      window.Date = class extends OriginalDate {
        constructor(...args) { super(...(args.length ? args : ["2026-11-24T12:00:00Z"])); }
        static now() { return OriginalDate.now(); }
      };
      window.open = () => null;
      document.getElementById("destination").value = "Истанбул";
      document.getElementById("travelDates").value = "25.11.2026 - 27.11.2026";
      document.getElementById("guests").value = skyscanner ? "2 пътници" : "2 възрастни";
      const transfer = new DataTransfer();
      for (const name of names) transfer.items.add(new File([name], name, { type: "image/jpeg" }));
      document.getElementById("smartImportImage").files = transfer.files;
    }, { names: Object.keys(fixture).map(name => name.startsWith("hotel") ? name.replace(".jpg", "-replay.jpg") : name), skyscanner });
    await page.evaluate(() => uploadSmartImport());
    const review = await page.$eval("#smartImportReview", node => node.textContent);
    for (const text of ["225,07 лв", "Booking Flights", "Skyscanner", "Intake ID:", "recoverable"]) assert(review.includes(text), text);
    const intakeId = await page.$eval("#smartImportRecoveryId", node => node.value);
    assert.match(intakeId, /^SMART-\d{13}-[a-f0-9]{6}$/);
    assert.equal(await page.$eval("#universalHotelStars", node => node.value), "4");
    assert.equal(await page.$eval("#reviewHotelPrice0", node => Number(node.value)), 190.98);
    assert.equal(await page.$("#reviewHotelPrice1"), null);
    await page.select("#reviewFlightCandidate", "1");
    assert.equal(await page.$eval("#universalFlightPrice", node => Number(node.value)), 288);
    const skyDebug = await page.$eval("#smartImportReview details pre", node => JSON.parse(node.textContent).flight);
    assert.equal(skyDebug.representation, "normalized-selected-candidate");
    assert.equal(skyDebug.provider, "Skyscanner");
    assert.deepEqual(skyDebug.sourceIds, ["SRC-4"]);
    assert.deepEqual(skyDebug.observations.map(item => [item.amount, item.priceUnit]), [[144,"unknown"],[288,"party-total"]]);
    assert.equal(skyDebug.flight.baggage, "");
    assert.equal(skyDebug.flight.outboundSegments[0].flightNumber, "");
    if (!skyscanner) await page.select("#reviewFlightCandidate", "0");
    assert.equal(await page.$eval("#universalFlightPrice", node => Number(node.value)), flightTotal);
    await page.evaluate(() => applyUniversalTravelIntakeResult());
    const applied = await page.evaluate(() => ({ hotels, flights }));
    assert.equal(await page.$eval("#hotelStars", node => node.value), "4");
    assert.equal(applied.hotels.length, 1);
    assert.deepEqual(applied.hotels[0].occupancy, { adults: 2, children: 0, rooms: 1, childAges: null, confirmed: false });
    assert.equal(applied.flights[0].price, flightTotal);
    assert.equal(applied.flights[0].outboundSegments[0].departure, "2026-11-25T12:55");
    console.log("PASS Chromium upload/review/Apply and untouched occupancy confirmation");

    const response = page.waitForResponse(res => res.url() === base + "/api/offers" && res.request().method() === "POST");
    await page.evaluate(() => {
      document.getElementById("clientName").value = "QA Istanbul";
      document.getElementById("markupPercent").value = "5";
      document.getElementById("finalPrice").value = "";
      confirmHotelOccupancy(0, true);
      return saveOffer();
    });
    const created = await response;
    const createdBody = await created.json();
    assert.equal(created.status(), 200, JSON.stringify(createdBody));
    assert.equal(created.request().postData() && JSON.parse(created.request().postData()).finalPrice, "");
    const id = createdBody.offer.id;
    const read = await fetch(base + "/api/offers/" + id, { headers: { cookie } });
    assert.equal(read.status, 200);
    const { offer } = await read.json();
    let latestSavedOffer = offer;
    assert.equal(offer.status, "draft");
    assert.equal(offer.hotelPrice, 190.98);
    assert.equal(offer.flightPrice, flightTotal);
    assert.equal(offer.basePrice, baseTotal);
    assert.equal(offer.markupPercent, 5);
    assert.equal(Number(offer.finalPrice.toFixed(2)), advertisedTotal);
    assert.equal(offer.hotels[0].occupancy.confirmed, true);
    assert.equal(offer.hotels[0].nights, 2);
    assert.equal(offer.hotels[0].stayDates, "25–27.11.2026");
    assert.equal(offer.hotels[0].meal, "Закуската е включена в цената");
    assert.equal(offer.hotels[0].transferOnRequest, true);
    assert.equal(offer.hotels[0].stars, "4");
    assert.equal(offer.smartImportIntakeId, intakeId);
    assert.equal(offer.hotels[0].nonRefundable, true);
    const proof = offer.hotels[0].importedPrice;
    assert.equal(proof.kind, "checkout");
    assert.equal(proof.version, 2);
    assert.deepEqual(proof.sourceIds, ["SRC-2"]);
    assert.deepEqual(offer.hotels[0].propertySourceIds, ["SRC-1"]);
    const rejected = [
      { ...proof, sourceId: undefined }, { ...proof, sourceId: "bad" },
      { ...proof, sourceId: "SRC-1" }, { ...proof, sourceId: "SRC-4" },
      { ...proof, referenceId: "substituted" }, { ...proof, intakeId: "SMART-1-a1b2c3" }
    ].map(importedPrice => ({ importedPrice }));
    rejected.push({ price: 225.07 }, { exchangeRate: 2 }, { ratePlan: "other" });
    const initialOfferCount = JSON.parse(fs.readFileSync(process.env.DB_FILE, "utf8")).offers.length;
    for (const change of rejected) {
      const result = await fetch(base + "/api/offers", {
        method: "POST", headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ destination: "Истанбул", status: "draft", hotels: [{ ...offer.hotels[0], ...change }] })
      });
      assert.equal(result.status, 422, JSON.stringify(change));
      assert.equal((await result.json()).details.hotelIndex, 0);
    }
    assert.equal(JSON.parse(fs.readFileSync(process.env.DB_FILE, "utf8")).offers.length, initialOfferCount);
    console.log("PASS referenced checkout, nine atomic 422 refusals and property source readback");
    assert.equal(offer.flights[0].importSelection.alternatives[0].amount, skyscanner ? 294 : 288);
    assert.equal(offer.flights[0].importSelection.provider, skyscanner ? "Skyscanner" : "Booking Flights");
    assert.equal(offer.flights[0].importedFlightPrice.kind, "source-total");
    assert.equal(offer.flights[0].outboundSegments[0].flightNumber, skyscanner ? "" : "PC272");
    if (skyscanner) assert(!JSON.stringify(offer.flights[0].baggage).includes("2 лични вещи"));
    else assert(JSON.stringify(offer.flights[0].baggage).includes("2 лични вещи"));
    assert.equal(offer.flights.length, 1);
    console.log("PASS local Admin save/readback 200/200", baseTotal, advertisedTotal);

    if (process.argv.includes("--offer-update-diagnostic")) {
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
      const url = base + "/api/offers/" + id;
      const requests = [];
      page.on("request", request => {
        if (request.url() === url) requests.push(request.method());
      });
      const field = "#hotelCards [data-classification-input]";
      const open = async () => {
        await page.evaluate(offerId => editOffer(offerId), id);
        assert.equal(await page.$eval("#offerUpdateDiagnosticJson", node => node.textContent), "");
      };
      const arm = async () => {
        await page.click("#offerUpdateDiagnostic summary");
        await page.click("#armOfferUpdateDiagnostic");
      };
      const readDiagnostic = () => page.$eval("#offerUpdateDiagnosticJson", node => JSON.parse(node.textContent));
      const waitForDiagnostic = () => page.waitForFunction(() => {
        const text = document.getElementById("offerUpdateDiagnosticJson").textContent;
        return text && JSON.parse(text).readback;
      });
      await open();
      requests.length = 0;
      await page.evaluate(() => saveOffer());
      assert.deepEqual(requests, ["PUT"]);

      await open();
      await page.evaluate(() => {
        const role = currentUser.role;
        currentUser.role = "agent";
        armOfferUpdateDiagnostic();
        if (offerUpdateDiagnostic) throw Error("Non-admin armed the diagnostic");
        currentUser.role = role;
      });
      await arm();
      await page.focus(field);
      await page.keyboard.press("Tab");
      await page.focus(field);
      await page.$eval(field, node => node.select());
      await page.keyboard.type("5");
      await page.keyboard.press("Tab");
      const sanitized = await page.evaluate(() => diagnosticClassification({
        hotelStars: "DO-NOT-EXPOSE-SECRET", hotels: [{ classificationProvenance: {
          kind: "operator-correction", sourceIds: ["SRC-1", "DO-NOT-EXPOSE-SECRET"],
          actorId: "admin@example.test"
        } }]
      }));
      assert.deepEqual(sanitized.legacyHotelStars, { state: "REDACTED" });
      assert.deepEqual(sanitized.hotels[0].stars, { state: "MISSING" });
      assert.deepEqual(sanitized.hotels[0].provenance.sourceIds, ["SRC-1"]);
      assert(!JSON.stringify(sanitized).includes("DO-NOT-EXPOSE") && !JSON.stringify(sanitized).includes("example.test"));
      requests.length = 0;
      await page.evaluate(() => saveOffer());
      await waitForDiagnostic();
      assert.deepEqual(requests, ["PUT", "GET"]);
      const report = await readDiagnostic();
      assert.deepEqual(new Set(report.events.map(event => event.type)), new Set(["blur", "input", "change"]));
      assert(report.events.every(event => Object.keys(event).sort().join(",") === "hotelIndex,timestamp,type,value"));
      assert.equal(report.beforeCollectForm.hotels[0].stars.value, "5");
      assert.equal(report.beforeSerialization.hotels[0].provenance.kind, "operator-correction");
      assert.deepEqual(report.serializedPut.legacyHotelStars, { state: "VALUE", value: "5" });
      assert.deepEqual(report.serializedPut.hotels[0].provenance.value, { state: "VALUE", value: "5" });
      assert.equal(report.update.returned.hotels[0].stars.value, "5");
      assert.equal(report.serverIntermediateNormalization, "UNOBSERVED");
      assert.equal(report.readback.state, "SAME_VERSION");
      assert.equal(report.update.http, 200);
      assert.equal(report.readback.http, 200);
      assert.equal(report.transaction.offerId, id);
      assert.match(report.transaction.expectedVersion, /^[a-f0-9]{64}$/);
      assert.equal(report.transaction.putOfferVersion, report.transaction.getOfferVersion);
      assert.notEqual(report.transaction.expectedVersion, report.transaction.putOfferVersion);
      assert.equal(report.assessment.status, "PASS");
      assert.equal(report.assessment.firstObservedDivergence, null);
      assert.equal(report.readback.returned.hotels[0].stars.value, "5");
      assert(!JSON.stringify(report).includes("DO-NOT-EXPOSE"));
      await page.evaluate(() => {
        const copy = copyText;
        copyText = text => { window.qaDiagnosticClipboard = text; };
        copyOfferUpdateDiagnostic();
        copyText = copy;
      });
      assert.deepEqual(JSON.parse(await page.evaluate(() => window.qaDiagnosticClipboard)), report);

      await open();
      await page.evaluate(() => addHotel({ name: "QA second hotel", stars: "3", price: 1 }));
      await arm();
      await page.focus(field);
      await page.$eval(field, node => node.select());
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Tab");
      const second = field + '[data-classification-input="1"]';
      await page.focus(second);
      await page.$eval(second, node => node.select());
      await page.keyboard.type("4");
      await page.keyboard.press("Tab");
      const clearRequest = page.waitForRequest(request => request.url() === url && request.method() === "PUT");
      requests.length = 0;
      await page.evaluate(() => saveOffer());
      await waitForDiagnostic();
      assert.deepEqual(requests, ["PUT", "GET"]);
      assert.equal(JSON.parse((await clearRequest).postData()).hotels[0].stars, "");
      const cleared = await readDiagnostic();
      assert.equal(cleared.update.http, 200);
      assert.equal(cleared.readback.state, "SAME_VERSION");
      for (const snapshot of [cleared.serializedPut, cleared.update.returned, cleared.readback.returned]) {
        assert.deepEqual(snapshot.hotels[0].stars, { state: "UNKNOWN", value: "" });
        assert.deepEqual(snapshot.hotels[1].stars, { state: "VALUE", value: "4" });
      }
      assert(cleared.events.some(event => event.hotelIndex === 0 && event.type === "input" && event.value.value === ""));
      assert(cleared.events.some(event => event.hotelIndex === 0 && event.type === "change" && event.value.value === ""));
      assert(cleared.events.some(event => event.hotelIndex === 1 && event.type === "change" && event.value.value === "4"));
      assert.equal(cleared.assessment.status, "PASS");

      const divergent = await page.evaluate(report => {
        report.serializedPut.hotels[1].stars.value = "3";
        return assessOfferUpdateDiagnostic(report);
      }, cleared);
      assert.deepEqual(divergent.firstObservedDivergence, { stage: "SERIALIZED_PUT", hotelIndex: 1, status: "FAIL" });

      const beforeForeign = fs.readFileSync(process.env.DB_FILE);
      const foreignCookie = "aya_session=" + sessionFor("QA2");
      assert.equal((await fetch(url, { headers: { cookie: foreignCookie } })).status, 403);
      assert.equal((await fetch(url, { method: "PUT", headers: { cookie: foreignCookie, "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: cleared.transaction.getOfferVersion }) })).status, 403);
      assert.deepEqual(fs.readFileSync(process.env.DB_FILE), beforeForeign);
      await open();
      await arm();
      await page.evaluate(() => cancelEdit());
      assert.equal(await page.$eval("#offerUpdateDiagnosticJson", node => node.textContent), "");
      assert.equal(await page.$eval("#offerUpdateDiagnostic", node => node.hidden), true);

      await open();
      await arm();
      await page.focus(second);
      await page.$eval(second, node => node.select());
      await page.keyboard.type("5");
      await page.keyboard.press("Tab");
      await page.evaluate(() => {
        const original = window.fetch;
        window.fetch = async (...args) => {
          const response = await original(...args);
          if (String(args[0]) === "/api/offers/" + editingDiagnosticOffer() && args[1]?.cache === "no-store") {
            return new Response(JSON.stringify({ ...(await response.json()), offerVersion: "f".repeat(64) }), { status: 200 });
          }
          return response;
        };
        function editingDiagnosticOffer() { return offerUpdateDiagnostic?.offerId; }
      });
      await page.evaluate(() => saveOffer());
      await waitForDiagnostic();
      const drift = await readDiagnostic();
      assert.deepEqual(drift.serializedPut.hotels[0].stars, { state: "UNKNOWN", value: "" });
      assert.deepEqual(drift.serializedPut.hotels[0].provenance.actorId, undefined);
      assert.equal(drift.readback.state, "UNKNOWN");
      assert.equal(drift.readback.versionDrift, true);
      assert.equal(drift.transaction.getOfferVersion, "f".repeat(64));
      assert.equal(drift.assessment.status, "UNKNOWN");
      assert.deepEqual(drift.assessment.checks.map(check => check.status), ["PASS", "PASS", "PASS", "UNKNOWN"]);
      assert.equal(await page.evaluate(report => assessOfferUpdateDiagnostic({ ...report, hotelOrderChanged: true }).status,
        cleared), "UNKNOWN");

      await open();
      await arm();
      await page.evaluate(() => { editingOfferVersion = "stale"; });
      requests.length = 0;
      await page.evaluate(() => saveOffer());
      assert.deepEqual(requests, ["PUT"]);
      assert.deepEqual((await readDiagnostic()).update, { state: "REJECTED_OR_UNAVAILABLE", http: 409, code: "OFFER_VERSION_CONFLICT" });
      assert.equal((await readDiagnostic()).readback.state, "NOT_EXECUTED");

      await open();
      await arm();
      await page.evaluate(() => { diagnosticClassification = () => { throw Error("Synthetic capture failure"); }; });
      const savedAfterFailure = page.waitForResponse(response => response.url() === url && response.request().method() === "PUT");
      requests.length = 0;
      await page.evaluate(() => saveOffer());
      assert.equal((await savedAfterFailure).status(), 200);
      assert.deepEqual(requests, ["PUT"]);
      console.log("PASS Android-sized Update diagnostic, trusted control events, redaction, PUT/GET, version drift, rejection and non-blocking capture failure");
      return;
    }

    const saveStarValue = async value => {
      await page.evaluate(offerId => editOffer(offerId), id);
      const selector = "#hotelCards .hotel-card input[placeholder=\"Unknown\"]";
      assert(await page.$(selector), "hotel star correction control must be visible after reopen");
      await page.$eval(selector, (node, nextValue) => {
        node.value = nextValue;
        node.dispatchEvent(new Event("change", { bubbles: true }));
      }, value);
      const savedResponse = page.waitForResponse(res => res.url() === base + "/api/offers/" + id && res.request().method() === "PUT");
      await page.evaluate(() => saveOffer());
      const result = await savedResponse;
      const body = await result.json();
      assert.equal(result.status(), 200, JSON.stringify(body));
      const readback = await fetch(base + "/api/offers/" + id, { headers: { cookie } });
      assert.equal(readback.status, 200);
      latestSavedOffer = (await readback.json()).offer;
      return latestSavedOffer;
    };
    const corrected = await saveStarValue("5");
    assert.equal(corrected.hotels[0].stars, "5");
    assert.equal(corrected.hotels[0].classificationProvenance.kind, "operator-correction");
    assert.equal(corrected.hotels[0].classificationProvenance.sourceStars, "4");
    assert.equal(corrected.hotels[0].classificationProvenance.value, "5");
    assert.equal(corrected.hotels[0].classificationProvenance.actorId, "QA");
    assert(corrected.hotels[0].classificationProvenance.correctedAt);
    await page.evaluate(offerId => editOffer(offerId), id);
    const resaveResponse = page.waitForResponse(res => res.url() === base + "/api/offers/" + id && res.request().method() === "PUT");
    await page.evaluate(() => saveOffer());
    assert.equal((await resaveResponse).status(), 200);
    const resaved = await (await fetch(base + "/api/offers/" + id, { headers: { cookie } })).json();
    assert.deepEqual(resaved.offer.hotels[0].classificationProvenance, corrected.hotels[0].classificationProvenance);
    latestSavedOffer = resaved.offer;
    const deliberateUnknown = await saveStarValue("");
    assert.equal(deliberateUnknown.hotels[0].stars, "");
    assert.equal(deliberateUnknown.hotels[0].classificationProvenance.value, "");
    assert.equal(deliberateUnknown.hotels[0].classificationProvenance.sourceStars, "4");
    console.log("PASS operator star correction and deliberate unknown survive Save, reopen, resave and readback with actor provenance");

    const visible = text => {
      for (const value of ["Beethoven Premium Hotel", "Невъзвръщаема тарифа", "2 нощувки", ...(skyscanner ? [] : ["PC272", "PC273"]),
        "При заявка, извън включените услуги"]) assert(text.includes(value), value);
      assert(text.includes(String(advertisedTotal)) || text.includes(String(advertisedTotal).replace(".", ",")));
      if (skyscanner) assert(!text.includes("PC272") && !text.includes("PC273"));
      assert(!text.includes("Genius credits"));
      assert(!text.includes("Skyscanner"));
    };
    const legacy = await fetch(base + "/api/offers/" + id + "/qa-preview", { headers: { cookie } });
    assert.equal(legacy.status, 200);
    visible(await legacy.text());
    const clientHtml = await api.renderOfferHtml(latestSavedOffer);
    visible(clientHtml);
    assert(!clientHtml.includes("Категория: 4 звезди"));
    const proposalInput = api.buildLegacyOfferPrintInput(latestSavedOffer);
    visible(api.renderGt63RegistryOfferHtml({ ...latestSavedOffer, proposalInput, proposalTemplate: proposalInput.proposalTemplate }));
    await page.goto(base + "/api/offers/" + id + "/print");
    visible(await page.$eval("body", node => node.innerText));
    const transferState = await page.$$eval(".gt63-print-service-card", cards => cards
      .filter(card => card.textContent.includes("Летищен трансфер"))
      .map(card => card.closest("[data-service-state]").dataset.serviceState));
    assert.deepEqual(transferState, ["pending"]);
    const pdf = await fetch(base + "/api/offers/" + id + "/pdf");
    assert.equal(pdf.status, 200);
    const pdfPath = path.join(temp, "istanbul.pdf");
    fs.writeFileSync(pdfPath, Buffer.from(await pdf.arrayBuffer()));
    const generatedPdfText = execFileSync("pdftotext", [pdfPath, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
    visible(generatedPdfText);
    assert(!generatedPdfText.includes("Категория: 4 звезди"));
    console.log("PASS legacy/registry HTML, Chromium Print and production PDF handler with pdftotext in local QA");

    if (process.argv.includes("--archive-recovery")) {
      const intakeId = proof.intakeId;
      const url = base + "/api/smart-import/" + intakeId;
      const archiveRoot = path.join(process.env.SOURCE_EVIDENCE_DIR, "offers", intakeId);
      const payloadPath = path.join(archiveRoot, "smart_import_response.json");
      const originalPath = path.join(archiveRoot, "original", "source_1.jpg");
      const original = fs.readFileSync(originalPath);
      assert.equal(original.toString(), "hotel-property-replay.jpg");
      const raw = fs.readFileSync(payloadPath);
      const payload = JSON.parse(raw);
      assert.equal(payload.intakeId, intakeId);
      const unboundForm = new FormData();
      unboundForm.append("image", new Blob(["skyscanner-unknown.jpg"], { type: "image/jpeg" }), "skyscanner-unknown.jpg");
      const unboundImport = await fetch(base + "/api/smart-import", { method: "POST", headers: { cookie }, body: unboundForm });
      assert.equal(unboundImport.status, 200);
      const unbound = await unboundImport.json();
      assert.equal(unbound.flightCandidates[0].checkoutBinding, undefined);
      const dbBytes = fs.readFileSync(process.env.DB_FILE);
      const archive = JSON.parse(dbBytes).smartImportPriceEvidenceV1[intakeId].archive;
      assert.equal(archive.responseDigest, crypto.createHash("sha256").update(raw).digest("hex"));
      assert.deepEqual(archive.originals.map(item => item.sourceId), ["SRC-1", "SRC-2", "SRC-3", "SRC-4"]);
      assert.equal(archive.originals[0].digest, crypto.createHash("sha256").update(original).digest("hex"));

      // A fresh process runs the actual server, with no synthetic extraction hooks.
      await new Promise(resolve => {
        listener.close(resolve);
        listener.closeAllConnections();
      });
      listener = null;
      restarted = spawn(process.execPath, [filename], { stdio: "ignore", env: process.env });
      const get = (suffix = "", auth = cookie) => fetch(url + suffix, { headers: auth ? { cookie: auth } : {} });
      let result;
      for (let attempt = 0; attempt < 60; attempt++) {
        try { result = await get(); break; } catch {}
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(result?.status, 200);
      assert.equal(result.headers.get("cache-control"), "private, no-store");
      const unboundRecovered = await fetch(base + "/api/smart-import/" + unbound.intakeId, { headers: { cookie } });
      assert.equal(unboundRecovered.status, 200);
      const unboundCandidate = (await unboundRecovered.json()).flightCandidates[0];
      assert.equal(unboundCandidate.checkoutBinding, undefined);
      assert.equal(unboundCandidate.observations[0].amount, 144);
      const recovered = await result.json();
      for (const key of ["flightCandidates", "offerHotelOptions", "hotel", "intakeId", "warnings"]) {
        assert.deepEqual(recovered[key], payload[key], key);
      }
      assert(recovered.sources.every(source => !source.storedPath));
      assert.equal((await get("", "")).status, 401);
      assert.equal((await get("/source/SRC-1", "")).status, 401);
      assert.equal((await get("", "aya_session=" + sessionFor("VIEWER"))).status, 403);
      const foreignAgency = "aya_session=" + sessionFor("QA2");
      assert.equal((await get("", foreignAgency)).status, 404);
      assert.equal((await get("/source/SRC-1", foreignAgency)).status, 404);
      assert.equal((await get("/source/SRC-9")).status, 404);
      assert.equal((await fetch(base + "/api/smart-import/SMART-1795528793607-c0cdad", { headers: { cookie } })).status, 404);
      const photo = await get("/source/SRC-1");
      assert.equal(photo.status, 200);
      assert.equal(photo.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(Buffer.from(await photo.arrayBuffer()), original);

      fs.renameSync(originalPath, originalPath + ".bak");
      assert.equal((await get()).status, 404);
      assert.equal((await get("/source/SRC-1")).status, 404);
      fs.symlinkSync(originalPath + ".bak", originalPath);
      assert.equal((await get("/source/SRC-1")).status, 404);
      fs.unlinkSync(originalPath);
      fs.writeFileSync(originalPath, "changed");
      assert.equal((await get()).status, 404);
      fs.renameSync(originalPath + ".bak", originalPath);
      fs.writeFileSync(payloadPath, Buffer.concat([raw, Buffer.from(" ")]));
      assert.equal((await get()).status, 404);
      fs.writeFileSync(payloadPath, raw);

      await page.goto(base + "/admin", { waitUntil: "networkidle0" });
      const imports = [];
      page.on("request", request => {
        if (request.url().includes("/api/smart-import")) imports.push(request.method());
      });
      await page.evaluate(async id => {
        document.getElementById("smartImportRecoveryId").value = id;
        await recoverSmartImport();
      }, intakeId);
      assert.deepEqual(imports, ["GET", "GET", "GET", "GET", "GET"]);
      assert.equal(await page.$$eval("#smartImportReview img", imgs => imgs.length), 4);
      assert.equal(await page.$eval("#reviewFlightCandidate", node => node.value), "");
      await page.evaluate(() => applyUniversalTravelIntakeResult());
      assert.equal(await page.evaluate(() => flights.length + hotels.length), 0);
      assert.deepEqual(fs.readFileSync(process.env.DB_FILE), dbBytes);
      console.log("PASS restart, original bytes/digests, authenticated Chromium recovery, capability/agency denial, missing or tampered archive and GET-only Review");
      return;
    }

    if (process.argv.includes("--flight-evidence-only")) {
      const target = base + "/api/offers/" + id;
      const readSnapshot = async () => (await (await fetch(target, { headers: { cookie } })).json());
      const snapshot = await readSnapshot();
      const flight = snapshot.offer.flights[0];
      const claim = flight.importedFlightPrice;
      const selection = flight.importSelection;
      const initialBytes = fs.readFileSync(process.env.DB_FILE);
      const apiRequest = (method, flight, overrides = {}, auth = cookie) => fetch(method === "PUT" ? target : base + "/api/offers", {
        method, headers: { cookie: auth, "content-type": "application/json" },
        body: JSON.stringify({ ...snapshot.offer, expectedVersion: snapshot.offerVersion, flights: [flight], ...overrides })
      });
      const replaceFlightText = (before, after) => JSON.parse(JSON.stringify(flight).replaceAll(before, after));
      const shifted = JSON.parse(JSON.stringify(flight).replaceAll("2026-11-25", "2026-12-02").replaceAll("2026-11-27", "2026-12-04"));
      const withoutProvenance = { ...flight, importedFlightPrice: undefined, importSelection: undefined };
      const cases = [
        [{ importedFlightPrice: { ...claim, referenceId: "forged" } }, {}, "FLIGHT_PRICE_REFERENCE_INVALID"],
        [{ importedFlightPrice: { ...claim, intakeId: "SMART-1-aaaaaa" } }, {}, "FLIGHT_PRICE_REFERENCE_INVALID"],
        [{ importedFlightPrice: { ...claim, candidateId: "other" } }, {}, "FLIGHT_PRICE_REFERENCE_INVALID"],
        [{ importSelection: { ...selection, provider: skyscanner ? "Booking Flights" : "Skyscanner" } }, {}, "FLIGHT_PRICE_REFERENCE_INVALID"],
        [{ importSelection: { ...selection, sourceIds: ["SRC-1"] } }, {}, "FLIGHT_PRICE_REFERENCE_INVALID"],
        [{ route: "SOF -> IST / IST -> SOF" }, {}, "FLIGHT_PRICE_ROUTE_MISMATCH"],
        [{}, { guests: "3 възрастни" }, "FLIGHT_PRICE_PASSENGERS_MISMATCH"],
        [{}, { guests: "1 възрастен и 1 дете" }, "FLIGHT_PRICE_PASSENGERS_MISMATCH"],
        [{ price: 144 }, {}, "FLIGHT_PRICE_AMOUNT_OR_FX_MISMATCH"],
        [{ importedFlightPrice: { ...claim, rate: 2 } }, {}, "FLIGHT_PRICE_AMOUNT_OR_FX_MISMATCH"],
        [{ importedFlightPrice: null }, {}, "FLIGHT_PRICE_PROVENANCE_REQUIRED"],
        [shifted, { travelDates: "02.12.2026 - 04.12.2026" }, "FLIGHT_PRICE_ITINERARY_MISMATCH"],
        [replaceFlightText("12:55", "13:55"), {}, "FLIGHT_PRICE_ITINERARY_MISMATCH"],
        [{ departure: flight.departure.replace("12:55", "13:55") }, {}, "FLIGHT_PRICE_ITINERARY_MISMATCH"],
        [replaceFlightText("Pegasus", "OtherAir"), {}, "FLIGHT_PRICE_ITINERARY_MISMATCH"],
        [skyscanner ? { outboundSegments: flight.outboundSegments.map(segment => ({ ...segment, flightNumber: "PC999" })), segments: undefined }
          : replaceFlightText("PC272", "PC999"), {}, "FLIGHT_PRICE_ITINERARY_MISMATCH"]
      ];
      for (const [change, overrides, code] of cases) {
        for (const method of ["POST", "PUT"]) {
          const response = await apiRequest(method, { ...flight, ...change }, overrides);
          assert.equal(response.status, 422, code);
          assert.deepEqual((await response.json()).details, { flightIndex: 0, code });
          assert.deepEqual(fs.readFileSync(process.env.DB_FILE), initialBytes);
        }
        assert.deepEqual(await readSnapshot(), snapshot);
      }
      assert.equal((await apiRequest("POST", flight, {}, "aya_session=" + sessionFor("QA2"))).status, 422);
      assert.deepEqual(fs.readFileSync(process.env.DB_FILE), initialBytes);
      for (const method of ["POST", "PUT"]) {
        const double = await apiRequest(method, flight, { flights: [flight, flight] });
        assert.equal(double.status, 422);
        assert.deepEqual((await double.json()).details, { flightIndex: 1, code: "FLIGHT_PRICE_MULTIPLE_CANDIDATES" });
        assert.deepEqual(fs.readFileSync(process.env.DB_FILE), initialBytes);
      }
      const removed = await apiRequest("PUT", withoutProvenance);
      assert.equal(removed.status, 422);
      assert.deepEqual((await removed.json()).details, { flightIndex: 0, code: "FLIGHT_PRICE_PROVENANCE_REQUIRED" });
      const flat = await apiRequest("PUT", flight, { flights: [] });
      assert.equal(flat.status, 422);
      assert.deepEqual((await flat.json()).details, { flightIndex: 0, code: "FLIGHT_PRICE_PROVENANCE_REQUIRED" });
      for (const method of ["POST", "PUT"]) {
        for (const pair of [[flight, { ...withoutProvenance, price: 144 }], [{ ...withoutProvenance, price: 144 }, flight]]) {
          const response = await apiRequest(method, flight, { flights: pair });
          assert.equal(response.status, 422);
          assert.deepEqual((await response.json()).details, {
            flightIndex: pair.findIndex(item => !item.importedFlightPrice), code: "FLIGHT_PRICE_MULTIPLE_CANDIDATES"
          });
          assert.deepEqual(fs.readFileSync(process.env.DB_FILE), initialBytes);
        }
      }
      assert.deepEqual(await readSnapshot(), snapshot);
      const resolved = await apiRequest("PUT", flight);
      assert.equal(resolved.status, 200);
      const refreshed = await readSnapshot();
      const manualPut = await apiRequest("PUT", { ...shifted, importedFlightPrice: { kind: "operator" } }, {
        expectedVersion: refreshed.offerVersion, travelDates: "02.12.2026 - 04.12.2026"
      });
      assert.equal(manualPut.status, 200);
      assert.deepEqual((await manualPut.json()).offer.flights[0].importedFlightPrice, { kind: "operator" });
      const operator = await apiRequest("POST", { ...flight, price: 300, importedFlightPrice: { kind: "operator" } });
      assert.equal(operator.status, 200);
      assert.deepEqual((await operator.json()).offer.flights[0].importedFlightPrice, { kind: "operator" });
      const legacyCreate = await apiRequest("POST", { ...flight, importSelection: undefined, importedFlightPrice: undefined });
      assert.equal(legacyCreate.status, 200);
      const legacyId = (await legacyCreate.json()).offer.id;
      const legacyUrl = base + "/api/offers/" + legacyId;
      const legacySnapshot = await (await fetch(legacyUrl, { headers: { cookie } })).json();
      const legacyResave = await fetch(legacyUrl, { method: "PUT", headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ ...legacySnapshot.offer, expectedVersion: legacySnapshot.offerVersion }) });
      assert.equal(legacyResave.status, 200);
      assert.equal((await legacyResave.json()).offer.flights[0].importedFlightPrice, undefined);
      if (!skyscanner) {
        await page.goto(base + "/admin", { waitUntil: "networkidle0" });
        await page.evaluate(() => {
          const transfer = new DataTransfer();
          transfer.items.add(new File(["skyscanner-unknown.jpg"], "skyscanner-unknown.jpg", { type:"image/jpeg" }));
          document.getElementById("smartImportImage").files = transfer.files;
          return uploadSmartImport();
        });
        const debug = await page.$eval("#smartImportReview details pre", node => JSON.parse(node.textContent).flight);
        assert.equal(debug.observations[0].amount, 144);
        assert.equal(debug.flight.price, 0);
        assert.deepEqual(debug.warnings, ["FLIGHT_PRICE_SCOPE_UNKNOWN"]);
        await page.evaluate(() => applyUniversalTravelIntakeResult());
        assert.equal(await page.evaluate(() => flights.length), 0);
      }
      console.log("PASS itinerary and provenance POST/PUT matrix, atomic readback, explicit operator conversion and legacy resave");
      return;
    }

    const submit = (hotel, auth = cookie) => fetch(base + "/api/offers", {
      method: "POST", headers: { cookie: auth, "content-type": "application/json" },
      body: JSON.stringify({ status: "draft", destination: "Истанбул", hotels: [hotel] })
    });
    const otherAgency = await submit(offer.hotels[0], "aya_session=" + sessionFor("QA2"));
    assert.equal(otherAgency.status, 422);
    const legacyCreate = await submit({ name: "Legacy hotel", price: 100 });
    assert.equal(legacyCreate.status, 200);
    const legacyOffer = (await legacyCreate.json()).offer;
    const readLegacy = await fetch(base + "/api/offers/" + legacyOffer.id, { headers: { cookie } });
    const legacySnapshot = await readLegacy.json();
    const put = (snapshot) => fetch(base + "/api/offers/" + snapshot.offer.id, {
      method: "PUT", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ ...snapshot.offer, expectedVersion: snapshot.offerVersion })
    });
    assert.equal((await put(legacySnapshot)).status, 200);

    async function upload(names) {
      await page.goto(base + "/admin", { waitUntil: "networkidle0" });
      await page.evaluate(fileNames => {
        const OriginalDate = Date;
        window.Date = class extends OriginalDate {
          constructor(...args) { super(...(args.length ? args : ["2026-11-24T12:00:00Z"])); }
          static now() { return OriginalDate.now(); }
        };
        document.getElementById("travelDates").value = "25.11.2026 - 27.11.2026";
        const transfer = new DataTransfer();
        for (const name of fileNames) transfer.items.add(new File([name], name, { type: "image/jpeg" }));
        document.getElementById("smartImportImage").files = transfer.files;
      }, names);
      await page.evaluate(() => uploadSmartImport());
    }

    const readOffer = async id => {
      const response = await fetch(base + "/api/offers/" + id, { headers: { cookie } });
      assert.equal(response.status, 200);
      return response.json();
    };
    const importHotel = async filename => {
      const form = new FormData();
      form.append("image", new Blob([filename], { type: "image/jpeg" }), filename);
      const response = await fetch(base + "/api/smart-import", { method: "POST", headers: { cookie }, body: form });
      assert.equal(response.status, 200);
      const hotel = (await response.json()).offerHotelOptions[0];
      const { rate, eurPrice, ...reference } = hotel.checkoutBinding;
      return { ...hotel, sourcePrice: hotel.price, sourceCurrency: hotel.currency, exchangeRate: rate,
        currency: "EUR", price: eurPrice, importedPrice: { kind: "checkout", ...reference } };
    };
    async function assertScopeRejected(snapshot, change, fields, code = "CHECKOUT_COMMERCIAL_SCOPE_MISMATCH") {
      const hotel = { ...snapshot.offer.hotels[0], ...change };
      const before = fs.readFileSync(process.env.DB_FILE);
      const responses = [
        await submit(hotel),
        await put({ ...snapshot, offer: { ...snapshot.offer, hotels: [hotel] } })
      ];
      for (const response of responses) {
        assert.equal(response.status, 422);
        assert.deepEqual((await response.json()).details, { hotelIndex: 0, code, ...(fields ? { fields } : {}) });
      }
      assert.deepEqual(await readOffer(snapshot.offer.id), snapshot);
      assert.deepEqual(fs.readFileSync(process.env.DB_FILE), before);
    }
    const scopeCreate = await submit(offer.hotels[0]);
    assert.equal(scopeCreate.status, 200);
    const scopeId = (await scopeCreate.json()).offer.id;
    const original = await readOffer(scopeId);
    const originalHotel = original.offer.hotels[0];
    const pendingCreate = await submit({ ...originalHotel, occupancy: { ...originalHotel.occupancy, confirmed: false } });
    assert.equal(pendingCreate.status, 200);
    const pending = await readOffer((await pendingCreate.json()).offer.id);
    const confirm = await put({ ...pending, offer: { ...pending.offer, hotels: [originalHotel] } });
    assert.equal(confirm.status, 200);
    const confirmed = await readOffer(pending.offer.id);
    assert.equal(confirmed.offer.hotels[0].occupancy.confirmed, true);
    assert.deepEqual(confirmed.offer.hotels[0].importedPrice, proof);
    assert.equal((await submit(originalHotel)).status, 200);

    const changes = [
      [{ occupancy: { ...originalHotel.occupancy, adults: 3 } }, "adults"],
      [{ occupancy: { ...originalHotel.occupancy, children: 1 } }, "children"],
      [{ occupancy: { ...originalHotel.occupancy, rooms: 2 } }, "rooms"],
      [{ nights: 3 }, "nights"], [{ meal: "Без изхранване" }, "meal"],
      [{ nonRefundable: false }, "nonRefundable"]
    ];
    for (const [change, field] of changes) {
      // Child age evidence is unknown again when the child count changes.
      await assertScopeRejected(original, change, field === "children" ? ["children", "childAges"] : [field]);
    }

    const child = await importHotel("hotel-child.jpg");
    const newBinding = await put({ ...original, offer: { ...original.offer, hotels: [child] } });
    assert.equal(newBinding.status, 200);
    const childSnapshot = await readOffer(scopeId);
    assert.equal(childSnapshot.offer.hotels[0].occupancy.children, 1);
    assert.equal(childSnapshot.offer.hotels[0].importedPrice.referenceId, child.importedPrice.referenceId);
    await assertScopeRejected(childSnapshot, { occupancy: { ...child.occupancy, childAges: [8] } }, ["childAges"]);
    const equivalent = { ...child, meal: "  ВКЛЮЧЕНА   ЗАКУСКА ", nights: "2",
      occupancy: { adults: "2", children: "1", rooms: "1", childAges: ["7"] } };
    assert.equal((await submit(equivalent)).status, 200);
    assert.equal((await put({ ...childSnapshot, offer: { ...childSnapshot.offer, hotels: [equivalent] } })).status, 200);

    const unknown = await importHotel("hotel-unknown.jpg");
    const unknownResponse = await submit(unknown);
    assert.equal(unknownResponse.status, 200);
    const unknownSnapshot = await readOffer((await unknownResponse.json()).offer.id);
    await assertScopeRejected(unknownSnapshot, { nonRefundable: false }, ["nonRefundable"]);
    await assertScopeRejected(unknownSnapshot, { occupancy: { children: 0 } }, ["children", "childAges"]);
    const refundable = await importHotel("hotel-refundable.jpg");
    const refundableResponse = await submit(refundable);
    assert.equal(refundableResponse.status, 200);
    assert.equal((await refundableResponse.json()).offer.hotels[0].nonRefundable, false);

    // Seed a pre-change server record in the isolated DB, without adding commercial evidence to it.
    const db = JSON.parse(fs.readFileSync(process.env.DB_FILE, "utf8"));
    const intake = db.smartImportPriceEvidenceV1[proof.intakeId];
    const v1 = { ...intake.records[0], version: 1, referenceId: crypto.randomUUID() };
    delete v1.commercialScope;
    intake.records.push(v1);
    fs.writeFileSync(process.env.DB_FILE, JSON.stringify(db));
    const latest = await readOffer(scopeId);
    await assertScopeRejected(latest, { importedPrice: { ...proof, version: 1, referenceId: v1.referenceId } },
      undefined, "CHECKOUT_COMMERCIAL_SCOPE_UNAVAILABLE");

    await page.goto(base + "/admin", { waitUntil: "networkidle0" });
    await page.evaluate(offerId => editOffer(offerId), scopeId);
    const alerts = [];
    const captureAlert = dialog => alerts.push(dialog.message());
    page.on("dialog", captureAlert);
    await page.evaluate(() => { hotels[0].nights = 3; return saveOffer(); });
    assert(alerts.some(message => message.includes("nights") && message.includes("Използвай операторска цена")));
    assert.deepEqual((await readOffer(scopeId)).offer.hotels[0].importedPrice, latest.offer.hotels[0].importedPrice);
    await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(item => item.textContent === "Използвай операторска цена");
      button.click();
      return saveOffer();
    });
    page.off("dialog", captureAlert);
    const operatorSnapshot = await readOffer(scopeId);
    assert.equal(operatorSnapshot.offer.hotels[0].nights, 3);
    assert.deepEqual(operatorSnapshot.offer.hotels[0].importedPrice, { kind: "operator", sourceIds: [] });
    console.log("PASS commercial scope POST/PUT matrix, atomic refusals, normalization, legacy, fresh checkout and explicit Admin operator choice");
    for (const [name, expected, absent] of [
      ["hotel-incomplete-7237049.jpg", "възрастни, деца, стаи, нощувки, дати на престоя, условия за възстановяване, заявка за трансфер", null],
      ["hotel-unknown-children.jpg", "деца.", "нощувки"],
      ["hotel-explicit-zero-false.jpg", null, "за проверка —"]
    ]) {
      const captured = page.waitForResponse(response =>
        response.url().endsWith("/api/smart-import") && response.request().method() === "POST");
      await upload([name, "hotel-property-completeness.jpg"]);
      const result = await (await captured).json();
      assert.deepEqual(result.sources.map(source => [source.sourceId, source.flightProvider]), [["SRC-1", ""], ["SRC-2", ""]]);
      assert.equal(result.flightCandidates, undefined);
      const reviewText = await page.$eval("#smartImportReview", node => node.innerText.split("Debug JSON")[0]);
      if (expected) assert(reviewText.includes(expected), reviewText);
      if (absent) assert(!reviewText.includes(absent), reviewText);
      const checkout = result.hotel.hints[0];
      assert.equal(checkout.occupancy.children, name.includes("zero") ? 0 : null);
      assert.equal(checkout.transferOnRequest, name.includes("incomplete") ? null : !name.includes("false"));
      assert.equal(result.offerHotelOptions[0].transferOnRequest, checkout.transferOnRequest);
      assert.deepEqual(result.offerHotelOptions[0].occupancy, checkout.occupancy);
      if (name.includes("false")) {
        assert.equal(checkout.nonRefundable, false);
        assert.deepEqual(result.offerHotelOptions[0].propertySourceIds, []);
        assert.equal(result.propertyReview[0].sourceId, "SRC-2");
        assert.equal(result.propertyReview[0].conflict, true);
      } else {
        assert.deepEqual(result.offerHotelOptions[0].propertySourceIds, ["SRC-2"]);
      }
    }
    console.log("PASS checkout completeness warnings in Chromium Review and source classification");
    // Replay an already returned intake, without upload or a Vision call.
    await page.goto(base + "/admin", { waitUntil: "networkidle0" });
    const recovery = {
      reviewTarget: "smartImportReview", mode: "GT63_SMART_IMPORT",
      intakeId: "SMART-1795528793607-c0cdad",
      flightCandidates: [
        { provider: "Booking Flights", sourceIds: ["SRC-2"], flight: { price: 0 },
          observations: [{ ...fixture["booking-flights.jpg"].priceObservations[0], sourceId: "SRC-2",
            passengerScope: { count: null } }] },
        { provider: "Skyscanner", sourceIds: ["SRC-1"], flight: { price: 0 },
          observations: fixture["skyscanner.jpg"].priceObservations.map(item => ({ ...item, sourceId: "SRC-1" })) }
      ]
    };
    await page.evaluate(data => renderUniversalTravelReview(data), recovery);
    assert.equal(await page.$eval("#reviewFlightCandidate", input => input.value), "");
    assert.equal(await page.$eval("#smartImportReview details pre",
      node => JSON.parse(node.textContent).flight.representation), "normalized-preview-candidate");
    assert(await page.$("#reviewFlightOperatorPrice"));
    const appliedCount = () => page.evaluate(() => flights.length);
    await page.evaluate(() => applyUniversalTravelIntakeResult());
    assert.equal(await appliedCount(), 0);
    await page.select("#reviewFlightCandidate", "0");
    for (const price of ["-1", "0.001", "294"]) {
      await page.$eval("#reviewFlightOperatorPrice", (input, value) => { input.value = value; }, price);
      await page.evaluate(() => applyUniversalTravelIntakeResult());
      assert.equal(await appliedCount(), 0);
    }
    await page.evaluate(() => {
      document.getElementById("universalFlightAirline").value = "Pegasus";
      document.getElementById("universalFlightRoute").value = "SOF -> SAW / SAW -> SOF";
      document.getElementById("universalFlightDeparture").value = "25-ноем. 12:55";
      document.getElementById("universalFlightArrival").value = "27-ноем. 18:05";
    });
    await page.evaluate(() => applyUniversalTravelIntakeResult());
    assert.equal(await appliedCount(), 0);
    await page.evaluate(() => {
      document.getElementById("universalFlightDeparture").value = "2026-11-25 12:55";
      document.getElementById("universalFlightArrival").value = "2026-11-27 18:05";
    });
    await page.evaluate(() => applyUniversalTravelIntakeResult());
    assert.equal(await appliedCount(), 1);
    const recovered = await page.evaluate(() => flights[0]);
    assert.deepEqual(recovered.importedFlightPrice, { kind: "operator" });
    assert.deepEqual(recovered.outboundSegments, []);
    const recoveredPost = await fetch(base + "/api/offers", {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ destination: "Истанбул", status: "draft", currency: "EUR",
        travelDates: "25.11.2026 - 27.11.2026", flights: [recovered] })
    });
    assert.equal(recoveredPost.status, 200);
    const savedRecovery = (await readOffer((await recoveredPost.json()).offer.id)).offer.flights[0];
    assert.deepEqual(savedRecovery.importedFlightPrice, { kind: "operator" });
    assert.equal(savedRecovery.price, 294);
    assert.equal(savedRecovery.importSelection.intakeId, recovery.intakeId);
    assert.deepEqual(savedRecovery.importSelection.sourceIds, ["SRC-2"]);
    assert.equal(savedRecovery.importSelection.observations[0].amount, 294);
    assert.equal(savedRecovery.importSelection.observations[0].passengerScope.count, null);
    assert.deepEqual(savedRecovery.importSelection.alternatives[0].observations.map(item => item.amount), [144, 288]);
    await upload(["hotel-unknown-children.jpg"]);
    assert.equal(await page.$("#reviewFlightOperatorPrice"), null);
    await page.evaluate(() => applyUniversalTravelIntakeResult());
    assert.equal(await appliedCount(), 0);
    assert.equal(await page.evaluate(() => hotels.length), 1);
    console.log("PASS existing intake replay, explicit choice, operator/date guards, readback provenance and hotel-only Apply");
    if (process.argv.includes("--commercial-scope-only")) return;

    await upload(["hotel-no-address.jpg", "hotel-conflicting.jpg", "hotel-checkout.jpg",
      "hotel-other-checkout.jpg", "booking-flights.jpg", "skyscanner.jpg"]);
    const propertyText = await page.$eval("#smartImportReview", node => node.textContent);
    for (const text of ["SRC-1", "SRC-2", "Istanbul", "Beta 2", "Изключи този документ"]) assert(propertyText.includes(text));
    await page.select("#reviewProperty0", "0");
    await page.select("#reviewProperty1", "0");
    await page.evaluate(() => applyUniversalTravelIntakeResult());
    assert.equal(await page.evaluate(() => hotels.length), 0);
    await page.select("#reviewProperty1", "exclude");
    await page.select("#reviewFlightCandidate", "1");
    await page.evaluate(() => {
      document.getElementById("reviewHotelPrice0").value = "191.98";
      document.getElementById("reviewHotelOperator0").checked = true;
      document.getElementById("reviewHotelOperator1").checked = true;
    });
    await page.evaluate(() => applyUniversalTravelIntakeResult());
    const reviewed = await page.evaluate(() => ({ hotels, flights }));
    assert.equal(reviewed.hotels.length, 2);
    assert.deepEqual(reviewed.hotels[0].propertySourceIds, ["SRC-1"]);
    assert.equal(reviewed.hotels[0].transferOnRequest, true);
    assert.equal(reviewed.hotels[1].transferOnRequest, undefined);
    assert.equal(reviewed.hotels[1].price, 190.98);
    assert.equal(reviewed.hotels[1].importedPrice.kind, "operator");
    assert.equal(reviewed.flights[0].price, 288);
    assert.equal(reviewed.flights[0].importSelection.provider, "Skyscanner");
    assert(!JSON.stringify(reviewed.flights[0].baggage).includes("2 лични вещи"));
    const operator = await submit(reviewed.hotels[0]);
    assert.equal(operator.status, 200);
    assert.deepEqual((await operator.json()).offer.hotels[0].importedPrice, { kind: "operator", sourceIds: [] });
    console.log("PASS cross-agency rejection, legacy resave, explicit property link/exclusion and operator price");

    {
      await upload(["hotel-rin-total.jpg"]);
      assert.equal(await page.$eval("#universalHotelMeal", node => node.value), "Закуската не е включена");
      await page.evaluate(() => applyUniversalTravelIntakeResult());
      const rinHotel = await page.evaluate(() => hotels[0]);
      assert.equal(rinHotel.price,1444);
      assert.equal(rinHotel.mealSourceText,"Breakfast Excluded");

      const headers = { cookie, "content-type":"application/json" };
      const requestOffer = async (url, method, body) => fetch(base + url, { method, headers,
        ...(body && { body:JSON.stringify(body) }) });
      const safeHotel = { ...rinHotel, id:"rin-qa", selected:true, occupancy:{ ...rinHotel.occupancy, confirmed:true } };
      const unsafeHotel = { id:"caro-qa", name:"QA insufficient checkout", price:1941.90, currency:"EUR",
        occupancy:{adults:2, children:0, rooms:1, confirmed:true}, selected:false };
      const packageData = { status:"draft", destination:"Bucharest", travelDates:"2026-12-01 - 2026-12-11",
        guests:"3 adults", markupPercent:5, hotels:[safeHotel,unsafeHotel],
        flights:[{airline:"QA Airline",route:"SOF → OTP / OTP → SOF",price:200,baggage:"1",
          outboundSegments:[{from:"SOF",to:"OTP",flightNumber:"QA101",departure:"2026-12-01T10:00",arrival:"2026-12-01T11:00"}],
          inboundSegments:[{from:"OTP",to:"SOF",flightNumber:"QA102",departure:"2026-12-11T10:00",arrival:"2026-12-11T11:00"}]}] };
      const draft = await requestOffer("/api/offers","POST",packageData);
      assert.equal(draft.status,200);
      const offerId = (await draft.json()).offer.id;
      const route = "/api/offers/" + offerId;
      const before = await readOffer(offerId);
      assert.equal(before.offer.hotels[0].price,1444);
      assert.equal(before.offer.hotels[0].mealSourceText,"Breakfast Excluded");
      const beforeUnsafe = fs.readFileSync(process.env.DB_FILE);
      for (const [url,method,body] of [
        ["/api/offers","POST",{...packageData,status:"ready"}],
        [route,"PUT",{...before.offer,status:"sent",expectedVersion:before.offerVersion}],
        ...["ready","sent","booked"].map(status=>[route+"/status","PATCH",{status}]),
        [route+"/book","POST"], [route+"/click","POST"], ["/api/offers/view/"+offerId,"GET"],
        [route+"/print?selectedHotelId=caro-qa","GET"], [route+"/print?mode=comparison","GET"],
        [route+"/pdf?selectedHotelId=caro-qa","GET"]
      ]) {
        const refused = await requestOffer(url,method,body);
        assert.equal(refused.status,422,method+" "+url);
        assert.equal((await refused.json()).error,"AYA_HOTEL_OCCUPANCY_BLOCKED",method+" "+url);
        assert.deepEqual(fs.readFileSync(process.env.DB_FILE),beforeUnsafe);
      }
      const selectedPrint = await requestOffer(route+"/print?selectedHotelId=rin-qa","GET");
      assert.equal(selectedPrint.status,200);
      assert.match(await selectedPrint.text(),/Закуската не е включена/);
      await page.evaluate(id=>editOffer(id),offerId);
      assert.match(await page.$eval("#hotelCards",node=>node.innerText),/2 от 3/);
      const edited = { ...before.offer, hotels:[safeHotel, {...unsafeHotel,id:"second-safe",name:"QA valid alternative",
        occupancy:{adults:3,children:0,rooms:2,confirmed:true},meal:"Breakfast Included"}] };
      const result = await put({ ...before, offer:edited });
      assert.equal(result.status,200);
      const reread = await readOffer(offerId);
      assert.equal(reread.offer.hotels.length,2);
      assert.equal(reread.offer.hotels[0].mealSourceText,"Breakfast Excluded");
      assert.equal(reread.offer.finalPrice,1726.2);
      const published = await requestOffer("/api/offers/view/"+offerId,"GET");
      const html = await published.text();
      assert.equal(published.status,200);
      assert.match(html,/Закуската не е включена/);
      assert.match(html,/QA valid alternative/);
      assert.match(html,/Багажът подлежи на потвърждение/);
      assert.doesNotMatch(html,/mealSourceText|checkoutBinding|Total Reservation/);
      const pdf = await requestOffer(route+"/pdf?selectedHotelId=rin-qa","GET");
      assert.equal(pdf.status,200);
      const pdfText = execFileSync("pdftotext",["-","-"],{input:Buffer.from(await pdf.arrayBuffer()),encoding:"utf8"});
      assert.match(pdfText,/Закуската не е включена/);
      assert.match(pdfText.replace(/\s+/g," "),/Багажът подлежи на потвърждение/);
      const freshlyRead = await readOffer(offerId);
      assert.equal(freshlyRead.offer.hotels[0].occupancy.adults,3);
      assert.equal(freshlyRead.offer.hotels[1].occupancy.adults,3);
      const buildLegacyInput = require("../gt63-core/legacy-offer-print-input").buildLegacyOfferPrintInput;
      const proposal = buildLegacyInput({ ...before.offer, hotels:[safeHotel,unsafeHotel] });
      proposal.hotelOptions.reverse();
      proposal.selectedHotelIndex = 0;
      const createProposal = async (guests, input) => {
        const response = await requestOffer("/api/offers","POST",{...packageData,guests,proposalInput:input,proposalTemplate:input.proposalTemplate});
        assert.equal(response.status,200);
        return (await response.json()).offer.id;
      };
      const projectionId = await createProposal("3 vazrastni",proposal);
      const projectionRoute = "/api/offers/"+projectionId;
      for (const [suffix,expected] of [["/print",200],["/print?selectedHotelId=rin-qa",200],
        ["/print?selectedHotelId=caro-qa",422],["/print?mode=comparison",422],["/pdf?mode=comparison",422],
        ["/pdf?selectedHotelId=missing",400]]) {
        const response=await requestOffer(projectionRoute+suffix,"GET");
        assert.equal(response.status,expected,suffix);
        if(expected===400) assert.equal((await response.json()).error,"GT63_PRINT_INVALID_SELECTED_HOTEL_ID");
        if(expected===200) {
          const output=await response.text();
          assert.match(output,/QA RIN reservation/);
          assert.doesNotMatch(output,/QA insufficient checkout/);
        }
      }
      assert.equal((await requestOffer("/api/offers/view/"+projectionId+"?selectedHotelId=rin-qa","GET")).status,422);
      const selectedPdf=await requestOffer(projectionRoute+"/pdf?selectedHotelId=rin-qa","GET");
      assert.equal(selectedPdf.status,200);
      const selectedText=execFileSync("pdftotext",["-","-"],{input:Buffer.from(await selectedPdf.arrayBuffer()),encoding:"utf8"});
      assert.match(selectedText,/QA RIN reservation/);
      assert.doesNotMatch(selectedText,/QA insufficient checkout/);
      for (const format of ["print","pdf"]) {
        const comparison=await requestOffer(route+"/"+format+"?mode=comparison","GET");
        assert.equal(comparison.status,200);
        const text = format === "pdf"
          ? execFileSync("pdftotext",["-","-"],{input:Buffer.from(await comparison.arrayBuffer()),encoding:"utf8"})
          : await comparison.text();
        for (const name of ["QA RIN reservation","QA valid alternative"]) assert(text.replace(/\s+/g," ").includes(name));
      }
      const stale=structuredClone(proposal);
      stale.hotelOptions[0].name="QA stale reference";
      const staleId=await createProposal("3 adults",stale);
      const staleRoute="/api/offers/"+staleId;
      assert.equal((await requestOffer(staleRoute+"/print?selectedHotelId=rin-qa","GET")).status,200);
      for (const suffix of ["/print?selectedHotelId=caro-qa","/print?mode=comparison","/pdf?mode=comparison"]) {
        assert.equal((await requestOffer(staleRoute+suffix,"GET")).status,422,suffix);
      }
      assert.equal((await requestOffer("/api/offers/view/"+staleId,"GET")).status,422);
      const unknownId=await createProposal("3 adults or 2 adults",proposal);
      assert.equal((await requestOffer("/api/offers/"+unknownId+"/print?selectedHotelId=rin-qa","GET")).status,422);
      assert.equal((await put(await readOffer(unknownId))).status,200);

      // Replay the actual pre-PR61 V2 identity encoding against a saved offer.
      const checkout = freshlyRead.offer.hotels[0].importedPrice;
      const dbFile=process.env.DB_FILE;
      const db=JSON.parse(fs.readFileSync(dbFile,"utf8"));
      const intake=db.smartImportPriceEvidenceV1[checkout.intakeId];
      const bound=intake.records.find(item=>item.referenceId===checkout.referenceId);
      bound.identity[4]="2026-12-01,2026-12-11";
      fs.writeFileSync(dbFile,JSON.stringify(db));
      const beforeLegacyUpdate=await readOffer(offerId);
      beforeLegacyUpdate.offer.notes="QA unrelated note";
      assert.equal((await put(beforeLegacyUpdate)).status,200);
      const legacyReadback=await readOffer(offerId);
      assert.equal(legacyReadback.offer.notes,"QA unrelated note");
      assert.deepEqual(legacyReadback.offer.hotels[0].importedPrice,checkout);
      const legacyDb=JSON.parse(fs.readFileSync(dbFile,"utf8"));
      const legacyIntake=legacyDb.smartImportPriceEvidenceV1[checkout.intakeId];
      legacyIntake.records.find(item=>item.referenceId===checkout.referenceId).identity[4]="[object object]";
      fs.writeFileSync(dbFile,JSON.stringify(legacyDb));
      assert.equal((await put(await readOffer(offerId))).status,200,"recover only from integrity-checked archived checkout");
      const missingArchive=JSON.parse(fs.readFileSync(dbFile,"utf8"));
      delete missingArchive.smartImportPriceEvidenceV1[checkout.intakeId].archive;
      fs.writeFileSync(dbFile,JSON.stringify(missingArchive));
      const beforeUnavailable=fs.readFileSync(dbFile);
      const unavailable=await put(await readOffer(offerId));
      assert.equal(unavailable.status,422);
      assert.equal((await unavailable.json()).details.code,"CHECKOUT_STAY_IDENTITY_UNAVAILABLE");
      assert.deepEqual(fs.readFileSync(dbFile),beforeUnavailable);
      const operatorEdit=await readOffer(offerId);
      operatorEdit.offer.hotels[0].importedPrice={kind:"operator"};
      assert.equal((await put(operatorEdit)).status,200);
      const operatorReadback=(await readOffer(offerId)).offer.hotels[0];
      assert.deepEqual(operatorReadback.importedPrice,{kind:"operator",sourceIds:[]});
      assert.equal(operatorReadback.price,1444);
      console.log("PASS IR-01 transliterated party and exact publication projection; IR-03 legacy V2 Update and archive recovery");
      console.log("PASS Bucharest-derived RIN Review/Apply, Save/reopen/Update, coverage boundary matrix, atomic refusals, valid alternatives, HTML and PDF");

    }

    await upload(["hotel-foreign.jpg"]);
    await page.evaluate(() => applyUniversalTravelIntakeResult());
    const foreign = await page.evaluate(() => hotels[0]);
    assert.equal(foreign.sourceCurrency, "USD");
    assert.equal(foreign.sourcePrice, 248.28);
    assert.equal(foreign.exchangeRate, 1.3);
    assert.equal(foreign.price, 190.98);
    assert.equal((await submit({ ...foreign, exchangeRate: 1.4 })).status, 422);
    assert.equal((await submit({ ...foreign, importedPrice: { ...foreign.importedPrice, intakeId: proof.intakeId } })).status, 422);
    writeQuote(1.4);
    await new Promise(resolve => listener.close(resolve));
    listener = null;
    restarted = spawn(process.execPath, [filename], { stdio: "ignore", env: process.env });
    let running = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        const response = await fetch(base + "/api/offers/" + id, { headers: { cookie } });
        running = response.ok;
        if (running) break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(running, "Restarted process did not open the isolated database");
    const restartedRead = await fetch(base + "/api/offers/" + id, { headers: { cookie } });
    const restartedSnapshot = await restartedRead.json();
    assert.deepEqual(restartedSnapshot.offer.hotels[0].importedPrice, proof);
    assert.equal((await put(restartedSnapshot)).status, 200);
    const foreignSave = await submit(foreign);
    assert.equal(foreignSave.status, 200);
    const storedForeign = (await foreignSave.json()).offer.hotels[0];
    assert.equal(storedForeign.price, 190.98);
    assert.equal(storedForeign.exchangeRate, 1.3);
    assert.match(storedForeign.exchangeRateSource, /exchangerate-api/);
    console.log("PASS actual isolated process restart/read/resave, cross-intake rejection and locked 248.28 USD / 1.3 = 190.98 EUR after quote changed");
  } finally {
    if (restoreImageNetwork) restoreImageNetwork();
    if (browser) await browser.close();
    if (restarted && restarted.exitCode === null) {
      const exited = new Promise(resolve => restarted.once("exit", resolve));
      restarted.kill();
      await exited;
    }
    if (listener) await new Promise(resolve => listener.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
