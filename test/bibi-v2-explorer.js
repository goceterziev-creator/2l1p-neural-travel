"use strict";
// BIBI V2: local model selects one bounded, independently specified unit scenario.
// Historical AYA-04 is a candidate, not evidence of a current defect.
const assert = require("node:assert/strict");
const { compactMealLabel } = require("../gt63-core/presentation-view-model");
const cases = Object.freeze({
  "AYA04-HALF-BOARD": { input: "Half Board", expected: "Полупансион" },
  "AYA04-BREAKFAST-DINNER": { input: "Breakfast and dinner", expected: "Закуска и вечеря" },
  "AYA04-UNKNOWN": { input: "", expected: "Хранене за потвърждение" }
});
function select(raw) {
  const value = JSON.parse(raw);
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  assert.deepEqual(Object.keys(value), ["scenario"]);
  assert.ok(typeof value.scenario === "string" && Object.hasOwn(cases, value.scenario));
  return value.scenario;
}
function execute(id) {
  const {input, expected} = cases[id];
  const actual = compactMealLabel(input);
  return {scenario:id,input,expected,actual,status:actual===expected?"PASS":"FAIL",
    scope:"shared meal-label unit only; not HTML/PDF or production acceptance"};
}
async function main() {
  if (process.argv[2] === "--self-test") {
    for (const id of Object.keys(cases)) assert.equal(select(JSON.stringify({scenario:id})),id);
    for (const raw of ['{}','{"scenario":"__proto__"}','{"scenario":"shell"}','{"scenario":"AYA04-UNKNOWN","command":"x"}','not JSON']) assert.throws(()=>select(raw));
    for (const id of Object.keys(cases)) assert.equal(execute(id).status,"PASS");
    console.log("BIBI V2 self-test PASS (3 allowed, 5 rejected, 3 unit assertions)");
    return;
  }
  assert.equal(process.argv.length,2,"No arbitrary arguments allowed");
  const response = await fetch("http://127.0.0.1:11434/api/chat", {
    method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model:"bibi-qa",stream:false,think:false,
      format:{type:"object",properties:{scenario:{type:"string",enum:Object.keys(cases)}},required:["scenario"],additionalProperties:false},
      messages:[{role:"user",content:"Historical AYA-04: HTML showed breakfast and dinner, PDF showed breakfast only. Current status unknown. Choose exactly one approved synthetic shared meal-label unit scenario: "+Object.keys(cases).join(", ")+". Return only JSON. No commands, no production, no new assertions."}],
      options:{temperature:0,num_ctx:4096,num_predict:128}})
  });
  assert.ok(response.ok,"Local model unavailable");
  const reply = await response.json();
  const id = select(reply.message.content);
  const result = execute(id);
  console.log(JSON.stringify(result));
  if(result.status!=="PASS") process.exitCode=1;
}
main().catch(error=>{console.error("BIBI V2 BLOCKED:",error.message);process.exitCode=1;});
