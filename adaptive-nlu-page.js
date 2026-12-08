'use strict';
// All inferred actions are previews. The registry validates again after approval;
// original permission tiers, action confirmations and stop epochs still apply.
window.AdaptiveNLU=(()=>{
 let state={enabled:true,history:false,thresholds:{}},pending=null,last=null,active=null,queue=Promise.resolve();
 const recent=[];
 const request=(path,body)=>fetch('/api/routing/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(path==='resolve'?45000:15000)}).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error||'Learning request failed');return j;});
 const send=(path,body)=>{queue=queue.catch(()=>{}).then(()=>request(path,body)).catch(()=>{});return queue;};
 async function refresh(){try{state=await request('status');const e=document.querySelector('#adaptiveEnabled'),h=document.querySelector('#adaptiveHistory');if(e)e.checked=state.enabled;if(h)h.checked=state.history;const status=document.querySelector('#adaptiveStatus');if(status)status.textContent=(state.index.ready?'Semantic index ready: '+state.index.count+' examples.':state.index.building?'Building semantic index: '+state.index.count+' examples.':state.index.error||'Semantic index has not been built.')+' Local history '+(state.history?'on':'off')+'; '+state.personalExamples+' confirmed personal examples.'+(state.weeklyReportReady?' Weekly review is ready.':'')+trainedStatus(state.trainedNLU);}catch{}}
 function trainedStatus(trained){
  switch(trained?.state){
   case 'installed': return ' Trained intent models installed.';
   case 'loading': return ' Loading trained intent models.';
   case 'ready': return ' Trained intent models ready ('+trained.models.map(name=>name.toUpperCase()).join(', ')+').';
   case 'unavailable': return ' Trained intent models temporarily unavailable.';
   default: return '';
  }
 }
 function begin(trace){if(!trace)return;trace.learningId||=crypto.randomUUID();active=trace;}
 function finish(trace){if(!trace)return;begin(trace);const item={id:trace.learningId,text:trace.said||'',intent:trace.intent||'CONVERSATION',confidence:trace.confidence||0,route:trace.decision?.route||trace.route||'',outcome:trace.learningOutcome||(/CONVERSATION|GREETING|PRESENCE/.test(trace.intent||'')?'answer':'unverified'),signals:trace.decision?.decisionSignals||{},at:Date.now()};
  if(state.history){send('record',item);for(const signal of trace.learningFeedback||[])send('feedback',{id:item.id,signal});trace.learningFeedback=[];if(last&&Date.now()-last.at<30000&&last.text!==item.text&&['failed','pending'].includes(last.outcome)){const a=new Set(last.text.toLowerCase().split(/\W+/).filter(x=>x.length>2)),b=item.text.toLowerCase().split(/\W+/).filter(x=>a.has(x));if(b.length>=2)send('feedback',{id:last.id,signal:'rephrase'});}recent.push(item);while(recent.length>20)recent.shift();last=item;}active=null;}
 function feedback(signal,text){if(!state.history)return;const item=text?[...recent].reverse().find(r=>r.text.toLowerCase()===String(text).toLowerCase()):[...recent].reverse().find(r=>!['UNDO','CONVERSATION','SHOW_TRACE'].includes(r.intent));if(item)send('feedback',{id:item.id,signal}).then(refresh);}
 function feedbackId(signal,id){if(state.history&&id)send('feedback',{id,signal}).then(refresh);}
 function approval(accepted,text){if(!state.history)return;const signal=accepted?'accepted':'declined';if(active){(active.learningFeedback||=[]).push(signal);}else feedback(signal,text);}
 function observe(trace,result,p){if(!trace||!result)return;begin(trace);trace.intent=p?.intent||trace.intent;trace.confidence=p?.confidence??trace.confidence;trace.learningOutcome=result.error?'failed':result.cancelled?'cancelled':result.confirm?'pending':result.verified===true||result.ok===true?'success':'unverified';}
 function forgetExample(text){send('teach',{text,forget:true}).then(refresh);}
 function teach(text,command){if(state.history)send('teach',{text,command,confirmed:true}).then(refresh);}
 function reviewPolicy(p,decision){const stats=state.thresholds?.[p.intent];if(stats){p.rawConfidence=p.confidence;p.calibratedConfidence=Math.min(p.confidence,stats.reliability??1);if(p.calibratedConfidence<stats.threshold)decision.needsReview=true;if(stats.reliability!==null&&stats.reliability!==undefined){decision.confidence=Math.min(decision.confidence,stats.reliability);decision.calibration={observed:stats.observed,labeled:stats.labeled,reliability:stats.reliability,threshold:stats.threshold};}}if(p.needsReview||p.ambiguous||decision.confidence<=.75)decision.needsReview=true;}
 function cancelPending(){const waiting=!!pending;pending=null;return waiting;}
 function isQuestion(text){
  return /^(?:what|why|when|where|who|which|how|is|are|do|does|did|can|could|would|should|explain|define|describe)\b/i.test(text) &&
   !/^(?:(?:can|could|would) you|can we|would you mind|is it possible to|do you mind)\b/i.test(text);
 }
 async function route(norm,p,trace){
  if(!state.enabled||p.fromPending||p._negated||p.intent==='NEGATED')return null;
  if(p.confidence>=(typeof NLU!=='undefined'?NLU.FAST_PATH_CONFIDENCE:.85)&&!p.ambiguous){pending=null;return null;}
  const epoch=store.get('jarvis.emergencyEpoch',0);
  if(pending&&(pending.expires<Date.now()||pending.epoch!==epoch))pending=null;
  if(/^(cancel|never mind|stop|no|nope)$/i.test(norm.text.trim())&&cancelPending())return {text:'Cancelled.',noPersona:true};
  const question=isQuestion(norm.text);
  const answer=()=>{if(trace)trace.answerRoute=true;return null;};
  const unavailable=()=>question?answer():{text:'The command router is unavailable. Please name the exact action and target.',error:'ROUTING_UNAVAILABLE',noPersona:true};
  const text=pending&&!question?pending.text+'\nClarification: '+norm.original:norm.original;
  let result;try{result=await request('resolve',{text,model:llmReady()?llm.model:false});}catch{return unavailable();}
  if(result.kind==='ask'&&result.proposal){result={...result,kind:'tool',step:result.proposal,needsClarification:true};}
  if(result.kind==='ask'){pending={text,goal:pending?.goal||norm.original,epoch,expires:Date.now()+10*60000};return {text:result.ask,noPersona:true,noLocalize:true};}
  if(result.kind==='candidates'&&result.semantic?.confident){pending={text,epoch,expires:Date.now()+10*60000};return {text:'This sounds like '+result.semantic.candidates[0].intent.toLowerCase().replace(/_/g,' ')+'. Please restate it with the target and required details; no action has run.',noPersona:true};}
  if(result.kind==='candidates'){
   const hint=result.trained?.candidates?.[0]?.intent;
   if(hint)pending=null;
   if(hint==='WEATHER')return {text:'Did you want the weather? Try “weather in” followed by your city.',noPersona:true};
   if(hint==='VOLUME_UP'||hint==='VOLUME_DOWN')return {text:'Did you mean the laptop volume? Try “turn the laptop volume '+(hint==='VOLUME_UP'?'up':'down')+'”.',noPersona:true};
  }
  if(result.kind==='unavailable')return unavailable();
  if(result.kind==='chat' || (question&&result.kind==='candidates'))return answer();
  if(result.kind==='plan'){
   const pendingGoal=pending?.goal||norm.original;
   pending=null;
   const safety=await getJSON('/safety/status');
   if(safety.stopped||safety.epoch!==result.epoch)return unavailable();
   if(trace)trace.route='structured router → planner';
   const output=await Agent.plan(result.text||text,0,{phrase:pendingGoal,epoch:result.epoch});
   if(output?.clarify)pending={text,goal:pendingGoal,epoch,expires:Date.now()+10*60000};
   if(output?.runStatus==='completed')ctx.lastCmd={text:pendingGoal,t:Date.now()};
   return output || {text:'I couldn’t build a workflow for that goal. Tell me the first action and its target.',noPersona:true};
  }
  if(result.kind!=='tool')return null;
  pending=null;const step=result.step,created=Date.now(),snapshot=JSON.stringify([step.tool,step.args]);let used=false;
  if(trace){trace.intent=step.intent;if(Number.isFinite(result.confidence))trace.confidence=result.confidence;trace.route=result.trained?'trained NLU → reviewed router':'semantic → structured router';trace.semantic=result.semantic;trace.trained=result.trained;}
  const id=trace?.learningId;const respond=out=>{if(state.history&&id){for(const signal of trace?.learningFeedback||[])send('feedback',{id,signal});if(trace)trace.learningFeedback=[];}const outcome=out?.runStatus||(out?.error?'failed':null);if(outcome&&state.history&&id){const item=recent.find(r=>r.id===id);if(item)item.outcome=['failed','partial'].includes(outcome)?'failed':outcome==='cancelled'?'cancelled':'unverified';send('feedback',{id,signal:'execution',outcome});}if(typeof jarvisSay==='function')jarvisSay(out);return out;};
  return {text:(result.needsClarification?'I’m not certain. Did you mean **':'I interpreted your request as **')+step.tool.replace(/_/g,' ')+'**.\n```json\n'+JSON.stringify(step.args,null,2)+'\n```\nReview this interpretation before it runs. Existing action permissions still apply.',noPersona:true,
   confirm:{yes:'REVIEWED — CONTINUE',no:'CANCEL',onConfirm:async()=>{try{
    if(used)return respond({text:'This interpretation has already been used.'});used=true;
    const safety=await getJSON('/safety/status');if(safety.stopped||safety.epoch!==result.epoch||Date.now()-created>120000)return respond({text:'This interpretation expired or was cancelled. Please ask again.',error:'STALE_ROUTING_PREVIEW'});
    const checked=await callTool('/agent/validate',{tool:step.tool,args:step.args});
    if(!checked.ok||JSON.stringify([checked.step.tool,checked.step.args])!==snapshot)return respond({text:'The tool or arguments changed. Please ask again.',error:'ROUTER_VALIDATION_CHANGED'});
    if(state.history&&id)send('feedback',{id,signal:'accepted'}).then(refresh);
    active=trace;let output;try{output=await Agent.execute({goal:norm.original,steps:[Agent.fromTool(checked.step)]},{source:'planner'});}finally{active=null;}if(output?.runStatus==='completed')ctx.lastCmd={text:norm.original,t:Date.now()};return respond(output);
   }catch{return respond({text:'I could not validate or complete this action. Please inspect the current state before trying again.',error:'ROUTER_EXECUTION_FAILED'});}},onCancel:()=>{used=true;if(state.history&&id)send('feedback',{id,signal:'declined'}).then(refresh);return respond({text:'Cancelled. Nothing was run.',noPersona:true});}}};
 }
 const panel=document.querySelector('#adaptiveUnderstanding');
 if(panel){panel.addEventListener('toggle',()=>{if(panel.open)void refresh();});document.querySelector('#adaptiveConfigure').onclick=()=>void(async()=>{try{const r=await request('configure',{enabled:document.querySelector('#adaptiveEnabled').checked,history:document.querySelector('#adaptiveHistory').checked});state=r;await refresh();}catch(e){document.querySelector('#adaptiveStatus').textContent=e.message;}})();
 document.querySelector('#adaptiveBuild').onclick=()=>void request('index',{}).then(refresh).catch(e=>document.querySelector('#adaptiveStatus').textContent=e.message);
 document.querySelector('#adaptiveReport').onclick=()=>void request('report').then(r=>document.querySelector('#adaptiveReportText').textContent=JSON.stringify(r,null,2));
 document.querySelector('#adaptiveClear').onclick=()=>void(async()=>{if(!confirm('Delete local learning events, confirmed semantic examples, vector cache and weekly report? Existing chat and exact TEACH aliases have separate storage.'))return;await request('clear',{});recent.length=0;last=null;pending=null;document.querySelector('#adaptiveReportText').textContent='';await refresh();})();}
 void refresh();
 return {begin,finish,feedback,feedbackId,approval,observe,teach,forgetExample,cancelPending,route,reviewPolicy,refresh,evidence:()=>state.thresholds||{},activeTurnId:()=>active?.learningId};
})();
