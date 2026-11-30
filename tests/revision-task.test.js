'use strict';
const assert = require('./lib/assertions')('revision-task');
const create = require('../revision-task');
const { startServer } = require('./lib/server');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  let server = await startServer({ keepHome: true });
  const home = server.home;
  let saved, cancelAtRead = false, takeOverAtRead = false, job;
  const launches = [];
  const wire = () => create({
    load: () => structuredClone(saved), save: value => { saved = structuredClone(value); },
    call: async (route, body) => {
      if (route === '/tool/openFile') { launches.push(body); return { success: true }; }
      const reply = (await server.post('/api' + route, body)).json;
      if (cancelAtRead && route === '/tool/readFile') { cancelAtRead = false; job.stop(); }
      if (takeOverAtRead && route === '/tool/readFile') {
        takeOverAtRead = false;
        assert.equal(job.requestTakeover('Hey Jarvis, take over the revision sheet'), true);
      }
      return reply;
    },
    when: () => Date.now() + 86400000, uuid: () => require('node:crypto').randomUUID()
  });
  try {
    job = wire();
    assert.equal(await job.command('How do I make a revision sheet from my physics notes?'), null);
    const missing = await job.command('Make a study guide from my nonexistentsubject notes');
    assert.match(missing.text, /No matching/);
    assert.ok(!saved.file);
    const older = (await server.post('/api/tool/writeFile', { name:'fixturephysics-old.md', content:'Older notes about lenses.' })).json.path;
    fs.utimesSync(older, new Date(1), new Date(1));
    const newer = (await server.post('/api/tool/writeFile', { name:'fixturephysics-new.md', content:'Mirrors reflect visible light.' })).json.path;
    cancelAtRead = true;
    const interrupted = await job.command('Prepare a revision sheet from my latest fixturephysics notes and remind me tomorrow');
    assert.match(interrupted.text, /Stopped/);
    assert.equal(saved.source, newer);
    assert.equal(saved.file, undefined);
    const claim = { key:'routine:fixture:' + Date.now(), ttlSec:21600 };
    assert.equal((await server.post('/api/claim',claim)).json.won,true);
    await server.stop();
    server = await startServer({ home });
    assert.equal((await server.post('/api/claim',claim)).json.won,false);
    job = wire();
    const resumed = await job.command('try again');
    assert.equal(resumed.op?.kind,'revision_sheet');
    assert.ok(fs.readFileSync(saved.file,'utf8').includes('Mirrors reflect visible light.'));
    const state = JSON.parse(fs.readFileSync(path.join(server.sandbox,'.jarvis-state.json'),'utf8'));
    assert.equal(state['jarvis.reminders'].filter(r => r.id === saved.id).length,1);
    assert.equal(await job.command('try again'),null);
    const choice = await job.command('Pull up my fixturephysics notes and make a revision sheet and remind me tomorrow');
    assert.match(choice.text, /Which notes/);
    const paused = await job.command('use the second one');
    assert.ok(paused.paused && paused.file);
    assert.equal(launches.at(-1).name, older);
    assert.equal(launches.at(-1).exactKind, 'file');
    const draftPath = saved.file, draftId = saved.id;
    const reminders = () => JSON.parse(fs.readFileSync(path.join(server.sandbox,'.jarvis-state.json'),'utf8'))['jarvis.reminders'];
    assert.equal(reminders().filter(r => r.id === draftId).length, 0);
    assert.match((await job.command('take over the revision sheet')).text, /You have control/);
    assert.equal(launches.at(-1).name, draftPath);
    assert.equal(await job.command('What is inertia?'), null);
    job = wire();
    assert.ok((await job.command('show revision task')).paused);
    fs.renameSync(draftPath, draftPath + '.backup');
    assert.ok((await job.command('continue from here')).paused);
    assert.equal(reminders().filter(r => r.id === draftId).length, 0);
    const edited = '# My revision plan\n\nStudy lenses first.\n';
    fs.renameSync(draftPath + '.backup', draftPath);
    fs.writeFileSync(draftPath, edited);
    const handedBack = await job.command('continue from here');
    assert.match(handedBack.text, /found your saved edits and kept them/);
    assert.equal(handedBack.op.reminded, true);
    assert.equal(fs.readFileSync(draftPath, 'utf8'), edited);
    assert.equal(reminders().filter(r => r.id === draftId).length, 1);
    assert.equal(await job.command('continue from here'), null);

    await job.command('Find my fixturephysics notes and make a revision sheet and remind me tomorrow');
    assert.match((await job.command('take over')).text, /pause after saving the draft/);
    assert.ok((await job.command('use number 1')).paused);
    await job.command('cancel the revision sheet');

    takeOverAtRead = true;
    const interruptedForEdit = await job.command('Make a revision sheet from my latest fixturephysics notes and remind me tomorrow');
    assert.ok(interruptedForEdit.paused && interruptedForEdit.file);
    const cancelledId = saved.id;
    assert.match((await job.command('cancel the revision sheet')).text, /Stopped/);
    assert.equal(reminders().filter(r => r.id === cancelledId).length, 0);
    assert.ok(fs.existsSync(interruptedForEdit.file));
    assert.report();
  } finally {
    await server.stop();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
