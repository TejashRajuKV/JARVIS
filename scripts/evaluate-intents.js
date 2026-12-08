'use strict';
// Dev-time evaluation, never a rule writer. Public training phrases are excluded
// from held-out metrics; this does not turn the development suite into a new,
// independently collected benchmark or certify calibration on real user speech.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ROOT=path.join(__dirname,'..');
function evaluate(cases,nlu,training=[]){
 const known=new Set(training.map(e=>e.text.toLowerCase().trim()));
 const predictions = new Map();
 const byIntent=Object.create(null),out={total:0,exactTrainingOverlap:0,correct:0,confidentWrong:0,deferred:0,perIntent:byIntent,details:[]};
 for(const [expected,phrases,context={}]of cases)for(const text of phrases){
  if(known.has(text.toLowerCase().trim())){out.exactTrainingOverlap++;continue;}
  const p=nlu.classify(nlu.normalize(text,'jarvis'),context),confident=p.intent==='CONVERSATION' ? expected.includes(p.intent) : p.confidence>=.85&&!p.needsReview;
  const key=expected[0],bucket=byIntent[key]||={total:0,correct:0,confidentWrong:0,deferred:0};
  out.total++;bucket.total++;
  const field=confident?(expected.includes(p.intent)?'correct':'confidentWrong'):'deferred';out[field]++;bucket[field]++;
  if(confident){
    const counts=predictions.get(p.intent)||{hits:0,total:0};
    counts.total++;if(expected.includes(p.intent))counts.hits++;
    predictions.set(p.intent,counts);
  }
  out.details.push({text,expected,predicted:p.intent,confidence:p.confidence,outcome:field});
 }
 for(const intent of predictions.keys()) byIntent[intent] ||= {total:0,correct:0,confidentWrong:0,deferred:0};
 for(const [intent,row] of Object.entries(byIntent)){
  row.accuracy=row.total ? row.correct/row.total : null;
  row.precision=predictions.has(intent) ? predictions.get(intent).hits/predictions.get(intent).total : null;
  row.suggestedReviewThreshold=Math.min(.98,.85+.12*(1-(row.precision ?? 1)));
  row.calibrationNote='Development-set evidence; prior confidences are not calibrated probabilities. Review before applying a threshold.';
 }
 return {...out,reviewOnly:true,automaticRuleChanges:false};
}
function loadBaseline() {
 const source=fs.readFileSync(path.join(ROOT,'tests','paraphrase.test.js'),'utf8');
 const start=source.indexOf('const CASES = '), end=source.indexOf('\n];',start);
 if(start<0||end<start)throw Error('Paraphrase examples not found');
 const box={};
 vm.runInNewContext(source.slice(start,end+3)+';this.rows=CASES;',box,{timeout:1000});
 const nlu=require('../agent-tools')({APPS:{},safePath:()=>null,llm:{},DEFAULT_MODEL:'fixture'}).NLU;
 const routineBox={store:{get:(_k,d)=>d,set(){}},$:()=>null,NLU:nlu};
 vm.runInNewContext(fs.readFileSync(path.join(ROOT,'routines.js'),'utf8')+';this.routines=Routines;',routineBox,{timeout:1000});
 const pipeline={...nlu,classify:(norm,ctx)=>routineBox.routines.match(norm.text)?{intent:'ROUTINE_RUN',confidence:1}:nlu.classify(norm,ctx)};
 return {cases:box.rows,pipeline};
}
function main(){const {cases,pipeline}=loadBaseline();const result=evaluate(cases,pipeline,require('../intent-exemplars.json').examples);const regressions=evaluate(require('../tests/intent-regression-cases.json'),pipeline);const file=process.argv[2]||path.join(ROOT,'tests','intent-evaluation.json');fs.writeFileSync(file,JSON.stringify({generated:new Date().toISOString(),...result,regressions},null,2));console.log(result.correct+'/'+result.total+' held-out-from-exemplars phrases correct; '+result.confidentWrong+' confident-wrong; '+result.deferred+' deferred; '+result.exactTrainingOverlap+' exact training overlaps excluded.');console.log(regressions.correct+'/'+regressions.total+' fixed routing regressions correct.');if(result.confidentWrong || regressions.correct!==regressions.total)process.exitCode=1;}
if(require.main===module)main();
module.exports={evaluate,loadBaseline};
