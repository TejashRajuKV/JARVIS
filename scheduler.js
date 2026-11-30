'use strict';
const quietTools = require('./assistant-tools');
/* Server-side reminders and deadline alerts, so they fire even when no JARVIS tab is open.
   The server owns firing; open tabs are told over Server-Sent Events (/api/events) and only display/speak it.
   With no tab open, a Windows toast is shown instead; optionally every alert is also pushed to the user's phone
   through ntfy.sh. Scheduled routines ("routineId") stay in the browser — their step executor lives in the page. */
const { execFile } = require('child_process');
const Study = require('./study');

const DEADLINE_WINDOW = 3 * 36e5;
const KEEP_FIRED = 7 * 864e5;

// Same rules as the page's original nextOccurrence(): missed occurrences are skipped, not replayed.
function nextOccurrence(r, now) {
  let at = r.at;
  const rep = r.repeat;
  // With no explicit day/month in the repeat, keep the reminder's own day-of-month (and month), clamped to month length.
  const dom = rep.day || new Date(r.at).getDate();
  do {
    if (rep.type === 'interval') at += Math.max(6e4, rep.ms || 0);
    else if (rep.type === 'weekly') at += 7 * 864e5;
    else if (rep.type === 'monthly') { // same day-of-month & time; Jan 31 → Feb 28, never a skipped month
      const d = new Date(at); d.setMonth(d.getMonth() + 1, 1);
      d.setDate(Math.min(dom, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
      at = d.getTime();
    }
    else if (rep.type === 'yearly') {
      const d = new Date(at); d.setFullYear(d.getFullYear() + 1, rep.month === undefined ? d.getMonth() : rep.month, 1);
      d.setDate(Math.min(dom, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
      at = d.getTime();
    }
    else {
      const d = new Date(at); d.setDate(d.getDate() + 1);
      if (rep.type === 'weekdays') while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
      at = d.getTime();
    }
  } while (at <= now);
  return at;
}

// Fires what's due; returns the updated list (fired one-offs older than a week dropped) and the events.
function fireDue(list, now) {
  const events = [];
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r !== 'object') continue;
    if (!r.fired && typeof r.at === 'number' && r.at <= now && !r.routineId) {
      const next = Object.assign({}, r);
      if (r.repeat && r.repeat.type) next.at = nextOccurrence(r, now); else next.fired = true;
      events.push({ type: 'reminder', id: r.id, text: String(r.text || 'Reminder'), at: next.at, fired: !!next.fired, ...(r.timerId ? { timer: true } : {}) });
      out.push(next);
    } else if (r.fired && !r.repeat && typeof r.at === 'number' && r.at < now - KEEP_FIRED) {
      continue;
    } else out.push(r);
  }
  return { list: out, events };
}

// A tab writes back its whole reminders array from when it loaded. It may add or delete reminders (kept), but
// it must never un-fire one the server already fired, or move a repeating reminder back in time.
function mergeReminders(serverList, incoming) {
  if (!Array.isArray(incoming)) return incoming;
  const byId = new Map((Array.isArray(serverList) ? serverList : []).filter(r => r && r.id).map(r => [r.id, r]));
  return incoming.map(r => {
    const s = r && byId.get(r.id);
    if (!s) return r;
    const m = Object.assign({}, r);
    if (s.fired) m.fired = true;
    if (r.repeat && typeof s.at === 'number' && typeof r.at === 'number') m.at = Math.max(s.at, r.at);
    return m;
  });
}

function dueDeadlines(deadlines, alerted, now) {
  const seen = new Set(Array.isArray(alerted) ? alerted : []);
  return (Array.isArray(deadlines) ? deadlines : []).filter(d => d && !d.done && typeof d.due === 'number' &&
    d.due > now && d.due - now <= DEADLINE_WINDOW && !seen.has(d.id));
}

// Windows toast via WinRT. Text travels in environment variables and is XML-escaped inside PowerShell.
const TOAST = `$ErrorActionPreference = 'Stop'
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$e = [System.Security.SecurityElement]
$x = New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml("<toast activationType='protocol' launch='" + $e::Escape($env:J_URL) + "'><visual><binding template='ToastGeneric'><text>" + $e::Escape($env:J_TITLE) + "</text><text>" + $e::Escape($env:J_BODY) + "</text></binding></visual><audio src='ms-winsoundevent:Notification.Reminder'/></toast>")
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show((New-Object Windows.UI.Notifications.ToastNotification $x))
'ok'`;

const phoneauth = require('./phoneauth');

module.exports = function setupScheduler(app, { getState, saveState, PORT, IS_WIN, llm, DEFAULT_MODEL, getConfig, saveConfig, procOf = () => null }) {
  const clients = new Set();
  const onLaptop = new Map(); // SSE client → opened on the laptop itself (vs. the phone over Tailscale)
  // The tab that announces (speaks) an alert: the most recent laptop tab, else the most recent tab anywhere.
  const leader = () => { const all = [...clients]; return all.slice().reverse().find(c => onLaptop.get(c)) || all[all.length - 1] || null; };
  const log = (...a) => console.log('[scheduler]', ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  // Same command parser the page uses, to tell questions from commands when no JARVIS tab is open.
  const nluBox = {};
  require('vm').runInNewContext(require('fs').readFileSync(require('path').join(__dirname, 'nlu.js'), 'utf8') + ';this.NLU = NLU;', nluBox);
  const NLU = nluBox.NLU;

  function toast(title, body) {
    if (!IS_WIN) return Promise.resolve(false);
    return new Promise(done => execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', TOAST],
      { windowsHide: true, timeout: 15000, env: { ...process.env, J_TITLE: title, J_BODY: body, J_URL: `http://localhost:${PORT}/` } },
      (err, out) => { const ok = !err && /ok/.test(String(out)); if (!ok) log('toast failed:', err ? err.message.split('\n')[0] : String(out).trim()); done(ok); }));
  }

  // Everything JARVIS publishes carries the "jarvis" tag, so the listener below never answers itself.
  // ntfy.sh limits anonymous senders. So messages go out one at a time, at least a second apart; an identical reply
  // repeated within 30 s is sent once; and after a "429 too many requests" nothing is sent for a while (Retry-After,
  // at least 60 s) instead of hammering the service, which is what leaves the phone app unresponsive.
  const NTFY = (process.env.NTFY_URL || 'https://ntfy.sh').replace(/\/+$/, '');
  // A self-hosted or protected ntfy topic: NTFY_TOKEN is sent as a Bearer token on every request (never logged, never shown). The public ntfy.sh needs none.
  const ntfyHeaders = (h = {}) => (process.env.NTFY_TOKEN ? { ...h, Authorization: 'Bearer ' + process.env.NTFY_TOKEN } : h);
  let ntfyPausedUntil = 0, lastSend = 0, sendChain = Promise.resolve();
  const recentReplies = new Map();
  function ntfyPause(r) {
    const ra = Number(r.headers.get('retry-after'));
    const ms = Math.max(Number(process.env.NTFY_MIN_PAUSE_MS) || 60000, ra > 0 ? ra * 1000 : 0);
    ntfyPausedUntil = Date.now() + ms;
    log('ntfy rate limit hit — pausing phone messages for ' + Math.round(ms / 1000) + ' s');
  }
  function publish(topic, title, message, tags = [], priority = 3) {
    const key = topic + '|' + message, now = Date.now();
    if (title === 'JARVIS') {   // a reply (reminders and alerts are never dropped)
      for (const [k, t] of recentReplies) if (now - t > 30000) recentReplies.delete(k);
      if (recentReplies.has(key)) return Promise.resolve(true);
      recentReplies.set(key, now);
    }
    const job = sendChain.then(async () => {
      if (Date.now() < ntfyPausedUntil) { log('phone push skipped (ntfy rate limit pause)'); return false; }
      const gap = 1000 - (Date.now() - lastSend); if (gap > 0) await wait(gap);
      lastSend = Date.now();
      try {
        const r = await fetch(NTFY + '/', { method: 'POST', headers: ntfyHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ topic, title, message, tags: ['jarvis', ...tags], priority }) });
        if (r.status === 429) ntfyPause(r);
        else if (!r.ok) log('phone push failed: HTTP', r.status);
        return r.ok;
      } catch (e) { log('phone push failed:', e.message); return false; }
    });
    sendChain = job.catch(() => false);
    return job.then(ok => { if (!ok) recentReplies.delete(key); return ok; });
  }
  async function phonePush(settings, title, body) {
    const topic = String(settings.phoneTopic || '');
    if (!settings.phonePush || !/^[\w-]{8,64}$/.test(topic)) return false;
    return publish(topic, title, body, ['alarm_clock'], 4);
  }

  /* ---- messages FROM the phone: JARVIS listens to the same ntfy topic ---- */
  const wantedTopic = () => {
    const s = getState()['jarvis.settings'] || {};
    return s.phonePush && /^[\w-]{8,64}$/.test(String(s.phoneTopic || '')) ? String(s.phoneTopic) : null;
  };
  const recentPhone = [];
  const unlockFails = [];
  const usedSteps = new Set(); // authenticator time-steps already used, so a code seen on the topic can't be replayed
  const UNLOCK_MS = 10 * 6e4;                       // how long one code keeps the phone unlocked (anyone watching the topic could send commands meanwhile)
  const UNLOCK_MIN = Math.round(UNLOCK_MS / 6e4);
  let unlockedUntil = 0;
  let stream = null;
  const lastIds = {};
  async function askLocalAI(text) {
    try {
      // The model picked in Settings (local or cloud), else the default local one.
      const model = (getState()['jarvis.settings'] || {}).model || DEFAULT_MODEL;
      const out = await llm.complete({ priority: 2, model, temperature: 0.5, maxTokens: 300, timeoutMs: 90000,
        system: 'You are J.A.R.V.I.S., replying to a message from your user\'s phone. Answer in at most 4 short sentences. You cannot perform actions on the laptop right now.',
        messages: [{ role: 'user', content: text }] });
      return out || null;
    } catch { return null; }
  }
  async function onPhoneMessage(text, id, topic) {
    const now = Date.now();
    while (recentPhone.length && recentPhone[0] < now - 10 * 6e4) recentPhone.shift();
    // Tight while locked (stops spam and code guessing), roomier once unlocked with the authenticator.
    const limit = now < unlockedUntil ? 60 : 15;
    if (recentPhone.length >= limit) { if (recentPhone.length === limit) { recentPhone.push(now); await publish(topic, 'JARVIS', 'Too many messages — I’m ignoring new ones for a few minutes.'); } return; }
    recentPhone.push(now);
    // Security before execution: the topic is public, so commands only run after "unlock <6-digit code>" from
    // the user's authenticator app, for 10 minutes (or until "lock"). The code itself never reaches the page.
    // STRICT MODE (Settings → Phone alerts): no unlock window at all — every command starts with its own fresh code ("482913 open chrome"), and a code works once.
    const auth = getConfig().phoneAuth;
    const say = msg => publish(topic, 'JARVIS', msg);
    // Accepts "unlock 482913", just "482913", or the code as Google Authenticator shows it ("482 913"), also "code: 482-913".
    let strictOk = false;
    if ((getState()['jarvis.settings'] || {}).phoneStrict === true) {
      if (!auth || !auth.secret) return say('Set up the authenticator first: JARVIS Settings → Phone alerts → SET UP PHONE COMMANDS.');
      const sm = /^(?:(?:unlock|code|otp|pin)\s*[:\-]?\s*)?(\d{3})[\s-]?(\d{3})(?:\s*[:,\-]\s*|\s+)(\S[\s\S]*)$/i.exec(text.replace(/\s+/g, ' ').trim());
      if (!sm) return say('🔒 Strict mode is on: start EVERY command with a fresh 6-digit code from your authenticator, like “482913 open chrome”. (A code works once.)');
      while (unlockFails.length && unlockFails[0] < now - 10 * 6e4) unlockFails.shift();
      if (unlockFails.length >= 5) return say('Too many wrong codes — try again in 10 minutes.');
      if (!phoneauth.verifyCode(auth.secret, sm[1] + sm[2], now, usedSteps)) { unlockFails.push(now); log('phone strict: wrong or used code'); return say('❌ That code didn’t work (each code is good once, and only for about 30 seconds). Send the NEWEST 6 digits with your command.'); }
      unlockFails.length = 0; strictOk = true; text = sm[3].trim().slice(0, 500);
    }
    const m6 = /^(?:(?:unlock|code|otp|pin)\s*[:\-]?\s*)?(\d{3})[\s-]?(\d{3})[.!]?$/i.exec(text.replace(/\s+/g, ' ').trim());
    const unlock = m6 ? [m6[0], m6[1] + m6[2]] : null;
    if (unlock && !strictOk) {
      if (!auth || !auth.secret) return say('Set up the authenticator first: JARVIS Settings → Phone alerts → SET UP PHONE COMMANDS.');
      while (unlockFails.length && unlockFails[0] < now - 10 * 6e4) unlockFails.shift();
      if (unlockFails.length >= 5) return say('Too many wrong codes — try again in 10 minutes.');
      if (!phoneauth.verifyCode(auth.secret, unlock[1], now, usedSteps)) { unlockFails.push(now); log('phone unlock: wrong code'); return say('❌ That code didn’t match. Use the NEWEST 6 digits under "JARVIS" in Google Authenticator (they change every 30 seconds). If JARVIS isn’t in the app, add it first: laptop → JARVIS → Settings → Guided setup → PHONE → step 3.'); }
      unlockedUntil = now + UNLOCK_MS; unlockFails.length = 0;
      log('phone unlocked for ' + UNLOCK_MIN + ' min');
      return say('🔓 Unlocked for ' + UNLOCK_MIN + ' minutes. Send your commands — "lock" to lock again.');
    }
    if (/^lock$/i.test(text.trim())) { unlockedUntil = 0; log('phone locked'); return say('🔒 Locked.'); }
    if (!auth || !auth.secret) return say('Phone commands aren’t set up yet: JARVIS Settings → Phone alerts → SET UP PHONE COMMANDS.');
    if (!strictOk && now > unlockedUntil) return say('🔒 Locked, so nobody else can control your laptop. Open Google Authenticator on this phone, find "JARVIS", and send the 6 digits it shows (e.g. 482913). Not added JARVIS to Google Authenticator yet? On the laptop: JARVIS → Settings → Guided setup → PHONE → step 3.');
    log('phone message:', text.slice(0, 80), clients.size ? '→ tab' : '→ answered by the server (no tab open)');
    if (clients.size) return broadcast({ type: 'phone', id, text });
    // No JARVIS tab open: actions live in the page, so only questions can be answered from here.
    const p = NLU.classify(NLU.normalize(text, (getState()['jarvis.settings'] || {}).wakeWord || 'jarvis'), {});
    if (p.intent !== 'CONVERSATION' && p.confidence >= 0.85)
      return publish(topic, 'JARVIS', `JARVIS isn't open on your laptop, so I can't do "${text.slice(0, 80)}" right now. Open JARVIS and send it again — questions still work without it.`);
    await publish(topic, 'JARVIS', (await askLocalAI(text)) || 'The local AI isn’t available right now.');
  }
  async function listenToPhone() {
    let delay = 2000;
    for (;;) {
      const topic = wantedTopic();
      if (!topic) { await wait(10000); continue; }
      const ctrl = new AbortController(); stream = { topic, ctrl };
      try {
        const r = await fetch(`${NTFY}/${topic}/json` + (lastIds[topic] ? `?since=${lastIds[topic]}` : ''), { signal: ctrl.signal, headers: ntfyHeaders() });
        if (r.status === 429) ntfyPause(r);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        log('listening for phone messages'); delay = 2000;
        const dec = new TextDecoder(); let buf = '';
        for await (const chunk of r.body) {
          buf += dec.decode(chunk, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
            let ev; try { ev = JSON.parse(line); } catch { continue; }
            if (ev.event !== 'message') continue;
            lastIds[topic] = ev.id;
            if ((ev.tags || []).includes('jarvis')) continue;
            const text = String(ev.message || '').trim().slice(0, 500);
            if (text) onPhoneMessage(text, ev.id, topic).catch(e => log('phone message error:', e.message));
          }
        }
      } catch (e) { if (!ctrl.signal.aborted) log('phone listener:', e.message); }
      stream = null;
      await wait(Math.max(delay, ntfyPausedUntil - Date.now())); delay = Math.min(60000, delay * 2);
    }
  }
  // Reconnect when phone alerts are switched off/on or the topic changes.
  setInterval(() => { if (stream && stream.topic !== wantedTopic()) stream.ctrl.abort(); }, 10000);
  listenToPhone();
  // Authenticator setup — only from the JARVIS page on the laptop itself (never over Tailscale or another site).
  const fromLaptopPage = req => req.headers['sec-fetch-site'] === 'same-origin' && /^(localhost|127\.0\.0\.1):/.test(String(req.headers.host || ''));
  app.get('/api/phone/auth', (req, res) => {
    const a = getConfig().phoneAuth;
    res.json({ configured: !!(a && a.secret), unlockedUntil: unlockedUntil > Date.now() ? unlockedUntil : 0, strict: (getState()['jarvis.settings'] || {}).phoneStrict === true, unlockMin: UNLOCK_MIN, token: !!process.env.NTFY_TOKEN });
  });
  app.post('/api/phone/auth/setup', (req, res) => {
    if (!fromLaptopPage(req)) return res.status(403).json({ error: 'Set this up from JARVIS on the laptop.' });
    const cfg = getConfig();
    if (!cfg.phoneAuth || !cfg.phoneAuth.secret || (req.body && req.body.reset === true)) {
      cfg.phoneAuth = { secret: phoneauth.newSecret(), createdAt: Date.now() }; saveConfig();
      unlockedUntil = 0; usedSteps.clear(); log('phone authenticator key ' + (req.body && req.body.reset ? 'reset' : 'created'));
    }
    res.json({ secret: cfg.phoneAuth.secret, uri: phoneauth.otpauthUri(cfg.phoneAuth.secret) });
  });
  // "Why is my code wrong?" — typed on the laptop. Says whether the code belongs to this key, and if the laptop clock
  // is off (codes are time-based). Doesn't unlock anything and doesn't use the code up.
  app.post('/api/phone/auth/check', async (req, res) => {
    if (!fromLaptopPage(req)) return res.status(403).json({ error: 'Check this on the laptop.' });
    const a = getConfig().phoneAuth;
    if (!a || !a.secret) return res.json({ result: 'no-key' });
    const code = String((req.body && req.body.code) || '').replace(/\D/g, '');
    if (code.length !== 6) return res.json({ result: 'bad-format' });
    let skew = null; // seconds the laptop clock is off, from an internet time source
    try { const r = await fetch(NTFY + '/', { method: 'HEAD', signal: AbortSignal.timeout(5000) }); const d = Date.parse(r.headers.get('date')); if (d) skew = Math.round((Date.now() - d) / 1000); } catch {}
    const now = Date.now();
    let offset = null;
    for (let s = -20; s <= 20 && offset === null; s++) if (phoneauth.totpAt(a.secret, now + s * 30000) === code) offset = s * 30;
    res.json({ result: offset === null ? 'other-key' : Math.abs(offset) <= 60 ? 'ok' : 'clock', offset, skew });
  });

  // The page's answer to a phone message goes back to the phone.
  app.post('/api/phone/reply', async (req, res) => {
    const topic = wantedTopic();
    const text = String((req.body && req.body.text) || '').trim().slice(0, 1500);
    if (!topic || !text) return res.status(400).json({ error: 'phone alerts are off' });
    res.status((await publish(topic, 'JARVIS', text)) ? 200 : 502).json({ success: true });
  });

  // A TEXT-ONLY alert from the laptop page (the room-watch camera: "movement seen at 3:42 pm"). Never a picture: the public ntfy
  // server must not receive camera images. Laptop page only, and at most one per kind every 5 minutes.
  const lastAlert = new Map();
  app.post('/api/phone/alert', async (req, res) => {
    if (!fromLaptopPage(req)) return res.status(403).json({ error: 'Phone alerts can only be sent from JARVIS on the laptop.' });
    const topic = wantedTopic();
    const text = String((req.body && req.body.text) || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    const kind = String((req.body && req.body.kind) || 'general').replace(/[^\w-]/g, '').slice(0, 20) || 'general';
    if (!topic) return res.status(400).json({ error: 'Phone alerts are off.' });
    if (!text) return res.status(400).json({ error: 'There is nothing to send.' });
    const cool = Number(process.env.JARVIS_ALERT_COOLDOWN_MS) || 300000, now = Date.now();
    if (now - (lastAlert.get(kind) || 0) < cool) return res.json({ success: true, sent: false, reason: 'cooldown' });
    lastAlert.set(kind, now);
    const ok = await publish(topic, 'JARVIS alert', text, ['warning'], 4);
    if (!ok) lastAlert.delete(kind);
    res.status(ok ? 200 : 502).json({ success: ok, sent: ok });
  });

  function broadcast(ev) {
    const lead = leader();
    for (const c of clients) {
      try { c.write(`event: ${ev.type}\ndata: ${JSON.stringify(Object.assign({}, ev, { lead: c === lead }))}\n\n`); } catch {}
    }
  }
  app.locals.broadcast = broadcast;   // server.js uses it to tell other tabs about a changed chat
  app.locals.notifyAgentJob = ev => deliver({ ...ev, type: 'agent-job' }, 'JARVIS task',
    'Task ' + ev.status + ': ' + ev.goal + '. Open JARVIS to review the result.');

  // Never throws: reminders are saved as fired before they are delivered, so one failed delivery must not skip the rest.
  async function deliver(ev, title, body) {
    try {
      if (app.locals && typeof app.locals.phoneHubNotify === 'function') {
        app.locals.phoneHubNotify({ type: ev.type, title, body, sourceId: ev.id || ev.triggerId || ev.deadlineId });
      }
      const state = getState();
      const settings = state['jarvis.settings'] || {};
      const tabs = clients.size;
      const kind = ev.timer ? 'timer' : ev.type;
      const quiet = quietTools.holdAlert(state, kind);
      if (quiet) {
        quietTools.addRecap(state, { id: kind + ':' + (ev.id || ev.deadlineId || '') + ':' + (ev.at || ev.due || Date.now()), kind, text: body });
        saveState();
      }
      if (tabs) broadcast(quiet ? { ...ev, quiet } : ev); else if (!quiet) await toast(title, body);
      await phonePush(settings, title, body);
      // Outbound calls are an explicit opt-in, never enabled just by installing Phone Hub.
      if ((ev.type === 'reminder' || ev.type === 'deadline') && !ev.panic && settings.alerts !== false && getState()['jarvis.panic'] !== true && process.env.JARVIS_CALL_ON_REMINDERS === 'true' && app.locals && typeof app.locals.jarvisCall === 'function') {
        try { await app.locals.jarvisCall({ message: title + '. ' + body }, { source: 'reminder' }); }
        catch (callError) { log('optional reminder call skipped:', callError.code || callError.message); }
      }
      log(`${ev.type} fired: ${body} → ${quiet ? 'quiet recap' : tabs ? tabs + ' tab(s)' : 'Windows toast'}${settings.phonePush ? ' + phone' : ''}`);
    } catch (e) { log(`${ev.type} delivery failed: ${body} (${e && e.message})`); }
  }

  async function tick() {
    const state = getState();
    const now = Date.now();
    let changed = false;
    const panic = state['jarvis.panic'] === true;
    const { list, events } = fireDue(state['jarvis.reminders'], now);
    if (events.length || (Array.isArray(state['jarvis.reminders']) && list.length !== state['jarvis.reminders'].length)) {
      state['jarvis.reminders'] = list; changed = true;
    }
    const settings = state['jarvis.settings'] || {};
    // Panic mode: deadlines/weekly digests/triggers hold; reminders still record as fired (never lost) but say so.
    const due = settings.initiative !== 'suggest' || settings.alerts === false || panic ? [] : dueDeadlines(state['jarvis.deadlines'], state['jarvis.serverAlerted'], now);
    if (due.length) {
      const live = new Set((state['jarvis.deadlines'] || []).map(d => d && d.id));
      state['jarvis.serverAlerted'] = (state['jarvis.serverAlerted'] || []).filter(id => live.has(id)).concat(due.map(d => d.id));
      changed = true;
    }
    // Sunday evening: a short summary of the week (once per week; only if something was logged; part of Smart alerts).
    const nowD = new Date(now);
    let weekly = null;
    if (!panic && settings.initiative === 'suggest' && settings.alerts !== false && nowD.getDay() === 0 && nowD.getHours() >= 19 && state['jarvis.weeklySent'] !== Study.weekId(nowD)) {
      const w = Study.weekSummary(state['jarvis.stats'], state['jarvis.sessions'], nowD.toISOString().slice(0, 10), now);
      state['jarvis.weeklySent'] = Study.weekId(nowD); changed = true;
      if (w.any) weekly = w.lines.join(' · ');
    }
    if (changed) saveState();
    if (weekly) await deliver({ type: 'reminder', digest: true, id: 'weekly-' + Study.weekId(nowD), text: '📊 Your week: ' + weekly }, 'JARVIS — your week', weekly);
    for (const ev of events) await deliver(panic ? { ...ev, panic: true } : ev, 'JARVIS reminder', ev.text);
    for (const d of due) {
      const hrs = Math.max(1, Math.round((d.due - now) / 36e5));
      const time = new Date(d.due).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      await deliver({ type: 'deadline', id: d.id, title: String(d.title || 'Deadline'), due: d.due }, 'JARVIS — deadline soon', `${d.title} is due at ${time} (about ${hrs}h left).`);
    }
  }
  let running = false;
  setInterval(() => { if (running) return; running = true; tick().catch(e => log('tick error:', e.message)).finally(() => { running = false; }); }, 15000);

  /* ---- triggers: "when the charger is plugged in / an app opens / Wi-Fi connects, run a routine" ---- */
  // Watches only what the enabled triggers need (so no PowerShell/netsh runs when there are none), and announces an
  // edge to the open tab, which runs the routine (routine steps live in the page and only ever run safe-tier steps).
  // With no tab open it shows a toast and holds the trigger for 10 minutes, to run when a tab connects.
  const Triggers = require('./triggers');
  let prevSnap = null, watching = false, pendingTriggers = [];
  app.locals.marksPowerSample = () => prevSnap && { battery: prevSnap.battery, charger: prevSnap.charger };
  app.locals.marksDesktopAlert = toast;
  const lastFired = new Map();
  let lastChargerAnnounced = 0; // debounce for the built-in charger announcements (edges can flutter)
  // Other modules (the global hotkey) reuse the same channel to reach the open tab, or hold an event until one connects.
  app.locals.broadcast = broadcast; app.locals.tabCount = () => clients.size; app.locals.hold = ev => pendingTriggers.push({ ev, at: Date.now() });
  const run = (cmd, args) => new Promise(res => execFile(cmd, args, { windowsHide: true, timeout: 15000, maxBuffer: 4e6 }, (e, o) => res(e ? null : String(o))));
  async function sampleSensors(need) {
    const s = {};
    if (!IS_WIN) return s;
    if (need.power) {
      const o = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Battery | Select-Object -First 1 EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress']);
      // Plugged in: on AC (2), fully charged on AC (3), or any charging state (6-9). 3 matters: without it,
      // unplugging a full battery (3 → 1) would look like "not charging → not charging" and stay silent.
      try { const j = JSON.parse(o); s.battery = +j.EstimatedChargeRemaining; s.charger = [2, 3, 6, 7, 8, 9].includes(+j.BatteryStatus); } catch { s.battery = null; s.charger = null; }
    }
    if (need.apps) {
      const o = await run('tasklist', ['/FO', 'CSV', '/NH']);
      if (o) s.apps = [...new Set(o.split(/\r?\n/).map(l => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean).map(n => n.replace(/\.exe$/i, '').toLowerCase()))];
    }
    if (need.wifi) {
      const o = await run('netsh', ['wlan', 'show', 'interfaces']);
      const m = o && o.match(/^\s*SSID\s*:\s*(.+)$/m);
      s.wifi = m ? m[1].trim() : null;
    }
    return s;
  }
  async function fireTrigger(t) {
    const state = getState();
    const r = (state['jarvis.routines'] || []).find(x => x && x.id === t.routineId);
    const name = t.routineName || (r && r.name) || 'a routine';
    const label = t.label || Triggers.describeWhen(t.when);
    const ev = { type: 'trigger', triggerId: t.id, routineId: t.routineId, text: '⚡ ' + label + ' — running "' + name + '"' };
    if (quietTools.holdAlert(state, 'trigger')) {
      ev.quiet = true;
      quietTools.addRecap(state, { id: 'trigger:' + t.id + ':' + Date.now(), kind: 'trigger',
        text: label + (clients.size ? ' — triggered ' : ' — waiting for JARVIS to open: ') + name });
      saveState();
    }
    if (typeof app.locals.phoneHubNotify === 'function') app.locals.phoneHubNotify({ type: 'trigger', title: 'JARVIS trigger', body: label + ' — running ' + name, sourceId: t.id });
    if (clients.size) broadcast(ev);
    else {
      pendingTriggers.push({ ev, at: Date.now() });
      if (!ev.quiet) await toast('JARVIS trigger', label + ' — open JARVIS to run "' + name + '"');
    }
    log('trigger fired:', label, '→', name, clients.size ? '(' + clients.size + ' tab(s))' : '(no tab — toast, held 10 min)');
  }
  async function watchTick() {
    if (getState()['jarvis.panic'] === true) { prevSnap = null; return; } // panic: no triggers, no sensor polling
    const list = (getState()['jarvis.triggers'] || []).filter(t => t && t.enabled !== false && t.when && t.routineId);
    const settings = getState()['jarvis.settings'] || {};
    // Built-in charger announcements need no trigger — but honour the same off switches (Smart alerts, panic).
    const announceCharger = settings.chargerAlerts !== false && settings.alerts !== false;
    const marksPower = app.locals.marksPowerActive?.() === true;
    if (!list.length && !announceCharger && !marksPower) { prevSnap = null; return; }
    const need = Triggers.needs(list);
    if (announceCharger || marksPower) need.power = true;
    const cur = { ...(prevSnap || {}), ...(await sampleSensors(need)) };
    if (announceCharger) {
      const edge = Triggers.chargerEdge(prevSnap, cur);
      if (edge && Date.now() - lastChargerAnnounced > 6e4) {
        lastChargerAnnounced = Date.now();
        const m = Triggers.chargerText(edge, cur.battery);
        await deliver({ type: 'charger', plugged: edge === 'plugged', battery: cur.battery, text: m.body }, 'JARVIS — ' + m.title.toLowerCase(), m.body);
      }
    }
    for (const id of Triggers.diffTriggers(prevSnap, cur, list, Date.now(), lastFired, procOf)) { const t = list.find(x => x.id === id); if (t) await fireTrigger(t); }
    prevSnap = cur;
  }
  setInterval(() => { if (watching) return; watching = true; watchTick().catch(e => log('trigger watch error:', e.message)).finally(() => { watching = false; }); }, 20000);

  // Server-Sent Events for open tabs. Same-origin only (EventSource from another site is refused).
  app.get('/api/events', (req, res) => {
    if (req.headers['sec-fetch-site'] !== 'same-origin') return res.status(403).end();
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write('retry: 5000\n\n');
    clients.add(res); onLaptop.set(res, /^(localhost|127\.0\.0\.1):/.test(String(req.headers.host || '')));
    // Triggers that fired while no tab was open (< 10 min ago) run now that one is here.
    const held = pendingTriggers.filter(p => Date.now() - p.at < 10 * 6e4); pendingTriggers = [];
    held.forEach((p, i) => setTimeout(() => broadcast(p.ev), 2500 + i * 1500));
    const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
    req.on('close', () => { clearInterval(beat); clients.delete(res); onLaptop.delete(res); });
  });

  app.post('/api/notify/test', async (req, res) => {
    const settings = Object.assign({}, getState()['jarvis.settings'] || {}, { phonePush: true, phoneTopic: req.body && req.body.topic });
    if (!/^[\w-]{8,64}$/.test(String(settings.phoneTopic || ''))) return res.status(400).json({ error: 'invalid topic' });
    const ok = await phonePush(settings, 'JARVIS test', 'Phone alerts are working. Reminders will show up here.');
    res.status(ok ? 200 : 502).json(ok ? { success: true } : { error: 'Could not reach ntfy.sh — are you online?' });
  });
};
module.exports.nextOccurrence = nextOccurrence;
module.exports.fireDue = fireDue;
module.exports.mergeReminders = mergeReminders;
module.exports.dueDeadlines = dueDeadlines;
