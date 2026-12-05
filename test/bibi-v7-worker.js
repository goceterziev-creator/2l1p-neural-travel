"use strict";
// V7: local, pinned, allowlisted, one-shot worker; invoke under flock.
const fs=require("node:fs"), path=require("node:path"), os=require("node:os"), assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process"), {createHash,randomUUID}=require("node:crypto");
const TASK="AYA-PRICE-ADJUSTMENT-DELTA";
const catalog=Object.freeze({[TASK]:{project:"AYA",args:["test/run-bibi-offline.sh","--v7-price-delta"]}});
const dayOf=d=>new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Sofia",year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
const read=f=>{try{return JSON.parse(fs.readFileSync(f,"utf8"));}catch(e){if(e.code==="ENOENT")return null;throw e;}};
const write=(f,v)=>{let t=f+"."+randomUUID()+".tmp";fs.writeFileSync(t,JSON.stringify(v,null,2)+"\n",{flag:"wx",mode:0o600,flush:true});fs.renameSync(t,f);};
const validSha=s=>typeof s==="string"&&/^[a-f0-9]{40}$/.test(s);
function identity(a,head){
 assert.ok(a&&Object.keys(a).sort().join(",")==="approved,commit,project,task","Invalid approval fields");
 assert.ok(a.approved===true&&validSha(head)&&a.commit===head&&Object.hasOwn(catalog,a.task)&&catalog[a.task].project===a.project,"Approval denied");
 return createHash("sha256").update(JSON.stringify([a.project,a.task,a.commit])).digest("hex");
}
function prepare(root){fs.mkdirSync(root,{recursive:true,mode:0o700});for(const name of ["approvals","receipts","incidents"])fs.mkdirSync(path.join(root,name),{mode:0o700,recursive:true});}
function cycle(root,head,run,now=new Date()){
 prepare(root);
 const time=now.toISOString(),day=dayOf(now),report={timestamp:time,day,commit:head,status:"IDLE",authority:"NONE",scope:"local synthetic QA; no production acceptance"};
 const lock=path.join(root,"cycle.lock");
 // Exclusive claim; a killed process leaves a fail-closed lock, requiring human review.
 let fd;try{fd=fs.openSync(lock,"wx",0o600);}catch(e){if(e.code==="EEXIST")throw Error("Worker lock exists: active or interrupted; review before recovery");throw e;}
 try{
  fs.writeFileSync(fd,JSON.stringify({pid:process.pid,time,head}));fs.fsyncSync(fd);
  const incident=(key,message)=>{const f=path.join(root,"incidents",key+".json");const old=read(f);if(!old||old.state==="RESOLVED")write(f,{key,message,state:"OPEN",firstSeen:time});};
  const receipts=path.join(root,"receipts");
  const approvalNames=fs.readdirSync(path.join(root,"approvals")).filter(n=>n.endsWith(".json"));
  const invalidKeys=new Set();
  for(const name of approvalNames){
   try{const a=read(path.join(root,"approvals",name));assert.equal(name,identity(a,head)+".json");}
   catch(e){const key=createHash("sha256").update("approval:"+name).digest("hex");invalidKeys.add(key);incident(key,"Invalid approval; no execution");report.status="ATTENTION";}
  }
  for(const name of fs.readdirSync(path.join(root,"incidents"))){
   const f=path.join(root,"incidents",name),i=read(f);
   if(i.message==="Invalid approval; no execution"&&i.state==="OPEN"&&!invalidKeys.has(i.key))write(f,{...i,state:"RESOLVED",resolved:time});
  }
  for(const name of fs.readdirSync(receipts).sort()){
   if(!/^[a-f0-9]{64}\.json$/.test(name))throw Error("Invalid receipt filename");
   const r=read(path.join(receipts,name));assert.ok(r&&identity({...r.approval},r.approval.commit)+".json"===name&&["STARTED","PASS","BLOCKED"].includes(r.status),"Invalid receipt");
   if(r.status==="STARTED"){incident(name.slice(0,-5),"Interrupted or uncertain task; no automatic replay");report.status="ATTENTION";}
   if(r.status==="BLOCKED"){incident(name.slice(0,-5),"Task blocked; human review required");report.status="ATTENTION";}
  }
  if(report.status==="IDLE"){
   for(const name of fs.readdirSync(path.join(root,"approvals")).sort()){
    if(!name.endsWith(".json"))continue;
    const f=path.join(root,"approvals",name);let a,key;
    try{a=read(f);key=identity(a,head);assert.equal(name,key+".json","Approval filename mismatch");}
    catch(e){incident(createHash("sha256").update("approval:"+name).digest("hex"),"Invalid approval; no execution");report.status="ATTENTION";continue;}
    const dest=path.join(receipts,key+".json");
    if(fs.existsSync(dest))continue;
    if(report.status!=="IDLE")continue;
    const started={approval:a,status:"STARTED",started:time,day,scope:"synthetic QA only"};
    fs.writeFileSync(dest,JSON.stringify(started)+"\n",{flag:"wx",mode:0o600,flush:true});
    let result;try{const output=run(catalog[a.task]);assert.ok(output.split(/\r?\n/).includes("BIBI baseline: "+head));assert.ok(output.split(/\r?\n/).includes("BIBI V7 PRICE DELTA PASS"));result={...started,status:"PASS",evidence:output,finished:new Date().toISOString()};}
    catch(e){result={...started,status:"BLOCKED",error:String(e.message).slice(0,500),finished:new Date().toISOString()};incident(key,"Task blocked; human review required");report.status="ATTENTION";}
    write(dest,result);report.lastTask={task:a.task,status:result.status};break;
   }
  }
  const all=fs.readdirSync(receipts).map(n=>read(path.join(receipts,n)));
  const today=all.filter(r=>r.day===day);
  const incidents=fs.readdirSync(path.join(root,"incidents")).map(n=>read(path.join(root,"incidents",n)));
  if(incidents.some(i=>i.state==="OPEN"))report.status="ATTENTION";
  write(path.join(root,"daily-"+day+".json"),{day,commit:head,passed:today.filter(r=>r.status==="PASS").length,blocked:today.filter(r=>r.status==="BLOCKED").length,uncertain:today.filter(r=>r.status==="STARTED").length,tasks:today,incidents,heartbeat:time});
  write(path.join(root,"status.json"),report);return report;
 }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
function fixture(){
 const {optionPackageTotal,packageTransport}=require("../gt63-core/presentation-view-model");
 const input={pricing:{flightAmount:0,transferAmount:0,marginPercent:10,packageAdjustmentAmount:-7},flight:{price:90,airline:"Synthetic"},transfer:{price:30}};
 assert.equal(Math.round(optionPackageTotal({price:100},input)*100),10300);
 assert.equal(Math.round(optionPackageTotal({price:200},input)*100),21300);
 assert.equal(packageTransport(input).flightIncluded,false);
 assert.equal(packageTransport(input).externalTransfer,null);
 console.log("BIBI V7 PRICE DELTA PASS");
}
function selfTest(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"bibi-v7-")),head="a".repeat(40),a={approved:true,commit:head,project:"AYA",task:TASK};
 let calls=0;const run=()=>{calls++;return "BIBI baseline: "+head+"\nBIBI V7 PRICE DELTA PASS\n";};
 try{prepare(root);assert.equal(cycle(root,head,run).status,"IDLE");assert.equal(calls,0);
 const key=identity(a,head);assert.throws(()=>identity({...a,project:"OTHER"},head));assert.throws(()=>identity({...a,commit:"b".repeat(40)},head));assert.throws(()=>identity({...a,command:"bash"},head));
 write(path.join(root,"approvals",key+".json"),a);assert.equal(cycle(root,head,run).lastTask.status,"PASS");assert.equal(calls,1);
 cycle(root,head,run);assert.equal(calls,1);assert.equal(read(path.join(root,"daily-"+dayOf(new Date())+".json")).passed,1);
 write(path.join(root,"receipts",key+".json"),{approval:a,status:"STARTED",day:dayOf(new Date())});assert.equal(cycle(root,head,run).status,"ATTENTION");assert.equal(calls,1);cycle(root,head,run);assert.equal(fs.readdirSync(path.join(root,"incidents")).length,1);
 fs.writeFileSync(path.join(root,"cycle.lock"),"");assert.throws(()=>cycle(root,head,run),/lock exists/);
 fs.unlinkSync(path.join(root,"cycle.lock"));
 const fresh=fs.mkdtempSync(path.join(os.tmpdir(),"bibi-v7-failure-"));
 try{prepare(fresh);write(path.join(fresh,"approvals","wrong.json"),a);assert.equal(cycle(fresh,head,run).status,"ATTENTION");assert.equal(calls,1);
 fs.unlinkSync(path.join(fresh,"approvals","wrong.json"));assert.equal(cycle(fresh,head,run).status,"IDLE");
 write(path.join(fresh,"approvals",key+".json"),a);assert.equal(cycle(fresh,head,()=>{throw Error("synthetic failure")}).status,"ATTENTION");assert.equal(read(path.join(fresh,"receipts",key+".json")).status,"BLOCKED");
 }finally{fs.rmSync(fresh,{recursive:true,force:true});}
 console.log("BIBI V7 self-test PASS");
 }finally{fs.rmSync(root,{recursive:true,force:true});}
}
function main(){
 const arg=process.argv[2];assert.equal(process.argv.length,3);
 if(arg==="--self-test")return selfTest();
 if(arg==="--fixture")return fixture();
 const cwd=path.resolve(__dirname,".."),git=(...args)=>execFileSync("git",["-C",cwd,...args],{encoding:"utf8"}).trim();
 assert.ok(validSha(arg));assert.equal(git("rev-parse","HEAD"),arg);assert.equal(git("status","--porcelain","--untracked-files=no"),"");
 const root=path.join(os.homedir(),"gt63-bibi","v7");
 const report=cycle(root,arg,spec=>execFileSync("bash",spec.args,{cwd,encoding:"utf8",timeout:220000,maxBuffer:1024*1024}));
 console.log(JSON.stringify(report));if(report.status!=="IDLE")process.exitCode=1;
}
if(require.main===module){try{main();}catch(e){console.error("BIBI V7 BLOCKED:",e.message);process.exitCode=1;}}
module.exports={cycle,identity,dayOf};
