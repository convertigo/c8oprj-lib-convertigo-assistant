// Feedback to Convertigo (docs/tigo-feedback.md): consent, masking, counting by fingerprint, the MCP's raw frictions,
// sending to TigoAccess, and the /retours and /signaler commands of the page.
// node --test tests/assistant_feedback.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ts, pageClass, backendParts } = require('./helpers/assistant-source.cjs');
const MCP = require('./helpers/mcp-phrases.cjs')();

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'js', 'agent_feedback.js'), 'utf8');

function feedback(options = {}) {
  const sandbox = {};
  vm.runInNewContext(SOURCE, sandbox);
  const F = sandbox.C8O.assistantFeedback;
  let id = 0;
  const store = {
    settings: options.settings || {}, pending: new Map(), incoming: options.incoming || [], sent: [], posts: [],
    symbols: options.symbols || {}, key: options.key === undefined ? 'sk-test' : options.key, answer: options.answer,
    studio: () => options.studio !== false,
    symbol: name => store.symbols[name] || '',
    clock: Date.UTC(2026, 9, 22, 10, 0, 0),
    now: () => store.clock,
    uuid: () => 'report-' + String(++id).padStart(4, '0'),
    sha256: text => crypto.createHash('sha256').update(String(text)).digest('hex'),
    projectNames: () => ['PcaUpdateTracker'],
    stack: (provider, model) => ({ assistant: '1.5.3', bridge: '0.4.26', mcp: '0.2.26', studio: '8.4.7', provider: provider || '', model: model || '', channel: options.channel || 'release' }),
    readSettings: () => store.settings,
    writeSettings: value => { store.settings = value; },
    listPending: () => [...store.pending.values()].map(r => JSON.parse(JSON.stringify(r))).sort((a, b) => String(a.firstAt).localeCompare(String(b.firstAt)) || a.reportId.localeCompare(b.reportId)),
    savePending: report => { store.pending.set(report.reportId, JSON.parse(JSON.stringify(report))); },
    removePending: reportId => { store.pending.delete(reportId); },
    listIncoming: () => store.incoming.map(item => ({ ...item })),
    removeIncoming: name => { store.incoming = store.incoming.filter(item => item.__file !== name); },
    readSent: () => store.sent,
    writeSent: value => { store.sent = value; },
    readKey: () => store.key,
    post: fields => {
      store.posts.push(fields);
      if (store.answer instanceof Error) throw store.answer;
      if (store.answer) return store.answer(fields);
      return { response: { status: 'ok', accepted: JSON.parse(fields.reports).map(r => r.reportId), rejected: [] } };
    }
  };
  F._store = store;
  return { F, store };
}

test('masking removes what could name the customer, its systems or a credential', () => {
  const { F } = feedback();
  const text = F.redact('Mail jane.doe@acme.fr, see https://acme.example/app?x=1 with sk-abcdefghijklmnop and Bearer abcdefghijklmnop, '
    + 'file /Users/jane/dev/PcaUpdateTracker/js/app.js on 10.0.0.12:8080, password=hunter22, token 0123456789abcdef0123456789abcdef, project PcaUpdateTracker.', ['PcaUpdateTracker']);
  for (const leak of ['jane', 'acme', 'sk-abcdef', 'hunter22', '10.0.0.12', '0123456789abcdef', 'PcaUpdateTracker']) {
    assert.ok(!text.includes(leak), leak + ' leaked in: ' + text);
  }
  assert.equal(text, 'Mail <email>, see <url> with <secret> and Bearer <secret>, file <path> on <ip>, password=<secret>, token <secret>, project <project>.');
  assert.equal(F.redact('hash 0123456789abcdef0123456789abcdef0123'), 'hash <hex>');
  // A long name made of words stays; an encoded value with digits goes.
  assert.equal(F.redact('databaseobject-tree-get/requestable-execute'), 'databaseobject-tree-get/requestable-execute');
  assert.equal(F.redact('key dGhpcyBpcyBhIHNlY3JldCB2YWx1ZSAxMjM0NTY3ODkw=='), 'key <data>');
});

test('an error template keeps the shape of an error, so the same error with other values counts once', () => {
  const { F } = feedback();
  const a = F.template('Database object not found: PcaUpdateTracker.pg:Home. Objects named "Home": PcaUpdateTracker.Application.NgxApp.pg:Home\nseen 42 times', ['PcaUpdateTracker']);
  const b = F.template('Database object not found: PcaUpdateTracker.pg:List. Objects named "List": PcaUpdateTracker.Application.NgxApp.pg:List\nseen 7 times', ['PcaUpdateTracker']);
  assert.equal(a, b);
  assert.equal(a, 'Database object not found: <name>. Objects named …: <name> / seen N times');
  assert.equal(F.template('q_test_dates already exists in PcaUpdateTracker.DatabasePca; logic App.loginDemo of loginDemo', ['PcaUpdateTracker']),
    '<name> already exists in <name>; logic <name> of <name>');
  assert.equal(F.template('Unable to evaluate step expression code for "expression" property of SimpleStep'), 'Unable to evaluate step expression code for … property of SimpleStep');
  assert.equal(F.convertigoTool('mcp_Convertigo.sql_transaction_create'), 'sql-transaction-create');
  assert.equal(F.convertigoTool('file_system.bash'), '');
  assert.equal(F.errorMessage('{"code":"-1","message":"sql-transaction-create: invalid spec\\n- IN ({ids})"}', false), 'sql-transaction-create: invalid spec\n- IN ({ids})');
  assert.equal(F.errorMessage('{"status":"ok","rows":[]}', false), '');
  // A Vibe result: the MCP error is the escaped text of a content block, or a cut preview of it.
  const result = JSON.stringify({ type: 'success', content: [{ type: 'text', text: JSON.stringify({ code: '-1', message: 'Database object not found: PfDelta.sq:nexistepas. QName shape: ...' }) }] });
  // the QName the agent asked for is its own: a mark in its place
  assert.equal(F.errorMessage(result, false), 'Database object not found: <name>. QName shape: ...');
  assert.match(F.errorMessage(result.slice(0, 120), false), /^Database object not found: <name>/);
  assert.equal(F.errorMessage('raw failure', true), 'raw failure');
  // A cut preview of a Vibe result holds the MCP answer escaped twice: its message keeps its quoted names (4 frictions on
  // backend-apps stopped at "Objects named \\" and "There is no sequence named \\").
  const named = { code: '-1', message: 'target: Database object not found: Pf.sq:x. Objects named "Q3" exist under: Pf.pg:Home' };
  const vibeResult = JSON.stringify({ type: 'success', content: [{ type: 'text', text: JSON.stringify(named) }] });
  for (const cutAt of [3, 5]) {
    assert.equal(F.errorMessage(vibeResult.slice(0, vibeResult.length - cutAt), false), 'target: Database object not found: <name>. Objects named <name> exist under: Pf.pg:Home', 'cut ' + cutAt + ' characters before the end');
  }
  const sequence = { code: '-1', message: "lib_BaseRow: There is no sequence named 'TableGetData' in project \"lib_BaseRow\"\nat line 3" };
  const sequenceResult = JSON.stringify({ type: 'success', content: [{ type: 'text', text: JSON.stringify(sequence) }] });
  assert.equal(F.errorMessage(sequenceResult.slice(0, -4), false), sequence.message.replace("'TableGetData'", '<name>'), 'quotes, a newline and \\u-escapes undone once');
  assert.equal(F.template(F.errorMessage(vibeResult.slice(0, -5), false), [], []), 'target: Database object not found: <name>. Objects named <name> exist under: <name>');
  // The plan sync reminder the Bridge appends to a result is never the error (frictions b71cde44, fe4bc4a6).
  const reminder = '[Convertigo plan sync] 12 tool calls since your last `todo` write. The Convertigo assistant shows the user only your `todo` list as the plan.\n\nCall `todo` now (action "write", the full list).';
  assert.equal(F.errorMessage(reminder, true), '', 'a failed call whose only text is the reminder is not collected');
  assert.equal(F.errorMessage(JSON.stringify({ type: 'success', content: [{ type: 'text', text: reminder }] }), true), '');
  assert.equal(F.errorMessage('raw failure\n\n' + reminder, true), 'raw failure', 'the real failure text, without the reminder');
  const withReminder = JSON.stringify({ type: 'success', content: [{ type: 'text', text: JSON.stringify({ code: '-1', message: 'Palette entry not found' }) }, { type: 'text', text: reminder }] });
  assert.equal(F.errorMessage(withReminder, false), 'Palette entry not found');
  assert.equal(F.errorMessage(JSON.stringify({ type: 'success', content: [{ type: 'text', text: '{"status":"ok"}' }, { type: 'text', text: reminder }] }), false), '', 'a successful call with the reminder is no error');
  // The error the answer names wins over an earlier "message" (schema-apply listed its planned actions first:
  // friction 3615a606fb3f recorded "Table already exists.").
  const schemaApply = { status: 'error', actions: [{ type: 'table_exists', message: 'Table already exists.' }], error: { code: 'baserow_schema_apply_failed', message: 'Baserow did not create the view Liste' } };
  assert.equal(F.errorMessage(JSON.stringify(schemaApply), false), 'Baserow did not create the view Liste');
  const wrapped = JSON.stringify({ type: 'success', content: [{ type: 'text', text: JSON.stringify(schemaApply) }] });
  assert.equal(F.errorMessage(wrapped, false), 'Baserow did not create the view Liste');
  const cut = JSON.stringify(schemaApply);
  assert.equal(F.errorMessage(cut.slice(0, cut.indexOf('the view')), false), 'Baserow did not create ', 'a cut preview keeps the error, not the action');
  assert.equal(F.errorMessage('{"status":"error","error":"no table"}', false), 'no table');
  assert.equal(F.errorMessage('{"status":"error","error":{"code":"x","message":""},"message":"other"}', false), 'other');
});

test('consent: off by default, the user chooses unless the administrator imposes a mode, Studio only', () => {
  let { F } = feedback();
  assert.equal(F.mode(), 'off');
  assert.equal(F.setMode('ask').status, 'ok');
  assert.equal(F.mode(), 'ask');
  assert.equal(F.setMode('later').code, 'unknown_mode');
  ({ F } = feedback({ symbols: { 'assistant.feedback.policy': 'auto' } }));
  assert.equal(F.mode(), 'auto');
  assert.deepEqual(JSON.parse(JSON.stringify(F.setMode('off'))), { status: 'error', code: 'locked_by_policy', mode: 'auto' });
  ({ F } = feedback({ studio: false, settings: { mode: 'auto' } }));
  assert.equal(F.mode(), 'off');
  assert.equal(F.status().available, false);
});

test('the invitation: while nobody chose a mode and nothing is imposed; "not now" brings it back in a week', () => {
  let { F, store } = feedback();
  assert.equal(F.status().invite, true);
  assert.equal(F.run({ action: 'later' }).invite, false);
  assert.equal(store.settings.mode, 'off');
  store.clock += 6 * 24 * 3600 * 1000;
  assert.equal(F.invite(), false);
  store.clock += 2 * 24 * 3600 * 1000;
  assert.equal(F.invite(), true);
  // A choice, even "off", ends the invitation.
  assert.equal(F.run({ action: 'mode', mode: 'off' }).invite, false);
  assert.equal(store.settings.decidedAt, store.clock);
  ({ F } = feedback({ settings: { mode: 'ask' } }));
  assert.equal(F.invite(), false);
  ({ F } = feedback({ symbols: { 'assistant.feedback.policy': 'off' } }));
  assert.equal(F.status().invite, false);
  assert.equal(F.later().code, 'locked_by_policy');
  ({ F } = feedback({ studio: false }));
  assert.equal(F.invite(), false);
});

test('tool errors are collected only with consent, Convertigo tools only, and counted by their template', () => {
  let { F, store } = feedback();
  assert.equal(F.collectToolError({ tool: 'mcp_Convertigo.databaseobject_delete', message: 'Database object not found: A.pg:X' }), null);
  ({ F, store } = feedback({ settings: { mode: 'ask' } }));
  F.collectToolError({ tool: 'mcp_Convertigo.databaseobject_delete', message: 'Database object not found: PcaUpdateTracker.pg:Home', provider: 'convertigo', model: 'glm-5-3' });
  F.collectToolError({ tool: 'mcp_Convertigo.databaseobject_delete', message: 'Database object not found: PcaUpdateTracker.pg:List', provider: 'convertigo', model: 'glm-5-3' });
  F.collectToolError({ tool: 'file_system.bash', message: 'exit 1' });
  const pending = F.pending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].kind, 'tool_error');
  assert.equal(pending[0].count, 2);
  assert.equal(pending[0].finding.subject, 'databaseobject-delete');
  assert.ok(!JSON.stringify(pending).includes('PcaUpdateTracker'));
  assert.equal(pending[0].stack.model, 'glm-5-3');
  assert.equal(pending[0].stack.channel, 'release');
  assert.equal(store.pending.size, 1);
});

test('the channel says whether the Assistant runs from a release or a git clone on a branch; nothing else passes', () => {
  let { F } = feedback({ settings: { mode: 'ask' }, channel: 'dev' });
  F.collectRuntimeError({ provider: 'vibe', message: 'boom' });
  assert.equal(F.pending()[0].stack.channel, 'dev');
  ({ F } = feedback({ settings: { mode: 'ask' }, channel: '/Users/jane/dev' }));
  F.collectRuntimeError({ provider: 'vibe', message: 'boom' });
  assert.equal(F.pending()[0].stack.channel, undefined);
});

test('a user report is an explicit act: prepared even when collection is off, never under an "off" policy', () => {
  let { F } = feedback();
  const summary = F.turnSummary([
    { type: 'narrative', text: 'Je crée le schéma.' },
    { type: 'tool', toolName: 'mcp_Convertigo.sql_transaction_create', status: 'completed', detail: '{"code":"-1","message":"invalid spec"}' },
    { type: 'tool', toolName: 'mcp_Convertigo.sql_transaction_create', status: 'completed', detail: '{"status":"ok"}' },
    { type: 'tool', toolName: 'file_system.bash', status: 'failed' }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), { steps: 4, tools: [{ name: 'sql-transaction-create', calls: 2, failures: 1 }, { name: 'file_system', calls: 1, failures: 1 }] });
  assert.equal(F.userReport({ comment: '' }).code, 'comment_required');
  const done = F.userReport({ comment: 'Les pages de PcaUpdateTracker restent vides, voir jane@acme.fr', provider: 'convertigo', turn: summary });
  assert.equal(done.status, 'ok');
  assert.equal(done.report.kind, 'user_report');
  assert.equal(done.report.comment, 'Les pages de <project> restent vides, voir <email>');
  assert.equal(done.report.turn.tools[0].failures, 1);
  ({ F } = feedback({ symbols: { 'assistant.feedback.policy': 'off' } }));
  assert.equal(F.userReport({ comment: 'x' }).code, 'locked_by_policy');
});

test('the raw frictions the MCP leaves get the same masking and counting, then leave incoming/', () => {
  const raw = { kind: 'agent_friction', finding: { area: 'tool', subject: 'business-sequence-create', severity: 'medium', summary: 'vars cannot read input.* in PcaUpdateTracker' }, provider: 'convertigo', model: 'glm-5-3' };
  const { F, store } = feedback({ settings: { mode: 'ask' }, incoming: [{ ...raw, __file: 'a.json' }, { ...raw, __file: 'b.json' }, { kind: 'other', __file: 'c.json' }] });
  const pending = F.pending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].count, 2);
  assert.equal(pending[0].finding.summary, 'vars cannot read input.* in <project>');
  assert.equal(store.incoming.length, 0);
});

test('sending: the Tigo key is needed, accepted reports leave, a refusal or an outage keeps them', () => {
  let { F, store } = feedback({ settings: { mode: 'ask' } });
  F.collectRuntimeError({ provider: 'convertigo', message: 'gateway 401' });
  // The key goes, or was set by hand: no TigoAccess key, nothing more is collected and what waits is kept.
  store.key = '';
  assert.equal(F.mode(), 'off');
  assert.equal(F.collectRuntimeError({ provider: 'convertigo', message: 'gateway 403' }), null);
  assert.equal(F.send().code, 'not_connected');
  assert.equal(store.pending.size, 1);

  ({ F, store } = feedback({ settings: { mode: 'ask' }, answer: new Error('down') }));
  F.collectRuntimeError({ provider: 'convertigo', message: 'gateway 401' });
  assert.equal(F.send().code, 'service_unavailable');
  assert.equal(store.pending.size, 1);

  ({ F, store } = feedback({ settings: { mode: 'ask' } }));
  F.collectRuntimeError({ provider: 'convertigo', message: 'gateway 401' });
  F.collectRuntimeError({ provider: 'vibe', message: 'process exited 137' });
  const result = F.send();
  assert.equal(result.status, 'ok');
  assert.equal(result.accepted, 2);
  assert.equal(store.pending.size, 0);
  assert.equal(store.sent.length, 2);
  assert.equal(store.posts[0].apiKey, 'sk-test');
  const sent = JSON.parse(store.posts[0].reports);
  assert.equal(sent[0].schemaVersion, 'tigo-feedback/1');
  assert.equal(sent[0].finding.template, 'gateway N');
});

test('reports go to TigoAccess in HTTPS; only a loopback test server is reached in plain HTTP', () => {
  const { F } = feedback();
  assert.equal(F.endpoint(''), 'https://backend-apps.convertigo.net/convertigo/projects/TigoAccess/.json?__sequence=submitFeedback&__disableAutologin=true');
  assert.match(F.endpoint('studio-8-4-feedback.localhost:18112'), /^http:\/\/studio-8-4-feedback\.localhost:18112\//);
  assert.match(F.endpoint('127.0.0.1:8080'), /^http:\/\//);
  assert.match(F.endpoint('localhost.evil.com'), /^https:\/\//);
  assert.throws(() => F.endpoint('evil.com/x?y'), /Invalid TigoAccess host/);
});

test('automatic mode sends after a turn; the outbox and a batch stay bounded', () => {
  let { F, store } = feedback({ settings: { mode: 'ask' } });
  F.collectRuntimeError({ provider: 'convertigo', message: 'boom' });
  assert.equal(F.flush().skipped, true);
  assert.equal(store.posts.length, 0);
  ({ F, store } = feedback({ settings: { mode: 'auto' } }));
  const word = i => 'abcdefghijklmnopqrstuvwxyz'.charAt(Math.floor(i / 26)) + 'abcdefghijklmnopqrstuvwxyz'.charAt(i % 26);
  for (let i = 0; i < 120; i++) {
    F.collectRuntimeError({ provider: 'convertigo', message: 'failure ' + word(i) });
  }
  assert.equal(store.pending.size, 100);
  F.flush();
  assert.equal(JSON.parse(store.posts[0].reports).length, 50);
  assert.equal(store.pending.size, 50);
});

const METHODS = ['agentFeedbackText', 'feedbackCommand', 'fillFeedbackCard', 'agentUiLanguage', 'feedbackErrorText', 'feedbackFailureText', 'feedbackTurnFailures', 'feedbackCard',
  'dropOpenFeedbackCards', 'offerFeedback', 'offerFeedbackOnOpen', 'onFeedbackCta', 'offerAutoAfterSend', 'canReportTurn', 'prefillFeedbackReport', 'feedbackSettingNote', 'feedbackSettingChoices',
  'getFeedbackInviteBanner', 'dismissFeedbackInviteBanner'];
const pageAst = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
const members = pageAst.statements[0].members.filter(m => m.name && METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(members.map(m => m.name.getText(pageAst)).sort(), [...METHODS].sort());
const pageSandbox = {};
vm.runInNewContext(ts.transpileModule('class View { ' + members.map(m => m.getText(pageAst)).join('\n') + ' }; this.View = View;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, pageSandbox);

function page(language, answers = []) {
  const p = new pageSandbox.View();
  p.global = { currentLanguage: () => language };
  p.cards = [];
  p.calls = [];
  p.published = [];
  p.local = { Messages: [] };
  p.showFeedbackCard = (action, args) => p.cards.push([action, JSON.parse(JSON.stringify(args))]);
  p.tick = () => {};
  p.scrollChatBottom = () => {};
  p.events = { publish: (topic, data) => p.published.push([topic, data]) };
  p.feedbackStatusCached = () => p.local.FeedbackStatus || null;
  p.screen = 'home';
  p.isPanelScreen = name => name === p.screen;
  p.c8o = { callJsonObject: (name, params) => {
    p.calls.push(JSON.parse(JSON.stringify(params)));
    const answer = answers.shift();
    return { async: () => answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer) };
  } };
  return p;
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('the commands map to their action and never reach the agent', () => {
  const p = page('fr');
  assert.equal(p.feedbackCommand('/retours'), true);
  assert.equal(p.feedbackCommand('/retours envoyer'), true);
  assert.equal(p.feedbackCommand('/feedback ask'), true);
  assert.equal(p.feedbackCommand('/retours off'), true);
  assert.equal(p.feedbackCommand('/retours plus-tard'), true);
  assert.equal(p.feedbackCommand('/signaler Les pages restent vides'), true);
  assert.equal(p.feedbackCommand('/report'), true);
  assert.equal(p.feedbackCommand('/compact'), false);
  assert.deepEqual(p.cards, [['status', { mode: '' }], ['send', { mode: '' }], ['mode', { mode: 'ask' }], ['mode', { mode: 'off' }], ['unknown', { mode: '' }],
    ['report', { comment: 'Les pages restent vides' }], ['usage', { comment: '' }]]);
});

test('the card shows the mode, one row per waiting report and what to do next; its JSON is what is sent', () => {
  const p = page('fr');
  const card = { rows: [], json: '' };
  p.fillFeedbackCard(card, { status: 'ok', available: true, mode: 'ask', locked: false, sentCount: 3, pending: [
    { kind: 'tool_error', count: 2, finding: { subject: 'databaseobject-delete', template: 'Database object not found: <project>.pg:Home' } },
    { kind: 'user_report', count: 1, finding: { subject: 'turn', summary: 'Pages vides' }, comment: 'Pages vides' }
  ] }, 'status');
  assert.deepEqual(Array.from(card.rows, r => r.label + ' = ' + r.value), ['Mode = Relire avant envoi', 'En attente = 2', 'Envoyés = 3',
    'Erreur d\'outil · databaseobject-delete = Database object not found: <project>.pg:Home ×2', 'Signalement = Pages vides']);
  assert.match(card.message, /puis Envoyer ou Effacer\.$/);
  assert.equal(JSON.parse(card.json).length, 2);
  assert.deepEqual(Array.from(card.actions, a => a.id), ['send', 'clear']);
  const sent = { rows: [], json: '' };
  p.fillFeedbackCard(sent, { status: 'ok', available: true, mode: 'auto', locked: true, sentCount: 1, pending: [], result: { status: 'ok', accepted: 1, rejected: [] } }, 'send');
  assert.equal(sent.rows[0].value, 'Automatique (imposé par l\'administrateur)');
  assert.match(sent.message, /^1 rapport\(s\) envoyé\(s\)\. Aucun rapport en attente\.$/);
  assert.equal(sent.actions.length, 0);
  const offline = { rows: [] };
  p.fillFeedbackCard(offline, { status: 'ok', available: true, mode: 'ask', pending: [{ kind: 'runtime_error', count: 1, finding: { subject: 'vibe', template: 'x' } }], result: { status: 'error', code: 'not_connected' } }, 'send');
  assert.match(offline.message, /^Les retours partent avec la clé Tigo que Convertigo délivre/);
  // A Studio without a Tigo key from TigoAccess: feedback paused, with what waits and why.
  const paused = { rows: [] };
  p.fillFeedbackCard(paused, { status: 'ok', available: false, reason: 'not_connected', mode: 'off', pending: [], pendingCount: 4 }, 'status');
  assert.equal(paused.state, 'ready');
  assert.deepEqual(Array.from(paused.rows, r => r.value), ['Désactivé', '4']);
  assert.match(paused.message, /clé posée à la main, ou sans clé, ils restent en pause/);
  // The last failed send, the reports lost and refused.
  const failing = { rows: [] };
  p.fillFeedbackCard(failing, { status: 'ok', available: true, mode: 'auto', pending: [{ kind: 'runtime_error', count: 1, finding: { subject: 'vibe', template: 'x' } }],
    lastFailure: { code: 'authentication_failed', at: '2026-12-22T17:22:00.000Z' }, dropped: 3, refused: 1, refusedReason: 'too_long' }, 'status');
  const last = failing.rows.find(r => r.label === 'Dernier échec');
  assert.match(last.value, /^Convertigo ne reconnaît plus la clé Tigo de ce Studio : réactivez Tigo pour reprendre l’envoi\. \(.+\)$/);
  assert.match(failing.message, /3 rapport\(s\) retiré\(s\) sans avoir été envoyé\(s\) : file d’attente pleine, ou rapports préparés par une ancienne version de Tigo\./);
  assert.match(failing.message, /1 rapport\(s\) refusé\(s\) par Convertigo \(too_long\), retiré\(s\) de la file\./);
});

test('after a turn the invitation waits on the home screen, outside the thread, and reminds of waiting reports when they grow', () => {
  const p = page('fr');
  const events = [{ type: 'tool', status: 'failed' }, { type: 'tool', status: 'completed', detail: '{"content":[{"type":"text","text":"{\\"code\\":\\"-1\\",\\"message\\":\\"x\\"}"}]}' },
    { type: 'tool', status: 'completed', detail: '{"status":"ok"}' }, { type: 'narrative', status: 'failed' }];
  assert.equal(p.feedbackTurnFailures(events), 2);
  p.screen = 'conversation';
  p.offerFeedback({ status: 'ok', available: true, mode: 'off', invite: true, pending: [] }, 2);
  assert.equal(p.local.Messages.length, 0, 'no card in the thread');
  assert.equal(p.getFeedbackInviteBanner(), null, 'nothing over a conversation');
  p.screen = 'home';
  const invite = p.getFeedbackInviteBanner();
  assert.equal(invite.type, 'feedback');
  assert.equal(invite.variant, 'invite');
  assert.match(invite.message, /^Partagez avec Convertigo/);
  assert.deepEqual(Array.from(invite.actions, a => a.id), ['ask', 'auto', 'later']);
  assert.equal(p.getFeedbackInviteBanner(), invite, 'one banner');
  p.dismissFeedbackInviteBanner();
  assert.equal(p.getFeedbackInviteBanner(), null, 'closed, it stays closed for this page');
  // Imposed by the administrator: no card at all.
  const locked = page('fr');
  locked.offerFeedback({ status: 'ok', available: true, mode: 'off', locked: true, invite: false, pending: [] }, 3);
  assert.equal(locked.local.Messages.length, 0);
  // Review mode: a reminder when the waiting reports grow, one open card at a time.
  const ask = page('fr');
  const waiting = n => ({ status: 'ok', available: true, mode: 'ask', invite: false, pending: Array.from({ length: n }, () => ({})) });
  ask.offerFeedback(waiting(2), 0);
  assert.equal(ask.local.Messages[0].message, '2 retour(s) prêt(s) pour Convertigo. Relisez-les avant de les envoyer.');
  ask.offerFeedback(waiting(2), 0);
  assert.equal(ask.local.Messages.length, 1);
  ask.offerFeedback(waiting(3), 0);
  assert.equal(ask.local.Messages.length, 1);
  assert.match(ask.local.Messages[0].message, /^3 retour/);
  assert.equal(ask.local.FeedbackStatus.mode, 'ask');
});

test('the card buttons choose a mode, snooze, send or open the review card', async () => {
  const p = page('fr', [{ status: 'ok', mode: 'ask', invite: false, pending: [], result: { status: 'ok', mode: 'ask' } }]);
  p.offerFeedback({ status: 'ok', available: true, mode: 'off', invite: true, pending: [] }, 0);
  const card = p.getFeedbackInviteBanner();
  p.onFeedbackCta(card, card.actions[0]);
  assert.equal(card.busy, true);
  p.onFeedbackCta(card, card.actions[1]);
  await settle();
  assert.deepEqual(p.calls, [{ action: 'mode', mode: 'ask' }]);
  assert.equal(card.actions.length, 0);
  assert.match(card.message, /^Merci ! Les retours sont préparés ici/);
  assert.equal(p.local.FeedbackStatus.mode, 'ask');
  assert.equal(p.getFeedbackInviteBanner(), card, 'answered, the banner says so on the home screen');
  p.screen = 'conversation';
  assert.equal(p.getFeedbackInviteBanner(), null);
  p.screen = 'home';
  assert.equal(p.getFeedbackInviteBanner(), null, 'and leaves with it');

  const later = page('en', [{ status: 'ok', mode: 'off', invite: false, pending: [], result: { status: 'ok', snoozedUntil: 1 } }]);
  later.offerFeedback({ status: 'ok', available: true, mode: 'off', invite: true, pending: [] }, 0);
  const banner = later.getFeedbackInviteBanner();
  later.onFeedbackCta(banner, banner.actions[2]);
  await settle();
  assert.deepEqual(later.calls, [{ action: 'later', topic: 'invite' }]);
  assert.match(banner.message, /^All right, we will ask again in a week/);

  const send = page('fr', [{ status: 'ok', mode: 'ask', pending: [{}], result: { status: 'error', code: 'not_connected', pending: 1 } }]);
  send.offerFeedback({ status: 'ok', available: true, mode: 'ask', pending: [{}] }, 0);
  send.onFeedbackCta(send.local.Messages[0], { id: 'send' });
  await settle();
  assert.equal(send.local.Messages[0].state, 'error');
  assert.match(send.local.Messages[0].message, /^Les retours partent avec la clé Tigo/);
  assert.equal(send.local.Messages[0].actions.length, 2);

  const review = page('fr');
  review.offerFeedback({ status: 'ok', available: true, mode: 'ask', pending: [{}] }, 0);
  review.onFeedbackCta(review.local.Messages[0], { id: 'review' });
  assert.equal(review.local.Messages.length, 0);
  assert.deepEqual(review.cards, [['status', { mode: '' }]]);
});

test('"Report a problem" sits on the last finished turn only and puts the command in the draft', () => {
  const p = page('fr');
  const first = { type: 'worklog' };
  const answer = { type: 'assistant', msg: 'ok' };
  const last = { type: 'assistant', runEvents: [{ type: 'tool' }] };
  p.local.Messages = [first, answer, last, { type: 'metrics' }];
  assert.equal(p.canReportTurn(last), false);
  p.local.FeedbackStatus = { status: 'ok', available: true, mode: 'off', locked: false };
  assert.equal(p.canReportTurn(last), true);
  assert.equal(p.canReportTurn(first), false);
  assert.equal(p.canReportTurn({ ...last, writing: true }), false);
  p.local.FeedbackStatus = { status: 'ok', available: true, mode: 'off', locked: true };
  assert.equal(p.canReportTurn(last), false);
  let prevented = 0;
  p.prefillFeedbackReport({ preventDefault: () => prevented++, stopPropagation: () => prevented++ });
  assert.equal(prevented, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(p.published)), [['TigoPromptInsert', { text: '/signaler ' }]]);
  const en = page('en');
  en.prefillFeedbackReport(null);
  assert.equal(en.published[0][1].text, '/report ');
});

test('the setting lists the three modes and says what waits or who decided', () => {
  const p = page('fr');
  assert.equal(p.feedbackSettingChoices(), p.feedbackSettingChoices());
  assert.deepEqual(Array.from(p.feedbackSettingChoices()), ['off', 'ask', 'auto']);
  assert.equal(p.feedbackSettingNote(), '');
  p.local.FeedbackStatus = { mode: 'ask', locked: false, pending: [{}, {}] };
  assert.equal(p.feedbackSettingNote(), '2 rapport(s) en attente : /retours pour les relire.');
  p.local.FeedbackStatus = { mode: 'auto', locked: true, pending: [] };
  assert.equal(p.feedbackSettingNote(), 'Mode imposé par l\'administrateur.');
  // A Studio without a Tigo key from TigoAccess: paused, what waits and why; the modes cannot be chosen.
  p.local.FeedbackStatus = { available: false, reason: 'not_connected', mode: 'off', pending: [], pendingCount: 3 };
  assert.match(p.feedbackSettingNote(), /^En pause : Les retours partent avec la clé Tigo .* 3 rapport\(s\) en attente\.$/);
  // The reason of the last failed send and the reports lost stay visible until a send works.
  p.local.FeedbackStatus = { available: true, mode: 'auto', pending: [{}], pendingCount: 1, lastFailure: { code: 'service_unavailable', at: '' }, dropped: 2 };
  assert.equal(p.feedbackSettingNote(), '1 rapport(s) en attente : /retours pour les relire. Dernier envoi échoué : Service de retours injoignable : les rapports restent en attente. '
    + '2 rapport(s) retiré(s) sans avoir été envoyé(s) : file d’attente pleine, ou rapports préparés par une ancienne version de Tigo.');
  for (const language of ['fr', 'en', 'it', 'es']) {
    const texts = page(language);
    for (const key of ['inviteTitle', 'inviteText', 'inviteFailures', 'inviteAsk', 'inviteAuto', 'inviteLater', 'inviteDoneAsk', 'inviteDoneAuto', 'inviteDoneLater',
      'pendingText', 'review', 'sendNow', 'reportLink', 'reportLinkTitle', 'settingLabel', 'settingText', 'settingPending', 'lastFailure', 'failureAt',
      'authenticationFailed', 'invalidReports', 'droppedNote', 'refusedNote', 'settingPaused', 'settingWaiting', 'settingFailure']) {
      assert.notEqual(texts.agentFeedbackText(key), key, language + ' ' + key);
    }
    // the count holds both the reports a full outbox dropped and those of older masking rules (dropStaleReports)
    assert.match(texts.agentFeedbackText('droppedNote'), /^\{n\} .*(ancienne version|older version|versione precedente|versión anterior) .*Tigo\.$/, language);
  }
});

test('a reopened conversation shows the waiting reports again at its end, after a finished turn only; the invitation waits on the home screen', async () => {
  const p = page('fr', [{ status: 'ok', available: true, mode: 'off', invite: true, pending: [] }]);
  p.local.Messages = [{ type: 'user', msg: 'Bonjour' }, { type: 'assistant', msg: 'Bonjour !', runEvents: [] }];
  p.offerFeedbackOnOpen();
  await settle();
  assert.deepEqual(p.calls, [{ action: 'status' }]);
  assert.deepEqual(Array.from(p.local.Messages, m => m.type), ['user', 'assistant'], 'the invitation stays out of the thread');
  assert.equal(p.local.FeedbackStatus.invite, true, 'the home screen shows it');
  // Answered or snoozed: the status says no invitation, nothing comes back.
  const answered = page('fr', [{ status: 'ok', available: true, mode: 'ask', invite: false, pending: [] }]);
  answered.local.Messages = [{ type: 'assistant', msg: 'ok' }];
  answered.offerFeedbackOnOpen();
  await settle();
  assert.equal(answered.local.Messages.length, 1);
  // Review mode: the reminder of the waiting reports comes back too, even when this page already showed it.
  const waiting = page('fr', [{ status: 'ok', available: true, mode: 'ask', invite: false, pending: [{}, {}] }]);
  waiting.offerFeedback({ status: 'ok', available: true, mode: 'ask', invite: false, pending: [{}, {}] }, 0);
  waiting.local.Messages = [{ type: 'user', msg: 'Bonjour' }, { type: 'assistant', msg: 'ok' }];
  waiting.offerFeedbackOnOpen();
  await settle();
  assert.deepEqual(Array.from(waiting.local.Messages, m => m.variant || m.type), ['user', 'assistant', 'pending']);
  assert.match(waiting.local.Messages[2].message, /^2 retour\(s\) prêt\(s\)/);
  // Nothing waiting: nothing comes back.
  const sent = page('fr', [{ status: 'ok', available: true, mode: 'ask', invite: false, pending: [] }]);
  sent.local.Messages = [{ type: 'assistant', msg: 'ok' }];
  sent.offerFeedbackOnOpen();
  await settle();
  assert.equal(sent.local.Messages.length, 1);
  // A new conversation, or one still running: no call at all.
  const empty = page('fr');
  empty.local.Messages = [{ type: 'user', msg: 'Bonjour' }, { type: 'assistant', msg: '…', writing: true }];
  empty.offerFeedbackOnOpen();
  assert.equal(empty.calls.length, 0);
});

test('the review card sends or clears from its own buttons and shows what is left', async () => {
  const left = { status: 'ok', available: true, mode: 'ask', locked: false, sentCount: 3, pending: [], result: { status: 'ok', accepted: 2, rejected: [] } };
  const p = page('fr', [left]);
  const card = { type: 'metrics', rows: [], json: '' };
  p.fillFeedbackCard(card, { status: 'ok', available: true, mode: 'ask', locked: false, sentCount: 1, pending: [{ kind: 'tool_error', count: 1, finding: { subject: 'x', template: 'y' } }] }, 'status');
  p.onFeedbackCta(card, card.actions[0]);
  await settle();
  assert.deepEqual(p.calls, [{ action: 'send' }]);
  assert.equal(card.message, '2 rapport(s) envoyé(s). Aucun rapport en attente.');
  assert.equal(card.actions.length, 0);
  assert.equal(card.rows[2].value, '3');
  const cleared = page('fr', [{ status: 'ok', available: true, mode: 'ask', pending: [], result: { status: 'ok', cleared: 1 } }]);
  const other = { type: 'metrics', rows: [], json: '', actions: [{ id: 'clear' }] };
  cleared.onFeedbackCta(other, other.actions[0]);
  await settle();
  assert.deepEqual(cleared.calls, [{ action: 'clear' }]);
  assert.match(other.message, /^1 rapport\(s\) effacé\(s\)\./);
  // The service is down: the reports and the buttons stay, the card says why.
  const down = page('fr', [{ status: 'ok', available: true, mode: 'ask', pending: [{ kind: 'tool_error', count: 1, finding: { subject: 'x', template: 'y' } }], result: { status: 'error', code: 'service_unavailable' } }]);
  const kept = { type: 'metrics', rows: [], json: '', actions: [{ id: 'send' }] };
  down.onFeedbackCta(kept, kept.actions[0]);
  await settle();
  assert.match(kept.message, /^Service de retours injoignable/);
  assert.equal(kept.actions.length, 2);
});

test('one name per provider, whatever the agent calls it; the conversation names the provider of a friction', () => {
  const { F, store } = feedback({ settings: { mode: 'ask' }, incoming: [
    { kind: 'agent_friction', finding: { area: 'tool', subject: 'requestable-execute', summary: 'no close names' }, provider: 'Anthropic', model: 'claude-opus-5-5', __file: 'a.json' }
  ] });
  assert.deepEqual(['Anthropic', 'claude-code', 'OpenAI', 'codex', 'Mistral', 'vibe', 'convertigo'].map(F.provider), ['claude', 'claude', 'codex', 'codex', 'vibe', 'vibe', 'convertigo']);
  F.collectToolError({ tool: 'mcp_Convertigo.requestable_execute', message: 'There is no sequence named x', provider: 'claude', model: 'claude-opus-5-5' });
  // End of turn: the conversation runs Claude Code on its default model; the agent named the model that answered.
  F.ingest({ provider: 'claude', model: 'default' });
  const stacks = [...store.pending.values()].map(r => r.kind + ' ' + r.stack.provider + ' ' + r.stack.model).sort();
  assert.deepEqual(stacks, ['agent_friction claude claude-opus-5-5', 'tool_error claude claude-opus-5-5']);
  // A model chosen for the conversation wins over the agent's word.
  const chosen = feedback({ settings: { mode: 'ask' }, incoming: [{ kind: 'agent_friction', finding: { subject: 's', summary: 'x' }, provider: 'Zhipu', model: 'glm-x', __file: 'b.json' }] });
  chosen.F.ingest({ provider: 'convertigo', model: 'glm-5-3' });
  const report = [...chosen.store.pending.values()][0];
  assert.equal(report.stack.provider + ' ' + report.stack.model, 'convertigo glm-5-3');
});

test('the model of a report: the chosen one, else the one that answered, else the default of the CLI', () => {
  const sandbox = {};
  vm.runInNewContext(backendParts(['trim', 'feedbackModel']) + '\nthis.feedbackModel = feedbackModel;', sandbox);
  assert.equal(sandbox.feedbackModel({ model: 'glm-5-3', usage: { agentModel: 'x' } }), 'glm-5-3');
  assert.equal(sandbox.feedbackModel({ model: '', usage: { agentModel: 'claude-opus-5-5' } }), 'claude-opus-5-5');
  assert.equal(sandbox.feedbackModel({ model: '' }), 'default');
});

test('server: the nudge follows an "off" choice, the offer of "auto" a review mode; each "not now" has its own delay', () => {
  const { F, store } = feedback();
  assert.equal(F.status().nudge, false);
  F.setMode('off');
  assert.equal(F.nudge(), true);
  assert.equal(F.offerAuto(), false);
  F.later('nudge');
  assert.equal(F.nudge(), false);
  assert.equal(store.settings.decidedAt > 0, true, 'a snooze keeps the choice');
  store.clock += 8 * 24 * 3600 * 1000;
  assert.equal(F.nudge(), true);
  F.setMode('ask');
  assert.equal(F.status().offerAuto, true);
  assert.equal(F.run({ action: 'later', topic: 'auto' }).offerAuto, false);
  store.clock += 20 * 24 * 3600 * 1000;
  assert.equal(F.offerAuto(), false);
  store.clock += 11 * 24 * 3600 * 1000;
  assert.equal(F.offerAuto(), true);
  assert.equal(F.later('other').code, 'unknown_topic');
  const locked = feedback({ symbols: { 'assistant.feedback.policy': 'ask' } }).F;
  assert.equal(locked.offerAuto(), false);
});

test('server: turned on from a failed turn, the errors of that turn are collected at once', () => {
  const { F } = feedback({ settings: { mode: 'off', decidedAt: 1 } });
  const events = [
    { type: 'tool', toolName: 'mcp__convertigo__databaseobject-tree-get', status: 'completed', detail: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ code: '-1', message: 'Database object not found: PcaUpdateTracker.sq:x' }) }] }) },
    { type: 'tool', toolName: 'mcp__convertigo__project-list', status: 'completed', detail: '{"status":"ok"}' },
    { type: 'tool', toolName: 'Bash', status: 'failed', detail: 'exit 1' }
  ];
  const result = F.run({ action: 'mode', mode: 'ask', events, provider: 'Anthropic', model: 'default' });
  assert.equal(result.result.collected, 1);
  assert.equal(result.pending.length, 1);
  assert.equal(result.pending[0].finding.subject, 'databaseobject-tree-get');
  assert.equal(result.pending[0].stack.provider, 'claude');
  // Turned off: nothing is collected.
  const off = feedback({ settings: { mode: 'ask', decidedAt: 1 } }).F;
  assert.equal(off.run({ action: 'mode', mode: 'off', events }).result.collected, undefined);
});

test('page: "off" chosen, a failed turn nudges; in review mode the reminder and a manual send offer "auto"', async () => {
  const p = page('fr', [{ status: 'ok', available: true, mode: 'ask', invite: false, nudge: false, offerAuto: true, pending: [{}, {}], result: { status: 'ok', mode: 'ask', collected: 2 } }]);
  p.local.Conversation = 'agent-1';
  p.local.AgentProvider = 'claude';
  p.local.AgentModel = 'default';
  p.offerFeedback({ status: 'ok', available: true, mode: 'off', invite: false, nudge: true, pending: [] }, 0);
  assert.equal(p.local.Messages.length, 0, 'no nudge without errors');
  p.offerFeedback({ status: 'ok', available: true, mode: 'off', invite: false, nudge: true, pending: [] }, 2, true);
  assert.equal(p.local.Messages.length, 0, 'no nudge on reopen');
  p.offerFeedback({ status: 'ok', available: true, mode: 'off', invite: false, nudge: true, pending: [] }, 2);
  const nudge = p.local.Messages[0];
  assert.equal(nudge.variant, 'nudge');
  assert.match(nudge.message, /^Ce tour a rencontré 2 erreur\(s\) d'outil\. Les partager/);
  assert.deepEqual(Array.from(nudge.actions, a => a.id), ['ask', 'report', 'later']);
  p.onFeedbackCta(nudge, nudge.actions[0]);
  await settle();
  assert.deepEqual(p.calls, [{ action: 'mode', mode: 'ask', threadid: 'agent-1', provider: 'claude', model: 'default' }]);
  assert.match(nudge.message, /Les 2 erreur\(s\) de ce tour sont prêtes/);
  assert.deepEqual(Array.from(nudge.actions, a => a.id), ['send', 'review']);
  // "Report this turn" puts /signaler in the draft.
  const report = page('fr');
  report.onFeedbackCta({ type: 'feedback', actions: [] }, { id: 'report' });
  assert.equal(report.published[0][1].text, '/signaler ');
  // The reminder of review mode offers "always share".
  const ask = page('fr');
  ask.offerFeedback({ status: 'ok', available: true, mode: 'ask', offerAuto: true, pending: [{}] }, 0);
  assert.deepEqual(Array.from(ask.local.Messages[0].actions, a => a.id), ['send', 'review', 'auto']);
  // After a manual send: switch to automatic, or keep reviewing for a month.
  const sent = page('fr', [{ status: 'ok', available: true, mode: 'ask', offerAuto: true, pending: [], result: { status: 'ok', accepted: 2, rejected: [] } },
    { status: 'ok', available: true, mode: 'ask', offerAuto: false, pending: [], result: { status: 'ok', snoozedUntil: 1 } }]);
  const card = { type: 'feedback', variant: 'pending', actions: [{ id: 'send' }] };
  sent.onFeedbackCta(card, card.actions[0]);
  await settle();
  assert.equal(card.message, '2 rapport(s) envoyé(s). Les prochains peuvent partir tout seuls à la fin de chaque tour, masqués comme ceux-ci.');
  assert.deepEqual(Array.from(card.actions, a => a.id), ['auto', 'keep']);
  sent.onFeedbackCta(card, card.actions[1]);
  await settle();
  assert.deepEqual(sent.calls[1], { action: 'later', topic: 'auto' });
  assert.match(card.message, /^D'accord, vous gardez la relecture/);
});

// A server: each signed-in user has a store of their own (F._storeFor), and the server's feedback key replaces the
// Studio's Tigo key.
function server(options = {}) {
  const sandbox = {};
  vm.runInNewContext(SOURCE, sandbox);
  const F = sandbox.C8O.assistantFeedback;
  const stores = {};
  const posts = [];
  let id = 0;
  const clock = { now: Date.UTC(2026, 9, 22, 10, 0, 0) };
  F._storeFor = userKey => {
    if (stores[userKey]) return stores[userKey];
    const store = stores[userKey] = {
      userKey, settings: {}, pending: new Map(), incoming: [], sent: [], names: [], writes: 0,
      studio: () => false,
      serverKey: () => options.serverKey === undefined ? 'sk-' + 'f'.repeat(43) : options.serverKey,
      reporter: () => crypto.createHmac('sha256', 'server-salt').update(userKey).digest('hex'),
      symbol: name => (options.symbols || {})[name] || '',
      now: () => clock.now,
      uuid: () => 'report-' + String(++id).padStart(4, '0'),
      sha256: text => crypto.createHash('sha256').update(String(text)).digest('hex'),
      projectNames: () => ['C8Oforms_tenant'],
      stack: (provider, model) => ({ assistant: '1.6.0', bridge: '0.4.27', mcp: '0.2.27', studio: '8.4.7', provider: provider || '', model: model || '', channel: 'release' }),
      readSettings: () => store.settings,
      writeSettings: value => { store.settings = value; },
      listPending: () => [...store.pending.values()].map(r => JSON.parse(JSON.stringify(r))).sort((a, b) => a.reportId.localeCompare(b.reportId)),
      savePending: report => { store.pending.set(report.reportId, JSON.parse(JSON.stringify(report))); },
      removePending: reportId => { store.pending.delete(reportId); },
      listIncoming: () => store.incoming.map(item => ({ ...item })),
      removeIncoming: name => { store.incoming = store.incoming.filter(item => item.__file !== name); },
      readSent: () => store.sent,
      writeSent: value => { store.sent = value; },
      readNames: () => store.names,
      writeNames: value => { store.names = value; store.writes++; },
      readKey: () => store.serverKey(),
      post: fields => {
        posts.push({ userKey, fields });
        if (options.answer) return options.answer(fields);
        return { response: { status: 'ok', accepted: JSON.parse(fields.reports).map(r => r.reportId), rejected: [] } };
      }
    };
    return store;
  };
  return { F, stores, posts, clock };
}

test('on a server each user has their own consent and reports, once the server feedback key is installed', () => {
  const { F, stores, posts } = server();
  const jane = F.forUser('jane_acme.fr--1111111111111111');
  const paul = F.forUser('paul_acme.fr--2222222222222222');
  assert.equal(jane.available(), true);
  assert.equal(jane.status().invite, true);
  assert.equal(jane.setMode('ask').status, 'ok');
  assert.equal(jane.mode(), 'ask');
  assert.equal(paul.mode(), 'off', 'one user\'s choice is not another\'s');
  jane.collectToolError({ tool: 'Convertigo_nocode-form-edit', message: 'Unknown component in form', provider: 'convertigo', model: 'glm-5-3', surface: 'nocode' });
  paul.collectToolError({ tool: 'Convertigo_nocode-form-edit', message: 'Unknown component in form' });
  assert.equal(stores['jane_acme.fr--1111111111111111'].pending.size, 1);
  assert.equal(stores['paul_acme.fr--2222222222222222'].pending.size, 0);
  const pending = jane.pending();
  assert.equal(pending[0].stack.surface, 'nocode');
  assert.match(pending[0].reporter, /^[a-f0-9]{64}$/);
  assert.notEqual(pending[0].reporter, stores['paul_acme.fr--2222222222222222'].reporter(), 'each user has their own pseudonym');
  assert.equal(jane.send().accepted, 1);
  assert.equal(posts[0].fields.apiKey, 'sk-' + 'f'.repeat(43));
  assert.equal(JSON.parse(posts[0].fields.reports)[0].reporter, pending[0].reporter, 'what the user reviewed is what is sent');
  // Without the server key nothing shows; the default object of a server (no user) never has feedback.
  assert.equal(server({ serverKey: '' }).F.forUser('jane_acme.fr--1111111111111111').status().available, false);
  const bare = server();
  bare.F._store = bare.F._storeFor('');
  assert.equal(bare.F.available(), false);
});

test('a server report says its surface; a Studio report has no pseudonym', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  F.collectRuntimeError({ provider: 'vibe', message: 'boom' });
  F.collectRuntimeError({ provider: 'vibe', message: 'other', surface: 'nocode' });
  F.collectRuntimeError({ provider: 'vibe', message: 'third', surface: 'tablet' });
  const pending = F.pending();
  assert.deepEqual(pending.map(r => r.stack.surface), ['studio', 'nocode', 'studio']);
  assert.ok(pending.every(r => r.reporter === undefined));
  const { F: S } = server();
  const user = S.forUser('jane_acme.fr--1111111111111111');
  user.setMode('ask');
  user.collectRuntimeError({ provider: 'convertigo', message: 'gateway 502' });
  assert.equal(user.pending()[0].stack.surface, 'nocode');
});

test('masking: no-code names, host names and ids; generic words and public services stay readable', () => {
  const { F } = feedback();
  const others = ['Demande de congés', 'Coordonnées', 'Clients VIP', 'Email', 'nocode-form-get', '42'];
  const text = F.redact('La page coordonnées du formulaire Demande de congés lit la table clients vip de acme-forms.example.com, id 3f2b9c1e-8d4a-4b6f-9e2d-1a2b3c4d5e6f, champ Email; '
    + 'java.net.UnknownHostException: llm.convertigo.com; voir README.md et agent_feedback.js', [], others);
  assert.equal(text, 'La page <name> du formulaire <name> lit la table <name> de <host>, id <id>, champ Email; '
    + 'java.net.UnknownHostException: llm.convertigo.com; voir README.md et agent_feedback.js');
  assert.equal(F.redact('test-nocode.convertigo.net answered 502'), '<host> answered 502');
  // An error template of a no-code tool: the same error on another form counts once.
  assert.equal(F.template('Field Code client not found in table Clients VIP', [], ['Code client', 'Clients VIP']),
    F.template('Field Montant not found in table Commandes Acme', [], ['Montant', 'Commandes Acme']));
  assert.equal(F.usableName('Text'), '');
  assert.equal(F.usableName('  Demande   de congés '), 'Demande de congés');
  assert.equal(F.usableName('nocode-baserow-catalog-list'), '');
  assert.equal(F.usableName('2026-10-22'), '');
  // A table named after a common word ("TEST", "Clients") says nothing of the customer: it stays readable.
  for (const word of ['TEST', 'Clients', 'Employés', 'Service', 'Resources']) assert.equal(F.usableName(word), '', word);
  assert.equal(F.usableName('Entreprise de Jane Doe'), 'Entreprise de Jane Doe');
  assert.equal(F.redact('test of Service', [], ['TEST', 'Service', 'Clients VIP']), 'test of Service');
  // An error template masks a one-word name as written: the product's "position" is not the user's column "Position".
  assert.equal(F.template('Unexpected end at position 45 of Trombinoscope', [], ['Position', 'Trombinoscope']), 'Unexpected end at position N of <name>');
  assert.equal(F.template('Bad reference in Effectif: effectif expected', [], ['Effectif']), 'Bad reference in <name>: effectif expected');
  assert.equal(F.redact('effectif of trombinoscope', [], ['Effectif', 'Trombinoscope']), '<name> of <name>', 'free text stays case-insensitive');
  assert.equal(F.template('Table clients vip is locked', [], ['Clients VIP']), 'Table <name> is locked', 'a composed name, whatever its case');
  // Rhino (the engine) refuses a case-insensitive class past U+017F, which Node accepts.
  assert.match(SOURCE, /\\u00C0-\\u017F/);
  assert.doesNotMatch(SOURCE, /\\u024F/);
});

test('the names a no-code tool result shows are found, even in JSON within JSON or a cut result', () => {
  const { F } = feedback();
  const form = { title: 'Demande de congés', pages: [{ title: 'Coordonnées', components: [{ key: 'nomClient', label: 'Nom du client', type: 'textfield' }, { key: 'submit', label: 'Submit' }] }] };
  const result = JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(form) }] });
  assert.deepEqual(Array.from(F.namesIn(F.resultText(result))), ['Demande de congés', 'Coordonnées', 'nomClient', 'Nom du client']);
  const catalog = '{"databases":[{"name":"CRM Acme","tables":[{"name":"Clients VIP","fields":[{"name":"Code client"},{"name":"Email"}]}]}],"next":"{\\"name\\":\\"Commandes 2026';
  assert.deepEqual(Array.from(F.namesIn(catalog)), ['CRM Acme', 'Clients VIP', 'Code client']);
});

test('a server user\'s names are kept for masking only when feedback can be sent, and mask their reports', () => {
  const { F, stores } = server();
  const jane = F.forUser('jane_acme.fr--1111111111111111');
  jane.setMode('ask');
  assert.equal(jane.rememberNames(['Demande de congés', 'text', 'Coordonnées', 'Demande de congés']), 2);
  assert.equal(jane.rememberNames(['coordonnées']), 0, 'case-insensitive');
  jane.collectToolError({ tool: 'Convertigo_nocode-form-edit', message: 'Page Coordonnées of form "x" has no component nomClient' });
  jane.userReport({ comment: 'Le formulaire demande de congés ne se publie pas', surface: 'nocode' });
  const sent = JSON.stringify(jane.pending());
  assert.ok(!/Coordonn|cong/i.test(sent), sent);
  assert.equal(stores['jane_acme.fr--1111111111111111'].writes, 1);
  // Off by the administrator, or no server key: nothing is kept.
  const off = server({ symbols: { 'assistant.feedback.policy': 'off' } });
  assert.equal(off.F.forUser('paul').rememberNames(['Clients VIP']), 0);
  const nokey = server({ serverKey: '' });
  assert.equal(nokey.F.forUser('paul').rememberNames(['Clients VIP']), 0);
  // Turned on from a failed turn: the names of that turn's no-code results mask its errors.
  const later = server().F.forUser('lea');
  later.setMode('ask');
  const events = [
    { type: 'tool', toolName: 'Convertigo_nocode-form-get', status: 'completed', detail: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ title: 'Inscription Gala' }) }] }) },
    { type: 'tool', toolName: 'Convertigo_nocode-form-edit', status: 'failed', detail: 'Form Inscription Gala is locked' }
  ];
  assert.equal(later.collectTurn(events, 'convertigo', 'glm-5-3', 'nocode'), 1);
  assert.equal(later.pending()[0].finding.template, 'Form <name> is locked');
});

test('an administrator who imposes the automatic mode: each user is told once', () => {
  const { F } = server({ symbols: { 'assistant.feedback.policy': 'auto' } });
  const jane = F.forUser('jane');
  assert.equal(jane.status().notice, true);
  assert.equal(jane.status().invite, false);
  assert.equal(jane.run({ action: 'seen' }).notice, false);
  assert.equal(F.forUser('paul').status().notice, true);
  assert.equal(server().F.forUser('jane').status().notice, false, 'nothing to tell when the user chooses');
});

test('on a server the automatic mode sends one user\'s reports at most every ten minutes', () => {
  const { F, posts, clock } = server({ symbols: { 'assistant.feedback.policy': 'auto' } });
  const jane = F.forUser('jane');
  jane.collectRuntimeError({ provider: 'convertigo', message: 'gateway 502' });
  assert.equal(jane.flush().accepted, 1);
  jane.collectRuntimeError({ provider: 'convertigo', message: 'gateway 504' });
  assert.equal(jane.flush().waiting, true);
  assert.equal(posts.length, 1);
  clock.now += 10 * 60 * 1000;
  assert.equal(jane.flush().accepted, 1);
  // The server key's hourly limit: the reports wait for the next turn after the gap.
  const limited = server({ symbols: { 'assistant.feedback.policy': 'auto' }, answer: () => ({ response: { status: 'error', code: 'rate_limited' } }) });
  const paul = limited.F.forUser('paul');
  paul.collectRuntimeError({ provider: 'convertigo', message: 'x' });
  assert.equal(paul.flush().code, 'rate_limited');
  assert.equal(paul.pending().length, 1);
  assert.equal(paul.flush().waiting, true);
});

test('the page: an imposed automatic mode is told once, a rate limit keeps the reports, nothing says "Studio only"', async () => {
  const p = page('fr', [{ status: 'ok', available: true, mode: 'auto', locked: true, notice: false, pending: [], result: { status: 'ok' } }]);
  p.offerFeedback({ status: 'ok', available: true, mode: 'auto', locked: true, notice: true, pending: [] }, 0);
  assert.equal(p.local.Messages.length, 1);
  const notice = p.local.Messages[0];
  assert.equal(notice.variant, 'notice');
  assert.match(notice.message, /^Votre administrateur partage avec Convertigo/);
  p.offerFeedback({ status: 'ok', available: true, mode: 'auto', locked: true, notice: true, pending: [] }, 0);
  assert.equal(p.local.Messages.length, 1, 'one notice');
  p.onFeedbackCta(notice, notice.actions[0]);
  await settle();
  assert.deepEqual(p.calls, [{ action: 'seen' }]);
  assert.equal(notice.actions.length, 0);
  assert.match(notice.message, /^Votre administrateur/);
  assert.match(p.feedbackErrorText('rate_limited'), /^Trop d'envois/);
  for (const language of ['fr', 'en', 'it', 'es']) {
    assert.doesNotMatch(page(language).agentFeedbackText('unavailable'), /Studio/);
    assert.match(page(language).agentFeedbackText('inviteText'), /formulai|form|modulo/);
  }
});

test('AgentFeedback and the turn hooks find a server user from the session, never from the page', () => {
  const yaml = fs.readFileSync(path.join(__dirname, '..', '_c8oProject', 'sequences', 'AgentFeedback.yaml'), 'utf8');
  assert.match(yaml, /if\(studio&&admin\)\{include\("js\/agent_feedback\.js"\);feedback=C8O\.assistantFeedback;\}/);
  assert.match(yaml, /var userKey=C8O\.assistantAgentBridge\.feedbackUserKey\(\);\n\s+if\(userKey\.length\)\{feedback=C8O\.assistantFeedback\.forUser\(userKey\);\}/);
  assert.doesNotMatch(yaml, /forUser\([^)]*userId/);
  const made = [];
  const sandbox = {
    C8O: { assistantFeedback: { forUser: key => { made.push(key); return { user: key }; } } },
    Engine: { isStudioMode: () => false },
    trim: value => String(value ?? '').trim(),
    include: () => {}
  };
  vm.runInNewContext(backendParts(['feedbackModule']), sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.feedbackModule({ userKey: 'alice_example.com--1234' }))), { user: 'alice_example.com--1234' });
  assert.equal(sandbox.feedbackModule({ userKey: '' }), null);
  assert.equal(sandbox.feedbackModule({ userKey: 'studio' }), null, 'a server never writes the Studio\'s store');
  sandbox.Engine.isStudioMode = () => true;
  assert.equal(sandbox.feedbackModule({ userKey: 'alice_example.com--1234' }), sandbox.C8O.assistantFeedback);
  assert.deepEqual(made, ['alice_example.com--1234']);
});

test('the agent restarts on its session when its user turns feedback on or off: the report tool joins its tool list', () => {
  const sandbox = { feedback: null };
  sandbox.feedbackModule = () => sandbox.feedback;
  vm.runInNewContext(backendParts(['feedbackCatalogKey']), sandbox);
  assert.equal(sandbox.feedbackCatalogKey({}), '', 'no feedback module (a server user without a key): nothing to compare');
  sandbox.feedback = { mode: () => 'off' };
  assert.equal(sandbox.feedbackCatalogKey({}), 'feedback:off');
  sandbox.feedback = { mode: () => 'ask' };
  assert.equal(sandbox.feedbackCatalogKey({}), 'feedback:on');
  sandbox.feedback = { mode: () => { throw new Error('store'); } };
  assert.equal(sandbox.feedbackCatalogKey({}), '');
  const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'agent_bridge_client.js'), 'utf8');
  assert.match(source, /agentRevealMode: revealModeOption\(options\),\n      mcpCatalogKey: mcpCatalogKey\(state\),/);
});

test('the agent also restarts on its session when the Convertigo MCP is updated: its tools and their schemas change', () => {
  const sandbox = { feedback: { mode: () => 'ask' }, version: '0.2.27-beta.2', trim: value => String(value ?? '').trim() };
  sandbox.feedbackModule = () => sandbox.feedback;
  sandbox.Engine = { theApp: { databaseObjectsManager: { getOriginalProjectByName: name => name === 'lib_ConvertigoMCP' && sandbox.version ? { getVersion: () => sandbox.version } : null } } };
  vm.runInNewContext(backendParts(['feedbackCatalogKey', 'mcpCatalogKey']), sandbox);
  assert.equal(sandbox.mcpCatalogKey({}), 'feedback:on|mcp:0.2.27-beta.2');
  sandbox.version = '0.2.27-beta.3';
  assert.equal(sandbox.mcpCatalogKey({}), 'feedback:on|mcp:0.2.27-beta.3', 'another MCP version, another key');
  sandbox.feedback = null;
  assert.equal(sandbox.mcpCatalogKey({}), 'mcp:0.2.27-beta.3', 'a server user without feedback still gets the MCP version');
  sandbox.version = '';
  assert.equal(sandbox.mcpCatalogKey({}), '');
});

// Low-code friction of Studio 8.4.6 users: 39 reports said only "The provided tool call failed", Vibe's sentence for
// every tool call it could not complete. Its error code is the cause.
test('a tool call Vibe could not complete is reported with its code, what the code means and how long the call took', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const vibe = (code, retryable) => JSON.stringify({ type: 'failure', content: [],
    _meta: { approval: { approvalSource: 'config', approvalType: 'always', decision: 'execute' } },
    error: { code, message: 'The provided tool call failed', retryable } });
  assert.equal(F.errorMessage(vibe('mcp_transport_failed', false), true), 'The provided tool call failed [mcp_transport_failed]');
  assert.deepEqual({ ...F.runtimeFailure(vibe('mcp_timeout', true)) }, { code: 'mcp_timeout', retryable: true, details: null });
  assert.equal(F.runtimeFailure('{"code":"-1","message":"Database object not found"}'), null, 'an error of the tool itself');
  const cut = vibe('mcp_timeout', true);
  assert.equal(F.runtimeFailure(cut.slice(0, cut.indexOf('"message"') + 12)).code, 'mcp_timeout', 'a cut preview');
  assert.equal(F.errorMessage('{"code":"-1","message":"target: Database object not found"}', false), 'target: Database object not found');

  const collect = (code, durationMs) => F.collectToolError({ tool: 'mcp_Convertigo.databaseobject_tree_get', message: F.errorMessage(vibe(code, false), true),
    failure: F.runtimeFailure(vibe(code, false)), durationMs, provider: 'convertigo', model: 'glm-5-3' });
  const first = collect('mcp_transport_failed', 420);
  assert.equal(first.finding.template, 'The provided tool call failed [mcp_transport_failed]', 'the code stays readable');
  assert.equal(first.finding.summary, 'mcp_transport_failed, not retryable, after 0.4 s: the MCP client failed on the call or on its answer: '
    + 'a JSON-RPC error of the server, an answer outside the output schema of the tool, or a broken stream.');
  assert.equal(collect('mcp_transport_failed', 31000).count, 2, 'the same cause with another duration counts once');
  const timeout = collect('mcp_timeout', 600000);
  assert.notEqual(timeout.fingerprint, first.fingerprint, 'another cause, another report');
  assert.match(timeout.finding.summary, /^mcp_timeout, not retryable, after 600 s: the call ran past the tool timeout of the agent\.$/);
  assert.equal(F.pending().length, 2);

  // The code is a word of the product; a snake_case name of the customer is still masked.
  assert.equal(F.template('q_test_dates of PcaUpdateTracker failed [mcp_timeout]', ['PcaUpdateTracker']), '<name> of <project> failed [mcp_timeout]');
  assert.equal(F.failureSummary({ code: 'mcp_http_error', retryable: false, details: { status: 503 } }, null),
    'mcp_http_error, not retryable: the MCP answered with an HTTP error. Details: {"status":503}');
  assert.equal(F.failureSummary({ code: 'other_code' }, 10), '');

  // A turn turned on from the nudge: the saved events give the code and the duration.
  const { F: nudged } = feedback({ settings: { mode: 'off', decidedAt: 1 } });
  const events = [{ type: 'tool', toolName: 'mcp_Convertigo.palette_describe', status: 'failed', detail: vibe('mcp_authorization_required', false), at: 1000, completedAt: 1250 }];
  const result = nudged.run({ action: 'mode', mode: 'ask', events, provider: 'convertigo', model: 'mistral-large-4' });
  assert.equal(result.pending[0].finding.template, 'The provided tool call failed [mcp_authorization_required]');
  assert.match(result.pending[0].finding.summary, /^mcp_authorization_required, not retryable, after 0\.3 s: the MCP refused the token/);
});

// Group 3681d23e (28/10): 52 failed calls whose template masked the very values that tell the cause.
test('a refusal of Vibe\'s Rust core keeps its code, command type and state; its other values are still masked', () => {
  const { F } = feedback();
  const refusal = (command, state) => "Core rejected durable input: RustRejectedApplyResult(type='rejected', rejection="
    + "RustInvalidStateRejection(code='invalid_state', command_type='" + command + "', state='" + state + "'))";
  assert.equal(F.template(refusal('tool_succeeded', 'compacting')), "Core rejected durable input: RustRejectedApplyResult(type='rejected', "
    + "rejection=RustInvalidStateRejection(code='invalid_state', command_type='tool_succeeded', state='compacting'))");
  assert.notEqual(F.template(refusal('tool_succeeded', 'compacting')), F.template(refusal('tool_failed', 'idle')), 'another cause, another report');
  assert.equal(F.template("Core rejected durable input: RustRejectedApplyResult(type='rejected', rejection=RustInvalidCorrelationRejection("
    + "code='invalid_correlation', received_action_id='effect-call_PcaUpdateTracker', pending_action_ids=['effect-a1']))", ['PcaUpdateTracker']),
    "Core rejected durable input: RustRejectedApplyResult(type='rejected', rejection=RustInvalidCorrelationRejection("
    + "code='invalid_correlation', <name>=…, <name>=[…]))");
  assert.equal(F.template("Core rejected durable input: RustRejectedApplyResult(type='rejected', rejection=RustInvalidCommandRejection("
    + "code='invalid_command', error=RustProtocolError(code='bad_input', message='no table Clients VIP')))"),
    "Core rejected durable input: RustRejectedApplyResult(type='rejected', rejection=RustInvalidCommandRejection("
    + "code='invalid_command', error=RustProtocolError(code='bad_input', message=…)))", 'a message is never kept');
  assert.equal(F.template("Invalid state='Clients VIP' code='acme_corp'"), 'Invalid state=… code=…', 'outside a Rust repr, values stay masked');

  // The failed call as Vibe 3.0.2 sends it after a 401 of the MCP, and as the Bridge passes its failure on.
  const preview = JSON.stringify({ type: 'failure', content: [], error: { code: 'effect_recovery_failed', message: refusal('reconfigure', 'running'), retryable: false } });
  const { F: asking } = feedback({ settings: { mode: 'ask' } });
  const report = asking.collectToolError({ tool: 'mcp_Convertigo.databaseobject_tree_get', message: asking.errorMessage(preview, true),
    failure: asking.runtimeFailure(preview), durationMs: 40, provider: 'convertigo', model: 'mistral-large-4' });
  assert.equal(report.finding.template, "Core rejected durable input: RustRejectedApplyResult(type='rejected', rejection="
    + "RustInvalidStateRejection(code='invalid_state', command_type='reconfigure', state='running')) [effect_recovery_failed]");
  assert.match(report.finding.summary, /^effect_recovery_failed, not retryable, after 0 s: the agent runtime failed while running the call: up to Vibe 3\.0\.2/);
});

test('the duration of a failed call: measured by the Bridge, else from when this client saw the call start', () => {
  const sandbox = { toolCallId: data => (data && data.toolCallId) || '', now: () => 5000 };
  vm.runInNewContext(backendParts(['feedbackToolDuration']), sandbox);
  const state = { progressEvents: [{ callId: 'effect-1', at: 4600 }] };
  assert.equal(sandbox.feedbackToolDuration(state, { toolCallId: 'effect-1', failure: { durationMs: 650 } }), 650);
  assert.equal(sandbox.feedbackToolDuration(state, { toolCallId: 'effect-1', failure: { durationMs: null } }), 400, 'the Bridge saw no start');
  assert.equal(sandbox.feedbackToolDuration(state, { toolCallId: 'effect-2' }), null, 'unknown, not 0');
});

// GLM 5.3 told a No Code user it could not see the form in a browser nor read the rows of a table, added a diagnostic
// field to the form, and filed nothing (gregoryv, test-nocode, 26/10). Tigo files the missing capability from the
// answer and the comments of the turn, with the product's sentences only.
test('a missing capability an agent tells the user is found in its answer or its comments, in French or English', () => {
  const { F } = feedback();
  const found = texts => Array.from(F.missingCapabilities(texts), subject => subject.replace('missing-capability:', ''));
  assert.deepEqual(found(["Je n'ai pas pu reproduire le calcul moi-même : les outils de test browser ne sont pas disponibles dans cette session, "
    + "et les outils no-code ne permettent pas de lire les lignes des tables. J'ai donc ajouté un champ de diagnostic."]), ['form-preview', 'table-rows']);
  assert.deepEqual(found(['Le saut persiste donc la cause est ailleurs. Comme les outils browser de test ne sont pas disponibles dans cette session, '
    + 'je vais instrumenter le formulaire.']), ['form-preview'], 'a comment of the turn');
  assert.deepEqual(found(['Je n’ai pas modifié le formulaire : le comportement pointe vers les données des tables, que je ne peux pas lire '
    + 'directement avec les outils no-code (le catalogue ne retourne que le schéma, pas les lignes).']), ['table-rows']);
  assert.deepEqual(found(['**Limite** — vérification visuelle non réalisée.']), ['form-preview']);
  assert.deepEqual(found(['La vérification visuelle dans le navigateur n\'a pas été effectuée.']), ['form-preview']);
  assert.deepEqual(found(['Aucun outil de validation visuelle : la vérification à l\'écran reste de votre côté.']), ['form-preview']);
  assert.deepEqual(found(['I could not check the rendering: no browser tools are available in this session.']), ['form-preview']);
  assert.deepEqual(found(['The no-code tools cannot read the rows of a Baserow table.']), ['table-rows']);
  // Another lack of a tool: filed alone, under the no-code tool it names, else "other".
  assert.deepEqual(found(['Les outils no-code ne permettent pas de supprimer une table.']), ['other']);
  assert.deepEqual(found(['Malheureusement, le tool `nocode-form-get` n\'est pas disponible dans mon environnement actuel.']), ['nocode-form-get']);
  assert.deepEqual(found(['Les outils no-code ne permettent pas de supprimer une table. Pas d\'outil navigateur dans cette session.']), ['form-preview'],
    'a known capability wins over another lack');
  assert.deepEqual(found(["C'est une limite du périmètre no-code actuel, je ne vais pas la contourner par un accès direct à Baserow."]), ['other']);
});

test('advice to the user, limits by design and work done are not missing capabilities', () => {
  const { F } = feedback();
  for (const text of [
    "L'aperçu ne sera pas disponible tant que le formulaire n'est pas publié.",
    "Je n'ai pas accès aux logs du serveur : demandez à votre administrateur de les consulter.",
    "Vous n'avez pas les droits de publication sur ce formulaire.",
    "J'ai vérifié le rendu avec la capture de l'aperçu : les trois boutons sont sur une ligne.",
    'Le champ Total ne peut pas être vide.',
    'Je ne peux pas publier sans votre accord : dites-moi si je publie.',
    'Je ne peux pas exécuter de commande shell dans ce contexte.',
    'Vérification visuelle effectuée : la grille affiche les quatre lignes.',
    'The form cannot be submitted while a required field is empty.'
  ]) {
    assert.deepEqual([...F.missingCapabilities([text])], [], text);
  }
  assert.deepEqual([...F.missingCapabilities([])], []);
  assert.deepEqual([...F.missingCapabilities([null, ''])], []);
});

test('a missing capability is filed with the product\'s sentences and a masked excerpt of the agent\'s clause', () => {
  const { F, store } = feedback({ settings: { mode: 'ask' } });
  store.readNames = () => ['Planning des gardes', 'Diagnostic', 'Browser'];
  store.writeNames = () => {};
  const answer = "Je n'ai pas pu reproduire le calcul du formulaire Planning des gardes : les outils de test browser ne sont pas disponibles "
    + "dans cette session, et les outils no-code ne permettent pas de lire les lignes de la table Gardes de jane@acme.fr.";
  const events = [
    { type: 'narrative', text: 'Comme les outils browser ne sont pas disponibles dans cette session, je vais instrumenter le formulaire Planning des gardes.' },
    { type: 'tool', toolName: 'mcp_Convertigo.nocode_form_edit', status: 'completed', detail: '{"status":"ok"}' },
    { type: 'activity', text: 'Les outils no-code ne permettent pas de supprimer une table.' }
  ];
  const filed = F.collectMissingCapabilities({ answer, events, provider: 'convertigo', model: 'glm-5-3', surface: 'nocode' });
  assert.deepEqual(Array.from(filed, report => report.finding.subject), ['missing-capability:form-preview', 'missing-capability:table-rows']);
  const pending = F.pending();
  assert.equal(pending.length, 2);
  const sent = JSON.stringify(pending);
  for (const leak of ['Planning', 'gardes', 'Gardes', 'jane', 'acme', 'instrumenter']) {
    assert.ok(!sent.includes(leak), leak + ' leaked in: ' + sent);
  }
  const preview = pending.find(report => report.finding.subject === 'missing-capability:form-preview');
  assert.equal(preview.kind, 'agent_friction');
  assert.equal(preview.finding.area, 'tool');
  assert.equal(preview.finding.severity, 'medium');
  assert.match(preview.finding.summary, /^Detected by Tigo in the No Code agent's answer: it needed to see the saved form in a browser/);
  assert.match(preview.finding.summary, /a diagnostic field added to the form/, 'a user\'s name equal to a word of the sentence masks nothing');
  assert.match(preview.finding.suggestion, /Browser|browser/);
  // The clause that told it, the first one of the turn for each capability.
  assert.equal(preview.finding.template, 'Je n’ai pas pu reproduire le calcul du formulaire <name>');
  const rows = pending.find(report => report.finding.subject === 'missing-capability:table-rows');
  assert.equal(rows.finding.template, 'les outils no-code ne permettent pas de lire les lignes de la table <name> de <email>');
  assert.equal(preview.stack.surface, 'nocode');
  assert.equal(preview.turn, undefined, 'TigoAccess takes a turn from a user report only');
  assert.equal(preview.comment, undefined);
  // The same capability in a later turn is counted, not repeated, whatever its clause says.
  F.collectMissingCapabilities({ answer: 'Pas d\'outil navigateur dans cette session.', events: [], provider: 'convertigo', model: 'glm-5-3', surface: 'nocode' });
  assert.equal(F.pending().find(report => report.finding.subject === 'missing-capability:form-preview').count, 2);
  assert.equal(F.pending().length, 2);
});

// fee7dbe3 (test-nocode, 28/10): missing-capability:other said nothing of what was missing. The excerpt tells it; the
// fingerprints stay those of the groups already triaged.
test('a missing capability keeps its fingerprint, and its excerpt tells what the agent lacked', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const answer = "Les outils no-code ne permettent pas de dupliquer un formulaire d'un espace de travail à un autre.";
  const [other] = F.collectMissingCapabilities({ answer, events: [], provider: 'convertigo', model: 'glm-5-3', surface: 'nocode' });
  assert.equal(other.finding.subject, 'missing-capability:other');
  assert.equal(other.finding.template, 'Les outils no-code ne permettent pas de dupliquer un formulaire d’un espace de travail à un autre');
  assert.equal(other.fingerprint, 'fee7dbe3ec38907b9952ae1fc65639795dfb3f9580dd637746bba3293a7fcb67');
  F.collectMissingCapabilities({ answer: 'Pas d\'outil navigateur dans cette session.', events: [], surface: 'nocode' });
  F.collectMissingCapabilities({ answer: 'Les outils ne permettent pas de lire les lignes des tables.', events: [], surface: 'nocode' });
  const byFingerprint = Object.fromEntries(F.pending().map(report => [report.finding.subject, report.fingerprint]));
  assert.equal(byFingerprint['missing-capability:form-preview'], '6f802b2dcd48c45b0bc880fe846b75c6ec33ef167a79d81bdd019bd78ba31cc5');
  assert.equal(byFingerprint['missing-capability:table-rows'], '3d7624b54db34f5a327122c2101d1b4d103b261be11a319db2fdf32d6f5e1bef');
  // Another clause of another turn counts on the same report, which keeps the first excerpt.
  F.collectMissingCapabilities({ answer: 'Les outils no-code ne permettent pas de renommer une base.', events: [], surface: 'nocode' });
  const counted = F.pending().find(report => report.finding.subject === 'missing-capability:other');
  assert.equal(counted.count, 2);
  assert.match(counted.finding.template, /dupliquer un formulaire/);
});

test('an excerpt is short and masks the customer, persons, secrets and values, not the product\'s words', () => {
  const { F } = feedback();
  const excerpt = (text, names) => F.capabilityExcerpt(text, ['PcaUpdateTracker'], names || []);
  assert.equal(excerpt('Les outils de Tigo ne permettent pas d\'écrire dans la table Factures de Martine Dupont (projet PcaUpdateTracker).'),
    'Les outils de Tigo ne permettent pas d’écrire dans la table <name> de <name> <name> (projet <project>).');
  assert.equal(excerpt('I cannot open https://acme.example.com/forms/42?token=abc as jane.doe@acme.fr with sk-abcdefghijklmnopqrst.'),
    'I cannot open <url> as <email> with <secret>.');
  assert.equal(excerpt('je ne peux pas lire la valeur "Montant TTC" ni le champ montant_ttc ni montantTtc, ni ses 1 250,50 lignes'),
    'je ne peux pas lire la valeur … ni le champ <name> ni <name>, ni ses N N lignes');
  assert.equal(excerpt('le navigateur Playwright et JxBrowser ne sont pas disponibles dans cette session No Code ni sur C8Oforms'),
    'le navigateur Playwright et JxBrowser ne sont pas disponibles dans cette session No Code ni sur C8Oforms', 'the product\'s words stay');
  assert.equal(excerpt('- **Limite** : les outils ne voient pas Gestion des Stocks', ['Gestion des Stocks']), 'Limite : les outils ne voient pas <name>');
  assert.equal(excerpt('les outils MCP et GLM-5 ne lisent pas les lignes de la table Clients de Gregory Martin'),
    'les outils MCP et GLM-N ne lisent pas les lignes de la table <name> de <name> <name>', 'acronyms stay, generic capitalized names do not');
  const long = excerpt('les outils no-code ne permettent pas ' + 'de faire ceci et cela '.repeat(20));
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('…'));
  for (const text of ['Les outils de Tigo ne permettent pas d\'écrire dans la table Factures de Martine Dupont.', 'I cannot open https://acme.example.com/x as jane.doe@acme.fr']) {
    assert.equal(F.capabilityExcerpt(excerpt(text), ['PcaUpdateTracker'], []), excerpt(text), 'masking an excerpt again changes nothing');
  }
  assert.equal(excerpt(null), '');
});

test('a waiting missing capability is masked again before it is sent, with names learnt since', () => {
  const { F, store } = feedback({ settings: { mode: 'ask' } });
  let names = [];
  store.readNames = () => names;
  store.writeNames = () => {};
  F.collectMissingCapabilities({ answer: 'les outils no-code ne permettent pas de supprimer une table planning', events: [] });
  assert.equal(F.pending()[0].finding.template, 'les outils no-code ne permettent pas de supprimer une table planning');
  names = ['planning'];
  assert.equal(F.pending()[0].finding.template, 'les outils no-code ne permettent pas de supprimer une table <name>');
  // An agent's own friction under such a subject carries no excerpt: only Tigo's detection writes one.
  const raw = { kind: 'agent_friction', finding: { subject: 'missing-capability:other', summary: 'x', template: 'Martine Dupont needs rows' } };
  const { F: ingested } = feedback({ settings: { mode: 'ask' }, incoming: [{ ...raw, __file: 'a.json' }] });
  assert.equal(ingested.pending()[0].finding.template, undefined);
});

// The consent texts name the agent's sentence (user decision, 29/10): an accord already given sends it too, and nobody
// is asked again.
test('an accord already given gets the excerpt, with no invitation, notice or new request', () => {
  const answer = 'Les outils no-code ne permettent pas de dupliquer un formulaire.';
  const { F, store } = feedback({ settings: { mode: 'auto', updatedAt: 1, decidedAt: 1 } });
  const status = F.status();
  assert.deepEqual([status.invite, status.nudge, status.notice, status.offerAuto], [false, false, false, false]);
  const [report] = F.collectMissingCapabilities({ answer, events: [], surface: 'nocode' });
  assert.equal(report.finding.template, 'Les outils no-code ne permettent pas de dupliquer un formulaire');
  assert.equal(report.fingerprint, 'fee7dbe3ec38907b9952ae1fc65639795dfb3f9580dd637746bba3293a7fcb67');
  assert.equal(F.pending()[0].finding.template, 'Les outils no-code ne permettent pas de dupliquer un formulaire');
  assert.deepEqual(store.settings, { mode: 'auto', updatedAt: 1, decidedAt: 1 }, 'the accord is left as it was');
  // A user told before of an imposed automatic mode: no notice again, the excerpt leaves.
  const { F: imposed } = server({ symbols: { 'assistant.feedback.policy': 'auto' } });
  imposed._storeFor('jane').settings = { noticedAt: 1 };
  const jane = imposed.forUser('jane');
  assert.equal(jane.status().notice, false);
  assert.equal(jane.collectMissingCapabilities({ answer, events: [], surface: 'nocode' })[0].finding.template,
    'Les outils no-code ne permettent pas de dupliquer un formulaire');
  // The invitation, the notice and the setting say what of the agent's answers leaves.
  const said = { fr: /des réponses de l'agent, seulement la courte phrase où il signale ce qui lui manque/,
    en: /from the agent's answers, only the short sentence where it says what it lacks/,
    it: /delle risposte dell'agente, solo la breve frase in cui segnala ciò che gli manca/,
    es: /de las respuestas del agente, solo la frase corta en la que indica lo que le falta/ };
  for (const language of Object.keys(said)) {
    for (const key of ['inviteText', 'noticeText', 'settingText']) {
      assert.match(page(language).agentFeedbackText(key), said[language], language + ' ' + key);
      assert.doesNotMatch(page(language).agentFeedbackText(key),
        /ni réponses|vos réponses|prompts, answers|prompt, risposte|prompt, le risposte|prompts, respuestas/, language + ' ' + key);
    }
  }
});

test('a missing capability is not filed without consent, or when the agent filed a friction itself in the turn', () => {
  const answer = 'Pas d\'outil navigateur dans cette session : la vérification visuelle reste à faire.';
  const off = feedback();
  assert.deepEqual([...off.F.collectMissingCapabilities({ answer, events: [] })], []);
  assert.equal(off.store.pending.size, 0);
  const { F, store } = feedback({ settings: { mode: 'auto' } });
  const filedByAgent = { type: 'tool', toolName: 'mcp_Convertigo.nocode_report_create', status: 'completed', detail: '{"status":"written"}' };
  assert.deepEqual([...F.collectMissingCapabilities({ answer, events: [filedByAgent] })], []);
  assert.equal(store.pending.size, 0);
  // A report call that failed filed nothing: Tigo files the capability.
  const failed = { ...filedByAgent, status: 'failed', detail: 'Reporting is disabled' };
  assert.equal(F.collectMissingCapabilities({ answer, events: [failed] }).length, 1);
  // Three capabilities in a turn: two reports at most.
  const { F: many } = feedback({ settings: { mode: 'ask' } });
  assert.equal(many.collectMissingCapabilities({ answer: 'Pas d\'outil navigateur dans cette session. Les outils ne permettent pas de lire les lignes des tables.',
    events: [{ type: 'narrative', text: 'Les outils no-code ne permettent pas de supprimer une table.' }] }).length, 2);
});

test('an agent friction under a missing capability\'s subject says the product\'s sentences; other frictions keep theirs', () => {
  const raw = { kind: 'agent_friction', finding: { area: 'guide', subject: 'missing-capability:table-rows', severity: 'high', summary: 'rows of Gardes for jane@acme.fr' } };
  const other = { kind: 'agent_friction', finding: { area: 'tool', subject: 'nocode-form-edit', severity: 'low', summary: 'add_field needs a page key' } };
  const { F } = feedback({ settings: { mode: 'ask' }, incoming: [{ ...raw, __file: 'a.json' }, { ...other, __file: 'b.json' }] });
  const pending = F.pending();
  const rows = pending.find(report => report.finding.subject === 'missing-capability:table-rows');
  assert.equal(rows.finding.area, 'tool');
  assert.equal(rows.finding.severity, 'medium');
  assert.match(rows.finding.summary, /^Detected by Tigo in the No Code agent's answer: it needed the rows of a Baserow table/);
  assert.equal(pending.find(report => report.finding.subject === 'nocode-form-edit').finding.summary, 'add_field needs a page key');
  assert.equal(F.missingCapabilityFinding('missing-capability:unknown thing'), null);
  // A subject names a known no-code tool or nothing: never a name of the user that looks like one.
  assert.equal(F.missingCapabilityFinding('missing-capability:nocode-planning-des-gardes'), null);
  assert.deepEqual([...F.missingCapabilities(['Les outils ne permettent pas de lire nocode_planning_des_gardes.'])], ['missing-capability:other']);
  assert.equal(F.missingCapabilityFinding('missing-capability:nocode-form-get').summary, F.missingCapabilityFinding('missing-capability:other').summary);
});

test('a finished No Code or Studio turn files its missing capabilities, whichever way it ended; the prompt reminds the agent with consent', () => {
  const calls = [];
  const feedbackObject = {
    ingest: options => calls.push(['ingest', options.surface]),
    collectMissingCapabilities: options => calls.push(['missing', options.answer, options.events.length, options.surface, options.model])
  };
  const sandbox = { feedbackModule: () => feedbackObject, feedbackSurface: state => state.profile, feedbackModel: () => 'glm-5-3' };
  vm.runInNewContext(backendParts(['ingestFeedback']), sandbox);
  sandbox.ingestFeedback({ status: 'completed', profile: 'nocode', answer: 'done', progressEvents: [{ type: 'narrative' }], provider: 'convertigo' });
  assert.deepEqual(calls, [['ingest', 'nocode'], ['missing', 'done', 1, 'nocode', 'glm-5-3']]);
  calls.length = 0;
  sandbox.ingestFeedback({ status: 'failed', profile: 'nocode', answer: 'error', progressEvents: [] });
  sandbox.ingestFeedback({ status: 'cancelled', profile: 'nocode', answer: 'stopped', progressEvents: [] });
  sandbox.ingestFeedback({ status: 'completed', profile: '', answer: 'done', progressEvents: [] });
  assert.deepEqual(calls, [['ingest', 'nocode'], ['ingest', 'nocode'], ['ingest', ''], ['missing', 'done', 0, '', 'glm-5-3']],
    'a failed or stopped turn: frictions only; a completed Studio turn files its missing capabilities too');
  const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'agent_bridge_client.js'), 'utf8');
  assert.equal((source.match(/ingestFeedback\(state\);/g) || []).length, 1);
  assert.match(source, /state\.idleReads = 0;[\s\S]*?\/\/ Whichever way the turn ended[^\n]*\n\s+if \(!wasTerminal && isTerminalStatus\(state\.status\)\) \{\n\s+ingestFeedback\(state\);\n\s+\}\n\s+if \(state\.status !== "completed"/);
  assert.match(source, /options\.feedbackReportListed = feedbackCatalogKey\(state\) === "feedback:on";\n\s+if \(trim\(options\.rawUserQuestion\)\.length\) \{/);
  assert.match(source, /if \(isNoCodeSurface && options\.feedbackReportListed === true\) \{/);
  assert.match(source, /`nocode-report-create` is listed: the user agreed to send Tigo's frictions to Convertigo\. When this turn needs a capability no allowed tool gives/);
});

// A low-code customer's agent lost its MCP servers several times (ECONNREFUSED, mcp_unknown_route) and none of these cuts
// reached TigoAccess: only Convertigo tools were collected, and neither the Bridge's warnings nor Vibe's notice of an MCP
// server that failed to connect were read.
test('a failed call of another MCP server is collected by the line of its error, with the runtime code in its summary', () => {
  const playwright = (port, tool = 'mcp_playwright.browser_click', durationMs = 120) => ({
    tool, failed: true, durationMs, provider: 'vibe', model: 'mistral-large-4', failure: { code: 'mcp_tool_error', retryable: false },
    message: '### Ran Playwright code\n```js\nawait page.getByRole(\'button\', { name: \'Valider\' }).click();\n```\n### Error\n'
      + 'Error: async initializeServer: connect ECONNREFUSED 127.0.0.1:' + port + '\nCall log:\n  - navigating to "http://localhost:18080/"'
  });
  assert.equal(feedback().F.collectToolError(playwright(39086)), null, 'nothing without consent');
  const { F } = feedback({ settings: { mode: 'ask' } });
  const first = F.collectToolError(playwright(39086));
  assert.equal(first.kind, 'tool_error');
  assert.equal(first.finding.subject, 'playwright:browser_click');
  assert.equal(first.finding.template, 'Error: async initializeServer: connect ECONNREFUSED 127.0.0.1:<port>');
  assert.match(first.finding.summary, /^mcp_tool_error, not retryable, after 0\.1 s: the MCP server ran the call and answered it with an error of the tool/);
  assert.equal(F.collectToolError(playwright(39087, 'playwright_browser_click', 300)).count, 2, 'another port, Vibe\'s other title: the same cause');
  assert.equal(F.collectToolError(playwright(39086, 'mcp_playwright.browser_snapshot')).finding.subject, 'playwright:browser_snapshot');
  assert.equal(F.collectToolError(playwright(39086, 'playwright.browser_tabs')).finding.subject, 'playwright:browser_tabs', 'Codex names it server.tool');
  assert.equal(F.collectToolError(playwright(39086, 'mcp__playwright__browser_click')).finding.subject, 'playwright:browser_click', 'Claude Code');
  // A call the runtime could not complete says its code in brackets, as for a Convertigo tool.
  const lost = F.collectToolError({ tool: 'mcp_playwright.browser_click', failed: true, message: 'The provided tool call failed',
    failure: { code: 'mcp_transport_failed', retryable: false } });
  assert.equal(lost.finding.template, 'The provided tool call failed [mcp_transport_failed]');
  // Only a failed call of an MCP tool: not the agent's own tools, not an answer that only looks like an error.
  for (const tool of ['bash', 'read_file', 'search_replace', 'git_bash', 'README.md', 'file_system.bash']) {
    assert.equal(F.collectToolError({ tool, failed: true, message: 'exit 1' }), null, tool);
  }
  assert.equal(F.collectToolError({ ...playwright(39086), failed: false }), null);
  // A server the user added: its name and tool are the user's, never sent.
  const custom = F.collectToolError({ tool: 'mcp_acme_erp.sync_invoices', failed: true, message: 'Error: acme-erp.example.com refused' });
  assert.equal(custom.finding.subject, 'custom-mcp');
  assert.equal(custom.finding.template, 'Error: <host> refused');
  assert.equal(F.pending().length, 5);
  assert.equal(F.pending().find(r => r.finding.subject === 'playwright:browser_click' && r.finding.template.startsWith('Error')).count, 3);
  assert.ok(!/acme|39086|Valider|18080/i.test(JSON.stringify(F.pending())), JSON.stringify(F.pending()));
  assert.equal(F.mcpTool('mcp_convertigo_flow.flow_run').subject, 'convertigo-flow:flow_run');
  assert.equal(F.mcpTool('mcp_Convertigo.project_list'), null, 'a Convertigo tool keeps its own reports');
  // A flattened answer (the work log keeps one line) gives the same line.
  assert.equal(F.firstErrorLine('### Ran Playwright code ```js await page.click() ``` ### Error Error: async initializeServer: connect '
    + 'ECONNREFUSED 127.0.0.1:39086 Call log: - navigating'), 'Error: async initializeServer: connect ECONNREFUSED 127.0.0.1:39086');
  // The Playwright words stay readable, the customer's identifiers and other hosts do not.
  assert.equal(F.template('Error: locator.click: Timeout 5000ms exceeded calling computeInvoiceTotal on 10.0.0.12:8080'),
    'Error: locator.click: Timeout N ms exceeded calling <name> on <ip>');
});

test('an error a Convertigo tool answers through Vibe keeps its fingerprint: mcp_tool_error is said in the summary only', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const answered = JSON.stringify({ type: 'failure', content: [{ type: 'text', text: 'Database object not found' }],
    error: { code: 'mcp_tool_error', message: 'Database object not found', retryable: false } });
  assert.equal(F.errorMessage(answered, true), 'Database object not found', 'no [mcp_tool_error]');
  const report = F.collectToolError({ tool: 'mcp_Convertigo.databaseobject_delete', message: F.errorMessage(answered, true),
    failure: F.runtimeFailure(answered), durationMs: 40, failed: true });
  assert.equal(report.finding.template, 'Database object not found');
  assert.match(report.finding.summary, /^mcp_tool_error, not retryable, after 0 s: /);
  assert.equal(F.collectToolError({ tool: 'mcp_Convertigo.databaseobject_delete', message: 'Database object not found' }).count, 2,
    'the same fingerprint as without the runtime\'s code');
  // A turn turned on from the nudge collects the failed Playwright calls of its saved events too.
  const { F: nudged } = feedback({ settings: { mode: 'off', decidedAt: 1 } });
  const events = [
    { type: 'tool', toolName: 'mcp_playwright.browser_click', status: 'failed', detail: '### Error\nError: async initializeServer: connect ECONNREFUSED 127.0.0.1:39086' },
    { type: 'tool', toolName: 'mcp_playwright.browser_snapshot', status: 'completed', detail: '{"status":"error","text":"a page about errors"}' }
  ];
  const result = nudged.run({ action: 'mode', mode: 'ask', events, provider: 'vibe', model: 'mistral-large-4' });
  assert.deepEqual(result.pending.map(r => r.finding.subject), ['playwright:browser_click']);
});

test('the Bridge\'s warnings of a lost or missing Convertigo MCP are counted; unproven changes without their names', () => {
  assert.equal(feedback().F.collectBridgeWarning({ reason: 'convertigo_mcp_suspended', message: 'x' }), null, 'nothing without consent');
  const { F } = feedback({ settings: { mode: 'ask' } });
  const suspended = F.collectBridgeWarning({ reason: 'convertigo_mcp_suspended', detail: { code: 'mcp_unknown_route' }, provider: 'vibe', model: 'mistral-large-4',
    message: 'Vibe lost the Convertigo MCP for this session (mcp_unknown_route): the next message restarts Vibe on this conversation.' });
  assert.equal(suspended.kind, 'runtime_error');
  assert.equal(suspended.finding.subject, 'bridge:convertigo_mcp_suspended');
  assert.equal(suspended.finding.template, 'Vibe lost the Convertigo MCP for this session (mcp_unknown_route): the next message restarts Vibe on this conversation.');
  assert.equal(suspended.stack.provider, 'vibe');
  const core = F.collectBridgeWarning({ reason: 'core_rejected_input',
    detail: { rejection: 'invalid_state', code: 'invalid_state', commandType: 'reconfigure', state: 'running', repr: "RustRejectedApplyResult(type='rejected')" },
    message: 'Vibe lost the Convertigo MCP for this session (core refusal: invalid_state, reconfigure, in state running): the next message restarts Vibe on this conversation.' });
  assert.equal(core.finding.template, 'Vibe lost the Convertigo MCP for this session (core refusal: invalid_state, reconfigure, in state running): the next message restarts Vibe on this conversation.');
  assert.equal(core.finding.summary, 'Bridge warning core_rejected_input: rejection invalid_state, code invalid_state, commandType reconfigure, state running.');
  for (const reason of ['mcp_lost_turn_stopped', 'mcp_lost_process_stopped', 'mcp_lost_resumed', 'convertigo_mcp_unavailable_at_start', 'convertigo_mcp_restarted', 'convertigo_mcp_unreachable', 'mcp_token_expired']) {
    const report = F.collectBridgeWarning({ reason, message: 'Vibe failed 3 tool calls in a row on PcaUpdateTracker.sq:getCategories: connect ECONNREFUSED 127.0.0.1:18080.' });
    assert.equal(report.finding.subject, 'bridge:' + reason);
    assert.equal(report.finding.template, 'Vibe failed N tool calls in a row on <name>: connect ECONNREFUSED 127.0.0.1:<port>.', reason);
  }
  for (const reason of ['gateway_key_changed', 'mcp_changed_while_starting', 'tool_policy_changed', 'turn_busy', 'other_prompt_error', '']) {
    assert.equal(F.collectBridgeWarning({ reason, message: 'Vibe restarts' }), null, 'a restart the user asked for is no friction: ' + reason);
  }
  // The changes of a turn left unproven: counted, by kind, never named.
  const items = [{ qname: 'PcaUpdateTracker.sq:getCategories', kind: 'backend' }, { qname: 'PcaUpdateTracker.Application.NgxApp.pg:Home', kind: 'ui' },
    { qname: 'PcaUpdateTracker/js/secret-plan.js', kind: 'file' }, { qname: 'PcaUpdateTracker.sq:setCategory', kind: 'backend' }];
  const proof = (count, nudged) => F.collectBridgeWarning({ reason: 'unverified_changes', items, count, nudged,
    message: count + ' change(s) not proven after their last change: getCategories, Home' });
  const nudged = proof(17, true);
  assert.equal(nudged.finding.subject, 'bridge:unverified_changes');
  assert.equal(nudged.kind, 'agent_friction', 'a skipped proof is a friction of the agent, not a failure of the runtime (group 4adedf79)');
  assert.equal(nudged.finding.area, 'proof');
  assert.equal(nudged.finding.severity, 'low');
  assert.equal(nudged.finding.template, '<count> change(s) not proven after their last change, nudged: yes');
  assert.equal(nudged.finding.summary, '17 change(s) of the turn not proven after their last change (2 backend, 1 ui, 1 file, of 4 listed); the agent was nudged to prove them.');
  assert.equal(proof(3, true).count, 2, 'another count, the same report');
  assert.notEqual(proof(4, false).fingerprint, nudged.fingerprint, 'nudged or not, two reports');
  const sent = JSON.stringify(F.pending());
  for (const leak of ['getCategories', 'setCategory', 'Home', 'secret-plan', 'PcaUpdateTracker', '18080']) {
    assert.ok(!sent.includes(leak), leak + ' leaked in: ' + sent);
  }
});

test('Vibe\'s notice of an MCP server that failed to connect counts once per server; another server\'s name is masked', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const [one] = F.collectMcpConnectFailures({ text: "MCP server 'Convertigo' failed to connect: mcp_transport_failed.", provider: 'vibe' });
  assert.equal(one.kind, 'runtime_error');
  assert.equal(one.finding.subject, 'vibe:mcp_connect');
  assert.equal(one.finding.template, "MCP server 'Convertigo' failed to connect: mcp_transport_failed");
  const two = F.collectMcpConnectFailures({ text: "MCP server 'Convertigo' failed to connect: connect ECONNREFUSED 127.0.0.1:18080. "
    + "MCP server 'acme-crm' failed to connect: mcp_timeout." });
  assert.deepEqual(Array.from(two, r => r.finding.template), ["MCP server 'Convertigo' failed to connect: connect ECONNREFUSED 127.0.0.1:<port>",
    "MCP server '<name>' failed to connect: mcp_timeout"]);
  const older = F.collectMcpConnectFailures({ text: 'The following MCP servers failed to connect:\n- Convertigo: mcp_transport_failed\n- playwright: Connection closed' });
  assert.deepEqual(Array.from(older, r => r.finding.template), ["MCP server 'Convertigo' failed to connect: mcp_transport_failed",
    "MCP server 'playwright' failed to connect: Connection closed"]);
  assert.equal(older[0].count, 2, 'the same failure counts again');
  const [logged] = F.collectMcpConnectFailures({ text: "Vibe: MCP server 'playwright' failed to connect: mcp_transport_failed." });
  assert.equal(logged.finding.template, "MCP server 'playwright' failed to connect: mcp_transport_failed",
    'the Agent Bridge\'s work-log line of the notice ("Vibe: " first) is the notice');
  assert.deepEqual(Array.from(F.collectMcpConnectFailures({ text: "Je vois : MCP server 'Convertigo' failed to connect: mcp_transport_failed. Je réessaie." })), [],
    'an answer of the agent quoting the notice is not one');
  assert.ok(!JSON.stringify(F.pending()).includes('acme'));
  assert.deepEqual(Array.from(feedback().F.collectMcpConnectFailures({ text: "MCP server 'Convertigo' failed to connect: mcp_transport_failed." })), [], 'consent');
});

test('the event hooks: failed calls of other MCP servers, the Bridge\'s warnings and Vibe\'s notice reach the feedback', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const sandbox = {
    trim: value => String(value ?? '').trim(), now: () => 5000,
    feedbackModule: () => F, feedbackModel: () => 'mistral-large-4', feedbackSurface: () => ''
  };
  vm.runInNewContext(backendParts(['collectFeedbackToolError', 'collectFeedbackBridgeWarning', 'collectFeedbackMcpConnect', 'rememberBridgeWarning',
    'eventToolTitle', 'toolNameFromData', 'isOpaqueCallId', 'toolCallId', 'eventToolResultPreview', 'feedbackToolDuration']), sandbox);
  const state = { provider: 'vibe', toolCalls: { 'call-1': { title: 'mcp_playwright.browser_click' } }, progressEvents: [] };
  const failure = { code: 'mcp_tool_error', message: '### Error\nError: async initializeServer: connect ECONNREFUSED 127.0.0.1:39086', retryable: false, durationMs: 80 };
  const update = { toolCallId: 'call-1', title: '', status: 'failed', failure,
    update: { rawOutput: { type: 'failure', content: [{ type: 'text', text: failure.message }], error: failure } } };
  sandbox.collectFeedbackToolError(state, {}, update, 'failed');
  sandbox.collectFeedbackToolError(state, {}, update, 'failed');
  assert.deepEqual(F.pending().map(r => [r.finding.subject, r.finding.template, r.count]),
    [['playwright:browser_click', 'Error: async initializeServer: connect ECONNREFUSED 127.0.0.1:<port>', 1]], 'one count per call');
  // A completed call of another server is never read for an error; a bash failure is not an MCP tool.
  sandbox.collectFeedbackToolError(state, {}, { toolCallId: 'call-2', title: 'mcp_playwright.browser_snapshot', status: 'completed', rawOutput: '{"status":"error"}' }, 'completed');
  sandbox.collectFeedbackToolError(state, {}, { toolCallId: 'call-3', title: 'bash', status: 'failed', rawOutput: 'exit 1' }, 'failed');
  assert.equal(F.pending().length, 1);
  sandbox.rememberBridgeWarning(state, { phase: 'vibe/mcp', reason: 'mcp_lost_turn_stopped', count: 3,
    message: 'Vibe failed 3 tool calls in a row without the Convertigo MCP: the Bridge stopped the turn. The next message restarts Vibe on this conversation.' });
  sandbox.rememberBridgeWarning(state, { phase: 'viewer', reason: 'playwright_endpoint_changed', message: 'Vibe must restart' });
  sandbox.collectFeedbackMcpConnect(state, "MCP server 'Convertigo' failed to connect: mcp_transport_failed.");
  sandbox.collectFeedbackMcpConnect(state, 'Bonjour');
  assert.deepEqual(F.pending().map(r => r.finding.subject), ['playwright:browser_click', 'bridge:mcp_lost_turn_stopped', 'vibe:mcp_connect']);
  // The event loop reads them: a "warning" event, and the notice that comes as a message of its own.
  const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'agent_bridge_client.js'), 'utf8');
  assert.match(source, /\} else if \(type === "warning"\) \{\n\s+rememberBridgeWarning\(state, data\);/);
  assert.match(source, /\} else if \(type === "answer\/chunk"\) \{\n(?:\s+\/\/[^\n]*\n)*\s+collectFeedbackMcpConnect\(state, eventText\(data\)\);/);
  assert.match(source, /type === "status\/message"\) \{\n\s+collectFeedbackMcpConnect\(state, eventText\(data\)\);/);
});

test('a duration is masked with its unit, so that one Playwright wait counts once whatever it lasted', () => {
  const { F, store } = feedback({ settings: { mode: 'ask' } });
  const waits = ['TimeoutError: page.waitForSelector: Timeout 5000ms exceeded.', 'TimeoutError: page.waitForSelector: Timeout 30000ms exceeded.',
    'TimeoutError: page.waitForSelector: Timeout 4000 ms exceeded.'];
  assert.deepEqual([...new Set(waits.map(w => F.template(w)))], ['TimeoutError: page.waitForSelector: Timeout N ms exceeded.']);
  assert.equal(F.template('The call ran 12s, then 1.5 s, then 2 min'), 'The call ran N s, then N s, then N min');
  assert.equal(F.template('5 secrets and 3 mismatches'), 'N secrets and N mismatches', 'only a unit of time follows a duration');
  for (const message of waits) {
    F.collectToolError({ tool: 'mcp__playwright__browser_wait_for', message, failed: true });
  }
  assert.equal(store.pending.size, 1);
  assert.equal([...store.pending.values()][0].count, 3);
});

test('the subtype of a failed Claude Code turn stays readable in its template: a closed vocabulary of the runtime', () => {
  const { F, store } = feedback({ settings: { mode: 'ask' } });
  assert.equal(F.template('Claude Code turn failed: error_during_execution'), 'Claude Code turn failed: error_during_execution');
  assert.equal(F.template('Claude Code turn failed: error_max_turns'), 'Claude Code turn failed: error_max_turns');
  assert.equal(F.template('Claude Code turn failed: customer_table_name'), 'Claude Code turn failed: <name>', 'another snake_case word is masked');
  F.collectRuntimeError({ provider: 'claude', message: 'Claude Code turn failed: error_during_execution' });
  F.collectRuntimeError({ provider: 'claude', message: 'Claude Code turn failed: error_max_turns' });
  assert.equal(store.pending.size, 2, 'two subtypes, two groups');
});

test('an answer is an error by its own first-level status only, never by a status deeper in it (groups d8f81006, f667d448)', () => {
  const { F, store } = feedback({ settings: { mode: 'ask' } });
  const wrap = answer => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(answer) }] });
  const batch = { status: 'ok', message: 'Batch apply completed.', steps: [{ status: 'error', code: '-1', message: 'step 2 failed' }] };
  const tree = { status: 'ok', tree: { js: 'if (r.failed) return {"status":"error","isError":true,"code":"-1"};' } };
  for (const answer of [batch, tree]) {
    assert.equal(F.errorMessage(JSON.stringify(answer), false), '', 'a successful answer');
    assert.equal(F.errorMessage(wrap(answer), false), '', 'a successful answer in an MCP result');
    assert.equal(F.errorMessage(wrap(answer).slice(0, 110), false), '', 'a cut result');
    assert.equal(F.errorMessage(JSON.stringify(answer).slice(0, 70), false), '', 'a cut answer');
  }
  assert.equal(F.errorMessage(JSON.stringify({ code: '-1', message: 'boom' }), false), 'boom');
  assert.equal(F.errorMessage(JSON.stringify({ isError: true, message: 'boom' }), false), 'boom');
  assert.equal(F.errorMessage(JSON.stringify({ status: 'error', error: { message: 'deep cause' } }).slice(0, -3), false), 'deep cause', 'a cut error answer');
  // The MCP result says isError itself: its text is the error, JSON or not.
  assert.equal(F.errorMessage(JSON.stringify({ content: [{ type: 'text', text: 'Unknown page Home' }], isError: true }), false), 'Unknown page Home');
  assert.equal(F.errorMessage(JSON.stringify({ result: { content: [{ type: 'text', text: 'Unknown page Home' }], isError: true } }), false), 'Unknown page Home');
  // A turn: the successful batch is no failure of the tool.
  const events = [{ type: 'tool', toolName: 'mcp__convertigo__batch-call', status: 'completed', detail: wrap(batch) },
    { type: 'tool', toolName: 'mcp__convertigo__databaseobject-tree-apply', status: 'completed', detail: wrap(tree) }];
  assert.equal(F.collectTurn(events, 'claude', 'opus'), 0);
  assert.deepEqual(Array.from(F.turnSummary(events).tools, t => t.failures), [0, 0]);
  assert.equal(store.pending.size, 0);
});

test('a requestable run, a named error and a stopped batch are errors, whole or cut; a partial or successful answer is not', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const long = 'x'.repeat(400);
  // As the MCP answers a client that reads errors as results: the text, and the structured copy beside it.
  const wrap = answer => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(answer) }], structuredContent: answer, isError: false });
  // Cut just after the given text, as a preview is cut: inside the details that follow it.
  const cutAfter = (preview, mark) => preview.slice(0, preview.indexOf(mark) + mark.length + 40);
  const failures = [
    // A requestable run: its status and its error are in the "result" envelope.
    [{ result: { requestable: 'Demo.seq_list', status: 'error', truncated: false, error: { code: '-1', message: 'Step failed in seq_list', details: long } } }, 'Run of a requestable failed: error.', 'details'],
    // The error object the MCP lifts into a result.
    [{ error: { code: '-1', message: 'Unknown project Demo', details: long } }, 'Unknown project Demo', 'details'],
    // A batch that stopped: its own message (filtered by the MCP) before the message of its operation.
    [{ status: 'failed', message: 'Batch apply stopped on error at op2: Unknown property.', operations: [{ opId: 'op2', status: 'error', message: 'Step detail', details: long }] }, 'Batch apply stopped on error at an operation.', 'operations'],
    [{ status: 'failed', message: 'Batch call stopped on error at c1: Connector not found.', operations: [{ opId: 'c1', status: 'failed', errors: [{ message: 'Other', details: long }] }] }, 'Batch call stopped on error at a call.', 'operations']
  ];
  for (const [answer, message, mark] of failures) {
    const bare = JSON.stringify(answer);
    assert.equal(F.errorMessage(bare, false), message, 'a bare answer: ' + message);
    assert.equal(F.errorMessage(wrap(answer), false), message, 'an MCP result: ' + message);
    assert.equal(F.errorMessage(cutAfter(bare, mark), false), message, 'a cut answer: ' + message);
    const wrapped = wrap(answer);
    assert.equal(F.errorMessage(wrapped.slice(0, wrapped.indexOf('structuredContent') - 200), false), message, 'a cut result: ' + message);
  }
  const successes = [
    // A run that succeeded and returns the customer's data, errors and all.
    { result: { requestable: 'Demo.seq_list', status: 'success', data: { status: 'error', error: { code: '-1', message: 'customer row' } } } },
    // A partial batch: an operation failed, the call did not.
    { status: 'partial', message: 'Batch call completed with errors.', operations: [{ opId: 'a', status: 'failed', errors: [{ message: 'X' }] }] },
    // No error named.
    { status: 'ok', error: null, result: { status: 'ok', error: {} } }
  ];
  for (const answer of successes) {
    const bare = JSON.stringify(answer);
    assert.equal(F.errorMessage(bare, false), '', 'a successful answer: ' + bare.slice(0, 60));
    assert.equal(F.errorMessage(wrap(answer), false), '', 'in an MCP result');
    assert.equal(F.errorMessage(bare.slice(0, bare.length - 8), false), '', 'cut');
  }
});

test('a Studio without a Tigo key from TigoAccess neither offers nor keeps feedback, and says why', () => {
  // A key set by hand: TigoAccess would refuse it, the outbox would fill and drop its oldest reports without a word.
  const { F, store } = feedback({ settings: { mode: 'auto', decidedAt: 1 }, key: '' });
  assert.equal(F.available(), false);
  assert.equal(F.mode(), 'off', 'the automatic mode is not kept');
  assert.equal(F.invite(), false, 'nor offered');
  assert.equal(F.setMode('auto').code, 'not_connected');
  assert.equal(F.userReport({ comment: 'x' }).code, 'not_connected');
  assert.equal(F.collectToolError({ tool: 'mcp__convertigo__project-lint', message: 'boom' }), null);
  assert.equal(F.flush().skipped, true);
  assert.equal(store.posts.length, 0);
  const status = F.status();
  assert.equal(status.available, false);
  assert.equal(status.reason, 'not_connected');
  assert.equal(status.pendingCount, 0);
  // With the key back, the choice of the user is there again.
  store.key = 'sk-test';
  assert.equal(F.mode(), 'auto');
  assert.equal(F.status().reason, '');
  // On a server without its feedback key: unavailable, as before.
  const server = feedback({ studio: false });
  assert.equal(server.F.setMode('ask').code, 'unavailable');
});

test('the status keeps the reports waiting and the reason of the last failure until a send works', () => {
  let answer = () => ({ response: { status: 'error', code: 'authentication_failed' } });
  const { F, store } = feedback({ settings: { mode: 'ask' }, answer: fields => answer(fields) });
  F.collectRuntimeError({ provider: 'convertigo', message: 'gateway 401' });
  assert.equal(F.send().code, 'authentication_failed');
  let status = F.status();
  assert.equal(status.pendingCount, 1);
  assert.equal(status.lastFailure.code, 'authentication_failed');
  assert.equal(status.lastFailure.at, '2026-10-22T10:00:00.000Z');
  // A mode chosen afterwards keeps what the outbox went through.
  F.setMode('auto');
  assert.equal(F.status().lastFailure.code, 'authentication_failed');
  answer = () => { throw new Error('down'); };
  F.send();
  assert.equal(F.status().lastFailure.code, 'service_unavailable');
  answer = () => ({ response: { status: 'error', code: '<script>' } });
  F.send();
  assert.equal(F.status().lastFailure.code, 'service_unavailable', 'only a code passes');
  answer = fields => ({ response: { status: 'ok', accepted: JSON.parse(fields.reports).map(r => r.reportId), rejected: [] } });
  assert.equal(F.send().accepted, 1);
  status = F.status();
  assert.equal(status.lastFailure, null, 'a send that works clears it');
  assert.equal(status.pendingCount, 0);
  assert.equal(store.settings.mode, 'auto');
});

test('a report TigoAccess refused for good leaves the outbox; the others keep their place', () => {
  const { F, store } = feedback({ settings: { mode: 'ask' }, answer: fields => {
    const ids = JSON.parse(fields.reports).map(r => r.reportId);
    return { response: { status: 'ok', accepted: ids.slice(1), rejected: [{ id: ids[0], reason: 'too_long' }] } };
  } });
  F.collectRuntimeError({ provider: 'convertigo', message: 'gateway 401' });
  F.collectRuntimeError({ provider: 'vibe', message: 'process exited 137' });
  const result = F.send();
  assert.equal(result.accepted, 1);
  assert.equal(result.refused, 1);
  assert.equal(store.pending.size, 0, 'the refused report no longer blocks the head of the outbox');
  const status = F.status();
  assert.equal(status.refused, 1);
  assert.equal(status.refusedReason, 'too_long');
  assert.equal(store.sent.length, 1, 'only the accepted one counts as sent');
});

test('the oldest reports a full outbox drops are counted for the page until a send works', () => {
  const { F, store } = feedback({ settings: { mode: 'ask' }, key: 'sk-test', answer: () => ({ response: { status: 'error', code: 'rate_limited' } }) });
  for (let i = 0; i < 103; i++) {
    store.clock += 1000;
    F.collectRuntimeError({ provider: 'convertigo', message: 'error ' + 'abcdefghijklmnopqrstuvwxyz'.charAt(i % 26) + ' ' + Math.floor(i / 26) + 'x' });
  }
  let status = F.status();
  assert.equal(status.pendingCount, 100);
  assert.equal(status.dropped, 3);
  store.answer = fields => ({ response: { status: 'ok', accepted: JSON.parse(fields.reports).map(r => r.reportId), rejected: [] } });
  assert.equal(F.send().dropped, 3, 'the send that works says it once');
  status = F.status();
  assert.equal(status.dropped, 0);
  assert.equal(status.pendingCount, 50);
});

test('in a Studio the capabilities the agent told it lacked are filed too, under low-code subjects (no Studio friction ever reached TigoAccess)', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const answer = "Je n'ai pas d'outil navigateur dans cette session pour vérifier la page Home de PcaUpdateTracker. "
    + 'Les outils ne permettent pas de lire les lignes des tables.';
  const reports = F.collectMissingCapabilities({ answer, events: [], provider: 'claude', model: 'opus' });
  assert.deepEqual(Array.from(reports, r => r.finding.subject), ['missing-capability:lowcode-preview', 'missing-capability:lowcode-other']);
  const [preview, other] = reports;
  assert.equal(preview.kind, 'agent_friction');
  assert.equal(preview.stack.surface, 'studio');
  assert.match(preview.finding.summary, /^Detected by Tigo in the Studio agent's answer: it needed to see the application in a browser/);
  assert.match(other.finding.summary, /^Detected by Tigo in the Studio agent's answer: it said that a Convertigo tool/);
  assert.ok(!JSON.stringify(F.pending()).includes('PcaUpdateTracker'), 'the project names are masked in the excerpt');
  // The agent filed its friction itself: nothing more.
  const filed = [{ type: 'tool', toolName: 'mcp__convertigo__report-create', status: 'completed', detail: '{"status":"ok"}' }];
  assert.deepEqual(Array.from(F.collectMissingCapabilities({ answer, events: filed })), []);
  // No Code keeps its own subjects.
  assert.deepEqual(Array.from(F.missingCapabilities([answer])), ['missing-capability:form-preview', 'missing-capability:table-rows']);
  assert.deepEqual(Array.from(F.missingCapabilities([answer], true)), ['missing-capability:lowcode-preview', 'missing-capability:lowcode-other']);
});

// A turn read from the Bridge (readResponseOf on an agent_events answer) to the reports in the outbox: one rule decides
// which tool answers are errors, the feedback module's. A filter of the client that knew only "status":"error" dropped
// every failed databaseobject-tree-apply and batch-call, which answer "status":"failed" (essai de la ronde, 23/12).
// The client's read of a turn (readResponseOf) on the given Bridge events, with the feedback module F: what it files in
// the outbox is what the page would send.
function bridgeToOutbox(F, events) {
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  let store = { threadid: 'agent-demo', runid: 'run-1', status: 'in_progress', provider: 'vibe', model: 'demo-model', answer: '', progressLog: '',
    progressEvents: [], warnings: [], toolCalls: {}, cursor: 0, userKey: 'studio' };
  const noop = () => {};
  const sandbox = {
    C8O: { assistantFeedback: F }, include: noop, Engine: { isStudioMode: () => true },
    bridgeCallerRefusal: () => null, withCallerUserId: o => o || {}, normalizeThreadId: v => String(v || ''), trim: v => String(v == null ? '' : v).trim(),
    readState: () => clone(store), recoverState: () => { throw new Error('unexpected recoverState'); }, ensureState: v => v,
    isResidentProvider: () => false, keepUserGatewayKeyAlive: noop, intValue: (v, d) => d, DEFAULT_EVENT_WAIT_MS: 10000,
    bridgeCall: () => ({ ok: true, status: 'ok', events: clone(events), nextCursor: events.length, state: { status: 'ready', alive: true, turnActive: true } }),
    lockConversationRead: () => ({}), unlockConversationRead: noop, latestSavedState: s => s, recordedByAnotherReader: () => false,
    lang: () => ({ thinking: 'Thinking', toolRetry: 'Retrying' }), appendProgress: noop, appendTranscript: noop, now: () => 1,
    readEarlyAgentCommands: noop, syncSubagentRuns: noop, markProgressEventsIdle: noop, cancellationRequested: () => false, ingestFeedback: noop,
    completedFallbackAnswer: () => '', answerLooksIncomplete: () => false, saveState: s => { store = clone(s); }, setStateBuffer: noop,
    responseForState: s => ({ status: s.status }), finishTurnReasoning: noop, collectFeedbackRuntimeError: noop,
    flushVibeInterimAnswerToProgress: () => false, holdStepReasoning: noop, settleReasoning: () => null, rememberProjectFromToolEvent: noop,
    // As the client does at a call's start: the update that carries the result often has no title.
    appendToolEvent: (state, event, data) => { if (data.title) { state.toolCalls[data.toolCallId] = { title: data.title }; } }, appendProgressLine: noop, appendActivityEvent: noop, collectFeedbackNames: noop, progressTextForTool: noop,
    feedbackModel: () => 'demo-model', feedbackSurface: () => 'studio', feedbackToolDuration: () => 0
  };
  vm.runInNewContext(backendParts(['readResponseOf', 'bridgeProcessGone', 'keepRunAliveAfterBridgeReadFailure', 'bridgeProcessLostMessage', 'releasedTigoInstance',
    'clusterWithoutInstancePins', 'isTerminalStatus', 'endTurnOnLostAgent', 'handMcpTokenRenewal', 'mcpTokenRenewalHandle', 'agentErrorEndsRun',
    'rememberRunErrorRequest', 'collectFeedbackToolError', 'feedbackModule', 'eventToolStatus', 'eventToolTitle', 'toolNameFromData', 'isOpaqueCallId',
    'toolCallId', 'eventToolResultPreview'], ['MAX_TRANSIENT_READ_ERRORS', 'INSTANCE_RELEASED_ATTRIBUTE']), sandbox);
  sandbox.readResponseOf({ threadid: 'agent-demo', runid: 'run-1' });
}

test('from the Bridge events to the outbox: a failed tree-apply, batch-call and requestable run are reported, a partial batch without a failed run is not', () => {
  const { F } = feedback({ settings: { mode: 'auto', decidedAt: 1 } });
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const answer = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: false });
  const call = (id, tool, value) => [
    { type: 'tool/start', data: { toolCallId: id, title: 'mcp_Convertigo.' + tool, status: 'in_progress' } },
    { type: 'tool/update', data: { toolCallId: id, title: '', status: 'completed', update: { rawOutput: answer(value) } } }
  ];
  const events = [].concat(
    call('c1', 'databaseobject_tree_apply', { status: 'failed', message: 'Batch apply stopped on error at op1: Unknown property \'label\'.', operations: [{ opId: 'op1', status: 'error' }] }),
    call('c2', 'batch_call', { status: 'failed', message: 'Batch call stopped on error at b1: Unknown requestable.', operations: [{ opId: 'b1', status: 'failed' }] }),
    call('c3', 'requestable_execute', { result: { requestable: 'Demo.list', status: 'error', error: { code: '-1', message: 'An exception occured while executing step' } } }),
    call('c4', 'batch_call', { status: 'partial', message: 'Batch call completed with errors.', operations: [{ opId: 'b1', status: 'failed' }] }),
    call('c5', 'databaseobject_tree_apply', { status: 'ok', message: 'Batch apply completed.', operations: [{ opId: 'op1', status: 'ok', note: '{"status":"error"}' }] }),
    // The same call read again by a later update counts once.
    call('c1', 'databaseobject_tree_apply', { status: 'failed', message: 'Batch apply stopped on error at op1: Unknown property \'label\'.' })
  ).map((event, index) => ({ seq: index + 1, ...event }));
  bridgeToOutbox(F, events);
  const reports = F.pending().map(r => [r.finding.subject, r.finding.template, r.count]).sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(reports.map(r => r[0]), ['batch-call', 'databaseobject-tree-apply', 'requestable-execute']);
  assert.ok(reports.every(r => r[2] === 1), 'one count per call: ' + JSON.stringify(reports));
  assert.match(reports[0][1], /^Batch call stopped on error at /);
  assert.match(reports[1][1], /^Batch apply stopped on error at /);
  assert.equal(reports[2][1], 'Run of a requestable failed: error.');
});

test('a database error keeps its form, not the values it quotes; an IBAN, a phone number and a reference are masked', () => {
  const { F } = feedback();
  const cases = [
    // PostgreSQL, a value list in nested quotes (MySQL), SQL Server
    ['Key (email, nom)=(jean.dupont@example.org, Dupont) already exists.', 'Key (email, nom)=(<values>) already exists.'],
    ['Failing row contains (12, Dupont, (3, 4), null).', 'Failing row contains (<values>).'],
    ['The duplicate key value is (jean, Dupont).', 'The duplicate key value is (<values>).'],
    ["You have an error in your SQL syntax; check the manual near ''Dupont', 'Toulouse')' at line 1", 'You have an error in your SQL syntax; check the manual near <sql> at line N'],
    ['Le client "Jean "Dupont" Toulouse" n\'existe pas', 'Le client … n\'existe pas'],
    ['IBAN FR7630006000011234567890189 or FR76 3000 6000 0112 3456 7890 189', 'IBAN <iban> or <iban>'],
    ['tel 06 12 34 56 78, 06.12.34.56.78, +33 6 12 34 56 78, 0033612345678, 555-123-4567', 'tel <phone>, <phone>, <phone>, <phone>, <phone>'],
    ['Reference CLT2024AB993 refused', 'Reference <data> refused']
  ];
  for (const [message, template] of cases) {
    assert.equal(F.template(message, [], []), template, message);
  }
  for (const leak of ['Dupont', 'Toulouse', 'jean', 'FR76', '12 34', 'CLT2024']) {
    assert.ok(!cases.some(([message]) => F.template(message, [], []).includes(leak)), leak);
  }
  // What the engine and the database name stay: constraint names, tables, versions, short numbers and offsets.
  assert.equal(F.template('integrity constraint violation: foreign key no parent ; SYS_FK_13821 table: NOTIFICATION', [], []),
    'integrity constraint violation: foreign key no parent ; SYS_FK_13821 table: NOTIFICATION');
  assert.equal(F.redact('Convertigo 8.4.6, offset +1200, port 18080, C8Oforms 2.4.0'), 'Convertigo 8.4.6, offset +1200, port 18080, C8Oforms 2.4.0');
});

// Real answers of a French Convertigo 8.5 engine (copied from lib_ConvertigoMCP tests/fixtures/engine-errors, 23/12).
const R1222 = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'engine-errors', 'r1222-8.5-fr.json'), 'utf8'));
const wrapResult = o => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(o) }], isError: false });
const runAnswer = error => wrapResult({ result: { requestable: 'R1222.crm', status: 'error', truncated: false, error } });
const RUN = 'Run of a requestable failed: ';

// What the engine answered on the forms of the second trial on an engine (rapport-2 of 23/12, defects 5 to 7), and the
// report each one gets.
const TRIAL_2 = {
  errorStep: [{ code: '-1', message: 'Client Jean Dupont introuvable a Toulouse', attr: { project: 'R1222', sequence: 'crm', type: 'project' },
    failure: { step: 'R1222.sq:crm.st:Error structure (XMLErrorStep)', cause: 'Client Jean Dupont introuvable a Toulouse' } },
  'error step of the project in XMLErrorStep.'],
  postgresFr: [{ code: '-1', message: 'Step R1222.sq:crm.st:Insert (TransactionStep) failed: ERREUR: la nouvelle ligne de la relation « clients » viole la contrainte de vérification « ck_cp ». '
    + 'Détail : La ligne en échec contient (12, Jean Dupont, null, 3 rue des Lilas, Toulouse). État SQL : 23514', exception: 'org.postgresql.util.PSQLException' },
  'database error org.postgresql.util.PSQLException SQLSTATE 23514 in TransactionStep: check constraint violation.'],
  postgresNested: [{ code: '-1', message: 'ERROR: new row for relation "clients" violates check constraint "ck_nom". Detail: Failing row contains (12, Martin (née Dupont (Jeanne)), Toulouse).',
    exception: 'org.postgresql.util.PSQLException' }, 'database error org.postgresql.util.PSQLException: check constraint violation.'],
  sqlServerFr: [{ code: '-1', message: 'Violation de la contrainte PRIMARY KEY « PK_clients ». Impossible d\'insérer une clé en double dans l\'objet « dbo.clients ». Valeur de clé dupliquée : (Jean Dupont, 12).',
    exception: 'com.microsoft.sqlserver.jdbc.SQLServerException' }, 'database error com.microsoft.sqlserver.jdbc.SQLServerException: duplicate key.'],
  mysqlApostrophe: [{ code: '-1', message: "Duplicate entry 'L'Oréal Paris-12' for key 'clients.uk_nom'", exception: 'java.sql.SQLIntegrityConstraintViolationException' },
    'database error java.sql.SQLIntegrityConstraintViolationException: duplicate key.'],
  mariaDbFr: [{ code: '-1', message: "(conn=12) Erreur de syntaxe près de 'Jean Dupont', 'Saint Denis')' à la ligne 1", exception: 'java.sql.SQLSyntaxErrorException' },
    'database error java.sql.SQLSyntaxErrorException: SQL syntax error.'],
  hsqldb: [{ code: '-1', message: 'user lacks privilege or object not found: Jean Dupont', exception: 'java.sql.SQLSyntaxErrorException' },
    'database error java.sql.SQLSyntaxErrorException: object not found.'],
  trigger: [{ code: '-1', message: 'Client Jean Dupont bloqué, merci de contacter Mme Martin au 05 61 00 00 00', exception: 'java.sql.SQLException' },
    'database error java.sql.SQLException.'],
  typeErrorValue: [{ code: '-1', message: 'Step R1222.sq:crm.st:Script (SimpleStep) failed: TypeError: Jean Dupont, 3 rue des Lilas 31000 Toulouse n\'est pas une fonction, mais un string.',
    details: 'A Javascript runtime error has occured at line 1, column 0: TypeError: Jean Dupont, 3 rue des Lilas 31000 Toulouse n\'est pas une fonction, mais un string. (expression#1)' },
  'JavaScript engine error TypeError in SimpleStep: a value is not a function.'],
  typeErrorEnglish: [{ code: '-1', message: 'Step R1222.sq:crm.st:Script (SimpleStep) failed: TypeError: Jean Dupont, 3 rue des Lilas is not a function, it is string.' },
    'JavaScript engine error TypeError in SimpleStep: a value is not a function.']
};
const LEAKS = /Jean|Dupont|Toulouse|Lilas|Martin|Oréal|Denis|05 61|Hunter2|introuvable|bloqué|clients|ck_|uk_nom|PK_/i;

test('the error of a run of the project is said only with items of a closed list, never with its text', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  // the nine real errors of a French 8.5 engine
  const engine = {
    compile: 'JavaScript engine error in SimpleStep: syntax error.',
    runtime: 'JavaScript engine error TypeError in SimpleStep: cannot read a property of null.',
    parse: 'JavaScript engine error SyntaxError in SimpleStep: a JSON text could not be parsed.',
    wrapped: 'Java exception java.net.MalformedURLException in SimpleStep.',
    includer: 'JavaScript engine error in SimpleStep: syntax error.',
    thrower: 'script error the project threw in SimpleStep.',
    inobject: 'JavaScript engine error TypeError in SimpleStep: cannot find a function.',
    unknownSequence: 'requestable not found.',
    newFunction: 'JavaScript engine error SyntaxError in SimpleStep: syntax error.'
  };
  assert.deepEqual(Object.keys(engine).sort(), Object.keys(R1222.errors).sort());
  const all = Object.entries(engine).map(([kind, report]) => [R1222.errors[kind], report])
    .concat(Object.values(TRIAL_2));
  for (const [error, report] of all) {
    assert.equal(F.errorMessage(runAnswer(error)), RUN + report, error.message);
    // bare, and cut as a preview is cut: still nothing but the closed list
    const bare = JSON.stringify({ result: { requestable: 'R1222.crm', status: 'error', truncated: false, error } });
    assert.equal(F.errorMessage(bare), RUN + report);
    for (const at of [60, 90, 140, 200]) {
      const cut = F.errorMessage(bare.slice(0, at));
      assert.ok(cut === '' || cut.startsWith(RUN), cut);
      assert.ok(!LEAKS.test(cut), cut);
    }
  }
  // the real thrower of a batch, with its secret
  assert.equal(F.errorMessage(wrapResult(R1222.batchRunPayload)), RUN + 'script error the project threw in SimpleStep.');
  // a tool that runs the project: its error, lifted without the run's envelope or as the only text of a failed call
  assert.equal(F.errorMessage(wrapResult({ code: '-1', message: 'Client Jean Dupont introuvable' }), false, 'mcp_Convertigo.requestable_execute'), RUN + 'error.');
  assert.equal(F.errorMessage('Client Jean Dupont introuvable', true, 'mcp__convertigo__requestable-execute'), RUN + 'error.');
  assert.equal(F.errorMessage('ERROR: duplicate key value. Key (nom)=(Dupont) already exists. SQLState: 23505', true, 'mcp_Convertigo.sql_select'),
    'Query of the project failed: database error SQLSTATE 23505: duplicate key.');
  // timeouts, refusals and requestables not found are named, with no name
  assert.equal(F.errorMessage(runAnswer({ code: '-1', message: 'Read timed out', exception: 'java.net.SocketTimeoutException' })), RUN + 'timeout java.net.SocketTimeoutException.');
  assert.equal(F.errorMessage(runAnswer({ code: '-1', message: 'Authentication required' })), RUN + 'access refused.');
  assert.equal(F.errorMessage(runAnswer({ code: '-1', message: "There is no sequence named 'Dupont' in project R1222" })), RUN + 'requestable not found.');
  // Forms of the 50 turns of the December round. A transaction's SQL error is tagged as the project's too: the database
  // decides. Messages of the engine outside a script are known by their form; the stack's last cause gives the class.
  const stack = cause => 'com.twinsoft.convertigo.engine.EngineException: An exception occured while executing step\n\tat com.twinsoft.convertigo.beans.core.Step.execute(Step.java:662)'
    + (cause ? '\nCaused by: ' + cause + '\n\tat x.y(Z.java:1)' : '');
  const round = [
    [{ code: '-1', message: 'integrity constraint violation: NOT NULL check constraint ; SYS_CT_14595 table: CLIENT column: NOM_DUPONT', exception: 'java.sql.SQLIntegrityConstraintViolationException',
      attr: { connector: 'appdb', project: 'R1222', transaction: 'w_insert', type: 'project' } }, 'database error java.sql.SQLIntegrityConstraintViolationException: null value not allowed.'],
    [{ code: '-1', message: 'An unexpected error occured while executing transaction. Could not execute the SQL query. Cause: type not found or user lacks privilege: DUPONT',
      details: 'CREATE TABLE t (nom VARCHAR(20) NOT NULL)' }, 'database error: object not found.'],
    [{ code: '-1', message: 'An exception occured while executing step', details: 'Cannot invoke "org.w3c.dom.Element.setAttribute(String, String)" because "dupont" is null',
      exception: 'com.twinsoft.convertigo.engine.EngineException', stacktrace: stack('') }, 'engine error: a Java method was called on null.'],
    [{ code: '-1', message: 'An exception occured while executing step', details: 'For input string: "Dupont"', exception: 'com.twinsoft.convertigo.engine.EngineException',
      stacktrace: stack('java.lang.NumberFormatException: For input string: "Dupont"') }, 'Java exception java.lang.NumberFormatException: a text is not a number.'],
    [{ code: '-1', message: 'An exception occured while executing step', details: 'Did not find source (1793311500000) for step "src_dupont"',
      stacktrace: stack('com.twinsoft.convertigo.beans.core.SourceNotFoundException: Did not find source') }, 'Java exception com.twinsoft.convertigo.beans.core.SourceNotFoundException: the source of a step is missing.'],
    [{ code: '-1', message: 'An exception occured while executing step', details: 'Unable to evaluate step expression code for \'expression\' property or variable.\nStep: "out2 (priority:1)"\n'
      + "A Javascript evaluation error has occured: il manque ';' avant une instruction (expression#2)" }, 'JavaScript engine error: syntax error.']
  ];
  for (const [error, report] of round) {
    const message = F.errorMessage(runAnswer(error));
    assert.equal(message, RUN + report, error.message);
    assert.ok(!/Dupont|NOM_|CLIENT|src_/i.test(F.template(message, [], [])), message);
  }
  // Not a run of the project: a refusal our MCP threw before any run (its attributes name it), a call the agent runtime
  // could not complete. They keep their text, masked as our tools' errors are.
  const refusal = { code: '-1', message: 'There is no sequence named rpca_setActive in project R1222.', details: 'A Javascript error has occured: Error: There is no sequence named rpca_setActive in project R1222. (js/util.js#1114)',
    attr: { project: 'lib_ConvertigoMCP', sequence: 'tools_requestable_execute', type: 'c8o' } };
  assert.equal(F.errorMessage(wrapResult(refusal), false, 'mcp_Convertigo.requestable_execute'), 'There is no sequence named <name> in project <name>.');
  const transport = JSON.stringify({ type: 'failure', content: [], error: { code: 'mcp_transport_failed', message: 'The provided tool call failed. Listing the server\'s tools failed before the call, so the tool did not run.', retryable: false } });
  // a tool that runs the project: the runtime's text may relay the server's error, so only its code is sent
  assert.equal(F.errorMessage(transport, true, 'mcp_Convertigo.requestable_execute'), 'The agent runtime could not complete the call. [mcp_transport_failed]');
  assert.match(F.errorMessage(transport, true, 'mcp_Convertigo.project_list'), /^The provided tool call failed\..*\[mcp_transport_failed\]$/);
  // a code of the answer is no runtime failure: a requestable's own error says its family only
  assert.match(F.errorMessage(JSON.stringify({ status: 'error', error: { code: 'mcp_transport_failed', message: 'Client Dupont' } }), true, 'mcp_Convertigo.requestable_execute'), /^Run of a requestable failed: /);
  assert.ok(!/Dupont/.test(F.errorMessage(JSON.stringify({ status: 'error', error: { code: 'mcp_transport_failed', message: 'Client Dupont' } }), true, 'mcp_Convertigo.requestable_execute')));
  // the report filed says the same
  F.collectToolError({ tool: 'mcp__convertigo__requestable-execute', message: F.errorMessage(runAnswer(TRIAL_2.errorStep[0])) });
  const pending = F.pending();
  assert.equal(pending[0].finding.template, RUN + 'error step of the project in XMLErrorStep.');
  assert.ok(!LEAKS.test(JSON.stringify(pending)));
});

test('a batch with a failed run is reported with the number and the families of its failed runs; a partial batch without one is not', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const run = R1222.batchRunPayload.result;
  const cause = run.error.failure.cause;
  const runFailed = { callId: 'b', status: 'failed', phase: 'requestable_run', errors: [{ code: 'run_failed', message: run.requestable + ': ' + cause }] };
  // partial: the batch went on after its failed runs (MCP fe85904); the published version reported those
  const partial = { status: 'partial', message: 'Batch call completed with errors. Runs that answered an error: b (' + run.requestable + '): ' + cause
    + '; c (R1222.crm): TypeError: Impossible de lire la propriété "nom" de null; d (R1222.list): Client Jean Dupont introuvable (+2 more in calls[].errors).', calls: [runFailed] };
  assert.equal(F.errorMessage(wrapResult(partial)),
    'Batch call completed with errors. Runs that answered an error: more than 3 (JavaScript engine error TypeError: cannot read a property of null; error).');
  // without the list in its message (a cut answer), its calls say it
  assert.equal(F.errorMessage(wrapResult({ status: 'partial', message: 'Batch call completed with errors.', calls: [runFailed] })), 'Batch call completed with errors.');
  // a partial batch without a failed run: nothing
  assert.equal(F.errorMessage(wrapResult({ status: 'partial', message: 'Batch call completed with warnings.', calls: [{ callId: 'a', status: 'partial' }] })), '');
  assert.equal(F.errorMessage(wrapResult({ status: 'partial', message: 'Batch call completed with errors. Not applied: a: Unknown property label.' })), '');
  // stopped on a call of a tool that runs the project, or on our own tool
  assert.equal(F.errorMessage(wrapResult({ status: 'failed', message: 'Batch call stopped on error at b (requestable-execute): Client Jean Dupont introuvable a Toulouse.' })),
    'Batch call stopped on error at a call (requestable-execute): error.');
  const stopped = 'Batch call stopped on error at c (databaseobject-tree-apply): Unknown property foo. Runs that answered an error: b (' + run.requestable + '): ' + cause + '.';
  // the cause of our own tool is sent when a call of the answer gives that exact start; else nothing of it
  const calls = [{ index: 0, callId: 'b', tool: 'requestable-execute', status: 'failed' }, { index: 1, callId: 'c', tool: 'databaseobject-tree-apply', status: 'failed' }];
  assert.equal(F.errorMessage(wrapResult({ status: 'failed', message: stopped, calls })),
    'Batch call stopped on error at a call (databaseobject-tree-apply): Unknown property foo. Runs that answered an error: 1 (error).');
  assert.equal(F.errorMessage(wrapResult({ status: 'failed', message: stopped })),
    'Batch call stopped on error at a call. Runs that answered an error: 1 (error).');
  // the id, the tool and the operation are the agent's: parentheses, colons and names of our tools in them read as nothing
  const forged = (id, tool, cause, list) => F.errorMessage(wrapResult({ status: 'failed', message: 'Batch call stopped on error at ' + id + (tool ? ' (' + tool + ')' : '') + ': ' + cause + '.',
    calls: list || [{ index: 0, callId: id, tool, status: 'failed' }] }));
  const dupont = 'sql-select: the database refused the statement: Client Jean Dupont bloque (nothing was changed; the connection is read-only)';
  assert.equal(forged('paie (toulouse): Dupont', 'sql-select', dupont), 'Batch call stopped on error at a call (sql-select): database error.');
  assert.equal(forged('paie (toulouse): Dupont', 'sql-select', dupont, []), 'Batch call stopped on error at a call (sql-select): database error.');
  assert.equal(forged('paie (log-view): Dupont', 'toulouse', 'Unknown tool: toulouse'), 'Batch call stopped on error at a call.');
  assert.equal(forged('paie (log-view): Dupont', '', 'tool is required'), 'Batch call stopped on error at a call.');
  assert.equal(forged('a (log-view): Dupont', 'log-view', 'Unknown property foo'), 'Batch call stopped on error at a call (log-view): Unknown property foo.');
  assert.equal(forged('a (log-view): Dupont', 'log-view', 'Unknown property foo', []), 'Batch call stopped on error at a call.');
  assert.equal(forged('a (sql-select): Dupont', 'log-view', 'Unknown property foo', []), 'Batch call stopped on error at a call.');
  assert.equal(F.errorMessage(wrapResult({ status: 'error', error: { code: '-1', message: 'Unknown tool: Dupont Toulouse. Tools of this family: sql-select.' } })), 'Unknown tool <name>.');
  assert.equal(F.errorMessage(wrapResult({ status: 'error', error: { code: '-1', message: 'Unknown tool Dupont. Close tools: log-view. tools/list gives every tool.' } })), 'Unknown tool <name>.');
  F.collectToolError({ tool: 'mcp__convertigo__batch-call', message: F.errorMessage(wrapResult(partial)) });
  assert.ok(!LEAKS.test(JSON.stringify(F.pending())));
});

test('a step of the project relayed by another tool says only its family; our own tools keep their text, the names the agent asked for marked', () => {
  const { F } = feedback();
  const step = 'Step R.crm:pay.st:Script (SimpleStep) failed: Client Jean Dupont introuvable';
  const masked = 'A step of the project failed: error in SimpleStep.';
  assert.equal(F.errorMessage(wrapResult({ status: 'error', message: step })), masked);
  assert.equal(F.errorMessage(wrapResult({ status: 'failed', message: 'crud-proof failed at list: ' + step })), 'crud-proof failed at list: ' + masked);
  assert.equal(F.errorMessage(wrapResult({ status: 'error', error: { code: '-1', message: step, details: R1222.errors.thrower.details } })),
    'A step of the project failed: script error the project threw in SimpleStep.');
  for (const [kind, report] of [['thrower', 'error in SimpleStep.'], ['runtime', 'JavaScript engine error TypeError in SimpleStep: cannot read a property of null.'],
    ['wrapped', 'Java exception java.net.MalformedURLException in SimpleStep.']]) {
    assert.equal(F.errorMessage(wrapResult({ status: 'error', message: R1222.errors[kind].message })), 'A step of the project failed: ' + report, kind);
  }
  // A step of a library of the Tigo stack is ours: its text stays.
  const own = 'Step lib_ConvertigoMCP.sq:tools_batch_call.st:Check (SimpleStep) failed: calls must be an array';
  assert.equal(F.errorMessage(wrapResult({ status: 'error', message: own })), own);
  // Our tools' errors keep their text; a name the agent asked for is a mark.
  assert.equal(F.errorMessage(wrapResult({ code: '-1', message: 'There is no sequence named Jean Dupont' })), 'There is no sequence named <name>');
  assert.equal(F.errorMessage(wrapResult({ code: '-1', message: 'target: Database object not found: Client Jean Dupont. QName shape: <Project>.sq:<sequence>' })),
    'target: Database object not found: <name>. QName shape: <Project>.sq:<sequence>');
  // an operation the stop does not name by one of the operations: the id of the agent may hold anything, colons
  // included, so where its cause starts is unknown and it is not sent
  assert.equal(F.errorMessage(wrapResult({ status: 'failed', message: "Batch apply stopped on error at op1: Unknown property 'label'." })),
    'Batch apply stopped on error at an operation.');
  const operations = [{ opId: 'op1', type: 'setproperties', qname: 'P.sq:a', status: 'failed' }];
  assert.equal(F.errorMessage(wrapResult({ status: 'failed', message: "Batch apply stopped on error at op1 (setproperties P.sq:a): Unknown property 'label'.", operations })),
    "Batch apply stopped on error at an operation (setproperties): Unknown property 'label'.");
  // an operation the agent typed, an id with an operation in it: nothing of the cause
  assert.equal(F.errorMessage(wrapResult({ status: 'failed', message: "Batch apply stopped on error at x (create P.a): Dupont (zzz): Unsupported operation type: zzz.",
    operations: [{ opId: 'x (create P.a): Dupont', type: 'zzz', status: 'failed' }] })), 'Batch apply stopped on error at an operation.');
  assert.equal(F.errorMessage(wrapResult({ status: 'failed', message: "Batch apply stopped on error at x (create P.a): Dupont (create P.b): Unknown property 'label'." })),
    'Batch apply stopped on error at an operation.');
});

test('from the Bridge events to the outbox: every form of the second trial is filed without a word of the project', () => {
  const { F } = feedback({ settings: { mode: 'auto', decidedAt: 1 } });
  const answer = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: false });
  let n = 0;
  const call = (tool, value, failure) => {
    const id = 'c' + (++n);
    return [
      { type: 'tool/start', data: { toolCallId: id, title: 'mcp_Convertigo.' + tool, status: 'in_progress' } },
      failure ? { type: 'tool/update', data: { toolCallId: id, title: '', status: 'failed', failure: { message: failure } } }
        : { type: 'tool/update', data: { toolCallId: id, title: '', status: 'completed', update: { rawOutput: answer(value) } } }
    ];
  };
  const run = R1222.batchRunPayload.result;
  const events = [].concat(
    ...Object.values(TRIAL_2).map(([error]) => call('requestable_execute', { result: { requestable: 'R1222.crm', status: 'error', truncated: false, error } })),
    call('requestable_execute', R1222.batchRunPayload),
    call('batch_call', { status: 'partial', message: 'Batch call completed with errors. Runs that answered an error: b (' + run.requestable + '): ' + run.error.failure.cause + '.',
      calls: [{ callId: 'b', status: 'failed', errors: [{ code: 'run_failed', message: run.requestable + ': ' + run.error.failure.cause }] }] }),
    call('batch_call', { status: 'partial', message: 'Batch call completed with warnings.', calls: [{ callId: 'a', status: 'partial' }] }),
    call('crud_proof', { status: 'failed', message: 'crud-proof failed at list: Step R1222.sq:list.st:Script (SimpleStep) failed: Client Jean Dupont introuvable' }),
    call('databaseobject_tree_apply', { code: '-1', message: 'target: Database object not found: Client Jean Dupont. QName shape: <Project>.sq:<sequence>' }),
    call('requestable_execute', null, 'Client Jean Dupont bloqué a Toulouse')
  ).map((event, index) => ({ seq: index + 1, ...event }));
  bridgeToOutbox(F, events);
  const reports = F.pending();
  const templates = reports.map(r => r.finding.subject + ' | ' + r.finding.template).sort();
  assert.ok(!LEAKS.test(JSON.stringify(reports)), JSON.stringify(templates, null, 1));
  assert.deepEqual(templates, [
    // the number of failed runs is a number: the template writes N
    'batch-call | Batch call completed with errors. Runs that answered an error: N (error).',
    'crud-proof | crud-proof failed at list: A step of the project failed: error in SimpleStep.',
    'databaseobject-tree-apply | target: Database object not found: <name>. QName shape: <Project>.sq:<sequence>',
    ...[...new Set(Object.values(TRIAL_2).map(([, report]) => report).concat(['script error the project threw in SimpleStep.', 'error.']))]
      .map(report => 'requestable-execute | ' + RUN + report)
  ].sort());
});

test('generated: a name, a city, an address and a number placed anywhere in a run\'s error never reach a report', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const sentences = ['Client Jean Dupont, 3 rue des Lilas, 31000 Toulouse, tel 0561000000',
    'Mme Martin habite 12 avenue Foch a Lyon, compte 448812', "L'Oréal Paris, 7 place Bellecour, Lyon 69002"];
  const words = /Jean|Dupont|Lilas|31000|Toulouse|0561000000|Martin|Foch|Lyon|448812|Oréal|Bellecour|69002/i;
  const shapes = [
    x => x,
    x => 'Error: ' + x,
    x => 'TypeError: ' + x + " n'est pas une fonction, mais un string.",
    x => 'TypeError: Cannot read property "' + x + '" from null',
    x => 'ReferenceError: "' + x + '" is not defined.',
    x => 'Wrapped java.lang.IllegalStateException: ' + x,
    x => 'ERROR: duplicate key value violates unique constraint "uk". Key (nom)=(' + x + ') already exists. SQLState: 23505',
    x => "Duplicate entry '" + x + "' for key 'uk'",
    x => 'Valeur de clé dupliquée : (' + x + ').',
    x => 'user lacks privilege or object not found: ' + x,
    x => 'Step R1222.sq:crm.st:Script (SimpleStep) failed: ' + x,
    x => 'A Javascript error has occured: Error: ' + x + ' (expression#1)',
    x => 'A Javascript runtime error has occured at line 1, column 0: TypeError: ' + x + ' (expression#1)',
    x => 'Read timed out: ' + x,
    x => 'There is no sequence named ' + x
  ];
  const base = () => ({ code: '-1', message: 'An exception occured while executing step', details: '', engineMessage: '',
    exception: 'com.twinsoft.convertigo.engine.EngineException', failure: { step: 'R1222.sq:crm.st:Script (SimpleStep)', cause: '' } });
  const fields = [
    [(e, v) => { e.message = v; }, 'message'], [(e, v) => { e.details = v; }, 'details'], [(e, v) => { e.engineMessage = v; }, 'engineMessage'],
    [(e, v) => { e.exception = v; }, 'exception'], [(e, v) => { e.failure.cause = v; }, 'failure.cause'], [(e, v) => { e.failure.step = v; }, 'failure.step']
  ];
  const forms = [
    ['requestable-execute', e => runAnswer(e)],
    ['requestable-execute', e => JSON.stringify({ result: { requestable: 'R1222.crm', status: 'error', error: e } })],
    ['requestable-execute', e => JSON.stringify({ result: { requestable: 'R1222.crm', status: 'error', error: e } }).slice(0, 180)],
    ['requestable-execute', e => wrapResult({ status: 'error', error: e })],
    ['requestable-execute', e => wrapResult({ code: '-1', message: e.message, details: e.details })],
    ['sql-select', e => wrapResult({ code: '-1', message: e.message, details: e.details, exception: e.exception })],
    ['batch-call', e => wrapResult({ status: 'partial', message: 'Batch call completed with errors. Runs that answered an error: b (R1222.crm): ' + e.message + '.',
      calls: [{ callId: 'b', status: 'failed', errors: [{ code: 'run_failed', message: 'R1222.crm: ' + e.message }] }] })],
    ['batch-call', e => wrapResult({ status: 'failed', message: 'Batch call stopped on error at b (requestable-execute): ' + e.message + '.' })],
    ['batch-call', e => wrapResult(Object.assign({ status: 'failed', message: 'Batch call stopped on error at c (databaseobject-tree-apply): Unknown property foo. Runs that answered an error: b (R1222.crm): '
      + e.message + '; d (R1222.list): ' + e.details + '.' }))],
    ['crud-proof', e => wrapResult({ status: 'failed', message: 'crud-proof failed at list: Step R1222.sq:list.st:Script (SimpleStep) failed: ' + e.message })]
  ];
  let checked = 0;
  for (const sentence of sentences) {
    for (const shape of shapes) {
      for (const [set, field] of fields) {
        for (const [tool, form] of forms) {
          const error = base();
          set(error, shape(sentence));
          const message = F.errorMessage(form(error), false, 'mcp__convertigo__' + tool);
          assert.ok(!words.test(message), field + ' / ' + tool + ': ' + message);
          // the text of a failed call alone, when the answer could not be read
          assert.ok(!words.test(F.errorMessage(shape(sentence), true, 'mcp__convertigo__' + tool)) || !/requestable|sql-select/.test(tool), tool);
          if (message.length) {
            F.collectToolError({ tool: 'mcp__convertigo__' + tool, message });
          }
          checked++;
        }
      }
    }
  }
  assert.equal(checked, sentences.length * shapes.length * fields.length * forms.length);
  const sent = JSON.stringify(F.pending());
  assert.ok(F.pending().length > 10);
  assert.ok(!words.test(sent), sent);
});

test('reports an older version queued are dropped before anything is sent; a report the user wrote is masked again and kept', () => {
  const { F, store } = feedback({ settings: { mode: 'auto', decidedAt: 1 } });
  // as Assistant 1.5.x (beta.70) wrote them, without the version of the rules they were masked with
  const old = (id, kind, finding) => ({ reportId: id, kind, finding, count: 2, firstAt: '2026-12-20T10:00:00.000Z', lastAt: '2026-12-20T10:00:00.000Z',
    fingerprint: 'f' + id, stack: { assistant: '1.5.6' } });
  store.pending.set('old-1', old('old-1', 'tool_error', { subject: 'requestable-execute', template: 'client Jean Dupont de Toulouse' }));
  store.pending.set('old-2', old('old-2', 'tool_error', { subject: 'batch-call', template: 'Batch call completed with errors. Runs that answered an error: b (R.crm): Jean Dupont' }));
  store.pending.set('old-3', old('old-3', 'user_report', { subject: 'panel', summary: 'Le panneau ne répond plus' }));
  F.collectToolError({ tool: 'mcp__convertigo__requestable-execute', message: F.errorMessage(runAnswer(TRIAL_2.hsqldb[0])) });
  assert.deepEqual(F.pending().map(r => r.reportId).sort(), ['old-3', 'report-0001']);
  assert.ok(!JSON.stringify(F.pending()).includes('masking'), 'the version of the rules is not sent');
  assert.equal(F.status().dropped, 2, 'counted as dropped for the page');
  // what was waiting at the update, then a flush: only the reports of the current rules leave
  store.pending.set('old-4', old('old-4', 'tool_error', { subject: 'crud-proof', template: 'crud-proof failed: Client Jean Dupont' }));
  F.flush();
  const posted = store.posts.map(p => JSON.parse(p.reports)).flat();
  assert.deepEqual(posted.map(r => r.reportId).sort(), ['old-3', 'report-0001']);
  assert.ok(!/Dupont|Toulouse/.test(JSON.stringify(posted)));
});

// The rule, rather than its cases: what a report says of a run of the project that failed, of a refusal of the tools that
// run it, or of the runs of a batch, holds only words of a constant vocabulary (F.reportVocabulary: constant phrases, the
// Java classes, step kinds and JavaScript error types of the closed lists, a known SQLSTATE), and a numeric code of a
// database only when the engine gives the run's exception as a database driver's. Checked on texts made to imitate each
// item of the lists with a customer's data, in every field of a run's error and every shape of the tools' answers, and on
// the real answers of an engine, their attributes included.
test('a report of a failed run holds only words of a constant vocabulary, whatever the texts imitate', () => {
  const { F } = feedback({ settings: { mode: 'ask' } });
  const V = F.reportVocabulary();
  const strip = token => token.replace(/^[(]+/, '').replace(/[).,:;]+$/, '');
  const words = new Set();
  const constants = V.phrases.concat(['Batch call completed with errors.', 'Batch call completed with warnings.', 'requestable-execute', 'sql-select']);
  for (const phrase of constants) {
    for (const token of phrase.split(/\s+/)) {
      if (strip(token).length) {
        words.add(strip(token));
      }
    }
  }
  const classes = new Set(V.javaClasses);
  const steps = new Set(V.stepKinds);
  const types = new Set(V.jsErrorTypes);
  assert.ok(classes.size > 400 && steps.size > 90);
  assert.ok(!classes.has('java.lang.DupontException') && !steps.has('DupontToulouseStep'));
  const DATA = /Dupont|Toulouse|Martin|Lilas|Hunter|DUPON|PARIS|23DUP|310005|31000|Mairie|Suivi|Oréal|bloqu|dossier de/i;
  let reports = 0;
  const check = (report, where, databaseError) => {
    assert.ok(!DATA.test(report), where + ' => ' + report);
    assert.ok(!DATA.test(F.template(report, [], [])), where + ' => template ' + F.template(report, [], []));
    let rest = report.replace(/\bSQLSTATE ([0-9A-Z]{5})\b/g, (all, code) => {
      assert.ok(V.sqlState(code), where + ' => SQLSTATE ' + code);
      return 'SQLSTATE';
    });
    rest = rest.replace(/\b(?:ORA-\d{5}|SQL Server error \d{3,6}|error code -?\d{1,6})\b/g, code => {
      assert.ok(databaseError === true, where + ' => a numeric code without a driver exception: ' + code);
      return '';
    });
    for (const raw of rest.split(/\s+/)) {
      const token = strip(raw);
      if (!token.length || words.has(token) || classes.has(token) || steps.has(token) || types.has(token)) {
        continue;
      }
      assert.ok(/^[123]$/.test(token) && report.includes('Runs that answered an error: '), where + ' => "' + token + '" in: ' + report);
    }
    if (report.length) {
      reports++;
    }
  };

  // Texts made to imitate each item of the lists, a family or a phrase of our tools, with a customer's data.
  const forged = [
    'Wrapped fr.mairie.toulouse.dossier.Suivi$DossierDupontException: Client Dupont (js/a.js#1)',
    'java.lang.DupontException: Client Dupont',
    'com.twinsoft.convertigo.engine.DupontToulouseError: Lilas',
    'org.postgresql.util.DupontException: ERROR: Toulouse',
    'SQLSTATE DUPON SQLException Dupont',
    'État SQL : PARIS',
    'SQLState: 23DUP Client Dupont',
    'SQL error code: 310005',
    'java.sql.SQLException: Error Code: 310005 Dupont',
    'ORA-31000: Client Dupont',
    'Msg 310005, Level 16, Dupont',
    'ERROR 3100 (DUPON): Dupont',
    'Step Client (DupontToulouseStep) failed: Toulouse',
    'Step Mairie.sq:crm.st:Dupont (DupontStep) failed: Toulouse',
    'TypeError: Cannot read property "Dupont" from undefined',
    'Impossible de changer la propriété "Dupont" de undefined en "Toulouse"',
    'SyntaxError: Unexpected token: Dupont',
    'For input string: "Dupont"',
    'A Javascript error has occured: Error: Client Dupont (expression#1)',
    'There is no sequence named Dupont in project DossierDupont.',
    'Read timed out Dupont',
    'ERROR: duplicate key value violates unique constraint "uk". Key (nom)=(Dupont) already exists.',
    'Not applied: Jean Dupont Toulouse',
    'Runs that answered an error: dossier de Jean Dupont (Mairie.crm): Dupont',
    'Batch call stopped on error at dossier de Jean Dupont (sql-select): Toulouse',
    'Refused without running anything: Mairie.crm already failed in this conversation with this same SQL and these same values, on "Client "Dupont" bloqué", an error the database gives',
    'Refused without running anything: this same run of Mairie.crm, with the same code, already failed 2 times on this error: "A Javascript error has occured: Dupont"',
    'Client Jean Dupont bloqué, contacter Mme Martin',
    "L'Oréal Dupont 'Toulouse' (+310005 more in calls[].errors)"
  ];
  const attr = type => ({ project: 'Mairie', sequence: 'crm', type });
  const base = type => ({ code: '-1', message: 'An exception occured while executing step', details: '', engineMessage: '',
    exception: 'com.twinsoft.convertigo.engine.EngineException', failure: { step: 'Mairie.sq:crm.st:Script (SimpleStep)', cause: '' },
    stacktrace: 'com.twinsoft.convertigo.engine.EngineException: An exception occured while executing step', attr: attr(type) });
  const fields = [
    ['message', (e, v) => { e.message = v; }], ['details', (e, v) => { e.details = v; }], ['engineMessage', (e, v) => { e.engineMessage = v; }],
    ['exception', (e, v) => { e.exception = v; }], ['failure.step', (e, v) => { e.failure.step = v; }],
    ['failure.exception', (e, v) => { e.failure.exception = v; }], ['failure.cause', (e, v) => { e.failure.cause = v; }],
    ['stacktrace', (e, v) => { e.stacktrace += '\nCaused by: ' + v; }]
  ];
  const run = e => ({ result: { requestable: 'Mairie.crm', status: 'error', truncated: false, error: e } });
  const shapes = [
    ['requestable-execute', e => wrapResult(run(e))],
    ['requestable-execute', e => JSON.stringify(run(e))],
    ['requestable-execute', e => JSON.stringify(run(e)).slice(0, 160)],
    ['requestable-execute', e => JSON.stringify(run(e)).slice(0, 420)],
    ['requestable-execute', e => wrapResult({ status: 'error', error: e })],
    ['requestable-execute', e => wrapResult(e)],
    ['sql-select', e => wrapResult({ status: 'error', error: e })],
    ['sql-select', e => wrapResult(e)]
  ];
  for (const value of forged) {
    for (const [field, set] of fields) {
      for (const type of ['c8o', 'project']) {
        for (const [tool, shape] of shapes) {
          const error = base(type);
          set(error, value);
          check(F.errorMessage(shape(error), false, 'mcp__convertigo__' + tool), field + ' / ' + tool);
        }
      }
    }
    for (const tool of ['requestable-execute', 'sql-select']) {
      // the text of a failed call alone
      check(F.errorMessage(value, true, 'mcp__convertigo__' + tool), 'text / ' + tool);
    }
  }

  // Our tools that run the project: their phrases, with the agent's names and the project's texts in them, as the engine
  // answers what the MCP threw (its attributes name lib_ConvertigoMCP).
  // the phrases the MCP's own code writes, when a checkout of it is here (tests/helpers/mcp-phrases.cjs)
  const mcpWritten = cause => (MCP ? [
    ['requestable-execute', MCP.scriptRefusal(cause)],
    ['requestable-execute', MCP.sqlRefusal(cause)],
    ['requestable-execute', MCP.signInRefusal()],
    ['requestable-execute', MCP.beforeRefusal()],
    ['requestable-execute', MCP.beforeTriesRefusal()],
    ['sql-select', MCP.sqlSelectError(cause)],
    ['sql-select', MCP.sqlConnectError(cause, 'secret')],
    ['sql-select', MCP.sqlConnectError(cause, '')]
  ] : []);
  const ours = cause => mcpWritten(cause).concat([
    ['sql-select', 'sql-select: the database refused the statement: ' + cause + ' (nothing was changed; the connection is read-only).'],
    ['sql-select', 'sql-select: project DossierDupont is not loaded (project-list shows the loaded projects).'],
    ['sql-select', 'sql-select: connector Dupont is not an SQL connector of DossierDupont (its SQL connectors: Toulouse, Martin).'],
    ['sql-select', 'sql-select: connector is required: DossierDupont has several SQL connectors (Dupont, Toulouse).'],
    ['sql-select', 'sql-select: DossierDupont has no SQL connector.'],
    ['sql-select', 'sql-select: could not connect to the database of connector DossierDupont.Toulouse: ' + cause + '. Calling sql-select again gives the same error: read the data through one of its transactions with requestable-execute (DossierDupont.Toulouse.list), or fix the connection settings of the connector.'],
    ['sql-select', 'sql-select: could not connect to the database of connector DossierDupont.Toulouse: its password is empty on this Studio (' + cause + '). sql-select signs in with the connector\'s own user and password only.'],
    ['sql-select', 'sql-select: "DELETE" is not a read: this tool reads data only.'],
    ['sql-select', cause],
    ['requestable-execute', 'There is no project named DossierDupont in the workspace.'],
    ['requestable-execute', 'There is no connector named Toulouse in project DossierDupont. Its connectors: Dupont, Martin.'],
    ['requestable-execute', 'There is no transaction named Dupont in connector Toulouse of project DossierDupont. Its transactions: Martin.'],
    ['requestable-execute', 'There is no sequence named Dupont in project DossierDupont.'],
    ['requestable-execute', 'before[0] Mairie.login answered an error: ' + cause + '. Mairie.crm was not run.'],
    ['requestable-execute', 'before[1] Mairie.login failed: ' + cause + ' Mairie.crm was not run.'],
    ['requestable-execute', 'Mairie.init empties or drops tables that hold rows: dupont_clients, toulouse. On an app in use that deletes the user\'s data.'],
    ['requestable-execute', 'variables must be a JSON object: ' + cause],
    ['requestable-execute', 'Refused without running anything: Mairie.crm already failed in this conversation with this same SQL and these same values, on "' + cause + '", an error the database gives while it reads the statement: it fails again.'],
    ['requestable-execute', 'Refused without running anything: this same run of Mairie.crm, with the same code and the same values, already failed 2 times in this conversation on this error, with nothing written since: "' + cause + '". Running it again as it is gives that error.'],
    ['requestable-execute', 'Refused without running anything: before[0] Mairie.login already answered an error in this conversation with these same values. Mairie.crm was not run.'],
    ['requestable-execute', cause]
  ]);
  const own = message => ({ code: '-1', message, details: 'A Javascript error has occured: Error: ' + message + ' (js/util.js#1262)',
    exception: 'com.twinsoft.convertigo.engine.EngineException', attr: { project: 'lib_ConvertigoMCP', sequence: 'tools_x', type: 'c8o' } });
  for (const value of forged) {
    for (const [tool, message] of ours(value)) {
      const where = 'ours / ' + tool + ': ' + message.slice(0, 60);
      check(F.errorMessage(wrapResult(own(message)), false, 'mcp__convertigo__' + tool), where);
      check(F.errorMessage(wrapResult({ status: 'error', error: own(message) }), false, 'mcp__convertigo__' + tool), where);
      check(F.errorMessage(message, true, 'mcp__convertigo__' + tool), where + ' (text)');
      // a batch stopped on that call, with an id the agent chose, its runs that answered an error and its changes not applied
      for (const id of ['dossier de Jean Dupont', 'call_2', 'Dupont: Toulouse']) {
        const stopped = 'Batch call stopped on error at ' + id + ' (' + tool + '): ' + message.split('\n')[0] + '.';
        check(F.errorMessage(wrapResult({ status: 'failed', message: stopped }), false, 'mcp__convertigo__batch-call'), 'batch / ' + where);
        const partial = 'Batch call completed with errors. Runs that answered an error: ' + id + ' (Mairie.crm): ' + value + '; b (Mairie.list): '
          + value + ' Not applied: ' + id + ': ' + value + '; c: Toulouse.';
        check(F.errorMessage(wrapResult({ status: 'partial', message: partial, calls: [{ callId: 'b', status: 'failed', errors: [{ code: 'run_failed', message: value }] }] }),
          false, 'mcp__convertigo__batch-call'), 'batch partial / ' + where);
      }
    }
  }

  // A numeric code is said only when the engine gives the exception of a database driver.
  const driver = { code: '-1', message: 'ORA-00001: unique constraint (DUPONT.UK) violated', exception: 'java.sql.SQLIntegrityConstraintViolationException', attr: attr('c8o') };
  const withCode = F.errorMessage(wrapResult(run(driver)), false, 'mcp__convertigo__requestable-execute');
  assert.equal(withCode, RUN + 'database error java.sql.SQLIntegrityConstraintViolationException ORA-00001: duplicate key.');
  check(withCode, 'driver', true);
  const forgedCode = { code: '-1', message: 'ORA-31000: Client Dupont', exception: 'fr.mairie.DupontException', attr: attr('project') };
  assert.equal(F.errorMessage(wrapResult(run(forgedCode)), false, 'mcp__convertigo__requestable-execute'), RUN + 'database error (a class of the project).');

  // The real answers of a French 8.5 engine and the forms of the second trial, with the attributes the engine gives them.
  const real = Object.values(R1222.errors).concat(Object.values(TRIAL_2).map(([error]) => error));
  for (const error of real) {
    const withAttr = Object.assign({ attr: attr('c8o') }, error);
    check(F.errorMessage(wrapResult(run(withAttr)), false, 'mcp__convertigo__requestable-execute'), 'real: ' + error.message.slice(0, 60));
  }
  check(F.errorMessage(wrapResult(R1222.batchRunPayload), false, 'mcp__convertigo__batch-call'), 'real batch');
  const refusal = F.errorMessage(wrapResult(own(R1222.refusal)), false, 'mcp__convertigo__requestable-execute');
  assert.equal(refusal, 'Refused without running anything: the same run, with the same code and values, already failed in this conversation.');
  check(refusal, 'real refusal');
  assert.ok(reports > 8000, String(reports));

  // A run of the project kept deeper in an answer (a call of a batch, the proof of crud-proof, seed-proof or upsert-crud,
  // a step of browser-verify, the check of business-sequence-create): only the first level of the answer, or of its
  // "result" envelope, is ever read, whether the call is marked failed or not, wrapped in an MCP result marked isError or
  // not, whole or cut. What a report says is then the tool's own first-level message, in the vocabulary of the reports or
  // of that message, and never a word of the run.
  const listed = ' Runs that answered an error: b (Mairie.crm): ';
  const nested = (v, e) => [
    ['batch-call', 'Batch call completed with errors.', { status: 'partial', message: 'Batch call completed with errors.' + listed + v + '.',
      calls: [{ index: 0, callId: 'b', tool: 'requestable-execute', status: 'failed', phase: 'requestable_run', errors: [{ code: 'run_failed', message: 'Mairie.crm: ' + v }], result: run(e) }] }],
    ['batch-call', 'Batch call completed with errors.', { status: 'partial', message: 'Batch call completed with errors.' + listed + v + '.',
      calls: [{ callId: 'b', status: 'failed', errors: [{ code: 'run_failed', message: v }], payload: run(e).result }] }],
    ['batch-call', 'Batch call stopped on error at a call (databaseobject-tree-apply): Unknown property foo.', { status: 'failed',
      message: 'Batch call stopped on error at c (databaseobject-tree-apply): Unknown property foo.' + listed + v + '.',
      calls: [{ callId: 'b', status: 'failed', errors: [{ code: 'run_failed', message: v }, { message: v, details: v }] }] }],
    ['crud-proof', 'The proof of the CRUD rail failed.', { status: 'partial', project: 'Mairie', message: 'The proof of the CRUD rail failed.',
      checks: [{ name: 'crud-list', ok: false, message: v }], requestables: [{ requestable: 'Mairie.crm', status: 'error', ok: false, message: v, error: e }] }],
    ['seed-proof', '', { status: 'ok', verdict: 'failed', reasons: ['Run 1 answered an error: ' + v + '. The seed fails.'],
      runs: [{ run: 1, status: 'error', error: v, result: run(e) }] }],
    ['upsert-crud', 'upsert-crud: the rail was created; its proof failed.', { status: 'error', message: 'upsert-crud: the rail was created; its proof failed.',
      proof: { status: 'partial', requestables: [{ requestable: 'Mairie.crm', status: 'error', message: v }], result: run(e) } }],
    ['browser-verify', 'The verification found problems.', { status: 'failed', message: 'The verification found problems.', summary: 'The page shows ' + v,
      steps: [{ name: 'open', status: 'failed', error: { message: v } }], runs: [run(e)] }],
    ['browser-verify', 'signInAs failed (refused): the message of the sign-in is not sent.',
      { status: 'error', error: { code: '-1', message: 'signInAs Dupont failed (refused): ' + v, attr: { project: 'lib_ConvertigoMCP', type: 'c8o' } } }],
    ['business-sequence-create', 'business-sequence-create: the check of the new sequence failed.', { status: 'error',
      message: 'business-sequence-create: the check of the new sequence failed.', check: run(e), created: [{ qname: 'Mairie.sq:crm', error: { message: v } }] }]
  ];
  const ownWords = new Set();
  for (const [, message] of nested('x', base('c8o'))) {
    for (const token of message.split(/\s+/)) {
      ownWords.add(strip(token));
    }
  }
  let deep = 0;
  for (const value of forged) {
    for (const type of ['c8o', 'project']) {
      const error = base(type);
      error.message = value;
      error.details = value;
      for (const [tool, , answer] of nested(value, error)) {
        const bare = JSON.stringify(answer);
        const forms = [
          ['bare', bare],
          ['MCP result', JSON.stringify({ content: [{ type: 'text', text: bare }], isError: false })],
          ['MCP result isError', JSON.stringify({ content: [{ type: 'text', text: bare }], isError: true })]
        ];
        for (const [form, preview] of forms) {
          for (const at of [0, 150, 420]) {
            for (const failed of [false, true]) {
              const where = tool + ' / ' + form + (at ? ' cut ' + at : '') + (failed ? ' / failed' : '');
              const report = F.errorMessage(at ? preview.slice(0, at) : preview, failed, 'mcp__convertigo__' + tool);
              assert.ok(!DATA.test(report) && !DATA.test(F.template(report, [], [])), where + ' => ' + report);
              for (const raw of report.replace(/\bSQLSTATE [0-9A-Z]{5}\b/g, '').split(/\s+/)) {
                const token = strip(raw);
                assert.ok(!token.length || words.has(token) || ownWords.has(token) || classes.has(token) || steps.has(token) || types.has(token)
                  || /^[123]$/.test(token), where + ' => "' + token + '" in: ' + report);
              }
              deep++;
            }
          }
        }
      }
    }
  }
  assert.ok(deep >= 9000, String(deep));
});

test('the refusals and errors lib_ConvertigoMCP writes, made by its own code, are said with their constant sentences', t => {
  if (!MCP) {
    t.skip('no checkout of c8oprj-lib-c8o-mcp with these scripts here: set CONVERTIGO_MCP_DIR');
    return;
  }
  const { F } = feedback({ settings: { mode: 'ask' } });
  const DATA = /Dupont|Toulouse|Mairie|bloqu|listDupont/;
  const thrown = message => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ code: '-1', message,
    details: 'A Javascript error has occured: Error: ' + message + ' (js/util.js#1264)', exception: 'com.twinsoft.convertigo.engine.EngineException',
    attr: { project: 'lib_ConvertigoMCP', sequence: 'tools_requestable_execute', type: 'c8o' } }) }], isError: true });
  const said = (message, tool) => {
    const reports = [
      F.errorMessage(thrown(message), false, 'mcp__convertigo__' + tool),
      F.errorMessage(thrown(message), true, 'mcp__convertigo__' + tool),
      F.errorMessage(JSON.stringify({ status: 'failed', message: 'Batch call stopped on error at a (' + tool + '): ' + message + '.',
        calls: [{ index: 0, callId: 'a', tool, status: 'failed' }] }), false, 'mcp__convertigo__batch-call')
        .replace(/^Batch call stopped on error at a call \([a-z-]+\): /, '')
    ];
    for (const report of reports) {
      assert.ok(!DATA.test(report) && !DATA.test(F.template(report, [], [])), tool + ' => ' + report);
    }
    return reports;
  };
  // the refusals to run again a run that failed (js/util.js, js/before_guard.js), "Refused once," or not: no run's error
  const cause = 'Step Mairie.sq:crm.st:Script (SimpleStep) failed: SyntaxError: missing ; before statement Client Dupont bloqué';
  const refused = {
    [MCP.scriptRefusal(cause)]: 'the same run, with the same code and values, already failed in this conversation.',
    [MCP.sqlRefusal(cause)]: 'the same SQL with the same values already failed in this conversation.',
    [MCP.signInRefusal()]: 'a sign-in with these values already answered an error in this conversation.',
    [MCP.beforeRefusal()]: 'a sign-in with these values already answered an error in this conversation.',
    [MCP.beforeTriesRefusal()]: 'a sign-in already answered an error several times in this conversation with different values.'
  };
  for (const [message, sentence] of Object.entries(refused)) {
    assert.match(message, /^Refused(?: once,)? without running anything: /);
    for (const report of said(message, 'requestable-execute')) {
      assert.equal(report, 'Refused without running anything: ' + sentence, message.slice(0, 80));
    }
  }
  // the database's error sql-select relays: its family, never its text
  const families = [
    ['unexpected token: FORM required: FROM', 'SQL syntax error'],
    ['unexpected end of statement', 'incomplete statement'],
    ['expression not in aggregate or GROUP BY columns: PUBLIC.CLIENTS.NOM in statement [select nom, count(*) from clients]', 'column not in GROUP BY'],
    ['data exception: invalid character value for cast', 'value cannot be converted'],
    ['incompatible data types in combination', 'incompatible types in comparison'],
    ['ERROR: syntax error at or near "form"', 'SQL syntax error'],
    ['ERROR: syntax error at end of input', 'incomplete statement'],
    ['ERROR: column "clients.nom" must appear in the GROUP BY clause or be used in an aggregate function', 'column not in GROUP BY'],
    ['ERROR: invalid input syntax for type integer: "Dupont"', 'value cannot be converted'],
    ['ERROR: operator does not exist: integer = character varying', 'incompatible types in comparison'],
    ['Client Dupont bloqué, contacter Mme Martin', '']
  ];
  for (const [dbError, family] of families) {
    const message = MCP.sqlSelectError('java.sql.SQLSyntaxErrorException: ' + dbError);
    const expected = 'database error' + (family ? ': ' + family : '') + '.';
    const [first, second, batched] = said(message, 'sql-select');
    assert.equal(first, 'Query of the project failed: ' + expected, dbError);
    assert.equal(second, first);
    assert.equal(batched, expected, dbError);
    // the same error of a transaction run by requestable-execute says the same family
    const run = F.errorMessage(JSON.stringify({ result: { requestable: 'Mairie.crm', status: 'error', error: { code: '-1', message: dbError,
      exception: 'java.sql.SQLSyntaxErrorException', attr: { project: 'Mairie', type: 'project' } } } }), false, 'mcp__convertigo__requestable-execute');
    if (family) {
      assert.match(run, new RegExp(': ' + family + '\\.$'), dbError + ' => ' + run);
    }
  }
  for (const password of ['secret', '']) {
    const [report] = said(MCP.sqlConnectError('java.sql.SQLException: Client Dupont refused', password), 'sql-select');
    assert.match(report, /^sql-select: could not connect to the database of the connector/);
  }
  // a batch's stop is read with the tools of the MCP: every one of them is in the closed list
  const known = new Set(F.reportVocabulary().tools);
  assert.deepEqual(MCP.tools.filter(tool => !known.has(tool)), []);
});
