'use strict';
const a=require('./lib/assertions')('adaptive-routing-browser');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {startServer}=require('./lib/server'),{launchBrowser,binaries}=require('../managed-browser');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 if(!binaries().some(p=>fs.existsSync(p))){console.log('adaptive-routing-browser: skipped — Edge/Chrome unavailable');return;}
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-routing-browser-'));let server,browser;
 try{
  server=await startServer({env:{JARVIS_MARKS:"enabled"}});await server.post('/api/state',{set:{'jarvis.settings':{tts:false,sound:false,setupDone:true,online:false},'jarvis.migrated':true}});
  browser=await launchBrowser({root,headless:true});
  await browser.cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await browser.cdp.send('Page.navigate',{url:server.base+'/?skipboot'});
  const evaluate=async expression=>{const value=await browser.cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(value.exceptionDetails)throw Error(value.exceptionDetails.exception?.description||value.exceptionDetails.text);return value.result.value;};
  let ready=false;for(let i=0;i<300&&!ready;i++){
   await sleep(100);
   ready=await evaluate('document.readyState==="complete" && typeof AdaptiveNLU!=="undefined" && typeof ManagedBrowserPage!=="undefined" && typeof handleUser==="function" && typeof Agent!=="undefined" && typeof Agent.execute==="function" && typeof Agent.watchSingle==="function"').catch(()=>false);
  }
  const diagnostic=ready?'':await evaluate('JSON.stringify({url:location.href,ready:document.readyState,title:document.title,adaptive:typeof AdaptiveNLU,managedBrowser:typeof ManagedBrowserPage,chat:typeof handleUser,agent:typeof Agent,agentExecute:typeof Agent!=="undefined"?typeof Agent.execute:"unavailable",scripts:[...document.scripts].filter(script=>script.src.endsWith("/agent.js")).map(script=>script.src)})').catch(error=>error.message);
  a.equal(ready,true,'chat fixture failed to load: '+diagnostic);a.equal(await evaluate('typeof document.querySelector("#adaptiveConfigure").onclick'), 'function');
  const result=await evaluate(`(async()=>{
   const oldFetch=window.fetch,oldExecute=Agent.execute,oldDeliver=deliver;let proposals=0,executions=0,preview;
   const step={id:'step_1',tool:'create_folder',intent:'CREATE_FOLDER',args:{name:'DBMS'},tier:'safe',reason:''};
   try{
    window.fetch=async(url,options)=>String(url).endsWith('/api/routing/resolve')?(proposals++,new Response(JSON.stringify({kind:'ask',proposal:step,confidence:.7,needsReview:true,epoch:0,ask:'Did you mean create folder DBMS?'}),{status:200,headers:{'Content-Type':'application/json'}})):oldFetch(url,options);
    Agent.execute=async plan=>{executions++;return {text:'Fixture only: '+plan.steps[0].args.name,noPersona:true};};
    deliver=async(result,p)=>{if(result?.confirm&&result.confirm.yes==='REVIEWED — CONTINUE')preview=result;return oldDeliver(result,p);};
    await handleUser('I could use a fresh directory called DBMS','text');
    const before=executions,hasPreview=!!preview?.confirm;
    if(preview){await preview.confirm.onConfirm();await preview.confirm.onConfirm();}
    const after=executions;
    const stale=await AdaptiveNLU.route({original:'I could use a fresh directory called DBMS',text:'i could use a fresh directory called dbms'},{intent:'CONVERSATION',confidence:.5},{});
    await callTool('/safety/stop',{});await callTool('/safety/resume',{});if(stale?.confirm)await stale.confirm.onConfirm();
    return {proposals,before,after,hasPreview,afterStop:executions,rendered:document.body.textContent.includes('Review this interpretation')};
   }finally{window.fetch=oldFetch;Agent.execute=oldExecute;deliver=oldDeliver;}
  })()`);
  a.equal(result.hasPreview,true);a.equal(result.before,0,'main chat must preview before any inferred action');a.equal(result.after,1,'one approved interpretation executes once');a.equal(result.afterStop,1,'stop/resume invalidates the older model preview');a.equal(result.rendered,true);a.ok(result.proposals>=2);
  const answer = await evaluate(`(async()=>{
    const originalFetch=window.fetch, originalAnswer=askLLM, originalDeliver=deliver;
    let request, reply;
    try {
      window.fetch=(url,options)=>String(url).endsWith('/api/routing/resolve')
        ? Promise.reject(new Error('fixture router timeout')) : originalFetch(url,options);
      askLLM=async(text,options)=>{request={text,noTools:options.noTools};return {text:'Fixture answer about indexes.'};};
      deliver=async(result,p)=>{reply=result.text;return originalDeliver(result,p);};
      if (typeof llm !== 'undefined') { settings.llm=true;llm.online=true;llm.model ||= 'fixture'; }
      await handleUser('Why do databases use indexes?','text');
      const general=request;
      request=null;
      await handleUser('Can this laptop set the volume to 30?','text');
      const capability=request;
      request=null;
      await handleUser("How do I read what's on my screen with a screen reader?",'text');
      const screenHelp=request;
      request=null;
      settings.online=false;
      await handleUser('Who is the current prime minister of India?','text');
      return {general,capability,screenHelp,currentUsedModel:!!request,reply};
    } finally { window.fetch=originalFetch;askLLM=originalAnswer;deliver=originalDeliver; }
  })()`);
  a.equal(answer.general?.noTools,true,'a router timeout reaches the tool-free answer engine through chat');
  a.equal(answer.capability?.noTools,true,'a capability question with a numeric value does not become a device action');
  a.equal(answer.screenHelp?.noTools,true,'screen-reading help does not capture the screen');
  a.ok(!answer.currentUsedModel&&answer.reply?.includes('Online tools** is off'),'fresh question with online access off: '+JSON.stringify(answer));
  const cancellation = await evaluate(`(async()=>{
    const previous=ctx.focus.lastAction, count=timers.length, watcher=Agent.watchSingle;
    let receipts=0;
    Agent.watchSingle=(...args)=>{receipts++;return watcher(...args);};
    try {
      await handleUser("don't set a timer for 5 minutes",'text');
      await handleUser("Jarvis, please don't read what's on the screen",'voice');
      let approval=null;
      pendingApproval = value => { approval = value; };
      await handleUser("please don't read that window",'voice');
      return {sameAction:ctx.focus.lastAction===previous, sameTimers:timers.length===count, receipts, approval};
    } finally { Agent.watchSingle=watcher; }
  })()`);
  a.deepEqual(cancellation,{sameAction:true,sameTimers:true,receipts:0,approval:false},'negation leaves actions and receipts alone and rejects a pending approval');
  const form = await evaluate(`(async()=>{
    const oldCall=callTool, oldGet=getJSON, oldSay=jarvisSay, oldDeliver=deliver;
    const events=[];
    let open=false, resultMessage, applied=0;
    const find=(root,label)=>[...root.querySelectorAll('button')].find(button=>button.textContent===label);
    try {
      getJSON=async()=>({enabled:true,running:open});
      callTool=async (route,payload)=>{
        events.push(route);
        if(route==='/browser/inspect')return {url:'https://docs.google.com/forms/d/e/fixture/viewform',
          token:'fixture',controls:[{id:'c1',name:'What is 2 plus 2?',type:'input',inputType:'text',enabled:true,value:applied?'4':''},
            {id:'c2',name:'Submit',type:'button',inputType:'submit',enabled:true}]};
        if(route==='/browser/form-auto-fill'){
          if(payload.token!=='fixture')throw Error('Wrong page');
          applied++;
          return {verified:true,matched:1,total:1};
        }
        if(route==='/browser/form-submit')return {verified:true};
        return {error:'Unexpected action'};
      };
      jarvisSay=out=>{resultMessage=out.text;};
      const ask=await ManagedBrowserPage.command('there is google form tab complete that');
      open=true;
      const inspect=await ManagedBrowserPage.command('inspect the Google Form');
      const before=events.slice();
      let complete, intent;
      deliver=async (result, route)=>{complete=result;intent=route.intent;};
      await handleUser('complete the form in that tab','text');
      const requestedOpenTab=intent==='GOOGLE_FORM' && !!complete.extraNode.querySelector('input[type=url]');
      await handleUser('complete the Google Form','text');
      for(let i=0;i<100&&!complete.extraNode.textContent.includes('Filled and verified');i++)await new Promise(resolve=>setTimeout(resolve,10));
      const filledStatus=complete.extraNode.textContent;
      const beforeSubmit=events.slice();
      find(inspect.extraNode,'Fill remaining answers').click();
      const staleCardDidNothing=events.length===beforeSubmit.length;
      find(complete.extraNode,'Review submission').click();
      for(let i=0;i<100&&!resultMessage;i++)await new Promise(resolve=>setTimeout(resolve,10));
      const chatInputs=inspect.extraNode.querySelectorAll('textarea,input,select').length;
      return {link:!!ask.extraNode.querySelector('input[type=url]'),before,applied,chatInputs,filledStatus,beforeSubmit,events,status:resultMessage,intent,staleCardDidNothing,requestedOpenTab};
    }finally{callTool=oldCall;getJSON=oldGet;jarvisSay=oldSay;deliver=oldDeliver;}
  })()`);
  a.equal(form.link,true);
  a.deepEqual(form.before,['/browser/inspect']);
  a.equal(form.applied,1);
  a.equal(form.chatInputs,0);
  a.equal(form.intent,'GOOGLE_FORM');
  a.equal(form.requestedOpenTab,true,'an open-tab request gives connection guidance instead of filling the isolated browser');
  a.equal(form.staleCardDidNothing,true);
  a.match(form.filledStatus,/Filled and verified 1 answer in the Google Forms tab/);
  a.deepEqual(form.beforeSubmit,['/browser/inspect','/browser/inspect','/browser/inspect','/browser/form-auto-fill']);
  a.deepEqual(form.events.slice(-2),['/browser/inspect','/browser/form-submit']);
  a.match(form.status,/confirmed that your response was submitted/);
  const correction = await evaluate(`(async()=>{
    const originalDeliver=deliver, originalSay=jarvisSay, originalCall=callTool;
    let preview, remember;
    const calls=[];
    try {
      deliver=async(result,p)=>{if(result.confirm?.yes==='USE CORRECTION')preview=result.confirm;return originalDeliver(result,p);};
      jarvisSay=out=>{if(out.confirm?.yes==='REMEMBER')remember=out.confirm;return originalSay(out);};
      callTool=async(url,body)=>{
        if(url==='/tool/openUrl'||url==='/tool/openApplication'){calls.push([url,body.url||body.app]);return {success:true};}
        if(url==='/tool/runningApps')return {running:[]};
        return originalCall(url,body);
      };
      ctx.lastCmd={text:'open whatsapp',t:Date.now()};
      await handleUser('wrong, I am saying WhatsApp Web not WhatsApp','text');
      const before=calls.length;
      await preview?.onConfirm();
      await remember?.onConfirm();
      await handleUser('bring up whatsapp','text');
      await handleUser('open whatsapp desktop','text');
      return {before,calls};
    }finally{deliver=originalDeliver;jarvisSay=originalSay;callTool=originalCall;}
  })()`);
  a.equal(correction.before,0,'the correction needs review before opening the destination');
  a.equal(correction.calls.filter(([url,target])=>url==='/tool/openUrl'&&target==='https://web.whatsapp.com').length,2);
  a.ok(correction.calls.some(([url,target])=>url==='/tool/openApplication'&&target==='whatsapp'),'desktop overrides the learned browser target');
  const calendar = await evaluate(`(async()=>{
    const originalGet=getJSON, originalDeliver=deliver;
    const replies=[];
    let unavailable=true;
    try {
      getJSON=async url=>url.startsWith('/calendar/events?')
        ? unavailable ? {error:'Connect an HTTPS calendar feed in Settings first.'}
          : {events:[{title:'Fixture lab',start:Date.now()}]}
        : originalGet(url);
      deliver=async(result,p)=>{replies.push(result.text);return originalDeliver(result,p);};
      await handleUser('What is on my calendar today?','text');
      unavailable=false;
      await handleUser('What is on my calendar today?','text');
      return replies;
    }finally{getJSON=originalGet;deliver=originalDeliver;}
  })()`);
  a.ok(calendar[0]?.includes('Connect an HTTPS calendar feed'),'an unavailable personal source does not produce a guessed schedule');
  a.ok(calendar[1]?.includes('Fixture lab'),'calendar questions use the connected read-only feed');
  let persisted=false;
  for(let i=0;i<40&&!persisted;i++){
    await sleep(100);
    persisted=await evaluate('fetch("/api/state.js",{cache:"no-store"}).then(r=>r.text()).then(body=>body.includes("jarvis.aliases")&&body.includes("default:whatsapp"))').catch(()=>false);
  }
  a.equal(persisted,true,'the server received the saved correction');
  await browser.cdp.send('Page.reload');
  let restored=false;
  for(let i=0;i<150&&!restored;i++){
    await sleep(100);
    restored=await evaluate('typeof Agent!=="undefined" && Agent.aliasMatch("bring up whatsapp")?.command.toLowerCase()==="open whatsapp web"').catch(()=>false);
  }
  a.equal(restored,true,'the scoped correction survives reload');
  a.equal(await evaluate(`(async()=>{
    await handleUser('forget command "open whatsapp"','text');
    return Agent.aliasMatch('bring up whatsapp')===null;
  })()`),true,'forget removes the scoped correction after reload');
  for (const [name, content] of [['physics-one.md','Force equals mass times acceleration.'], ['physics-two.md','Momentum equals mass times velocity.']]) {
    await server.post('/api/tool/writeFile', { name, content });
  }
  const notes = await evaluate(`(async()=>{
    const originalCall=callTool, originalAnswer=askLLM, originalDeliver=deliver;
    const calls=[], replies=[];
    try {
      callTool=async(url,body)=>{
        calls.push({url,body});
        if (/open(?:File|Folder|Url|Application|InEditor)$/.test(url)) return {success:true};
        return originalCall(url,body);
      };
      askLLM=async(text,options)=>({text:options.noTools?'Instructions for opening notes.':'Unexpected action mode.'});
      deliver=async(result,p)=>{replies.push(result.text);return originalDeliver(result,p);};
      await handleUser('could you pull up my physics notes','text');
      const choices=[...ctx.focus.results], before=calls.length;
      await handleUser('use the second one','voice');
      const selected=ctx.lastFile, after=calls.length;
      await handleUser('How do I open my notes?','text');
      const afterHowTo = calls.length, howTo = replies.at(-1);
      await handleUser('do not open my physics notes','voice');
      await handleUser('could you pull up my physics notes and explain inertia?','text');
      const mixed = replies.at(-1);
      return {choices,selected,calls,before,after,replies,mixed,howTo,afterHowTo};
    } finally {callTool=originalCall;askLLM=originalAnswer;deliver=originalDeliver;}
  })()`);
  a.ok(notes.calls.slice(0,notes.before).some(c=>c.url==='/tool/searchFiles' && c.body.query==='physics'), JSON.stringify(notes));
  a.ok(notes.replies[0]?.includes('physics-one.md') && notes.replies[0]?.includes('physics-two.md'));
  a.equal(notes.choices.length,2);
  a.equal(notes.selected,notes.choices[1]);
  a.equal(notes.calls.slice(notes.before,notes.after).find(c=>c.url==='/tool/openFile')?.body.name,notes.choices[1]);
  a.equal(notes.calls.filter(c=>/open(?:File|Folder|Url|Application|InEditor)$/.test(c.url)).length,1);
  a.match(notes.howTo,/find my physics notes/i);
  a.match(notes.mixed,/command and the question separately/i);
  a.ok(!notes.calls.slice(notes.afterHowTo).some(c=>c.url==='/tool/searchFiles'));
  const workflow = await evaluate(`(async()=>{
    const origFetch = window.fetch, origDeliver = deliver;
    const replies = []; let failOnce = true, written = 0, opened;
    try {
      window.fetch = async (url, options) => {
        if (String(url).endsWith('/tool/writeFile')) written++;
        if (String(url).endsWith('/tool/openFile')) {
          opened = JSON.parse(options.body);
          return Response.json({ success:true });
        }
        const response = await origFetch(url, options);
        if (String(url).endsWith('/study/reminder') && failOnce) {
          failOnce = false; throw Error('lost reply');
        }
        return response;
      };
      deliver = async (r,p) => { replies.push(r.text); return origDeliver(r,p); };
      await handleUser('Hey Jarvis, find my physics notes, make a revision sheet, and remind me tomorrow at 7pm','wake');
      await handleUser('use the second one','text');
      await handleUser('try again','text');
      await handleUser('move that reminder to 8','voice');
      await handleUser('open it','text');
      return { replies, written, opened, task:JSON.parse(sessionStorage.getItem('jarvis.revisionTask')) };
    } finally { window.fetch = origFetch; deliver = origDeliver; }
  })()`);
  a.match(workflow.replies[0], /Which notes/, JSON.stringify(workflow));
  a.match(workflow.replies[1], /Saved.*try again/i);
  a.equal(workflow.written, 1);
  a.equal(workflow.opened.name, workflow.task.file);
  a.equal(workflow.opened.exactKind, 'file');
  const sheet = fs.readFileSync(workflow.task.file,'utf8');
  a.ok(sheet.includes(fs.readFileSync(workflow.task.source,'utf8')) && sheet.includes('Recall practice'));
  const state = JSON.parse(fs.readFileSync(path.join(server.sandbox,'.jarvis-state.json'),'utf8'));
  const events = state['jarvis.reminders'].filter(r => r.id === workflow.task.id);
  a.equal(events.length,1);
  a.equal(new Date(events[0].at).getHours(),20);
  const openCalls = notes.calls.filter(c => /open(?:File|Folder|Url|Application|InEditor)$/.test(c.url));
  const outcomes = {
    wrongActions: openCalls.filter(c => c.url !== '/tool/openFile' || c.body.name !== notes.choices[1]).length,
    clarificationRequests: Number(/Which one should I open/.test(notes.replies[0])) + Number(/Which notes/.test(workflow.replies[0])),
    completedTasks: Number(notes.selected === notes.choices[1] && openCalls.length === 1) +
      Number(workflow.written === 1 && events.length === 1 && sheet.includes('Recall practice'))
  };
  a.deepEqual(outcomes, { wrongActions: 0, clarificationRequests: 2, completedTasks: 2 });
  console.log('Notes and study chat outcomes: ' + JSON.stringify(outcomes));
  const handoff = await evaluate(`(async()=>{
    const original = window.fetch;
    const launches = [];
    try {
      window.fetch = async (url, options) => {
        if (String(url).endsWith('/tool/openFile')) {
          launches.push(JSON.parse(options.body));
          return Response.json({success:true});
        }
        return original(url, options);
      };
      await handleUser('Pull up my physics notes and make a revision sheet and remind me tomorrow at 7pm', 'text');
      await handleUser('use the first one', 'voice');
      const task = JSON.parse(sessionStorage.getItem('jarvis.revisionTask'));
      const findButton = label => [...document.querySelectorAll('.confirmRow button')].reverse().find(button => button.textContent === label);
      for (let i=0; i<100 && !findButton('Edit revision sheet'); i++) await new Promise(r=>setTimeout(r,50));
      const edit = findButton('Edit revision sheet');
      if (!edit) throw Error('No edit button. Task: ' + JSON.stringify(task) + ' Replies: ' + document.body.textContent.slice(-1000));
      edit.click();
      return { task, launches, visible: !!findButton('Continue from here') };
    } finally { window.fetch = original; }
  })()`);
  a.equal(handoff.task.paused, true);
  a.equal(handoff.visible, true);
  a.deepEqual(handoff.launches.map(item=>item.name), [handoff.task.source, handoff.task.file]);
  const activity = await evaluate(`(async()=>{
    const original = deliver;
    const results = [];
    try {
      deliver = async (result, parsed) => { results.push(result); return original(result, parsed); };
      await handleUser('Log forty minutes on physics practice','voice');
      await handleUser('How much time did I spend on physics this week?','text');
      await handleUser('Edit activity 1 to 35 minutes on Physics exercises','text');
      const oldGet = getJSON;
      try {
        getJSON = async url => {
          if (url === '/calendar/status') return {configured:true};
          if (url.startsWith('/calendar/events')) return {incomplete:true,events:[]};
          return oldGet(url);
        };
        const brief = await briefingSuggestion();
        const count = reminders.length;
        const remind = brief.actions.find(a => a.label === 'Remind me in 30 min');
        await remind.fn();
        await remind.fn();
        return { replies:results.map(r=>r.text), card:brief.card, labels:brief.actions.map(a=>a.label),
          reminder: reminders.at(-1)?.text, added: reminders.length - count };
      } finally {getJSON = oldGet;}
    } finally {deliver = original;}
  })()`);
  a.match(activity.replies[0], /Logged 40 minutes/);
  a.match(activity.replies[1], /40 minutes logged this week/);
  a.match(activity.replies[2], /Updated to 35 minutes/);
  a.equal(activity.card[0][1], 'physics revision sheet');
  a.match(activity.card[1][1], /Calendar availability could not be checked/);
  a.deepEqual(activity.labels, ['Open paused revision task', 'Remind me in 30 min']);
  a.equal(activity.added, 1);
  a.equal(activity.reminder, 'Work on physics revision sheet');
  const handoffEdit = '# My physics focus\n\nStart with forces.\n';
  fs.writeFileSync(handoff.task.file,handoffEdit);
  const continued = await evaluate(`(async()=>{
    const button = [...document.querySelectorAll('.confirmRow button')].reverse().find(row => row.textContent === 'Continue from here');
    button.click();
    let task;
    for(let i=0;i<100;i++){
      task=JSON.parse(sessionStorage.getItem('jarvis.revisionTask'));
      if(task?.reminded) break;
      await new Promise(r=>setTimeout(r,50));
    }
    return task;
  })()`);
  a.equal(continued.edited,true);
  a.equal(continued.reminded,true);
  a.equal(fs.readFileSync(handoff.task.file,'utf8'),handoffEdit);
  await browser.cdp.send('Page.navigate',{url:server.base+'/marks.html?profile=mark-22'});
  let marksReady=false;
  for(let i=0;i<100&&!marksReady;i++){
    await sleep(100);
    marksReady=await evaluate('document.querySelector("#profile")?.value === "mark-22"').catch(()=>false);
  }
  a.equal(marksReady,true,'released profiles load in the Marks workspace');
  a.deepEqual(await evaluate('Array.from(document.querySelectorAll("#profile option"), option=>option.value)'),
    ['standard','mark-17','mark-22'],'preview profiles are excluded from the enabled profile picker');
  await evaluate(`(() => {
    const workspace=document.querySelector('#workspace');
    workspace.querySelector('textarea').value='calculate 24 * (8 - 3)';
    workspace.querySelector('form').requestSubmit();
  })()`);
  let hotrodAnswered=false;
  for(let i=0;i<100&&!hotrodAnswered;i++){
    await sleep(100);
    hotrodAnswered=await evaluate('document.querySelector("#results")?.textContent.includes("= 120")').catch(()=>false);
  }
  a.equal(hotrodAnswered,true,'Mark 22 completes arithmetic from its workspace');
  a.report();
 }finally{
  // Let Chromium close its debugging connection and profile before the process fallback.
  if(browser) {
   await browser.cdp.send('Browser.close').catch(()=>{});
   browser.close();
  }
  await server?.stop();
  for(let i=0;i<5;i++){try{fs.rmSync(root,{recursive:true,force:true});break;}catch{await sleep(200);}}
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
