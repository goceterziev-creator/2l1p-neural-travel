"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const puppeteer = require("puppeteer");
const { money } = require("../gt63-core/presentation-view-model");
const { renderMultiHotelProposal } = require("../gt63-core/renderers/multi-hotel");

test("public hotel selection exposes only final prices and retains WhatsApp and Admin pricing", async t => {
  const inputs = [1734.21, 2865.43, 3946.87];
  const finals = ["2567.63", "3811.97", "5001.56"];
  const hotelOptions = inputs.map((price, index) => ({
    id: `synthetic-hotel-${index + 1}`, name: `Synthetic Hotel ${index + 1}`, price, selected: index === 0
  }));
  const clientUrl = "https://aya.test/offer/synthetic-prices";
  const dates = "08.12.2099 - 15.12.2099";
  const phone = "12025550123";
  const input = {
    client: { travelDates: dates },
    destination: { name: "Synthetic destination" },
    hotel: hotelOptions[0],
    hotelOptions,
    pricing: { currency: "EUR", flightAmount: 500, transferAmount: 100, marginPercent: 10 },
    contact: { whatsappPhone: phone, clientOfferUrl: clientUrl }
  };
  const html = renderMultiHotelProposal(input);
  const containsNoInputs = value => {
    const normalized = value.replace(/[\s\u00a0\u202f]/gu, "").replace(/,/g, ".");
    for (const price of inputs) {
      const decimal = price.toFixed(2);
      assert.ok(!normalized.includes(decimal) && !normalized.includes(decimal.replace(".", "")),
        "Public output must omit every synthetic hotel input amount");
    }
  };
  containsNoInputs(html);

  const browser = await puppeteer.launch({ headless: true, pipe: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on("request", request => {
    if (request.url() === clientUrl && request.isNavigationRequest()) {
      void request.respond({ contentType: "text/html; charset=utf-8", body: `<main class="shell" data-proposal-template="multi-hotel">${html}</main>` });
    } else {
      void request.abort();
    }
  });
  await page.goto(clientUrl);
  // Check browser-decoded text and attributes, including hidden elements, scripts and templates.
  const values = await page.evaluate(() => {
    function valuesIn(root) {
      return [root.textContent, ...Array.from(root.querySelectorAll("*")).flatMap(element => [
        ...Array.from(element.attributes, attr => attr.value),
        ...(element instanceof HTMLTemplateElement ? valuesIn(element.content) : [])
      ])];
    }
    return valuesIn(document.documentElement);
  });
  values.forEach(containsNoInputs);
  const prices = await page.$$eval(".v11-option-price strong", elements => elements.map(element => element.textContent));
  assert.deepEqual(prices, finals.map(amount => money(amount)));

  const admin = fs.readFileSync(path.resolve(__dirname, "../public/admin.js"), "utf8");
  const fields = Object.fromEntries(Object.entries({
    flightPrice: "500", transferPrice: "100", markupPercent: "10", currency: "EUR", hotelPrice: "", basePrice: ""
  }).map(([id, value]) => [id, { value }]));
  const adminContext = vm.createContext({ GT63PresentationViewModel: require("../gt63-core/presentation-view-model"), document: { getElementById: id => fields[id] } });
  vm.runInContext("let offerEditPricing = null;\n" + admin.slice(admin.indexOf("function $(id)"), admin.indexOf("function escapeHtml(")) +
    admin.slice(admin.indexOf("function calculatePricing()"), admin.indexOf("function selectedHotel()")), adminContext);

  for (const index of [1, 2, 0]) {
    const hotel = hotelOptions[index];
    await page.click(`.v11-prefer-option[data-option-id="${hotel.id}"]`);
    await page.waitForFunction(id => new URL(location.href).searchParams.get("selectedHotelId") === id, { timeout: 5000 }, hotel.id);
    assert.equal(new URL(page.url()).searchParams.get("selectedHotelId"), hotel.id);
    assert.equal(await page.$eval(".v11-hotel-option.selected .v11-prefer-option", button => button.dataset.optionId), hotel.id);
    assert.equal(await page.$eval(".js-selected-option-price", price => price.textContent.trim()), money(finals[index]));
    const whatsapp = new URL(await page.$eval(".js-selected-option-whatsapp", anchor => anchor.href));
    assert.equal(whatsapp.origin, "https://wa.me");
    assert.equal(whatsapp.pathname, `/${phone}`);
    const message = whatsapp.searchParams.get("text");
    assert.ok(message.includes(hotel.name) && message.includes(money(finals[index])) && message.includes(dates));
    const [, , url] = message.split("\n");
    assert.equal(new URL(url).searchParams.get("selectedHotelId"), hotel.id);
    assert.equal(new URL(url).origin + new URL(url).pathname, clientUrl);
    containsNoInputs(message);

    fields.hotelPrice.value = hotel.price.toFixed(2);
    const { base, final, profit } = vm.runInContext("calculatePricing()", adminContext);
    assert.equal(fields.basePrice.value, (hotel.price + 600).toFixed(2));
    assert.equal(base.toFixed(2), fields.basePrice.value);
    assert.equal(final.toFixed(2), finals[index]);
    assert.equal(profit.toFixed(2), (base * 0.1).toFixed(2));
  }
});
