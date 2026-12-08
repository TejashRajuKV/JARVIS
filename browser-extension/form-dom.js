'use strict';
function observeDom(token) {
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';};
 const label=e=>{
  const references=(e.getAttribute('aria-labelledby')||'').split(/\s+/).filter(Boolean)
   .map(id=>document.getElementById(id)?.textContent||'').join(' ').trim();
  return (references||e.getAttribute('aria-label')||[...(e.labels||[])].map(l=>{const copy=l.cloneNode(true);copy.querySelectorAll('input,textarea,select,button').forEach(n=>n.remove());return copy.textContent;}).join(' ')||e.innerText||e.getAttribute('title')||e.getAttribute('placeholder')||'').replace(/\s+/g,' ').trim().slice(0,200);
 };
 const sensitive=e=>e.type==='password'||/password|one-time-code|cc-number|cc-csc/i.test(e.autocomplete||'');
 const nodes=[...document.querySelectorAll('button,input,textarea,select,a[href],[role="button"],[role="checkbox"],[role="radio"],[role="tab"],[contenteditable="true"]')].filter(e=>visible(e)&&!sensitive(e)).slice(0,200);
 const group=e=>{const parent=e.parentElement?.closest('[role="radiogroup"],[role="group"],[role="listitem"]');return parent?label(parent):'';};
 const items=[...document.querySelectorAll('[role="listitem"],fieldset,[role="radiogroup"]')];
 const questionFor=e=>{
  const item=e.closest('[role="listitem"],fieldset')||e.closest('[role="radiogroup"]');
  if(!item)return {};
  const heading=item.querySelector('[role="heading"],legend');
  return {questionId:'question-'+items.indexOf(item),question:heading?label(heading):group(e)};
 };
 const controls=nodes.map((e,i)=>({id:'control-'+(i+1),name:label(e),group:group(e),...questionFor(e),type:e.tagName.toLowerCase(),role:e.getAttribute('role')||'',inputType:e.type||'',enabled:!e.disabled&&e.getAttribute('aria-disabled')!=='true',checked:e.checked??e.getAttribute('aria-checked'),value:['INPUT','TEXTAREA','SELECT'].includes(e.tagName)?String(e.value).slice(0,2000):undefined,options:e.tagName==='SELECT'?[...e.options].slice(0,100).map(o=>({value:o.value,label:o.label})):undefined}));
 const text=(document.body?.innerText||'').slice(0,20000);
 globalThis.__jarvisObserved={token,nodes,controls,text,label,group,url:location.href,scrollX,scrollY,values:nodes.map(e=>({value:e.value,checked:e.checked??e.getAttribute('aria-checked')}))};
 return {token,url:location.href,title:document.title,text,controls,ready:document.readyState,
  handoff:/captcha|verify you are human|two.factor|sign in to continue/i.test(text)||!!document.querySelector('input[type="password"],input[autocomplete="cc-number"],input[autocomplete="one-time-code"]'),frames:document.querySelectorAll('iframe').length};
}
async function actDom(request) {
 const snapshot=globalThis.__jarvisObserved;if(!snapshot||snapshot.token!==request.token)throw Error('Inspection expired. Inspect again.');
 if(location.href!==snapshot.url||(document.body?.innerText||'').slice(0,20000)!==snapshot.text)throw Error('Page content changed. Inspect and approve again.');
 if(snapshot.nodes.some((e,i)=>!e.isConnected||e.value!==snapshot.values[i].value||(e.checked??e.getAttribute('aria-checked'))!==snapshot.values[i].checked))throw Error('Form values changed. Inspect and approve again.');
 function target(id) {
  const index=snapshot.controls.findIndex(c=>c.id===id),element=snapshot.nodes[index],control=snapshot.controls[index];
 if(!element||!element.isConnected||element.disabled||element.getAttribute('aria-disabled')==='true'||element.type==='password')throw Error('The selected control is unavailable.');
 const rect=element.getBoundingClientRect();if(!rect.width||!rect.height)throw Error('The selected control is hidden.');
 const name=snapshot.label(element);
 if(name!==control.name||snapshot.group(element)!==control.group)throw Error('The control label changed. Inspect again.');
  return {element,control,name};
 }
 function writeText(element,value) {
  const setter=Object.getOwnPropertyDescriptor(element.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set;
  setter.call(element,value);
  element.dispatchEvent(new Event('input',{bubbles:true}));
  element.dispatchEvent(new Event('change',{bubbles:true}));
 }
 const checked=element=>element.checked===true||element.getAttribute('aria-checked')==='true';
 if(request.action==='form-fill') {
  const changes=request.changes.map(change=>({...target(change.id),...change}));
  const allowed=changes.every(({element,control,kind,value})=>{
   if(kind==='option')return ['radio','checkbox'].includes(control.role||control.inputType);
   if(kind==='select')return element.tagName==='SELECT'&&[...element.options].some(option=>option.value===value&&!option.disabled);
   return element.tagName==='TEXTAREA'||element.tagName==='INPUT'&&['text','email','tel','url','number'].includes(element.type);
  });
  if(!allowed)throw Error('A question or option changed. Read the form again.');
  globalThis.__jarvisObserved=null;
  for(const {element,kind,value} of changes){
   if(!element.isConnected||element.disabled||element.getAttribute('aria-disabled')==='true')break;
   if(kind==='option'){if(!checked(element))element.click();}
   else if(kind==='select'){element.value=value;element.dispatchEvent(new Event('change',{bubbles:true}));}
   else writeText(element,value);
  }
  await new Promise(resolve=>setTimeout(resolve,150));
  const matched=changes.filter(({element,kind,value})=>element.isConnected&&(kind==='option'?checked(element):element.value===value)).length;
  return {verified:matched===changes.length,matched,total:changes.length};
 }
 const {element,control,name}=target(request.controlId);
 globalThis.__jarvisObserved=null;
 if(request.action==='form-submit') {
  if(location.hostname!=='docs.google.com'||!/^\/forms\//.test(location.pathname)||
   !(element.type==='submit'||/^submit$/i.test(name)))throw Error('The Google Form submit control changed.');
  element.click();
  return {attempted:true};
 }
 if(request.action==='click'){
  if(location.hostname==='docs.google.com'&&/^\/forms\//.test(location.pathname)&&
   (element.type==='submit'||/\bsubmit\b/i.test(name)))throw Error('Use Review submission to submit this Google Form.');
  element.click();
 }
 else if(request.action==='fill'){
  if(!['INPUT','TEXTAREA'].includes(element.tagName)||['file','password','hidden'].includes(element.type))throw Error('This field cannot be filled.');
  writeText(element,request.value);
 }else if(request.action==='select'){
  if(element.tagName!=='SELECT'||![...element.options].some(o=>o.value===request.value))throw Error('Choose a listed option.');
  element.value=request.value;element.dispatchEvent(new Event('change',{bubbles:true}));
 }else if(request.action==='scroll'){
  if(!request.value)element.scrollIntoView({block:'center',behavior:'instant'});
  else window.scrollBy({left:request.value==='right'?innerWidth*.8:request.value==='left'?-innerWidth*.8:0,top:request.value==='down'?innerHeight*.8:request.value==='up'?-innerHeight*.8:0,behavior:'instant'});
 }
 else if(request.action==='focus')element.focus();
 else throw Error('Unsupported browser action.');
 await new Promise(resolve=>setTimeout(resolve,100));
 return {accepted:true,verified:request.action==='fill'||request.action==='select'?element.value===request.value:
  request.action==='focus'?document.activeElement===element:request.action==='scroll'?(scrollX!==snapshot.scrollX||scrollY!==snapshot.scrollY):
  request.action==='click'&&(control.role==='radio'||control.inputType==='radio')?(element.checked===true||element.getAttribute('aria-checked')==='true'):
  request.action==='click'&&(control.role==='checkbox'||control.inputType==='checkbox')?((element.checked??element.getAttribute('aria-checked'))!==control.checked):
  request.expected?(!snapshot.text.includes(request.expected)&&(document.body?.innerText||'').includes(request.expected)):false,
  note:'The browser accepted the action; verify its effect before continuing.'};
}

function readFormReceipt({ formUrl, responsePath }) {
 const lines=(document.body?.innerText||'').slice(0,20000).split(/\r?\n/).map(line=>line.trim());
 return {
  verified: location.origin==='https://docs.google.com' && location.pathname===responsePath &&
   lines.some(line=>/^(?:your response has been recorded\.?|submit another response|response submitted\.?)$/i.test(line)),
  needsAnswers: location.href===formUrl && (
   lines.some(line=>/^this is a required question\.?$/i.test(line)) ||
   [...document.querySelectorAll('[aria-invalid="true"],input:invalid,textarea:invalid,select:invalid')]
    .some(element=>element.getClientRects().length>0)),
 };
}

if (typeof module !== 'undefined') module.exports = { observeDom, actDom, readFormReceipt };
