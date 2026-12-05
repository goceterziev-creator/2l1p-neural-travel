"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { resultCode, waitForPreparedOffer } = require("./bibi-work-result");

test("Admin readiness uses the prepared DB ID and rejects an empty fixture", async () => {
  const prepared = { offers: [{ id: "QA-ROUND-0" }, { id: "QA-ROUND-1" }] };
  const page = { waitForFunction(callback, options, id) {
    assert.equal(typeof callback, "function");
    assert.equal(options.timeout, 10000);
    assert.ok(prepared.offers.some(offer => offer.id === id));
    return id;
  } };
  assert.equal(await waitForPreparedOffer(page, prepared), "QA-ROUND-0");
  assert.throws(() => waitForPreparedOffer(page, { offers: [] }), /contain an offer ID/);
});

test("real node:test events distinguish product mismatch, infrastructure failure, and success", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bibi-work-result-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runner = path.join(dir, "run.cjs");
  fs.writeFileSync(runner, `require(${JSON.stringify(require.resolve("./bibi-work-result"))}).runFixture(process.argv[2]);`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const cases = [
    ["mismatch", 'productCheck("equal", 101.50, 101.51);', 10],
    ["timeout", 'throw new Error("browser timed out");', 1],
    ["assertion", 'require("node:assert/strict").fail("fixture invalid");', 1],
    ["teardown", 'require("node:test").after(() => { throw new Error("teardown failed"); });', 1],
    ["missing-module", 'require("./missing");', 1],
    ["pass", 'productCheck("equal", 101.51, 101.51);', 0]
  ];
  for (const [name, code, expected] of cases) {
    const file = path.join(dir, name + ".cjs");
    fs.writeFileSync(file, `const { productCheck } = require(${JSON.stringify(require.resolve("./bibi-work-result"))});
require("node:test").test(${JSON.stringify(name)}, () => { ${code} });`);
    const result = spawnSync(process.execPath, [runner, file], { env, encoding: "utf8" });
    assert.equal(result.status, expected, `${name}: ${result.stdout} ${result.stderr}`);
  }
  assert.equal(resultCode([]), 1);
});
