"use strict";
// Proposal revision only. Never executes model text.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {createHash}=require("node:crypto");
const BASE="8fcfe638a2a6003cc3dede6b3ac63eabfedb2030";
const feedback="AYA03: използвай синтетични хотелски данни, не исторически реални клиенти. Изключи изображенията: те са отделна област. Разграничи липсващо изхранване от включено. Провери Import, Review, Apply, Save, Reopen, HTML и PDF; не предполагай налична реализация или успешен резултат. За всяка входна стойност посочи измерим очакван резултат.";
const inputs=["Breakfast included","Half Board","Breakfast and dinner",null];
function validate(p){
  assert.ok(p && typeof p==="object" && !Array.isArray(p));
  assert.deepEqual(Object.keys(p).sort(),["area","title","cases","stages","limitations"].sort());
  assert.equal(p.area,"AYA03");
  const str=(v,max=600)=>assert.ok(typeof v==="string" && v.trim() && v.length<=max);
  str(p.title);str(p.limitations);
  assert.equal(p.cases.length,4);
  assert.ok(Array.isArray(p.cases));
  for(let i=0;i<4;i++){const c=p.cases[i];assert.deepEqual(Object.keys(c).sort(),["input","expected"].sort());assert.equal(c.input,inputs[i]);str(c.expected);}
  assert.ok(Array.isArray(p.stages));assert.equal(p.stages.length,7);
  ["Import","Review","Apply","Save","Reopen","HTML","PDF"].forEach((stage,i)=>{
    const x=p.stages[i];assert.deepEqual(Object.keys(x).sort(),["stage","check"].sort());assert.equal(x.stage,stage);str(x.check);
  });
  return p;
}
async function main(){
  if(process.argv.length===3 && process.argv[2]==="--self-test"){
    const p={area:"AYA03",title:"Synthetic meals",cases:inputs.map(input=>({input,expected:"expected"})),stages:["Import","Review","Apply","Save","Reopen","HTML","PDF"].map(stage=>({stage,check:"check"})),limitations:"not executed"};
    assert.equal(validate(p),p);
    assert.throws(()=>validate({...p,area:"AYA06"}));
    assert.throws(()=>validate({...p,command:"test"}));
    assert.throws(()=>validate({...p,cases:p.cases.slice(1)}));
    assert.throws(()=>validate({...p,stages:p.stages.slice(1)}));
    console.log("BIBI V3.1 self-test PASS (5 checks; no model or test executed)");return;
  }
  assert.equal(process.argv.length,2);
  const dir=path.join(os.homedir(),"gt63-bibi","v3-proposals");
  const raw=fs.readFileSync(path.join(dir,BASE+".json"),"utf8");
  const original=JSON.parse(raw);
  assert.equal(original.baseline,BASE);assert.equal(original.status,"PROPOSED_UNREVIEWED");assert.equal(original.execution,"NOT_EXECUTED");assert.equal(original.authority,"NONE");assert.equal(original.proposal.area,"AYA03");
  const digest=createHash("sha256").update(raw).digest("hex");
  const file=path.join(dir,BASE+"-revision-1.json");
  const lock=path.join(dir,"revision.lock");fs.mkdirSync(lock,{mode:0o700});
  try{
    if(fs.existsSync(file)){const saved=JSON.parse(fs.readFileSync(file,"utf8"));assert.equal(saved.originalSha256,digest);console.log(JSON.stringify(saved,null,2));return;}
    const schema={type:"object",additionalProperties:false,required:["area","title","cases","stages","limitations"],properties:{area:{type:"string",enum:["AYA03"]},title:{type:"string"},cases:{type:"array",minItems:4,maxItems:4,items:{type:"object",additionalProperties:false,required:["input","expected"],properties:{input:{type:["string","null"]},expected:{type:"string"}}}},stages:{type:"array",minItems:7,maxItems:7,items:{type:"object",additionalProperties:false,required:["stage","check"],properties:{stage:{type:"string"},check:{type:"string"}}}},limitations:{type:"string"}}};
    const response=await fetch("http://127.0.0.1:11434/api/chat",{method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),headers:{"Content-Type":"application/json"},body:JSON.stringify({model:"bibi-qa",stream:false,think:false,format:schema,options:{temperature:0,num_ctx:4096,num_predict:1200},messages:[{role:"user",content:"Коригирай предложението си на български. Само проект на тест, без команди или изпълнение. Оригинал: "+JSON.stringify(original.proposal)+" Критика: "+feedback+" cases съдържа точно тези input стойности в този ред: "+JSON.stringify(inputs)+". stages съдържа точно Import, Review, Apply, Save, Reopen, HTML, PDF в този ред. За неизвестно изхранване не измисляй включена услуга. limitations: непроверена реализация и липса на production доказателства."}]})});
    assert.ok(response.ok,"Local model unavailable");
    const reply=await response.json();const proposal=validate(JSON.parse(reply.message.content));
    const record={baseline:BASE,originalSha256:digest,revision:1,feedback,status:"REVISED_UNREVIEWED",authority:"NONE",execution:"NOT_EXECUTED",timestamp:new Date().toISOString(),proposal};
    const out=JSON.stringify(record,null,2)+"\n";fs.writeFileSync(file,out,{flag:"wx",mode:0o600,flush:true});console.log(out);
  }finally{fs.rmdirSync(lock);}
}
main().catch(e=>{console.error("BIBI V3.1 BLOCKED:",e.message);process.exitCode=1;});
