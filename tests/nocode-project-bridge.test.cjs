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

test('the lines are confirmed where the Bridge accepted the send, and nowhere else', () => {
  const send = client.slice(client.indexOf('C8O.assistantAgentBridge.sendMessage = function'), client.indexOf('// Every event of a turn, read from runs/'));
  assert.equal((send.match(/confirmNoCodeProjectLines\(options\);/g) || []).length, 2);
  assert.match(send, /prewarmNoCodeConversation\(options, provider\);\n\s+\}\n\s+confirmNoCodeProjectLines\(options\);\n\n\s+return \{\n\s+ok: true,/, 'after the Bridge started the turn');
  assert.match(send, /appendProgress\(state, lang\(state\)\.bridgeStateRecover\);[\s\S]{0,160}confirmNoCodeProjectLines\(options\);\n\s+return \{\n\s+ok: true,/, 'a recoverable Bridge error: the turn goes on');
  const failure = send.slice(send.indexOf('state.status = "failed";'));
  assert.equal(failure.includes('confirmNoCodeProjectLines'), false, 'a failed send keeps them');
});

test('a prompt the engine answered with its error document (no ok) is a failed send: the lines of the clicks stay (bench 11/12)', () => {
  const box = { Packages: {}, java: {} };
  vm.runInNewContext(backendParts(['trim', 'promptAnswer']) + '\nthis.promptAnswer = promptAnswer;', box);
  const failed = box.promptAnswer({ error: { code: '-1', message: 'vibePrompt failed', details: '', attr: { project: 'lib_ConvertigoAgentBridge' } } });
  assert.deepEqual(plain(failed), { ok: false, status: 'failed', error: 'vibePrompt failed' });
  assert.equal(box.promptAnswer({ document: { error: { code: '-1', message: '' } } }).ok, false, 'the document form, without a message');
  assert.equal(/timeout|timed out/i.test(box.promptAnswer({ document: { error: { code: '-1' } } }).error), false, 'never taken as a recoverable timeout');
  for (const kept of [{ ok: true, cursor: 3 }, { ok: false, status: 'busy' }, { status: 'queued', cursor: 2 }, { ok: false, error: 'refused' }]) {
    assert.deepEqual(plain(box.promptAnswer(kept)), kept, JSON.stringify(kept));
  }
  const submit = client.slice(client.indexOf('function submitTigoPrompt('), client.indexOf('C8O.assistantAgentBridge.resources = function'));
  assert.equal((submit.match(/promptAnswer\(bridgeCall\(state, sequence, /g) || []).length, 2, 'both prompts of a send');
});
