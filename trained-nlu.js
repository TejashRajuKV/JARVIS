'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const MODELS = ['massive', 'slurp'];
const INTENTS = new Map([
  ['weather_query', 'WEATHER'],
  ['audio_volume_up', 'VOLUME_UP'],
  ['audio_volume_down', 'VOLUME_DOWN'],
]);
const SUPPORTED_LANGUAGES = new Set(['en', 'hi', 'te', 'kn']);

function nominate(predictions, text, language) {
  const eligible = predictions.filter(row => MODELS.includes(row?.model) &&
    (row.model !== 'slurp' || language === 'en') &&
    Number.isFinite(row.score) && row.score >= 0 &&
    Number.isFinite(row.margin) && row.margin >= .45);
  const labels = new Set(eligible.map(row => row.label));
  if (labels.size !== 1) return [];
  const intent = INTENTS.get(eligible[0].label);
  if (!intent) return [];
  if (language === 'en') {
    // Weather hints need a question or request. A rain-related statement alone is weak evidence.
    if (intent === 'WEATHER' && !/^(?:what|when|where|will|would|should|is|are|am|do|does|can|could|how|tell|show|check|get|give|look up)\b/i.test(text)) return [];
    if (intent.startsWith('VOLUME_') && !/\b(?:volume|sound|audio|speakers?)\b/i.test(text)) return [];
  }
  return [{ intent, models: [...new Set(eligible.map(row => row.model))] }];
}

function createTrainedNLU({ root, python = process.env.JARVIS_NLU_PYTHON || 'python',
  launch = spawn, timeoutMs = 8000 } = {}) {
  const directory = path.join(root, '.trained-nlu');
  const installed = MODELS.filter(model => fs.existsSync(path.join(directory, model + '.npz')));
  const pending = new Map();
  let worker, models = [], nextId = 0, retryAt = 0;

  function disconnect(child, retry = true) {
    if (worker !== child) return;
    worker = undefined;
    models = [];
    if (retry) retryAt = Date.now() + 30_000;
    child.stdin.destroy();
    child.kill();
    for (const finish of pending.values()) finish([]);
  }

  function start() {
    const child = launch(python, ['-B', path.join(__dirname, 'scripts', 'trained-nlu-worker.py'), directory], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' },
    });
    worker = child;
    const input = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const fail = () => disconnect(child);
    child.once('error', fail);
    child.once('close', fail);
    child.stdin.on('error', fail);
    input.on('line', line => {
      if (worker !== child) return;
      try {
        const reply = JSON.parse(line);
        if (Array.isArray(reply.models)) {
          models = installed.filter(name => reply.models.includes(name));
          if (!models.length) fail();
        } else {
          pending.get(reply.id)?.(Array.isArray(reply.predictions) ? reply.predictions : []);
        }
      } catch {
        fail();
      }
    });
    return child;
  }

  function suggest(text, language) {
    if (!installed.length || !SUPPORTED_LANGUAGES.has(language) || Date.now() < retryAt || pending.size >= 8) {
      return Promise.resolve([]);
    }
    let child;
    try { child = worker || start(); } catch { retryAt = Date.now() + 30_000; return Promise.resolve([]); }
    const id = ++nextId;
    return new Promise(resolve => {
      const timer = setTimeout(() => disconnect(child), timeoutMs);
      pending.set(id, predictions => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(nominate(predictions, text, language));
      });
      child.stdin.write(JSON.stringify({ id, text, language }) + '\n');
    });
  }

  function status() {
    const state = !installed.length ? 'missing' : models.length ? 'ready' : worker ? 'loading' :
      Date.now() < retryAt ? 'unavailable' : 'installed';
    return { state, models: models.length ? [...models] : [...installed] };
  }

  return { suggest, status, close: () => { if (worker) disconnect(worker, false); } };
}

module.exports = { createTrainedNLU, nominate };
