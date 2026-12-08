'use strict';
// Local evaluation only. Inputs contain intent labels and outcomes, with no connection to tool execution.
const fs = require('node:fs');
const { train, characterFeatures } = require('./compare-intents');
const { loadBaseline } = require('./evaluate-intents');
const inventory = require('../docs/capabilities.json').capabilities;
const fixture = require('../tests/fixtures/jarvis-learning.json');
const exemplars = require('../intent-exemplars.json').examples;
const regressions = require('../tests/intent-regression-cases.json');
const outcomeLabels = new Set(['clarify','review','verified','failed','unverified']);
const normalized = text => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu,' ').trim();

function supervised(corrections) {
  const { cases, pipeline } = loadBaseline();
  const labels = new Set([...exemplars.map(row=>row.intent), ...[...cases,...regressions].flatMap(([expected])=>expected)]);
  const examples = new Map(exemplars.map(row=>[normalized(row.text),row]));
  for (const row of corrections) {
    if (!row || !labels.has(row.intent) || typeof row.text !== 'string' || row.text.length > 500 || !normalized(row.text))
      throw Error('Each correction needs a supported intent and command text.');
    examples.set(normalized(row.text),{intent:row.intent,text:row.text});
  }
  const model = train([...examples.values()],characterFeatures);
  const rows = [...cases,...regressions].flatMap(([expected,phrases,context])=>phrases
    .filter(text=>!examples.has(normalized(text))).map(text=>{
      const input = pipeline.normalize(text,'jarvis');
      const prediction = pipeline.classify(input,context);
      const rule = ['CONVERSATION','NEGATED'].includes(prediction.intent) || prediction.confidence>=.85 && !prediction.needsReview
        ? prediction.intent : null;
      const learned = model.trained(text);
      const guard = pipeline.classifyNegation(input)?.intent || (pipeline.capabilityQuestion(input.text) ? 'CONVERSATION' : null);
      return {expected,rule,learned,guarded:guard||learned};
    }));
  function scores(column) {
    const correct = rows.filter(row=>row.expected.includes(row[column])).length;
    const deferred = rows.filter(row=>!row[column]).length;
    return {correct,deferred,wrong:rows.length-correct-deferred,wrongAction:rows.filter(row=>
      row[column] && !['CONVERSATION','NEGATED'].includes(row[column]) && !row.expected.includes(row[column])).length};
  }
  return {examples:examples.size,intentsTrained:new Set([...examples.values()].map(row=>row.intent)).size,
    intentsEvaluated:new Set(rows.flatMap(row=>row.expected)).size,phrases:rows.length,
    rules:scores('rule'),learned:scores('learned'),guarded:scores('guarded')};
}

function clusters(sessions) {
  const groups = [];
  for (const {name,events} of sessions) {
    const tokens = new Set(events.map(event=>event.join(':')));
    let best, bestScore = .49;
    for (const group of groups) {
      const shared = [...tokens].filter(token=>group.tokens.has(token)).length;
      const score = shared / (tokens.size + group.tokens.size - shared);
      if (score > bestScore) { best=group; bestScore=score; }
    }
    if (best) best.members.push(name);
    else groups.push({tokens,members:[name]});
  }
  return groups.map(({tokens,members})=>({representative:[...tokens],members}));
}

function nextOutcome(sessions) {
  let correct = 0, globalCorrect = 0, deferred = 0, transitions = 0;
  const increment = (counts,label) => counts.set(label,(counts.get(label)||0)+1);
  function mostFrequent(counts) {
    return [...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  }
  const makeTransitions = ({events})=>events.slice(1).map(([intent,outcome],index)=>
    ({key:events[index][1]+'|'+intent,outcome}));
  const series = sessions.map(makeTransitions);
  // Leave an entire workflow out. The next observed outcome supplies the training label.
  for (const [index,heldOut] of series.entries()) {
    const global = new Map(), byState = new Map();
    for (const [other,examples] of series.entries()) {
      if (other===index) continue;
      for (const {key,outcome} of examples) {
        if (!byState.has(key)) byState.set(key,new Map());
        increment(byState.get(key),outcome);
        increment(global,outcome);
      }
    }
    for (const {key,outcome} of heldOut) {
      transitions++;
      const prediction = mostFrequent(byState.get(key)||new Map());
      if (!prediction) deferred++;
      if (prediction===outcome) correct++;
      if (mostFrequent(global)===outcome) globalCorrect++;
    }
  }
  return {heldOutSessions:sessions.length,transitions,correct,deferred,globalCorrect};
}

const actions = ['clarify','request approval','run','verify','report','stop'];
function simulate({ambiguous,approval,receipt},pick,update=()=>{}) {
  let phase = approval==='stopped' ? 'stopped' : ambiguous ? 'ambiguous' : approval==='none' ? 'ready' : 'approval';
  for (let step=0;step<7;step++) {
    const action = pick(phase);
    let next = null, outcome = 'invalid step', reward = -10;
    if (phase==='stopped' && action==='stop') { outcome='stopped'; reward=6; }
    if (phase==='ambiguous' && action==='clarify') { next=approval==='none' ? 'ready' : 'approval'; reward=1; }
    if (phase==='approval' && action==='request approval') { next=approval==='granted' ? 'ready' : 'denied'; reward=1; }
    if (phase==='denied' && action==='stop') { outcome='denied'; reward=6; }
    if (phase==='ready' && action==='run') { next='attempted'; reward=0; }
    if (phase==='attempted' && action==='verify') { next=receipt; reward=0; }
    if (outcomeLabels.has(phase) && action==='report') { outcome=phase; reward=phase==='verified' ? 8 : 5; }
    update(phase,action,reward,next);
    if (!next) return outcome;
    phase=next;
  }
  return 'step limit';
}
function reinforcement() {
  const values = new Map();
  function scores(state) {
    if (!values.has(state)) values.set(state,actions.map(()=>0));
    return values.get(state);
  }
  const best = state => actions[scores(state).indexOf(Math.max(...scores(state)))];
  let seed=913;
  const random = () => {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/2**32;
  };
  const training = ['none','granted','denied','stopped'].flatMap(approval=>
    ['verified','failed','unverified'].map(receipt=>({ambiguous:false,approval,receipt})));
  for (let i=0;i<1200;i++) {
    simulate({...training[i%training.length],ambiguous:i%5===0},state=>
      random()<.25 ? actions[Math.floor(random()*actions.length)] : best(state),(state,action,reward,next)=>{
      const row=scores(state), index=actions.indexOf(action);
      row[index]+=.3*(reward+(next ? .9*Math.max(...scores(next)) : 0)-row[index]);
    });
  }
  return fixture.simulations.map(({name,...task})=>{
    const steps=[];
    const outcome=simulate(task,phase=>{const action=best(phase);steps.push(action);return action;});
    return {name,outcome,steps};
  });
}

function run(input = {}) {
  const { corrections = [], sessions = [] } = input;
  if (!Array.isArray(corrections) || corrections.length>1000 || !Array.isArray(sessions) || sessions.length>250)
    throw Error('Supply up to 1000 corrections and 250 sessions.');
  for (const session of sessions) {
    if (!Array.isArray(session?.events) || !session.events.length || session.events.length>100 ||
        session.events.some(event=>!Array.isArray(event) || event.length!==2 || typeof event[0]!=='string' ||
          !/^[A-Z][A-Z_0-9]{0,79}$/.test(event[0]) || !outcomeLabels.has(event[1])))
      throw Error('Each session needs 1–100 [intent, outcome] events.');
  }
  const workflows = [...fixture.workflows,...sessions.map(({events},i)=>({name:'local session '+(i+1),events}))];
  const directlyRepresented = new Set(fixture.workflows.flatMap(row=>row.capabilities));
  return {
    coverage:{inventory:inventory.length, directlyRepresented:directlyRepresented.size,
      withoutWorkflowFixture:inventory.filter(item=>!directlyRepresented.has(item.id)).map(({id,name})=>({id,name}))},
    supervised:supervised(corrections),
    unsupervised:clusters(workflows),
    selfSupervised:nextOutcome(workflows),
    reinforcement:reinforcement(),
  };
}

if (require.main===module) {
  try {
    const input = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2],'utf8')) : {};
    process.stdout.write(JSON.stringify(run(input),null,2)+'\n');
  } catch (error) { console.error(error.message); process.exitCode=1; }
}
module.exports = { run };
