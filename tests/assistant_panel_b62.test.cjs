// Three remarks of the b.61 rounds (trial-nocode and the b.81 report):
// - E1: two preview captures in one turn left two "Aperçu pour Tigo" cards: the turn keeps one card, which counts the
//   previews shared and folds into a line of the log of the turn once nothing waits;
// - E2: a Flash conversation reopened after a reload said what Flash did in English in a French panel: the transcript
//   keeps the facts, the panel writes them in its language, and the Flash call sends the panel language;
// - E3: the Flash switch stayed on from one empty conversation to the next, and a message meant for the agent went to
//   Flash: the switch now holds for the conversation where the user turned it on.
// node --test tests/assistant_panel_b62.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, backendParts } = require('./helpers/assistant-source.cjs');

const pageYaml = read('_c8oProject/mobilePages/Page.yaml');
const plain = (value) => JSON.parse(JSON.stringify(value));

function subject(names, sandbox = {}) {
  const ast = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
  const members = ast.statements.find(ts.isClassDeclaration).members.filter((m) => m.name && names.includes(m.name.getText(ast)));
  assert.deepEqual(members.map((m) => m.name.getText(ast)).sort(), [...names].sort());
  vm.runInNewContext(ts.transpileModule('class Subject { ' + members.map((m) => m.getText(ast)).join('\n') + ' }; this.Subject = Subject;',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  return new sandbox.Subject();
}

// ---- E1: one preview card per turn ----------------------------------------------------------------------------------------

const PREVIEW = ['forwardAgentHostRequests', 'onPreviewCaptureResult', 'sendPreviewCaptureResult', 'offerPreviewShare', 'onPreviewShareCta',
  'previewTurnCard', 'previewCardWaits', 'previewSharedText', 'agentPreviewText', 'agentUiLanguage', 'feedbackCard', 'normalizeAgentHostContextValue'];
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function panel(language = 'fr') {
  const view = subject(PREVIEW);
  const posted = [], results = [];
  view.global = { currentLanguage: () => language };
  view.local = { Messages: [{ type: 'user', msg: 'Vérifie l’aperçu' }, { type: 'assistant', writing: true }], Conversation: 'agent-1', RunID: 'run-1' };
  view.agentHostContext = { capabilities: ['preview-capture'] };
  view.tick = () => {};
  view.scrollChatBottom = () => {};
  view.isEmbeddedInC8Oforms = () => true;
  view.postAgentHostMessage = (message) => { posted.push(plain(message)); return true; };
  view.getAgentContextUserId = () => 'b62user@test.local';
  view.c8o = { callJsonObject: (name, params) => { results.push(plain(params)); return { async: () => Promise.resolve({}) }; } };
  return { view, posted, results };
}
const request = (id) => ({ requestId: id, kind: 'preview-capture', formId: 'f1', formName: 'Congés', page: '1', device: 'mobile' });
const previewCards = (view) => view.local.Messages.filter((m) => m.type === 'feedback' && m.variant === 'preview');

test('two captures of one turn that each ask for the share: one card, asking again, that counts them and folds', () => {
  const { view } = panel();
  view.forwardAgentHostRequests([request('cap-1')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'waiting_sharing' });
  const card = previewCards(view)[0];
  assert.equal(card.actions.length, 2);
  view.onPreviewShareCta(card, { id: 'allow' });
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'done', image: PNG });
  assert.deepEqual([card.message, card.folded, card.previewShared], ['Aperçu partagé avec Tigo.', true, 1]);
  // the second capture of the turn: the share ended, the same card asks again
  view.forwardAgentHostRequests([request('cap-2')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-2', status: 'waiting_sharing' });
  assert.equal(previewCards(view).length, 1, 'no second card');
  assert.deepEqual(plain([card.actions.map((a) => a.id), card.folded, card.previewRequestIds]), [['allow', 'decline'], false, ['cap-1', 'cap-2']]);
  assert.match(card.message, /^Tigo voudrait voir l’aperçu de « Congés »/);
  view.onPreviewShareCta(card, { id: 'allow' });
  assert.equal(card.folded, false, 'still waiting for the image');
  view.onPreviewCaptureResult({ requestId: 'cap-2', status: 'done', image: PNG });
  assert.deepEqual([card.message, card.folded, card.previewShared], ['2 aperçus partagés avec Tigo.', true, 2]);
});

test('a capture that asks nothing (the tab still shared) counts on the card of its turn; another turn gets its own card', () => {
  const { view } = panel('en');
  view.forwardAgentHostRequests([request('cap-1')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'waiting_sharing' });
  const card = previewCards(view)[0];
  view.onPreviewShareCta(card, { id: 'allow' });
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'done', image: PNG });
  view.forwardAgentHostRequests([request('cap-2')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-2', status: 'done', image: PNG });
  assert.deepEqual([previewCards(view).length, card.message, card.folded], [1, '2 previews shared with Tigo.', true]);
  view.local.RunID = 'run-2';
  view.forwardAgentHostRequests([request('cap-3')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-3', status: 'waiting_sharing' });
  assert.equal(previewCards(view).length, 2, 'the next turn');
  assert.equal(previewCards(view)[1].previewTurnKey, 'agent-1:run-2');
});

test('a refused share folds the card at once; the count reads in the four languages', () => {
  const { view, results } = panel();
  view.forwardAgentHostRequests([request('cap-1')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'waiting_sharing' });
  const card = previewCards(view)[0];
  view.onPreviewShareCta(card, { id: 'decline' });
  assert.deepEqual([card.folded, card.actions.length], [true, 0]);
  assert.equal(results.at(-1).reason, 'declined');
  for (const [lang, text] of [['fr', '3 aperçus partagés avec Tigo.'], ['en', '3 previews shared with Tigo.'], ['it', '3 anteprime condivise con Tigo.'], ['es', '3 vistas previas compartidas con Tigo.']]) {
    const p = panel(lang).view;
    assert.equal(p.previewSharedText({ previewShared: 3 }), text, lang);
  }
});

test('a folded card reads as a line of the log of the turn; nothing of it is kept for a reload', () => {
  assert.match(pageYaml, /script:'agent-metrics-card agent-feedback-card is-' \+ \(item\.variant \|\| 'invite'\) \+ \(item\.folded === true && ' is-folded' \|\| ''\)/);
  assert.match(pageYaml, /\.agent-feedback-card\.is-folded \{ display: flex;[^\n]*border-left: 2px solid/);
  assert.match(pageYaml, /\.agent-feedback-card\.is-folded \.agent-metrics-card-title \{ display: none; \}/);
  // the cards live in the panel: the conversation reopened shows the turn and its tool calls, no card again
  assert.doesNotMatch(read('js/agent_bridge_client.js'), /variant: "preview"/);
});

// ---- E2: the Flash summary of a reopened conversation in the panel language ------------------------------------------------

test('the facts of Flash give in the panel the summary the server writes, in each language', () => {
  const server = {};
  vm.runInNewContext(backendParts(['flashSummaryFacts', 'flashSummaryText', 'flashFill'], ['FLASH_TEXTS']) + '\nthis.facts = flashSummaryFacts; this.text = flashSummaryText;', server);
  const p = subject(['flashSummaryText']);
  for (const answer of [
    { route: 'app', formId: 'f1', formName: 'Visites b81', durationMs: 18400, modelLabel: 'Mistral Large 4', pages: 2, tables: 1, fields: 0, base: 'Visites' },
    { route: 'form', formId: 'f2', formName: 'Satisfaction', durationMs: 900, model: '', pages: 1, fields: 4, tables: 0, base: '' }
  ]) {
    const facts = plain(server.facts(answer));
    for (const lang of ['fr', 'en', 'it', 'es']) {
      p.agentUiLanguage = () => lang;
      assert.equal(p.flashSummaryText(facts), server.text(answer, lang), answer.route + ' ' + lang);
    }
  }
  p.agentUiLanguage = () => 'fr';
  assert.equal(p.flashSummaryText(plain(server.facts({ route: 'app', formName: 'Visites', durationMs: 5000, pages: 2, tables: 1, base: 'B' }))),
    '⚡ Flash a créé l’application « Visites » en 5 s : 2 pages, 1 table dans la base no-code « B ». Elle est ouverte dans l’éditeur.',
    'an application is feminine (remark of the b.62 round)');
  p.agentUiLanguage = () => 'it';
  assert.match(p.flashSummaryText(plain(server.facts({ route: 'app', formName: 'V', durationMs: 5000, pages: 1, tables: 1 }))), /È aperta nell’editor\.$/);
  p.agentUiLanguage = () => 'es';
  assert.match(p.flashSummaryText(plain(server.facts({ route: 'form', formName: 'V', durationMs: 5000, pages: 1, fields: 1 }))), /Está abierto en el editor\.$/);
});

test('the transcript keeps the facts, the reads give them, the reopened message is written from them; the call sends the language', () => {
  const client = read('js/agent_bridge_client.js');
  assert.match(client, /function appendTranscript\(state, role, content, source, facts\) \{/);
  assert.match(client, /if \(facts && typeof facts === "object"\) \{\n\s+entry\.facts = facts;/);
  assert.match(client, /appendTranscript\(state, "assistant", summary, "flash", flashSummaryFacts\(answer\)\);/);
  assert.match(client, /if \(item\.facts && typeof item\.facts === "object"\) \{\n\s+message\.facts = item\.facts;/);
  assert.match(pageYaml, /msg: \(msg\.facts && msg\.facts\.kind === "flash" && page\.flashSummaryText\) \? page\.flashSummaryText\(msg\.facts\) : \(msg\.msg \|\| ''''\),/);
  assert.match(pageYaml, /var first: any = \{ request: request, userId: userId, reasoning: reasoning, provider: [^\n]*\n\s+language: this\.agentUiLanguage \? this\.agentUiLanguage\(\) : "" \};/);
});

// ---- E3: the Flash switch for the conversation where it was turned on ------------------------------------------------------

function flashPage(stored = '1') {
  const storage = { 'lib_ConvertigoAssistant.FlashMode': stored };
  const window = { localStorage: { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); }, removeItem: (k) => { delete storage[k]; } } };
  const p = subject(['flashOn', 'toggleFlash'], { window });
  p.local = { Messages: [] };
  p.tick = () => {};
  return { p, storage };
}

test('the switch starts off, whatever the browser kept, and the old choice is forgotten', () => {
  const { p, storage } = flashPage('1');
  assert.equal(p.flashOn(), false);
  assert.equal('lib_ConvertigoAssistant.FlashMode' in storage, false);
});

test('turned on, the switch holds for its conversation only: a new conversation or a reload starts with it off', () => {
  const { p } = flashPage('0');
  p.toggleFlash();
  assert.equal(p.flashOn(), true);
  p.local.Messages.push({ type: 'feedback', variant: 'flash' });
  assert.equal(p.flashOn(), true, 'the same conversation');
  p.local.Messages = [];
  assert.equal(p.flashOn(), false, 'a new conversation');
  p.toggleFlash();
  assert.equal(p.flashOn(), true);
  p.toggleFlash();
  assert.equal(p.flashOn(), false, 'turned off');
  const fresh = flashPage('0').p;
  fresh.local = {};
  fresh.toggleFlash();
  assert.equal(fresh.flashOn(), true, 'a conversation without messages yet');
  assert.equal(flashPage('0').p.flashOn(), false, 'a reload');
});
