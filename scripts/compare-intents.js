'use strict';
// Run after evaluate-intents.js, or use --pilot for the standalone fixture.
const fs = require('node:fs');
const tokens = text => String(text).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
const features = text => {
  const words = tokens(text);
  return new Set([...words, ...words.slice(1).map((word, i) => words[i] + ' ' + word)]);
};

function characterFeatures(text) {
  const result = features(text);
  for (const word of tokens(text)) {
    const letters = [...('^' + word + '$')];
    for (const size of [3, 4]) {
      for (let i = 0; i <= letters.length - size; i++) {
        result.add('char:' + letters.slice(i, i + size).join(''));
      }
    }
  }
  return result;
}

function main() {
  if (process.argv[2] === '--pilot') {
    runPilot(process.argv[3]);
    return;
  }
  const evaluation = JSON.parse(fs.readFileSync(process.argv[2] || 'tests/intent-evaluation.json', 'utf8'));
  let training = require('../intent-exemplars.json').examples;
  let evaluationRows = evaluation.details;
  if (process.argv[3]) {
    // Optional MASSIVE 1.0 en-US JSONL. Keep the published train and test split.
    // Files are read locally and no commands from the dataset run.
    const labels = { weather_query:'WEATHER', audio_volume_down:'VOLUME_DOWN', audio_volume_up:'VOLUME_UP' };
    const source = fs.readFileSync(process.argv[3], 'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
    const sample = (partition, limit) => Object.keys(labels).flatMap(intent =>
      source.filter(row=>row.partition===partition && row.intent===intent).slice(0, limit)
        .map(row=>({text:row.utt, intent:labels[intent]})));
    const wordsOnly = text => text.trim().toLowerCase();
    training = sample('train', 40);
    const seen = new Set(training.map(row=>wordsOnly(row.text)));
    const NLU = require('../agent-tools')({APPS:{}, safePath:()=>null, llm:{}, DEFAULT_MODEL:'fixture'}).NLU;
    evaluationRows = sample('test', 25).filter(row=>!seen.has(wordsOnly(row.text))).map(({text,intent})=>{
      const result = NLU.classify(NLU.normalize(text,'jarvis'),{});
      return { text, expected:[intent], predicted:result.intent,
        outcome:result.confidence >= .85 && !result.needsReview ? 'prediction' : 'deferred' };
    });
    console.log('MASSIVE en-US pilot with weather and volume commands:', training.length, 'training,', evaluationRows.length, 'test');
  }
  const { nearest, trained } = train(training);
  console.table({
    rules:measure(evaluationRows, row => row.outcome === 'deferred' ? null : row.predicted),
    exampleMatching:measure(evaluationRows, row => nearest(row.text)),
    naiveBayes:measure(evaluationRows, row => trained(row.text)),
  });
}

function train(training, extract = features) {
  const examples = training.map(row => ({ intent:row.intent, words:extract(row.text) }));
  const vocabulary = new Set();
  const intents = new Map();
  for (const { intent, words } of examples) {
    const row = intents.get(intent) || { examples:0, total:0, counts:new Map() };
    row.examples++;
    for (const word of words) {
      vocabulary.add(word);
      row.total++;
      row.counts.set(word, (row.counts.get(word) || 0) + 1);
    }
    intents.set(intent,row);
  }

  function nearest(text) {
    const query = extract(text), best = new Map();
    for (const { intent, words } of examples) {
      const common = [...query].filter(word => words.has(word)).length;
      const score = common / (query.size + words.size - common);
      best.set(intent, Math.max(score || 0, best.get(intent) || 0));
    }
    const [first, second] = [...best].sort((a,b) => b[1]-a[1]);
    return first[1] >= .5 && first[1] - second[1] >= .12 ? first[0] : null;
  }

  function trained(text) {
    const words = [...extract(text)].filter(word => vocabulary.has(word));
    if (words.length < 2) return null;
    const ranked = [...intents].map(([intent, row]) => {
      const prior = Math.log(row.examples / examples.length);
      const denominator = row.total + vocabulary.size;
      const score = words.reduce((sum, word) => sum + Math.log(((row.counts.get(word) || 0) + 1) / denominator), prior);
      return [intent, score];
    }).sort((a,b) => b[1]-a[1]);
    return ranked[0][1] - ranked[1][1] >= Math.log(3) ? ranked[0][0] : null;
  }
  return { nearest, trained };
}

function measure(rows, predict) {
  const result = { correct:0, wrong:0, deferred:0 };
  for (const row of rows) {
    const prediction = predict(row);
    if (prediction === null) result.deferred++;
    else if (row.expected.includes(prediction)) result.correct++;
    else result.wrong++;
  }
  return result;
}

function runPilot(output) {
  const fixture = require('../tests/fixtures/intent-ml-pilot.json');
  const training = fixture.training.flatMap(([intent, phrases]) => phrases.map(text => ({ intent, text })));
  const trainingText = new Set([...training, ...require('../intent-exemplars.json').examples]
    .map(row => tokens(row.text).join(' ')));
  const rows = fixture.evaluation.flatMap(([workflow, scenario, turns]) => turns.map(([intent, text]) => {
    if (trainingText.has(tokens(text).join(' '))) throw Error('Pilot training overlap: ' + text);
    return { workflow, scenario, expected: [intent], text };
  }));
  const nlu = require('../agent-tools')({ APPS: {}, safePath: () => null, llm: {}, DEFAULT_MODEL: 'fixture' }).NLU;
  const wordModel = train(training);
  const charModel = train(training, characterFeatures);
  const predictors = {
    rules: text => {
      const result = nlu.classify(nlu.normalize(text, 'jarvis'), {});
      return result.intent === 'CONVERSATION' || (result.confidence >= .85 && !result.needsReview)
        ? result.intent : null;
    },
    exampleMatching: wordModel.nearest,
    naiveBayes: wordModel.trained,
    characterNaiveBayes: charModel.trained,
  };
  const nonAction = new Set(['NEGATED', 'CONVERSATION']);
  for (const row of rows) {
    row.predictions = Object.fromEntries(Object.entries(predictors).map(([name, predict]) => [name, predict(row.text)]));
  }
  const report = Object.fromEntries(Object.keys(predictors).map(name => {
    const scores = measure(rows, row => row.predictions[name]);
    const wrongAction = rows.filter(row => {
      const prediction = row.predictions[name];
      return prediction && !nonAction.has(prediction) && !row.expected.includes(prediction);
    }).length;
    return [name, { ...scores, wrongAction }];
  }));
  console.log(`Offline pilot: ${training.length} training phrases, ${rows.length} evaluation turns across ${fixture.evaluation.length} scenarios.`);
  console.table(report);
  if (output) fs.writeFileSync(output, JSON.stringify({ trainingCount: training.length, report, rows }, null, 2) + '\n');
}

if (require.main === module) main();
module.exports = { train, characterFeatures };
