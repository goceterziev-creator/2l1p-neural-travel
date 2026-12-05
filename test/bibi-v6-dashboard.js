"use strict";
// BIBI V6 read-only operational dashboard. No model calls, no task execution.
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const http=require("node:http");
const {execFileSync}=require("node:child_process");
const assert=require("node:assert/strict");
const operations=require("./bibi-v9-operations");
const home=path.join(os.homedir(),"gt63-bibi");
const specs=[
 {name:"V2.1",dir:"v2-memory",commit:"8fcfe638a2a6003cc3dede6b3ac63eabfedb2030",total:7},
 {name:"V4.1",dir:"v4-memory",commit:"546b5bf552a7ccee825f63bb4ea12e478cc124b2",total:10},
 {name:"V5",dir:"v5-memory",commit:"663d13a35f302e6ba198bdf0f3ac439cc1628807",total:8}
];
const expectedIds={
 "V2.1":["AYA04-HTML-PDF-E2E","AYA04-UNKNOWN","AYA04-HALF-BOARD","AYA04-BREAKFAST-DINNER","AYA05-DATES-MISSING","AYA05-DATES-NIGHTS","AYA01-SELECTED-LINK"],
 "V4.1":["Breakfast included","Half Board","Breakfast and dinner",null].flatMap(meal=>[null,"","   "].map(quote=>JSON.stringify([meal,quote]))).filter(id=>!["[null,null]","[\"Breakfast included\",null]"].includes(id)),
 "V5":["AYA:MONTH_BOUNDARY","AYA:YEAR_BOUNDARY","AYA:REVERSED_RANGE","AYA:ZERO_NIGHTS","DEMO_INVENTORY:EXACT_STOCK","DEMO_INVENTORY:OVER_STOCK","DEMO_INVENTORY:NEGATIVE_QUANTITY","DEMO_INVENTORY:FRACTIONAL_QUANTITY"]
};
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function summarize(spec,raw){
 assert.ok(raw.endsWith("\n"),"Incomplete journal");
 const rows=raw.split("\n").filter(Boolean).map(JSON.parse).filter(r=>r.commit===spec.commit);
 const seen=new Set();
 for(const r of rows){
  assert.ok(["PASS","FAIL","BLOCKED"].includes(r.status));
  const id=r.id??r.scenario??(r.input&&JSON.stringify([r.input.meal,r.input.quote]));
  assert.ok(typeof id==="string"&&expectedIds[spec.name].includes(id)&&!seen.has(id),"Invalid or duplicate scenario");seen.add(id);
 }
 assert.ok(rows.length<=spec.total,"Too many records");
 return {...spec,passed:rows.filter(r=>r.status==="PASS").length,failed:rows.filter(r=>r.status==="FAIL").length,blocked:rows.filter(r=>r.status==="BLOCKED").length,remaining:spec.total-rows.length,rows};
}
function collect(){
 return specs.map(spec=>{
  try{return summarize(spec,fs.readFileSync(path.join(home,spec.dir,"journal.jsonl"),"utf8"));}
  catch(e){return {...spec,error:e.code==="ENOENT"?"Journal unavailable":"Journal invalid; review required",rows:[]};}
 });
}
function queueState(){
 const task="AYA-UNKNOWN-MEAL-HTML-PDF";
 try{const r=JSON.parse(fs.readFileSync(path.join(home,"v6-queue",task+".json"),"utf8"));assert.equal(r.task,task);assert.match(r.commit,/^[a-f0-9]{40}$/);assert.ok(["STARTED","PASS","BLOCKED"].includes(r.status));return r;}
 catch(e){return {task,status:e.code==="ENOENT"?"PENDING":"UNKNOWN"};}
}
function v7State(){
 try{
  const dir=path.join(home,"v7"),status=JSON.parse(fs.readFileSync(path.join(dir,"status.json"),"utf8"));
  assert.match(status.day,/^\d{4}-\d{2}-\d{2}$/);
  const daily=JSON.parse(fs.readFileSync(path.join(dir,"daily-"+status.day+".json"),"utf8"));
  return {status,daily};
 }catch(e){return {status:"V7 report unavailable"};}
}
function v9State(observerCommit){
 const dir=path.join(home,"v7");
 let report;
 let heartbeat="UNKNOWN";
 let notices=[];
 try {
  const state=operations.inspect(dir,observerCommit,operations.V7_WORKER_COMMIT);
  heartbeat=state.heartbeat;
  report=operations.reportText(state);
 } catch {
  report="Оперативните записи са недостъпни. Нужен е преглед.";
 }
 try {
  notices=operations.readNotices(path.join(home,"v9","notices"));
 } catch {
  notices=["Локалните известия са недостъпни. Нужен е преглед."];
 }
 return {report,notices,heartbeat};
}
function render(data,queue={task:"AYA-UNKNOWN-MEAL-HTML-PDF",status:"PENDING"},v7={heartbeat:"UNKNOWN"},v9={report:"",notices:[]}){
 const cards=data.map(d=>`<section><h2>${esc(d.name)}</h2><small>${esc(d.commit)}</small>${d.error?`<p class="warn">${esc(d.error)}</p>`:`<div class="metrics"><span>PASS <b>${d.passed}/${d.total}</b></span><span>FAIL <b>${d.failed}</b></span><span>BLOCKED <b>${d.blocked}</b></span><span>Оставащи <b>${d.remaining}</b></span></div><p>${d.remaining===0?"Каталогът е изчерпан":"Има непроверени сценарии; необходимо е разрешено изпълнение."}</p><details><summary>Доказателства</summary><pre>${esc(JSON.stringify(d.rows,null,2))}</pre></details>`}</section>`).join("");
 return `<!doctype html><html lang="bg"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30"><title>BIBI | GT63 QA</title><style>body{font:16px system-ui;background:#101827;color:#edf2f7;max-width:1050px;margin:32px auto;padding:0 18px}h1{font-size:32px}section{background:#1d2939;border:1px solid #37465c;border-radius:16px;padding:20px;margin:16px 0}small{overflow-wrap:anywhere;color:#a7b5c8}.metrics{display:flex;flex-wrap:wrap;gap:20px;margin:18px 0}.metrics b{display:block;font-size:24px;color:#77d9a5}.warn{color:#f8ba71}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#101827;padding:12px}summary{cursor:pointer}footer{color:#a7b5c8}</style></head><body><h1>BIBI · GT63 QA Control Center</h1><p>Локален отчет · автоматично обновяване на 30 секунди · само четене</p><section><h2>Работна опашка</h2><p>${data.some(d=>d.error)?"UNKNOWN — липсва или е невалиден журнал":data.every(d=>d.remaining===0)?"Историческите каталози са изчерпани":"PENDING — има незавършени сценарии; панелът не ги стартира."}</p><p>Нова одобрена задача: <strong>${esc(queue.task)}</strong> — <strong>${esc(queue.status)}</strong></p><details><summary>Отчет на задачата</summary><pre>${esc(JSON.stringify(queue,null,2))}</pre></details><p>Няма автоматично изпълнение от този панел. V1 графикът е отделен.</p></section><section><h2>V7 — оперативен отчет</h2><p>Heartbeat: <strong>${esc(v7.heartbeat)}</strong></p><details open><summary>Дневен отчет и локални сигнали</summary><pre>${esc(JSON.stringify(v7,null,2))}</pre></details></section><section><h2>V9 — дневен отчет</h2><pre>${esc(v9.report)}</pre><details><summary>Запазени локални известия</summary><pre>${esc(v9.notices.join("\n") || "Няма записани известия.")}</pre></details></section>${cards}<footer>Локални записи, не production acceptance. DEMO_INVENTORY е синтетичен адаптер. MACHINE authority: NONE.</footer></body></html>`;
}
if(require.main===module && process.argv[2]==="--self-test"&&process.argv.length===3){
 const spec=specs[0],row={commit:spec.commit,scenario:"AYA04-UNKNOWN",status:"PASS"};
 const raw=JSON.stringify(row)+"\n";
 assert.equal(summarize(spec,raw).passed,1);
 assert.equal(summarize(spec,raw).remaining,6);
 assert.throws(()=>summarize(spec,raw+raw));
 assert.throws(()=>summarize(spec,raw.trim()));
 assert.equal(esc("<script>"),"&lt;script&gt;");
 assert.match(render([summarize(spec,raw)]),/QA Control Center/);
 console.log("BIBI V6 self-test PASS (6 checks)");process.exit(0);
}
module.exports={render};
if(require.main===module){
assert.equal(process.argv.length,2,"No arbitrary arguments");
const observerCommit=execFileSync("git",["rev-parse","HEAD"],{cwd:__dirname,encoding:"utf8"}).trim();
const server=http.createServer((req,res)=>{
 if(req.method!=="GET"||req.url!=="/"){res.writeHead(404);res.end();return;}
 const v9=v9State(observerCommit);
 const v7={...v7State(),heartbeat:v9.heartbeat};
 const body=render(collect(),queueState(),v7,v9);res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});res.end(body);
});
server.on("error",e=>{console.error("BIBI V6 BLOCKED:",e.message);process.exitCode=1;});
server.listen(8765,"127.0.0.1",()=>console.log("BIBI V6: http://127.0.0.1:8765/ (local read-only dashboard; Ctrl+C to stop)"));
}
