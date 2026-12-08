'use strict';
(()=>{
 const status=$('#managedBrowserStatus'),host=$('#managedBrowserControls');let snapshot=null,busy=false;
 async function run(fn){if(busy)return;busy=true;try{await fn();}catch(error){status.textContent=error.message;}finally{busy=false;}}
 async function refresh(){const result=await getJSON('/browser/status');$('#managedBrowserEnabled').checked=result.enabled===true;status.textContent=result.error||(result.running?'Isolated browser is running.':'Isolated browser is closed.');}
 async function act(control,action,value,expected){if(!snapshot)throw Error('Inspect the page first.');const selected=snapshot;switchTab('chat');const result=await callTool('/browser/action',{token:selected.token,controlId:control.id,action,value,expected});if(!result.cancelled){snapshot=null;host.replaceChildren();}status.textContent=result.error||(result.cancelled?'Cancelled.':result.verified?'Result verified.':'Action accepted; inspect the page to verify its effect.');jarvisSay({text:status.textContent,noPersona:true,noTTS:true});}
 function render(){host.replaceChildren();for(const c of snapshot.controls){const row=document.createElement('article'),label=document.createElement('strong');label.textContent=c.id+' · '+(c.name||'(unnamed)')+' · '+c.type;row.append(label);if(!c.enabled){host.append(row);continue;}
  const expected=document.createElement('input');expected.placeholder='Expected new page text after action (optional)';expected.setAttribute('aria-label','Expected result for '+c.id);row.append(expected);
  const direction=document.createElement('select');direction.setAttribute('aria-label','Scroll direction for '+c.id);
  for(const [value,text]of [['','Into view'],['up','Up'],['down','Down'],['left','Left'],['right','Right']]){const option=document.createElement('option');option.value=value;option.textContent=text;direction.append(option);}row.append(direction);
  for(const action of ['click','scroll','focus']){const button=document.createElement('button');button.type='button';button.className='btn';button.textContent='Review '+action;button.onclick=()=>void run(()=>act(c,action,action==='scroll'?direction.value:'',expected.value));row.append(button);}
  if(c.type==='input'||c.type==='textarea'){const value=document.createElement('textarea');value.maxLength=2000;value.setAttribute('aria-label','Text for '+c.id);const button=document.createElement('button');button.type='button';button.className='btn';button.textContent='Review fill';button.onclick=()=>void run(()=>act(c,'fill',value.value,expected.value));row.append(value,button);}
  if(c.options){const select=document.createElement('select');select.setAttribute('aria-label','Option for '+c.id);for(const option of c.options)select.add(new Option(option.label,option.value));const button=document.createElement('button');button.type='button';button.className='btn';button.textContent='Review selection';button.onclick=()=>void run(()=>act(c,'select',select.value,expected.value));row.append(select,button);}
  host.append(row);
 }}

 function googleFormUrl(value) {
  try {
   const url=new URL(value);
   if(url.protocol!=='https:'||url.username||url.password||url.port||url.href.length>2000)return null;
   if(url.hostname==='forms.gle'&&/^\/[\w-]+\/?$/.test(url.pathname))return url;
   return url.hostname==='docs.google.com'&&/^\/forms\/(?:u\/\d+\/)?d\/(?:e\/)?[\w-]+\/viewform\/?$/.test(url.pathname)?url:null;
  } catch { return null; }
 }
 function formButton(label, fn) {
  const button=document.createElement('button');
  button.type='button';button.className='btn';button.textContent=label;
  button.onclick=()=>void fn();
  return button;
 }
 let continueSubmission, formSession = 0;
 function tabRequest(request) {
  if (typeof window.postMessage !== 'function' || !['http://localhost:3002','http://127.0.0.1:3002'].includes(window.location.origin))
   return Promise.resolve(null);
  return new Promise(resolve => {
   const id=crypto.randomUUID(), origin=window.location.origin;
   const finish=result=>{clearTimeout(timer);window.removeEventListener('message',receive);resolve(result);};
   const receive=event=>{
    if(event.source===window&&event.origin===origin&&event.data?.channel==='jarvis-form-response'&&event.data.id===id)finish(event.data.result);
   };
   const timer=setTimeout(()=>finish(request.op==='inspect' ? null : {error:'The browser did not respond. Check the selected tab.'}),request.op==='inspect'?2500:12000);
   window.addEventListener('message',receive);
   window.postMessage({channel:'jarvis-form-request',id,request},origin);
  });
 }
 async function inspectGoogleForm() {
  const page=await callTool('/browser/inspect',{});
  if(page.error)return {error:page.error};
  if(!googleFormUrl(page.url)||new URL(page.url).hostname!=='docs.google.com')return null;
  return page;
 }
 async function readGoogleForm({ autoFill=false, selectedTab=null, session=formSession }={}) {
  const page=selectedTab||await inspectGoogleForm();
  const inspect=selectedTab ? ()=>tabRequest({op:'inspect',key:page.key}) : inspectGoogleForm;
  if(!page)return null;
  if(page.error)return {text:page.error};
  if(page.handoff)return {text:'Finish sign-in or verification in the Google Forms tab, then say “complete the Google Form”.'};
  const extraNode=document.createElement('div');
  const feedback=document.createElement('p');
  feedback.setAttribute('role','status');
  let working=false, active=true;
  const epoch=store.get('jarvis.emergencyEpoch',-1);
  const isCurrent=()=>active && session===formSession && epoch===store.get('jarvis.emergencyEpoch',-1);
  const sameForm=latest=>latest && !latest.error && latest.url===page.url && !latest.handoff &&
   (!selectedTab || latest.documentId===page.documentId);
  async function fillAnswers() {
   if(!isCurrent()||working||pendingApproval){toast(working ? 'Wait for JARVIS to finish filling the form.' : 'Use the controls on the latest form reply.');return;}
    if(store.get('jarvis.emergencyStopped',false)){feedback.textContent='Emergency stop is active.';return;}
   working=true;
   feedback.textContent='Reading questions and filling answers in Google Forms…';
   try {
    const latest=await inspect();
    if(!isCurrent()||!sameForm(latest)){
     feedback.textContent=latest?.error || 'The form changed. Say “complete the Google Form” to read the current page.';
     return;
    }
    let result;
    if(selectedTab){
     const observed=latest.controls.map(({value,...control})=>({...control, ...(value && {value:'filled'})}));
     const drafted=await callTool('/browser/tab-form-draft',{controls:observed});
     if(drafted.error){feedback.textContent=drafted.error;return;}
     if(!isCurrent()||store.get('jarvis.emergencyStopped',false)){feedback.textContent='The form request was cancelled.';return;}
     result=await tabRequest({op:'fill',key:page.key,token:latest.token,drafts:drafted.drafts});
    }else result=await callTool('/browser/form-auto-fill',{token:latest.token});
    if(result.error){feedback.textContent=result.error;return;}
    feedback.textContent=result.matched?
     'Filled and verified '+result.matched+' '+(result.matched===1?'answer':'answers')+' in the Google Forms tab. Review the form there and complete any blanks.':
     'No additional answers were verified. Check the Google Forms tab for unanswered questions.';
    if(result.total>result.matched)feedback.textContent+=' Some answers could not be verified.';
   }catch{feedback.textContent='I couldn’t verify the fill. Check the Google Forms tab before trying again.';}
   finally{working=false;}
  }
  async function reviewSubmission() {
   if(!isCurrent()||working||pendingApproval)return;
   if(store.get('jarvis.emergencyStopped',false)){feedback.textContent='Emergency stop is active.';return;}
   working=true;
   try {
    const latest=await inspect();
    if(!isCurrent()||!sameForm(latest)){
     feedback.textContent=latest?.error || 'The form changed. Inspect the current form before submitting.';
     return;
    }
    const submit = latest.controls.some(c=>c.enabled &&
     (c.inputType==='submit'||(c.type==='button'||c.role==='button')&&/^submit$/i.test(c.name)));
    if(!submit){
     feedback.textContent='Open the last section of the form, then ask me to submit.';
     return;
    }
    let result;
    if(selectedTab){
     const approved=await askApproval('submit the reviewed Google Form',[latest.title || 'Google Form', latest.url],'browser');
     if(!approved||!isCurrent()||store.get('jarvis.emergencyStopped',false))return;
     result=await tabRequest({op:'submit',key:page.key,token:latest.token});
     for(let i=0;i<16;i++){
      if(!isCurrent()||store.get('jarvis.emergencyStopped',false))break;
      await new Promise(resolve=>setTimeout(resolve,300));
      const receipt=await tabRequest({op:'receipt',key:page.key});
      if(receipt?.error)break;
      if(receipt?.verified||receipt?.needsAnswers){result=receipt;break;}
     }
    }else result=await callTool('/browser/form-submit',{token:latest.token});
    if(result.cancelled)return;
    if(result.needsAnswers){
     feedback.textContent='The form still has required or invalid answers. Correct them in Google Forms before submitting again.';
     return;
    }
    active=false;
    if(continueSubmission===reviewSubmission)continueSubmission=null;
    extraNode.replaceChildren();
    jarvisSay({text:result.error||(result.verified?'Google Forms confirmed that your response was submitted.':
     'JARVIS attempted submission. Check Google Forms for confirmation before trying again.'),noPersona:true,noTTS:true});
   }catch{feedback.textContent='Submission could not be verified. Check the Google Forms tab before trying again.';}
   finally{working=false;}
  }
  continueSubmission=reviewSubmission;
  extraNode.append(formButton('Fill remaining answers',fillAnswers));
  if(page.controls.some(c=>c.enabled&&(c.inputType==='submit'||(c.type==='button'||c.role==='button')&&/^submit$/i.test(c.name))))
   extraNode.append(formButton('Review submission',reviewSubmission));
  extraNode.append(feedback);
  if(autoFill)void fillAnswers();
  return {text:'Google Form: **'+(page.title || 'Untitled form')+'**. Review the answers in its tab and complete any blanks before submitting.',extraNode};
 }
 function linkRequest(knownLink, reason='') {
  const session=formSession, epoch=store.get('jarvis.emergencyEpoch',-1);
  const isCurrent=()=>session===formSession && epoch===store.get('jarvis.emergencyEpoch',-1);
  const extraNode=document.createElement('div'),field=document.createElement('input');
  field.type='url';field.placeholder='https://forms.gle/…';field.setAttribute('aria-label','Google Form link');
  if(knownLink)field.value=knownLink;
  let opening=false;
  extraNode.append(field,formButton('Review opening Google Form',async()=>{
   if(opening)return;
   if(!isCurrent()){toast('Use the controls on the latest form reply.');return;}
   const url=googleFormUrl(field.value.trim());
   if(!url){toast('Paste the respondent link from Google Forms.',true);return;}
   if(store.get('jarvis.emergencyStopped',false)){toast('Emergency stop is active.',true);return;}
   opening=true;
   try{
    const browser=await getJSON('/browser/status');
    if(browser.error){jarvisSay({text:browser.error,noPersona:true});return;}
    if(!browser.enabled){
     const enabled=await callTool('/browser/configure',{enabled:true});
     if(!enabled.enabled){if(enabled.error)jarvisSay({text:enabled.error,noPersona:true});return;}
    }
    if(!isCurrent())return;
    const opened=await callTool('/browser/open',{url:url.href});
    if(opened.cancelled)return;
    if(opened.error){jarvisSay({text:opened.error,noPersona:true});return;}
    if(!isCurrent())return;
    const form=await readGoogleForm({autoFill:true,session});
    jarvisSay({...form,text:form?.text||'The page did not open a respondent form. Check it in the isolated browser.',noPersona:true,noTTS:true});
   } finally { opening=false; }
  }));
  return {text:(reason?reason+' ':'')+'Paste the Google Form link from your browser tab. I can open it in a separate browser and fill answers directly in that browser tab.',extraNode};
 }
 async function command(raw) {
  const normalized=raw.trim().replace(/^(?:hey\s+)?(?:jarvis|friday)[,\s]+/i,'');
  const match=NLU.matchGoogleForm(normalized);
  if (/^(?:please )?(?:now )?submit (?:it|that|(?:the |this )?(?:google )?form)[.!]?$/i.test(normalized) && continueSubmission) {
   await continueSubmission();
   return {silent:true};
  }
  if(!match)return null;
  const session=++formSession;
  continueSubmission=null;
  if(match[1])return linkRequest(match[1].replace(/[.!]+$/,''));
  const selectedTab=await tabRequest({op:'inspect'});
  if(selectedTab?.error)return {text:selectedTab.error};
  if(selectedTab?.key)return readGoogleForm({selectedTab,session,autoFill:!/^\s*(?:(?:please|can you|could you)\s+)?(?:inspect|read)\b/i.test(normalized)});
  if (selectedTab?.needsSelection || /\b(?:tab|open|this google form)\b/i.test(normalized))
   return linkRequest('','Select the open form using the JARVIS Google Forms extension, then ask again.');
  const browser=await getJSON('/browser/status');
  if(browser.enabled&&browser.running) {
   const form=await readGoogleForm({autoFill:!/^\s*(?:(?:please|can you|could you)\s+)?(?:inspect|read)\b/i.test(normalized)});
   if(form?.extraNode||form?.text?.includes('sign-in'))return form;
  }
  return linkRequest('','To use the tab you already have open, click the JARVIS Google Forms extension on that tab and ask again.');
 }
 window.ManagedBrowserPage={command};
 $('#managedBrowserPanel').addEventListener('toggle',()=>{if($('#managedBrowserPanel').open)void run(refresh);});
 $('#managedBrowserEnabled').onchange=()=>void run(async()=>{switchTab('chat');const result=await callTool('/browser/configure',{enabled:$('#managedBrowserEnabled').checked});if(result.error)throw Error(result.error);await refresh();});
 $('#managedBrowserOpen').onsubmit=event=>{event.preventDefault();void run(async()=>{switchTab('chat');const result=await callTool('/browser/open',{url:$('#managedBrowserUrl').value});status.textContent=result.error||(result.cancelled?'Cancelled.':'Page opened; read its controls before acting.');});};
 $('#managedBrowserInspect').onclick=()=>void run(async()=>{const result=await callTool('/browser/inspect',{});if(result.error)throw Error(result.error);snapshot=result;$('#managedBrowserText').textContent=result.text;status.textContent=(result.handoff?'Manual login or verification required. ':'')+result.controls.length+' controls; '+result.frames+' iframe(s). Frame contents are not inspected.';render();});
 $('#managedBrowserClose').onclick=()=>void run(async()=>{const result=await callTool('/browser/close',{});snapshot=null;host.replaceChildren();if(result.error)throw Error(result.error);await refresh();});
})();
