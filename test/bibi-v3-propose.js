"use strict";
// Bibi V3 proposal-only pilot: no execution or authority from model output.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const BASE = "8fcfe638a2a6003cc3dede6b3ac63eabfedb2030";
const covered = ["AYA04-HTML-PDF-E2E","AYA04-UNKNOWN","AYA04-HALF-BOARD","AYA04-BREAKFAST-DINNER","AYA05-DATES-MISSING","AYA05-DATES-NIGHTS","AYA01-SELECTED-LINK"];
const gaps = Object.freeze({
  "AYA02": "Historical guest-count mismatch during import; not verified by V2.1",
  "AYA03": "Historical hotel meal missing during import; not verified by V2.1",
  "AYA06": "Historical hotel image absent; not verified by V2.1",
  "AYA07": "Historical SAFE handling of missing data; not verified by V2.1"
});
const keys = ["area","title","preconditions","steps","expected","rationale"];
function validate(raw, allowed) {
  const p = JSON.parse(raw);
  assert.ok(p && typeof p === "object" && !Array.isArray(p));
  assert.deepEqual(Object.keys(p).sort(), [...keys].sort());
  assert.ok(allowed.includes(p.area));
  for (const k of ["title","preconditions","expected","rationale"]) {
    assert.ok(typeof p[k] === "string" && p[k].trim().length > 0 && p[k].length <= 600);
  }
  assert.ok(Array.isArray(p.steps) && p.steps.length >= 1 && p.steps.length <= 6);
  for (const step of p.steps) assert.ok(typeof step === "string" && step.trim().length > 0 && step.length <= 300);
  return p;
}
function baseline(raw) {
  assert.ok(raw.endsWith("\n"),"Incomplete V2 journal");
  const rows = raw.split("\n").filter(Boolean).map(JSON.parse).filter(r=>r.commit===BASE);
  assert.equal(rows.length,covered.length,"Expected exact V2.1 evidence set");
  for (const id of covered) assert.equal(rows.filter(r=>r.scenario===id && r.status==="PASS").length,1);
  return rows.map(r=>({scenario:r.scenario,status:r.status,scope:r.scope}));
}
async function main() {
  if (process.argv.length===3 && process.argv[2]==="--self-test") {
    const p={area:"AYA02",title:"Guest count",preconditions:"Synthetic input",steps:["Inspect imported values"],expected:"Exact guest count",rationale:"Uncovered import"};
    const raw=JSON.stringify(p);
    assert.deepEqual(validate(raw,Object.keys(gaps)),p);
    assert.throws(()=>validate(raw,["AYA03"]));
    assert.throws(()=>validate(JSON.stringify({...p,command:"shell"}),Object.keys(gaps)));
    assert.throws(()=>validate(JSON.stringify({...p,steps:[]}),Object.keys(gaps)));
    assert.throws(()=>validate(JSON.stringify({...p,expected:"x".repeat(601)}),Object.keys(gaps)));
    const journal=covered.map(scenario=>JSON.stringify({commit:BASE,scenario,status:"PASS"})).join("\n")+"\n";
    assert.equal(baseline(journal).length,7);
    assert.throws(()=>baseline(journal.replace('"PASS"','"FAIL"')));
    assert.throws(()=>baseline(journal+JSON.stringify({commit:BASE,scenario:covered[0],status:"PASS"})+"\n"));
    console.log("BIBI V3 self-test PASS (8 assertions; no model or browser executed)");
    return;
  }
  assert.equal(process.argv.length,2,"Only proposal mode or --self-test allowed");
  const dir=path.join(os.homedir(),"gt63-bibi","v3-proposals");
  const evidence=baseline(fs.readFileSync(path.join(os.homedir(),"gt63-bibi","v2-memory","journal.jsonl"),"utf8"));
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const lock=path.join(dir,"proposal.lock");
  fs.mkdirSync(lock,{mode:0o700});
  try {
    const file=path.join(dir,BASE+".json");
    if(fs.existsSync(file)) {console.log(fs.readFileSync(file,"utf8"));return;}
    const schema={type:"object",properties:{area:{type:"string",enum:Object.keys(gaps)},title:{type:"string"},preconditions:{type:"string"},steps:{type:"array",items:{type:"string"},minItems:1,maxItems:6},expected:{type:"string"},rationale:{type:"string"}},required:keys,additionalProperties:false};
    const response=await fetch("http://127.0.0.1:11434/api/chat",{method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),headers:{"Content-Type":"application/json"},body:JSON.stringify({model:"bibi-qa",stream:false,think:false,format:schema,options:{temperature:0,num_ctx:4096,num_predict:800},messages:[{role:"user",content:"Предложи ЕДИН нов QA сценарий на български за синтетична локална AYA лаборатория. Не извършвай тест, не давай shell команди, не използвай реални клиенти, външни API или production. Историческите наблюдения не са доказани текущи дефекти. Избери една непокрита област и опиши предусловия, стъпки, очакван резултат и причина. Не обявявай PASS/FAIL. Налични доказателства: "+JSON.stringify(evidence)+". Непокрити области: "+JSON.stringify(gaps)}]})});
    assert.ok(response.ok,"Local model unavailable");
    const reply=await response.json();
    const proposal=validate(reply.message.content,Object.keys(gaps));
    const record={baseline:BASE,status:"PROPOSED_UNREVIEWED",authority:"NONE",execution:"NOT_EXECUTED",timestamp:new Date().toISOString(),proposal};
    const output=JSON.stringify(record,null,2)+"\n";
    fs.writeFileSync(file,output,{flag:"wx",mode:0o600,flush:true});
    console.log(output);
  } finally {fs.rmdirSync(lock);}
}
main().catch(e=>{console.error("BIBI V3 BLOCKED:",e.message);process.exitCode=1;});
