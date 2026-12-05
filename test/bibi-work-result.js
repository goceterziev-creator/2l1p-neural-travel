"use strict";

const assert = require("node:assert/strict");
const PRODUCT_MISMATCH = "BIBI_PRODUCT_MISMATCH";

function productCheck(check, ...args) {
  try {
    assert[check](...args);
  } catch (error) {
    if (error instanceof assert.AssertionError) error.code = PRODUCT_MISMATCH;
    throw error;
  }
}

function resultCode(results) {
  if (results.length !== 1) return 1;
  const { type, data } = results[0];
  if (data.skip || data.todo) return 1;
  if (type === "test:pass") return 0;
  const error = data.details.error;
  return error.failureType === "testCodeFailure" && error.cause?.code === PRODUCT_MISMATCH ? 10 : 1;
}

function waitForPreparedOffer(page, preparedDb) {
  const id = preparedDb.offers[0]?.id;
  assert.ok(id, "Prepared fixture database must contain an offer ID");
  return page.waitForFunction(id => Boolean(getOfferById(id)), { timeout: 10000 }, id);
}

function runFixture(file) {
  const { run } = require("node:test");
  const { spec } = require("node:test/reporters");
  const results = [];
  const stream = run({ files: [file], execArgv: [] });
  stream.on("data", event => {
    if (event.type === "test:pass" || event.type === "test:fail") results.push(event);
  });
  stream.on("end", () => { process.exitCode = resultCode(results); });
  stream.compose(spec()).pipe(process.stdout);
}

if (require.main === module) {
  runFixture(require("node:path").join(__dirname, "admin-selected-pdf-regression.js"));
}

module.exports = { productCheck, resultCode, waitForPreparedOffer, runFixture };
