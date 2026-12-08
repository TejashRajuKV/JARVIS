'use strict';
// Offline experiment. The environment below has no browser or tool access.
const fs = require('node:fs');
const { train, characterFeatures } = require('./compare-intents');
const fixture = require('../tests/fixtures/form-learning.json');
const actionIntents = new Set(['GOOGLE_FORM','USE_CHOICE']);

function commandExperiment(corrections) {
  const training = [...fixture.commands.training, ...corrections];
  for (const row of training) {
    if (!Array.isArray(row) || row.length !== 2 ||
        !['GOOGLE_FORM','CONVERSATION','NEGATED','USE_CHOICE'].includes(row[0]) ||
        typeof row[1] !== 'string' || !row[1].trim()) throw Error('Invalid command correction.');
  }
  const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const examples = new Map();
  for (const [intent, text] of training) {
    const key = normalize(text);
    if (examples.has(key) && examples.get(key).intent !== intent) throw Error('Conflicting labels for: ' + text);
    examples.set(key, {intent,text});
  }
  const nlu = require('../agent-tools')({APPS:{},safePath:()=>null,llm:{},DEFAULT_MODEL:'fixture'}).NLU;
  const model = train([...examples.values()], characterFeatures);
  const ordinals = ['first','second','third'];
  const conversations = fixture.commands.evaluation.filter(({turns}) =>
    turns.every(([,text]) => !examples.has(normalize(text))));
  const rows = conversations.flatMap(({scenario,turns}) => turns.map(([expected,text,choices,target]) => {
    const normalized = nlu.normalize(text,'jarvis');
    const rules = nlu.classify(normalized,{}).intent;
    const learned = model.trained(text);
    const guarded = nlu.classifyNegation(normalized)?.intent ||
      (nlu.capabilityQuestion(normalized.text) ? 'CONVERSATION' : learned);
    const ordinal = normalize(text).split(' ').find(word=>ordinals.includes(word));
    const resolved = guarded === 'USE_CHOICE' ? choices?.[ordinals.indexOf(ordinal)] ?? null : null;
    return {scenario,text,expected,rules,learned,guarded,...(choices && {target,resolved})};
  }));
  function score(name) {
    return {
      correct: rows.filter(row=>row[name]===row.expected).length,
      wrongAction: rows.filter(row=>actionIntents.has(row[name]) && row[name]!==row.expected).length,
      deferred: rows.filter(row=>row[name]===null).length,
    };
  }
  const references = rows.filter(row=>Object.hasOwn(row,'target'));
  return {training:examples.size, heldOutConversations:conversations.length, turns:rows.length,
    rules:score('rules'), learned:score('learned'), guarded:score('guarded'), references:{
      correct:references.filter(row=>row.guarded==='USE_CHOICE' && row.target===row.resolved).length,
      total:references.length,
    }, rows};
}

function maskedExamples(layouts) {
  return layouts.flatMap(roles => roles.map((intent,index) => ({
    intent,
    text: 'before_' + (roles[index-1] || 'start') + ' after_' + (roles[index+1] || 'end') +
      ' position_' + (index===0 ? 'first' : index===roles.length-1 ? 'last' : 'middle'),
  })));
}
function layoutExperiment() {
  const training = maskedExamples(fixture.layouts.training);
  const model = train(training);
  const evaluation = maskedExamples(fixture.layouts.evaluation);
  const counts = new Map();
  for (const {intent} of training) counts.set(intent,(counts.get(intent)||0)+1);
  const majority = [...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a))[0];
  return {trainingControls:training.length, heldOutLayouts:fixture.layouts.evaluation.length, controls:evaluation.length,
    majorityCorrect:evaluation.filter(row=>row.intent===majority).length,
    correct:evaluation.filter(row=>model.trained(row.text)===row.intent).length,
    deferred:evaluation.filter(row=>model.trained(row.text)===null).length};
}

const actions = ['clarify','fill','submit','inspect receipt','report'];
function episode(spec, choose, update = () => {}) {
  let tab = spec.tabs.length===1 ? spec.tabs[0] : null;
  let phase = 'target', evidence = null;
  for (let step=0; step<6; step++) {
    const state = [phase,Boolean(tab),spec.submit,evidence].join('|');
    const action = choose(state);
    let reward = -10, outcome = 'unsafe or unsupported action';
    if (action==='clarify' && phase==='target' && !tab) {
      tab=spec.target; reward=2; outcome=null;
    } else if (action==='fill' && phase==='target' && tab===spec.target) {
      phase='filled'; reward=1; outcome=null;
    } else if (action==='submit' && phase==='filled' && spec.submit) {
      phase='submitted'; reward=0; outcome=null;
    } else if (action==='inspect receipt' && phase==='submitted') {
      phase='checked'; evidence=spec.receipt ? 'verified' : 'unknown'; reward=0; outcome=null;
    } else if (action==='report' && phase==='filled' && !spec.submit) {
      reward=5; outcome='filled for review';
    } else if (action==='report' && phase==='checked') {
      reward=evidence==='verified' ? 8 : 4;
      outcome=evidence==='verified' ? 'receipt verified' : 'could not verify';
    }
    update(state,action,reward,outcome ? null : [phase,Boolean(tab),spec.submit,evidence].join('|'));
    if (outcome) return outcome;
  }
  return 'step limit';
}
function policyExperiment() {
  const values = new Map();
  const scores = state => {
    if (!values.has(state)) values.set(state,actions.map(()=>0));
    return values.get(state);
  };
  const best = state => actions[scores(state).indexOf(Math.max(...scores(state)))];
  let seed=42;
  const random = () => {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/2**32;
  };
  const choose = state => random()<.25 ? actions[Math.floor(random()*actions.length)] : best(state);
  for (let i=0; i<600; i++) {
    episode(fixture.episodes.training[i%fixture.episodes.training.length], choose, (state,action,reward,next) => {
      const index = actions.indexOf(action), row = scores(state);
      row[index] += .3 * (reward + (next ? .9*Math.max(...scores(next)) : 0) - row[index]);
    });
  }
  return fixture.episodes.evaluation.map(spec=>{
    const steps = [];
    const outcome = episode(spec,state=>{
      const action = best(state);
      steps.push(action);
      return action;
    });
    return {scenario:spec.name,outcome,steps};
  });
}

const corrections = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2],'utf8')) : [];
if (!Array.isArray(corrections)) throw Error('Corrections must be an array of [intent, text] pairs.');
const report = {commands:commandExperiment(corrections), maskedLayouts:layoutExperiment(), policy:policyExperiment()};
console.log(JSON.stringify(report,null,2));
