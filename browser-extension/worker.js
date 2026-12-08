'use strict';
importScripts('form-dom.js');

const formPath = /^\/forms\/(?:u\/\d+\/)?d\/(?:e\/)?[\w-]+\/viewform\/?$/;
const localOrigins = new Set(['http://localhost:3002', 'http://127.0.0.1:3002']);
const selections = 'selectedForm';
const inspectionKey = 'formInspection';
const submissionKey = 'formSubmission';
let busy = false;

function isForm(url) {
  try {
    const parsed = new URL(url);
    return parsed.origin === 'https://docs.google.com' && formPath.test(parsed.pathname);
  } catch { return false; }
}

chrome.action.onClicked.addListener(async tab => {
  if (!tab.id || !isForm(tab.url)) {
    if (tab.id) await chrome.action.setBadgeText({ tabId: tab.id, text: 'FORM?' });
    return;
  }
  const previous = (await chrome.storage.session.get(selections))[selections];
  if (previous) await chrome.action.setBadgeText({ tabId: previous.id, text: '' }).catch(() => {});
  await chrome.storage.session.remove([inspectionKey, submissionKey]);
  await chrome.storage.session.set({ [selections]: { id: tab.id, url: tab.url, key: crypto.randomUUID() } });
  await chrome.action.setBadgeText({ tabId: tab.id, text: 'ON' });
});

async function run(tabId, func, args = [], documentId) {
  const [result] = await chrome.scripting.executeScript({
    target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
    func, args,
  });
  if (!result || result.error || !result.result) throw Error('The selected tab changed or could not be read. Select the form again.');
  return result;
}

async function operate(request) {
  const selected = (await chrome.storage.session.get(selections))[selections];
  if (!selected) return { needsSelection: true };
  if (request.key && request.key !== selected.key) throw Error('A different form was selected. Ask JARVIS to read it again.');
  if (request.op === 'receipt') {
    const pendingSubmission = (await chrome.storage.session.get(submissionKey))[submissionKey];
    if (!pendingSubmission || pendingSubmission.key !== selected.key) throw Error('No submission is awaiting verification.');
    const receipt = (await run(selected.id, (expectedPath, formUrl) => ({
      verified: location.origin === 'https://docs.google.com' && location.pathname === expectedPath &&
        (document.body?.innerText || '').split(/\r?\n/).some(line=>
          /^(?:your response has been recorded\.?|submit another response|response submitted\.?)$/i.test(line.trim())),
      needsAnswers: location.href === formUrl && [...document.querySelectorAll('[aria-invalid="true"],input:invalid,textarea:invalid,select:invalid')]
        .some(element=>element.getClientRects().length > 0),
    }), [pendingSubmission.path, selected.url])).result;
    if (receipt.needsAnswers) await chrome.storage.session.remove(submissionKey);
    return receipt;
  }
  const tab = await chrome.tabs.get(selected.id);
  if (!isForm(tab.url) || tab.url !== selected.url) throw Error('The selected form changed or closed. Select the current form again.');
  if (request.op === 'inspect') {
    const token = crypto.randomUUID();
    const { result, documentId } = await run(tab.id, observeDom, [token]);
    if (!documentId || result.url !== selected.url) throw Error('The selected form changed.');
    const controls = result.controls.map(({id, enabled, type, inputType, role, name}) => ({
      id, enabled, type, inputType, role, submit: /^submit$/i.test(name),
    }));
    await chrome.storage.session.set({[inspectionKey]:{
      token, documentId, controls, handoff:result.handoff, key:selected.key, expires:Date.now() + 120000,
    }});
    return { ...result, key: selected.key, documentId };
  }
  const observed = (await chrome.storage.session.get(inspectionKey))[inspectionKey];
  if (!observed || observed.key !== selected.key || observed.token !== request.token ||
      observed.expires < Date.now() || observed.handoff) throw Error('Inspect the form again before acting.');
  let action;
  if (request.op === 'fill') {
    if (!Array.isArray(request.drafts) || request.drafts.length > 50) throw Error('The draft is invalid.');
    const changes = request.drafts.map(draft => {
      const control = observed.controls.find(c => c.id === draft.id && c.enabled);
      if (!control) throw Error('An answer no longer matches its question.');
      if (draft.choice === true) return { id: draft.id, kind: 'option' };
      if (typeof draft.value !== 'string' || !draft.value || draft.value.length > 500) throw Error('An answer is invalid.');
      return { id: draft.id, kind: control.type === 'select' ? 'select' : 'text', value: draft.value };
    });
    if (!changes.length) return { matched: 0, total: 0, verified: true };
    action = { action: 'form-fill', changes };
  } else if (request.op === 'submit') {
    const pending = (await chrome.storage.session.get(submissionKey))[submissionKey];
    if (pending?.key === selected.key) throw Error('A submission was already attempted. Check the selected tab before trying again.');
    const submit = observed.controls.filter(c => c.enabled &&
      (c.inputType === 'submit' || (c.type === 'button' || c.role === 'button') && c.submit));
    if (submit.length !== 1) throw Error('Open the final form page with one Submit button.');
    action = { action: 'form-submit', controlId: submit[0].id };
  } else throw Error('Unsupported browser request.');
  const latest = (await chrome.storage.session.get(selections))[selections];
  if (latest?.key !== selected.key) throw Error('A different form was selected. Ask JARVIS to read it again.');
  await chrome.storage.session.remove(inspectionKey);
  // Record the attempt before dispatch. If navigation interrupts the reply, do not send a second click.
  if (request.op === 'submit') await chrome.storage.session.set({[submissionKey]:{
    key:selected.key, path:new URL(selected.url).pathname.replace(/\/viewform\/?$/, '/formResponse'),
  }});
  const { result } = await run(tab.id, actDom, [{ ...action, token: request.token }], observed.documentId);
  return result;
}

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (sender.frameId !== 0 || !localOrigins.has(sender.origin)) return;
  if (busy) { respond({ error: 'Wait for the current browser operation.' }); return; }
  busy = true;
  operate(request).then(respond, error => respond({ error: error.message })).finally(() => { busy = false; });
  return true;
});
