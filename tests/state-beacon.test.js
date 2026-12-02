'use strict';
// Regression: a rejected pagehide beacon must fall back to a keepalive POST,
// otherwise a short-lived browser tab silently loses its latest state changes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
const start = source.indexOf('const store = (() => {');
const closing = '\n})();';
const end = source.indexOf(closing, start);
assert.ok(start >= 0 && end > start, 'Locate actual browser state store');
const implementation = source.slice(start, end + closing.length);

function fixture(beaconMode) {
  const events = {};
  const posts = [];
  const beacons = [];
  const warnings = [];
  const sandbox = {
    TAB_ID: 'test-tab',
    window: { JARVIS_STATE: { 'jarvis.migrated': true } },
    localStorage: { getItem: () => null, setItem() {}, get length() { return 0; } },
    document: { visibilityState: 'visible', addEventListener: (name, listener) => { events[name] = listener; } },
    addEventListener: (name, listener) => { events[name] = listener; },
    navigator: { sendBeacon: (url, payload) => {
      beacons.push({ url, payload });
      if (beaconMode === 'throw') throw new Error('simulated queue error');
      return beaconMode === 'accept';
    } },
    fetch: async (url, options) => {
      posts.push({ url, options });
      return { ok: true, json: async () => ({}) };
    },
    Blob, setTimeout, clearTimeout,
    console: { warn: (...args) => warnings.push(args.join(' ')) }
  };
  vm.runInNewContext(implementation + '\nthis.subject = store;', sandbox, { timeout: 1000 });
  return { ...sandbox, events, posts, beacons, warnings, store: sandbox.subject };
}

(async () => {
  let assertions = 0;
  for (const mode of ['reject', 'throw']) {
    const state = fixture(mode);
    state.store.set('jarvis.todos', [{ id: 'one', text: 'Persist me' }]);
    state.events.pagehide();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.beacons.length, 1);
    assert.equal(state.posts.length, 1, mode + ': keepalive fetch was not attempted');
    assert.equal(state.posts[0].url, 'api/state');
    assert.equal(state.posts[0].options.keepalive, true);
    assert.equal(JSON.parse(state.posts[0].options.body).set['jarvis.todos'][0].text, 'Persist me');
    assertions += 5;
  }
  const accepted = fixture('accept');
  accepted.store.set('jarvis.todos', [{ id: 'two' }]);
  accepted.events.pagehide();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(accepted.beacons.length, 1);
  assert.equal(accepted.posts.length, 0, 'do not duplicate an accepted beacon with fetch');
  assertions += 2;
  console.log('state-beacon: ' + assertions + '/' + assertions);
})().catch(error => { console.error(error); process.exitCode = 1; });
