'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readFormReceipt } = require('../browser-extension/form-dom');

async function main() {
  const source = fs.readFileSync(path.join(__dirname, '../browser-extension/worker.js'), 'utf8');
  const url = 'https://docs.google.com/forms/d/e/fixture/viewform';
  const tabs = new Map([[4, {id:4, url}], [5, {id:5, url}]]);
  const operations = [];
  const storage = {};
  const values = new Map();
  let receiptText = 'Waiting for the form response';
  let receiptPath = '/forms/d/e/fixture/viewform';
  let select, dispatch, currentDocument = 'document-a';
  const chrome = {
    action: {onClicked:{addListener:fn=>{select=fn;}},setBadgeText:async()=>{}},
    storage:{session:{
      get:async key=>({[key]:storage[key]}),
      set:async row=>{Object.assign(storage,row);},
      remove:async keys=>{for(const key of [].concat(keys))delete storage[key];},
    }},
    tabs:{get:async id=>tabs.get(id)},
    runtime:{onMessage:{addListener:fn=>{dispatch=fn;}}},
    scripting:{executeScript:async ({target,func,args})=>{
      operations.push({target, action:args[0]?.action});
      if(target.documentIds && target.documentIds[0]!==currentDocument) throw Error('Document changed');
      if(func.name==='observeDom') return [{documentId:currentDocument,result:{
        token:args[0], url, controls:[
          {id:'control-1',enabled:true,type:'input',inputType:'text'},
          {id:'control-2',enabled:true,type:'button',inputType:'submit'},
        ],
      }}];
      if(func.name==='actDom') {
        if(args[0].action==='form-fill') {
          values.set(target.tabId,args[0].changes[0].value);
          return [{result:{matched:1,total:1,verified:true}}];
        }
        return [{result:{attempted:true}}];
      }
      const verify = vm.runInNewContext('('+func.toString()+')', {
        location:{origin:'https://docs.google.com',pathname:receiptPath,href:url},
        document:{body:{innerText:receiptText},querySelectorAll:()=>[]},
      });
      return [{result:verify(...args)}];
    }},
  };
  const startWorker = () => vm.runInNewContext(source, {chrome, URL, crypto, importScripts(){}, observeDom(){}, actDom(){}, readFormReceipt});
  startWorker();
  const sender = {origin:'http://localhost:3002',frameId:0};
  const request = async body => {
    const result = await new Promise(resolve=>dispatch(body,sender,resolve));
    await new Promise(resolve=>setImmediate(resolve));
    return result;
  };
  assert.equal(dispatch({op:'inspect'},{...sender,origin:'https://example.com'},()=>{}),undefined);
  assert.equal((await request({op:'inspect'})).needsSelection,true);
  await select(tabs.get(4));
  const first = await request({op:'inspect'});
  await select(tabs.get(5));
  const refused = await request({op:'fill',key:first.key,token:first.token,drafts:[{id:'control-1',value:'4'}]});
  assert.match(refused.error,/different form/);
  assert.equal(operations.filter(op=>op.action).length,0);
  const current = await request({op:'inspect'});
  assert.equal(current.documentId,'document-a');
  startWorker(); // Model drafting can exceed the extension's idle timeout.
  const fill = await request({op:'fill',key:current.key,token:current.token,drafts:[{id:'control-1',value:'4'}]});
  assert.equal(fill.verified,true);
  assert.equal(operations.at(-1).target.tabId,5);
  assert.equal(operations.at(-1).target.documentIds[0],'document-a');
  assert.equal(values.get(5),'4');
  assert.equal(values.has(4),false);
  assert.match((await request({op:'submit',key:current.key,token:current.token})).error,/inspect/i);
  const reviewed = await request({op:'inspect'});
  currentDocument = 'document-b';
  assert.match((await request({op:'submit',key:reviewed.key,token:reviewed.token})).error,/Document changed/);
  await select(tabs.get(5)); // Reconnect after the document changed.
  const fresh = await request({op:'inspect'});
  assert.equal((await request({op:'submit',key:fresh.key,token:fresh.token})).attempted,true);
  assert.equal((await request({op:'receipt',key:fresh.key})).verified,false);
  receiptText = 'Your response has been recorded.';
  assert.equal((await request({op:'receipt',key:fresh.key})).verified,false,'receipt text in the original page is insufficient');
  const retry = await request({op:'inspect'});
  assert.match((await request({op:'submit',key:retry.key,token:retry.token})).error,/already attempted/);
  receiptPath = '/forms/d/e/fixture/formResponse';
  receiptText = 'Question: what does “your response has been recorded” mean?';
  assert.equal((await request({op:'receipt',key:fresh.key})).verified,false);
  receiptText = 'Your response has been recorded.';
  assert.equal((await request({op:'receipt',key:fresh.key})).verified,true);
  console.log('browser-extension: passed target, field and submission checks');
}
main().catch(error=>{ console.error(error); process.exitCode=1; });
