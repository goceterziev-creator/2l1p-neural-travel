"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { cycle, identity } = require("./bibi-v7-worker");
const { V7_WORKER_COMMIT, inspect, notify, reportText } = require("./bibi-v9-operations");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "bibi-v91-"));
const root = path.join(temp, "v7");
const notices = path.join(temp, "v9", "notices");
const observerCommit = "a".repeat(40);
const now = new Date("2026-12-05T20:00:00Z");
const approval = { approved: true, commit: V7_WORKER_COMMIT, project: "AYA", task: "AYA-PRICE-ADJUSTMENT-DELTA" };
const oldApproval = { ...approval, commit: "b".repeat(40) };
const approvals = path.join(root, "approvals");
const status = path.join(root, "status.json");
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const heartbeat = commit => write(status, { commit, timestamp: now.toISOString() });
const inspectQueue = () => inspect(root, observerCommit, V7_WORKER_COMMIT, now);

try {
 fs.mkdirSync(approvals, { recursive: true });
 write(path.join(approvals, identity(approval, approval.commit) + ".json"), approval);

 function assertHeld(state, message) {
  const report = inspectQueue();
  assert.equal(report.heartbeat, state);
  assert.deepEqual(report.queue, [{ task: approval.task, status: "HELD" }]);
  assert.match(reportText(report), message);
  assert.equal(notify(notices, report, now).length, 1);
  assert.deepEqual(notify(notices, inspectQueue(), now), []);
 }

 assertHeld("MISSING", /Липсва V7 heartbeat/);
 heartbeat(observerCommit);
 assertHeld("OTHER_COMMIT", /Heartbeat е от commit, различен/);
 write(status, { commit: V7_WORKER_COMMIT, timestamp: "invalid" });
 assertHeld("INVALID", /Heartbeat записът е невалиден/);
 heartbeat(V7_WORKER_COMMIT);
 const ready = inspectQueue();
 assert.equal(ready.heartbeat, "FRESH");
 assert.equal(ready.observerCommit, observerCommit);
 assert.equal(ready.workerCommit, V7_WORKER_COMMIT);
 assert.deepEqual(ready.queue, [{ task: approval.task, status: "PENDING" }]);
 assert.equal(ready.issues.size, 0);

 const oldFile = path.join(approvals, identity(oldApproval, oldApproval.commit) + ".json");
 write(oldFile, oldApproval);
 assertHeld("FRESH", /Одобрение за друг commit блокира V7 approval gate/);

 let executions = 0;
 const actual = cycle(root, V7_WORKER_COMMIT, () => { executions++; }, now);
 assert.equal(actual.status, "ATTENTION");
 assert.equal(executions, 0);
 assert.deepEqual(fs.readdirSync(path.join(root, "receipts")), []);
 assert.deepEqual(JSON.parse(fs.readFileSync(oldFile, "utf8")), oldApproval);
 assert.equal(inspectQueue().queue[0].status, "HELD");
 assert.deepEqual(notify(notices, inspectQueue(), now), []);
 console.log("BIBI V9.1 PASS: missing, wrong-commit and invalid heartbeat; distinct V7/V9 commits; previous approval blocks real V7 gate; deduplicated local notices");
} finally {
 fs.rmSync(temp, { recursive: true, force: true });
}
