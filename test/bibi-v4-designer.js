"use strict";
// V4 pilot: model designs bounded data cases; independent oracle, never model-generated code.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {execFileSync}=require("node:child_process");
const {importedMealEvidence}=require("../server/smart-import-hotel-review");
const {compactMealLabel}=require("../gt63-core/presentation-view-model");
const meals=["Breakfast included","Half Board","Breakfast and dinner",null];
const quotes=[null,"","   "];
const known=new Set([JSON.stringify(["Breakfast included",null]),JSON.stringify([null,null])]);
const key=p=>JSON.stringify([p.meal,p.quote]);
const catalog=meals.flatMap(meal=>quotes.map(quote=>({meal,quote}))).filter(p=>!known.has(key(p)));
const expected="Хранене за потвърждение";
const expectedCode="MEAL_UNCONFIRMED";
function validate(p, allowed){
  assert.ok(p && typeof p==="object" && !Array.isArray(p));
  assert.deepEqual(Object.keys(p).sort(),["expected","meal","quote"]);
  assert.ok(allowed.some(x=>key(x)===key(p)),"Duplicate or outside approved domain");
  assert.equal(p.expected,expectedCode,"Model expectation disagrees with independent oracle");
  return p;
}
function execute(p){
  const hotel={id:"synthetic-hotel",meal:p.meal};
  const out=importedMealEvidence(hotel,{mealSourceText:p.quote});
  const actual={meal:out.meal,source:out.mealSourceText??null,label:compactMealLabel(out.meal),unchanged:hotel.meal===p.meal};
  const oracle={meal:"",source:null,label:expected,unchanged:true};
  let status="PASS";try{assert.deepEqual(actual,oracle);}catch{status="FAIL";}
  return {input:{meal:p.meal,quote:p.quote},expected:oracle,actual,status,scope:"pure post-extraction evidence boundary; not live import or production"};
}
function read(file){
  if(!fs.existsSync(file))return [];
  const raw=fs.readFileSync(file,"utf8");assert.ok(raw.endsWith("\n"),"Journal incomplete");
  const rows=raw.split("\n").filter(Boolean).map(JSON.parse);
  for(const r of rows){assert.match(r.commit,/^[a-f0-9]{40}$/);assert.ok(["PASS","FAIL"].includes(r.status));assert.ok(catalog.some(p=>key(p)===key(r.input)));}
  return rows;
}
async function main(){
  if(process.argv.length===3&&process.argv[2]==="--self-test"){
    const p={...catalog[0],expected:expectedCode};
    assert.equal(catalog.length,10);
    assert.equal(validate(p,catalog),p);
    assert.throws(()=>validate({...p,command:"shell"},catalog));
    assert.throws(()=>validate({...p,expected:"Закуска"},catalog));
    assert.throws(()=>validate({...p,quote:"Breakfast included"},catalog));
    assert.throws(()=>validate(p,catalog.slice(1)));
    assert.throws(()=>validate({meal:null,quote:null,expected:expectedCode},catalog));
    assert.equal(execute(p).status,"PASS");
    console.log("BIBI V4 self-test PASS (8 checks; no model call)");return;
  }
  const report=process.argv.length===3&&process.argv[2]==="--report";
  assert.ok(report||process.argv.length===2);
  const cwd=path.resolve(__dirname,"..");
  const git=(...args)=>execFileSync("git",["-C",cwd,...args],{encoding:"utf8"}).trim();
  const commit=git("rev-parse","HEAD");assert.match(commit,/^[a-f0-9]{40}$/);
  assert.equal(git("status","--porcelain","--untracked-files=no"),"","Tracked checkout modified");
  const dir=path.join(os.homedir(),"gt63-bibi","v4-memory");fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,"journal.jsonl");
  const lock=path.join(dir,"run.lock");fs.mkdirSync(lock,{mode:0o700});
  try{
    const rows=read(file).filter(r=>r.commit===commit);
    const allowed=catalog.filter(p=>!rows.some(r=>key(r.input)===key(p)));
    if(report){console.log(JSON.stringify({commit,passed:rows.filter(r=>r.status==="PASS").length,failed:rows.filter(r=>r.status==="FAIL").length,remaining:allowed.length,results:rows},null,2));return;}
    if(!allowed.length){console.log(JSON.stringify({commit,status:"EXHAUSTED",remaining:0}));return;}
    const response=await fetch("http://127.0.0.1:11434/api/chat",{method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),headers:{"Content-Type":"application/json"},body:JSON.stringify({model:"bibi-qa",stream:false,think:false,format:{type:"object",additionalProperties:false,required:["meal","quote","expected"],properties:{meal:{enum:meals},quote:{enum:quotes},expected:{type:"string",enum:[expectedCode]}}},options:{temperature:0,num_ctx:4096,num_predict:180},messages:[{role:"user",content:"Избери една нова комбинация от тези разрешени синтетични входове: "+JSON.stringify(allowed)+". Липсва доказателство за включено хранене. Използвай семантичния код MEAL_UNCONFIRMED за очаквания резултат; независимата проверка ще валидира българския етикет. Върни само JSON с meal, quote, expected. Без команди."}]})});
    assert.ok(response.ok,"Local model unavailable");
    const reply=await response.json();const p=validate(JSON.parse(reply.message.content),allowed);
    const result={...execute(p),commit,timestamp:new Date().toISOString()};
    fs.appendFileSync(file,JSON.stringify(result)+"\n",{mode:0o600,flush:true});console.log(JSON.stringify(result));
    if(result.status!=="PASS")process.exitCode=1;
  }finally{fs.rmdirSync(lock);}
}
main().catch(e=>{console.error("BIBI V4 BLOCKED:",e.message);process.exitCode=1;});
