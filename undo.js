'use strict';
/* "Undo that": a short stack of reversible actions. Each handler in the page pushes { label, undo() } after it has done
   something it knows how to reverse (a deleted to-do, a moved file, a volume change, a cleared chat…). "undo" (or the
   chip that appears for 30 seconds) runs the newest one. Entries expire after 30 minutes, at most 20 are kept.
   Not undoable (and never pushed): shutdown/restart/sleep, sent messages, git commits, coding-AI prompts.
   Entries made while a multi-step plan runs carry that run's id (setRun), so "undo that task" can reverse a whole
   plan, newest step first (undoRun). */
const RUN_ID = /^AGT-\d{8}-\d{3,6}$/;   // a plan run's id: restored entries keep it, so "undo that task" still works after a reload
function createUndo({ now = () => Date.now(), ttl = 30 * 60e3, max = 40, getTurnId = () => typeof AdaptiveNLU !== 'undefined' ? AdaptiveNLU.activeTurnId() : null } = {}) {
  const stack = [];
  const expired = {};   // run id → how many of its entries timed out (so a task undo can say so)
  let listener = null, curRun = null;
  const fresh = () => { const t = now(); while (stack.length && t - stack[0].t > ttl) { const e = stack.shift(); if (e.run) expired[e.run] = (expired[e.run] || 0) + 1; } };
  function push(label, fn) {
    if (typeof fn !== 'function') return;
    stack.push({ label: String(label || 'that'), fn, t: now(), run: curRun, learningTurn:getTurnId() });
    while (stack.length > max) stack.shift();
    if (listener) listener('push', label);
  }
  // Puts back actions from an earlier page session (the server keeps how to reverse file actions, undolog.js), keeping their ORIGINAL times so the 30
  // minutes still count from when they happened. Quiet: no "Undo" chip pops up. → how many were taken.
  function restore(items) {
    const t = now(); let n = 0;
    for (const it of items || []) {
      if (!it || typeof it.fn !== 'function' || !Number.isFinite(it.t) || t - it.t > ttl || it.t > t + 60e3) continue;
      stack.push({ label: String(it.label || 'that'), fn: it.fn, t: it.t, run: RUN_ID.test(it.run) ? it.run : null }); n++;
    }
    stack.sort((a, b) => a.t - b.t);
    while (stack.length > max) stack.shift();
    return n;
  }
  // Runs the newest entry → null when there is nothing, else { label, msg } or { label, error }.
  async function undo() {
    fresh();
    const e = stack.pop();
    if (!e) return null;
    if (listener) listener('undo', e.label);
    const result=await (async()=>{try{return {label:e.label,msg:await e.fn()};}catch(err){return {label:e.label,error:err?.message||'it didn’t work'};}})();
    Object.defineProperty(result,'learningTurn',{value:e.learningTurn});return result;
  }
  // Everything pushed until setRun(null) belongs to this plan run.
  const setRun = id => { curRun = id || null; };
  const countRun = id => stack.filter(e => e.run === id).length;
  // The newest run that still has entries (null when none).
  const lastRun = () => { fresh(); for (let i = stack.length - 1; i >= 0; i--) if (stack[i].run) return stack[i].run; return null; };
  // Reverse a whole run, newest step first. A step that can't be undone is reported and the rest carry on.
  // → null when the run has nothing to undo, else { id, done: [{label,msg}], failed: [{label,error}], expired }.
  async function undoRun(id) {
    fresh();
    const runId = id || lastRun();
    const mine = runId ? stack.filter(e => e.run === runId) : [];
    const gone = runId ? expired[runId] || 0 : 0;
    if (!mine.length && !gone) return null;
    const out = { id: runId, done: [], failed: [], expired: gone };
    const learningTurns = new Set();
    for (const e of mine.reverse()) {
      stack.splice(stack.indexOf(e), 1);
      try { out.done.push({ label: e.label, msg: await e.fn() }); if(e.learningTurn)learningTurns.add(e.learningTurn); } catch (err) { out.failed.push({ label: e.label, error: (err && err.message) || 'it didn’t work' }); }
    }
    delete expired[runId];
    if (listener) listener('undo', 'the whole task');
    Object.defineProperty(out,'learningTurns',{value:[...learningTurns]});
    return out;
  }
  const size = () => { fresh(); return stack.length; };
  const peek = () => { fresh(); return stack.length ? stack[stack.length - 1].label : null; };
  const clear = () => { stack.length = 0; };
  return { push, restore, undo, undoRun, setRun, currentRun: () => curRun, countRun, lastRun, size, peek, clear, onChange: fn => { listener = fn; } };
}

const Undo = createUndo();
// A small "↶ Undo" chip for 30 seconds after a reversible action (page only).
if (typeof document !== 'undefined') {
  let chip = null, timer = null;
  const hide = () => { clearTimeout(timer); if (chip) chip.classList.remove('open'); };
  Undo.onChange((kind, label) => {
    if (kind !== 'push') { hide(); return; }
    if (!chip) {
      chip = document.createElement('button'); chip.id = 'undoChip'; chip.type = 'button';
      chip.onclick = () => { hide(); if (typeof runUndo === 'function') runUndo(); };
      document.body.appendChild(chip);
    }
    chip.textContent = '↶ Undo · ' + label; chip.title = 'Undo: ' + label;
    chip.classList.add('open'); clearTimeout(timer); timer = setTimeout(hide, 30000);
  });
}
if (typeof module !== 'undefined') module.exports = { createUndo, Undo };
