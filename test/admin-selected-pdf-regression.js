"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHmac } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { test } = require("node:test");
const puppeteer = require("puppeteer");
const sharp = require("sharp");
const { buildLegacyOfferPrintInput } = require("../gt63-core/legacy-offer-print-input");
const { offerRecordVersion } = require("../server/offer-record-version");

test("saved hotel controls produce three distinct PDFs without editing the offer", { timeout: 120000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aya-admin-pdfs-"));
  const dbFile = path.join(temp, "db.json");
  const requests = [];
  let app;
  const server = http.createServer((req, res) => {
    requests.push([req.method, req.url]);
    app(req, res);
  });
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  });
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const secret = "isolated-admin-selected-pdf-fixture";
  Object.assign(process.env, {
    DATA_DIR: temp, DB_FILE: dbFile, LIVE_BASE_URL: origin, AUTH_SECRET: secret, BETA_AUTH_BYPASS: "false",
    SERPAPI_KEY: "", AIRPORT_CONFIG_FILE: path.join(temp, "airports.json"),
    OCR_PATTERN_CONFIG_FILE: path.join(temp, "ocr.json")
  });

  const colors = ["#ff0000", "#0000ff"];
  const imageDir = path.join(temp, "HOTEL_APPROVED_IMAGES");
  fs.mkdirSync(imageDir);
  const images = await Promise.all(colors.map(async (background, index) => {
    const filename = `${String(index + 1).repeat(64)}.jpg`;
    await sharp({ create: { width: 240, height: 160, channels: 3, background } })
      .jpeg().toFile(path.join(imageDir, filename));
    return `${origin}/images/hotel-cache/${filename}`;
  }));
  const hotels = ["Amber Lodge", "Indigo Retreat", "Ivory Villa"].map((name, index) => ({
    id: `saved-hotel-${index + 1}`, name, selected: index === 0, room: `Room ${index + 1}`,
    price: [100, 200, 300][index], meal: "Закуска",
    occupancy: { adults: 2, children: 0, rooms: index + 1, childAges: [], confirmed: true },
    images: images[index] ? [images[index]] : []
  }));
  const offer = {
    id: "QA-SELECTED-PDF", agencyId: "QA", createdBy: "QA", status: "draft", editorialRevision: 7,
    destination: "Synthetic destination", clientName: "Synthetic client", travelDates: "08.12.2099 - 15.12.2099",
    guests: "2 възрастни", currency: "EUR", finalPrice: 110, markupPercent: 10, hotels
  };
  const ambiguousOffer = {
    ...offer, id: "QA-AMBIGUOUS-HOTELS", hotels: [
      { ...hotels[0], id: undefined, sourceId: "SRC-1", url: origin + "/unused-hotel" },
      { ...hotels[1], id: "duplicate-hotel" },
      { ...hotels[2], id: "duplicate-hotel" },
      { ...hotels[2], id: "unique-hotel", name: "Juniper House" }
    ]
  };
  const snapshotOffer = { ...offer, id: "QA-STALE-PRESENTATION" };
  snapshotOffer.proposalInput = buildLegacyOfferPrintInput(snapshotOffer);
  snapshotOffer.proposalInput.hotelOptions[0] = {
    ...snapshotOffer.proposalInput.hotelOptions[0], name: "Old Snapshot Hotel"
  };
  const singleOffer = { ...offer, id: "QA-SINGLE-HOTEL", hotels: hotels.slice(0, 1) };
  const pairOffer = { ...offer, id: "QA-TWO-HOTELS", hotels: hotels.slice(0, 2) };
  const db = { offers: [offer, ambiguousOffer, snapshotOffer, singleOffer, pairOffer], users: ["QA", "OTHER"].map(id => ({
    id, agencyId: id, role: "admin", name: id, email: `${id}@example.test`
  })), activities: [] };
  fs.writeFileSync(dbFile, JSON.stringify(db));
  const filename = path.resolve(__dirname, "../server.js");
  const harness = new Module(filename, module);
  harness.filename = filename;
  harness.paths = Module._nodeModulePaths(path.dirname(filename));
  harness._compile(fs.readFileSync(filename, "utf8") + "\nmodule.exports.fixtureApp = app; module.exports.fixtureProjection = clientProposalProjection;\n", filename);
  app = harness.exports.fixtureApp;
  const before = JSON.parse(fs.readFileSync(dbFile, "utf8"));

  const session = userId => {
    const payload = Buffer.from(JSON.stringify({ userId, exp: Date.now() + 120000 })).toString("base64url");
    return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
  };
  const detail = `${origin}/api/offers/${offer.id}?selectedPdfOptions=1`;
  assert.equal((await fetch(detail)).status, 401);
  assert.equal((await fetch(detail, { headers: { Cookie: `aya_session=${session("OTHER")}` } })).status, 403);

  const browser = await puppeteer.launch({ headless: true, pipe: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setCookie({ name: "aya_session", value: session("QA"), url: origin });
  await page.setRequestInterception(true);
  page.on("request", request => {
    const url = request.url();
    if (url.startsWith(origin + "/") || url.startsWith("data:")) void request.continue();
    else void request.abort();
  });
  await page.goto(origin + "/admin");
  await page.waitForFunction(id => Boolean(getOfferById(id)), { timeout: 10000 }, offer.id);
  await page.evaluate(id => {
    hotels = [{ id: "unsaved", name: "Unsaved form hotel", price: 9999 }];
    openOfferWorkspace(id);
    setWorkspaceTab("assets");
  }, offer.id);
  const controls = "[data-saved-hotel-pdfs] a";
  await page.waitForFunction(selector => document.querySelectorAll(selector).length === 3, { timeout: 10000 }, controls);
  assert.equal(await page.$('.workspace-asset-card[href*="/pdf"]'), null);

  // Capture the real link click and obtain the bytes without opening a PDF viewer.
  const clickedHref = (selector, index) => page.$$eval(selector, (links, i) => {
    const link = links[i];
    let href;
    link.addEventListener("click", event => {
      event.preventDefault();
      href = event.currentTarget.href;
    }, { once: true });
    link.click();
    return href;
  }, index);

  await t.test("workspace exposes versioned Selected and Comparison documents by saved hotel count", async () => {
    const commands = '.workspace-command-group.primary a[href*="/pdf?"]';
    for (const [fixture, expected] of [
      [singleOffer, ["Selected PDF"]], [pairOffer, ["Selected PDF", "Comparison PDF"]],
      [offer, ["Selected PDF", "Comparison PDF"]]
    ]) {
      await page.evaluate(id => {
        openOfferWorkspace(id);
        setWorkspaceTab("overview");
      }, fixture.id);
      await page.waitForFunction(selector => Boolean(document.querySelector(selector)), { timeout: 10000 }, commands);
      const links = await page.$$eval(commands, items => items.map(link => [link.textContent, link.href]));
      assert.deepEqual(links.map(([label]) => label), expected);
      for (const [index, [, href]] of links.entries()) {
        const url = new URL(href);
        assert.equal(url.pathname, `/api/offers/${fixture.id}/pdf`);
        assert.equal(url.searchParams.get("mode"), index === 0 ? "selected" : "comparison");
        assert.equal(url.searchParams.get("version"), offerRecordVersion(fixture));
        assert.equal(url.searchParams.get("selectedHotelId"), null);
      }
    }

    for (const mode of ["selected", "comparison"]) {
      const url = await clickedHref(commands, mode === "selected" ? 0 : 1);
      const response = await fetch(url);
      assert.equal(response.status, 200);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
      const content = execFileSync("pdftotext", ["-", "-"], { input: bytes, encoding: "utf8" }).replace(/\s/gu, "");
      for (const [index, hotel] of hotels.entries()) {
        const expected = mode === "comparison" || hotel.selected;
        assert.equal(content.includes(hotel.name.replace(/\s/gu, "")), expected);
        assert.equal(content.includes(`${[110, 220, 330][index]},00EUR`), expected);
      }
    }
    await page.evaluate(() => setWorkspaceTab("assets"));
    await page.waitForFunction(selector => document.querySelectorAll(selector).length === 3, { timeout: 10000 }, controls);
  });

  const filenames = new Set();
  for (const [index, hotel] of hotels.entries()) {
    const url = await clickedHref(controls, index);
    const selection = new URL(url);
    assert.equal(selection.origin, origin);
    assert.equal(selection.searchParams.get("mode"), "selected");
    assert.equal(selection.searchParams.get("selectedHotelId"), hotel.id);
    assert.equal(selection.searchParams.get("version"), offerRecordVersion(offer));
    const res = await fetch(url);
    assert.equal(res.status, 200, res.status === 200 ? url : await res.text());
    assert.match(res.headers.get("content-type"), /^application\/pdf/);
    filenames.add(res.headers.get("content-disposition"));
    const file = path.join(temp, `selected-${index}.pdf`);
    const pdf = Buffer.from(await res.arrayBuffer());
    assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
    fs.writeFileSync(file, pdf);

    const compact = value => value.replace(/\s/gu, "");
    const pdfText = compact(execFileSync("pdftotext", [file, "-"], { encoding: "utf8" }));
    assert.ok(pdfText.includes(compact(hotel.name)), pdfText);
    for (const other of hotels.filter(item => item !== hotel)) assert.ok(!pdfText.includes(compact(other.name)));
    assert.ok(pdfText.includes(`${[110, 220, 330][index]},00EUR`), pdfText);
    assert.ok(pdfText.includes("08.12.2099") && pdfText.includes("15.12.2099"), pdfText);
    assert.match(pdfText, new RegExp(`2възрастни.*0деца.*${index + 1}ста[яи]`, "iu"));

    const prefix = path.join(temp, `pdf-image-${index}`);
    execFileSync("pdfimages", ["-png", file, prefix]);
    const extracted = fs.readdirSync(temp).filter(name => name.startsWith(path.basename(prefix)));
    if (index < colors.length) {
      assert.ok(extracted.length > 0, "Selected hotel's saved photo must be embedded");
      for (const image of extracted) {
        const { channels } = await sharp(path.join(temp, image)).stats();
        const expected = index === 0 ? 0 : 2;
        assert.ok(channels[expected].mean > 240 && channels[1].mean < 15 && channels[2 - expected].mean < 15,
          "Only this hotel's fixture photo may be embedded");
      }
    } else {
      assert.equal(extracted.length, 0);
      assert.match(pdfText, /Снимказапотвърждение/iu);
    }
  }
  assert.equal(filenames.size, 3);
  await page.evaluate(id => openOfferWorkspace(id), ambiguousOffer.id);
  const rows = "[data-saved-hotel-pdfs] > div";
  await page.waitForFunction(selector => document.querySelectorAll(selector).length === 4, { timeout: 10000 }, rows);
  const available = await page.$$eval(rows, items => items.map(row => ({
    text: row.textContent,
    id: row.querySelector("a") ? new URL(row.querySelector("a").href).searchParams.get("selectedHotelId") : null
  })));
  assert.deepEqual(available.map(row => row.id), [null, null, null, "unique-hotel"]);
  for (const row of available.slice(0, 3)) assert.match(row.text, /липсва уникален записан ID/);
  assert.match(available[3].text, /Juniper House.*PDF за този хотел/);
  assert.equal(await page.$('.workspace-asset-card[href*="/pdf"]'), null);

  await t.test("a stale presentation name disables the link even when its saved ID is unique", async () => {
    const stored = before.offers.find(item => item.id === snapshotOffer.id);
    const [projected] = harness.exports.fixtureProjection(stored, {}, true).selection.hotelOptions;
    assert.equal(projected.id, stored.hotels[0].id);
    assert.equal(projected.name, "Old Snapshot Hotel");
    assert.equal(stored.hotels[0].name, "Amber Lodge");

    await page.evaluate(id => openOfferWorkspace(id), stored.id);
    await page.waitForFunction(selector => document.querySelectorAll(selector).length === 3, { timeout: 10000 }, rows);
    const links = await page.$$eval(rows, items => items.map(row => ({
      text: row.textContent,
      href: row.querySelector("a")?.getAttribute("href") ?? null
    })));
    assert.equal(links[0].href, null);
    assert.match(links[0].text, /Amber Lodge.*липсва уникален записан ID/);
    assert.equal(new URL(links[1].href, origin).searchParams.get("selectedHotelId"), stored.hotels[1].id);
    assert.equal(new URL(links[2].href, origin).searchParams.get("selectedHotelId"), stored.hotels[2].id);
  });

  const pdfUrl = `${origin}/api/offers/${offer.id}/pdf?mode=selected`;
  const invalid = await fetch(pdfUrl + "&selectedHotelId=unknown");
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, "GT63_PRINT_INVALID_SELECTED_HOTEL_ID");
  const stale = await fetch(pdfUrl + "&selectedHotelId=saved-hotel-1&version=stale");
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error, "OFFER_VERSION_CONFLICT");
  assert.deepEqual(requests.filter(([method]) => ["POST", "PUT", "PATCH", "DELETE"].includes(method)), []);
  const after = JSON.parse(fs.readFileSync(dbFile, "utf8"));
  const { pdfDownloads, updatedAt, ...saved } = after.offers[0];
  assert.equal(pdfDownloads, 5);
  assert.ok(updatedAt);
  assert.deepEqual({ ...after, offers: [saved, ...after.offers.slice(1)] }, before);
  assert.equal(offerRecordVersion(after.offers[0]), offerRecordVersion(offer));
});
