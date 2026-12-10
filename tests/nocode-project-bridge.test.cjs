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
  assert.match(client, /rememberNextSteps\(state, event, data, type, preview\);\n\s+rememberProjectCalls\(state, event, data, type, preview\);/);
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
  assert.match(client, /options = withNoCodeServerSettings\(options\);\n\s+declareNoCodeProjectMode\(options, normalizeThreadId\(options\.threadid\)\);\n\s+return timedCall\("conversation"/, 'AgentCreateConversation');
  assert.match(client, /options = withNoCodeServerSettings\(options\);\n\s+declareNoCodeProjectMode\(options, normalizeThreadId\(options\.threadid\)\);\n\s+var question = enrichNoCodePrompt\(/, 'AgentSendMessage, before the prompt');
});

test('the lines of the list go in the No Code context of the turn, before the language line, taken under the lock', () => {
  assert.match(client, /var projectLines = noCodeProjectContext\(currentFormId\);\n\s+if \(projectLines\.length\) \{\n\s+lines\.push\(projectLines\);\n\s+\}\n\s+if \(language\.length\) \{/);
  const context = client.slice(client.indexOf('function noCodeProjectContext('), client.indexOf('function noCodeProjectContext(') + 900);
  assert.ok(context.includes('return pm.contextLines(project, pm.takePending(project));'));
});
