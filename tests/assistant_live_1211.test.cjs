// Defects of the live check of 11/12 (test-nocode, MCP b.81 / Bridge b.48 / Assistant b.62) that are not about the
// conversation Flash records (those are in assistant_flash_mode.test.cjs and assistant_prewarm.test.cjs):
// - D3: on an application Flash created, the suggestion of its state said "La table « 7143 » est vide": a table bound by
//   its id has no name in the form, the Baserow catalog read by the same call has it.
// - D5: "Autoriser l'aperçu" clicked in a browser that cannot share its tab ended as a refusal of the user, in the card and
//   in what the agent heard: the page answers "declined" for every failure of the share, the panel tells the two apart.
// - D4: Stop clicked during a tool call left the turn running 15 s: its interrupt waited, on the Bridge context the calls
//   of a panel share, behind the start of the next spare process.
// node --test tests/assistant_live_1211.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, backendParts } = require('./helpers/assistant-source.cjs');

const plain = (value) => JSON.parse(JSON.stringify(value));
const backend = read('js/agent_bridge_client.js');

function subject(names, sandbox = {}) {
  const source = pageClass();
  const ast = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const members = ast.statements.find(ts.isClassDeclaration).members.filter((m) => m.name && names.includes(m.name.getText(ast)));
  assert.deepEqual(members.map((m) => m.name.getText(ast)).sort(), [...names].sort());
  vm.runInNewContext(ts.transpileModule('class Subject { ' + members.map((m) => m.getText(ast)).join('\n') + ' }; this.Subject = Subject;',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  return new sandbox.Subject();
}

// ---- D3, server: the name of a table bound by its id ------------------------------------------------------------------------

function tableServer() {
  const context = { trim: (v) => String(v == null ? '' : v).replace(/^\s+|\s+$/g, '') };
  vm.runInNewContext(backendParts(['noCodeFormBaserowTables', 'nameNoCodeFormTables'], []), context);
  return context;
}

test('a table a form binds by its id gets its name from the Baserow catalog of the user', () => {
  const c = tableServer();
  // as Flash and nocode-app-create bind a grid: the id alone; as the editor of C8Oforms binds one: the path
  const doc = { formulaire: [{ config: { forms_config: { str: JSON.stringify({ table_id: '7143' }) } } },
    { config: { forms_config: { table_id: 'Espace~>Prêts de matériel~>Emprunteurs', table_id_int: 7150 } } }, { config: { forms_config: { table_id_int: 7199 } } }] };
  const tables = plain(c.noCodeFormBaserowTables(doc));
  assert.deepEqual(tables, [{ id: '7143', name: '', base: '' }, { id: '7150', name: 'Emprunteurs', base: 'Prêts de matériel' }, { id: '7199', name: '', base: '' }]);
  const rows = [{ id: '7143', name: '', rows: 0 }, { id: '7150', name: 'Emprunteurs', rows: 3 }, { id: '7199', name: '', rows: 0 }];
  c.nameNoCodeFormTables(rows, [{ id: 7150, name: 'Autre nom' }, { id: 7143, name: 'Prêts' }, { tableId: '7143', tableName: 'Doublon' }, { id: 1, name: 'Ailleurs' }]);
  assert.deepEqual(plain(rows), [{ id: '7143', name: 'Prêts', rows: 0 }, { id: '7150', name: 'Emprunteurs', rows: 3 }, { id: '7199', name: '', rows: 0 }],
    'the name the form gives is kept; a table the catalog does not list stays without a name');
  for (const [list, catalog] of [[null, [{ id: 1, name: 'A' }]], [[], [{ id: 1, name: 'A' }]], [[{ id: '1', name: '' }], null], [[{ id: '1', name: '' }], []]]) {
    assert.doesNotThrow(() => c.nameNoCodeFormTables(list, catalog));
  }
  // read where the catalog of the open application is built: after the Baserow catalog, by the same call
  const catalog = backend.slice(backend.indexOf('function noCodeContextCatalogFromScope('), backend.indexOf('// ---- Flash mode of the No Code panel'));
  assert.ok(catalog.indexOf('baserow = loadNoCodeBaserowCatalog(options);') < catalog.indexOf('nameNoCodeFormTables(details.form.tables, baserow.tables);'));
  assert.match(catalog, /if \(details\.form\) \{\n\s+nameNoCodeFormTables\(details\.form\.tables, baserow\.tables\);\n\s+\}\n\s+return \{/);
});

// ---- D3, panel: never the id of a table in a suggestion ----------------------------------------------------------------------

function statePage({ form, language = 'fr' }) {
  const p = subject(['getNoCodeStateSuggestions', 'noCodeStateText']);
  p.isEmbeddedNoCodeAgent = () => true;
  p.agentUiLanguage = () => language;
  p.local = { NoCodeContextCatalog: { selectedForm: form }, NoCodeSelectedFormId: form.id };
  return p;
}
const sample = (list) => plain(list).find((s) => s.target === 'sample-data');

test('an empty table without a name is offered sample data without showing its id, in the four languages', () => {
  const form = { id: 'f1', name: 'Prêts', elementCount: '9', tableCount: '1', publication: { status: 'published', version: '1' },
    tables: [{ id: '7143', name: '', rows: 0 }], lists: { count: 1, page: 'Prêts', detail: true } };
  const expected = {
    fr: ['Une table de l’application est vide', 'Ajoute quelques lignes d’exemple réalistes dans la table encore vide de l’application « Prêts ».'],
    en: ['A table of the application is empty', 'Add a few realistic sample rows to the table of the application “Prêts” that is still empty.'],
    it: ['Una tabella dell’applicazione è vuota', 'Aggiungi alcune righe di esempio realistiche nella tabella ancora vuota dell’applicazione «Prêts».'],
    es: ['Una tabla de la aplicación está vacía', 'Añade algunas filas de ejemplo realistas a la tabla todavía vacía de la aplicación «Prêts».']
  };
  for (const language of Object.keys(expected)) {
    const s = sample(statePage({ form, language }).getNoCodeStateSuggestions());
    assert.deepEqual([s.why, s.question], expected[language], language);
    assert.doesNotMatch(JSON.stringify(s), /7143|\{table\}/, language);
  }
  const named = sample(statePage({ form: { ...form, tables: [{ id: '7143', name: 'Prêts', rows: 0 }] } }).getNoCodeStateSuggestions());
  assert.deepEqual([named.label, named.why, named.question], ['Ajouter des données d’exemple', 'La table « Prêts » est vide',
    'Ajoute quelques lignes d’exemple réalistes dans la table « Prêts » de l’application « Prêts ».']);
});

// ---- D5: the browser could not share the tab, which is not a refusal of the user --------------------------------------------

const PREVIEW = ['forwardAgentHostRequests', 'onPreviewCaptureResult', 'sendPreviewCaptureResult', 'offerPreviewShare', 'onPreviewShareCta', 'previewShareUnavailable',
  'previewTurnCard', 'previewCardWaits', 'previewSharedText', 'agentPreviewText', 'feedbackCard', 'normalizeAgentHostContextValue'];

function previewPanel({ language = 'fr' } = {}) {
  const sandbox = {};
  const view = subject(PREVIEW, sandbox);
  const clock = { now: 1765450000000 };
  sandbox.clock = clock;
  vm.runInContext('Date.now = function () { return clock.now; };', sandbox);
  const posted = [], calls = [];
  view.agentUiLanguage = () => language;
  view.local = { Messages: [{ type: 'assistant', writing: true }], Conversation: 'agent-1', RunID: 'run-1' };
  view.agentHostContext = { capabilities: ['preview-capture'] };
  view.tick = () => {};
  view.scrollChatBottom = () => {};
  view.isEmbeddedInC8Oforms = () => true;
  view.postAgentHostMessage = (message) => { posted.push(plain(message)); return true; };
  view.getAgentContextUserId = () => 'testuser';
  view.c8o = { callJsonObject: (name, params) => { calls.push(plain(params)); return { async: () => Promise.resolve({}) }; } };
  const ask = (...ids) => {
    view.forwardAgentHostRequests(ids.map((id) => ({ requestId: id, kind: 'preview-capture', formId: 'f1', formName: 'Prêts', page: '1', device: 'mobile' })), 'agent-1');
    ids.forEach((id) => view.onPreviewCaptureResult({ requestId: id, status: 'waiting_sharing', mode: 'tab' }));
    return view.local.Messages.find((m) => m.variant === 'preview');
  };
  const failed = () => calls.filter((c) => c.status === 'failed').map((c) => [c.requestId, c.reason]);
  return { view, clock, posted, calls, ask, failed };
}

test('"Allow" then a refusal of the page at once: the browser could not share the tab, the card and the agent hear that', () => {
  const p = previewPanel();
  const card = p.ask('cap-1', 'cap-2');
  p.clock.now += 4000; // the user reads the card
  p.view.onPreviewShareCta(card, { id: 'allow' });
  assert.equal(p.posted.at(-1).type, 'ConvertigoAssistant.preview-share.start');
  p.clock.now += 40; // getDisplayMedia rejected without any prompt
  p.view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'failed', reason: 'declined' });
  p.view.onPreviewCaptureResult({ requestId: 'cap-2', status: 'failed', reason: 'declined' });
  assert.deepEqual(p.failed(), [['cap-1', 'sharing_unavailable'], ['cap-2', 'sharing_unavailable']]);
  assert.equal(card.message, 'Ce navigateur n’a pas pu partager cet onglet : Tigo continue sans voir l’aperçu.');
  assert.equal(card.folded, true);
  for (const [language, text] of [['en', 'This browser could not share this tab: Tigo goes on without seeing the preview.'],
    ['it', 'Questo browser non ha potuto condividere questa scheda: Tigo continua senza vedere l’anteprima.'],
    ['es', 'Este navegador no ha podido compartir esta pestaña: Tigo continúa sin ver la vista previa.']]) {
    assert.equal(previewPanel({ language }).view.agentPreviewText('unavailable'), text);
  }
});

test('a refusal stays a refusal: the share prompt of the browser cancelled, "Not now" on the card, a page that draws the preview', () => {
  const cancelled = previewPanel();
  let card = cancelled.ask('cap-1');
  cancelled.view.onPreviewShareCta(card, { id: 'allow' });
  cancelled.clock.now += 2600; // the user looked at the prompt of the browser, then cancelled it
  cancelled.view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'failed', reason: 'declined' });
  assert.deepEqual(cancelled.failed(), [['cap-1', 'declined']]);
  assert.equal(card.message, 'D’accord, Tigo continue sans voir l’aperçu.');

  const notNow = previewPanel();
  card = notNow.ask('cap-1');
  notNow.view.onPreviewShareCta(card, { id: 'decline' });
  assert.deepEqual(notNow.failed(), [['cap-1', 'declined']]);
  assert.equal(card.message, 'D’accord, Tigo continue sans voir l’aperçu.');

  // a page that never asked the user anything (no card) and answers declined: nothing says the browser failed
  const bare = previewPanel();
  bare.view.forwardAgentHostRequests([{ requestId: 'cap-9', kind: 'preview-capture', formId: 'f1', formName: 'Prêts', page: '1', device: 'mobile' }], 'agent-1');
  bare.view.onPreviewCaptureResult({ requestId: 'cap-9', status: 'failed', reason: 'declined' });
  assert.deepEqual(bare.failed(), [['cap-9', 'declined']]);

  // a failure of the capture itself right after the click keeps its reason
  const broken = previewPanel();
  card = broken.ask('cap-1');
  broken.view.onPreviewShareCta(card, { id: 'allow' });
  broken.view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'failed', reason: 'render_timeout' });
  assert.deepEqual(broken.failed(), [['cap-1', 'render_timeout']]);
  assert.equal(card.message, 'L’aperçu n’a pas pu être capturé : Tigo continue sans le voir.');
});

test('a page that says itself that the tab cannot be shared is believed, and the server passes the reason to the MCP', () => {
  const p = previewPanel();
  const card = p.ask('cap-1');
  p.view.onPreviewShareCta(card, { id: 'allow' });
  p.clock.now += 5000;
  p.view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'failed', reason: 'sharing_unavailable' });
  assert.deepEqual(p.failed(), [['cap-1', 'sharing_unavailable']]);
  assert.equal(card.message, 'Ce navigateur n’a pas pu partager cet onglet : Tigo continue sans voir l’aperçu.');
  assert.match(read('js/agent_host_requests.js'), /var REASONS = \{ sharing_off: true, declined: true, sharing_unavailable: true, /);
});

// D4: the calls of a panel to the Bridge share one engine context, which runs them one at a time.
function bridgeCalls(sessionId) {
  const posts = [];
  const sandbox = {
    trim: (value) => String(value ?? '').trim(),
    requireBridgeCaller() {}, shouldAttachMcpTokenHandle: () => false, attachGatewayKeyHandle() {}, isOwnBridgeUrl: () => false, sendMark() {},
    normalizeSkillProfile: () => 'nocode',
    callerSessionId: () => sessionId,
    defaultBridgeUrl: () => 'http://localhost/convertigo/projects/lib_ConvertigoAgentBridge/.json',
    postForm: (url, payload) => { posts.push(payload); return { result: { ok: true, status: 'interrupted' } }; },
    startBackgroundPost: (url, payload) => { posts.push(payload); },
    java: { lang: {
      Integer: { toHexString: (value) => (value >>> 0).toString(16) },
      String: function (text) { this.hashCode = () => { let h = 0; for (const c of String(text)) h = (Math.imul(31, h) + c.charCodeAt(0)) | 0; return h; }; }
    } }
  };
  vm.runInNewContext(backendParts(['bridgeCall']), sandbox);
  return { sandbox, posts };
}

test('Stop does not queue behind the start of the next spare process: the interrupt has a Bridge context of its own', () => {
  const { sandbox, posts } = bridgeCalls('session-A');
  const state = { userId: 'forms-user', threadid: 'agent-1' };
  // the turn that took the spare starts the next one in the background, then the user clicks Stop
  sandbox.bridgeCall(state, 'agent_vibe_start', { handle: 'agent-2', prewarm: true }, 90000, true);
  sandbox.bridgeCall(state, 'agent_interrupt', { handle: 'agent-1', waitMs: 8000 }, 20000);
  sandbox.bridgeCall(state, 'agent_interrupt', { handle: 'agent-1', waitMs: 8000 }, 20000);
  sandbox.bridgeCall(state, 'agent_interrupt', { handle: 'agent-3', waitMs: 8000 }, 20000);
  sandbox.bridgeCall(state, 'agent_vibe_close', { handle: 'agent-1' }, 15000);
  assert.equal(posts[0].__context, undefined, 'the start of the spare runs on the shared context');
  assert.match(posts[1].__context, /^studio_assistant_interrupt_[0-9a-f]+$/, 'the interrupt does not wait for it');
  assert.equal(posts[2].__context, posts[1].__context, 'stable for a conversation: no new engine context per Stop');
  assert.notEqual(posts[3].__context, posts[1].__context, 'one per conversation');
  assert.equal(posts[4].__context, undefined, 'the close of a turn that does not stop keeps its place after the starts');
  assert.equal(posts[1].handle, 'agent-1');
  assert.equal(posts[1].waitMs, 8000);
  const other = bridgeCalls('session-B');
  other.sandbox.bridgeCall(state, 'agent_interrupt', { handle: 'agent-1', waitMs: 8000 }, 20000);
  assert.notEqual(other.posts[0].__context, posts[1].__context, 'and per browser session, as the reads of the events');
});
