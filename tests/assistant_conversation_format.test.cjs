// The conversation of the Tigo panel formatted after Mistral Vibe's terminal UI: a finished turn folds its work log
// under one line counting its messages and tool calls, the answer streams while the agent writes it, and a failed or
// stopped turn says so above its answer.
// node --test tests/assistant_conversation_format.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, formattedEntries } = require('./helpers/assistant-source.cjs');

const METHODS = ['getAgentTurnTitle', 'agentTurnCounts', 'isWorklogOpen', 'answerErrorLabel', 'conversationText', 'agentLayoutText',
  'agentUiLanguage', 'formatAgentDuration', 'getProgressTitle', 'getProgressToolCalls', 'worklogTrim'];
const pageAst = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
const members = pageAst.statements[0].members.filter(m => m.name && METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(members.map(m => m.name.getText(pageAst)).sort(), [...METHODS].sort());
const sandbox = {};
vm.runInNewContext(ts.transpileModule('class View { ' + members.map(m => m.getText(pageAst)).join('\n') + ' }; this.View = View;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);

function page(language) {
  const p = new sandbox.View();
  p.global = { currentLanguage: () => language };
  p.local = {};
  p.t = (_key, fallback) => fallback;
  return p;
}

const steps = [
  { type: 'narrative', text: 'Je lis le projet.' },
  { type: 'tool', calls: [{ label: 'a' }, { label: 'b' }, { label: 'c' }] },
  { type: 'reasoning' },
  { type: 'narrative', text: 'Je crée la page.' },
  { type: 'tool', calls: [{ label: 'd' }] },
  { type: 'subagent' },
  { type: 'activity', text: 'J’analyse la demande.' }
];

test('a finished turn counts the messages and tool calls its fold hides; a running one keeps its steps', () => {
  const p = page('fr');
  const done = { progressItems: steps, progressStartedAt: 1000, progressEndedAt: 73000, turnTime: '18:03', writing: false };
  assert.deepEqual({ ...p.agentTurnCounts(done) }, { messages: 2, calls: 5 });
  assert.equal(p.getAgentTurnTitle(done), 'Tour de 18:03 · 1 min 12 s · 2 messages · 5 appels');
  const running = { ...done, writing: true, progressNow: 13000 };
  assert.match(p.getAgentTurnTitle(running), /^Tour de 18:03 · en cours depuis 12 s · 7 étapes$/);
  assert.equal(page('en').getAgentTurnTitle({ ...done, progressItems: [steps[1]] }), 'Turn at 18:03 · 1 min 12 s · 3 tool calls');
  assert.equal(page('it').getAgentTurnTitle({ ...done, progressItems: [steps[0], steps[4]] }), 'Turno delle 18:03 · 1 min 12 s · 1 messaggio · 1 chiamata');
});

test('the work log is open while its turn runs and folds once the answer is written', () => {
  const p = page('fr');
  assert.equal(p.isWorklogOpen({ writing: true }), true);
  assert.equal(p.isWorklogOpen({ writing: false }), false);
  assert.equal(p.isWorklogOpen({ type: 'assistant', runEvents: [] }), false, 'a turn opened from the history is folded');
  assert.equal(p.isWorklogOpen(null), false);
});

test('a failed turn and a stopped turn say so above their answer, in the four languages', () => {
  assert.equal(page('fr').answerErrorLabel({ errorKind: 'failed' }), "La demande n'a pas abouti");
  assert.equal(page('fr').answerErrorLabel({ errorKind: 'stopped' }), 'Tour arrêté avant la fin');
  assert.equal(page('en').answerErrorLabel({ errorKind: 'failed' }), 'The request did not complete');
  assert.equal(page('es').answerErrorLabel({ errorKind: 'stopped' }), 'Turno detenido antes del final');
  assert.equal(page('de').conversationText('calls', { count: 4 }), '4 tool calls', 'another language reads English');
});

test('the template folds the log, streams the answer and marks failed answers', () => {
  const yaml = read('_c8oProject/mobilePages/Page.yaml');
  assert.match(yaml, /MobileSmartSourceType: script:this\.isWorklogOpen\(item\)\n\s+↓Flow \[ngx\.components\.UIDynamicElement-1782146116475\]/);
  assert.match(yaml, /↓LiveAnswerIf \[[^\n]+\n[\s\S]{0,400}script:item && item\.writing === true && !!item\.liveAnswer/);
  assert.match(yaml, /↓LiveAnswerIf [\s\S]{0,2000}MobileSmartSourceType: script:item\.liveAnswer\n\s+↓LiveIf \[/, 'the streamed answer sits above the live card');
  assert.match(yaml, /↓AnswerErrorIf [\s\S]{0,2500}script:this\.answerErrorLabel\(item\)\n\s+↓AssistantMessage \[/);
  const action = formattedEntries('_c8oProject/mobilePages/Page.yaml').map(e => e.code).find(c => c.includes('batchToolItems'));
  assert.match(action, /active\.target\.liveAnswer = aiData && aiData\.explanation != null \? trimText\(aiData\.explanation\) : "";/);
  assert.match(action, /target\.liveAnswer = "";/, 'the frozen log drops the streamed text');
  assert.match(action, /target\.errorKind = isFailed \? \(status === "cancelled" \? "stopped" : "failed"\) : "";/);
});

test('attached files show as chips under the user bubble, not as an English list in its text', () => {
  const yaml = read('_c8oProject/mobilePages/Page.yaml');
  assert.doesNotMatch(yaml, /Attached files:/);
  assert.match(yaml, /↓UserAttachmentsIf [\s\S]{0,3000}MobileSmartSourceType: script:attachment\n\s+↓CopyUserMessage \[/);
  const send = formattedEntries('_c8oProject/mobilePages/Page.yaml').map(e => e.code).find(c => c.includes('var messageForDisplay = message;'));
  assert.match(send, /time: hh \+ ":" \+ mm,\n\s+attachments: attachmentNames\n/);
});

test('answers highlight the usual languages and style their headings and tables', () => {
  const md = read('_c8oProject/mobileSharedComponents/MdReader.yaml');
  for (const language of ['bash', 'json', 'yaml', 'typescript', 'java', 'python', 'sql', 'diff']) {
    assert.match(md, new RegExp('↑value: node_modules/prismjs/components/prism-' + language + '\\.min\\.js'), language);
  }
  assert.ok(md.indexOf('prism-typescript') > md.indexOf('prismjs/./prism.js'), 'the languages load after Prism itself');
  assert.match(md, /:host ::ng-deep markdown th \{ background: color-mix/);
  assert.match(md, /:host ::ng-deep markdown h1 \{ font-size: 1\.3em;/);
});
