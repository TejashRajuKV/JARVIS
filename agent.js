'use strict';
/* JARVIS agent: routes a request (simple / multi-step / question), builds or asks for a plan, then runs it step by step
   with a permission gate, checks that each operation really happened, and records every run with an execution id.
   The server (agent-tools.js) is the authority for which tools exist, their argument limits and their permission
   tier; this file only enforces what the server returns. Uses globals from script.js at call time. */
const Agent = (() => {
  /* ---------- registry (from the server) ---------- */
  let REG = null;
  async function registry() {
    if (REG) return REG;
    const j = await getJSON('/agent/tools');
    if (j && j.tools) REG = j;
    return REG;
  }
  // [tier, reason] for a rule-engine intent (split commands, routines).
  function tierFor(intent, text) {
    if (!REG) return ['unknown', 'The permission list could not be loaded (is the backend running?).'];
    if (REG.noNesting.includes(intent)) return ['nested', 'Routines have to be run on their own.'];
    if (intent === 'RADIO' && /\boff\b/.test(text || '') && /wi-?fi|wireless/.test(text || '')) return REG.intents.WIFI_OFF;
    return REG.intents[intent] || ['safe', ''];
  }

  /* ---------- router (plain code) ---------- */
  const QUESTION = /^(what|what's|whats|why|how|who|whom|whose|when|where|which|can|could|should|would|is|are|am|was|were|do|does|did|will|have|has|tell me (about|why|how|what|who)|explain|define|describe|compare)\b/;
  const THING = '(?:a |an |the |new |my )*(?:\\w+ )?(?:folder|directory|file|note|routine|timer|reminder|to-?do|task|deadline|class|snippet)';
  const ACTION = new RegExp('^(?:open|close|launch|quit|exit|start|stop|set|turn|switch|add|remind|play|pause|resume|mute|unmute|lock|search|google|run|save|copy|paste|block|maximi[sz]e|minimi[sz]e|snap|put|cancel|increase|decrease|raise|lower|dim|brighten|enable|disable|prepare|get (?:me )?ready|install|uninstall|download|format|send|email|delete|erase|wipe|change|update|upgrade|show desktop|take (?:a )?screenshot|read my screen|git (?:status|pull|commit)|(?:create|make|new) ' + THING + ')\\b');
  const DESKTOP_ACTION = /^(inspect|click|fill)\b/;
  const isAction = t => (ACTION.test(t) || DESKTOP_ACTION.test(t)) && !/\?$/.test(t);
  const isQuestion = t => (QUESTION.test(t) || /\?$/.test(t)) && !ACTION.test(t) && !DESKTOP_ACTION.test(t);
  // Wider than isAction, only for handing a phrase the rules didn't understand to the AI planner (which returns
  // "not an action" → normal chat when it isn't one): requests with no command verb that still name something
  // JARVIS controls ("volume a bit lower", "i want the brightness higher"), or a schedule ("pay fees every year in
  // july"). Statements about yourself ("i go to the gym every day") and questions stay with chat.
  const CONTROLLABLE = /\b(volume|sound|brightness|screen|wi-?fi|bluetooth|timer|reminder|alarm|focus|pomodoro|to-?do|task list|attendance|dark mode|light mode|theme)\b/;
  const SCHEDULE = /\b(every|each) (day|week|month|year|morning|evening|night|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b|\b(daily|weekly|monthly|yearly|annually)\b|\bat \d{1,2}(:\d\d)?\s*(am|pm)\b/;
  const wantsAction = t => isAction(t) || (!isQuestion(t) && !/^(i|we|he|she|they|it|my|our)\b(?! (?:want|need|would like)\b)/.test(t) && (CONTROLLABLE.test(t) || SCHEDULE.test(t)));
  // "a, b and c" / "a then b" / "a and b" (only when b starts a new command)
  const SPLIT = new RegExp('\\s*(?:,|;|\\band then\\b|\\bthen\\b|\\bafter that\\b)\\s*|\\s+and\\s+(?=' + ACTION.source.slice(1) + ')', 'i');
  const cls = x => NLU.classify(NLU.normalize(x, settings.wakeWord), ctx);
  const known = p => p.intent !== 'CONVERSATION' && p.confidence >= (NLU.FAST_PATH_CONFIDENCE ?? .85);
  // "set volume to 30 and tell me a joke": also split on "and" when both sides are commands JARVIS knows —
  // but never inside one command's content ("remind me to buy milk and eggs", "search for tom and jerry").
  function splitAnd(chunk) {
    const re = /\s+and\s+/gi; let m;
    while ((m = re.exec(chunk))) {
      const left = chunk.slice(0, m.index).trim(), right = chunk.slice(m.index + m[0].length).trim();
      if (left.split(' ').length < 2 && !known(cls(left))) continue;
      const starts = ACTION.test(right) || /^(tell|give|show|list|check|what|what's|whats|how|how's|who|when|where|which|is|are|do|does|read|take|remind|mute|unmute|lock)\b/.test(right);
      // "volume 30 and dark mode": neither side starts with a verb, but each is a whole command on its own. Joined,
      // one of them was silently dropped. Only for short device/setting commands (no content that could contain "and").
      const bothSettings = [left, right].every(x => x.split(' ').length <= 4 && /^(VOLUME_\w+|BRIGHTNESS|DARK_MODE|RADIO|THEME_SET|SYS_LOCK|SCREENSHOT|FOCUS_START|BLOCK_DISTRACTIONS)$/.test(cls(x).intent) && known(cls(x)));
      if ((starts && known(cls(right)) && (known(cls(left)) || ACTION.test(left))) || bothSettings) return [left, ...splitAnd(right)];
    }
    return [chunk];
  }
  function parts(text) {
    const raw = String(text || '').split(SPLIT).map(x => x && x.trim().replace(/^and\s+/i, '').replace(/[.]+$/, '')).filter(x => x && x.length > 1);
    const out = raw.flatMap(splitAnd);
    return typeof expandSteps === 'function' ? expandSteps(out) : out;
  }
  // Commands whose content is itself a list of things ("create a routine called X: a, b, c", "take a note: a, then b")
  // are one command, never a plan.
  // The same goes for a request to a coding AI ("open vs code in X, create main.py and tell copilot to …"), for
  // "when X happens, do Y" triggers, and for a study plan ("exam on 12 Feb, topics: OS, DBMS, CN").
  const WHOLE = new Set(['ROUTINE_CREATE', 'ROUTINE_SCHEDULE', 'WRITE_FILE', 'NOTE_APPEND', 'DRAFT_COPY', 'REMEMBER', 'CODE_ASK', 'TRIGGER_CREATE', 'STUDY_PLAN']);
  // → { kind:'multi'|'simple'|'question', parts, classified, allKnown }
  // "I'm going to study. Set the volume to 30, …": a stated intention before the commands is the plan's goal,
  // not a step. Only for goal words (never "I need to open chrome, …"), and only when commands follow.
  const GOAL_RE = /^(?:(?:ok(?:ay)?|alright|so|hey|right)[, ]+)?(?:i'?m going to|i am going to|i'?m gonna|i need to|i have to|i want to|it'?s time to|time to|let'?s)\s+((?:study|focus|work|code|revise|revision|practi[sc]e|concentrate|learn|relax)(?:\s+[a-z0-9+#]+){0,3}?)\s*[.!:;,]\s+(?=\S)/;
  function splitGoal(s) {
    const m = GOAL_RE.exec(s);
    return m ? { goal: cap(m[1].trim()), rest: s.slice(m[0].length) } : { goal: '', rest: s };
  }
  function route(text) {
    const full = NLU.normalize(text, settings.wakeWord).text;
    if (isQuestion(full)) return { kind: 'question' };
    const g = splitGoal(full), s = g.rest;
    const ps = parts(s);
    if (ps.length >= 2 && ps.length <= 8) {
      const classified = ps.map(x => { const n = NLU.normalize(x, settings.wakeWord); const p = NLU.classify(n, ctx); p.original = n.original; p.step = x; return p; });
      // A WHOLE command's content may itself list actions ("take a note: a, then b", "when X, do Y").
      // But when the FIRST chunk is already a complete command of its own ("create a folder… and create a file…"),
      // the split is genuine — only veto via the full text when the first chunk is not a command at all.
      const fullIntent = NLU.classify(NLU.normalize(text, settings.wakeWord), ctx).intent;
      if (WHOLE.has(classified[0].intent) || (!known(classified[0]) && WHOLE.has(fullIntent))) return { kind: 'simple' };
      // "open vs code and the directory should be dsa sprint folder" is one command (VS Code at that folder).
      if (NLU.editorFolder(s)) return { kind: 'simple' };
      const actions = classified.filter(p => isAction(NLU.normalize(p.step).text) || known(p));
      if (actions.length >= 2) return { kind: 'multi', parts: ps, classified, allKnown: classified.every(known), goal: g.goal };
    }
    return { kind: 'simple' };
  }

  /* ---------- run records ---------- */
  const ANSWER_INTENTS = new Set([
    'ACCOUNT_READ',
    'DESKTOP_WINDOWS', 'DESKTOP_INSPECT',
    'READ_FILE', 'LIST_FILES', 'COUNT_FOLDERS', 'LIST_TODOS', 'LIST_DEADLINES', 'NEXT_CLASS',
    'WEATHER', 'SYS_BATTERY', 'SYS_ALL', 'SYS_PROCESSES', 'SYS_NETWORK', 'GIT_STATUS', 'OLLAMA_MODELS',
    'RESEARCH', 'ASK_FILES', 'SUMMARISE_FILE', 'BRIEFING', 'PLAN_DAY', 'PRODUCTIVITY_REPORT',
    'ATTENDANCE_REPORT', 'BUNK_CHECK', 'CGPA_REPORT', 'DISTANCE', 'DIRECTIONS', 'CONTESTS',
  ]);
  // Requested answers stay in the task reply. Checkpoints store status and arguments separately.
  function keepAnswer(step, reply) {
    if (!ANSWER_INTENTS.has(step.intent) || !reply || reply.error || reply.askLLM) return;
    const card = Array.isArray(reply.card) ? reply.card
      .filter(row => Array.isArray(row) && row.length >= 2)
      .map(([label, value]) => String(label) + ' — ' + String(value)).join('\n') : '';
    const answer = [reply.text, card].filter(value => typeof value === 'string' && value.trim()).join('\n\n');
    if (!answer) return;
    step.output = answer.length > 6000 ? answer.slice(0, 6000) + '\n\n_Result shortened for this task reply._' : answer;
  }
  const RUNS_KEY = 'jarvis.agentRuns';
  function newId() {
    const d = new Date(), day = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    const c = store.get('jarvis.agentCounter', {});
    const n = (c.day === day ? c.n : 0) + 1;
    store.set('jarvis.agentCounter', { day, n });
    return 'AGT-' + day + '-' + String(n).padStart(3, '0');
  }
  // A run is saved when it starts, after every step and when it ends (same id → replaced), so a restart mid-task leaves a record of what happened.
  function saveRun(rec) {
    const runs = store.get(RUNS_KEY, []);
    const checkpoint = {
      ...rec,
      ...(typeof AgentContext !== 'undefined' ? { summary: AgentContext.compact(rec.steps) } : {}),
      checkpointVersion: 1,
      updated: Date.now(),
      steps: (Array.isArray(rec.steps) ? rec.steps : []).slice(0, 64).map((step, index) => ({
        id: String(step.id || ('step_' + (index + 1))).slice(0, 80),
        tool: String(step.tool || step.intent || '').slice(0, 80),
        args: step.args && typeof step.args === 'object' && !Array.isArray(step.args) ? step.args : {},
        tier: String(step.tier || 'unknown').slice(0, 20),
        status: ['verified','unverified','failed','declined','blocked','notrun','skipped','running'].includes(step.status) ? step.status : 'notrun',
        verified: step.status === 'verified',
        note: String(step.note || '').slice(0, 500),
        reason: String(step.reason || '').slice(0, 300),
        label: String(step.label || step.tool || step.intent || 'Task step').slice(0, 160),
        ms_execute: Number.isFinite(Number(step.ms_execute)) ? Number(step.ms_execute) : null,
        ms_verify: Number.isFinite(Number(step.ms_verify)) ? Number(step.ms_verify) : null,
        asked: !!step.asked,
        undoable: Math.max(0, Math.min(100, Number(step.undoable) || 0))
      }))
    };
    const at = runs.findIndex(r => r && r.id === checkpoint.id);
    if (at >= 0) runs[at] = checkpoint; else runs.push(checkpoint);
    while (runs.length > 50) runs.shift();
    store.set(RUNS_KEY, runs);
  }
  // Runs executing in this page.
  // Read-only checkpoint summary. It never returns executable arguments for replay.
  function recoverySummary(id) {
    const wanted = String(id || '').trim().toUpperCase();
    const runs = store.get(RUNS_KEY, []);
    const rec = wanted
      ? runs.find(r => r && String(r.id || '').toUpperCase() === wanted)
      : runs.slice().reverse().find(r => r && r.interrupted);
    if (!rec) return { ok: false, error: 'No matching saved task checkpoint was found.' };
    const steps = Array.isArray(rec.steps) ? rec.steps : [];
    const completed = steps.filter(s => ['verified', 'unverified'].includes(s.status)).length;
    const failed = steps.filter(s => s.status === 'failed').length;
    const pending = steps.filter(s => ['notrun', 'skipped', 'blocked', 'declined', 'running'].includes(s.status)).length;
    const status = rec.interrupted ? 'interrupted' : rec.running ? 'running' :
      failed ? (completed ? 'partial' : 'failed') : pending ? 'partial' : rec.cancelled ? 'cancelled' : 'completed';
    return {
      ok: true,
      checkpoint: {
        id: String(rec.id || '').slice(0, 80),
        goal: String(rec.goal || '').slice(0, 300),
        status,
        checkpointVersion: Number(rec.checkpointVersion) || 0,
        updated: Number(rec.updated || rec.at) || 0,
        completedSteps: completed,
        failedSteps: failed,
        pendingSteps: pending,
        steps: steps.slice(0, 64).map((s, index) => ({
          index: index + 1,
          label: String(s.label || s.tool || 'Task step').slice(0, 160),
          status: ['verified','unverified','failed','declined','blocked','notrun','skipped','running'].includes(s.status) ? s.status : 'notrun',
          verified: s.status === 'verified',
          note: String(s.note || '').slice(0, 300)
        }))
      }
    };
  }

  // Runs executing in this page. A running record is refreshed every minute; one not refreshed for 3 minutes belongs to a page that
  // closed or restarted mid-task, so it is marked interrupted: the steps it recorded happened, the rest never ran.
  const active = new Set(), STALE_RUN_MS = 3 * 60e3;
  function cancel(id) { let n = 0; for (const r of active) if (!id || r.id === id) { r.cancelled = true; n++; } return n; }
  function sweepInterrupted(now = Date.now()) {
    const runs = store.get(RUNS_KEY, []), mine = new Set([...active].map(r => r.id)), hit = [];
    for (const r of runs) if (r && r.running && !mine.has(r.id) && now - (r.updated || r.at || 0) > STALE_RUN_MS) {
      r.running = false; r.interrupted = true;
      for (const st of r.steps || []) if (!st.status) st.status = 'notrun';
      hit.push(r);
    }
    if (hit.length) store.set(RUNS_KEY, runs);
    return hit;
  }
  const lastRuns = (n = 5) => store.get(RUNS_KEY, []).slice(-n).reverse();

  /* ---------- verification (specific operation, plain code) ---------- */
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function appState(app) {
    const r = await callTool('/tool/runningApps', { apps: [app] });
    if (r.error || !Array.isArray(r.checked) || !r.checked.includes(app)) return null;   // can't tell
    return r.running.includes(app);
  }
  // A dev server JARVIS started: still alive, and answering HTTP on its port? A server that died right after
  // "starting" is a failure; one that is alive but not answering yet is reported as unchecked, never as a ✓.
  // A server that can't be asked (older server, mocked tool) keeps the old "running" note.
  async function checkProcess(name, which, port) {
    const label = port ? which + ' on port ' + port : which;
    for (let i = 0; i < 3; i++) {
      const st = await callTool('/tool/processStatus', { name, which });
      if (!st || st.error || typeof st.found !== 'boolean') return { status: 'unverified', note: 'could not check whether the ' + label + ' is running' };
      if (!st.found || st.alive === false) return { status: 'failed', note: which + ' stopped right after starting' + (st.tail ? ': ' + lastLine(st.tail) : '') };
      if (st.responding === true) return { status: 'verified', note: label + ' is answering' };
      if (st.responding === null) return { status: 'unverified', note: which + ' running (no port to check)' };
      await wait(1200);
    }
    return { status: 'unverified', note: which + ' running, but port ' + port + ' isn’t answering yet' };
  }
  // The most telling line of a process's output for a one-line note: the last line that names an error, else the
  // last line that isn't stack-trace noise.
  const lastLine = t => {
    const L = String(t || '').split(/\r?\n/).map(x => x.trim()).filter(x => x && !/^at\s|^\^+$|^node:internal|^Node\.js v\d|^npm (?:ERR!|error) (?:A complete log|code|path|errno|syscall)/.test(x));
    return (L.filter(x => /error|cannot|can't|failed|not found|denied|refused|missing|invalid/i.test(x)).pop() || L.pop() || '').slice(0, 160);
  };
  // Before-state for checks that need it (open/close app).
  async function before(step) {
    if (step.check === 'app_started' || step.check === 'app_closed' || step.intent === 'OPEN_APPLICATION' || step.intent === 'CLOSE_APPLICATION') {
      const app = step.args && step.args.app || (NLU.findApp(step.text || '') || {}).k;
      return app ? { app, running: await appState(app) } : null;
    }
    return null;
  }
  // → { status:'verified'|'failed'|'unverified', note }
  async function verify(step, res, pre) {
    const one = Array.isArray(res) ? res[0] : res;
    const op = one && one.op;
    const nameOf = k => (NLU.appByKey(k) || { n: k }).n;
    try {
      if (op?.kind === 'revision_sheet') return { status: 'verified', note: op.reminded ? 'Read back the saved sheet and confirmed the reminder time.' : 'Read back the saved sheet.' };
      if (op?.kind === 'ollama_inventory') return { status: op.complete ? 'verified' : 'unverified',
        note: op.complete ? 'Read the requested lists directly from Ollama.' : 'Ollama returned only part of the requested inventory.' };
      if (op && op.kind === 'desktop') return {status:op.verified ? 'verified' : 'unverified',note:op.note || 'Inspect the application to check the result.'};
      if (op && op.kind === 'todo') return todos.some(t => t.id === op.id) ? { status: 'verified', note: 'to-do saved' } : { status: 'failed', note: 'the to-do is not in the list' };
      if (op && op.kind === 'timer') return timers.some(t => t.id === op.id) ? { status: 'verified', note: 'timer running' } : { status: 'failed', note: 'the timer is not running' };
      if (op && op.kind === 'reminder') return reminders.some(r => r.id === op.id) ? { status: 'verified', note: 'reminder saved' } : { status: 'failed', note: 'the reminder was not saved' };
      if (op && op.kind === 'file') {
        const r = await callTool('/agent/exists', { name: op.name });
        return r.exists ? { status: 'verified', note: (op.existed ? 'already existed: ' : 'exists: ') + op.name } : { status: 'failed', note: op.name + ' was not found' };
      }
      if (op && op.kind === 'focus_kept') return focus && focus.min === op.min ? { status: 'verified', note: 'a ' + op.min + '-minute session was already running (' + op.left + ' min left) — kept it' } : { status: 'failed', note: 'no focus session is running' };
      if (op && op.kind === 'distractions') {
        if (!op.closed.length) return { status: 'verified', note: 'no distracting apps were open' };
        await wait(800);
        const states = await Promise.all(op.closed.map(appState));
        const still = op.closed.filter((k, i) => states[i] === true).map(nameOf);
        if (still.length) return { status: 'failed', note: still.join(', ') + ' still running' };
        return states.some(x => x === null) ? { status: 'unverified', note: 'close command sent (can’t check every app)' } : { status: 'verified', note: 'closed ' + op.closed.map(nameOf).join(', ') };
      }
      if (op && op.kind === 'project') return { status: 'verified', note: 'found: ' + op.name };
      if (op && op.kind === 'attendance') return { status: 'verified', note: 'attendance saved for ' + op.subject };
      if (op && op.kind === 'marks') return { status: 'verified', note: 'result saved: ' + op.title };
      if (op && op.kind === 'process') return checkProcess(op.name, op.which, op.port);
      if (op && op.kind === 'process_stopped') return { status: 'verified', note: op.which + ' stopped' };
      if (op && op.kind === 'browser_url') return { status: op.guessed ? 'unverified' : 'verified', note: 'opened ' + op.url };
      if (op && op.kind === 'toolchain_check') return { status: op.found ? 'verified' : 'failed', note: op.found ? op.label + ' found' : op.label + ' not found — I don’t install software myself; install it and try again' };
      if (op && op.kind === 'extension_check') return { status: 'unverified', note: op.found ? 'extension installed' : 'extension not installed (not blocking)' };
      const intent = step.intent;
      if ((intent === 'OPEN_APPLICATION' || intent === 'CLOSE_APPLICATION') && pre && pre.app) {
        const nm = nameOf(pre.app);
        if (pre.running === null) return { status: 'unverified', note: 'command sent (' + nm + ' can’t be checked)' };
        const opening = intent === 'OPEN_APPLICATION';
        if (opening && pre.running) { await wait(300); return (await appState(pre.app)) ? { status: 'verified', note: 'command sent · ' + nm + ' is running (it was already open)' } : { status: 'failed', note: nm + ' is not running' }; }
        if (!opening && !pre.running) return { status: 'failed', note: nm + ' was not running' };
        for (const ms of [1500, 2500]) { await wait(ms); const now = await appState(pre.app); if (now === opening) return { status: 'verified', note: opening ? nm + ' started' : nm + ' closed' }; }
        return { status: 'failed', note: opening ? nm + ' doesn’t seem to have started' : nm + ' is still running' };
      }
      // Target values: from validated args (model plans) or from the command text (rule-engine steps).
      const args = step.args || {}, txt = String(step.text || '').toLowerCase();
      const level = args.level !== undefined ? +args.level : (/\b(?:to|at)\s+(\d{1,3})\s*%?/.exec(txt) || [])[1];
      if (intent === 'VOLUME_SET' && level !== undefined) {
        const r = await callTool('/sys/volume', {});
        return r.level !== undefined && Math.abs(r.level - level) <= 2 ? { status: 'verified', note: 'volume is ' + r.level + '%' } : { status: 'failed', note: 'volume reads ' + r.level + '%' };
      }
      if (intent === 'BRIGHTNESS' && level !== undefined) {
        const r = await callTool('/sys/brightness', {});
        return r.level !== undefined && Math.abs(r.level - level) <= 1 ? { status: 'verified', note: 'brightness is ' + r.level + '%' } : { status: 'failed', note: 'brightness reads ' + r.level + '%' };
      }
      const darkWanted = args.on !== undefined ? !!args.on : /\blight\b|\bdark mode off\b|\bturn off dark\b/.test(txt) ? false : /\bdark\b/.test(txt) ? true : undefined;
      if (intent === 'DARK_MODE' && darkWanted !== undefined) {
        const r = await callTool('/sys/theme', {});
        const want = darkWanted ? 'dark' : 'light';
        return r.mode === want ? { status: 'verified', note: want + ' mode is on' } : { status: 'failed', note: 'Windows is still in ' + r.mode + ' mode' };
      }
      if (intent === 'FOCUS_START') {
        if (!focus) return { status: 'failed', note: 'no focus session is running' };
        const want = +args.minutes || +((/(\d+)[\s-]*(?:minute|min|m)\b/.exec(txt) || [])[1]) || 0;
        if (want && focus.min !== want) return { status: 'failed', note: 'the session is ' + focus.min + ' minutes, not ' + want };
        return { status: 'verified', note: focus.min + '-minute focus session running' };
      }
    } catch (e) { return { status: 'unverified', note: 'check failed: ' + e.message }; }
    return { status: 'unverified', note: '' };
  }

  /* ---------- building steps ---------- */
  // Validated model tool call → a step executeTool understands. Intent and args come from the server.
  function fromTool(v) {
    const m = LLM_TOOLS[v.tool] ? LLM_TOOLS[v.tool](v.args) : {};
    return { id: v.id, tool: v.tool, intent: v.intent, args: Object.assign({}, m.args || {}, v.args), text: (m.text || v.tool.replace(/_/g, ' ') + ' ' + Object.values(v.args).join(' ')).toLowerCase(),
      tier: v.tier, reason: v.reason, check: v.check, serverApproval: v.serverApproval === true, label: labelOf(v.tool, v.args) };
  }
  function fromRule(p, i) {
    const [tier, reason] = tierFor(p.intent, p.text);
    return { id: 'step_' + (i + 1), tool: null, intent: p.intent, args: p.args || {}, text: p.text, original: p.original, confidence: p.confidence, tier, reason, check: null, label: cap(p.step || p.text) };
  }
  function labelOf(tool, args) {
    const a = args || {};
    const nm = k => (NLU.appByKey(k) || { n: k }).n;
    const L = { open_app: () => 'Open ' + nm(a.app), close_app: () => 'Close ' + nm(a.app), set_timer: () => 'Set a ' + Math.round(a.seconds / 60 * 10) / 10 + '-minute timer',
      focus: () => 'Start a ' + (a.minutes || settings.focusMin) + '-minute focus session', create_folder: () => 'Create folder "' + a.name + '"', add_todo: () => 'Add "' + a.text + '" to the to-do list',
      remind: () => 'Remind you to ' + a.text + ' ' + a.when, set_volume: () => 'Set volume to ' + a.level + '%', brightness: () => 'Set brightness to ' + a.level + '%',
      youtube: () => 'Play "' + a.query + '" on YouTube', web_search: () => 'Search Google for "' + a.query + '"', write_note: () => 'Write file "' + a.name + '"', dark_mode: () => (a.on ? 'Dark' : 'Light') + ' mode',
      locate_project: () => 'Locate "' + a.name + '"', start_process: () => 'Start the ' + a.which + ' for "' + a.name + '"',
      stop_process: () => 'Stop the ' + a.which + ' for "' + a.name + '"', open_project_url: () => 'Open "' + a.name + '" in the browser',
      check_compiler: () => 'Check for a ' + cap(a.language) + ' compiler/runtime', check_extension: () => 'Check the ' + cap(a.language) + ' VS Code extension',
      attendance_mark: () => 'Mark ' + cap(a.subject || '') + ' ' + a.status, attendance_report: () => 'Show my attendance',
      bunk_check: () => 'Bunk check for ' + (a.subject || 'my classes'), add_marks: () => 'Save ' + a.title + ': ' + a.gpa + ' GPA, ' + a.credits + ' credits', cgpa_report: () => 'Show my CGPA' };
    return L[tool] ? L[tool]() : cap(tool.replace(/_/g, ' ')) + (Object.keys(a).length ? ' ' + Object.values(a).join(', ') : '');
  }

  /* ---------- planning: merge overlaps, order, dependencies ---------- */
  // Turns the literal list of steps into a coherent plan: one focus session (the one that names a duration wins),
  // closing distractions before the session starts (and without a second timer), and `needs` links so a step whose
  // prerequisite failed is skipped instead of running on a broken result. → { steps, notes }
  const MADE = /^(CREATE_FOLDER|WRITE_FILE)$/, USES = /^(OPEN_IN_EDITOR|OPEN_FOLDER|READ_FILE|RUN_FILE)$/;
  const madeName = s => String((s.args && s.args.name) || (/\b(?:called|named)\s+(.+?)\s*$/.exec(s.text || '') || [])[1] || '').toLowerCase().replace(/^["']|["']$/g, '');
  function optimize(steps) {
    const notes = [];
    steps = steps.slice();
    const focusIdx = steps.map((s, i) => s.intent === 'FOCUS_START' ? i : -1).filter(i => i >= 0);
    if (focusIdx.length > 1) {
      const timed = i => +(steps[i].args || {}).minutes || /\d+[\s-]*(?:minute|min|m)\b/.test(steps[i].text || '');
      const keep = focusIdx.filter(timed).pop() ?? focusIdx[focusIdx.length - 1];
      focusIdx.filter(i => i !== keep).forEach(i => notes.push('“' + steps[i].label + '” is covered by “' + steps[keep].label + '”'));
      steps = steps.filter((s, i) => !focusIdx.includes(i) || i === keep);
    }
    const f = steps.findIndex(s => s.intent === 'FOCUS_START');
    if (f >= 0) {
      steps.forEach(s => { if (s.intent === 'BLOCK_DISTRACTIONS') s.args = Object.assign({}, s.args, { noFocus: true }); });
      const b = steps.findIndex(s => s.intent === 'BLOCK_DISTRACTIONS');
      if (b > f) { const [blk] = steps.splice(b, 1); steps.splice(f, 0, blk); notes.push('closing distractions now happens before the focus session starts'); }
    }
    steps.forEach((s, i) => {
      s.id = 'step_' + (i + 1); s.needs = [];
      if (!USES.test(s.intent)) return;
      const t = String(s.text || '') + ' ' + madeName(s);
      for (let j = i - 1; j >= 0; j--) {
        const e = steps[j], n = MADE.test(e.intent) ? madeName(e) : '';
        if (n && (t.includes(n) || (j === i - 1 && /\b(it|there|that)\b/.test(s.text || '')))) { s.needs.push(e.id); break; }
      }
    });
    return { steps, notes };
  }

  /* ---------- state-aware preview ---------- */
  // Apps "block distractions" closes (shared with its handler in script.js).
  const DISTRACTORS = ['discord', 'steam', 'whatsapp', 'spotify'];
  const minutesOf = s => +((s.args || {}).minutes) || +((/(\d+)[\s-]*(?:minute|min|m)\b/.exec(s.text || '') || [])[1]) || 0;
  // One running-apps query for the whole plan, then a short note per step on what the current state means for it:
  // "already open → reuse", "already closed → skip", "a 25-minute session is running → keep". Apps the server can't
  // check get no note (never a guess).
  async function annotate(steps) {
    const appOf = s => (s.args && s.args.app) || (NLU.findApp(s.text || '') || {}).k;
    const apps = [...new Set(steps.flatMap(s => /^(OPEN|CLOSE)_APPLICATION$/.test(s.intent) ? [appOf(s)] : s.intent === 'BLOCK_DISTRACTIONS' ? DISTRACTORS : s.intent === 'OPEN_IN_EDITOR' ? ['vscode'] : []).filter(Boolean))];
    const r = apps.length ? await callTool('/tool/runningApps', { apps }) : {};
    const checked = new Set(r.checked || []), running = new Set(r.running || []);
    const nm = k => (NLU.appByKey(k) || { n: k }).n;
    for (const s of steps) {
      const k = appOf(s);
      if (s.intent === 'OPEN_APPLICATION' && checked.has(k) && running.has(k)) s.state = 'already open → reuse';
      if (s.intent === 'CLOSE_APPLICATION' && checked.has(k) && !running.has(k)) s.state = 'already closed → skip';
      if (s.intent === 'BLOCK_DISTRACTIONS' && DISTRACTORS.every(d => checked.has(d))) {
        const on = DISTRACTORS.filter(d => running.has(d));
        s.state = on.length ? 'will close ' + on.map(nm).join(', ') : 'nothing open → skip';
      }
      if (s.intent === 'OPEN_IN_EDITOR' && checked.has('vscode') && running.has('vscode')) s.state = 'VS Code is already open → reuse it';
      // A dev server JARVIS already started for this project: the step keeps it instead of starting a second copy.
      if (s.intent === 'START_PROCESS' && s.args && s.args.name && s.args.which) {
        const st = await callTool('/tool/processStatus', { name: s.args.name, which: s.args.which });
        if (st && st.found && st.alive) s.state = 'already running' + (st.port ? ' on port ' + st.port : '') + ' → keep';
      }
      if (s.intent === 'FOCUS_START' && focus && focus.phase === 'focus') {
        const want = minutesOf(s);
        s.state = 'a ' + focus.min + '-minute session is running → ' + (!want || want === focus.min ? 'keep it' : 'replace with ' + want + ' minutes');
      }
    }
  }

  /* ---------- executor ---------- */
  const ICON = { verified: '✓', unverified: '○', failed: '✗', skipped: '⛔', blocked: '⛔', declined: '✕', pending: '·', notrun: '·' };
  function render(run) {
    const head = (run.goal ? '**' + run.goal + '**' : '**Plan**') + ' · `' + run.id + '`';
    const rows = run.steps.map((s, i) => (i + 1) + '. ' + ICON[s.status || 'pending'] + ' ' + s.label + (s.note ? ' — ' + s.note : '') + (s.status === 'notrun' ? ' *(not run)*' : ''));
    let remaining = 18000;
    const answers = [];
    for (const [index, step] of run.steps.entries()) {
      if (!step.output || !['verified', 'unverified'].includes(step.status)) continue;
      if (step.output.length > remaining) {
        answers.push('*Additional results exceed this reply’s display limit. Ask for that step on its own to see its answer.*');
        break;
      }
      remaining -= step.output.length;
      answers.push('### Step ' + (index + 1) + ' · ' + step.label + '\n\n' + step.output);
    }
    return head + '\n' + rows.join('\n') + (run.notes && run.notes.length ? '\n\n*Plan: ' + run.notes.join('; ') + '.*' : '') +
      (answers.length ? '\n\n' + answers.join('\n\n') : '');
  }
  function logTree(run) {
    log('agent', run.id + ' · ' + run.source + (run.ms_plan ? ' · plan ' + (run.ms_plan / 1000).toFixed(1) + 's' : '') + ' · route ' + run.ms_route + 'ms');
    for (const s of run.steps) log(s.status === 'failed' ? 'err' : 'agent', '  ' + s.id + ' ' + (s.tool || s.intent) + (s.args && Object.keys(s.args).length ? JSON.stringify(s.args) : '') + ' · exec ' + (s.ms_execute ?? '–') + 'ms · verify ' + (s.ms_verify ?? '–') + 'ms · ' + ICON[s.status || 'pending'] + ' ' + (s.note || s.status || ''));
  }
  // Steps left in a not-done state (failed, or skipped after a cancel/stop) — safe to retry without touching
  // anything that already succeeded.
  function retryableSteps(run) {
    // A declined/blocked prerequisite must remain a hard stop during retry. Otherwise its dependent
    // steps become runnable when retryRun builds a smaller plan that no longer contains that prerequisite.
    const blocked = new Set(run.steps.filter(s => ['declined','blocked','skipped'].includes(s.status)).map(s => s.id));
    let changed = true;
    while (changed) {
      changed = false;
      for (const s of run.steps) {
        if (s.status === 'notrun' && !blocked.has(s.id) && (s.needs || []).some(id => blocked.has(id))) {
          blocked.add(s.id);
          changed = true;
        }
      }
    }
    return run.steps.filter(s => s.status === 'failed' || (s.status === 'notrun' && !blocked.has(s.id)));
  }
  async function retryRun(run) {
    const steps = freshRecoverySteps(retryableSteps(run));
    if (!steps.length) return { text: 'Nothing to retry.', intent: 'AGENT_RUN', noPersona: true };
    return execute({ goal: run.goal, steps }, { source: run.source, stopOnFail: true });
  }
  function freshRecoverySteps(steps) {
    return structuredClone(steps).map(step => {
      for (const key of ['status', 'note', 'ms_execute', 'ms_verify', 'asked', 'undoable', 'state', 'output']) delete step[key];
      return step;
    });
  }
  // Steps a failure stopped that never needed the failed step, directly or through another stopped step — safe to
  // run on their own ("continue anyway"). The failed step itself is left as it is.
  function continuableSteps(run) {
    const bad = new Set(run.steps.filter(s => ['failed', 'declined', 'blocked', 'skipped'].includes(s.status)).map(s => s.id));
    let grew = true;
    while (grew) {
      grew = false;
      for (const s of run.steps) if (!bad.has(s.id) && s.status === 'notrun' && (s.needs || []).some(id => bad.has(id))) { bad.add(s.id); grew = true; }
    }
    return run.steps.filter(s => s.status === 'notrun' && !bad.has(s.id));
  }
  async function continueRun(run) {
    const steps = freshRecoverySteps(continuableSteps(run));
    if (!steps.length) return { text: 'Nothing left to continue with.', intent: 'AGENT_RUN', noPersona: true };
    return execute({ goal: run.goal, steps }, { source: run.source, stopOnFail: false });
  }
  function recOf(run, running) {
    return { id: run.id, goal: run.goal, source: run.source, at: Date.now(), ms_route: run.ms_route, ms_plan: run.ms_plan || 0, total: run.total, cancelled: !!run.cancelled, ...(running ? { running: true, updated: Date.now() } : {}),
      steps: run.steps.map(s => ({ id: s.id, tool: s.tool || s.intent, args: s.args, tier: s.tier, status: s.status || 'notrun', verified: s.status === 'verified', note: s.note || '', reason: s.reason || '', label: s.label, ms_execute: s.ms_execute ?? null, ms_verify: s.ms_verify ?? null, asked: !!s.asked, undoable: s.undoable || 0 })) };
  }
  function finish(run) {
    active.delete(run); clearInterval(run.beat);
    run.total = Math.round(performance.now() - run.t0);
    run.done = true;
    const failed = run.steps.filter(s => s.status === 'failed').length, ok = run.steps.filter(s => s.status === 'verified' || s.status === 'unverified').length;
    const rec = recOf(run);
    saveRun(rec); logTree(run); bumpStat('agentRuns');
    const retryable = retryableSteps(run);
    const nVer = run.steps.filter(s => s.status === 'verified').length, nUn = run.steps.filter(s => s.status === 'unverified').length;
    const nSkip = run.steps.filter(s => ['notrun', 'skipped', 'declined', 'blocked'].includes(s.status)).length;
    const summary = run.steps.length > 1 ? '\n\n**' + nVer + ' of ' + run.steps.length + ' verified**' + (nUn ? ' · ' + nUn + ' sent but not checkable' : '') + (failed ? ' · ' + failed + ' failed' : '') + (nSkip ? ' · ' + nSkip + ' not run' : '') : (failed ? '\n\n1 step failed.' : '');
    // After a failure the run is left half-done, so offer the three honest ways out: retry what failed, continue with
    // the steps that don't depend on it, or roll back what this run changed that can be reversed (not everything can).
    const broken = failed || run.cancelled || run.steps.some(s => s.status === 'declined');
    const continuable = broken && !run.cancelled ? continuableSteps(run) : [];
    const reversible = broken && typeof Undo !== 'undefined' && Undo.countRun ? Undo.countRun(run.id) : 0;
    const options = [retryable.length && 'retry what didn’t complete', continuable.length && 'continue with the ' + plural(continuable.length, 'step') + ' that don’t depend on it', reversible && 'roll back ' + (reversible === 1 ? 'the 1 reversible change' : 'the ' + reversible + ' reversible changes')].filter(Boolean);
    const tail = (run.cancelled ? '\n\n*Task cancelled.*' : summary) + (options.length > 1 ? '\n*You can ' + options.slice(0, -1).join(', ') + ' or ' + options[options.length - 1] + '.*' : '');
    const actions = [];
    let recovering = false, recovered = false, rolledBack = false;
    const recoveryAction = (label, action, rollback = false) => ({
      label,
      fn: async () => {
        if (recovering || rolledBack || (!rollback && recovered)) return;
        recovering = true;
        // Consume before awaiting so repeated clicks cannot replay side effects, even if a callback fails.
        if (rollback) rolledBack = true;
        else recovered = true;
        try { return await action(); }
        finally { recovering = false; }
      },
    });
    if (retryable.length) actions.push(recoveryAction(run.cancelled ? 'RESUME' : 'RETRY',
      () => retryRun(run).then(res => deliver(res, { intent: 'AGENT_RUN', confidence: 1 }))));
    if (continuable.length) actions.push(recoveryAction('CONTINUE',
      () => continueRun(run).then(res => deliver(res, { intent: 'AGENT_RUN', confidence: 1 }))));
    if (reversible && typeof runUndoTask === 'function') actions.push(recoveryAction('ROLLBACK (' + reversible + ')', () => runUndoTask(run.id), true));
    if (run.steps.length > 1) actions.push({ label: 'INSPECT', fn: () => deliver(inspect(run.id), { intent: 'AGENT_INSPECT', confidence: 1 }) });
    const runStatus = run.cancelled ? 'cancelled' : failed ? (ok ? 'partial' : 'failed') : nSkip || nUn ? 'partial' : 'completed';
    const spokenStatus = runStatus === 'cancelled' ? 'Task cancelled, ' + Persona.sir() + '.'
      : failed ? 'The task has ' + plural(failed, 'problem') + '. ' + plural(ok, 'step') + ' completed.'
      : runStatus === 'partial' ? ['The task is incomplete.', nSkip && plural(nSkip, 'step') + ' did not run.', nUn && 'I could not verify ' + plural(nUn, 'step') + '.'].filter(Boolean).join(' ')
      : 'All done, ' + Persona.sir() + '. ' + plural(ok, 'step') + ' completed.';
    return { runStatus, text: render(run) + tail, speak: spokenStatus,
      intent: 'AGENT_RUN', tool: 'agent', meta: 'AGENT · ' + run.id + ' · ' + (run.ms_plan ? 'plan ' + (run.ms_plan / 1000).toFixed(1) + 's · ' : '') + 'total ' + (run.total / 1000).toFixed(1) + 's', noPersona: true, actions: actions.length ? actions : undefined };
  }
  // A card asking to allow one step (confirm / explicit tier). Resolves true / false.
  // idx: explicit step number for a virtual step built for failure recovery (not itself in run.steps).
  const waitForAnswer = show => typeof awaitAnswer === 'function' ? awaitAnswer(show) : new Promise(show);
  function ask(run, s, idx) {
    const i = idx !== undefined ? idx : run.steps.indexOf(s);
    return waitForAnswer(resolve => {
      jarvisSay({ text: (s.tier === 'explicit' ? '⚠ ' : '') + 'JARVIS wants permission to: **' + s.label + '**.\nReason: ' + (s.reason || 'this changes something on your computer.') + '\n*Plan `' + run.id + '`, step ' + (i + 1) + ' of ' + run.steps.length + '.*',
        intent: 'AGENT_CONFIRM', noPersona: true, noLocalize: false,
        confirm: { yes: s.tier === 'explicit' ? 'YES — ' + s.label.toUpperCase().slice(0, 30) : 'ALLOW', no: 'CANCEL', onConfirm: () => resolve(true), onCancel: () => resolve(false) } });
    });
  }
  // A backend/frontend failed to start because its port is already in use. Identify the process, and only if
  // it is a leftover JARVIS itself started earlier for this exact project and role, offer to close it and
  // retry once. An unrecognised process is reported, never touched — this bounds the blast radius of
  // "terminate a process" to things JARVIS itself is responsible for.
  async function attemptPortRecovery(run, s, info) {
    const { project, which, port } = info;
    if (!port) return { ok: false, note: 'the port is already in use, and no port number could be read from its output' };
    const idx = run.steps.indexOf(s);
    log('agent', 'recovery: ' + which + ' for ' + project + ' failed — port ' + port + ' already in use; identifying the process…');
    const owner = await callTool('/tool/portOwner', { port });
    if (!owner.found) return { ok: false, note: 'port ' + port + ' is already in use, and I could not identify the process holding it' };
    if (!owner.ownedByJarvis || owner.project !== project || owner.which !== which) {
      return { ok: false, note: 'port ' + port + ' is already in use by ' + (owner.name || 'another process') + ' (PID ' + owner.pid + '); it doesn’t look like a previous run of this project, so I won’t close it automatically' };
    }
    busy = false; idleState();
    const ok = await ask(run, { tier: 'confirm', label: 'Stop the previous ' + which + ' for ' + project + ' (PID ' + owner.pid + ') and restart it',
      reason: 'Port ' + port + ' is already in use by a previous run of ' + project + '’s ' + which + ' that never shut down.' }, idx);
    if (busy) await new Promise(r => { const t = setInterval(() => { if (!busy) { clearInterval(t); r(); } }, 50); });
    busy = true;
    if (!ok) return { ok: false, note: 'port ' + port + ' is in use by a previous run of this project; you declined to close it' };
    log('agent', 'recovery: stopping the previous ' + which + ' (PID ' + owner.pid + ')…');
    await callTool('/tool/stopProcess', { name: project, which });
    await wait(600);
    log('agent', 'recovery: restarting the ' + which + '…');
    const retry = await callTool('/tool/startProcess', { name: project, which });
    if (retry.success) { if (!retry.existed) trackStarted(run, s, project, which); return { ok: true, note: (retry.port ? which + ' restarted on port ' + retry.port : which + ' restarted') + ' after closing the stale process' }; }
    return { ok: false, note: 'closed the previous process, but the ' + which + ' failed again' + (retry.tail ? ': ' + retry.tail.trim().slice(-200) : '') };
  }
  // Pause the run's "busy" state while a permission card is up (same dance as runStep's own permission gate).
  async function askPaused(run, s, idx) {
    busy = false; idleState();
    const ok = await ask(run, s, idx);
    if (busy) await new Promise(r => { const t = setInterval(() => { if (!busy) { clearInterval(t); r(); } }, 50); });
    busy = true;
    return ok;
  }
  // A server JARVIS (re)started during recovery is filed under the run like any other step's action, so the
  // plan's ROLLBACK / "undo that task" stops it again.
  function trackStarted(run, s, project, which) {
    if (typeof Undo === 'undefined' || !Undo.setRun) return;
    Undo.setRun(run.id);
    Undo.push('started the ' + which + ' for ' + project, async () => { const x = await callTool('/tool/stopProcess', { name: project, which }); if (x.error) throw new Error(x.error); return 'Stopped the ' + which + ' for `' + project + '`.'; });
    Undo.setRun(null);
    s.undoable = (s.undoable || 0) + 1;
  }
  // Why a dev server crashed on start, in one line: the common causes are recognised from the output itself;
  // anything else goes to the local AI for a one-sentence diagnosis (shown, never acted on), else the error line.
  const START_CAUSES = [
    [/EACCES|permission denied|EPERM/i, 'permission denied'],
    [/MongoNetworkError|MongooseServerSelectionError|ECONNREFUSED[^\n]*27017/i, 'it can’t reach MongoDB — is the database running?'],
    [/ECONNREFUSED[^\n]*(?:5432|3306)/i, 'it can’t reach its database — is the database running?'],
    [/(?:MONGO_?URI|DATABASE_URL|API_KEY|SECRET|\.env)\b[^\n]*(?:undefined|missing|not (?:set|defined))|(?:undefined|missing|not (?:set|defined))[^\n]*(?:MONGO_?URI|DATABASE_URL|API_KEY|SECRET|\.env)\b|uri parameter[^\n]*must be a string/i, 'a required setting looks missing — check the project’s .env file'],
    [/SyntaxError/, 'there’s a syntax error in the code'],
    [/Missing script/i, 'package.json has no matching start script'],
  ];
  async function diagnoseStart(which, tail) {
    const line = lastLine(tail);
    const known = START_CAUSES.find(([re]) => re.test(tail || ''));
    if (known) return which + ' crashed: ' + known[1] + (line ? ' (' + line + ')' : '');
    if (tail && typeof llmReady === 'function' && llmReady() && typeof askLLM === 'function') {
      try {
        const ai = await askLLM('A development server (' + which + ') crashed on start. Output:\n```text\n' + String(tail).slice(-1500) + '\n```\nIn ONE short sentence, what is the most likely cause? No code.', { noTools: true });
        const why = ai && String(ai.text || '').split(/```/)[0].trim().split('\n')[0].slice(0, 200);
        if (why) return which + ' crashed — likely cause: ' + why + (line ? ' (' + line + ')' : '');
      } catch (e) { /* fall back to the error line */ }
    }
    return which + ' crashed' + (line ? ': ' + line : '');
  }
  // A backend/frontend died because its dependencies were never installed (the server recognised it from the
  // output: no node_modules, "Cannot find module 'express'", "No module named flask"). Explain it, ask once, run the
  // project's OWN install command (never anything the AI made up), restart, then verify the server answers.
  // Bounded to one attempt: a second failure is diagnosed and reported, not retried.
  async function attemptDepsRecovery(run, s, info) {
    const { project, which } = info, d = info.missingDeps;
    const cause = d.module ? '“' + d.module + '” isn’t installed' : 'its dependencies aren’t installed';
    log('agent', 'recovery: ' + which + ' for ' + project + ' failed — ' + cause + '; proposing `' + d.command + '`');
    if (run.unattended) return { ok: false, note: which + ' failed: ' + cause + ' — run `' + d.command + '` in it' };
    const ok = await askPaused(run, { tier: 'confirm', label: 'Install ' + project + '’s ' + which + ' dependencies (' + d.command + ') and restart it',
      reason: 'The ' + which + ' crashed because ' + cause + '. This runs the project’s own `' + d.command + '` (it can take a few minutes), then starts the ' + which + ' again.' }, run.steps.indexOf(s));
    if (!ok) return { ok: false, note: which + ' failed: ' + cause + '; you declined `' + d.command + '`' };
    setState('EXECUTING', run.id + ' → ' + d.command);
    const inst = await callTool('/tool/installDeps', { name: project, which });
    if (!inst.success) return { ok: false, note: '`' + d.command + '` failed' + (inst.timedOut ? ' (timed out after 5 minutes)' : '') + ': ' + (lastLine(inst.tail) || inst.error || 'no output') };
    log('agent', 'recovery: dependencies installed in ' + ((inst.ms || 0) / 1000).toFixed(0) + 's — restarting the ' + which + '…');
    const retry = await callTool('/tool/startProcess', { name: project, which });
    if (!retry.success) return { ok: false, note: 'installed dependencies, but the ' + which + ' still ' + (retry.portInUse ? 'can’t start: port ' + (retry.port || '?') + ' is in use' : (await diagnoseStart(which, retry.tail)).replace(which + ' ', '')) };
    if (!retry.existed) trackStarted(run, s, project, which);
    const v = await checkProcess(project, which, retry.port);
    return { status: v.status, ok: v.status !== 'failed', note: 'installed dependencies (`' + d.command + '`), restarted · ' + v.note };
  }
  // A program createProject just generated failed to compile or exited with an error. Feed the real compiler/
  // runtime output back to the local AI, show the diagnosis and the proposed fix (same transparency as showing
  // the original generated code), ask permission once — same shape as attemptPortRecovery's single confirmation
  // for the whole recovery action — then rewrite the file and recompile directly. Bounded to s.repair.attemptsLeft
  // (set to 2 by createProject) so a stubborn bug can't loop forever; a timeout never triggers a retry.
  async function attemptCompileRecovery(run, s, r) {
    const rep = s.repair;
    const label = r.compileError ? 'compilation failed' : r.timedOut ? 'timed out' : 'exited with code ' + r.exitCode;
    const errorText = (r.stderr || r.stdout || '').trim() || label;
    // A missing compiler/runtime isn't a code bug — no edit could ever fix it. Same "I don't install software
    // myself" honesty as learnLanguage's check_compiler path, instead of wasting a repair attempt and asking
    // permission to apply a fix that could never compile anyway.
    if (/not found.*(?:on )?PATH|is it installed/i.test(errorText)) {
      return { ok: false, note: errorText.split('\n')[0] + ' — I don’t install software myself; install it and try again' };
    }
    if (r.timedOut || rep.attemptsLeft <= 0 || !llmReady()) return { ok: false, note: label };
    const idx = run.steps.indexOf(s);
    log('agent', 'recovery: ' + (r.compileError ? 'compile' : 'runtime') + ' failure in ' + rep.filePath + ' — asking the local AI to diagnose it…');
    const ai = await askLLM('This ' + rep.lang.name + ' program failed:\n\n```text\n' + errorText.slice(0, 2000) + '\n```\n\nHere is the current code:\n\n```\n' + rep.code
      + '\n```\n\nDiagnose the bug in one short sentence, then reply with the complete corrected code in ONE fenced code block.', { noTools: true });
    if (!ai) return { ok: false, note: label };
    const fixed = extractCode(ai.text);
    if (!fixed || !fixed.code.trim()) return { ok: false, note: 'the local AI could not produce a fix' };
    const diagnosis = ai.text.split(/```/)[0].trim().slice(0, 300);
    jarvisSay({ text: (diagnosis ? diagnosis + '\n\n' : '') + 'Proposed fix:\n```' + rep.lang.ext + '\n' + fixed.code + '\n```', noPersona: true });
    busy = false; idleState();
    const ok = await ask(run, { tier: 'confirm', label: 'Apply this fix and recompile ' + rep.filePath.split('/').pop(),
      reason: diagnosis || 'the local AI found a likely cause — see the corrected code above.' }, idx);
    if (busy) await new Promise(res2 => { const t = setInterval(() => { if (!busy) { clearInterval(t); res2(); } }, 50); });
    busy = true;
    if (!ok) return { ok: false, note: 'you declined the fix' };
    rep.attemptsLeft--; rep.code = fixed.code;
    // overwrite:true — the file already exists (it's the one that just failed), and the user just approved
    // replacing it via the confirmation above; without this, writeFile silently no-ops on an existing file.
    await callTool('/tool/writeFile', { name: rep.filePath, content: fixed.code + '\n', overwrite: true });
    log('agent', 'recovery: recompiling ' + rep.filePath + ' (attempt ' + (2 - rep.attemptsLeft + 1) + ')…');
    const retry = await callTool('/tool/runFile', { name: rep.filePath });
    if (retry.error) return { ok: false, note: retry.error };
    if (retry.timedOut) return { ok: false, note: 'timed out' };
    if (retry.compileError || (retry.exitCode && retry.exitCode !== 0)) return attemptCompileRecovery(run, s, retry);
    return { ok: true, note: 'fixed after ' + plural(2 - rep.attemptsLeft, 'repair') + ' — ran successfully' };
  }
  // Run a step after its permission gate. A choice discovered during execution needs its own answer.
  async function runStep(run, s, approved) {
    const previous = typeof AgentContext !== 'undefined' && AgentContext.priorFailure(s, store.get(RUNS_KEY, []));
    if (previous) {
      if (run.unattended) { s.status = 'blocked'; s.note = 'This exact step failed before; review it at the laptop before retrying.'; return; }
      busy = false; idleState();
      const retry = await waitForAnswer(resolve => jarvisSay({
        text: '**This step failed before:** ' + s.label + '\n\n' + previous.note + '\n\nRetry this step once? Its normal permissions still apply.',
        intent: 'AGENT_FAILURE_REVIEW', noPersona: true,
        confirm: { yes: 'RETRY ONCE', no: 'CANCEL', onConfirm: () => resolve(true), onCancel: () => resolve(false) }
      }));
      busy = true;
      if (!retry) { s.status = 'declined'; s.note = 'Previous failure reviewed; retry cancelled.'; return; }
    }
    // State first: closing an app that isn't running is already done — no permission prompt, no "failed".
    const pre = s.tier === 'nested' || s.tier === 'unknown' ? null : await before(s);
    if (s.intent === 'CLOSE_APPLICATION' && pre && pre.running === false) { s.status = 'verified'; s.note = (NLU.appByKey(pre.app) || { n: pre.app }).n + ' was already closed — nothing to do'; return; }
    // Same for a dev server that is already running: keep it (and check it still answers) — no prompt, no second copy.
    if (s.intent === 'START_PROCESS' && s.args && s.args.name && s.args.which) {
      const st = await callTool('/tool/processStatus', { name: s.args.name, which: s.args.which });
      if (st && st.found && st.alive) {
        const v = await checkProcess(s.args.name, s.args.which, st.port);
        if (v.status !== 'failed') { s.status = v.status; s.note = 'already running — kept it · ' + v.note; return; }
      }
    }
    if (run.unattended && s.tier !== 'safe') { s.status = 'skipped'; s.note = s.tier === 'nested' ? 'routines can’t run inside a routine' : 'needs your permission — run it by itself'; return; }
    if (s.tier === 'nested' || s.tier === 'unknown') { s.status = 'blocked'; s.note = s.reason; return; }
    if (!s.serverApproval && (s.tier === 'explicit' || (s.tier === 'confirm' && !run.previewAccepted))) {
      if (!approved) {
        busy = false; idleState();
        s.asked = true;
        const ok = await ask(run, s);
        if (busy) await new Promise(r => { const t = setInterval(() => { if (!busy) { clearInterval(t); r(); } }, 50); });
        busy = true;
        if (!ok) { s.status = 'declined'; s.note = 'you cancelled it'; return; }
      }
    }
    // A stop can happen while a confirmation card is awaiting input. Even if
    // its old Allow button is clicked after resume, this run stays cancelled.
    if (run.cancelled || store.get('jarvis.emergencyStopped', false)) {
      s.status = 'notrun'; s.note = 'Cancelled before execution; the old approval cannot resume this step.'; return;
    }
    setState('EXECUTING', run.id + ' → ' + s.label);
    const t0 = performance.now();
    let res, one;
    // Everything this step can undo is filed under this run, so "undo that task" can reverse the whole plan.
    const hasUndo = typeof Undo !== 'undefined' && !!Undo.setRun;
    const u0 = hasUndo ? Undo.countRun(run.id) : 0;
    if (hasUndo) Undo.setRun(run.id);
    try {
      try { res = await executeTool({ intent: s.intent, args: s.args, text: s.text, original: s.original || s.text, confidence: s.confidence || .95, tool: s.tool, viaAgent: true }, s.text); }
      catch (e) { res = { text: 'failed: ' + e.message }; }
      s.ms_execute = Math.round(performance.now() - t0);
      one = Array.isArray(res) ? res[0] : res;
      if (one?.confirm && typeof one.confirm.onConfirm === 'function') {
        if (run.unattended) { s.status = 'skipped'; s.note = 'This choice needs your answer.'; return; }
        const accepted = await waitForAnswer(done => jarvisSay({ ...one, confirm: {
          ...one.confirm, onConfirm: () => done(true), onCancel: () => done(false)
        } }));
        if (!accepted || run.cancelled || store.get('jarvis.emergencyStopped', false)) {
          s.status = 'declined'; s.note = 'The requested change was cancelled.'; return;
        }
        await one.confirm.onConfirm();
      }
    } finally { if (hasUndo) { Undo.setRun(null); s.undoable = Undo.countRun(run.id) - u0; } }
    if (one && one.askLLM) { s.status = 'skipped'; s.note = 'needs the AI — ask it by itself'; return; }
    if (one && one.absent) { s.status = s.optional ? 'verified' : 'skipped'; s.note = one.text; return; }
    if (one && one.portInUse) {
      const rec = await attemptPortRecovery(run, s, one);
      s.status = rec.ok ? 'verified' : 'failed'; s.note = rec.note;
      return;
    }
    if (one && one.missingDeps) {
      const rec = await attemptDepsRecovery(run, s, one);
      s.status = rec.status || (rec.ok ? 'verified' : 'failed'); s.note = rec.note;
      return;
    }
    // Any other crash on start: not fixed automatically, but never just "✗" either — say what went wrong.
    if (one && one.startFailed) { s.status = 'failed'; s.note = await diagnoseStart(one.which, one.tail); return; }
    // A compiled/run program that failed or exited non-zero is a real failure, not just "unverified" — otherwise
    // stopOnFail never triggers and later steps (e.g. opening the editor) proceed on a broken result.
    if (s.intent === 'RUN_FILE' && one && one.text) {
      const t = String(one.text);
      const isCompileFail = /compilation failed/i.test(t);
      const exitM = t.match(/✗ exit (-?\d+)/);
      const timedOut = /⏱ stopped after \d+s/.test(t);
      // Only createProject's generated run_file step carries .repair — every other RUN_FILE call (the user
      // manually running a file, learnLanguage's fixed Hello World) is untouched by this branch.
      if ((isCompileFail || exitM) && !timedOut && s.repair && s.repair.attemptsLeft > 0) {
        const errM = t.match(/```text\n([\s\S]*?)\n```/);
        const rec = await attemptCompileRecovery(run, s, { compileError: isCompileFail, exitCode: exitM ? +exitM[1] : 0, stderr: errM ? errM[1] : '', stdout: '' });
        s.status = rec.ok ? 'verified' : 'failed'; s.note = rec.note;
        return;
      }
      if (isCompileFail) { s.status = 'failed'; s.note = 'compilation failed'; return; }
      if (exitM) { s.status = 'failed'; s.note = 'exited with code ' + exitM[1]; return; }
      if (timedOut) { s.status = 'failed'; s.note = 'timed out'; return; }
    }
    // The tool said so itself (tools/registry.js normalize): no need to read its English. The text checks below stay for replies that only say it in words.
    if (one && one.errorCode === 'cancelled') { s.status = 'declined'; s.note = 'you cancelled it'; return; }
    if (one && one.errorCode === 'failed') { s.status = 'failed'; s.note = String(one.error || one.text || 'failed').split('\n')[0].replace(/\*\*|`/g, '').slice(0, 90); return; }
    if (one && one.actions && !one.op) { s.status = 'failed'; s.note = String(one.text || '').split('\n')[0].replace(/\*\*|`/g, '').slice(0, 90); return; }
    if (one && /^(i could not|could not|failed|i do not have|no .* matches|what should|which|for how long|when should|no (folder|file|project|such)\b|i can.t find|i couldn.t find|✗ no\b)/i.test(String(one.text || ''))) { s.status = 'failed'; s.note = String(one.text).split('\n')[0].replace(/\*\*|`/g, '').slice(0, 90); return; }
    const t1 = performance.now();
    const v = await verify(s, res, pre);
    s.ms_verify = Math.round(performance.now() - t1);
    if (v.status !== 'failed') keepAnswer(s, one);
    s.status = v.status; s.note = v.note || String((one && one.text) || '').split('\n')[0].replace(/\*\*|`/g, '').slice(0, 80);
    // Say so when the result couldn't be checked, instead of a plain ✓ that looks verified.
    if (v.status === 'unverified') s.note = (s.note ? s.note + ' · ' : '') + 'not checked';
  }
  // plan: { goal, steps:[step] } · opts: { source:'split'|'planner'|'chat'|'routine', unattended, stopOnFail, ms_route, ms_plan }
  async function execute(plan, opts) {
    if (store.get('jarvis.emergencyStopped', false)) return { text: 'Emergency stop is active. Resume explicitly before starting a task.', runStatus: 'cancelled', intent: 'AGENT_RUN', noPersona: true };
    opts = opts || {};
    try { await registry(); } catch (error) {
      const why = String(error && error.message || error || 'unknown error').split('\n')[0].slice(0, 140);
      log('err', 'agent registry unavailable: ' + why);
      return { runStatus: 'failed', text: 'I couldn’t start this task because the permission registry could not be loaded. Nothing was changed.' + (why ? '\n\nDetails: ' + why : ''), intent: 'AGENT_RUN', noPersona: true };
    }
    const run = { id: newId(), goal: plan.goal || '', source: opts.source || 'split', steps: plan.steps, unattended: !!opts.unattended, t0: performance.now(),
      ms_route: Math.round(opts.ms_route || 0), ms_plan: Math.round(opts.ms_plan || 0), previewAccepted: false, cancelled: false, notes: opts.notes || [] };
    active.add(run); // pending previews are cancellable too
    // Preview (dry run): any plan the model helped build with 2+ steps, or one that needs permission — so a
    // misunderstood step is visible before anything runs. Plain rule-engine splits of safe commands run straight away.
    const risky = run.steps.some(s => s.tier === 'confirm' || s.tier === 'explicit');
    // Split plans of known commands preview too when any step needs permission: one approval up front instead of
    // interruptions half-way through.
    if (!run.unattended && (opts.review || (run.source === 'planner' && (run.steps.length >= 2 || risky)) || (run.source === 'split' && run.steps.length >= 2 && risky))) {
      try { await annotate(run.steps); } catch (e) { /* preview without state notes */ }
      busy = false; idleState();
      const go = await waitForAnswer(resolve => jarvisSay({ text: '**Plan: ' + (run.goal || 'your request') + '** · `' + run.id + '`\n' + run.steps.map((s, i) => (i + 1) + '. ' + (s.tier === 'safe' || /→ (?:skip|keep)$/.test(s.state || '') ? '✓ ' : '⚠ ') + s.label + (s.state ? ' — *' + s.state + '*' : s.tier !== 'safe' ? ' — *' + s.reason + '*' : '') + (s.needs && s.needs.length ? ' *(after step ' + s.needs.map(id => run.steps.findIndex(x => x.id === id) + 1).join(', ') + ')*' : '')).join('\n')
          + (run.notes.length ? '\n\n*Plan: ' + run.notes.join('; ') + '.*' : '') + (risky ? '\n\n*⚠ needs your permission — one EXECUTE approves them all.*' : '') + '\n\n*No changes have been made yet.*',
        intent: 'AGENT_PREVIEW', noPersona: true, confirm: { yes: 'EXECUTE', no: 'CANCEL', onConfirm: () => resolve(true), onCancel: () => resolve(false) } }));
      if (busy) await new Promise(r => { const t = setInterval(() => { if (!busy) { clearInterval(t); r(); } }, 50); });
      busy = true;
      if (!go || run.cancelled || store.get('jarvis.emergencyStopped', false)) { run.steps.forEach(s => { s.status = 'notrun'; }); finish(run); return { text: 'Cancelled — nothing was changed. (`' + run.id + '`)', intent: 'AGENT_RUN', noPersona: true }; }
      run.previewAccepted = true;
    }
    // A visible way to interrupt a real multi-step run (only for AI-built plans — a split of known-safe
    // commands is normally near-instant, so a cancel button would just be noise for those).
    // Routines run unattended but get the button too: a long routine can be stopped between steps.
    if (run.steps.length > 1 && ((!run.unattended && run.source === 'planner') || run.source === 'routine')) {
      jarvisSay({ text: 'Running **' + (run.goal || 'your request') + '** · `' + run.id + '`…', intent: 'AGENT_CANCEL_OFFER', noPersona: true,
        actions: [{ label: 'CANCEL TASK', fn: () => { run.cancelled = true; } }] });
    }
    active.add(run); saveRun(recOf(run, true));
    run.beat = setInterval(() => saveRun(recOf(run, true)), 60e3);
    for (let i = 0; i < run.steps.length; i++) {
      if (run.cancelled || store.get('jarvis.emergencyStopped', false)) { run.cancelled = true; for (let j = i; j < run.steps.length; j++) run.steps[j].status = 'notrun'; break; }
      const s = run.steps[i];
      const unmet = (s.needs || []).map(id => run.steps.find(x => x.id === id)).filter(d => d && ['failed', 'declined', 'blocked', 'notrun', 'skipped'].includes(d.status));
      if (unmet.length) { s.status = 'notrun'; s.note = 'skipped — step ' + (run.steps.indexOf(unmet[0]) + 1) + ' (' + unmet[0].label + ') didn’t complete'; continue; }
      // A failed status probe, verification call, or unexpected handler exception must not strand the
      // execution record as RUNNING. Convert step-level exceptions into explicit failures and let the
      // normal dependency/stopOnFail logic decide what may run next.
      try { await runStep(run, s, i === 0 && !!opts.preApproved); }
      catch (error) {
        const why = String(error && error.message || error || 'unknown error').split('\n')[0].replace(/[<>]/g, '').slice(0, 140);
        s.status = 'failed';
        s.note = 'execution error: ' + why;
        s.ms_execute = s.ms_execute == null ? 0 : s.ms_execute;
        log('err', run.id + ' · ' + s.id + ' failed safely: ' + why);
      }
      saveRun(recOf(run, true));
      if (!run.unattended && run.steps.length > 1) setState('EXECUTING', run.id + ' · ' + (i + 1) + '/' + run.steps.length);
      if (s.status === 'declined' || (['failed', 'blocked'].includes(s.status) && opts.stopOnFail)) {
        for (let j = i + 1; j < run.steps.length; j++) run.steps[j].status = 'notrun';
        break;
      }
      if (i < run.steps.length - 1) await wait(250);
    }
    return finish(run);
  }

  /* ---------- entry points used by script.js ---------- */
  // Multi-step request. r = route() result. Returns a deliverable result, or null to fall through.
  async function handleMulti(text, r, tRoute) {
    await registry();
    if (r.allKnown) {
      const o = optimize(r.classified.map(fromRule));
      return execute({ goal: r.goal || text, steps: o.steps }, { source: 'split', ms_route: tRoute, notes: o.notes });
    }
    // Known parts run through the rules; only the unknown parts go to the model, one part at a time.
    // Every part the user said must map to at least one step — otherwise nothing runs (no silent substitutes).
    setState('PROCESSING', 'Planning…');
    const steps = []; let msPlan = 0;
    for (const p of r.classified) {
      if (known(p)) { steps.push(fromRule(p, steps.length)); continue; }
      const j = await callTool('/agent/plan', { text: p.step, model: llm.model || undefined, context: typeof focusSummary === 'function' ? focusSummary() : '' });
      msPlan += j.ms_plan || 0;
      if (!j.ok) return failure(text, '“' + p.step + '”: ' + (j.empty ? 'I don’t have a tool for that part' : (j.reason || j.error || 'no safe plan')));
      for (const s of j.plan.steps) steps.push(fromTool(s));
    }
    if (steps.length > 8) return failure(text, 'that would take ' + steps.length + ' steps (maximum 8)');
    const o = optimize(steps);
    return execute({ goal: r.goal || '', steps: o.steps }, { source: 'planner', ms_route: tRoute, ms_plan: msPlan, stopOnFail: true, notes: o.notes });
  }
  // "Prepare my development environment for AgriLoop" / "set up AgriLoop for development": a fixed goal
  // template, not a model call — locate the project, open it, start its backend/frontend, open the browser.
  const ENV_GOAL_RE = [
    /^(?:prepare|set\s*up|setup|get\s+(?:me\s+)?ready)\s+(?:my\s+|the\s+)?(?:dev(?:elopment)?\s+)?environment\s+for\s+(.+)$/i,
    /^(?:prepare|set\s*up|setup)\s+(.+?)\s+for\s+dev(?:elopment)?\s*$/i,
  ];
  function envGoal(text) {
    const s = String(text || '').trim();
    for (const re of ENV_GOAL_RE) {
      const m = s.match(re);
      const name = m && m[1] && m[1].trim().replace(/[.?!'"]+$/, '');
      if (name && name.length <= 60) return name;
    }
    return null;
  }
  // Locate → open in editor → start backend → start frontend → open the browser. Every step still goes
  // through the server's validator (same as chatTool), so it gets the same argument checks and permission tiers.
  async function prepareEnvironment(text, name, tRoute) {
    await registry();
    setState('PROCESSING', 'Preparing…');
    const calls = [['locate_project', { name }], ['open_in_editor', { name }], ['start_process', { name, which: 'backend' }],
      ['start_process', { name, which: 'frontend' }], ['open_project_url', { name, which: 'frontend' }]];
    const steps = [];
    for (const [tool, args] of calls) {
      const j = await callTool('/agent/validate', { tool, args });
      if (!j.ok) return failure(text, j.reason || (tool + ' is not available'));
      steps.push(fromTool(Object.assign({}, j.step, { id: 'step_' + (steps.length + 1) })));
    }
    // The backend is optional for frontend-only projects. A backend that exists must start successfully.
    const [loc, , back, front, url] = steps;
    steps[1].needs = [loc.id]; back.needs = [loc.id]; back.optional = true; front.needs = [loc.id, back.id]; url.needs = [front.id];
    return execute({ goal: 'Prepare the environment for ' + name, steps }, { source: 'planner', ms_route: tRoute, stopOnFail: false });
  }

  // "I want to learn C++" / "teach me Python": a minimal, predictable starter — one folder, one hello-world
  // file with a comment on what to try next. No AI call, no hardcoded curriculum.
  // "c++"'s trailing "+" isn't a word character, so a plain trailing \b would fail right after it and fall
  // through to matching just "c" — the c++ alternative gets its own group with no boundary requirement.
  const LEARN_LANG_RE = /^(?:i want to learn|help me learn|teach me|let'?s learn|start learning)\s+(?:(c\+\+)|(python|cpp|javascript|js|c)\b)/i;
  const LEARN_LANG_MAP = {
    python: { key: 'python', ext: 'py', name: 'Python' }, 'c++': { key: 'cpp', ext: 'cpp', name: 'Cpp' }, cpp: { key: 'cpp', ext: 'cpp', name: 'Cpp' },
    c: { key: 'c', ext: 'c', name: 'C' }, javascript: { key: 'javascript', ext: 'js', name: 'JavaScript' }, js: { key: 'javascript', ext: 'js', name: 'JavaScript' },
  };
  const LEARN_STARTER = {
    cpp: '// Welcome! This is a starting point for learning C++.\n// Change the message below, then ask JARVIS to "run main.cpp" to see the result.\n#include <iostream>\nint main() {\n    std::cout << "Hello, C++!" << std::endl;\n    return 0;\n}\n',
    c: '// Welcome! This is a starting point for learning C.\n// Change the message below, then ask JARVIS to "run main.c" to see the result.\n#include <stdio.h>\nint main() {\n    printf("Hello, C!\\n");\n    return 0;\n}\n',
    python: '# Welcome! This is a starting point for learning Python.\n# Change the message below, then ask JARVIS to "run main.py" to see the result.\nprint("Hello, Python!")\n',
    javascript: '// Welcome! This is a starting point for learning JavaScript.\n// Change the message below, then ask JARVIS to "run main.js" to see the result.\nconsole.log("Hello, JavaScript!");\n',
  };
  function learnGoal(text) {
    const m = String(text || '').trim().match(LEARN_LANG_RE);
    if (!m) return null;
    return LEARN_LANG_MAP[(m[1] || m[2] || '').toLowerCase()] || null;
  }
  // Check compiler → check extension → create folder → write a starter file → compile+run it as a real smoke
  // test → open the editor. Every step still goes through the server's validator, same as prepareEnvironment.
  async function learnLanguage(text, lang, tRoute) {
    await registry();
    setState('PROCESSING', 'Setting up…');
    const folder = 'Learn-' + lang.name;
    const calls = [
      ['check_compiler', { language: lang.key }], ['check_extension', { language: lang.key }],
      ['create_folder', { name: folder }], ['write_note', { name: folder + '/main.' + lang.ext, content: LEARN_STARTER[lang.key] }],
      ['run_file', { name: folder + '/main.' + lang.ext }], ['open_in_editor', { name: folder }],
    ];
    const steps = [];
    for (const [tool, args] of calls) {
      const j = await callTool('/agent/validate', { tool, args });
      if (!j.ok) return failure(text, j.reason || (tool + ' is not available'));
      steps.push(fromTool(Object.assign({}, j.step, { id: 'step_' + (steps.length + 1) })));
    }
    return execute({ goal: 'Set up a ' + lang.name + ' learning environment', steps }, { source: 'planner', ms_route: tRoute, stopOnFail: true });
  }

  // "create a C++ project called SmartCalc, write a basic calculator, compile it and run it": the LLM writes
  // real code for what's described, then the normal validated pipeline creates/compiles/runs/opens it — so
  // the preview shows the actual generated code before anything is compiled or run, not a blind promise.
  const CREATE_PROJECT_RE = /^(?:create|make|build|start)\s+(?:a\s+|an\s+)?(?:new\s+)?(python|c\+\+|cpp|c|javascript|js)?\s*project\s+(?:called|named)\s+([A-Za-z0-9_-]+)\b(.*)$/i;
  function cleanProjectDescription(rest) {
    let m = String(rest || '').match(/\bwrite\s+(?:a\s+|an\s+)?(.+?)(?:,?\s*(?:compile|run|then)\b|[.!]|$)/i)
      || String(rest || '').match(/\b(?:that|which)\s+(.+?)(?:,?\s*(?:compile|run|then)\b|[.!]|$)/i);
    if (m) return m[1].trim();
    const d = String(rest || '').replace(/^[,:]+\s*/, '').replace(/\bcreate\s+the\s+files?\b/gi, '')
      .replace(/\bcompile\s+(?:it|the\s+code)?(?:\s+and\s+run\s+it)?\b/gi, '').replace(/\b(?:and\s+)?run\s+it\b/gi, '')
      .replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim();
    return d.length > 3 ? d : '';
  }
  function createProjectGoal(text) {
    const m = String(text || '').trim().match(CREATE_PROJECT_RE);
    if (!m) return null;
    return { lang: LEARN_LANG_MAP[(m[1] || '').toLowerCase()] || null, name: m[2], description: cleanProjectDescription(m[3]) };
  }
  async function createProject(text, name, lang, description, tRoute) {
    await registry();
    setState('PROCESSING', 'Writing ' + lang.name + ' code…');
    const ai = await askLLM('Write a complete, runnable ' + lang.name + ' program that ' + description + '.\n\nReply with the complete code in ONE fenced code block (with a language tag), then at most one short sentence.', { noTools: true });
    if (!ai) return failure(text, 'the local AI is unavailable');
    const code = extractCode(ai.text);
    if (!code || !code.code.trim()) return failure(text, 'the local AI didn’t return usable code — try again, maybe with a simpler description');
    const folder = name;
    const filePath = folder + '/main.' + lang.ext;
    const calls = [
      ['create_folder', { name: folder }], ['write_note', { name: filePath, content: code.code + '\n' }],
      ['run_file', { name: filePath }], ['open_in_editor', { name: folder }],
    ];
    const steps = [];
    for (const [tool, args] of calls) {
      const j = await callTool('/agent/validate', { tool, args });
      if (!j.ok) return failure(text, j.reason || (tool + ' is not available'));
      const step = fromTool(Object.assign({}, j.step, { id: 'step_' + (steps.length + 1) }));
      // Only the run_file step carries repair metadata — see attemptCompileRecovery, bounded to 2 fix attempts.
      // fromTool() rebuilds the step from a fixed field whitelist, so this must be attached after, not merged in.
      if (tool === 'run_file') step.repair = { lang, filePath, code: code.code, attemptsLeft: 2 };
      steps.push(step);
    }
    return execute({ goal: 'Create ' + name + ' (' + lang.name + ')', steps }, { source: 'planner', ms_route: tRoute, stopOnFail: true });
  }

  // "design a prompt for my portfolio site" / "help me write a prompt for an app idea": walks the user through
  // TCREI (Task, Context, References, Evaluate, Iterate) one question at a time via ctx.pending, then compiles
  // the answers into one copy-pasteable prompt for the user to take to another AI tool. No LLM call — pure
  // templating from what the user already said, so there's nothing here to get wrong or need verifying.
  const DESIGN_PROMPT_RE = /^(?:help me\s+)?(?:design|write|build|make|create|generate)\s+(?:me\s+)?(?:an?\s+)?(?:tcrei\s+)?(?:ai\s+)?(?:design\s+)?prompt\b(?:\s+(?:for|about)\s+(.+))?$/i;
  function designPromptGoal(text) {
    const m = String(text || '').trim().match(DESIGN_PROMPT_RE);
    if (!m) return null;
    return { task: (m[1] || '').trim() };
  }
  const DESIGN_PROMPT_QUESTIONS = {
    TASK: 'What do you want to design or build? (e.g. "a landing page for my cybersecurity project")',
    CONTEXT: 'Who’s it for, and what’s the goal or tone? (audience, purpose, brand feel)',
    REFERENCES: 'Any style references — sites, apps, or a vibe like "clean like Stripe"? (or say "skip")',
    EVALUATE: 'What would make the result good? (e.g. mobile-friendly, clear call-to-action, accessible)',
    ITERATE: 'How should the AI handle refinement? (e.g. "show 3 variations", "ask me questions first") — or say "skip" for a sensible default',
  };
  const DESIGN_PROMPT_STEPS = ['TASK', 'CONTEXT', 'REFERENCES', 'EVALUATE', 'ITERATE'];
  function buildTcreiPrompt(answers) {
    const references = answers.references || 'None provided — use your best judgement for a clean, modern style.';
    const iterate = answers.iterate || 'Ask clarifying questions if anything is ambiguous, then produce one version. After I give feedback, refine it rather than starting over.';
    return '```text\nTASK\n' + answers.task
      + '\n\nCONTEXT\n' + answers.context
      + '\n\nREFERENCES\n' + references
      + '\n\nEVALUATE\n' + answers.evaluate
      + '\n\nITERATE\n' + iterate
      + '\n```';
  }

  // Generic "ask a few short questions, then compile" flows — same shape as the TCREI prompt generator above,
  // factored out because this adds 7 of them at once. Each flow: a trigger regex (optional captured seed text
  // for step 0), an ordered list of {key, q, skippable?, validate?, invalidMsg?} steps, and a finish(answers)
  // that returns the final reply (sync object or a Promise). STUDY_PLAN has no `finish` here — its answers need
  // `executeTool`, which only exists in script.js, so script.js supplies that one specially.
  const GUIDED_FLOWS = {
    COMMIT_MSG: {
      match: /^(?:help me\s+)?(?:write|generate|create|make)\s+(?:me\s+)?(?:a\s+)?(?:git\s+)?commit\s+message\b(?:\s+for\s+(.+))?$/i,
      steps: [
        { key: 'description', q: 'What changed, in one short line?' },
        { key: 'type', q: 'What kind of change is this — feat, fix, refactor, docs, test, chore, perf, or style?' },
        { key: 'scope', q: 'What part of the project does this touch? (e.g. "auth", "parser") — or say "skip"', skippable: true },
        { key: 'why', q: 'Why was this needed? (or say "skip")', skippable: true },
      ],
      finish: (a) => {
        const type = (a.type || 'chore').toLowerCase().replace(/[^a-z]/g, '') || 'chore';
        const head = a.scope ? type + '(' + a.scope + '): ' + a.description : type + ': ' + a.description;
        return { text: 'Here’s your commit message:\n\n```text\n' + head + (a.why ? '\n\n' + a.why : '') + '\n```', noPersona: true };
      },
    },
    BUG_REPORT: {
      match: /^(?:help me\s+)?(?:write|file|generate|create)\s+(?:me\s+)?(?:a\s+)?bug\s+report\b(?:\s+for\s+(.+))?$/i,
      steps: [
        { key: 'steps', q: 'What were you doing when it happened? (steps to reproduce)' },
        { key: 'expected', q: 'What did you expect to happen?' },
        { key: 'actual', q: 'What actually happened?' },
        { key: 'environment', q: 'What’s the environment? (OS, browser, version) — or say "skip"', skippable: true },
      ],
      finish: (a) => ({ text: 'Here’s your bug report:\n\n```text\n## Steps to Reproduce\n' + a.steps
        + '\n\n## Expected Behavior\n' + a.expected + '\n\n## Actual Behavior\n' + a.actual
        + '\n\n## Environment\n' + (a.environment || 'Not specified.') + '\n```', noPersona: true }),
    },
    RESUME_BULLET: {
      match: /^(?:help me\s+)?(?:write|generate|create|make)\s+(?:me\s+)?(?:a\s+)?(?:star\s+)?resume\s+bullet\b(?:\s+for\s+(.+))?$/i,
      steps: [
        { key: 'situation', q: 'What was the situation or context?' },
        { key: 'task', q: 'What was your specific responsibility or goal?' },
        { key: 'action', q: 'What did you actually do?' },
        { key: 'result', q: 'What was the outcome or impact? (numbers help, e.g. "40% faster")' },
      ],
      finish: (a) => ({ text: 'Here’s your STAR draft — paste it into an AI tool to turn it into a punchy one-line bullet, or use it as-is:\n\n```text\nSITUATION\n' + a.situation
        + '\n\nTASK\n' + a.task + '\n\nACTION\n' + a.action + '\n\nRESULT\n' + a.result + '\n```', noPersona: true }),
    },
    STANDUP: {
      match: /^(?:help me\s+)?(?:write|generate|create|format|make)\s+(?:me\s+)?(?:a\s+|my\s+)?standup(?:\s+update)?\b/i,
      steps: [
        { key: 'yesterday', q: 'What did you do yesterday (or last session)?' },
        { key: 'today', q: 'What are you working on today?' },
        { key: 'blockers', q: 'Any blockers? (or say "none")', skippable: true },
      ],
      finish: (a) => ({ text: 'Here’s your standup update:\n\n```text\nYesterday: ' + a.yesterday
        + '\nToday: ' + a.today + '\nBlockers: ' + (a.blockers || 'None') + '\n```', noPersona: true }),
    },
    STUDY_PLAN: {
      match: /^(?:help me\s+)?(?:make|create|build|plan)\s+(?:me\s+)?(?:a\s+)?study\s+plan\b(?:\s+for\s+(?:my\s+)?(.+))?$/i,
      steps: [
        { key: 'title', q: 'What exam or subject are you studying for?' },
        { key: 'due', q: 'When is it?', validate: raw => !!NLU.parseDate(raw.toLowerCase()), invalidMsg: 'I didn’t catch a date — try "Friday", "next Monday", or a specific date.' },
        { key: 'topics', q: 'What topics do you need to cover? (comma-separated)' },
      ],
      // no finish() — script.js's finishStudyPlan() handles this one.
    },
    WEEKLY_JOURNAL: {
      match: /^(?:help me\s+)?(?:write|save|create|log)\s+(?:me\s+)?(?:a\s+|my\s+)?(?:weekly\s+)?(?:reflection|journal)(?:\s+entry)?\b/i,
      steps: [
        { key: 'good', q: 'What went well this week?' },
        { key: 'bad', q: 'What didn’t go well?' },
        { key: 'change', q: 'What will you change next week?' },
      ],
      finish: async (a) => {
        await registry();
        const stamp = new Date().toISOString().slice(0, 10);
        const content = '# Weekly Reflection — ' + stamp + '\n\n## What went well\n' + a.good
          + '\n\n## What didn’t\n' + a.bad + '\n\n## What I’ll change\n' + a.change + '\n';
        const calls = [['create_folder', { name: 'Journal' }], ['write_note', { name: 'Journal/' + stamp + '.md', content }]];
        const steps = [];
        for (const [tool, args] of calls) {
          const j = await callTool('/agent/validate', { tool, args });
          if (!j.ok) return { text: 'I couldn’t save that — ' + (j.reason || tool + ' is not available') + '.', noPersona: true };
          steps.push(fromTool(Object.assign({}, j.step, { id: 'step_' + (steps.length + 1) })));
        }
        return execute({ goal: 'Save weekly reflection', steps }, { source: 'planner', stopOnFail: true });
      },
    },
    INTERVIEW_PREP: {
      match: /^(?:help me\s+)?(?:generate|create|make|build|write)\s+(?:me\s+)?(?:an?\s+)?interview\s+(?:question(?:s)?(?:\s+bank)?|prep)\b(?:\s+for\s+(.+))?$/i,
      steps: [
        { key: 'role', q: 'What role or topic should I prep you for? (e.g. "backend intern", "DSA rounds", "system design")' },
        { key: 'round', q: 'Which round — behavioral, DSA, system design, or general? (or say "skip" for a mix)', skippable: true },
      ],
      finish: async (a) => {
        if (!llmReady()) return { text: 'The local AI isn’t available right now, so I can’t generate questions.', noPersona: true };
        const ai = await askLLM('Generate 8 realistic interview practice questions for ' + a.role + ', focused on '
          + (a.round || 'a mix of behavioral and technical topics') + '. Reply with ONLY a numbered list of questions, no preamble.', { noTools: true });
        if (!ai) return { text: 'The local AI is unavailable right now.', noPersona: true };
        return { text: 'Practice questions for **' + a.role + '**:\n\n' + ai.text, noPersona: true };
      },
    },
    PROJECT_POST: {
      match: /^(?:help me\s+)?(?:write|draft|generate|create)\s+(?:me\s+)?(?:a\s+)?(?:linkedin|twitter|project)\s+post\b(?:\s+(?:for|about)\s+(.+))?$/i,
      steps: [
        { key: 'project', q: 'What’s the project, and what does it do?' },
        { key: 'challenge', q: 'What was the hardest part, or what did you learn? (or say "skip")', skippable: true },
        { key: 'link', q: 'Any link to include — GitHub, live demo? (or say "skip")', skippable: true },
      ],
      finish: async (a) => {
        if (!llmReady()) return { text: 'The local AI isn’t available right now, so I can’t draft this.', noPersona: true };
        const ai = await askLLM('Write a short, genuine-sounding project announcement post (LinkedIn/Twitter style) about: ' + a.project + '.'
          + (a.challenge ? ' Worth mentioning: ' + a.challenge + '.' : '') + (a.link ? ' Include this link naturally: ' + a.link + '.' : '')
          + ' Keep it under 120 words, first person, no corporate buzzwords. Reply with ONLY the post text.', { noTools: true });
        if (!ai) return { text: 'The local AI is unavailable right now.', noPersona: true };
        return { text: 'Here’s a draft:\n\n```text\n' + ai.text.trim() + '\n```', noPersona: true };
      },
    },
  };
  function matchGuidedFlow(text) {
    for (const [id, flow] of Object.entries(GUIDED_FLOWS)) {
      const m = String(text || '').trim().match(flow.match);
      if (m) return { id, seed: (m[1] || '').trim() };
    }
    return null;
  }

  // "Why did you do that?" — assembled only from what actually happened (the last run's stored goal/reason/
  // label), never a fresh LLM guess, per the transparency principle behind the whole tier system.
  function explainLastAction(text) {
    const runs = lastRuns(1);
    if (!runs.length) return { text: 'I haven’t run anything yet this session.', noPersona: true };
    const run = runs[0];
    const s = String(text || '').toLowerCase();
    const named = run.steps.find(st => {
      const key = String(st.label || '').toLowerCase().replace(/^(open|close|start|stop|create|write|run|locate|check|stop the|start the)\s+(?:the\s+|a\s+|an\s+)?/, '').replace(/["'`]/g, '').trim();
      return key.length > 2 && s.includes(key);
    });
    if (named) {
      const idx = run.steps.indexOf(named) + 1;
      const why = named.reason ? 'because ' + named.reason.charAt(0).toLowerCase() + named.reason.slice(1)
        : 'it was step ' + idx + ' of ' + run.steps.length + ' in the plan to ' + (run.goal || 'do what you asked') + '.';
      return { text: '**' + named.label + '** — ' + why, noPersona: true };
    }
    const labels = run.steps.map(st => st.label).join(', ');
    return { text: 'You asked me to: "' + (run.goal || 'run ' + plural(run.steps.length, 'step')) + '". I ran ' + plural(run.steps.length, 'step') + ': ' + labels + '.', noPersona: true };
  }

  /* ---------- command learning: a phrase confirmed once is replayed directly next time, no AI call ---------- */
  const LEARNED_KEY = 'jarvis.learned';
  const learnedList = () => store.get(LEARNED_KEY, []);
  const learnedKey = text => NLU.normalize(text, settings.wakeWord).text;
  function learnedMatch(text) {
    return learnedList().find(e => e.phrase === learnedKey(text)) || null;
  }
  function learnSave(text, plan, review = false) {
    const phrase = learnedKey(text);
    const list = learnedList().filter(e => e.phrase !== phrase);
    list.push({ phrase, original: text, goal: plan.goal || '', steps: plan.steps.map(s => ({ tool: s.tool, args: s.args })),
      review, label: plan.steps.map(s => s.label).join(', '), createdAt: Date.now(), uses: 0 });
    while (list.length > 200) list.shift();
    store.set(LEARNED_KEY, list);
  }
  /* ---------- misses & taught phrases ---------- */
  // Phrases the rules didn't understand (sent to the AI planner) or that you corrected ("no, that's wrong") — the
  // raw material for new rules, collected from real use instead of guessed. "What didn't you understand?" lists
  // them; TEACH maps one to a command you type, which then runs through the normal pipeline (rules → preview →
  // permission → verify) — an alias, never a stored tool call that could bypass the checks.
  const MISS_KEY = 'jarvis.misses', ALIAS_KEY = 'jarvis.aliases';
  const aliasList = () => store.get(ALIAS_KEY, []);
  function correctionScope(text) {
    const match = /^(?:open|launch|start|bring up|pull up) (?:the )?(.+)$/.exec(learnedKey(text).replace(/[?.!]+$/, ''));
    if (!match) return '';
    const target = match[1].replace(/ (?:in (?:my |the )?browser|on the web|web|website)$/, '');
    const channel = target === match[1] ? 'default' : 'browser';
    const entry = NLU.findApp(target) || NLU.findSite(target);
    if (!entry?.names.includes(target)) return '';
    return channel + ':' + (entry.k || entry.url);
  }
  function aliasMatch(text) {
    const key = learnedKey(text);
    const list = aliasList();
    const exact = list.find(a => a.phrase === key);
    if (exact) return exact;
    const scope = correctionScope(text);
    if (!scope) return null;
    const matches = list.filter(a => a.scope === scope);
    return matches.length === 1 ? matches[0] : null;
  }
  function forgetCommand(text) {
    const key = learnedKey(text);
    const aliases = aliasList().filter(a => a.phrase !== key);
    const workflows = learnedList().filter(a => a.phrase !== key);
    if (aliases.length === aliasList().length && workflows.length === learnedList().length) return false;
    store.set(ALIAS_KEY, aliases);
    store.set(LEARNED_KEY, workflows);
    if (typeof AdaptiveNLU !== 'undefined') AdaptiveNLU.forgetExample(text);
    return true;
  }
  function recordMiss(text, how) {
    const phrase = learnedKey(text);
    if (!phrase || phrase.length < 3 || aliasMatch(text) || learnedMatch(text)) return;
    const list = store.get(MISS_KEY, []).filter(m => m.phrase !== phrase);
    list.push({ phrase, original: String(text).slice(0, 120), how, at: Date.now() });
    while (list.length > 30) list.shift();
    store.set(MISS_KEY, list);
  }
  const missList = () => store.get(MISS_KEY, []).filter(m => !aliasMatch(m.original) && !learnedMatch(m.original)).reverse();
  const forgetMiss = phrase => store.set(MISS_KEY, store.get(MISS_KEY, []).filter(m => m.phrase !== phrase));
  // → { ok, text }
  function teach(phrase, command, { correction = false } = {}) {
    const cmd = String(command || '').trim().replace(/^["']|["']$/g, '');
    const key = learnedKey(phrase);
    if (!cmd) return { ok: false, text: 'Tell me the command to run, e.g. "set volume to 30".' };
    if (learnedKey(cmd) === key) return { ok: false, text: 'That’s the same phrase — tell me a command I already understand.' };
    if (aliasList().some(a => a.phrase === learnedKey(cmd) && a.phrase !== key)) return { ok: false, text: '“' + cmd + '” is itself a taught phrase — use the command it stands for.' };
    const list = aliasList().filter(a => a.phrase !== key);
    list.push({ phrase: key, original: String(phrase).slice(0, 120), command: cmd.slice(0, 300), ...(correction ? { scope: correctionScope(phrase) } : {}), at: Date.now() });
    while (list.length > 100) list.shift();
    store.set(ALIAS_KEY, list); forgetMiss(key);
    if (typeof AdaptiveNLU !== 'undefined') AdaptiveNLU.teach(phrase,cmd);
    return { ok: true, text: '✓ From now on, “' + phrase + '” means **' + cmd + '**. Say "forget what you’ve learned" to clear taught phrases.' };
  }
  function editAlias(phrase, command) {
    const previous = aliasList().find(a => a.phrase === learnedKey(phrase));
    if (!previous) return { ok:false, text:'I couldn’t find that learned phrase.' };
    return teach(previous.original, command, { correction: !!previous.scope });
  }
  function forgetLearned(phrase) { store.set(LEARNED_KEY, learnedList().filter(e => e.phrase !== phrase)); }
  function forgetAllLearned() { store.set(LEARNED_KEY, []); store.set(ALIAS_KEY, []); }
  const learnedCount = () => learnedList().length + aliasList().length;
  function learnedSummary() {
    const list = learnedList().map(e => ({ original: e.original, label: e.label, uses: e.uses, at: e.createdAt }))
      .concat(aliasList().map(a => ({ original: a.original, label: a.command, at: a.at }))).sort((x, y) => x.at - y.at);
    if (!list.length) return { text: 'I haven’t learned any new phrases yet.', noPersona: true };
    return { text: 'I’ve learned ' + plural(list.length, 'phrase') + ':\n' + list.slice(-10).reverse().map(e => '- "' + e.original + '" → ' + e.label + (e.uses ? ' (used ' + plural(e.uses, 'time') + ')' : '')).join('\n'), noPersona: true };
  }
  // Every step is re-validated (never trust stored args blindly — the allowlist/schemas may have moved on).
  async function runLearned(entry, text) {
    await registry();
    const steps = [];
    for (const call of entry.steps) {
      const j = await callTool('/agent/validate', { tool: call.tool, args: call.args });
      if (!j.ok) { forgetLearned(entry.phrase); return failure(text, 'a command I learned earlier no longer works (' + (j.reason || 'unknown problem') + ') — I’ve forgotten it, please teach me again'); }
      steps.push(fromTool(Object.assign({}, j.step, { id: 'step_' + (steps.length + 1) })));
    }
    const list = learnedList(); const rec = list.find(e => e.phrase === entry.phrase); if (rec) { rec.uses = (rec.uses || 0) + 1; store.set(LEARNED_KEY, list); }
    return execute({ goal: entry.goal, steps }, { source: 'learned', stopOnFail: true, review: entry.review === true });
  }
  function failure(text, reason) {
    return { text: 'I couldn’t build a safe plan for that — ' + reason + '. Nothing was changed.', intent: 'AGENT_FAILED', noPersona: true,
      suggestions: ['Try: open VS Code, then start a 25 minute focus session'], actions: [{ label: 'RETRY', fn: () => handleUser(text, 'text') }, { label: 'JUST ANSWER IT', fn: () => { ctx.answerOnly = true; handleUser(text, 'text'); } }] };
  }
  // Ask the planner. Action requests never fall back to the chat model.
  async function plan(text, tRoute, options = {}) {
    setState('PROCESSING', 'Planning…');
    const t0 = performance.now();
    const j = await callTool('/agent/plan', { text, groundTargets: true, model: llm.model || undefined, context: typeof focusSummary === 'function' ? focusSummary() : '',
      failures: typeof AgentContext !== 'undefined' ? AgentContext.failureAdvice(store.get(RUNS_KEY, [])) : '',
      taskMemory: store.get(RUNS_KEY, []).slice(-2).map(r => r.summary || '').filter(Boolean).join('\n').slice(0, 2400) });
    const ms = performance.now() - t0;
    if (options.epoch !== undefined) {
      const safety = await getJSON('/safety/status');
      if (safety.stopped || safety.epoch !== options.epoch) return { text:'The workflow expired after emergency stop.', runStatus:'cancelled', noPersona:true };
    }
    if (j.ask) return {text:j.ask,clarify:true,noPersona:true};
    if (j.empty) return null;                                // the planner says it isn't an action → normal chat path
    if (!j.ok) {
      log('warn', 'plan rejected: ' + (j.reason || j.error) + ' (' + Math.round(ms) + 'ms)');
      return failure(text, j.reason || j.error || 'unknown problem');
    }
    const steps = j.plan.steps.map(fromTool);
    const workflow = { goal: j.plan.goal, steps: j.plan.steps.map((step, i) => ({ ...step, label: steps[i].label })) };
    const result = await execute({ goal: j.plan.goal, steps }, { source: 'planner', ms_route: tRoute, ms_plan: ms, stopOnFail: true, review: true });
    if (result.runStatus === 'completed' && steps.every(step => step.status === 'verified')) {
      const phrase = options.phrase || text;
      jarvisSay({ text: 'Save this verified workflow as **' + phrase + '**?', noPersona: true,
        confirm: { yes: 'SAVE COMMAND', no: 'JUST THIS TIME', onConfirm: () => {
          learnSave(phrase, workflow, true);
          jarvisSay({ text: 'Saved **' + phrase + '**.', noPersona: true });
        }, onCancel: () => {} } });
    }
    return result;
  }
  // One tool call chosen by the chat model: validate on the server, gate it, run it, verify it.
  async function chatTool(tool, args, tRoute) {
    const j = await callTool('/agent/validate', { tool, args });
    if (!j.ok) {
      log('warn', 'AI tool call rejected: ' + (j.reason || j.error));
      return { text: 'The AI suggested an action I can’t run safely — ' + (j.reason || j.error) + '. Nothing was changed.', intent: 'AGENT_FAILED', noPersona: true };
    }
    return execute({ goal: '', steps: [fromTool(j.step)] }, { source: 'chat', ms_route: tRoute, stopOnFail: true });
  }
  // Unattended steps (routines): rule-engine commands, anything not "safe" is skipped.
  async function runUnattended(name, stepTexts) {
    await registry();
    const steps = stepTexts.map((x, i) => {
      const n = NLU.normalize(x, settings.wakeWord); const p = NLU.classify(n, ctx); p.original = n.original; p.step = x;
      const s = fromRule(p, i);
      if (!known(p)) { s.tier = 'unknown'; s.reason = 'not a command I know'; }
      return s;
    });
    // Nobody is watching a routine/trigger run: changes outside ~/jarvis are refused, not asked about (script.js callTool).
    if (typeof approvalsBlocked !== 'undefined') approvalsBlocked++;
    try { return await execute({ goal: cap(name), steps }, { source: 'routine', unattended: true }); }
    finally { if (typeof approvalsBlocked !== 'undefined') approvalsBlocked--; }
  }
  // Give every direct command an honest receipt. Checks run after the acknowledgement so a slow OS query
  // never delays the answer; actions without a reliable observer are explicitly marked unverified.
  function watchSingle(p, prePromise, result, undoCountBefore) {
    if (!p || !p.intent || /^(CONVERSATION|CANCELLED|CONFIRM|UNKNOWN|SYSTEM|AGENT_RUN)$/.test(p.intent)) return null;
    const s = { intent: p.intent, args: p.args || {}, text: p.text || p.original || '' };
    const one = Array.isArray(result) ? result[0] : result;
    const id = typeof ActionReceipts !== 'undefined' ? ActionReceipts.begin(s.text, s.intent, one && one.text,
      { repeatable: s.intent !== 'OLLAMA_MODELS' }) : null;
    const undoCountAfter = typeof Undo !== 'undefined' ? Undo.size() : 0;
    const undoLabelAtStart = typeof Undo !== 'undefined' ? Undo.peek() : '';
    if (one && id) one.receiptId = id;
    const irreversible = /^(SHUTDOWN|RESTART|SLEEP|LOCK|GIT_COMMIT|SEND_MESSAGE|CALL|DELETE|ERASE|WIPE)$/.test(s.intent);
    const undoable = !irreversible && Number.isFinite(undoCountBefore) && undoCountAfter > undoCountBefore && !!undoLabelAtStart;
    (async () => {
      let v;
      if (one && (one.error || (one.op?.kind !== 'ollama_inventory' && /^(?:I couldn’t|I could not|I can't|Failed to|Error:)/i.test(String(one.text || ''))))) v = { status: 'failed', note: String(one.error || one.text).slice(0, 220) };
      else {
        const pre = prePromise ? await prePromise : null;
        v = await verify(s, one, pre);
        if (v.status === 'unverified' && !v.note) v.note = 'JARVIS replied, but this action has no direct completion check yet.';
      }
      v.undoable = undoable;
      v.undoLabel = undoable ? undoLabelAtStart : '';
      if (id && typeof ActionReceipts !== 'undefined') ActionReceipts.update(id, v);
      log(v.status === 'failed' ? 'warn' : 'agent', 'receipt: ' + (v.note || v.status));
      if (v.status === 'failed' && s.intent !== 'OLLAMA_MODELS') jarvisSay({ text: '⚠ I tried to ' + s.text + ', but the check failed: ' + v.note + '.', intent: 'AGENT_CHECK', noPersona: true, noTTS: true });
    })();
    return id;
  }
  function preSingle(p) {
    if (!/^(OPEN_APPLICATION|CLOSE_APPLICATION)$/.test(p.intent)) return null;
    const app = (NLU.findApp((p.args && p.args.app) || p.text || '') || {}).k;
    return app ? appState(app).then(running => ({ app, running })) : null;
  }
  /* ---------- execution inspector ---------- */
  // One stored run as a readable card: goal, timings, validation, permissions, every step, verification, undo.
  // Built only from what was recorded when the run happened (saveRun), never from a fresh AI guess.
  const fmtMs = ms => ms == null ? '–' : ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(2) + ' s';
  function formatRun(rec) {
    const st = rec.steps || [], n = k => st.filter(s => s.status === k).length;
    const ver = n('verified'), un = n('unverified'), fail = n('failed'), decl = n('declined');
    const refused = st.filter(s => s.tier === 'unknown' || s.tier === 'nested').length;
    const notRun = n('notrun') + n('skipped') + n('blocked');
    const tier = t => st.filter(s => s.tier === t).length, asked = st.filter(s => s.asked).length;
    const undoable = st.reduce((a, s) => a + (s.undoable || 0), 0);
    const status = rec.interrupted ? 'INTERRUPTED' : rec.running ? 'RUNNING' : rec.cancelled ? 'CANCELLED' : fail ? (ver + un ? 'PARTIAL' : 'FAILED') : (decl || notRun) ? 'PARTIAL' : 'COMPLETED';
    const bar = '━'.repeat(34), row = (k, v) => (k + ' '.repeat(13)).slice(0, 13) + v;
    const L = [bar, 'EXECUTION ' + rec.id, bar, '',
      row('Goal', rec.goal || '(no goal text)'), row('Source', rec.source || '–'),
      row('Route', fmtMs(rec.ms_route)) + (rec.ms_plan ? '   Planner ' + fmtMs(rec.ms_plan) : ''), '',
      'Validation', '  ' + (refused ? '⚠ ' + (st.length - refused) + '/' + st.length + ' tools valid, ' + refused + ' refused' : '✓ ' + st.length + '/' + st.length + ' tools valid'), '',
      'Permissions', '  ' + tier('safe') + ' safe · ' + tier('confirm') + ' confirmation · ' + tier('explicit') + ' explicit' + (asked ? ' · asked ' + asked + (decl ? ', declined ' + decl : ', all allowed') : ''), '',
      'Execution'];
    st.forEach((s, i) => L.push('  ' + (i + 1) + '. ' + (ICON[s.status || 'notrun'] || '·') + ' ' + String(s.label || s.tool).slice(0, 44) + '  (' + fmtMs(s.ms_execute) + (s.ms_verify != null ? ' + ' + fmtMs(s.ms_verify) + ' check' : '') + ')' + (s.note ? '\n       ' + String(s.note).slice(0, 70) : '')));
    L.push('', 'Verification', '  ' + ver + ' verified' + (un ? ' · ' + un + ' sent, not checkable' : '') + (fail ? ' · ' + fail + ' failed' : '') + (notRun ? ' · ' + notRun + ' not run' : ''), '',
      'Undo', '  ' + (undoable ? undoable + ' reversible action' + (undoable === 1 ? '' : 's') + ' (say "undo that task")' : 'nothing to reverse'), '',
      row('Total', fmtMs(rec.total)), '', 'STATUS: ' + status, bar);
    return '```text\n' + L.join('\n') + '\n```';
  }
  // id: a run id (any case), or empty for the most recent run.
  function inspect(id) {
    const runs = store.get(RUNS_KEY, []);
    const want = String(id || '').toUpperCase();
    const rec = want ? runs.find(r => r.id === want) : runs[runs.length - 1];
    if (!rec) return { text: want ? 'I have no record of run ' + want + '. Say "show my last runs" to see the recent ones.' : 'I haven’t run any multi-step plans yet, so there is nothing to inspect.', noPersona: true };
    const canUndo = typeof Undo !== 'undefined' && !!Undo.countRun && Undo.countRun(rec.id) > 0;
    return { text: formatRun(rec), noPersona: true, tool: 'agentInspect',
      actions: canUndo ? [{ label: 'UNDO THIS TASK', fn: () => runUndoTask(rec.id) }] : undefined };
  }
  function history() {
    const runs = lastRuns(3);
    if (!runs.length) return { text: 'I haven’t run any multi-step plans yet.' };
    return { text: 'My last ' + plural(runs.length, 'run') + ':\n' + runs.map(r => '- `' + r.id + '` ' + (r.goal || r.source) + ' — ' + r.steps.map(s => ICON[s.status] + ' ' + s.tool).join(', ') + ' · ' + (r.total / 1000).toFixed(1) + 's').join('\n'), noPersona: true };
  }

  registry();
  function reportInterrupted() {
    for (const r of sweepInterrupted()) {
      const done = (r.steps || []).filter(x => x.status === 'verified' || x.status === 'unverified').length, n = (r.steps || []).length;
      log('warn', 'task ' + r.id + ' was interrupted after ' + done + '/' + n + ' steps');
      jarvisSay({ text: '⚠ Task `' + r.id + '` (**' + (r.goal || 'a task') + '**) was interrupted — JARVIS closed or restarted while it ran. ' + done + ' of ' + n + ' steps finished; the rest never ran. Say “inspect ' + r.id + '” to see which, or “undo ' + r.id + '” to reverse what can be.', intent: 'AGENT_INTERRUPTED', noPersona: true });
    }
  }
  { const t = setTimeout(reportInterrupted, 4000), t2 = setInterval(reportInterrupted, 60e3); if (t && t.unref) { t.unref(); t2.unref(); } }
  return { fromTool, cancel, sweepInterrupted, recoverySummary, active: () => [...active].map(r => r.id), route, parts, optimize, splitGoal, annotate, DISTRACTORS, isAction, wantsAction, isQuestion, execute, handleMulti, plan, chatTool, runUnattended, watchSingle, preSingle, history, formatRun, inspect, registry, tierFor, lastRuns, envGoal, prepareEnvironment, retryableSteps,
    learnedMatch, learnSave, runLearned, learnedSummary, forgetAllLearned, learnedCount, recordMiss, missList, forgetMiss, aliasMatch, teach, editAlias, forgetCommand, learnGoal, learnLanguage,
    createProjectGoal, createProject, explainLastAction, LEARN_LANG_MAP,
    designPromptGoal, buildTcreiPrompt, DESIGN_PROMPT_QUESTIONS, DESIGN_PROMPT_STEPS,
    GUIDED_FLOWS, matchGuidedFlow };
})();
