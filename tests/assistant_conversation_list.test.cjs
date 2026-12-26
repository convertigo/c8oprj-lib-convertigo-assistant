// The list of conversations, test-nocode 09/12 (testuser, 131 conversations): AgentListConversations answered 4.27 MB in
// 5 to 7 s, almost all of it the turn log of every conversation (progressEvents 3.5 MB), read from every record file and
// sent through the sequence's JSON to XML to JSON. The panel showed its placeholders meanwhile. The lists now carry a
// summary per conversation, a page at a time when the panel asks (limit, offset, search, project, archived), from a
// summary kept in memory per record file; listing writes nothing.
// node --test tests/assistant_conversation_list.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, backendParts, SECRET_MASK_FUNCTIONS, SECRET_MASK_CONSTANTS } = require('./helpers/assistant-source.cjs');

const client = read('js/agent_bridge_client.js');
const plain = value => JSON.parse(JSON.stringify(value));
const LIST_FUNCTIONS = ['conversationListText', 'conversationSummary', 'conversationListEntry', 'conversationListCache', 'conversationListEntries',
  'compareEntryActivity', 'compareConversationRecent', 'nonNegativeInteger', 'listConversationSummaries', 'publicConversations',
  'conversationActivityScore', 'savedNoCodeContext', 'noCodeConversationContext', 'flashConversationContext', 'hasArrayValue', 'providerSearchList'];
const LIST_CONSTANTS = ['FLASH_NOTE_CREATED', 'CONVERSATION_LIST_TEXT', 'CONVERSATION_LIST_CACHE', 'CONVERSATION_LIST_CACHE_MAX'];

// The conversations of one user under agents/<provider>/users/<user>/conversations/<id>/conversation.json.
function listing(records, extra = {}) {
  const files = new Map();
  const reads = [];
  const writes = [];
  const put = (provider, record, modified = 1000) => files.set('/ws/' + provider + '/' + record.conversationId,
    { record: JSON.parse(JSON.stringify(record)), modified, size: JSON.stringify(record).length });
  for (const record of records) put(record.provider || 'convertigo', record);
  const dir = path => ({ path, isDirectory: () => true });
  const root = provider => ({
    exists: () => true,
    listFiles: () => [...files.keys()].filter(key => key.startsWith('/ws/' + provider + '/')).map(dir)
  });
  const server = new Map();
  class ConcurrentHashMap {
    constructor() { this.map = new Map(); }
    get(key) { return this.map.has(key) ? this.map.get(key) : null; }
    put(key, value) { this.map.set(key, value); }
    size() { return this.map.size; }
    clear() { this.map.clear(); }
  }
  const sandbox = Object.assign({
    Object, JSON, Math, Number, String, isFinite,
    trim: value => String(value ?? '').trim(),
    java: { util: { concurrent: { ConcurrentHashMap } } },
    sharedStorage: () => ({ get: key => (server.has(key) ? server.get(key) : null), set: (key, value) => server.set(key, value) }),
    conversationsRoot: (_ws, _user, provider) => root(provider),
    conversationRecordFile: d => ({
      lastModified: () => (files.get(d.path) || {}).modified || 0,
      length: () => (files.get(d.path) || {}).size || 0,
      getAbsolutePath: () => d.path + '/conversation.json',
      path: d.path
    }),
    readJsonFile: file => { reads.push(file.path); const held = files.get(file.path); return held ? JSON.parse(JSON.stringify(held.record)) : null; },
    writeJsonFile: (file) => { writes.push(file && file.path); },
    readState: () => null,
    normalizeProvider: value => String(value || 'vibe').trim().toLowerCase(),
    normalizeProviderSelector: value => String(value || 'all').trim().toLowerCase(),
    providerLabel: value => ({ convertigo: 'Convertigo', codex: 'Codex', vibe: 'Vibe', claude: 'Claude' }[value] || value),
    normalizeConversationId: value => String(value || '').trim(),
    normalizeSkillProfile: options => String((options && (options.skillProfile || options.agentProfile)) || 'nocode'),
    conversationSkillProfile: record => String(record.skillProfile || 'nocode'),
    conversationMatchesSkillProfile: (record, profile) => !profile || profile === 'all' || String(record.skillProfile || 'nocode') === profile,
    conversationHasUserPrompt: record => record.deleted !== true && String(record.lastUserMessage || '').trim().length > 0,
    conversationTitleForRecord: record => String(record.title || record.lastUserMessage || 'Conversation')
  }, extra);
  vm.runInNewContext(backendParts([...SECRET_MASK_FUNCTIONS, ...LIST_FUNCTIONS], [...SECRET_MASK_CONSTANTS, ...LIST_CONSTANTS]), sandbox);
  // values of this realm, for deepEqual
  const list = sandbox.listConversationSummaries, all = sandbox.publicConversations;
  sandbox.listConversationSummaries = (...args) => plain(list(...args));
  sandbox.publicConversations = (...args) => plain(all(...args));
  return { sandbox, reads, writes, files, put, server };
}

const at = day => Date.UTC(2026, 11, day, 10, 0, 0);
function conversation(n, fields = {}) {
  return Object.assign({
    conversationId: 'agent-' + String(n).padStart(3, '0'), threadid: 'agent-' + String(n).padStart(3, '0'), provider: 'convertigo',
    userKey: 'forms-user--1', userId: 'forms-user', skillProfile: 'nocode', agentProfile: 'nocode', status: 'completed',
    title: 'Conversation ' + n, lastUserMessage: 'Question ' + n, lastAnswerPreview: 'Answer ' + n, model: 'mistral-large-4',
    primaryProject: '', projectNames: [], createdAt: at(1) + n, updatedAt: at(1) + n * 1000, lastRunId: 'run-' + n,
    nocodeContext: { formId: 'frm' + (n % 3), formName: 'App ' + (n % 3), pageName: 'Page ' + n },
    workspaceRoot: '/srv/convertigo/workspace', cwd: '/srv/convertigo/workspace', conversationDir: '/srv/convertigo/workspace/agents/x/' + n,
    vibeHome: '/srv/convertigo/workspace/agents/convertigo/homes/' + n, agentHome: '/srv/convertigo/workspace/agents/convertigo/homes/' + n,
    codexHome: '', claudeHome: '', externalSessionId: 'session-' + n, lastCursor: 42, phase: 'Done', serviceTier: '',
    progress: 'step 1\nstep 2', warnings: [{ text: 'warning' }], plan: { entries: [] }, usage: { inputTokens: 10 }, commands: [],
    progressEvents: [{ key: 'tool:' + n, type: 'tool', title: 'nocode-form-get', text: 'I am using the Convertigo MCP.', detail: 'x'.repeat(4000), secretsMasked: true }],
    pinned: false, archived: false, deleted: false
  }, fields);
}

const SUMMARY_KEYS = ['archived', 'conversationId', 'createdAt', 'lastAnswerPreview', 'lastUserMessage', 'model', 'nocodeContext', 'pinned',
  'primaryProject', 'projectNames', 'provider', 'skillProfile', 'status', 'title', 'updatedAt'];

test('a summary carries what the lists show, never the turn log, the session details or a server path', () => {
  const long = 'Peux-tu ajouter une page de suivi des congés ' + 'avec un tableau détaillé '.repeat(20);
  const { sandbox } = listing([conversation(1, { lastUserMessage: long, lastAnswerPreview: long })]);
  const [summary] = sandbox.listConversationSummaries('/ws', 'forms-user--1', 'all', 'nocode', false, {}).conversations;
  assert.deepEqual(Object.keys(summary).sort(), SUMMARY_KEYS);
  const text = JSON.stringify(summary);
  for (const heavy of ['progressEvents', 'progress"', 'phase', 'vibeHome', 'agentHome', 'codexHome', 'claudeHome', 'externalSessionId', 'lastCursor', 'warnings', 'userKey', '/srv/']) {
    assert.ok(!text.includes(heavy), heavy);
  }
  assert.equal(summary.lastUserMessage.length, 160, 'the last message, cut short');
  assert.equal(summary.lastAnswerPreview.length, 160);
  assert.deepEqual(summary.nocodeContext, { formId: 'frm1', formName: 'App 1', formRevision: '', pageId: '', pageName: 'Page 1', elementId: '',
    elementName: '', elementType: '', parentElementId: '', selectionKind: '' }, 'the allowlisted No Code context the history filters on');
  assert.ok(text.length < 900, 'about 0.6 KB per conversation instead of ~30 KB: ' + text.length);
});

test('the texts of a summary stay masked, records written before the masking too', () => {
  const secret = 'OrbitDesk-Demo42';
  const legacy = conversation(1, {
    lastAnswerPreview: 'Compte créé : demo@orbitdesk.io / ' + secret,
    progressEvents: [{ key: 'tool:1', type: 'tool', title: 'requestable-execute', input: JSON.stringify({ password: secret }), detail: 'ok' }]
  });
  const { sandbox } = listing([legacy]);
  const [summary] = sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, {}).conversations;
  assert.ok(!JSON.stringify(summary).includes(secret), JSON.stringify(summary));
});

test('without a limit: every conversation, latest activity first, as older panels ask', () => {
  const records = [conversation(1), conversation(2, { status: 'running' }), conversation(3), conversation(4, { lastUserMessage: '', title: '' }),
    conversation(5, { deleted: true }), conversation(6, { archived: true })];
  const { sandbox, writes } = listing(records);
  const list = sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, {});
  assert.deepEqual(list.conversations.map(c => c.conversationId), ['agent-002', 'agent-006', 'agent-003', 'agent-001'],
    'running first, then the latest change; never a conversation without a prompt or a deleted one');
  assert.equal(list.total, 4);
  assert.equal(list.hasMore, false);
  assert.equal(list.nextOffset, -1);
  assert.deepEqual(writes, [], 'listing writes nothing: an empty conversation is no longer marked deleted on the way');
  assert.deepEqual(sandbox.publicConversations('/ws', 'u', '', false, 'all', 'nocode').map(c => c.conversationId), list.conversations.map(c => c.conversationId),
    'the lists that create, resume, delete and rename hand back are the same summaries');
});

test('with a limit: the order the panel shows, a page at a time, with its counts', () => {
  const records = [];
  for (let n = 1; n <= 12; n++) records.push(conversation(n, { pinned: n === 3, archived: n === 11 || n === 12 }));
  const { sandbox } = listing(records);
  const first = sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, { limit: '4', archived: 'false' });
  assert.deepEqual(first.conversations.map(c => c.conversationId), ['agent-003', 'agent-010', 'agent-009', 'agent-008'], 'pinned first, then the latest change');
  assert.deepEqual([first.total, first.totalAll, first.archivedCount, first.offset, first.limit, first.hasMore, first.nextOffset], [10, 12, 2, 0, 4, true, 4]);
  const second = sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, { limit: 4, offset: first.nextOffset, archived: 'false' });
  assert.deepEqual(second.conversations.map(c => c.conversationId), ['agent-007', 'agent-006', 'agent-005', 'agent-004']);
  const last = sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, { limit: 4, offset: second.nextOffset, archived: 'false' });
  assert.deepEqual(last.conversations.map(c => c.conversationId), ['agent-002', 'agent-001']);
  assert.deepEqual([last.hasMore, last.nextOffset], [false, -1]);
  const archived = sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, { limit: 30, archived: 'true' });
  assert.deepEqual(archived.conversations.map(c => c.conversationId), ['agent-012', 'agent-011']);
  assert.deepEqual(sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, { limit: 'x', offset: '-3' }).limit, 0, 'a limit that is not a number lists them all');
});

test('the search, the project and one conversation are filtered by the server', () => {
  const records = [
    conversation(1, { title: 'Congés payés', nocodeContext: { formId: 'frm-leave', formName: 'Demandes de congés', pageName: 'Accueil' } }),
    conversation(2, { title: 'Stock', primaryProject: 'Inventory', projectNames: ['Inventory', 'lib_Shared'], nocodeContext: null, skillProfile: 'generalist' }),
    conversation(3, { title: 'Relance', lastAnswerPreview: 'Le tableau des CONGÉS est prêt', nocodeContext: { formId: 'frm-crm', formName: 'CRM' } }),
    conversation(4, { title: 'Codex work', provider: 'codex', model: 'gpt-5.5', nocodeContext: null })
  ];
  const { sandbox } = listing(records);
  const ids = criteria => sandbox.listConversationSummaries('/ws', 'u', 'all', 'all', false, Object.assign({ limit: 30 }, criteria)).conversations.map(c => c.conversationId).sort();
  assert.deepEqual(ids({ query: 'congés' }), ['agent-001', 'agent-003'], 'title, answer and application name, whatever the case');
  assert.deepEqual(ids({ query: 'demandes' }), ['agent-001']);
  assert.deepEqual(ids({ query: 'codex' }), ['agent-004'], 'the agent');
  assert.deepEqual(ids({ query: 'gpt-5' }), ['agent-004'], 'the model');
  assert.deepEqual(ids({ project: 'frm-leave' }), ['agent-001'], 'the No Code application');
  assert.deepEqual(ids({ project: 'lib_Shared' }), ['agent-002'], 'a project of the conversation');
  assert.deepEqual(ids({ project: 'Inventory', query: 'stock' }), ['agent-002']);
  assert.deepEqual(ids({ conversationId: 'agent-003' }), ['agent-003'], 'one conversation, for a restore that has not listed it yet');
  const total = sandbox.listConversationSummaries('/ws', 'u', 'all', 'all', false, { limit: 30, query: 'congés' });
  assert.deepEqual([total.total, total.totalAll], [2, 4]);
});

test('a list reads only the records written since the previous one', () => {
  const records = [conversation(1), conversation(2), conversation(3)];
  const { sandbox, reads, put } = listing(records);
  sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, { limit: 30 });
  assert.equal(reads.length, 3);
  reads.length = 0;
  const again = sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, { limit: 30 });
  assert.deepEqual(reads, [], 'the summaries kept in memory');
  assert.equal(again.conversations.length, 3);
  put('convertigo', conversation(2, { title: 'Renommée', pinned: true }), 2000);
  const renamed = sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, { limit: 30 });
  assert.deepEqual(reads, ['/ws/convertigo/agent-002'], 'a record written since: its date changed');
  assert.deepEqual([renamed.conversations[0].conversationId, renamed.conversations[0].title], ['agent-002', 'Renommée']);
  reads.length = 0;
  put('convertigo', conversation(3, { status: 'failed' }), 1000);
  sandbox.listConversationSummaries('/ws', 'u', 'all', 'nocode', false, { limit: 30 });
  assert.deepEqual(reads, ['/ws/convertigo/agent-003'], 'same date, another size');
});

test('a No Code context read from the live session is not kept: the record\'s date does not follow it', () => {
  const old = conversation(1, { nocodeContext: null, provider: 'vibe' });
  const live = { userKey: old.userKey, provider: 'vibe', skillProfile: 'nocode', nocodeContext: { formId: 'frm-live', formName: 'Live' } };
  const { sandbox, reads } = listing([old], { readState: () => live, normalizeSkillProfile: () => 'nocode' });
  const first = sandbox.listConversationSummaries('/ws', 'u', 'vibe', 'nocode', false, { project: 'frm-live', limit: 30 });
  assert.equal(first.conversations[0].nocodeContext.formId, 'frm-live');
  sandbox.listConversationSummaries('/ws', 'u', 'vibe', 'nocode', false, { limit: 30 });
  assert.equal(reads.length, 2, 'read again');
});

function assignedFunction(name) {
  const ast = ts.createSourceFile('bridge.js', client, ts.ScriptTarget.Latest, true);
  let found;
  (function visit(node) {
    if (ts.isBinaryExpression(node) && node.left.getText(ast) === name) found = node.right.getText(ast);
    ts.forEachChild(node, visit);
  })(ast);
  assert.ok(found, name);
  return found;
}

test('AgentListConversations hands the page and its counts, and no server path', () => {
  const asked = [];
  const sandbox = {
    trim: value => String(value ?? '').trim(),
    bridgeCallerRefusal: () => null,
    withCallerUserId: options => options,
    resolveWorkspaceRoot: () => '/srv/convertigo/workspace',
    normalizeUserKey: () => 'forms-user--1',
    normalizeProvider: value => value,
    boolValue: (value, fallback) => (value === '' || value == null ? fallback : String(value) === 'true'),
    normalizeSkillProfile: () => 'nocode',
    listConversationSummaries: (...args) => { asked.push(plain(args)); return { conversations: [{ conversationId: 'agent-1' }], total: 40, totalAll: 41, archivedCount: 1, offset: 30, limit: 30, hasMore: true, nextOffset: 31 }; }
  };
  vm.runInNewContext('var listConversations = ' + assignedFunction('C8O.assistantAgentBridge.listConversations'), sandbox);
  const result = plain(sandbox.listConversations({ provider: '', userId: 'forms-user', targetProject: 'frm1', query: 'congés', archived: 'false', conversationId: '', limit: '30', offset: '30' }));
  assert.deepEqual(asked[0].slice(0, 5), ['/srv/convertigo/workspace', 'forms-user--1', 'all', 'nocode', false]);
  assert.deepEqual(asked[0][5], { project: 'frm1', query: 'congés', archived: 'false', conversationId: '', limit: '30', offset: '30' });
  assert.deepEqual(Object.keys(result).sort(), ['archivedCount', 'conversations', 'hasMore', 'limit', 'nextOffset', 'offset', 'ok', 'provider', 'total', 'totalAll', 'userKey']);
  assert.ok(!JSON.stringify(result).includes('/srv/'), 'no workspaceRoot or conversationsRoot any more');
});

test('the sequence passes the page, the search and the filters to the list', () => {
  const yaml = read('_c8oProject/sequences/AgentListConversations.yaml');
  for (const name of ['limit', 'offset', 'query', 'archived', 'conversationId']) {
    assert.match(yaml, new RegExp('\\n\u2193' + name + ' \\[variables\\.RequestableVariable-\\d+\\]: \\n'), name + ' declared, with its trailing space');
    assert.match(yaml, new RegExp(name + ': typeof ' + name + ' === "undefined" \\? "" : ' + name), name + ' passed');
  }
});

// A conversation without a live state (engine or Studio restarted, session ended) is rebuilt from its record when it is
// resumed, then its record is written again from that state.
test('a conversation resumed from its record keeps its pin and archive marks', () => {
  const id = value => String(value ?? '').trim();
  const resumed = marks => {
    const files = new Map([['/ws/c1/conversation.json', JSON.stringify(conversation(1, marks))]]);
    const sandbox = {
      trim: id, now: () => 5, File: function (path) { this.path = String(path); },
      resolveWorkspaceRoot: () => '/ws', normalizeUserKey: () => 'studio', normalizeConversationId: id, makeConversationId: () => 'new',
      normalizeProvider: id, conversationDirectory: () => '/ws/c1', addArrayValue: list => list, isConversationScopedCodexHome: () => false,
      sanitizeCodexHome: id, isResidentProvider: () => true, normalizeModel: (_provider, model) => id(model), normalizeReasoningEffort: id,
      normalizeSkillProfile: () => 'studio', savedNoCodeContext: () => null, normalizeEditProfile: id, savedBridgeUrl: id,
      defaultMcpEndpoint: () => '', filePath: id, conversationRecordFile: dir => dir + '/conversation.json',
      conversationTranscriptFile: dir => dir + '/transcript.md', conversationSummaryFile: dir => dir + '/summary.md',
      conversationTitleFromText: id, normalizeAssistantLanguage: id, detectLanguage: () => 'en', extractUserMessage: id,
      answerForPanel: (_state, text) => text, maskStateSecrets: () => false, maskSecretText: (_state, text) => text,
      panelWarnings: (_state, warnings) => warnings, panelPlan: (_state, plan) => plan,
      readConversationRecord: () => JSON.parse(files.get('/ws/c1/conversation.json')),
      readJsonFile: file => (files.has(file.path) ? JSON.parse(files.get(file.path)) : null),
      writeJsonFile: (file, record) => files.set(file.path, JSON.stringify(record))
    };
    vm.runInNewContext(backendParts(['createState', 'writeConversationRecord'], []), sandbox);
    sandbox.writeConversationRecord(sandbox.createState({ threadid: 'agent-001', provider: 'convertigo' }));
    const record = JSON.parse(files.get('/ws/c1/conversation.json'));
    assert.equal(record.title, 'Conversation 1');
    return [record.pinned, record.archived];
  };
  assert.deepEqual(resumed({ pinned: true }), [true, false]);
  assert.deepEqual(resumed({ archived: true }), [false, true]);
  assert.deepEqual(resumed({}), [false, false]);
});
