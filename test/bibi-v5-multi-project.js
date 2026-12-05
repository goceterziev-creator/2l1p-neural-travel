"use strict";
// V5 pilot: common engine, two explicitly registered adapters, no arbitrary code execution.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {execFileSync}=require("node:child_process");
const {dateRangeNights}=require("../gt63-core/presentation-view-model");
// Second adapter is a synthetic demonstration, not an existing GT63 production project.
function reserve(stock,quantity){return Number.isInteger(quantity)&&quantity>0&&quantity<=stock?{accepted:true,remaining:stock-quantity}:{accepted:false,remaining:stock};}
const adapters=Object.freeze({
  AYA:{scope:"AYA date presentation unit only",cases:{
    "MONTH_BOUNDARY":{input:"2099-02-27 - 2099-03-02",expected:"3 нощувки"},
    "YEAR_BOUNDARY":{input:"2099-12-30 - 2100-01-02",expected:"3 нощувки"},
    "REVERSED_RANGE":{input:"2099-03-02 - 2099-03-01",expected:""},
    "ZERO_NIGHTS":{input:"2099-03-01 - 2099-03-01",expected:""}
  },run:dateRangeNights},
  DEMO_INVENTORY:{scope:"synthetic inventory adapter; not real project acceptance",cases:{
    "EXACT_STOCK":{input:[4,4],expected:{accepted:true,remaining:0}},
    "OVER_STOCK":{input:[4,5],expected:{accepted:false,remaining:4}},
    "NEGATIVE_QUANTITY":{input:[4,-1],expected:{accepted:false,remaining:4}},
    "FRACTIONAL_QUANTITY":{input:[4,1.5],expected:{accepted:false,remaining:4}}
  },run:input=>reserve(...input)}
});
const ids=Object.entries(adapters).flatMap(([project,a])=>Object.keys(a.cases).map(scenario=>project+":"+scenario));
function select(raw,allowed){
  const p=JSON.parse(raw);assert.ok(p&&typeof p==="object"&&!Array.isArray(p));
  assert.deepEqual(Object.keys(p),["id"]);assert.ok(typeof p.id==="string"&&allowed.includes(p.id)&&ids.includes(p.id),"Invalid or duplicate scenario");return p.id;
}
function execute(id){
  assert.ok(ids.includes(id));const [project,scenario]=id.split(":");const a=adapters[project];const c=a.cases[scenario];
  const actual=a.run(c.input);let status="PASS";try{assert.deepEqual(actual,c.expected);}catch{status="FAIL";}
  return {id,project,scenario,input:c.input,expected:c.expected,actual,status,scope:a.scope};
}
function remaining(rows,commit){return ids.filter(id=>!rows.some(r=>r.commit===commit&&r.id===id));}
function read(file){
  if(!fs.existsSync(file))return [];
  const raw=fs.readFileSync(file,"utf8");assert.ok(raw.endsWith("\n"),"Incomplete journal");
  const rows=raw.split("\n").filter(Boolean).map(JSON.parse);const seen=new Set();
  for(const r of rows){assert.match(r.commit,/^[a-f0-9]{40}$/);assert.ok(ids.includes(r.id)&&["PASS","FAIL"].includes(r.status));const k=r.commit+":"+r.id;assert.ok(!seen.has(k),"Duplicate evidence");seen.add(k);}
  return rows;
}
async function main(){
  if(process.argv.length===3&&process.argv[2]==="--self-test"){
    for(const id of ids)assert.equal(execute(id).status,"PASS");
    assert.equal(select(JSON.stringify({id:ids[0]}),ids),ids[0]);
    assert.throws(()=>select(JSON.stringify({id:ids[0],command:"shell"}),ids));
    assert.throws(()=>select(JSON.stringify({id:"unknown:script"}),ids));
    assert.throws(()=>select(JSON.stringify({id:ids[0]}),ids.slice(1)));
    assert.equal(remaining([{commit:"a",id:ids[0]}],"a").length,7);
    assert.equal(remaining([{commit:"a",id:ids[0]}],"b").length,8);
    console.log("BIBI V5 self-test PASS (8 adapter cases + 6 guard checks; no model call)");return;
  }
  const report=process.argv.length===3&&process.argv[2]==="--report";assert.ok(report||process.argv.length===2);
  const cwd=path.resolve(__dirname,"..");const git=(...args)=>execFileSync("git",["-C",cwd,...args],{encoding:"utf8"}).trim();
  const commit=git("rev-parse","HEAD");assert.match(commit,/^[a-f0-9]{40}$/);assert.equal(git("status","--porcelain","--untracked-files=no"),"","Tracked checkout modified");
  const dir=path.join(os.homedir(),"gt63-bibi","v5-memory");fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,"journal.jsonl"),lock=path.join(dir,"run.lock");fs.mkdirSync(lock,{mode:0o700});
  try{
    const rows=read(file),allowed=remaining(rows,commit);
    if(report){const current=rows.filter(r=>r.commit===commit);console.log(JSON.stringify({commit,projects:Object.keys(adapters).map(project=>({project,scope:adapters[project].scope,passed:current.filter(r=>r.project===project&&r.status==="PASS").length,failed:current.filter(r=>r.project===project&&r.status==="FAIL").length,remaining:allowed.filter(id=>id.startsWith(project+":")).length})),results:current},null,2));return;}
    if(!allowed.length){console.log(JSON.stringify({commit,status:"EXHAUSTED",remaining:0}));return;}
    const response=await fetch("http://127.0.0.1:11434/api/chat",{method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),headers:{"Content-Type":"application/json"},body:JSON.stringify({model:"bibi-qa",stream:false,think:false,format:{type:"object",required:["id"],additionalProperties:false,properties:{id:{type:"string",enum:allowed}}},options:{temperature:0,num_ctx:4096,num_predict:100},messages:[{role:"user",content:"Избери един разрешен тест от AYA или синтетичния DEMO_INVENTORY. Само JSON с id. Без команди, без production: "+JSON.stringify(allowed)}]})});
    assert.ok(response.ok,"Local model unavailable");const reply=await response.json();const id=select(reply.message.content,allowed);
    const result={...execute(id),commit,timestamp:new Date().toISOString()};fs.appendFileSync(file,JSON.stringify(result)+"\n",{mode:0o600,flush:true});console.log(JSON.stringify(result));if(result.status!=="PASS")process.exitCode=1;
  }finally{fs.rmdirSync(lock);}
}
main().catch(e=>{console.error("BIBI V5 BLOCKED:",e.message);process.exitCode=1;});
