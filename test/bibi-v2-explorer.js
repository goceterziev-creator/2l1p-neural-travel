"use strict";
// BIBI V2: local model selects one bounded, independently specified unit or isolated E2E scenario.
// Historical AYA-04 is a candidate, not evidence of a current defect.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { compactMealLabel, selectedOptionPayload, dateRangeNights } = require("../gt63-core/presentation-view-model");
const E2E = "AYA04-HTML-PDF-E2E";
const cases = Object.freeze({
  [E2E]: { input: "synthetic two-hotel offer", expected: "isolated HTML and both PDF checks pass" },
  "AYA04-HALF-BOARD": { input: "Half Board", expected: "Полупансион" },
  "AYA04-BREAKFAST-DINNER": { input: "Breakfast and dinner", expected: "Закуска и вечеря" },
  "AYA04-UNKNOWN": { input: "", expected: "Хранене за потвърждение" },
  "AYA01-SELECTED-LINK": { input: "synthetic-hotel-2", expected: "synthetic-hotel-2" },
  "AYA05-DATES-MISSING": { input: "", expected: "" },
  "AYA05-DATES-NIGHTS": { input: "2099-02-19 - 2099-02-22", expected: "3 нощувки" }
});
function select(raw, allowed = Object.keys(cases)) {
  const value = JSON.parse(raw);
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  assert.deepEqual(Object.keys(value), ["scenario"]);
  assert.ok(typeof value.scenario === "string" && Object.hasOwn(cases, value.scenario));
  assert.ok(allowed.includes(value.scenario), "Scenario already tested or not allowed");
  return value.scenario;
}
function executeBrowser(commit, run = execFileSync) {
  const cwd = path.resolve(__dirname, "..");
  const scope = "isolated synthetic Admin/HTML/Selected PDF/Comparison PDF; not production";
  let output = "";
  try {
    output = run("bash", ["test/run-bibi-offline.sh"], {cwd, encoding:"utf8", timeout:200000, maxBuffer:1024*1024});
    assert.ok(output.split(/\r?\n/).includes(`BIBI baseline: ${commit}`), "Baseline mismatch");
    assert.match(output, /Bibi pilot selected PDF verified \(\d+ bytes\)/);
    assert.match(output, /Bibi pilot comparison PDF verified \(\d+ bytes\)/);
    assert.match(output, /#?\s*pass\s+2\b/u);
    assert.match(output, /#?\s*fail\s+0\b/u);
    return {scenario:E2E, ...cases[E2E], actual:cases[E2E].expected, status:"PASS", scope, evidence:output};
  } catch (error) {
    return {scenario:E2E, ...cases[E2E], actual:"runner failed or evidence incomplete", status:"BLOCKED", scope,
      evidence:String(error.stdout || output || "") + "\n" + String(error.stderr || error.message || "")};
  }
}
function execute(id, commit) {
  if (id === E2E) return executeBrowser(commit);
  const {input, expected} = cases[id];
  let actual;
  if (id==="AYA01-SELECTED-LINK") {
    const payload=selectedOptionPayload({id:input,name:"Synthetic Hotel",price:100},1,"EUR",
      {contact:{clientOfferUrl:"https://example.invalid/offer",whatsappPhone:"000"}});
    const message=new URL(payload.whatsappUrl).searchParams.get("text");
    actual=new URL(message.split("\n").at(-1)).searchParams.get("selectedHotelId");
  } else if (id.startsWith("AYA05-")) actual=dateRangeNights(input);
  else actual=compactMealLabel(input);
  return {scenario:id,input,expected,actual,status:actual===expected?"PASS":"FAIL",
    scope:"presentation unit only; not import, HTML/PDF, WhatsApp send or production acceptance"};
}
function remaining(records, commit) {
  const seen = new Set(records.filter(r=>r.commit===commit && ["PASS","FAIL","BLOCKED"].includes(r.status)).map(r=>r.scenario));
  return Object.keys(cases).filter(id=>!seen.has(id));
}
function readJournal(file) {
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file,"utf8");
  assert.ok(!raw || raw.endsWith("\n"),"Incomplete journal; review required");
  return raw.split("\n").filter(Boolean).map(line=>{
    const r=JSON.parse(line);
    assert.ok(/^[a-f0-9]{40}$/.test(r.commit) && Object.hasOwn(cases,r.scenario) &&
      ["PASS","FAIL","BLOCKED"].includes(r.status) && typeof r.timestamp==="string","Invalid journal record");
    return r;
  });
}
async function main() {
  if (process.argv[2] === "--self-test") {
    for (const id of Object.keys(cases)) assert.equal(select(JSON.stringify({scenario:id})),id);
    for (const raw of ['{}','{"scenario":"__proto__"}','{"scenario":"shell"}','{"scenario":"AYA04-UNKNOWN","command":"x"}','not JSON']) assert.throws(()=>select(raw));
    for (const id of Object.keys(cases).filter(id=>id!==E2E)) assert.equal(execute(id).status,"PASS");
    const sha="a".repeat(40);
    const proof=`BIBI baseline: ${sha}\nBibi pilot selected PDF verified (100 bytes)\nBibi pilot comparison PDF verified (200 bytes)\n# pass 2\n# fail 0\n`;
    assert.equal(executeBrowser(sha,(cmd,args,opts)=>{assert.equal(cmd,"bash");assert.deepEqual(args,["test/run-bibi-offline.sh"]);assert.equal(opts.timeout,200000);return proof;}).status,"PASS");
    assert.equal(executeBrowser(sha,()=>proof.replace(sha,"b".repeat(40))).status,"BLOCKED");
    assert.equal(executeBrowser(sha,()=>proof.replace("# fail 0","# fail 1")).status,"BLOCKED");
    assert.equal(executeBrowser(sha,()=>{throw new Error("sandbox unavailable");}).status,"BLOCKED");
    assert.ok(!remaining([{commit:sha,scenario:E2E,status:"BLOCKED"}],sha).includes(E2E));
    const a="a".repeat(40), b="b".repeat(40), id="AYA04-UNKNOWN";
    assert.equal(remaining([],a).length,Object.keys(cases).length);
    assert.equal(remaining([{commit:a,scenario:id,status:"PASS"}],a).length,Object.keys(cases).length-1);
    assert.equal(remaining([{commit:a,scenario:id,status:"FAIL"}],b).length,Object.keys(cases).length);
    assert.throws(()=>select(JSON.stringify({scenario:id}),remaining([{commit:a,scenario:id,status:"PASS"}],a)));
    assert.equal(remaining(Object.keys(cases).map(scenario=>({commit:a,scenario,status:"FAIL"})),a).length,0);
    const temp=fs.mkdtempSync(path.join(os.tmpdir(),"bibi-v2-journal-"));
    try {
      const file=path.join(temp,"journal.jsonl");
      assert.deepEqual(readJournal(file),[]);
      fs.writeFileSync(file,JSON.stringify({commit:a,scenario:id,status:"PASS",timestamp:new Date().toISOString()})+"\n");
      assert.equal(readJournal(file).length,1);
      fs.appendFileSync(file,"broken");
      assert.throws(()=>readJournal(file));
    } finally { fs.rmSync(temp,{recursive:true,force:true}); }
    console.log("BIBI V2 self-test PASS (unit, selector, journal and mocked runner checks)");
    return;
  }
  if (process.argv[2]==="--report" && process.argv.length===3) {
    const file=path.join(os.homedir(),"gt63-bibi","v2-memory","journal.jsonl");
    const rows=readJournal(file);
    const commit=execFileSync("git",["-C",path.resolve(__dirname,".."),"rev-parse","HEAD"],{encoding:"utf8"}).trim();
    const current=rows.filter(r=>r.commit===commit);
    console.log(JSON.stringify({commit,passed:current.filter(r=>r.status==="PASS").length,failed:current.filter(r=>r.status==="FAIL").length,blocked:current.filter(r=>r.status==="BLOCKED").length,remaining:remaining(rows,commit),results:current,scope:"unit and isolated synthetic E2E; historical defects not closed"},null,2));
    return;
  }
  assert.equal(process.argv.length,2,"No arbitrary arguments allowed");
  const cwd=path.resolve(__dirname,"..");
  const git=(...args)=>execFileSync("git",["-C",cwd,...args],{encoding:"utf8"}).trim();
  const commit=git("rev-parse","HEAD");
  assert.match(commit,/^[a-f0-9]{40}$/);
  assert.equal(git("status","--porcelain","--untracked-files=no"),"","Tracked checkout modified");
  const dir=path.join(os.homedir(),"gt63-bibi","v2-memory");
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const lock=path.join(dir,"run.lock");
  fs.mkdirSync(lock,{mode:0o700}); // Fail closed on concurrent runs or stale lock.
  try {
  const file=path.join(dir,"journal.jsonl");
  const allowed=remaining(readJournal(file),commit);
  if (!allowed.length) { console.log(JSON.stringify({commit,status:"EXHAUSTED",remaining:0})); return; }
  const response = await fetch("http://127.0.0.1:11434/api/chat", {
    method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model:"bibi-qa",stream:false,think:false,
      format:{type:"object",properties:{scenario:{type:"string",enum:allowed}},required:["scenario"],additionalProperties:false},
      messages:[{role:"user",content:"Historical AYA audit 2026-10-12: AYA-01 selected hotel link, AYA-03 missing meal, AYA-04 meal consistency, AYA-05 missing dates. Current status unknown. Choose exactly one approved synthetic unit or isolated browser scenario: "+allowed.join(", ")+". Return only JSON. No commands, no production, no new assertions."}],
      options:{temperature:0,num_ctx:4096,num_predict:128}})
  });
  assert.ok(response.ok,"Local model unavailable");
  const reply = await response.json();
  const id = select(reply.message.content, allowed);
  const result = {...execute(id,commit),commit,timestamp:new Date().toISOString()};
  fs.appendFileSync(file,JSON.stringify(result)+"\n",{mode:0o600,flush:true});
  console.log(JSON.stringify(result));
  if(result.status!=="PASS") process.exitCode=1;
  } finally { fs.rmdirSync(lock); }
}
main().catch(error=>{console.error("BIBI V2 BLOCKED:",error.message);process.exitCode=1;});
