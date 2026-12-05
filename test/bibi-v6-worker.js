"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const TASK="AYA-UNKNOWN-MEAL-HTML-PDF";
function decide(record,approval,head){
 if(record){if(record.task!==TASK||!["PASS","BLOCKED","STARTED"].includes(record.status))return "BLOCKED";return record.status==="PASS"?"IDLE": "ATTENTION";}
 if(!approval)return "IDLE";
 if(approval.task!==TASK||approval.commit!==head||approval.approved!==true||Object.keys(approval).sort().join(",")!=="approved,commit,task")return "BLOCKED";
 return "RUN";
}
function main(){
 if(process.argv[2]==="--self-test"){
  const head="a".repeat(40),a={task:TASK,commit:head,approved:true};
  assert.equal(decide(null,null,head),"IDLE");assert.equal(decide(null,a,head),"RUN");
  assert.equal(decide(null,{...a,commit:"b".repeat(40)},head),"BLOCKED");
  assert.equal(decide(null,{...a,command:"bash"},head),"BLOCKED");
  assert.equal(decide({task:TASK,status:"PASS"},a,head),"IDLE");
  assert.equal(decide({task:TASK,status:"STARTED"},a,head),"ATTENTION");
  assert.equal(decide({task:TASK,status:"BLOCKED"},a,head),"ATTENTION");
  console.log("BIBI worker self-test PASS (7 checks)");return;
 }
 assert.equal(process.argv.length,3,"Pass pinned commit");
 const pin=process.argv[2];assert.match(pin,/^[a-f0-9]{40}$/);
 const cwd=path.resolve(__dirname,".."),git=(...args)=>execFileSync("git",["-C",cwd,...args],{encoding:"utf8"}).trim();
 const head=git("rev-parse","HEAD");assert.equal(head,pin);assert.equal(git("status","--porcelain","--untracked-files=no"),"");
 const root=path.join(os.homedir(),"gt63-bibi"),dir=path.join(root,"worker");
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const read=f=>{try{return JSON.parse(fs.readFileSync(f,"utf8"));}catch(e){if(e.code==="ENOENT")return null;throw e;}};
 const write=(f,v)=>{const tmp=f+"."+process.pid+".tmp";fs.writeFileSync(tmp,JSON.stringify(v,null,2)+"\n",{flag:"wx",mode:0o600});fs.renameSync(tmp,f);};
 const recordPath=path.join(root,"v6-queue",TASK+".json");
 const approvalPath=path.join(dir,"approval.json");
 let record=null,status="BLOCKED",error=null;
 try{
  record=read(recordPath);status=decide(record,read(approvalPath),head);
  if(status==="RUN"){
   try{execFileSync(process.execPath,["test/bibi-v6-queue.js"],{cwd,encoding:"utf8",timeout:220000,maxBuffer:1024*1024});}catch(e){error=e.message;}
   record=read(recordPath);status=record?decide(record,null,head):"BLOCKED";
  }
 }catch(e){error=e.message;status="BLOCKED";}
 const now=new Date(),day=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Sofia",year:"numeric",month:"2-digit",day:"2-digit"}).format(now);
 const report={timestamp:now.toISOString(),day,commit:head,status,task:TASK,result:record?.status??null,resultCommit:record?.commit??null,error,authority:"NONE",scope:"local worker; no production acceptance"};
 write(path.join(dir,"status.json"),report);write(path.join(dir,"daily-"+day+".json"),report);
 if(status!=="IDLE")write(path.join(dir,"attention.json"),report);
 console.log(JSON.stringify(report));if(status!=="IDLE")process.exitCode=1;
}
try{main();}catch(e){console.error("BIBI worker BLOCKED:",e.message);process.exitCode=1;}
