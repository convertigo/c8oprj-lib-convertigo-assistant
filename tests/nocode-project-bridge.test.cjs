// Tigo No Code in project-manager mode, stage 1: the Bridge client side (js/agent_bridge_client.js). The project tools
// read from the events of a turn, applied once to the user's list; the declaration of the mode for the Convertigo MCP;
// the lines of the list in the No Code context of a turn. The list itself: tests/nocode-project.test.cjs.
// node --test tests/nocode-project-bridge.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { read, backendParts } = require('./helpers/assistant-source.cjs');

const client = read('js/agent_bridge_client.js');
const plain = value => JSON.parse(JSON.stringify(value));

function answerReader() {
  const box = { Packages: {}, java: {} };
  vm.runInNewContext(backendParts(['trim', 'projectAnswer']) + '\nthis.projectAnswer = projectAnswer;', box);
  return box.projectAnswer;
}

test('the answer of a project tool is found wherever the runtime puts it, a cut answer up to its next', () => {
  const projectAnswer = answerReader();
  const decision = { status: 'ok', id: 'd4m1q', question: 'Q ?', options: [{ label: 'A' }, { label: 'B' }], next: 'End the turn.' };
  // Vibe: the ACP update carries the content as text
  assert.deepEqual(plain(projectAnswer({ rawOutput: { content: [{ type: 'text', text: JSON.stringify(decision) }] } }, 0)), decision);
  // Codex: the item result
  assert.deepEqual(plain(projectAnswer({ result: { structuredContent: decision } }, 0)), decision);
  // Claude Code: a text cut at 1,800 characters, inside the next the MCP writes last
  const cut = JSON.stringify(decision).slice(0, -6);
  assert.deepEqual(plain(projectAnswer(cut, 0)), { status: 'ok', id: 'd4m1q', question: 'Q ?', options: [{ label: 'A' }, { label: 'B' }] });
  assert.equal(projectAnswer('not json', 0), null);
  assert.equal(projectAnswer({ content: [{ type: 'text', text: '{"status":"ok","id":"d1"' }] }, 0), null, 'cut before its next: nothing');
});

test('the calls are read after next-steps, applied once to the list of the open application, and given to the page', () => {
  assert.match(client, /markNoCodeTurnWrite\(state, event, data, type\);\n\s+rememberProjectCalls\(state, event, data, type, preview\);/);
  assert.match(client, /nextSteps: turnNextSteps\(state\),\n\s+\/\/ The calls of the project-manager tools of this turn \(No Code\): the cards under the answer\.\n\s+projectCalls: turnProjectCalls\(state\),/);
  assert.match(client, /state\.nextSteps = null;\n\s+state\.nextStepsPending = null;\n\s+state\.projectCalls = null;/, 'a message drops them');
  const remember = client.slice(client.indexOf('function rememberProjectCalls('), client.indexOf('function turnProjectCalls('));
  assert.ok(remember.includes('normalizeSkillProfile(state) !== "nocode" || isLocalStudio()'), 'No Code only');
  assert.ok(remember.includes('isSuccessfulToolStatus('), 'a failed call shows nothing');
  assert.ok(remember.includes('pm.applyCall(project, { tool: tool, callId: callId, runId: runid, conversationId: trim(state.threadid), answer: answer })'));
  assert.ok(remember.includes('.update(formId, function (project) {'), 'under the lock of the list');
  assert.match(client, /function projectFormId\(state\) \{[\s\S]*?return \/\^\[0-9\]\{1,20\}\$\/\.test\(id\) \? id : "";/, 'a digits-only application id');
});

test('the mode is declared for the MCP at the opening of the panel and at each message, under the user and the conversation', () => {
  const declare = client.slice(client.indexOf('function declareNoCodeProjectMode('), client.indexOf('function noCodeProjectContext('));
  assert.ok(client.includes('var PANEL_FEATURES_KEY = "lib_ConvertigoAssistant.panelFeatures";'));
  assert.ok(declare.includes('if (isLocalStudio() || normalizeSkillProfile(options) !== "nocode") {'), 'No Code only');
  assert.ok(declare.includes('var user = trim(callerUserId(""));'), 'the user of the session');
  assert.ok(declare.includes('JSON.stringify({ features: ["pm"], at: Number(java.lang.System.currentTimeMillis()) })'));
  assert.ok(declare.includes('store.put("user:" + normalizeUserKey(user), value);'), 'the key the MCP reads (C8O.reporting.feedbackUserKey)');
  assert.ok(declare.includes('store.put("conversation:" + id, value);'));
  assert.ok(declare.includes('new java.util.concurrent.ConcurrentHashMap()'));
  assert.match(client, /function createConversationSteps\(options\) \{\n\s+declareNoCodeProjectMode\(options, normalizeThreadId\(options\.threadid\)\);/, 'AgentCreateConversation');
  assert.match(client, /options = withNoCodeServerSettings\(options\);\n\s+declareNoCodeProjectMode\(options, normalizeThreadId\(options\.threadid\)\);\n\s+var question = enrichNoCodePrompt\(/, 'AgentSendMessage, before the prompt');
});

test('the lines of the list go in the No Code context of the turn, before the language line, taken under the lock', () => {
  assert.match(client, /var projectLines = noCodeProjectContext\(currentFormId, options\);\n\s+if \(projectLines\.length\) \{\n\s+lines\.push\(projectLines\);\n\s+\}\n\s+if \(language\.length\) \{/);
});

test('a send builds its prompt twice: both carry the line of a click; it leaves the list only once the Bridge accepted the send', () => {
  const pmBox = {};
  vm.runInNewContext(read('js/nocode_project.js'), pmBox);
  const real = pmBox.C8O.nocodeProject;
  const project = real.empty('4521', Date.now());
  real.applyCall(project, { tool: 'nocode-decision-ask', callId: 'c1', runId: 'r1', answer: { status: 'ok', id: 'd8sfie', question: 'Liste ?',
    options: [{ label: 'Dans la liste fixe', recommended: true }, { label: 'Texte libre' }] } });
  const click = real.click(project, { action: 'decide', decisionId: 'd8sfie', option: '1' });
  let writes = 0;
  const box = {
    Engine: { isStudioMode: () => false, isDesktopStudio: () => false },
    C8O: { assistantAgentBridge: { noCodeProjectHost: () => ({}) } },
    log: { warn() {} },
    projectModule: () => ({
      engine: () => ({ update: (id, fn) => { writes++; return fn(project); }, read: () => project }),
      pendingLines: p => real.pendingLines(p),
      confirmDelivered: (p, cards, lines) => real.confirmDelivered(p, cards, lines),
      contextLines: (p, lines) => real.contextLines(p, lines)
    })
  };
  vm.runInNewContext(backendParts(['trim', 'noCodeProjectContext', 'confirmNoCodeProjectLines']) +
    '\nthis.context = noCodeProjectContext; this.confirm = confirmNoCodeProjectLines;', box);
  // a send that fails: two builds, no confirmation
  const failed = {};
  assert.ok(box.context('4521', failed).includes(click.line));
  assert.ok(box.context('4521', failed).includes(click.line), 'the build that is sent');
  assert.equal(writes, 0, 'building writes nothing');
  // the next send carries it and is accepted
  const next = {};
  assert.ok(box.context('4521', next).includes(click.line), 'kept for the next send');
  box.confirm(next);
  assert.equal(writes, 1);
  assert.equal(box.context('4521', {}).includes(click.line), false, 'never twice');
});

test('project mode: a turn whose list cannot be read still says the mode is on (real-model trial 11/12)', () => {
  const pmBox = {};
  vm.runInNewContext(read('js/nocode_project.js'), pmBox);
  const real = pmBox.C8O.nocodeProject;
  const box = {
    Engine: { isStudioMode: () => false, isDesktopStudio: () => false },
    C8O: { assistantAgentBridge: { noCodeProjectHost: () => ({}) } },
    log: { warn() {} },
    projectModule: () => ({
      MODE_LINE: real.MODE_LINE,
      engine: () => ({ read: () => { throw new Error('unreadable'); } }),
      pendingLines: p => real.pendingLines(p),
      contextLines: (p, lines) => real.contextLines(p, lines)
    })
  };
  vm.runInNewContext(backendParts(['trim', 'noCodeProjectContext']) + '\nthis.context = noCodeProjectContext;', box);
  assert.equal(box.context('4521', {}), real.MODE_LINE);
  assert.equal(box.context('not-an-id', {}), '', 'no application open: no project mode');
});

test('the lines are confirmed where the Bridge accepted the send, and nowhere else', () => {
  const send = client.slice(client.indexOf('C8O.assistantAgentBridge.sendMessage = function'), client.indexOf('// Every event of a turn, read from runs/'));
  assert.equal((send.match(/confirmNoCodeProjectLines\(options\);/g) || []).length, 2);
  assert.match(send, /prewarmNoCodeConversation\(options, provider\);\n\s+\}\n\s+confirmNoCodeProjectLines\(options\);\n\n\s+return \{\n\s+ok: true,/, 'after the Bridge started the turn');
  assert.match(send, /appendProgress\(state, lang\(state\)\.bridgeStateRecover\);[\s\S]{0,160}confirmNoCodeProjectLines\(options\);\n\s+return \{\n\s+ok: true,/, 'a recoverable Bridge error: the turn goes on');
  const failure = send.slice(send.indexOf('state.status = "failed";'));
  assert.equal(failure.includes('confirmNoCodeProjectLines'), false, 'a failed send keeps them');
});

// The lock of the go (contract 3.7): the real host of the Assistant writes and takes away the passes in the server
// store the MCP reads, one per user and application, the user being the one of the session.
function hostFor(user, server) {
  const { ts } = require('./helpers/assistant-source.cjs');
  const ast = ts.createSourceFile('bridge.js', client, ts.ScriptTarget.Latest, true);
  let hostSource;
  (function visit(node) {
    if (ts.isBinaryExpression(node) && node.left.getText(ast) === 'C8O.assistantAgentBridge.noCodeProjectHost') hostSource = node.right.getText(ast);
    ts.forEachChild(node, visit);
  })(ast);
  class ConcurrentHashMap extends Map { put(k, v) { this.set(String(k), v); return null; } get(k) { return super.has(String(k)) ? super.get(String(k)) : null; } remove(k) { return this.delete(String(k)); } }
  const box = {
    C8O: { assistantAgentBridge: {} }, Date, JSON,
    java: { util: { concurrent: { ConcurrentHashMap } } },
    trim: v => String(v ?? '').trim(), callerUserId: () => user, normalizeUserKey: u => String(u).replace(/[^a-z0-9.-]/gi, '_'),
    isLocalStudio: () => false, bridgeCallerRefusal: () => null, noCodeAgentRefusal: () => null, noCodeServerSettingsWriteRefusal: () => null,
    sharedStorage: () => server, projectModule: () => ({ PUBLISH_PASSES_KEY: 'lib_ConvertigoMCP.publishPasses' })
  };
  vm.runInNewContext(backendParts(['publishPassStore']) + '\nC8O.assistantAgentBridge.noCodeProjectHost = ' + hostSource + ';', box);
  return box.C8O.assistantAgentBridge.noCodeProjectHost();
}

test('the go writes its pass in the server store the MCP reads, under the session user only; not now and a new card take it away', () => {
  const server = { values: new Map(), get(k) { return this.values.has(k) ? this.values.get(k) : null; }, set(k, v) { this.values.set(k, v); } };
  const alice = hostFor('pm-alice@test.local', server);
  const bob = hostFor('pm-bob@test.local', server);
  assert.equal(alice.userKey(), 'pm-alice_test.local');
  const pass = { user: 'pm-alice_test.local', formId: '4521', rev: '45-abc', goId: 'p3n7d', at: 1, accessKey: 'k1' };
  alice.writePublishPass(pass);
  const store = server.get('lib_ConvertigoMCP.publishPasses');
  assert.equal(typeof store.put, 'function', 'a map the MCP reads with get');
  assert.deepEqual(JSON.parse(store.get('pm-alice_test.local|4521')), pass);
  // bob cannot write alice's pass, and takes away only his own
  assert.throws(() => bob.writePublishPass(pass), /go_not_saved/);
  assert.throws(() => alice.writePublishPass(Object.assign({}, pass, { formId: '../1' })), /go_not_saved/);
  bob.dropPublishPass('4521');
  assert.notEqual(store.get('pm-alice_test.local|4521'), null, 'alice keeps hers');
  alice.dropPublishPass('4521');
  assert.equal(store.get('pm-alice_test.local|4521'), null);
  // no store: the go is not saved, so nothing can publish
  assert.throws(() => hostFor('pm-alice@test.local', null).writePublishPass(pass), /go_not_saved/);
  // the turn: a new go card or the card of a refusal takes the pass away; a refused publication is read
  const remember = client.slice(client.indexOf('function rememberProjectCalls('), client.indexOf('function turnProjectCalls('));
  assert.ok(remember.includes('if (applied && applied.applied && (applied.kind === "publish" || trim(applied.card).length)) {\n        host.dropPublishPass(formId);'));
  assert.ok(remember.includes('var refused = kind === "published" && answer ? pm.publishRefusal(answer) : null;'));
  assert.ok(client.includes('value.status === "ok" || value.status === "error" || value.status === "refused"'));
  const refused = { status: 'refused', published: false, error: { code: 'go_required', reason: 'expired', message: 'go_required: ...' }, card: { status: 'ok', id: 'p5f2a9' } };
  assert.deepEqual(plain(answerReader()({ rawOutput: { content: [{ type: 'text', text: JSON.stringify(refused) }] } }, 0)), refused);
});

test('a publication refused by the lock of the go is read even when the runtime marks its call failed (Vibe, bench pmgo 11/12)', () => {
  const pmBox = {};
  vm.runInNewContext(read('js/nocode_project.js'), pmBox);
  const real = pmBox.C8O.nocodeProject;
  const project = real.empty('4521', Date.now());
  const dropped = [];
  const box = {
    C8O: { assistantAgentBridge: { noCodeProjectHost: () => ({ dropPublishPass: id => dropped.push(id) }) } },
    log: { warn() {} }, JSON,
    normalizeSkillProfile: () => 'nocode', isLocalStudio: () => false, projectFormId: () => '4521',
    toolNameFromData: d => String(d.toolName || ''), eventToolTitle: () => '',
    projectModule: () => ({
      toolKind: n => real.toolKind(n), publishRefusal: a => real.publishRefusal(a),
      engine: () => ({ update: (id, fn) => fn(project) }),
      applyCall: (p, call) => real.applyCall(p, call)
    })
  };
  vm.runInNewContext(backendParts(['trim', 'projectAnswer', 'toolCallId', 'isSuccessfulToolStatus', 'eventToolStatus', 'rememberProjectCalls', 'turnProjectCalls']) +
    '\nthis.remember = rememberProjectCalls; this.turnCalls = turnProjectCalls;', box);
  const state = { runid: 'run-7', threadid: 'agent-1', skillProfile: 'nocode', toolCalls: {} };
  const refusal = { status: 'refused', published: false, error: { code: 'go_required', reason: 'no_pass', message: 'go_required: no go.' },
    card: { status: 'ok', id: 'pzjuyc', rev: '1-a248', version: '1', access: { status: 'computed', firstPublication: true, losingCount: 0, reach: { users: 0, groups: 0 } },
      validation: { errorCount: 0, warningCount: 0 }, next: 'Go card shown by the panel.' } };
  // what Vibe writes: the call failed, its detail the MCP result whose text is the refusal (keys in any order)
  const sorted = JSON.stringify(Object.fromEntries(Object.entries(refusal).sort()));
  box.remember(state, {}, { toolCallId: 'call-1', toolName: 'mcp_Convertigo.nocode_form_publish', status: 'failed',
    detail: { type: 'success', content: [{ type: 'text', text: sorted }] } }, 'tool/update', '');
  const view = real.view(project);
  assert.equal(view.open.publish && view.open.publish.id, 'pzjuyc', 'the card of the refusal is open');
  assert.deepEqual(plain(view.open.publish.notice), { code: 'go_required', reason: 'no_pass' });
  assert.deepEqual(dropped, ['4521'], 'a new card takes away any pass');
  assert.equal(box.turnCalls(state).length, 1, 'the page gets the call, for the accounts of the card');
  // a failed call of another kind, or a failed publication without a refusal, changes nothing
  box.remember(state, {}, { toolCallId: 'call-2', toolName: 'mcp_Convertigo.nocode_decision_ask', status: 'failed',
    detail: { type: 'success', content: [{ type: 'text', text: JSON.stringify({ status: 'ok', id: 'd1aaaa', question: 'Q ?', options: [{ label: 'A' }, { label: 'B' }] }) }] } }, 'tool/update', '');
  box.remember(state, {}, { toolCallId: 'call-3', toolName: 'mcp_Convertigo.nocode_form_publish', status: 'failed', detail: 'Tool failed: timeout' }, 'tool/update', '');
  assert.equal(real.view(project).open.decisions.length, 0);
  assert.equal(box.turnCalls(state).length, 1);
});

test('the click sequence answers only an authenticated session of the user: a bearer token alone (no session user) is refused', () => {
  const { ts } = require('./helpers/assistant-source.cjs');
  const ast = ts.createSourceFile('bridge.js', client, ts.ScriptTarget.Latest, true);
  let hostSource;
  (function visit(node) {
    if (ts.isBinaryExpression(node) && node.left.getText(ast) === 'C8O.assistantAgentBridge.noCodeProjectHost') hostSource = node.right.getText(ast);
    ts.forEachChild(node, visit);
  })(ast);
  const hostWith = (sessionUser, headers = {}) => {
    const box = {
      C8O: { assistantAgentBridge: {} }, Date, JSON, Packages: { com: { twinsoft: { convertigo: { engine: { AuthenticatedSessionManager: { Role: { WEB_ADMIN: 'WEB_ADMIN' } } } } } } },
      Engine: { authenticatedSessionManager: { hasRole: () => false } },
      // what the engine gives a sequence: the session's user, whatever Authorization header the request carries
      context: { httpSession: {}, getAuthenticatedUser: () => sessionUser, httpServletRequest: { getHeader: n => headers[n] || null } },
      trim: v => String(v ?? '').trim(), normalizeUserKey: u => String(u).replace(/[^a-z0-9.-]/gi, '_'),
      isLocalStudio: () => false, noCodeAgentRefusal: () => null, noCodeServerSettingsWriteRefusal: () => null,
      sharedStorage: () => null, projectModule: () => ({ PUBLISH_PASSES_KEY: 'lib_ConvertigoMCP.publishPasses' })
    };
    vm.runInNewContext(backendParts(['requireBridgeCaller', 'bridgeCallerRefusal', 'callerUserId', 'publishPassStore']) +
      '\nC8O.assistantAgentBridge.noCodeProjectHost = ' + hostSource + ';', box);
    return box.C8O.assistantAgentBridge.noCodeProjectHost();
  };
  const tokenOnly = hostWith(null, { Authorization: 'Bearer c8o-nocode-token-of-the-conversation' });
  const refusal = tokenOnly.callerRefusal();
  assert.equal(refusal && refusal.error.code, 'authentication_required');
  assert.equal(tokenOnly.userKey(), '', 'no user: no key, no folder, no pass');
  assert.equal(hostWith('pm-alice@test.local').callerRefusal(), null);
  assert.equal(hostWith('pm-alice@test.local').userKey(), 'pm-alice_test.local', 'the key comes from the session, never from the page');
  assert.match(read('_c8oProject/sequences/AgentProjectAction.yaml'), /authenticatedContextRequired: true/);
});
