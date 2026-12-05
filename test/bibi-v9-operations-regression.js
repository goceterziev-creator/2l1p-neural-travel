"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { inspect, reportText, notify, readNotices } = require("./bibi-v9-operations");
const { identity } = require("./bibi-v7-worker");
const { render } = require("./bibi-v6-dashboard");
const catalog = require("./fixtures/bibi-v9/project-catalog.json");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "bibi-v9-"));
const root = path.join(temp, "v7");
const notices = path.join(temp, "v9", "notices");
const head = "a".repeat(40);
const now = new Date("2026-12-05T22:05:00Z");
const approval = { approved: true, commit: head, project: "AYA", task: "AYA-PRICE-ADJUSTMENT-DELTA" };
const name = identity(approval, head) + ".json";
const receipt = path.join(root, "receipts", name);
const lock = path.join(root, "cycle.lock");
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const inspectFixture = (checkPid = () => "ABSENT") => inspect(root, head, now, checkPid);

try {
 for (const dir of ["approvals", "receipts", "incidents"]) fs.mkdirSync(path.join(root, dir), { recursive: true });

 let report = inspectFixture();
 assert.equal(report.heartbeat, "UNKNOWN");
 assert.equal(report.day, "2026-12-06");
 assert.deepEqual(report.tasks, []);
 assert.deepEqual(notify(notices, report, now), []);
 assert.equal(fs.existsSync(notices), false);
 write(path.join(root, "status.json"), { commit: head, timestamp: now.toISOString() });
 write(path.join(root, "approvals", name), approval);
 assert.deepEqual(inspectFixture().queue, [{ task: approval.task, status: "PENDING" }]);
 write(receipt, {
  approval, status: "PASS", day: "2026-12-06",
  started: "2026-12-05T22:00:00Z", finished: "2026-12-05T22:00:01.250Z"
 });
 report = inspectFixture();
 assert.equal(report.heartbeat, "FRESH");
 assert.equal(report.tasks[0].durationMs, 1250);
 assert.equal(report.queue[0].status, "PASS");
 assert.match(reportText(report), /Дневен отчет[\s\S]*PASS · 1250 ms[\s\S]*Работна опашка/);

 write(receipt, { approval, status: "STARTED", day: report.day });
 write(lock, { pid: 123, time: now.toISOString(), head });
 assert.equal(inspectFixture(() => "PRESENT").lock, "RECENT_POSSIBLY_ACTIVE");
 assert.equal(inspectFixture(() => "PRESENT").issues.size, 0);
 write(lock, { pid: 123, time: "2026-12-05T21:40:00Z", head });
 write(path.join(root, "status.json"), { commit: head, timestamp: "2026-12-05T21:40:00Z" });
 const originalLock = fs.readFileSync(lock, "utf8");
 const originalReceipt = fs.readFileSync(receipt, "utf8");
 report = inspectFixture();
 assert.equal(report.lock, "STALE_CANDIDATE");
 assert.equal(report.heartbeat, "STALE");
 assert.equal(report.tasks[0].durationMs, null);
 assert.equal(report.queue[0].status, "STARTED");
 assert.equal(report.issues.size, 3);
 assert.equal(notify(notices, report, now).length, 3);
 assert.deepEqual(notify(notices, inspectFixture(), now), []);
 assert.equal(readNotices(notices).length, 3);
 assert.equal(fs.readFileSync(lock, "utf8"), originalLock);
 assert.equal(fs.readFileSync(receipt, "utf8"), originalReceipt);
 assert.equal(inspectFixture(() => "PRESENT").lock, "UNVERIFIED");
 assert.equal(inspectFixture(() => "UNKNOWN").lock, "UNVERIFIED");
 fs.writeFileSync(lock, "{");
 assert.equal(inspectFixture().lock, "UNVERIFIED");
 assert.equal(fs.readFileSync(lock, "utf8"), "{");

 const rendered = render([], undefined, undefined, { report: reportText(report), notices: ["<script>"] });
 assert.match(rendered, /Дневен отчет[\s\S]*STARTED[\s\S]*&lt;script&gt;/);
 assert.doesNotMatch(rendered, /<script>|<form/);

 const [project] = catalog.projects;
 assert.equal(project.enabled, false);
 assert.equal(project.commit, null);
 assert.deepEqual(project.permissions, { execution: false, network: false, production: false, approvalRequired: true });
 assert.equal(new Set(Object.values(project.paths)).size, 4);
 assert.ok(Object.values(project.paths).every(dir => dir.startsWith(`projects/${project.id}/`) && !dir.includes("..")));
 assert.throws(() => identity({ ...approval, project: project.id }, head));
 console.log("BIBI V9 PASS: Sofia day, receipt durations, queue, heartbeat, interrupted task, lock ambiguity, deduplicated local notices, preserved evidence, escaped dashboard, inert project catalog");
} finally {
 fs.rmSync(temp, { recursive: true, force: true });
}
