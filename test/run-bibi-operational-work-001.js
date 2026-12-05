"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const catalog = new Set([
  "AYA-PRICE-HALF-CENT-PARITY",
  "AYA-SELECTED-PDF-SAME-NAME-DISTINCT-ID"
]);

function run(approvalFile, evidenceRoot) {
  const approval = JSON.parse(fs.readFileSync(approvalFile, "utf8"));
  assert.deepEqual(Object.keys(approval).sort(), ["approved", "commit", "project", "task"]);
  assert.ok(approval.approved === true && approval.project === "AYA" && catalog.has(approval.task));
  assert.match(approval.commit, /^[a-f0-9]{40}$/);
  const cwd = path.resolve(__dirname, "..");
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  assert.equal(git("rev-parse", "HEAD"), approval.commit);
  assert.equal(git("status", "--porcelain", "--untracked-files=no"), "");

  // A dedicated evidence root, provisioned once for this package, is separate from all live V7/V9 state.
  assert.ok(path.isAbsolute(evidenceRoot), "Use an absolute, dedicated evidence directory");
  const root = fs.realpathSync(evidenceRoot);
  assert.equal(path.basename(root), "bibi-operational-work-001");
  const dir = path.join(root, approval.task);
  fs.mkdirSync(dir, { mode: 0o700 }); // Atomic claim. A partial claim also requires human review.
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2) + "\n",
    { flag: "wx", mode: 0o600, flush: true });
  const started = new Date().toISOString();
  write("claim.json", { approval, started });
  const log = fs.openSync(path.join(dir, "test.log"), "wx", 0o600);
  let result;
  try {
    result = spawnSync("bash", ["test/run-bibi-offline.sh", approval.task], { cwd, stdio: ["ignore", log, log] });
    fs.fsyncSync(log);
  } finally {
    fs.closeSync(log);
  }
  const status = result.status === 0 ? "PASS" : result.status === 10 ? "FAIL" : "BLOCKED";
  write("result.json", { status, started, finished: new Date().toISOString(), exitCode: result.status,
    signal: result.signal, error: result.error?.message });
  console.log(`${approval.task} ${status} · ${dir}`);
  process.exitCode = status === "PASS" ? 0 : status === "FAIL" ? 10 : 1;
}

try {
  assert.equal(process.argv.length, 4, "Expected approval JSON and package evidence directory");
  run(process.argv[2], process.argv[3]);
} catch (error) {
  console.error("BIBI WORK BLOCKED", error.message);
  process.exitCode = 1;
}
