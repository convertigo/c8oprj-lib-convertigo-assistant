// Messages sent while a turn runs (10/12): the panel no longer refuses them. They wait in queue.json beside the
// conversation (AgentQueueMessage: add, update, remove, list), every response shows them (publicState.queuedMessages),
// and the panel sends the whole queue as the next prompt when the turn ends (sendMessage with queued=1), taken under the
// send lock: of two tabs, one sends it; a prompt the Agent Bridge refuses as busy puts it back; a stop during the send
// keeps it in the conversation.
// node --test tests/assistant_queued_messages.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, backendParts } = require('./helpers/assistant-source.cjs');

const ast = ts.createSourceFile('bridge.js', read('js/agent_bridge_client.js'), ts.ScriptTarget.Latest, true);
const assigned = {};
(function visit(node) {
  if (ts.isBinaryExpression(node) && /^C8O\.assistantAgentBridge\.(sendMessage|queueMessage)$/.test(node.left.getText(ast))) {
    assigned[node.left.getText(ast).split('.').pop()] = node.right.getText(ast);
  }
  ts.forEachChild(node, visit);
})(ast);
assert.ok(assigned.sendMessage && assigned.queueMessage);

const QUEUE_PARTS = ['conversationQueueFile', 'queuedMessageItem', 'readQueuedMessages', 'writeQueuedMessages', 'publicQueuedMessages',
  'lockConversationQueue', 'claimQueuedMessages', 'restoreQueuedMessages', 'queueResponse', 'runningTurnOf', 'turnRunningResponse', 'acceptedBridgeAnswer'];
const QUEUE_CONSTANTS = ['QUEUED_MESSAGES_MAX', 'QUEUED_MESSAGE_TEXT_MAX', 'QUEUE_LOCK_WAIT_MS'];

// queue.json and its temporary file in memory, with the java.io.File / Files calls the queue makes
function memoryFiles() {
  const files = new Map();
  class File {
    constructor(parent, name) { this.p = name === undefined ? String(parent) : (typeof parent === 'string' ? parent : parent.p) + '/' + name; }
    getParentFile() { return new File(this.p.substring(0, this.p.lastIndexOf('/'))); }
    exists() { return files.has(this.p); }
    delete() { return files.delete(this.p); }
    toPath() { return this.p; }
  }
  return {
    files,
    File,
    Files: { move(from, to) { files.set(to, files.get(from)); files.delete(from); } },
    readTextFile: f => files.get(f.p) || '',
    writeTextFile: (f, content) => files.set(f.p, String(content)),
    queueOf: dir => JSON.parse(files.get(dir + '/queue.json') || '{"items":[]}').items.map(item => item.text)
  };
}

function baseSandbox(fs, extra) {
  let uuid = 0;
  // a clock the lock wait moves on (Thread.sleep), so a lock held for ever ends the wait
  const clock = { at: 1000000 };
  return Object.assign({
    Engine: { isStudioMode: () => true },
    C8O: { assistantAgentBridge: { refreshTigoAccess: () => ({ status: 'ok' }) } },
    JSON,
    java: { nio: { file: { StandardCopyOption: { REPLACE_EXISTING: 'REPLACE_EXISTING' } } } },
    File: fs.File, Files: fs.Files, readTextFile: fs.readTextFile, writeTextFile: fs.writeTextFile,
    UUID: { randomUUID: () => 'id-' + (++uuid) },
    Thread: { sleep(ms) { clock.at += Number(ms || 0); } },
    trim: v => String(v ?? '').trim(), normalizeThreadId: v => String(v ?? ''), normalizeUserKey: v => String(v ?? ''),
    normalizeProvider: v => v, resolveWorkspaceRoot: () => '/ws', ensureState: v => v,
    optionsWithRequestFallbacks: v => v, withCallerUserId: options => options || {}, bridgeCallerRefusal: () => null, noCodeAgentRefusal: () => null,
    CONVERSATION_SEND_BUSY: 'busy',
    now: () => clock.at
  }, extra);
}

const running = () => ({ threadid: 'agent-1', handle: 'agent-1', status: 'in_progress', runid: 'run-1', cursor: 139, answer: '',
  provider: 'convertigo', language: 'fr', externalSessionId: 'vibe-session', updatedAt: 990000, userKey: 'studio',
  conversationFile: '/ws/agent-1/conversation.json' });
const completed = () => Object.assign(running(), { status: 'completed', answer: 'A1.' });

function queueFixture(state, options = {}) {
  const fs = options.fs || memoryFiles();
  const lock = { taken: 0, released: 0 };
  const sandbox = baseSandbox(fs, {
    readState: () => state, readConversationRecord: () => null, createState: () => null,
    lockConversationSend: () => { lock.taken++; return options.lockBusy ? 'busy' : { held: true }; },
    unlockConversationRead: held => { if (held && held !== 'busy') { lock.released++; } },
    latestSavedState: s => s,
    bridgeCall: () => ({ ok: true, state: { alive: true, turnActive: options.turnActive !== false } }),
    publicState: s => ({ threadid: s.threadid, queuedMessages: sandbox.publicQueuedMessages(s) })
  });
  vm.runInNewContext(backendParts(QUEUE_PARTS, QUEUE_CONSTANTS) + '\nvar queueMessage = ' + assigned.queueMessage + ';', sandbox);
  // answers made in the sandbox's realm, compared here as plain data
  const call = params => JSON.parse(JSON.stringify(sandbox.queueMessage(Object.assign({ threadid: state.threadid, userId: 'studio' }, params))));
  return { fs, lock, call, sandbox };
}

test('a message added while a turn runs waits in queue.json; it can be changed, removed, and read back', () => {
  const q = queueFixture(running());
  const first = q.call({ action: 'add', text: '  Ajoute aussi un filtre par date.  ' });
  assert.equal(first.status, 'queued');
  assert.equal(first.ok, true);
  assert.equal(first.item.text, 'Ajoute aussi un filtre par date.');
  assert.equal(first.runid, 'run-1', 'the turn it waits for');
  const second = q.call({ action: 'add', text: 'Et trie par nom.' });
  assert.deepEqual(second.queue.map(item => item.text), ['Ajoute aussi un filtre par date.', 'Et trie par nom.']);
  assert.deepEqual(q.fs.queueOf('/ws/agent-1'), ['Ajoute aussi un filtre par date.', 'Et trie par nom.']);
  assert.equal(q.fs.files.has('/ws/agent-1/queue.json.tmp'), false, 'written through a temporary file');
  const updated = q.call({ action: 'update', id: first.item.id, text: 'Ajoute un filtre par mois.' });
  assert.equal(updated.status, 'updated');
  assert.deepEqual(q.fs.queueOf('/ws/agent-1'), ['Ajoute un filtre par mois.', 'Et trie par nom.']);
  const removed = q.call({ action: 'remove', id: second.item.id });
  assert.equal(removed.status, 'removed');
  assert.deepEqual(removed.queue.map(item => item.text), ['Ajoute un filtre par mois.']);
  assert.deepEqual(q.call({ action: 'list' }).queue.map(item => item.text), ['Ajoute un filtre par mois.']);
  q.call({ action: 'remove', id: first.item.id });
  assert.equal(q.fs.files.has('/ws/agent-1/queue.json'), false, 'an empty queue leaves no file');
  assert.equal(q.lock.taken, q.lock.released, 'every lock taken is released');
});

test('a message already sent with a turn (or removed in another tab) is not found, and the answer gives the queue as it is', () => {
  const q = queueFixture(running());
  q.call({ action: 'add', text: 'Premier.' });
  const missing = q.call({ action: 'update', id: 'q-gone', text: 'Changé.' });
  assert.equal(missing.status, 'not_found');
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.queue.map(item => item.text), ['Premier.']);
  assert.equal(q.call({ action: 'remove', id: 'q-gone' }).status, 'not_found');
});

test('an add when no turn runs keeps nothing: the panel sends the message as usual', () => {
  const q = queueFixture(completed(), { turnActive: false });
  const answer = q.call({ action: 'add', text: 'Bonjour.' });
  assert.equal(answer.status, 'not_running');
  assert.equal(q.fs.files.size, 0);
});

test('an empty text, an unknown action, a full queue, a held lock and another account are refused', () => {
  const q = queueFixture(running());
  assert.equal(q.call({ action: 'add', text: '   ' }).error.code, 'text_required');
  assert.equal(q.call({ action: 'move' }).error.code, 'unknown_action');
  for (let i = 0; i < 20; i++) { assert.equal(q.call({ action: 'add', text: 'm' + i }).status, 'queued'); }
  assert.equal(q.call({ action: 'add', text: 'one more' }).error.code, 'queue_full');
  const busy = queueFixture(running(), { lockBusy: true }).call({ action: 'add', text: 'x' });
  assert.equal(busy.status, 'busy');
  assert.equal(busy.error.code, 'queue_busy');
  const other = queueFixture(running()).call({ action: 'list', userId: 'someone-else' });
  assert.equal(other.status, 'not_found');
});

test('every response shows the queue (publicState.queuedMessages)', () => {
  const src = read('js/agent_bridge_client.js');
  assert.match(src, /queuedMessages: typeof publicQueuedMessages === "function" \? publicQueuedMessages\(state\) : \[\]/);
  const q = queueFixture(running());
  q.call({ action: 'add', text: 'Visible.' });
  assert.deepEqual(JSON.parse(JSON.stringify(q.sandbox.publicQueuedMessages(running()))).map(item => item.text), ['Visible.']);
});

// sendMessage with queued=1, in the fixture of tests/assistant_send_lock.test.cjs, with queue.json in memory
function sendFixture(state, fs, bridge, options = {}) {
  const calls = [];
  const saved = [];
  const transcript = [];
  const prompts = [];
  const sandbox = baseSandbox(fs, {
    normalizeModel: (_p, m) => m, normalizeReasoningEffort: v => v, normalizeSkillProfile: () => 'generalist',
    enrichNoCodePrompt: v => v, extractUserMessage: v => v, buildSequencePrompt: v => 'CTX\n' + v,
    readState: () => state, createState: () => ({ threadid: 'new', status: '' }),
    clearCancellationRequested() {}, firstOptionValue: () => '', noCodeConversationContext: () => null, conversationTitleFromText: v => v,
    normalizeAssistantLanguage: () => 'fr', detectLanguage: () => 'fr', enrichViewerDebugOptions() {}, collectFeedbackContextNames() {}, feedbackCatalogKey: () => '',
    addArrayValue: (a, v) => (a || []).concat([v]), agentSlashCommandName: () => '',
    shouldInstallForRun: () => false, shouldShowAgentPreparingProgress: () => false,
    isResidentProvider: () => true, isVibeHarness: () => true, providerSequence: (_p, action) => 'agent_vibe_' + action,
    codexViewerSessionNeedsFreshThread: () => false, agentStartPayload: () => ({}), revealModeOption: () => '', attachedImagePaths: () => [],
    codexPromptRequiresStart: () => false, rememberCodexSessionFromResult() {}, existingViewerCdpEndpoint: () => '',
    callAgentSetup: () => ({ result: { ok: true } }), publicSetupReport: v => v, setupRequiredAnswer: () => 'setup',
    lang: () => ({ starting: 'Analyse', thinking: 'Je réfléchis', closedEarly: 'Arrêté.', turnRunning: 'Tigo travaille encore sur votre message précédent.' }),
    appendProgress() {}, appendTranscript: (_s, role, text) => transcript.push([role, text]),
    saveState: s => saved.push(JSON.parse(JSON.stringify(s))), setStateBuffer() {},
    makeRunId: v => 'run-' + v,
    publicState: s => ({ threadid: s.threadid, status: s.status }), cancellationRequested: () => options.cancelled === true, recoverableBridgeError: () => false,
    cancelledRunResponse: s => ({ ok: false, status: 'cancelled', threadid: s.threadid }),
    submitTigoPrompt: (_s, _sequence, payload) => { calls.push('prompt'); prompts.push(payload.prompt); return bridge.prompt(); },
    bridgeCall: (_state, sequence, params) => { calls.push(sequence); return bridge[sequence] ? bridge[sequence](params) : { ok: true }; },
    lockConversationSend: () => (options.lock ? options.lock() : { held: true }), unlockConversationRead() {}, latestSavedState: s => s,
    withNoCodeServerSettings: o => o, declareNoCodeProjectMode: () => {}, confirmNoCodeProjectLines: () => {}, noCodeAgentChanged: () => null, convertigoTurnRefusal: () => null, editProfileApplies: () => false,
    normalizeEditProfile: () => '', sendMark() {}, takePrewarmedConversation: () => '', bridgeRefusalAnswer: () => '', bridgeRefusalCode: () => '',
    isCodexAuthenticationError: () => false, collectFeedbackRuntimeError() {}
  });
  vm.runInNewContext(backendParts(QUEUE_PARTS, QUEUE_CONSTANTS) + '\nvar sendMessage = ' + assigned.sendMessage + ';', sandbox);
  const response = sandbox.sendMessage(Object.assign({ threadid: state.threadid, provider: 'convertigo', model: 'mistral-large-4' }, options.params));
  return { response, calls, saved, transcript, prompts };
}

function queueWith(texts) {
  const fs = memoryFiles();
  fs.files.set('/ws/agent-1/queue.json', JSON.stringify({ version: 1, items: texts.map((text, i) => ({ id: 'q-' + i, text, createdAt: 1, updatedAt: 1 })) }));
  return fs;
}

test('at the end of the turn the whole queue goes as one prompt, in order, and leaves the queue', () => {
  const fs = queueWith(['Ajoute un filtre par date.', 'Et trie par nom.']);
  const sent = sendFixture(completed(), fs, { prompt: () => ({ ok: true, requestId: 8, cursor: 150 }) },
    { params: { queued: 'true', Question: 'what the page shows' } });
  assert.equal(sent.response.status, 'queued');
  assert.equal(sent.response.queuedSent, 2);
  assert.equal(sent.response.userQuestion, 'Ajoute un filtre par date.\n\nEt trie par nom.');
  assert.deepEqual(sent.prompts, ['CTX\nAjoute un filtre par date.\n\nEt trie par nom.'], 'the server\'s queue, not the page\'s text');
  assert.equal(sent.saved[0].status, 'starting');
  assert.equal(sent.saved[0].userQuestion, 'Ajoute un filtre par date.\n\nEt trie par nom.');
  assert.deepEqual(sent.transcript, [['user', 'Ajoute un filtre par date.\n\nEt trie par nom.']]);
  assert.equal(fs.files.has('/ws/agent-1/queue.json'), false, 'the queue is empty');
});

test('a second tab sending the same queue finds it empty and sends nothing', () => {
  const fs = queueWith(['Un seul envoi.']);
  const first = sendFixture(completed(), fs, { prompt: () => ({ ok: true, requestId: 8, cursor: 150 }) }, { params: { queued: '1' } });
  assert.equal(first.response.status, 'queued');
  const second = sendFixture(completed(), fs, { prompt: () => ({ ok: true, requestId: 9, cursor: 151 }) }, { params: { queued: '1' } });
  assert.equal(second.response.status, 'queue_empty');
  assert.deepEqual(second.calls, [], 'nothing reaches the agent');
  assert.equal(second.saved.length, 0);
});

test('a queue sent while a turn still runs (another tab sent it first) stays queued', () => {
  const fs = queueWith(['Attends.']);
  const blocked = sendFixture(running(), fs, { agent_events: () => ({ ok: true, state: { alive: true, turnActive: true } }) }, { params: { queued: '1' } });
  assert.equal(blocked.response.status, 'turn_running');
  assert.deepEqual(fs.queueOf('/ws/agent-1'), ['Attends.']);
});

test('a prompt the Agent Bridge refuses as busy puts the queue back in front of what came meanwhile', () => {
  const fs = queueWith(['Premier.', 'Deuxième.']);
  const busy = sendFixture(completed(), fs, {
    prompt: () => {
      // a message queued by another tab while this prompt was refused
      fs.files.set('/ws/agent-1/queue.json', JSON.stringify({ version: 1, items: [{ id: 'q-late', text: 'Arrivé pendant.', createdAt: 2 }] }));
      return { ok: false, status: 'busy' };
    }
  }, { params: { queued: '1' } });
  assert.equal(busy.response.status, 'turn_running');
  assert.deepEqual(fs.queueOf('/ws/agent-1'), ['Premier.', 'Deuxième.', 'Arrivé pendant.']);
});

test('a stop while the queued prompt is being sent keeps the messages in the conversation', () => {
  const fs = queueWith(['Ne me perds pas.']);
  const stopped = sendFixture(completed(), fs, { prompt: () => ({ ok: true, requestId: 8, cursor: 150 }) }, { params: { queued: '1' }, cancelled: true });
  assert.equal(stopped.response.status, 'cancelled');
  assert.deepEqual(stopped.transcript, [['user', 'Ne me perds pas.']]);
  assert.equal(fs.files.has('/ws/agent-1/queue.json'), false);
});

test('a plain send still needs a question, and ignores the queue', () => {
  const fs = queueWith(['Reste en attente.']);
  const empty = sendFixture(completed(), fs, {}, { params: { Question: '' } });
  assert.equal(empty.response.status, 'failed');
  const plain = sendFixture(completed(), fs, { prompt: () => ({ ok: true, requestId: 8, cursor: 150 }) }, { params: { Question: 'Autre chose.' } });
  assert.equal(plain.response.status, 'queued');
  assert.equal(plain.response.userQuestion, undefined);
  assert.deepEqual(fs.queueOf('/ws/agent-1'), ['Reste en attente.']);
});

test('the sequences pass the queue on: AgentQueueMessage is declared and AgentSendMessage takes queued', () => {
  assert.match(read('c8oProject.yaml'), /↓AgentQueueMessage \[sequences\.GenericSequence\]: 🗏 sequences\/AgentQueueMessage\.yaml\n/);
  const sequence = read('_c8oProject/sequences/AgentQueueMessage.yaml');
  assert.match(sequence, /C8O\.assistantAgentBridge\.queueMessage\(/);
  for (const name of ['threadid', 'action', 'id', 'text', 'provider', 'workspaceRoot', 'userId']) {
    assert.match(sequence, new RegExp('↓' + name + ' \\[variables\\.RequestableVariable-\\d+\\]: \\n'));
  }
  assert.equal(sequence.split('\n').filter(line => /:$/.test(line)).length, 0, 'every "key:" line keeps its trailing space');
  assert.match(read('_c8oProject/sequences/AgentSendMessage.yaml'), /↓queued \[variables\.RequestableVariable-\d+\]: \n/);
  assert.match(read('js/agent_bridge_client.js'), /"baserowDatabaseName", "baserowTableId", "baserowTableName", "queued"/);
});
