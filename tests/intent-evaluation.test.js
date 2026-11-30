'use strict';
const a=require('./lib/assertions')('intent-evaluation'),{evaluate}=require('../scripts/evaluate-intents');
const nlu={normalize:s=>s,classify:s=>s==='wrong'?{intent:'OTHER',confidence:.99}:s==='uncertain'?{intent:'A',confidence:.6}:{intent:'A',confidence:.99}};
const result=evaluate([[['A'],['training','correct','wrong','uncertain']]],nlu,[{text:'training'}]);
a.equal(result.total,3);a.equal(result.exactTrainingOverlap,1);a.equal(result.correct,1);a.equal(result.confidentWrong,1);a.equal(result.deferred,1);a.equal(result.perIntent.A.accuracy,1/3);a.equal(result.perIntent.A.precision,1);a.equal(result.perIntent.OTHER.precision,0);a.ok(result.perIntent.OTHER.suggestedReviewThreshold>.85);a.equal(result.automaticRuleChanges,false);const rules = require('../agent-tools')({ APPS: {}, safePath: () => null, llm: {}, DEFAULT_MODEL: 'fixture' }).NLU;
const regressions = evaluate(require('./intent-regression-cases.json'), rules);
for (const row of regressions.details) a.equal(row.outcome, 'correct', row.text);
a.report();
