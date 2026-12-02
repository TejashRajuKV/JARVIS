'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const voice = require('../emotion-voice');
const { createLane, register, releaseOllamaGpu } = require('../emotion-synthesis');

async function main() {
  assert.equal(voice.command('please turn on emotion mode.'), true);
  assert.equal(voice.command('turn emotion mode off'), false);
  assert.equal(voice.command('Could you turn off emotion mode please?'), false);
  for (const text of ['how do I turn on emotion mode?', 'do not turn on emotion mode', 'enable emotional intelligence']) {
    assert.equal(voice.command(text), null);
  }
  for (const [lang, phrase] of Object.entries({ hi: 'नमस्ते', te: 'నమస్కారం', ta: 'வணக்கம்', kn: 'ನಮಸ್ಕಾರ', en: 'Good morning' })) {
    assert.equal(voice.delivery(phrase, {}).language, lang);
  }
  assert.equal(voice.delivery('Namaskaaram', { emotionLanguage: 'te' }).accent, 'Telugu');
  assert.match(voice.delivery('வணக்கம். ನಮಸ್ಕಾರ. Hello.', {}).accent, /Tamil and Kannada and Indian English/);
  assert.equal(voice.delivery('Good morning', {}).emotion, 'happy');
  assert.equal(voice.delivery('Congratulations!', {}, { signal: { mood: 'anxious', confidence: .9 } }).emotion, 'professional');
  assert.equal(voice.delivery('Hello', { emotionTone: 'sad', emotionPace: 'slow' }).pace, 'slow');
  assert.equal(voice.delivery('Hello', { emotionTone: 'sad' }).emotion, 'sad');

  const calls = [];
  let loaded = [{ name: 'qwen3.5:4b', size_vram: 1024 }, { name: 'on-cpu', size_vram: 0 }];
  const ollama = async (url, { body }) => {
    if (!body) return Response.json({ models: loaded });
    calls.push(JSON.parse(body));
    loaded = loaded.filter(model => model.name !== calls.at(-1).model);
    return Response.json({ done: true });
  };
  const allowedModel = name => name === 'qwen3.5:4b';
  const gpuMemory = async () => loaded.some(model => model.name === 'qwen3.5:4b' && model.size_vram) ? 1800 : 4500;
  loaded.push({ name: 'nomic-embed-text:latest', size_vram: 350 });
  await releaseOllamaGpu('http://127.0.0.1:11434', new AbortController().signal, ollama, allowedModel, gpuMemory);
  assert.deepEqual(calls, [{ model: 'qwen3.5:4b', keep_alive: 0, stream: false }]);
  loaded.push({name: 'another-model', size_vram: 4096});
  await assert.rejects(releaseOllamaGpu('http://127.0.0.1:11434', new AbortController().signal, ollama, allowedModel, async () => 1000), /Another local model/);
  assert.equal(calls.length, 1);
  loaded = [{ name: 'qwen3.5:4b', size_vram: 1024 }];
  await assert.rejects(releaseOllamaGpu('http://127.0.0.1:11434', new AbortController().signal, ollama, undefined, async () => 1000), /Another local model/);
  assert.equal(calls.length, 1);

  let received, blocked, began;
  const lane = createLane();
  const app = express();
  app.use(express.json());
  register(app, { lane, ollama: 'http://ollama', ready: () => true,
    releaseGpu: async () => {},
    render: async (_python, _lite, input, signal) => {
      received = input;
      if (input.text === 'Fail') throw new Error('Test synthesis failure');
      if (input.text === 'Hold') {
        await new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => { blocked = true; reject(signal.reason); }, { once: true });
          began();
        });
      }
      return Buffer.from('RIFF fake test WAV');
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/emotion-voice';
  const headers = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };
  function speak(text, options = {}) {
    return fetch(url, { method: 'POST', headers, body: JSON.stringify({
      text, emotion: 'sad', pace: 'slow', language: 'kn', ...options.body,
    }), signal: options.signal });
  }
  try {
    assert.equal((await fetch(url + '/status')).status, 200);
    assert.equal((await (await fetch(url + '/status')).json()).available, false);
    assert.equal((await (await fetch(url + '/status', { headers })).json()).available, true);
    assert.equal((await speak('invalid', { body: { emotion: 'xyz' } })).status, 400);
    assert.equal((await speak('x'.repeat(361))).status, 400);
    const reply = await speak('Namaskara');
    assert.equal(reply.headers.get('content-type'), 'audio/wav');
    assert.equal(reply.headers.get('cache-control'), 'no-store');
    assert.deepEqual(received, { text: 'Namaskara', emotion: 'sad', pace: 'slow', accent: 'Kannada' });
    assert.equal((await speak('Fail')).status, 503);

    const release = lane.enter();
    assert.equal((await speak('Busy')).status, 409);
    release();
    // A completed speech lease must not clear the lease held by another reply.
    const firstLease = lane.reserve();
    assert.ok(firstLease);
    firstLease.release();
    const nextLease = lane.reserve();
    assert.ok(nextLease);
    firstLease.release();
    assert.equal(lane.reserve(), null, 'releasing an old speech lease must not free the current one');
    nextLease.release();
    const fresh = lane.reserve();
    assert.ok(fresh, 'the current lease can be released');
    fresh.release();
    const started = new Promise(resolve => { began = resolve; });
    const holding = speak('Hold');
    await started;
    const background = lane.enter('nomic-embed-text', { background: true });
    assert.equal(blocked, undefined);
    const localComputeRelease = await lane.enter();
    assert.equal(blocked, true);
    assert.equal((await holding).status, 503);
    localComputeRelease();
    (await background)();

    const restart = new Promise(resolve => { began = resolve; });
    const controller = new AbortController();
    blocked = false;
    const cancel = speak('Hold', { signal: controller.signal });
    await restart;
    controller.abort();
    await assert.rejects(cancel, { name: 'AbortError' });
    const waitForRelease = await lane.enter();
    assert.equal(blocked, true);
    waitForRelease();
  } finally { await new Promise(resolve => server.close(resolve)); }
  console.log('Emotion Mode routing, voice settings, HTTP audio, fallback and cancellation passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
