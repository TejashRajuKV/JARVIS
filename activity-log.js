'use strict';
const ActivityLog = (() => {
  const key = 'jarvis.activityLog';
  const minute = 60000;
  const fold = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();
  function relates(left, right) {
    const a = fold(left), b = fold(right);
    return !!(a && b && ((' ' + a + ' ').includes(' ' + b + ' ') || (' ' + b + ' ').includes(' ' + a + ' ')));
  }
  function rows(manual, focus) {
    return [
      ...(Array.isArray(manual) ? manual : []).filter(row => row?.id).map(row => ({ ...row, source: 'Manual' })),
      ...(Array.isArray(focus) ? focus : []).filter(Boolean).map(row => ({ t: row.t, min: row.min, subject: row.subject || 'Focus session', source: 'Focus timer' })),
    ].filter(row => Number.isFinite(row.t) && Number.isInteger(row.min) && row.min > 0 && typeof row.subject === 'string')
      .sort((a, b) => b.t - a.t);
  }
  function report(entries, period, subject, now) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    if (period === 'this week') start.setDate(start.getDate() - (start.getDay() + 6) % 7);
    if (period === 'yesterday') start.setDate(start.getDate() - 1);
    const until = new Date(start);
    until.setDate(until.getDate() + (period === 'this week' ? 7 : 1));
    return entries.filter(row => row.t >= +start && row.t < +until && row.t <= now && (!subject || relates(row.subject, subject)));
  }
  function create({ store, id, now = Date.now, numbers = text => text, focusHistory }) {
    let displayed = [];
    function command(raw) {
      const text = raw.trim().replace(/^(?:hey\s+)?jarvis[ ,]+/i, '').replace(/[.!?]+$/, '');
      const mutation = /^(?:please\s+)?(?:log|edit activity(?: entry)? #?(\d{1,3}) to)\s+(.+?)\s+(minutes?|mins?|hours?)\s+on\s+(.+)$/i.exec(text);
      if (mutation) {
        const unit = /^hour/i.test(mutation[3]);
        const amount = Number(numbers(mutation[2]));
        const min = amount * (unit ? 60 : 1);
        const subject = mutation[4].trim();
        if (!Number.isInteger(min) || min < 1 || min > 1440 || !subject || subject.length > 100)
          return { text: 'Enter 1 to 1440 minutes and an activity name up to 100 characters.' };
        const saved = store.get(key, []) || [];
        const target = mutation[1] ? displayed[Number(mutation[1]) - 1] : null;
        const previous = target?.id && saved.find(row => row.id === target.id);
        if (mutation[1] && !previous) return { text: 'Show the activity log first, then choose a manual entry number to edit.' };
        const stamp = now();
        const row = { id: previous?.id || id(), t: previous?.t ?? stamp, min, subject,
          updated: Math.max(stamp, (previous?.updated || 0) + 1) };
        store.set(key, previous ? saved.map(item => item.id === row.id ? row : item) : [row, ...saved].slice(0, 600));
        return { text: (previous ? 'Updated to ' : 'Logged ') + min + ' minutes on ' + subject + '.', suggestions: ['Show activity log'] };
      }
      const list = /^(?:show|list)(?: me)? (?:my |the )?activity log(?: (today|yesterday|this week))?$/i.exec(text);
      const query = /^how much time did i (?:spend|log) on (.{1,100}?) (today|yesterday|this week)$/i.exec(text);
      if (!list && !query) return null;
      const period = (query?.[2] || list?.[1] || 'this week').toLowerCase();
      const subject = query?.[1];
      const entries = report(rows(store.get(key, []), focusHistory()), period, subject, now());
      const total = entries.reduce((sum, row) => sum + row.min, 0);
      displayed = entries.slice(0, 12);
      return { text: total + ' minutes logged ' + period + (subject ? ' on ' + subject : '') + '.' +
        (entries.length > displayed.length ? ' Showing the latest ' + displayed.length + ' entries.' : '') +
        (displayed.some(row => row.id) ? ' To correct a manual entry, say “edit activity” followed by its number and the corrected duration and subject.' : ''),
        card: displayed.map((row, index) => [
          '#' + (index + 1) + ' · ' + row.source,
          new Date(row.t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ' · ' + row.min + ' min · ' + row.subject,
        ]) };
    }
    return { command };
  }
  function pick({ now, deadlines, todos, paused, entries = [] }) {
    const due = deadlines.filter(row => !row.done && Number.isFinite(row.due) && row.title)
      .sort((a, b) => a.due - b.due);
    const first = due[0];
    if (paused && (!first || first.due > now + 2 * 86400000 || relates(paused.topic, first.title))) {
      const deadline = due.find(row => relates(paused.topic, row.title));
      return { kind: 'revision', id: paused.id, subject: paused.topic, title: paused.topic + ' revision sheet',
        reason: 'Your revision sheet is paused.', deadline };
    }
    if (first) return { kind: 'deadline', id: first.id, subject: first.title, title: first.title,
      reason: first.due <= now ? 'This deadline is overdue.' : 'This is your next deadline.', deadline: first };
    const open = todos.filter(row => !row.done && row.text);
    const recent = entries.find(row => row.t <= now && row.t >= now - 7 * 86400000 &&
      open.some(todo => relates(todo.text, row.subject)));
    const todo = recent ? open.find(row => relates(row.text, recent.subject)) : open[0];
    return todo ? { kind: 'todo', id: todo.id, subject: todo.text, title: todo.text, reason: recent ? 'This open task matches your recent activity on ' + recent.subject + '.' : 'This is the first open item on your task list.' } : null;
  }
  return { key, create, rows, report, relates, pick, minute };
})();
if (typeof module !== 'undefined') module.exports = ActivityLog;
