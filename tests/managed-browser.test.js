'use strict';
const assert=require('./lib/assertions')('managed-browser');
const {createBrowser,webUrl,binaries,launchBrowser}=require('../managed-browser');
const {observeDom,actDom}=require('../browser-extension/form-dom');
const vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
(async()=>{
 for(const url of ['file:///etc/passwd','javascript:alert(1)','https://user:pass@example.com'])assert.throws(()=>webUrl(url),/HTTP/);
 let launches=0;const config={},control=require('../task-control').createControl();
 const unused=createBrowser({root:'unused',getConfig:()=>config,control,launch:async()=>{launches++;throw Error('Must not launch');}});
 await assert.rejects(()=>unused.open({url:'https://example.com'}),/Enable/);
 const offered=await unused.configure({enabled:true});assert.equal(offered.status,409);assert.equal(launches,0);
 await unused.configure({enabled:true,approved:true,approvalToken:offered.body.approvalToken});
 assert.equal((await unused.open({url:'https://example.com'})).status,409);assert.equal(launches,0);
 let release,closed=0;const delayed=createBrowser({root:'unused',getConfig:()=>config,control,launch:()=>new Promise(r=>release=r)});
 const pending=await delayed.open({url:'https://example.com'});
 const opening=delayed.open({url:'https://example.com',approved:true,approvalToken:pending.body.approvalToken});
 delayed.close();release({close(){closed++;}});await assert.rejects(()=>opening,/cancelled/);
 assert.equal(closed,1);assert.equal(delayed.status().running,false,'a late browser launch cannot survive stop/close');
 const formUrl='https://docs.google.com/forms/d/e/fixture/viewform';
 const formControls=[
  {id:'control-1',name:'What is 2 plus 2?',type:'input',inputType:'text',enabled:true,value:''},
  {id:'control-2',name:'Your name',type:'input',inputType:'text',enabled:true,value:''},
  {id:'control-3',name:'Submit',type:'button',inputType:'submit',enabled:true},
 ];
 const responseUrl=formUrl.replace('viewform','formResponse');
 let filled=0,submitted=0,value='';
 let currentUrl=formUrl,receiptUrl=responseUrl,receiptText='Your response has been recorded.',lostSubmissionReply=false;
 const form=createBrowser({root:'unused',getConfig:()=>config,control,
  completeForm:async request=>{
   assert.ok(request.messages[0].content.includes('2 plus 2'));
   assert.ok(!request.messages[0].content.includes('Your name'));
   return '{"answers":[{"id":"control-1","answer":"4"},{"id":"control-2","answer":"Invented"}]}';
  },
  launch:async()=>({close(){},cdp:{async send(method,{expression,url}={}){
   if(method==='Page.navigate'){currentUrl=url;return {};}
   if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'form'}}};
   if(method==='Page.createIsolatedWorld')return {executionContextId:1};
   if(method!=='Runtime.evaluate')return {};
   let output={url:currentUrl,ready:'complete'};
   if(expression.includes('function observeDom'))output={url:currentUrl,title:'Fixture',token:JSON.parse(expression.slice(expression.lastIndexOf(')(')+2,-1)),
    controls:formControls.map(row=>row.id==='control-1'?{...row,value}:{...row})};
   const args=expression.includes('function actDom')||expression.includes('function readFormReceipt') ?
    JSON.parse(expression.slice(expression.lastIndexOf(')(')+2,-1)) : null;
   if(expression.includes('function actDom')){
    if(args.action==='form-fill'){filled++;value=args.changes[0].value;output={verified:true,matched:1,total:1};}
    if(args.action==='form-submit'){
     submitted++;
     if(lostSubmissionReply)throw Error('The browser connection closed during submission.');
     output={attempted:true};
    }
   }
   if(expression.includes('function readFormReceipt')){
    output=vm.runInNewContext(expression,{
     location:new URL(receiptUrl),document:{body:{innerText:receiptText},querySelectorAll:()=>[]},
    });
   }
   return {result:{value:output}};
  }}}),
 });
 const formOpen=await form.open({url:formUrl});
 await form.open({url:formUrl,approved:true,approvalToken:formOpen.body.approvalToken});
 let observation=await form.inspect();
 assert.deepEqual((await form.formDraft({token:observation.token})).drafts,[{id:'control-1',value:'4'}]);
 const answer={token:observation.token,changes:[{id:'control-1',value:'4'}]};
 const fillOffer=await form.formFill(answer);assert.equal(fillOffer.status,409);assert.equal(filled,0);
 assert.equal((await form.formFill({...answer,approved:true,approvalToken:fillOffer.body.approvalToken})).verified,true);
 assert.equal(filled,1);
 observation=await form.inspect();
 const submission={token:observation.token};
 const submitOffer=await form.formSubmit(submission);
 assert.equal(submitOffer.status,409);assert.equal(submitted,0);
 assert.ok(submitOffer.body.paths.some(row=>row.includes('Review the answers in the Google Forms tab')));
 assert.ok(!submitOffer.body.paths.some(row=>row.includes('2 plus 2')));
 const submittedResult=await form.formSubmit({...submission,approved:true,approvalToken:submitOffer.body.approvalToken});
 assert.equal(submittedResult.verified,true);
 await assert.rejects(()=>form.formSubmit({...submission,approved:true,approvalToken:submitOffer.body.approvalToken}),/Inspect/);
 assert.equal(submitted,1);
 value='';
 observation=await form.inspect();
 const autofilled=await form.formAutoFill({token:observation.token,changes:[{id:'control-2',value:'Untrusted override'}]});
 assert.equal(autofilled.verified,true);
 assert.equal(filled,2);
 assert.equal(value,'4');
 assert.equal(submitted,1);
 observation=await form.inspect();
 assert.equal((await form.formAutoFill({token:observation.token})).matched,0);
 assert.equal(filled,2);
 async function submitWithApproval(){
  const {token}=await form.inspect();
  const offer=await form.formSubmit({token});
  assert.equal(offer.status,409);
  return form.formSubmit({token,approved:true,approvalToken:offer.body.approvalToken});
 }
 receiptUrl=formUrl;
 receiptText='This is a required question';
 assert.equal((await submitWithApproval()).needsAnswers,true,'visible validation permits a retry after correction');
 receiptUrl=responseUrl;
 receiptText='Question: what does “your response has been recorded” mean?';
 assert.equal((await submitWithApproval()).verified,false,'question text on the response path is not a receipt');
 observation=await form.inspect();
 await assert.rejects(()=>form.formSubmit({token:observation.token}),/already attempted/);
 const reopenedForm=await form.open({url:formUrl+'?other=1'});
 assert.equal((await form.open({url:formUrl+'?other=1',approved:true,approvalToken:reopenedForm.body.approvalToken})).body.verified,true);
 observation=await form.inspect();
 await assert.rejects(()=>form.formSubmit({token:observation.token}),/already attempted/);
 assert.equal(submitted,3,'reinspection and reopening do not repeat an unverified submission');
 form.close();
 const resumeForm=await form.open({url:formUrl});
 await form.open({url:formUrl,approved:true,approvalToken:resumeForm.body.approvalToken});
 lostSubmissionReply=true;
 assert.equal((await submitWithApproval()).verified,false);
 observation=await form.inspect();
 await assert.rejects(()=>form.formSubmit({token:observation.token}),/already attempted/);
 assert.equal(submitted,4,'loss of the browser reply does not cause a second click');
 form.close();
 if(!binaries().some(p=>fs.existsSync(p))){console.log('SKIP managed browser native fixture: Edge/Chrome is unavailable');assert.report();return;}
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-managed-'));
 const server=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Managed fixture</title><label>Message<input id="message"></label><label>Choice<select id="choice"><option value="a">A</option><option value="b">B</option></select></label><input type="password" aria-label="Secret"><button id="apply">Apply</button><p id="result">Waiting</p><script>document.querySelector("#apply").onclick=()=>document.querySelector("#result").textContent="Applied: "+document.querySelector("#message").value;</script>');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+server.address().port;
 const settings={managedBrowserEnabled:true};
 const browser=createBrowser({root,getConfig:()=>settings,control,headless:true});
 try {
  const preview=await browser.open({url});assert.equal(preview.status,409);
  const opened=await browser.open({url,approved:true,approvalToken:preview.body.approvalToken});assert.equal(opened.status,200);
  let observed=await browser.inspect();assert.ok(observed.controls.some(c=>c.name==='Message'));
  assert.ok(!observed.controls.some(c=>c.name==='Secret'));
  assert.equal(observed.handoff,true,'password entry requires a manual handoff');
  // This fixture intentionally tests the handoff before using a page without credentials.
  await assert.rejects(()=>browser.action({token:observed.token,controlId:observed.controls[0].id,action:'click'}),/manual/);
  server.removeAllListeners('request');server.on('request',(_req,res)=>res.end('<!doctype html><title>Managed fixture</title><span id="message-label">Message</span><input id="message" aria-labelledby="message-label"><button id="apply">Apply</button><p id="result">Waiting</p><script>document.querySelector("#apply").onclick=()=>document.querySelector("#result").textContent="Applied: "+document.querySelector("#message").value;</script>'));
  const reload=await browser.open({url:url+'/?clean=1'});await browser.open({url:url+'/?clean=1',approved:true,approvalToken:reload.body.approvalToken});
  observed=await browser.inspect();
  const field=observed.controls.find(c=>c.name==='Message');const fill={token:observed.token,controlId:field.id,action:'fill',value:'Task 42'};
  const offer=await browser.action(fill);assert.equal(offer.status,409);
  const filled=await browser.action({...fill,approved:true,approvalToken:offer.body.approvalToken});assert.equal(filled.body.verified,true);
  await assert.rejects(()=>browser.action({...fill,approved:true,approvalToken:offer.body.approvalToken}),/Inspect/);
  observed=await browser.inspect();const button=observed.controls.find(c=>c.name==='Apply');
  const click={token:observed.token,controlId:button.id,action:'click',expected:'Applied: Task 42'};
  const clicked=await browser.action(click);const result=await browser.action({...click,approved:true,approvalToken:clicked.body.approvalToken});
  assert.equal(result.body.verified,true);
  server.removeAllListeners('request');server.on('request',(_req,res)=>res.end('<!doctype html><label>Choice<select><option value="a">A</option><option value="b">B</option></select></label><div style="height:3000px">Scrollable fixture</div>'));
  const selectPage=await browser.open({url:url+'/?select=1'});await browser.open({url:url+'/?select=1',approved:true,approvalToken:selectPage.body.approvalToken});
  observed=await browser.inspect();const choice=observed.controls.find(c=>c.name==='Choice');
  const select={token:observed.token,controlId:choice.id,action:'select',value:'b'},selectOffer=await browser.action(select);
  assert.equal(selectOffer.status,409);assert.equal((await browser.action({...select,approved:true,approvalToken:selectOffer.body.approvalToken})).body.verified,true);
  observed=await browser.inspect();assert.equal(observed.controls[0].value,'b');
  const scroll={token:observed.token,controlId:observed.controls[0].id,action:'scroll',value:'down'},scrollOffer=await browser.action(scroll);
  assert.equal(scrollOffer.status,409);assert.equal((await browser.action({...scroll,approved:true,approvalToken:scrollOffer.body.approvalToken})).body.verified,true);
  const before=await browser.inspect();control.stop();control.resume();
  await assert.rejects(()=>browser.action({token:before.token,controlId:before.controls[0].id,action:'click'}),/Inspect/);
  assert.equal(browser.status().running,false);
  const dom = await launchBrowser({root,headless:true});
  try {
   const frame = (await dom.cdp.send('Page.getFrameTree')).frameTree.frame.id;
   await dom.cdp.send('Page.setDocumentContent',{frameId:frame,html:
    '<label>What is 2 plus 2?<input id="math"></label><label>Your name<input id="name" value="Keep me"></label>'+
    '<fieldset><legend>Which planet is red?</legend><label><input id="mars" name="planet" type="radio">Mars</label>'+
    '<label><input id="earth" name="planet" type="radio">Earth</label></fieldset>'});
   const evaluate = async expression => {
    const result = await dom.cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
   };
   const snapshot = await evaluate('('+observeDom.toString()+')("fixture-dom")');
   const id = name => snapshot.controls.find(control=>control.name===name).id;
   const fill = {action:'form-fill',token:'fixture-dom',changes:[
    {id:id('What is 2 plus 2?'),kind:'text',value:'4'},{id:id('Mars'),kind:'option'},
   ]};
   assert.deepEqual(await evaluate('('+actDom.toString()+')('+JSON.stringify(fill)+')'),{verified:true,matched:2,total:2});
   assert.deepEqual(await evaluate('[document.querySelector("#math").value,document.querySelector("#mars").checked,document.querySelector("#earth").checked,document.querySelector("#name").value]'),
    ['4',true,false,'Keep me']);
  } finally { dom.close(); }
  assert.report();
 }finally{browser.close();await new Promise(resolve=>server.close(resolve));await new Promise(resolve=>setTimeout(resolve,1000));for(let i=0;i<5;i++){try{fs.rmSync(root,{recursive:true,force:true});break;}catch{await new Promise(resolve=>setTimeout(resolve,200));}}}
})().catch(error=>{console.error(error);process.exitCode=1;});
