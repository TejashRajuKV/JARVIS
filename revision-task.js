'use strict';
// One interactive task per conversation tab. Persist intent and file references only.
function createRevisionTask({ load, save, call, when, uuid, progress = () => {}, now = Date.now }) {
  let task = load(), running = false, cancelled = false, pauseRequested = false;
  function checkpoint() { save(task); }
  function stop() {
    if (!running) return false;
    cancelled = true;
    return true;
  }
  const takeoverCommand = /^(?:take over(?: the (?:task|revision sheet))?|let me edit(?: the (?:sheet|revision sheet))?|edit (?:the |my )?revision sheet)$/i;
  function requestTakeover(text) {
    if (!running || !takeoverCommand.test(normalize(text))) return false;
    pauseRequested = true;
    task.reviewDraft = true;
    checkpoint();
    return true;
  }
  async function fingerprint(content) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  function normalize(text) {
    return text.trim().replace(/^(?:hey\s+)?jarvis[,\s]+/i, '')
      .replace(/^(?:(?:can|could|would) you\s+|please\s+)/i, '')
      .replace(/[.!?]+$/, '').trim();
  }
  function check() { if (cancelled) throw new Error('Stopped before the next step.'); }
  async function tool(name, args) {
    check();
    const result = await call(name, args);
    if (!result || result.error) throw new Error(result?.error || 'The tool did not reply.');
    return result;
  }
  function output(step, verification) {
    const card = [['Current step', step]];
    if (task.source) card.push(['Source notes', task.source]);
    if (task.file) card.push(['Revision sheet', task.file]);
    if (verification) card.push(['Verified', verification]);
    return { id: task.id, file: task.file, source: task.source, paused: !!task.paused, choosing: !!task.choices, card,
      text: task.file ? 'Saved ‘' + task.file + '’.' : '' };
  }
  function pausedDraft(text) {
    task.paused = true;
    task.reviewDraft = false;
    checkpoint();
    return { ...output('Waiting for your edits', 'The draft was saved and read back.'),
      text: text + ' Save your edits, then say “continue from here”.' };
  }
  function sourceChoices(prefix = '') {
    return { ...output('Choose the source notes'),
      text: prefix + 'Which notes should I use?\n' + task.choices.map((p, i) => (i + 1) + '. ' + p).join('\n'),
      choices: task.choices.map((_, i) => 'Use number ' + (i + 1)) };
  }
  async function finish() {
    if (!task.source) {
      progress('Finding local notes…');
      const found = await tool('/tool/searchFiles', { query: task.topic, studySources: true });
      check();
      const candidates = found.sources || [];
      if (!candidates.length) throw new Error('No matching text, Markdown, or PDF notes found for ‘' + task.topic + '’.');
      const uniqueLatest = task.latest && candidates[0].mtime > (candidates[1]?.mtime || 0) && !found.limited;
      if (found.limited || candidates.length > 1 && !uniqueLatest) {
        task.choices = candidates.slice(0, 8).map(x => x.path);
        checkpoint();
        return sourceChoices();
      }
      task.source = candidates[0].path;
      checkpoint();
    }
    if (task.openSource) {
      check();
      progress('Opening the selected notes…');
      task.openSource = false;
      checkpoint();
      try {
        const opened = await call('/tool/openFile', { name: task.source, exactKind: 'file' });
        task.sourceOpenFailed = !opened?.success;
      } catch { task.sourceOpenFailed = true; }
    }
    if (!task.file) {
      progress('Creating the revision sheet…');
      const read = await tool('/tool/readFile', { name: task.source, exactKind: 'file' });
      const points = [...new Set((read.content || '').split(/\n+|(?<=[.!?])\s+(?=[A-Z])/u)
        .map(x => x.replace(/^\s*[#*>-]+\s*/, '').trim()).filter(x => x.length > 8 && !/^\[page \d+\]$/i.test(x)))];
      if (!points.length) throw new Error('The selected file has too little readable text for a revision sheet.');
      const passages = points.length <= 12 ? points : Array.from({ length: 12 }, (_, i) => points[Math.round(i * (points.length - 1) / 11)]);
      const selected = passages.map(p => p.length > 1000 ? p.slice(0, 1000) + '…' : p);
      const leaf = task.source.split(/[\\/]/).pop();
      const cards = selected.map((p, i) => {
        const term = p.match(/\b\d+(?:\.\d+)?\b|\b[A-Za-z][A-Za-z-]{3,}\b/);
        return term ? (i + 1) + '. ' + p.replace(term[0], '________') : (i + 1) + '. Recall this passage: ' + p.slice(0, 18) + '…';
      });
      const content = '# Revision sheet — ' + task.topic + '\n\nSource: ' + leaf + (read.truncated ? ' (readable excerpt)' : '') +
        '\n\n## Recall practice\n\n' + cards.join('\n\n') + '\n\n## Answer key from your notes\n\n' + selected.map((p,i) => (i+1) + '. ' + p).join('\n\n') + '\n';
      const name = 'Notes/revision-' + task.topic.replace(/[^\p{L}\p{N}]+/gu,'-').slice(0,48) + '-' + task.id + '.md';
      const written = await tool('/tool/writeFile', { name, content });
      if (!(written.success || written.exists) || !written.path) throw new Error('Could not save the sheet.');
      const verified = await tool('/tool/readFile', { name: written.path, exactKind: 'file' });
      if (verified.content !== content) throw new Error('Could not verify the saved sheet. The existing file was preserved.');
      task.baseline = await fingerprint(verified.content);
      task.file = written.path;
      checkpoint();
      check();
    }
    if (task.reviewDraft || pauseRequested) {
      const sourceStatus = task.sourceOpenFailed ? ' The source notes could not be opened in their usual app.' : '';
      return pausedDraft('Your draft is ready to edit.' + sourceStatus);
    }
    if (task.when && !task.reminded) {
      if (!(task.at > now())) {
        task.awaitTime = true;
        checkpoint();
        return { ...output('Choose a reminder time', 'The saved sheet was read back.'), text: 'The sheet is ready. What future time should I use for the reminder?' };
      }
      progress('Saving the study reminder…');
      const r = await tool('/study/reminder', { id: task.id, at: task.at, topic: task.topic, move: !!task.move });
      if (r.id !== task.id || r.at !== task.at) throw new Error('Could not verify the reminder time.');
      task.reminded = true;
      task.move = false;
      checkpoint();
      check();
      if (pauseRequested) return pausedDraft('The reminder was saved before takeover. You can edit the sheet now.');
    }
    task.done = true;
    checkpoint();
    const timing = task.reminded ? ' Reminder set for ' + new Date(task.at).toLocaleString() + '.' : '';
    const result = output('Complete', task.reminded ? 'Sheet read back and reminder confirmed.' : 'Sheet read back.');
    const editStatus = task.reviewed ? (task.edited ? 'I found your saved edits and kept them.' : 'I checked the saved sheet.') + ' ' : '';
    return { ...result, op: { kind: 'revision_sheet', reminded: !!task.reminded },
      text: editStatus + result.text + timing, speak: 'Your revision sheet is ready.' + timing };
  }
  async function command(raw) {
    const s = normalize(raw);
    const pullUp = /^(?:please\s+)?(?:pull up|bring up)\s+/i;
    const request = s.replace(pullUp, 'find ');
    const start = /^(?:please\s+)?(?:find|use|locate)\s+(?:(?:my|the)\s+)?(?:(latest|newest|most recent)\s+)?(.{1,80}?)\s+notes\s*[,;]?\s*(?:(?:and then|and|then|to)\s+)?(?:make|create|prepare|write)\s+(?:me\s+)?(?:a\s+)?(?:revision sheet|study guide)(?:\s*[,;]?\s*(?:(?:and then|and|then)\s+)?remind me\s+(.+))?$/i.exec(request)
      || /^(?:please\s+)?(?:make|create|prepare|write)\s+(?:me\s+)?(?:a\s+)?(?:revision sheet|study guide)\s+(?:from|using)\s+(?:(?:my|the)\s+)?(?:(latest|newest|most recent)\s+)?(.{1,80}?)\s+notes(?:\s*[,;]?\s*(?:(?:and then|and|then)\s+)?remind me\s+(.+))?$/i.exec(request);
    const move = /^(?:move|reschedule|change) (?:that|the) reminder to (.+)$/i.exec(s);
    const choice = /^(?:(?:use|choose|select)\s+)?(?:the\s+|number\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|[1-8])(?:\s+one)?$/i.exec(s);
    const resume = /^(?:continue(?: from here| the revision sheet)?|resume (?:the )?revision sheet|try again|retry)$/i.test(s);
    let recheck = false;
    if (start) {
      const reviewDraft = pullUp.test(s);
      if (task?.paused) return { ...output('Waiting for your edits'), text: 'Finish or cancel the paused revision sheet before starting another.' };
      task = { reviewDraft, openSource: reviewDraft, id: uuid(), latest: !!start[1], topic: start[2].trim(), when: start[3] || '', at: start[3] ? when(start[3].toLowerCase()) : null };
    } else if (!task) return null;
    else if (/^(?:show|check) (?:the )?revision (?:task|status)$/i.test(s)) {
      if (task.paused) return pausedDraft('Your revision sheet is paused.');
      if (task.choices) return sourceChoices();
      return { ...output(task.done ? 'Complete' : 'Waiting to continue'),
        text: task.done ? 'The revision task is complete.' : 'The revision task is waiting for your next instruction.' };
    } else if (task.file && takeoverCommand.test(s)) {
      const status = pausedDraft('You have control of the revision sheet.');
      try {
        const opened = await call('/tool/openFile', { name: task.file, exactKind: 'file' });
        if (!opened?.success) throw new Error();
      } catch { status.text += ' I could not open the sheet. You can open the saved path yourself.'; }
      return status;
    } else if (task.choices && takeoverCommand.test(s)) {
      task.reviewDraft = true;
      checkpoint();
      return sourceChoices('I’ll pause after saving the draft. ');
    } else if (task.paused && resume) {
      recheck = true;
    } else if (task.choices && choice) {
      const n = Number(choice[1]) || ['first','second','third','fourth','fifth','sixth','seventh','eighth'].indexOf(choice[1].toLowerCase()) + 1;
      if (!task.choices[n-1]) return { text: 'Choose a number from 1 to ' + task.choices.length + '.' };
      task.source = task.choices[n-1]; delete task.choices;
    } else if (!task.paused && ((move && task.reminded) || (task.awaitTime && when(s.toLowerCase())))) {
      const t = (move ? move[1] : s).toLowerCase();
      const clock = /^(?:at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t);
      if (clock && task.at && +clock[1] <= (clock[3] ? 12 : 23) && +(clock[2] || 0) < 60) {
        const d = new Date(task.at);
        const hour = Number(clock[1]);
        const afternoon = clock[3] ? clock[3] === 'pm' : d.getHours() >= 12;
        d.setHours(hour > 12 || hour === 0 ? hour : hour % 12 + (afternoon ? 12 : 0), +(clock[2] || 0), 0, 0);
        task.at = d.getTime();
      } else task.at = when(t);
      task.move ||= task.reminded; task.awaitTime = false; task.reminded = false; task.done = false;
    } else if (task.file && /^(?:open|show) (?:it|(?:my |the )?revision sheet)$/i.test(s)) {
      const opened = await call('/tool/openFile', { name: task.file, exactKind: 'file' });
      return { text: opened.success ? 'Requested opening ‘' + task.file + '’.' : opened.error || 'Could not open the sheet.' };
    } else if ((task.paused || !task.done) && /^(?:cancel|stop)(?: the (?:task|revision sheet))?$/i.test(s)) {
      const partial = output('Cancelled'); task = null; checkpoint(); return { text: ('Stopped. ' + partial.text).trim() };
    } else if (task.paused) return null;
    else if (task.done || !resume) {
      // A new conversation subject ends pronoun and ordinal binding.
      task = null;
      checkpoint();
      return null;
    }
    checkpoint(); running = true; cancelled = false; pauseRequested = false;
    try {
      if (recheck) {
        progress('Checking your saved edits…');
        const draft = await tool('/tool/readFile', { name: task.file, exactKind: 'file' });
        if (typeof draft.content !== 'string') throw new Error('Could not read the saved sheet.');
        const current = await fingerprint(draft.content);
        check();
        task.edited = !!task.baseline && task.baseline !== current;
        task.baseline = current;
        task.reviewed = true;
        task.paused = pauseRequested;
        checkpoint();
      }
      return await finish();
    }
    catch (e) { const partial = output(task.paused ? 'Still paused' : 'Interrupted'); return { ...partial, text: [partial.text, e.message, 'Say “try again” to continue.'].filter(Boolean).join(' '), suggestions: ['Try again'] }; }
    finally { running = false; }
  }
  return { command, stop, requestTakeover, active: () => running,
    paused: () => task?.paused && task.file ? { id: task.id, topic: task.topic } : null,
    matches: ({ id, paused, choosing }) => !!id && task?.id === id && !!task.paused === paused && !!task.choices === choosing };
}
if (typeof module !== 'undefined') module.exports = createRevisionTask;
