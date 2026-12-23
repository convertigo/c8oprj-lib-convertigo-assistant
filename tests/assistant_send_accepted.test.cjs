// A send is accepted only when the Agent Bridge answers ok: true to its start and its prompt (common bench 11/12). A Bridge
// sequence that throws answers the engine's error document, without ok: the send took it as accepted, answered
// "queued", and set the turn's cursor to 0, so the panel read the events of the session from its start as the answer
// of the turn (an old answer, "3 messages · 5 calls"). Any answer that is not ok: true (an error document, nothing,
// an unexpected shape) is now a refusal like {ok: false}: the send fails, as for a refused prompt.
// node --test tests/assistant_send_accepted.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, backendParts } = require('./helpers/assistant-source.cjs');

const ast = ts.createSourceFile('bridge.js', read('js/agent_bridge_client.js'), ts.ScriptTarget.Latest, true);
let send;
(function visit(node) {
  if (ts.isBinaryExpression(node) && node.left.getText(ast) === 'C8O.assistantAgentBridge.sendMessage') send = node.right.getText(ast);
  ts.forEachChild(node, visit);
})(ast);
assert.ok(send);
const HELPERS = ['runningTurnOf', 'turnRunningResponse'].concat(read('js/agent_bridge_client.js').includes('function acceptedBridgeAnswer(') ? ['acceptedBridgeAnswer'] : []);

// a conversation of a resident agent (its session known): the send asks the Bridge to start it, then prompts it
function sendWith(answers) {
  const calls = [];
  const saved = [];
  const state = { threadid: 'agent-1', handle: 'agent-1', status: 'completed', runid: 'run-1', cursor: 139, answer: 'A1.',
    provider: 'convertigo', language: 'fr', externalSessionId: 'vibe-session', updatedAt: 990000, conversationFile: '/ws/agent-1/conversation.json' };
  const sandbox = {
    Engine: { isStudioMode: () => true },
    C8O: { assistantAgentBridge: { refreshTigoAccess: () => ({ status: 'ok' }) } },
    JSON,
    trim: v => String(v ?? '').trim(), normalizeProvider: v => v, normalizeModel: (_p, m) => m, normalizeReasoningEffort: v => v,
    normalizeSkillProfile: () => 'generalist',
    optionsWithRequestFallbacks: v => v, enrichNoCodePrompt: v => v, extractUserMessage: v => v, buildSequencePrompt: v => v,
    normalizeThreadId: v => v, readState: () => state, createState: () => ({ threadid: 'new', status: '' }), ensureState: v => v,
    clearCancellationRequested() {}, firstOptionValue: () => '', noCodeConversationContext: () => null, conversationTitleFromText: v => v,
    normalizeAssistantLanguage: () => 'fr', detectLanguage: () => 'fr', enrichViewerDebugOptions() {}, collectFeedbackContextNames() {}, feedbackCatalogKey: () => '',
    addArrayValue: (a, v) => (a || []).concat([v]), agentSlashCommandName: () => '',
    shouldInstallForRun: () => false, shouldShowAgentPreparingProgress: () => false,
    isResidentProvider: () => true, isVibeHarness: () => true, providerSequence: (_p, action) => 'agent_vibe_' + action,
    codexViewerSessionNeedsFreshThread: () => false, agentStartPayload: () => ({}), revealModeOption: () => '', attachedImagePaths: () => [],
    codexPromptRequiresStart: () => false, rememberCodexSessionFromResult() {}, existingViewerCdpEndpoint: () => '',
    callAgentSetup: () => ({ result: { ok: true, status: 'ready' } }), publicSetupReport: v => v, setupRequiredAnswer: () => 'setup',
    lang: () => ({ starting: 'Analyse', thinking: 'Je réfléchis', startFailed: 'L’opération a échoué', turnRunning: 'Tigo travaille encore.' }),
    appendProgress() {}, appendTranscript() {}, saveState: s => saved.push(JSON.parse(JSON.stringify(s))), setStateBuffer() {},
    now: () => 1000000, makeRunId: v => 'run-' + v,
    publicState: v => v, cancellationRequested: () => false, recoverableBridgeError: () => false,
    isCodexAuthenticationError: () => false, bridgeRefusalAnswer: () => '', bridgeRefusalCode: () => '',
    submitTigoPrompt: () => { calls.push('prompt'); return answers.prompt(); },
    bridgeCall: (_state, sequence) => { calls.push(sequence); return answers[sequence] ? answers[sequence]() : { ok: true, status: 'started' }; },
    lockConversationSend: () => null, unlockConversationRead() {}, latestSavedState: s => s, CONVERSATION_SEND_BUSY: 'busy',
    bridgeCallerRefusal: () => null, noCodeAgentRefusal: () => null, withNoCodeServerSettings: options => options, noCodeAgentChanged: () => null,
    convertigoTurnRefusal: () => null, editProfileApplies: () => false, normalizeEditProfile: () => '', sendMark() {},
    takePrewarmedConversation: () => '', prewarmNoCodeConversation() {}, withCallerUserId: o => o, restoreQueuedMessages() {},
    declareNoCodeProjectMode: () => {}, confirmNoCodeProjectLines: () => {}
  };
  vm.runInNewContext(backendParts(HELPERS) + '\nvar sendMessage = ' + send + ';', sandbox);
  const response = sandbox.sendMessage({ threadid: 'agent-1', Question: 'Ajoute le motif Formation', provider: 'convertigo', model: 'mistral-large-4' });
  return { response, calls, saved, last: saved[saved.length - 1] || null };
}

const refusedSend = (shape, label) => {
  const { response, last } = sendWith({ prompt: () => shape });
  assert.equal(response.ok, false, label + ': the send fails');
  assert.equal(response.status, 'failed', label);
  assert.notEqual(response.status, 'queued', label);
  assert.equal(last && last.status, 'failed', label + ': the conversation records the failure');
  assert.notEqual(last && last.cursor, 0, label + ': never back to the start of the session');
};

test('ok: true is accepted: the turn starts at the cursor the Bridge gives', () => {
  const { response, last } = sendWith({ prompt: () => ({ ok: true, status: 'submitted', requestId: 'r1', cursor: 140 }) });
  assert.equal(response.ok, true);
  assert.equal(response.status, 'queued');
  assert.equal(last.cursor, 140);
});

test('the engine error document of a Bridge sequence that threw is a failed send (bench 11/12)', () => {
  refusedSend({ error: { code: '-1', message: 'vibePrompt failed', details: '', context: '', exception: '', stacktrace: '', attr: { project: 'lib_ConvertigoAgentBridge', sequence: 'agent_vibe_prompt' } } }, 'error document');
});

test('the document form of an engine error is a failed send', () => {
  refusedSend({ document: { error: { code: '-1', message: 'agent_vibe_prompt failed' } } }, 'document error');
});

test('no answer at all is a failed send', () => {
  refusedSend(null, 'null');
  refusedSend(undefined, 'undefined');
  refusedSend('', 'empty text');
});

test('an answer of an unexpected shape is a failed send', () => {
  refusedSend({ status: 'submitted', cursor: 2 }, 'no ok');
  refusedSend({ ok: 'true', status: 'submitted' }, 'ok as text');
  refusedSend('OK', 'text');
});

test('a start that answers no ok: true stops the send before any prompt', () => {
  const { response, calls } = sendWith({ agent_vibe_start: () => ({ error: { code: '-1', message: 'vibeStart failed' } }), prompt: () => ({ ok: true, cursor: 3 }) });
  assert.equal(response.ok, false);
  assert.equal(calls.includes('prompt'), false, 'nothing is prompted');
});

test('ok: false keeps its meaning: a busy agent is a turn that runs, a refusal fails as before', () => {
  const refused = sendWith({ prompt: () => ({ ok: false, status: 'error', error: 'prompt is required' }) });
  assert.equal(refused.response.ok, false);
  assert.equal(refused.response.status, 'failed');
});
