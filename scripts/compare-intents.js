'use strict';
// Run after evaluate-intents.js. This compares text intent predictions only.
const fs = require('node:fs');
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
const tokens = text => String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const features = text => {
  const words = tokens(text);
  return new Set([...words, ...words.slice(1).map((word, i) => words[i] + ' ' + word)]);
};
const examples = training.map(row => ({ intent:row.intent, words:features(row.text) }));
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
  const query = features(text), best = new Map();
  for (const { intent, words } of examples) {
    const common = [...query].filter(word => words.has(word)).length;
    const score = common / (query.size + words.size - common);
    best.set(intent, Math.max(score || 0, best.get(intent) || 0));
  }
  const [first, second] = [...best].sort((a,b) => b[1]-a[1]);
  return first[1] >= .5 && first[1] - second[1] >= .12 ? first[0] : null;
}

function trained(text) {
  const words = [...features(text)].filter(word => vocabulary.has(word));
  if (words.length < 2) return null;
  const ranked = [...intents].map(([intent, row]) => {
    const prior = Math.log(row.examples / examples.length);
    const denominator = row.total + vocabulary.size;
    const score = words.reduce((sum, word) => sum + Math.log(((row.counts.get(word) || 0) + 1) / denominator), prior);
    return [intent, score];
  }).sort((a,b) => b[1]-a[1]);
  return ranked[0][1] - ranked[1][1] >= Math.log(3) ? ranked[0][0] : null;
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
console.table({
  rules:measure(evaluationRows, row => row.outcome === 'deferred' ? null : row.predicted),
  exampleMatching:measure(evaluationRows, row => nearest(row.text)),
  naiveBayes:measure(evaluationRows, row => trained(row.text)),
});
