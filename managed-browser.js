'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os');
const {spawn,spawnSync}=require('node:child_process');
const {createApprovals}=require('./approvals');
const { draftForm }=require('./form-answers');
const { observeDom, actDom }=require('./browser-extension/form-dom');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const binaries=()=>[process.env.JARVIS_BROWSER,'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome'].filter(Boolean);
function webUrl(value) {
 const url=new URL(value);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.href.length>2000)throw new Error('Use an HTTP(S) URL without embedded credentials.');
 return url.href;
}
async function connectCdp(url) {
 const ws=new WebSocket(url);let id=0;const waiting=new Map();
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.close();reject(Error('Browser connection timed out.'));},10000);ws.onopen=()=>{clearTimeout(timer);resolve();};ws.onerror=()=>{clearTimeout(timer);reject(Error('Browser connection failed.'));};});
 ws.onmessage=event=>{const value=JSON.parse(event.data);const pending=waiting.get(value.id);if(!pending)return;waiting.delete(value.id);clearTimeout(pending.timer);value.error?pending.reject(Error(value.error.message)):pending.resolve(value.result);};
 ws.onclose=()=>{for(const pending of waiting.values()){clearTimeout(pending.timer);pending.reject(Error('Managed browser closed.'));}waiting.clear();};
 return {send(method,params={}){
  if(ws.readyState!==WebSocket.OPEN)return Promise.reject(Error('Managed browser closed.'));
  return new Promise((resolve,reject)=>{
   const seq=++id;
   const timer=setTimeout(()=>{waiting.delete(seq);reject(Error('Browser command timed out; it was not retried.'));},15000);
   waiting.set(seq,{resolve,reject,timer});
   try{ws.send(JSON.stringify({id:seq,method,params}));}
   catch(error){clearTimeout(timer);waiting.delete(seq);reject(error);}
  });
 },close:()=>ws.close()};
}
async function launchBrowser({root,headless=false,ownedProcesses}) {
 const executable=binaries().find(file=>fs.existsSync(file));if(!executable)throw new Error('Install Edge or Chrome to use the isolated browser.');
 fs.mkdirSync(root,{recursive:true});const profile=fs.mkdtempSync(path.join(root,'session-'));
 const child=spawn(executable,['--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--disable-sync','--disable-extensions','--disable-background-networking',...(headless?['--headless=new']:[]),'about:blank'],{windowsHide:headless,stdio:'ignore'});
 ownedProcesses?.track(child);
 let failure;child.on('error',()=>failure=Error('Could not launch the isolated browser.'));
 try {
  let port;
  for(let i=0;i<100&&!port;i++){if(failure)throw failure;if(child.exitCode!==null)throw Error('The isolated browser exited.');try{port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]);}catch{}if(!port)await pause(100);}
  if(!port)throw Error('The isolated browser did not expose its local debugging endpoint.');
  const response=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(10000)}),targets=await response.json();
  const target=targets.find(item=>item.type==='page'&&item.url==='about:blank');
  if(!target)throw Error('The managed browser did not expose its blank tab.');
  const cdp=await connectCdp(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');await cdp.send('Browser.setDownloadBehavior',{behavior:'deny'});
  let closing=false;
  return {cdp,profile,close(){
   if(closing)return;
   closing=true;
   // An Edge launcher can exit while the process that owns the profile stays up.
   // Ask Chromium itself to close before disconnecting from DevTools.
   const force = setTimeout(()=>{
    cdp.close();
    if(child.exitCode!==null)return;
    if(process.platform==='win32'){
     spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:4000});
    }else child.kill();
   }, 1500);
   force.unref();
   void cdp.send('Browser.close').catch(()=>{}).finally(()=>{
    cdp.close();
    if(child.exitCode!==null)clearTimeout(force);
   });
  }};
 }catch(error){if(child.exitCode===null)child.kill();throw error;}
}
function createBrowser({root,control,getConfig=()=>({}),saveConfig=()=>{},launch=launchBrowser,ownedProcesses,headless=false,now=Date.now,completeForm}) {
 let session=null,snapshot=null,contextId=null,acting=false,generation=0;const approvals=createApprovals({ttl:120000,now});
 function close(){generation++;snapshot=null;contextId=null;approvals.clear();const previous=session;session=null;previous?.close();return {success:true};}
 control?.onStop(close);
 const enabled=()=>getConfig().managedBrowserEnabled===true;
 function check(){control?.assertRunning();if(!enabled())throw Error('Enable the isolated browser first.');}
 function offer(action,paths,value,body){const sig=crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');if(body.approved===true&&approvals.consume(body.approvalToken,sig))return null;return {status:409,body:{needsApproval:true,approvalKind:'browser',action,paths,approvalToken:approvals.issue(sig)}};}
 async function evaluate(fn,arg){const result=await session.cdp.send('Runtime.evaluate',{expression:'('+fn.toString()+')('+JSON.stringify(arg)+')',contextId,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;}
 async function configure(body){if(typeof body.enabled!=='boolean')throw Error('Use a boolean enabled value.');if(body.enabled){const preview=offer('Enable an isolated browser controlled by JARVIS',['Separate browser profile','Google Form answers can be filled when requested. Submitting requires approval.','Downloads disabled'],['enable'],body);if(preview)return preview;}else close();getConfig().managedBrowserEnabled=body.enabled;saveConfig();return {status:200,body:status()};}
 async function open(body){check();const url=webUrl(body.url);const preview=offer('Open this page in the isolated browser',[url],['open',url],body);if(preview)return preview;
  const operation=control?.operation(),started=generation;try{if(!session){const created=await launch({root,ownedProcesses,headless});if(started!==generation){created.close();throw Error('Browser opening was cancelled.');}session=created;}operation?.check();snapshot=null;await session.cdp.send('Page.navigate',{url});
   let state;for(let i=0;i<60;i++){const tree=await session.cdp.send('Page.getFrameTree');const world=await session.cdp.send('Page.createIsolatedWorld',{frameId:tree.frameTree.frame.id,worldName:'jarvis-private'});contextId=world.executionContextId;
    try{state=await evaluate(()=>({url:location.href,ready:document.readyState}));if(state.ready==='complete'&&state.url!=='about:blank')break;}catch{}await pause(100);}
   operation?.check();return {status:200,body:{success:true,url:state?.url,verified:state?.ready==='complete'&&state.url===url,note:'Inspect the page before any action.'}};
  }finally{operation?.release();}}
 async function inspect(){check();if(!session)throw Error('Open a page first.');const tree=await session.cdp.send('Page.getFrameTree');const world=await session.cdp.send('Page.createIsolatedWorld',{frameId:tree.frameTree.frame.id,worldName:'jarvis-private'});contextId=world.executionContextId;
  const token=crypto.randomUUID(),data=await evaluate(observeDom,token);snapshot={...data,expires:now()+120000};return {...data,expiresAt:snapshot.expires};}
 async function action(body){check();if(acting)throw Error('Wait for the current browser action.');const selected=snapshot;
  if(!selected||selected.token!==body.token||selected.expires<=now())throw Error('Inspect the page again.');
  if(selected.handoff)throw Error('This page requires manual login, verification or CAPTCHA handling. Complete it yourself, then inspect again.');
  const target=selected.controls.find(c=>c.id===body.controlId);if(!target?.enabled)throw Error('Choose an enabled control from the latest inspection.');
  const action=String(body.action),value=String(body.value||''),expected=String(body.expected||'');
  if(action==='click'&&/\b(pay|purchase|checkout|transfer|send|delete account|confirm booking)\b/i.test(target.name))throw Error('Sending, payment and destructive account actions require manual takeover or a dedicated reviewed provider tool.');
  if(!['click','fill','select','scroll','focus'].includes(action)||value.length>2000||expected.length>200)throw Error('Unsupported action or oversized input.');
  if(action==='scroll'&&!['','up','down','left','right'].includes(value))throw Error('Choose into-view, up, down, left or right.');
  const preview=offer('Perform one browser action',[selected.url,action,...(target.group?[target.group]:[]),target.name||target.id,...(value?[value]:[]),...(expected?['Expected: '+expected]:[])],[selected.token,target.id,action,value,expected],body);if(preview)return preview;
  acting=true;snapshot=null;const operation=control?.operation();try{const result=await evaluate(actDom,{token:selected.token,controlId:target.id,action,value,expected});operation?.check();return {status:200,body:{success:true,...result}};}finally{acting=false;operation?.release();}}
 function formSnapshot(body){
  check();
  const selected=snapshot;
  if(!selected||selected.token!==body.token||selected.expires<=now())throw Error('Inspect the Google Form again.');
  const url=new URL(selected.url);
  if(url.protocol!=='https:'||url.hostname!=='docs.google.com'||!/^\/forms\/(?:u\/\d+\/)?d\/(?:e\/)?[\w-]+\/viewform\/?$/.test(url.pathname)||selected.handoff)
   throw Error('Open a respondent Google Form and complete any sign-in before drafting.');
  return selected;
 }
 async function formDraft(body){
  const selected=formSnapshot(body);
  if(!completeForm)throw Error('No local AI model is configured for drafting answers.');
  const operation=control?.operation();
  try {
   const signal=operation?AbortSignal.any([operation.signal,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000);
   const drafts=await draftForm(selected.controls,completeForm,signal);
   operation?.check();
   if(snapshot!==selected||selected.expires<=now())throw Error('The inspection changed. Inspect the form again.');
   return {drafts};
  } finally {operation?.release();}
 }
 async function formAutoFill(body){
  const {drafts}=await formDraft(body);
  if(!drafts.length)return {success:true,verified:true,matched:0,total:0};
  return formChange({token:body.token,changes:drafts.slice(0,50)},false,true);
 }
 async function formChange(body,submit=false,generated=false){
  if(acting)throw Error('Wait for the current browser action.');
  const selected=formSnapshot(body);
  const isOption=row=>['radio','checkbox'].includes(row.role||row.inputType);
  const isText=row=>row.type==='textarea'||row.type==='input'&&['text','email','tel','url','number'].includes(row.inputType);
  const label=row=>row.question||row.group||row.name;
  let request, paths;
  if(submit){
   const buttons=selected.controls.filter(row=>row.enabled&&(row.inputType==='submit'||(row.type==='button'||row.role==='button')&&/^submit$/i.test(row.name)));
   if(buttons.length!==1)throw Error('Open the final page with one Submit button.');
   request={token:selected.token,controlId:buttons[0].id,action:'form-submit'};
   paths=['Review the answers in the Google Forms tab before approving.'];
  }else{
   if(!Array.isArray(body.changes)||!body.changes.length||body.changes.length>50)throw Error('Choose between 1 and 50 answers to fill.');
   const seen=new Set(), radioGroups=new Set();
   paths=[];
   const changes=body.changes.map(item=>{
    const row=selected.controls.find(candidate=>candidate.id===item?.id);
    if(!row?.enabled||!row.name||seen.has(row.id))throw Error('An answer does not match an editable question.');
    seen.add(row.id);
    let kind,value;
    if(isOption(row)&&item.choice===true){
     if((row.role||row.inputType)==='radio'){
      const group=row.questionId||row.group;
      if(!group||radioGroups.has(group))throw Error('Choose one option per radio question.');
      radioGroups.add(group);
     }
     kind='option';value=row.name;
    }else if(typeof item.value==='string'&&item.value.trim()&&item.value.length<=2000&&
             (isText(row)||row.type==='select'&&row.options?.some(option=>option.value===item.value))){
     kind=row.type==='select'?'select':'text';value=item.value;
    }else throw Error('An answer does not match an editable question.');
    paths.push(label(row)+': '+value);
    return {id:row.id,kind,value};
   });
   request={token:selected.token,action:'form-fill',changes};
  }
  const preview=generated?null:offer(submit?'Submit these answers to Google Forms':'Fill these Google Form answers',
   [selected.title||'Google Form',selected.url,...paths],request,body);
  if(preview)return preview;
  const operation=control?.operation();
  acting=true;snapshot=null;
  try{
   const result=await evaluate(actDom,request);
   operation?.check();
   if(!submit){
    if(generated)await session.cdp.send('Page.bringToFront').catch(()=>{});
    return {success:true,...result};
   }
   const expectedPath=new URL(selected.url).pathname.replace(/\/viewform\/?$/,'/formResponse');
   for(let i=0;i<12;i++){
    await pause(250);
    operation?.check();
    try{
     const tree=await session.cdp.send('Page.getFrameTree');
     const world=await session.cdp.send('Page.createIsolatedWorld',{frameId:tree.frameTree.frame.id,worldName:'jarvis-private'});
     contextId=world.executionContextId;
     const outcome=await evaluate(()=>({url:location.href,text:(document.body?.innerText||'').slice(0,20000),
      invalid:!!document.querySelector('[aria-invalid="true"],:invalid:not(form)')}));
     const url=new URL(outcome.url);
     if(url.hostname==='docs.google.com'&&url.pathname===expectedPath&&
        !outcome.invalid&&/your response has been recorded|submit another response|response submitted/i.test(outcome.text))
      return {success:true,verified:true};
     if(outcome.invalid||/this is a required question/i.test(outcome.text))return {verified:false,needsAnswers:true};
    }catch{}
   }
   return {success:true,verified:false};
  }catch(error){
   if(submit)return {verified:false,error:'Submission could not be verified. Check the form before trying again.'};
   throw error;
  }finally{acting=false;operation?.release();}
 }
 function status(){return {enabled:enabled(),running:!!session,isolated:true,url:snapshot?.url||null,supported:binaries().some(file=>fs.existsSync(file))};}
 return {configure,open,inspect,action,formDraft,formAutoFill,formFill:body=>formChange(body),formSubmit:body=>formChange(body,true),close,status};
}
function register(app,options){const browser=createBrowser(options);process.on('exit',browser.close);
 app.post('/api/browser/tab-form-draft',async(req,res)=>{
  let operation;
  try {
   options.control?.assertRunning();
   const controls=req.body?.controls;
   if(!Array.isArray(controls)||controls.length>200)throw Error('Inspect the selected Google Form first.');
   if(!options.completeForm)throw Error('No local AI model is configured for drafting answers.');
   operation=options.control?.operation();
   const timeout=AbortSignal.timeout(60000);
   const signal=operation?AbortSignal.any([operation.signal,timeout]):timeout;
   const drafts=await draftForm(controls,options.completeForm,signal);
   operation?.check();
   res.set('Cache-Control','no-store').json({drafts:drafts.slice(0,50)});
  }catch(error){res.status(400).json({error:String(error.message).slice(0,600)});}
  finally{operation?.release();}
 });
 for(const [route,method] of [['form-draft','formDraft'],['form-auto-fill','formAutoFill'],['form-fill','formFill'],['form-submit','formSubmit']]){
  app.post('/api/browser/'+route,async(req,res)=>{
   try{const result=await browser[method](req.body||{});res.status(result.status||200).set('Cache-Control','no-store').json(result.body||result);}
   catch(error){res.status(400).set('Cache-Control','no-store').json({error:String(error.message).slice(0,600)});}
  });
 }
 app.get('/api/browser/status',(_req,res)=>res.set('Cache-Control','no-store').json(browser.status()));
 for(const operation of ['configure','open','inspect','action','close'])app.post('/api/browser/'+operation,async(req,res)=>{try{const result=await browser[operation](req.body);res.status(result.status||200).set('Cache-Control','no-store').json(result.body||result);}catch(error){res.status(400).json({error:String(error.message).slice(0,600)});}});
 return browser;
}
module.exports={createBrowser,register,launchBrowser,webUrl,binaries,observeDom,actDom};
