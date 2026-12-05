"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { identity, dayOf } = require("./bibi-v7-worker");

const V7_WORKER_COMMIT = "0168562c98812d0b223594cacefd291c66850d17";
const sha = /^[a-f0-9]{40}$/;
const recordName = /^[a-f0-9]{64}\.json$/;
const heartbeatLimitMs = 660000;
const digest = value => createHash("sha256").update(value).digest("hex");
const timestamps = new Intl.DateTimeFormat("bg-BG", {
 timeZone: "Europe/Sofia", dateStyle: "short", timeStyle: "medium"
});

function json(file) {
 return JSON.parse(fs.readFileSync(file, "utf8"));
}

function files(dir) {
 try {
  return fs.readdirSync(dir).filter(name => name.endsWith(".json")).sort();
 } catch (error) {
  if (error.code === "ENOENT") return [];
  throw error;
 }
}

function probe(pid) {
 try {
  process.kill(pid, 0);
  return "PRESENT";
 } catch (error) {
  return error.code === "ESRCH" ? "ABSENT" : "UNKNOWN";
 }
}

function lockStatus(root, now, checkPid) {
 let raw;
 try {
  raw = fs.readFileSync(path.join(root, "cycle.lock"), "utf8");
 } catch (error) {
  return { state: error.code === "ENOENT" ? "NONE" : "UNVERIFIED" };
 }
 const fingerprint = digest(raw);
 try {
  const { pid, time, head } = JSON.parse(raw);
  const age = now - Date.parse(time);
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && sha.test(head) && Number.isFinite(age) && age >= 0);
  const presence = checkPid(pid);
  // A legacy lock has no boot/process identity. A reused PID cannot prove ownership.
  if (presence === "ABSENT" && age >= heartbeatLimitMs) return { state: "STALE_CANDIDATE", fingerprint };
  if (presence === "PRESENT" && age < heartbeatLimitMs) return { state: "RECENT_POSSIBLY_ACTIVE", fingerprint };
  return { state: "UNVERIFIED", fingerprint };
 } catch {
  return { state: "UNVERIFIED", fingerprint };
 }
}

function inspect(root, observerCommit, workerCommit, now = new Date(), checkPid = probe) {
 assert.match(observerCommit, sha);
 assert.match(workerCommit, sha);
 const day = dayOf(now);
 const issues = new Map();
 const rejectedApprovals = new Set();
 const issue = (key, message) => issues.set(key, message);
 function records(folder, validate) {
  const rows = new Map();
  for (const name of files(path.join(root, folder))) {
   try {
    assert.match(name, recordName);
    const value = json(path.join(root, folder, name));
    validate(value, name);
    rows.set(name, value);
   } catch {
    if (folder === "approvals") rejectedApprovals.add(digest("approval:" + name));
    issue(`invalid:${folder}:${name}`, `Невалиден запис в ${folder}. Нужен е преглед.`);
   }
  }
  return rows;
 }
 const approvals = records("approvals", (row, name) => {
  assert.equal(identity(row, row.commit) + ".json", name);
  if (row.commit !== workerCommit) {
   rejectedApprovals.add(digest("approval:" + name));
   issue(`approval:other-commit:${workerCommit}:${name}`, "Одобрение за друг commit блокира V7 approval gate.");
  }
 });
 const receipts = records("receipts", (row, name) => {
  assert.equal(identity(row.approval, row.approval.commit) + ".json", name);
  assert.ok(["STARTED", "PASS", "BLOCKED"].includes(row.status));
 });
 const lock = lockStatus(root, now, checkPid);
 if (lock.state === "STALE_CANDIDATE") {
  issue("lock:" + lock.fingerprint, "Вероятно остарял lock. Запазен е за човешки преглед.");
 }
 if (lock.state === "UNVERIFIED") {
  issue("lock:" + (lock.fingerprint ?? "unreadable"), "Собственикът на lock не може да се потвърди. Нужен е преглед.");
 }
 let heartbeat;
 try {
  const status = json(path.join(root, "status.json"));
  assert.match(status.commit, sha);
  assert.equal(typeof status.timestamp, "string");
  const age = now - Date.parse(status.timestamp);
  assert.ok(Number.isFinite(age) && age >= 0);
  heartbeat = status.commit !== workerCommit ? "OTHER_COMMIT" : age >= heartbeatLimitMs ? "STALE" : "FRESH";
  if (heartbeat === "OTHER_COMMIT") {
   issue(`heartbeat:other-commit:${workerCommit}:${status.commit}`, "Heartbeat е от commit, различен от фиксирания V7 commit.");
  }
  if (heartbeat === "STALE") issue("heartbeat:" + status.timestamp, "Worker не е обновил heartbeat навреме.");
 } catch (error) {
  heartbeat = error.code === "ENOENT" ? "MISSING" : "INVALID";
  issue(`heartbeat:${heartbeat}:${workerCommit}`, heartbeat === "MISSING"
   ? "Липсва V7 heartbeat."
   : "Heartbeat записът е невалиден или недостъпен.");
 }
 const incidents = records("incidents", (row, name) => {
  assert.equal(row.key + ".json", name);
  assert.ok(["OPEN", "RESOLVED"].includes(row.state) && typeof row.firstSeen === "string");
 });
 for (const [name, incident] of incidents) {
  if (incident.state !== "OPEN" || rejectedApprovals.has(incident.key)) continue;
  const receipt = receipts.get(name);
  if (receipt && ["STARTED", "BLOCKED"].includes(receipt.status)) continue;
  issue(`incident:${name}:${incident.firstSeen}`, "Отворен инцидент в журнала на V7.");
 }
 for (const [name, receipt] of receipts) {
  if (receipt.status === "BLOCKED") issue(`receipt:${name}`, "Задача е блокирана. Нужен е човешки преглед.");
  if (receipt.status === "STARTED" && lock.state !== "RECENT_POSSIBLY_ACTIVE") {
   issue(`receipt:${name}`, "Задача е започната без краен резултат. Прекъсване е възможно. Без автоматично повторение.");
  }
 }
 const tasks = [...receipts.values()]
  .filter(row => row.day === day)
  .map(row => {
   const started = Date.parse(row.started);
   const finished = Date.parse(row.finished);
   return {
    task: row.approval.task, commit: row.approval.commit, status: row.status,
    durationMs: row.status !== "STARTED" && finished >= started ? finished - started : null
   };
  });
 const queue = [...approvals].filter(([, row]) => row.commit === workerCommit).map(([name, row]) => ({
  task: row.task, status: receipts.get(name)?.status ?? (heartbeat !== "FRESH" || issues.size || lock.state !== "NONE" ? "HELD" : "PENDING")
 }));
 return { day, observerCommit, workerCommit, heartbeat, lock: lock.state, tasks, queue, issues };
}

function reportText(report) {
 const lines = [
  `Дневен отчет · ${report.day} · Europe/Sofia`,
  `Commit на V9 наблюдателя · ${report.observerCommit}`,
  `Фиксиран V7 commit на опашката · ${report.workerCommit}`,
  `Heartbeat · ${report.heartbeat} | Lock · ${report.lock}`,
  "Започнати задачи за деня"
 ];
 for (const task of report.tasks) {
  const duration = task.durationMs === null ? "продължителност неизвестна" : `${task.durationMs} ms`;
  lines.push(`• ${task.task} · ${task.status} · ${duration} · ${task.commit}`);
 }
 if (!report.tasks.length) lines.push("Няма записи за започнати задачи.");
 lines.push("Работна опашка за този commit");
 for (const task of report.queue) lines.push(`• ${task.task} · ${task.status}`);
 if (!report.queue.length) lines.push("Няма валидни одобрения за този commit.");
 lines.push("Инциденти и сигнали");
 for (const message of report.issues.values()) lines.push("• " + message);
 if (!report.issues.size) lines.push("Няма установени проблеми в прочетените записи.");
 return lines.join("\n");
}

function notify(dir, report, now = new Date()) {
 if (!report.issues.size) return [];
 fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
 const created = [];
 for (const [key, message] of report.issues) {
  const id = digest(key);
  const target = path.join(dir, id + ".json");
  const temporary = path.join(dir, randomUUID() + ".tmp");
  fs.writeFileSync(temporary, JSON.stringify({
   id, firstSeen: now.toISOString(), localTime: timestamps.format(now), message
  }) + "\n", { flag: "wx", mode: 0o600, flush: true });
  try {
   // Publish a complete record without overwriting existing evidence.
   fs.linkSync(temporary, target);
   created.push(message);
  } catch (error) {
   if (error.code !== "EEXIST") throw error;
  } finally {
   fs.unlinkSync(temporary);
  }
 }
 return created;
}

function readNotices(dir) {
 return files(dir).map(name => {
  assert.match(name, recordName);
  const { localTime, message } = json(path.join(dir, name));
  return `${localTime} · ${message}`;
 });
}

function main() {
 assert.ok(process.argv.length === 3 || (process.argv.length === 4 && process.argv[3] === "--notify"));
 const head = process.argv[2];
 assert.match(head, sha);
 const cwd = path.resolve(__dirname, "..");
 const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
 assert.equal(git("rev-parse", "HEAD"), head);
 assert.equal(git("status", "--porcelain", "--untracked-files=no"), "");
 const home = path.join(os.homedir(), "gt63-bibi");
 const report = inspect(path.join(home, "v7"), head, V7_WORKER_COMMIT);
 console.log(reportText(report));
 if (process.argv[3] === "--notify") {
  for (const message of notify(path.join(home, "v9", "notices"), report)) console.error("Нов локален сигнал · " + message);
 }
 if (report.issues.size) process.exitCode = 1;
}

if (require.main === module) {
 try {
  main();
 } catch (error) {
  console.error("BIBI V9 BLOCKED", error.message);
  process.exitCode = 1;
 }
}

module.exports = { V7_WORKER_COMMIT, inspect, reportText, notify, readNotices };
