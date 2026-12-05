"use strict";
// One explicitly approved task; never runs outside the offline runner.
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const task="AYA-UNKNOWN-MEAL-HTML-PDF";
function verify(output,commit){
 assert.ok(output.split(/\r?\n/).includes("BIBI baseline: "+commit));
 assert.match(output,/Bibi unknown meal selected PDF verified/);
 assert.match(output,/Bibi pilot comparison PDF verified/);
 assert.match(output,/#?\s*pass\s+2\b/);
 assert.match(output,/#?\s*fail\s+0\b/);
}
function main(){
 if(process.argv.length===3&&process.argv[2]==="--self-test"){
  const sha="a".repeat(40),proof="BIBI baseline: "+sha+"\nBibi unknown meal selected PDF verified\nBibi pilot comparison PDF verified\n# pass 2\n# fail 0\n";
  verify(proof,sha);assert.throws(()=>verify(proof,"b".repeat(40)));assert.throws(()=>verify(proof.replace("unknown meal","other"),sha));assert.throws(()=>verify(proof.replace("fail 0","fail 1"),sha));console.log("BIBI queue self-test PASS (4 checks)");return;
 }
 assert.equal(process.argv.length,2);
 const cwd=path.resolve(__dirname,".."),git=(...args)=>execFileSync("git",["-C",cwd,...args],{encoding:"utf8"}).trim();
 const commit=git("rev-parse","HEAD");assert.match(commit,/^[a-f0-9]{40}$/);
 assert.equal(git("status","--porcelain","--untracked-files=no"),"","Tracked checkout modified");
 const dir=path.join(os.homedir(),"gt63-bibi","v6-queue");fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const file=path.join(dir,task+".json");
 if(fs.existsSync(file)){console.log(fs.readFileSync(file,"utf8"));return;}
 const started={task,commit,status:"STARTED",timestamp:new Date().toISOString(),scope:"isolated synthetic HTML/PDF; no live import or production"};
 fs.writeFileSync(file,JSON.stringify(started)+"\n",{flag:"wx",mode:0o600,flush:true});
 let output="",status="PASS";
 try{output=execFileSync("bash",["test/run-bibi-offline.sh","--unknown-meal"],{cwd,encoding:"utf8",timeout:200000,maxBuffer:1024*1024});verify(output,commit);}
 catch(e){status="BLOCKED";output=String(e.stdout||output)+"\n"+String(e.stderr||e.message);}
 const record={...started,status,evidence:output,finished:new Date().toISOString()};
 const tmp=file+".tmp";fs.writeFileSync(tmp,JSON.stringify(record,null,2)+"\n",{flag:"wx",mode:0o600,flush:true});fs.renameSync(tmp,file);
 console.log(JSON.stringify(record,null,2));if(status!=="PASS")process.exitCode=1;
}
try{main();}catch(e){console.error("BIBI queue BLOCKED:",e.message);process.exitCode=1;}
