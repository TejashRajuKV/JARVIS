'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const voice = require('./emotion-voice');

// Give local reasoning priority. Its existing request queue still handles order.
function createLane() {
  let reasoning = 0;
  let speech = null;
  const used = new Set();
  const modelId = name => name.includes(':') ? name.toLowerCase() : name.toLowerCase() + ':latest';
  return {
    enter(model, { background = false } = {}) {
      if (typeof model === 'string') {
        if (used.size >= 32) used.delete(used.values().next().value);
        used.add(modelId(model));
      }
      reasoning++;
      const release = () => { reasoning--; };
      if (!speech) return release;
      if (background) return release; // Background work must not cancel a speaking request.
      speech.controller.abort();
      return speech.finished.then(() => release);
    },
    reserve() {
      if (reasoning || speech) return null;
      const controller = new AbortController();
      let done;
      const finished = new Promise(resolve => { done = resolve; });
      speech = { controller, finished };
      let released = false;
      return { controller, release() {
        if (released) return;
        released = true;
        if (speech?.controller === controller) speech = null;
        done(); // Always settle waiters even if the lease was superseded.
      } };
    },
    usedModel(name) { return used.has(modelId(name)); },
  };
}

// Phase 2 used about 3 GiB for Rumik alone. Allow headroom for CUDA and Windows.
const RUMIK_FREE_MIB = 3700;
function freeGpuMemory(signal) {
  return new Promise(resolve => {
    execFile('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'],
      { signal, timeout: 3000, windowsHide: true }, (error, stdout) => {
        const rows = stdout?.trim().split(/\r?\n/);
        resolve(!error && rows?.length === 1 && /^\d+$/.test(rows[0]) ? Number(rows[0]) : null);
      });
  });
}

async function releaseOllamaGpu(base, signal, request = fetch, usedModel = () => false, freeMemory = freeGpuMemory) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname)) return;
  async function query(route, body) {
    const response = await request(base + route, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error('Ollama GPU status is unavailable.');
    return response.json();
  }
  let loaded;
  try { loaded = await query('/api/ps'); }
  catch (error) {
    if (error.cause?.code === 'ECONNREFUSED' && !signal.aborted) return;
    throw error;
  }
  const gpuModels = response => {
    if (!Array.isArray(response.models)) throw new Error('Ollama returned an invalid model list.');
    return response.models.filter(model => model.size_vram !== 0).map(model => model.name || model.model);
  };
  const models = gpuModels(loaded);
  if (!models.length) return;
  const hasRoom = async () => (await freeMemory(signal)) >= RUMIK_FREE_MIB;
  if (await hasRoom()) return;
  const canUnload = model => typeof model === 'string' && /^qwen[\w.:-]*$/i.test(model) && usedModel(model);
  const qwen = models.filter(canUnload);
  if (!qwen.length) {
    throw new Error('Another local model is using the GPU.');
  }
  for (const model of qwen) await query('/api/generate', { model, keep_alive: 0, stream: false });
  for (let attempt = 0; attempt < 6; attempt++) {
    const remaining = gpuModels(await query('/api/ps'));
    if (!remaining.length || (!remaining.some(canUnload) && await hasRoom())) return;
    await delay(200, undefined, { signal });
  }
  throw new Error('Ollama is still using the GPU.');
}

function synthesize(python, lite, input, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', '-B', path.join(__dirname, 'emotion-synthesis.py'), lite], { windowsHide: true });
    const chunks = [];
    let bytes = 0, failure, force;
    let closed = false;
    const finish = (error, audio) => {
      if (closed) return;
      closed = true;
      clearTimeout(force);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(audio);
    };
    const stop = error => {
      if (failure || closed) return;
      failure = error || new Error('Rumik synthesis was interrupted.');
      child.stdin.destroy(); // The worker watches for EOF, even during model load.
      force = setTimeout(() => {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          if (process.platform === 'win32') execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
          else child.kill('SIGKILL');
        }
      }, 1200);
    };
    const abort = () => stop(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    child.stdin.on('error', error => stop(error));
    child.on('error', error => {
      // A missing Python executable can fail before Node gets a child PID or
      // emits close. Resolve this request deterministically without hanging.
      stop(error);
      finish(error);
    });
    child.stderr.resume();
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) stop(new Error('Emotion Mode returned too much audio.'));
      else if (!failure) chunks.push(chunk);
    });
    child.once('close', code => {
      if (closed) return;
      const audio = Buffer.concat(chunks);
      if (failure) finish(failure);
      else if (code || audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') {
        finish(new Error('Rumik did not return a complete WAV.'));
      } else finish(null, audio);
    });
    if (!failure) child.stdin.write(JSON.stringify(input) + '\n', 'utf8');
  });
}

function register(app, { lane, ollama, lite = process.env.JARVIS_RUMIK_LITE || 'D:/AI-Models/rumik-lite',
  python = process.env.JARVIS_RUMIK_PYTHON || path.join(lite, '../rumik-phase1/.venv-gpu/Scripts/python.exe'),
  ready = () => process.platform === 'win32' && fs.existsSync(python) && fs.existsSync(path.join(lite, 'optimize.py')),
  releaseGpu = releaseOllamaGpu, render = synthesize } = {}) {
  const local = req => /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.get('host') || '') &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    req.get('sec-fetch-site') === 'same-origin';
  app.get('/api/emotion-voice/status', (req, res) => res.set('Cache-Control', 'no-store')
    .json({ available: local(req) && ready() }));
  app.post('/api/emotion-voice', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!local(req)) return res.status(403).json({ error: 'Use Emotion Mode from JARVIS on this laptop.' });
    if (!ready()) return res.status(503).json({ error: 'The local Rumik prototype is unavailable.' });
    const { text, emotion, pace, language } = req.body || {};
    if (typeof text !== 'string' || !text.trim() || text.length > voice.maxText ||
        !voice.emotions.slice(1).includes(emotion) || !voice.paces.includes(pace) || !Object.hasOwn(voice.languages, language)) {
      return res.status(400).json({ error: 'Emotion Mode requires a short reply and valid voice controls.' });
    }
    const controller = new AbortController();
    // Incoming request streams close when their body is fully received. A
    // response can also emit close *after* the WAV was sent normally; neither
    // should interrupt synthesis. Only abort when the client disconnects
    // before the response has completed.
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', close);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]);
    let lease;
    const preempt = () => controller.abort();
    try {
      // A reply may finish just before a short background embedding releases its slot.
      for (let attempt = 0; !lease && attempt < 21; attempt++) {
        signal.throwIfAborted();
        lease = lane.reserve();
        if (!lease && attempt < 20) await delay(250, undefined, { signal });
      }
      if (!lease) return res.status(409).json({ error: 'Local AI is busy. Try again after it finishes.' });
      lease.controller.signal.addEventListener('abort', preempt, { once: true });
      await releaseGpu(ollama, signal, fetch, lane.usedModel);
      const { accent } = voice.delivery(text, { emotionLanguage: language });
      const audio = await render(python, lite, { text, emotion, pace, accent }, signal);
      signal.throwIfAborted();
      res.type('audio/wav').send(audio);
    } catch (error) {
      const timedOut = signal.reason?.name === 'TimeoutError' || error.name === 'TimeoutError';
      if (!signal.aborted || timedOut) console.warn('[emotion-voice]', timedOut ? 'Local synthesis timed out.' : error.message);
      if (!res.destroyed && !res.headersSent) res.status(503).json({ error: lease?.controller.signal.aborted ? 'Local AI needed the GPU for a new request.'
        : timedOut ? 'Rumik took too long to prepare speech.'
        : error.message === 'Ollama is still using the GPU.' || error.message === 'Another local model is using the GPU.'
          ? 'There is not enough GPU memory available for Rumik.' : 'Rumik could not generate audio.' });
    } finally {
      res.off('close', close);
      lease?.release();
    }
  });
}
module.exports = { createLane, register, releaseOllamaGpu, synthesize };
