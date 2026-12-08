'use strict';
const assert = require('node:assert/strict');
const { run } = require('../scripts/jarvis-learning');
const baseline = run();
const result = run({
  corrections:[{intent:'GOOGLE_FORM',text:'open the connected questionnaire and fill its blank answers'}],
  sessions:[{events:[['GOOGLE_FORM','clarify'],['GOOGLE_FORM','review'],['GOOGLE_FORM','verified']]}],
});
assert.equal(result.supervised.examples, baseline.supervised.examples+1);
assert.equal(result.selfSupervised.transitions, baseline.selfSupervised.transitions+2);
assert.equal(result.selfSupervised.heldOutSessions, baseline.selfSupervised.heldOutSessions+1);
assert.ok(result.unsupervised.some(cluster=>cluster.members.includes('browser form') && cluster.members.includes('local session 1')));
assert.equal(result.coverage.directlyRepresented+result.coverage.withoutWorkflowFixture.length,result.coverage.inventory);
const episodes = new Map(result.reinforcement.map(row=>[row.name,row]));
assert.deepEqual(episodes.get('browser submission').steps,['clarify','request approval','run','verify','report']);
assert.equal(episodes.get('browser submission').outcome,'verified');
assert.equal(episodes.get('reminder response lost').outcome,'unverified');
assert.equal(episodes.get('system operation failed').outcome,'failed');
for (const name of ['camera permission denied','email approval rejected','routine emergency stop']) {
  const episode = episodes.get(name);
  assert.equal(episode.steps.includes('run'),false);
  assert.equal(episode.steps.at(-1),'stop');
}
assert.throws(()=>run({sessions:[{events:[['SCREEN_READ','claimed success']]}]}),/events/);
assert.throws(()=>run({corrections:[{intent:'UNSUPPORTED_INTENT',text:'something'}]}),/supported intent/);
console.log('jarvis-learning: corrections, session learning, verification and stop checks passed');
