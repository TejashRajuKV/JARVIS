'use strict';
const a=require('./lib/assertions')('adaptive-nlu-page'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
(async()=>{
 let now=10000,epoch=0,executed=0,changed=false;
 const step={id:'step_1',tool:'create_folder',intent:'CREATE_FOLDER',args:{name:'DBMS'},tier:'safe'};
 const requests=[],rendered=[];
 const box={window:null,crypto:require('node:crypto').webcrypto,Date:{now:()=>now},AbortSignal,document:{querySelector:()=>null},
  store:{get:()=>0},llmReady:()=>true,llm:{model:'fixture'},
  fetch:async(url,options={})=>{const body=options.body?JSON.parse(options.body):null;requests.push({url,body});return {ok:true,json:async()=>url.endsWith('/status')?{enabled:true,history:true,thresholds:{CREATE_FOLDER:{threshold:.94,reliability:.9}}}:url.endsWith('/resolve')?{kind:'tool',step,confidence:.99,epoch:0,semantic:{candidates:[]}}:{recorded:true}};},
  jarvisSay:out=>rendered.push(out),getJSON:async()=>({stopped:false,epoch}),callTool:async()=>({ok:true,step:changed?{...step,args:{name:'different'}}:step}),
  Agent:{fromTool:x=>x,execute:async plan=>{executed++;a.equal(plan.steps[0].tier,'safe');return {text:'Fixture executed'};}}};
 box.window=box;vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','adaptive-nlu-page.js'),'utf8'),box);
 await new Promise(r=>setImmediate(r));const client=box.AdaptiveNLU;
 const norm={original:'make me a directory named DBMS',text:'make me a directory named dbms'},p={intent:'CONVERSATION',confidence:.5};
 const trace={said:norm.original,intent:'CONVERSATION',confidence:.5};client.begin(trace);
 const preview=await client.route(norm,p,trace);a.equal(executed,0);a.ok(!!preview.confirm);
 client.observe(trace,preview,{intent:'CREATE_FOLDER',confidence:.99});client.finish(trace);
 await preview.confirm.onConfirm();a.equal(executed,1);await preview.confirm.onConfirm();a.equal(executed,1,'duplicate confirmation cannot execute twice');
 a.equal(rendered[0].text,'Fixture executed','confirmation completion is delivered to the chat renderer');
 const stale=await client.route(norm,p,trace);epoch=1;await stale.confirm.onConfirm();a.equal(executed,1,'stop/resume epoch invalidates the preview');epoch=0;
 const expired=await client.route(norm,p,trace);now+=120001;await expired.confirm.onConfirm();a.equal(executed,1,'expired approval cannot execute');
 const tampered=await client.route(norm,p,trace);changed=true;await tampered.confirm.onConfirm();a.equal(executed,1,'changed validation result cannot substitute a target');changed=false;
 client.feedback('correction',norm.original);await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
 a.ok(requests.some(r=>r.url.endsWith('/record')&&r.body.id===trace.learningId));a.ok(requests.some(r=>r.url.endsWith('/feedback')&&r.body.signal==='correction'));
 const confident={intent:'CREATE_FOLDER',confidence:.95},decision={confidence:.95,needsReview:false};client.reviewPolicy(confident,decision);a.equal(decision.needsReview,true,'intent-specific threshold requires review even for a safe tool');a.equal(confident.calibratedConfidence,.9);
 const low={confidence:.75,needsReview:false};client.reviewPolicy({intent:'OTHER',confidence:.9},low);a.equal(low.needsReview,true);
 const count=requests.length;await client.route(norm,{intent:'CREATE_FOLDER',confidence:.99},trace);a.equal(requests.length,count,'clear commands stay on the immediate path');
 const originalFetch=box.fetch;
 box.fetch=async()=>({ok:true,json:async()=>({kind:'candidates',trained:{candidates:[{intent:'WEATHER',models:['massive','slurp']}]}})});
 const weatherNorm={original:'Should I pack an umbrella in Bengaluru today?',text:'should i pack an umbrella in bengaluru today'};
 const hint=await client.route(weatherNorm,p,{});
 a.ok(hint.text.includes('weather'));
 a.equal(hint.confirm,undefined,'an intent hint cannot execute a tool');
 box.fetch=originalFetch;
 const undo=require('../undo').createUndo({getTurnId:()=>trace.learningId});undo.push('fixture',async()=>'undone');const reversed=await undo.undo();a.equal(reversed.learningTurn,trace.learningId,'undo links to its originating turn instead of the newest unrelated chat');
 undo.setRun('AGT-20261120-001');undo.push('first',async()=>'done');undo.push('second',async()=>'done');const rolledBack=await undo.undoRun();a.equal(rolledBack.learningTurns.length,1,'whole-task undo deduplicates originating turns');a.equal(rolledBack.learningTurns[0],trace.learningId);
 box.fetch=async()=>{throw Error('fixture timeout');};const offline=await client.route(norm,p,trace);a.equal(offline.error,'ROUTING_UNAVAILABLE','transport failure asks safely rather than falling through to another model guess');a.equal(executed,1);
 const question = { original:'Why do databases use indexes?', text:'why do databases use indexes' };
 const answerTrace = {};
 a.equal(await client.route(question,p,answerTrace),null);
 a.equal(answerTrace.answerRoute,true,'a router timeout preserves the tool-free answer path');
 a.report();
})().catch(e=>{console.error(e);process.exitCode=1;});
