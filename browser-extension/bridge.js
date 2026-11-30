'use strict';
if (['http://localhost:3002', 'http://127.0.0.1:3002'].includes(location.origin)) {
  window.addEventListener('message', async event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.channel !== 'jarvis-form-request') return;
    const { id, request } = event.data;
    let result;
    try { result = await chrome.runtime.sendMessage(request); }
    catch { result = { error: 'The browser connection was lost. Reload JARVIS and select the form again.' }; }
    window.postMessage({ channel: 'jarvis-form-response', id, result }, location.origin);
  });
}
