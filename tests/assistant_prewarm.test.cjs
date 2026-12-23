// A No Code conversation's Vibe took 11 s to start before its first answer (test-nocode). Opening the panel now starts
// one in the background for the user's next conversation, which its first message takes; nothing of it is saved
// before, and the Bridge stops it after its prewarm time idle without a message (30 min by default, the global symbol
// agentbridge.vibe.prewarm_ttl_seconds). Its record lives in the server store under the user, so another HTTP session
// of the user finds it, and only one request takes it.
// node --test tests/assistant_prewarm.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { read, backendParts } = require('./helpers/assistant-source.cjs');

const source = read('js/agent_bridge_client.js');
const PARTS = ['prewarmTtlMs', 'prewarmStore', 'prewarmStoreKey', 'parsePrewarm', 'readPrewarm', 'writePrewarm', 'removePrewarm',
  'prewarmNoCodeConversation', 'takePrewarmedConversation'];
const CONSTANTS = ['PREWARM_SESSION_KEY', 'PREWARM_STORE_KEY', 'PREWARM_REUSE_MS', 'PREWARM_TTL_SYMBOL', 'PREWARM_TTL_SECONDS'];

// a java.util.concurrent.ConcurrentHashMap as Rhino shows it
function concurrentMap() {
  const map = new Map();
  return {
    map,
    get: key => (map.has(key) ? map.get(key) : null),
    put: (key, value) => { const old = map.has(key) ? map.get(key) : null; map.set(key, value); return old; },
    putIfAbsent: (key, value) => { if (map.has(key)) return map.get(key); map.set(key, value); return null; },
    replace: (key, oldValue, value) => { if (map.get(key) !== oldValue) return false; map.set(key, value); return true; },
    remove: key => { const old = map.has(key) ? map.get(key) : null; map.delete(key); return old; }
  };
}

function httpSession() {
  const attributes = {};
  return {
    attributes,
    getAttribute: key => (key in attributes ? attributes[key] : null),
    setAttribute: (key, value) => { attributes[key] = value; },
    removeAttribute: key => { delete attributes[key]; }
  };
}

function fixture({ clock = 1000000, store = true, symbols = {}, started = [] } = {}) {
  const calls = [];
  const server = {};
  let created = 0;
  const session = httpSession();
  const sandbox = {
    context: { httpSession: session },
    JSON, Object, Number, String, Math,
    java: { util: { concurrent: { ConcurrentHashMap: function () { return concurrentMap(); } } } },
    sharedStorage: () => (store ? { get: key => (key in server ? server[key] : null), set: (key, value) => { server[key] = value; } } : null),
    serverSymbolValue: name => String(symbols[name] ?? '').trim(),
    readState: threadid => (started.includes(threadid) ? { threadid } : null),
    trim: value => String(value ?? '').trim(),
    now: () => sandbox.clock,
    clock,
    normalizeSkillProfile: options => (!options.userId || options.userId === 'studio' ? 'generalist' : 'nocode'),
    normalizeProvider: value => String(value || '').trim().toLowerCase(),
    normalizeThreadId: value => String(value ?? '').trim(),
    normalizeUserKey: value => 'key:' + value,
    isVibeHarness: provider => provider === 'convertigo' || provider === 'vibe',
    createState: options => {
      const threadid = options.threadid || 'agent-' + (++created);
      return { threadid, handle: threadid, provider: options.provider, userKey: 'key:' + options.userId };
    },
    ensureState: state => state,
    agentStartPayload: (state, options, provider) => ({ handle: state.handle, conversationId: state.threadid, model: options.model || '' }),
    providerSequence: (provider, action) => 'agent_vibe_' + action,
    bridgeCall: (state, sequence, payload, timeout, background) => { calls.push({ sequence, payload, timeout, background }); return { ok: true, status: 'background' }; },
    marks: [],
    sendMark(name) { sandbox.marks.push(name); },
    // the project-manager mode of No Code (tests/nocode-project-bridge.test.cjs)
    declareNoCodeProjectMode: () => {}
  };
  vm.runInNewContext(backendParts(PARTS, CONSTANTS), sandbox);
  // another HTTP session of the same engine (a reload after the session ended, another tab or device)
  sandbox.newSession = () => { sandbox.context.httpSession = httpSession(); };
  const stored = () => server['lib_ConvertigoAssistant.prewarmedConversations.v1'];
  return { sandbox, session, calls, stored };
}

const nocode = { userId: 'forms-user', model: 'glm-5-3' };
const MIN = 60000;

test('opening the No Code panel starts the next conversation\'s Vibe in the background, once', () => {
  const { sandbox, calls, stored } = fixture();
  const record = sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  assert.equal(record.threadid, 'agent-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sequence, 'agent_vibe_start');
  assert.equal(calls[0].background, true, 'the panel does not wait for it');
  assert.equal(calls[0].payload.prewarm, 'true');
  assert.equal(calls[0].payload.conversationId, 'agent-1');
  assert.equal(calls[0].payload.model, 'glm-5-3');
  assert.deepEqual(JSON.parse(stored().get('key:forms-user|convertigo')),
    { threadid: 'agent-1', provider: 'convertigo', userKey: 'key:forms-user', at: 1000000 }, 'in the server store, under its user');
  sandbox.clock += MIN;
  assert.equal(sandbox.prewarmNoCodeConversation(nocode, 'convertigo').threadid, 'agent-1', 'reopening the panel reuses it');
  assert.equal(calls.length, 1, 'without asking the Bridge again within 150 s');
  sandbox.clock += 10 * MIN;
  assert.equal(sandbox.prewarmNoCodeConversation(nocode, 'convertigo').threadid, 'agent-1', 'later, the same spare is asked again');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].payload.conversationId, 'agent-1', 'never a second process for the user');
  assert.deepEqual(sandbox.marks, ['prewarm', 'prewarm/again']);
  assert.equal(JSON.parse(stored().get('key:forms-user|convertigo')).at, 1000000 + 11 * MIN, 'its time starts again, as the Bridge\'s');
  sandbox.clock += 31 * MIN;
  assert.equal(sandbox.prewarmNoCodeConversation(nocode, 'convertigo').threadid, 'agent-2', 'past the prewarm time the Bridge stopped it: a new one');
  assert.equal(calls.length, 3);
});

test('the prewarm time follows the Bridge\'s global symbol', () => {
  const { sandbox, calls } = fixture({ symbols: { 'agentbridge.vibe.prewarm_ttl_seconds': '300' } });
  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  sandbox.clock += 4 * MIN;
  assert.equal(sandbox.prewarmNoCodeConversation(nocode, 'convertigo').threadid, 'agent-1');
  sandbox.clock += 6 * MIN;
  assert.equal(sandbox.prewarmNoCodeConversation(nocode, 'convertigo').threadid, 'agent-2');
  assert.equal(calls.length, 3);
  assert.equal(sandbox.prewarmTtlMs(), 300000);
  const wrong = fixture({ symbols: { 'agentbridge.vibe.prewarm_ttl_seconds': 'soon' } });
  assert.equal(wrong.sandbox.prewarmTtlMs(), 1800000, 'the default without a whole number');
});

test('no prewarm in the Studio, without a chosen agent, or for Codex and Claude', () => {
  const { sandbox, calls } = fixture();
  assert.equal(sandbox.prewarmNoCodeConversation({ userId: 'studio' }, 'convertigo'), null);
  assert.equal(sandbox.prewarmNoCodeConversation(nocode, 'all'), null);
  assert.equal(sandbox.prewarmNoCodeConversation(nocode, ''), null);
  assert.equal(sandbox.prewarmNoCodeConversation(nocode, 'codex'), null);
  assert.equal(calls.length, 0);
});

test('the first message of a new conversation takes the prewarm, once, for the same agent and user', () => {
  const { sandbox, stored } = fixture();
  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'convertigo', threadid: 'agent-old' }), '', 'an existing conversation');
  assert.ok(stored().get('key:forms-user|convertigo'), 'kept for a new one');
  sandbox.clock += 20000;
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'convertigo', threadid: '' }), 'agent-1');
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'convertigo', threadid: '' }), '', 'offered once');

  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'mistral-vibe', threadid: '' }), '', 'another agent');
  sandbox.clock += 3 * MIN;
  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'other-user', provider: 'convertigo', threadid: '' }), '', 'another user');
  sandbox.clock += 20 * MIN;
  assert.ok(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'convertigo', threadid: '' }).length, 'taken after 20 min (it was 3 min)');
  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  sandbox.clock += 31 * MIN;
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'convertigo', threadid: '' }), '', 'stopped by the Bridge by now');
});

test('another HTTP session of the user takes the spare: the record no longer dies with the session', () => {
  const { sandbox } = fixture();
  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  sandbox.newSession();
  sandbox.clock += 5 * MIN;
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'convertigo', threadid: '' }), 'agent-1');
  sandbox.newSession();
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'convertigo', threadid: '' }), '', 'one taker only');
});

test('a spare taken meanwhile is never written back, and a started conversation is never taken again', () => {
  const started = [];
  const { sandbox, calls, stored } = fixture({ started });
  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  sandbox.clock += 5 * MIN;
  // the panel of another tab reads the record, then the first message of a new conversation takes it before it writes
  const store = stored();
  const realReplace = store.replace;
  store.replace = (key, oldValue, value) => { store.remove(key); return realReplace(key, oldValue, value); };
  assert.equal(sandbox.prewarmNoCodeConversation(nocode, 'convertigo'), null);
  assert.equal(store.get('key:forms-user|convertigo'), null, 'not written back');
  assert.equal(calls.length, 1, 'and not asked again');
  store.replace = realReplace;
  // an old record naming a conversation that started (a server without the store, an earlier version)
  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  started.push('agent-2');
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'convertigo', threadid: '' }), '');
});

test('without a server store the HTTP session keeps the record, as before', () => {
  const { sandbox, session } = fixture({ store: false });
  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  assert.deepEqual(JSON.parse(session.attributes['lib_ConvertigoAssistant.prewarmedConversation']),
    { threadid: 'agent-1', provider: 'convertigo', userKey: 'key:forms-user', at: 1000000 });
  assert.equal(sandbox.takePrewarmedConversation({ userId: 'forms-user', provider: 'convertigo', threadid: '' }), 'agent-1');
  assert.equal(session.attributes['lib_ConvertigoAssistant.prewarmedConversation'], undefined);
});

test('a background Bridge call returns at once and posts from its own daemon thread', () => {
  const posts = [];
  const threads = [];
  const sandbox = {
    trim: value => String(value ?? '').trim(),
    requireBridgeCaller() {}, shouldAttachMcpTokenHandle: () => false, attachGatewayKeyHandle() {}, isOwnBridgeUrl: () => false, sendMark() {},
    defaultBridgeUrl: () => 'http://localhost/convertigo/projects/lib_ConvertigoAgentBridge/.json',
    postForm: (...args) => { posts.push(args); return { ok: true }; },
    java: { lang: {
      Runnable: function (impl) { return impl; },
      Thread: function (runnable, name) { this.runnable = runnable; this.name = name; this.setDaemon = d => { this.daemon = d; }; this.start = () => threads.push(this); }
    } }
  };
  vm.runInNewContext(backendParts(['bridgeCall', 'startBackgroundPost']), sandbox);
  const result = sandbox.bridgeCall({ userId: 'forms-user' }, 'agent_vibe_start', { prewarm: 'true' }, 90000, true);
  assert.equal(result.status, 'background');
  assert.equal(posts.length, 0, 'the request does not wait');
  assert.equal(threads.length, 1);
  assert.equal(threads[0].daemon, true);
  threads[0].runnable.run();
  assert.equal(posts.length, 1);
  assert.equal(posts[0][1].__sequence, 'agent_vibe_start');
  assert.equal(posts[0][1].prewarm, 'true');
  assert.equal(posts[0][2], 90000);
});

test('the panel opening prewarms, and a new conversation\'s first message takes it before anything is read', () => {
  const conversation = source.slice(source.indexOf('function createConversationSteps(options)'), source.indexOf('C8O.assistantAgentBridge.quota = function'));
  assert.match(conversation, /var previewDefaults = applyAgentSettingsDefaults\(options, previewSettings, provider\);\n\s+if \(previewSettings !== null && !boolValue\(options\.restoreConversation, false\)\) \{\n\s+prewarmNoCodeConversation\(options, previewDefaults\.provider\);/);
  assert.match(conversation, /var emptyDefaults = applyAgentSettingsDefaults\(options, emptySettings, provider\);\n\s+if \(emptySettings !== null && !boolValue\(options\.restoreConversation, false\)\) \{\n\s+prewarmNoCodeConversation\(options, emptyDefaults\.provider\);/);
  const send = source.slice(source.indexOf('C8O.assistantAgentBridge.sendMessage = function'), source.indexOf('C8O.assistantAgentBridge.readResponse = function'));
  assert.match(send, /var prewarmed = takePrewarmedConversation\(options\);\n\s+if \(prewarmed\.length\) \{\n\s+options\.threadid = prewarmed;\n\s+\}\n\s+var threadid = normalizeThreadId\(options\.threadid\);/);
});

// sendMessage with its collaborators faked (as in assistant_turn_running.test.cjs)
function sendWith({ taken, prompt, state = null }) {
  const ts = require('./helpers/assistant-source.cjs').ts;
  const ast = ts.createSourceFile('bridge.js', source, ts.ScriptTarget.Latest, true);
  let send;
  (function visit(node) {
    if (ts.isBinaryExpression(node) && node.left.getText(ast) === 'C8O.assistantAgentBridge.sendMessage') send = node.right.getText(ast);
    ts.forEachChild(node, visit);
  })(ast);
  const events = [];
  const sandbox = {
    Engine: { isStudioMode: () => false }, C8O: { assistantAgentBridge: {} }, JSON,
    trim: v => String(v ?? '').trim(), normalizeProvider: v => v, normalizeModel: (_p, m) => m, normalizeReasoningEffort: v => v,
    normalizeSkillProfile: () => 'nocode',
    optionsWithRequestFallbacks: v => v, enrichNoCodePrompt: v => v, extractUserMessage: v => v, buildSequencePrompt: v => v,
    declareNoCodeProjectMode: () => {}, confirmNoCodeProjectLines: () => {},
    normalizeThreadId: v => String(v ?? ''), readState: () => state, ensureState: v => v,
    createState: options => ({ threadid: options.threadid || 'agent-new', handle: options.threadid || 'agent-new', provider: options.provider, status: '' }),
    applySkillAgentProfile() {}, clearCancellationRequested() {}, firstOptionValue: () => '', noCodeConversationContext: () => null, conversationTitleFromText: v => v,
    normalizeAssistantLanguage: () => 'fr', detectLanguage: () => 'fr', enrichViewerDebugOptions() {}, collectFeedbackContextNames() {}, feedbackCatalogKey: () => '',
    addArrayValue: (a, v) => (a || []).concat([v]), agentSlashCommandName: () => '',
    shouldInstallForRun: () => false, shouldShowAgentPreparingProgress: () => false,
    isResidentProvider: () => false, isVibeHarness: () => true, providerSequence: (_p, action) => 'agent_vibe_' + action,
    callAgentSetup: () => ({ result: { ok: true, status: 'ready' } }), publicSetupReport: v => v,
    codexViewerSessionNeedsFreshThread: () => false, agentStartPayload: () => ({}), revealModeOption: () => '', attachedImagePaths: () => [],
    codexPromptRequiresStart: () => false, rememberCodexSessionFromResult() {}, existingViewerCdpEndpoint: () => '',
    lang: () => ({ starting: 'Analyse', thinking: 'Je réfléchis', startFailed: 'Échec' }),
    appendProgress() {}, appendTranscript() {}, saveState() {}, setStateBuffer() {},
    now: () => 1000000, makeRunId: v => 'run-' + v, publicState: v => v, cancellationRequested: () => false,
    recoverableBridgeError: () => false, isCodexAuthenticationError: () => false, responseForState: () => ({ AIData: {} }),
    submitTigoPrompt: () => { events.push('prompt'); return prompt(); },
    bridgeCall: (_state, sequence) => { events.push(sequence); return { ok: true, status: 'already_running', state: { sessionId: 's1' } }; },
    bridgeCallerRefusal: () => null, noCodeAgentRefusal: () => null, withNoCodeServerSettings: options => options, noCodeAgentChanged: () => null, convertigoTurnRefusal: () => null, bridgeRefusalAnswer: () => '', bridgeRefusalCode: () => '', editProfileApplies: () => false, normalizeEditProfile: () => '', withCallerUserId: options => options || {}, sendMark() {},
    takePrewarmedConversation: () => taken, runningTurnOf: () => null,
    prewarmNoCodeConversation: (options, provider) => { events.push('prewarm:' + provider + ':' + (options.threadid || '')); return null; }
  };
  vm.runInNewContext(backendParts(['lockConversationSend', 'unlockConversationRead', 'latestSavedState', 'acceptedBridgeAnswer'], ['CONVERSATION_SEND_BUSY']) + '\nvar sendMessage = ' + send + ';', sandbox);
  const response = sandbox.sendMessage({ threadid: state ? state.threadid : '', Question: 'OK ?', provider: 'convertigo', userId: 'forms-user' });
  return { response, events };
}

test('a message that took the prewarm starts the next conversation\'s, once its prompt is sent', () => {
  const { response, events } = sendWith({ taken: 'agent-p1', prompt: () => ({ ok: true, requestId: 1, cursor: 3 }) });
  assert.equal(response.status, 'queued');
  assert.equal(response.threadid, 'agent-p1', 'the conversation is the prewarmed one');
  assert.deepEqual(events, ['agent_vibe_start', 'prompt', 'prewarm:convertigo:agent-p1']);
});

test('no new prewarm for a conversation that did not take one, nor when its prompt failed', () => {
  assert.deepEqual(sendWith({ taken: '', prompt: () => ({ ok: true, requestId: 1 }) }).events, ['agent_vibe_start', 'prompt']);
  const failed = sendWith({ taken: 'agent-p1', prompt: () => ({ ok: false, status: 'error', error: 'Vibe died' }) });
  assert.equal(failed.response.ok, false);
  assert.ok(!failed.events.some(event => event.startsWith('prewarm')));
});

// test-nocode 11/12: a conversation Flash created takes the spare when Flash records it (tests/assistant_flash_mode.test.cjs),
// so its first agent turn, which sends the note of Flash, starts the next conversation's spare as a first message does.
test('the first agent turn of a conversation Flash created starts the next spare; its later turns do not', () => {
  const flash = () => ({ threadid: 'agent-flash', handle: 'agent-flash', provider: 'convertigo', status: 'completed', flashNote: '[Context from the Tigo panel: Flash created the form]' });
  const first = sendWith({ taken: '', prompt: () => ({ ok: true, requestId: 1, cursor: 3 }), state: flash() });
  assert.equal(first.response.threadid, 'agent-flash');
  assert.deepEqual(first.events, ['agent_vibe_start', 'prompt', 'prewarm:convertigo:agent-flash']);
  const later = sendWith({ taken: '', prompt: () => ({ ok: true, requestId: 2 }), state: Object.assign(flash(), { flashNote: '' }) });
  assert.deepEqual(later.events, ['agent_vibe_start', 'prompt']);
});

test('Flash asks for the spare as a new conversation of the user does: the real take gives it once', () => {
  const { sandbox } = fixture();
  sandbox.prewarmNoCodeConversation(nocode, 'convertigo');
  const flashOptions = { userId: 'forms-user', provider: 'convertigo', model: 'glm-5-3', agentProfile: 'nocode', skillProfile: 'nocode' };
  assert.equal(sandbox.takePrewarmedConversation(flashOptions), 'agent-1');
  assert.equal(sandbox.takePrewarmedConversation(flashOptions), '', 'a second Flash creation finds none until the next spare');
  const recorded = source.slice(source.indexOf('function recordFlashConversation('), source.indexOf('function claimFlashPrewarm('));
  assert.match(recorded, /prewarmed = takePrewarmedConversation\(stateOptions\);/);
  assert.match(recorded, /if \(prewarmed\.length\) \{\n\s+stateOptions\.threadid = prewarmed;\n\s+\}\n\s+var state = ensureState\(createState\(stateOptions\)\);/);
});
