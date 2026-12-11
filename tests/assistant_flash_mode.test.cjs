// The Flash mode of the No Code panel: with its switch on, the first message of a new conversation goes to AgentFlashForm,
// which runs the form generator of lib_ConvertigoMCP (nocode_form_generate) in one call instead of an agent turn. The
// server passes the user's No Code token and, on a server with one gateway key per user, the handle of the user's key;
// a created form or application is recorded as a conversation (transcript: the request and what Flash did) whose first
// agent turn gets a note of it. The panel counts the seconds in a card, opens the result, makes the recorded
// conversation the current one, and offers the agent for what Flash declines. Its texts come from the t() tables.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, backendParts } = require('./helpers/assistant-source.cjs');

const plain = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

// ---- server: AgentFlashForm ----------------------------------------------------------------------------------------

// What the generator answers when it names its model (MCP 0.3.0-beta.79 and later): the panel's DeepSeek refused for the key,
// the form written by Mistral Large 4.
const CREATED_FALLBACK = { status: 'created', id: 'form-43', route: 'form', attempts: 1, durationMs: 4200, summary: { name: 'Sondage cantine', pages: 1, fields: 5, sections: 0, language: 'fr' },
  model: 'mistral/mistral-large-4', modelLabel: 'Mistral Large 4', reasoning: 'medium',
  modelFallback: { from: 'mistral/deepseek-v4-1-flash-1017', to: 'mistral/mistral-large-4', reason: 'HTTP 403: tier_not_allowed: not available in your subscription tier' },
  usage: { model: 'mistral/mistral-large-4', requests: 2, inputTokens: 11664, cachedTokens: 10752, outputTokens: 422, cost: 0.0023, keySource: 'server' } };

const SERVER = backendParts(['flashNumber', 'flashBaseTables', 'flashTableList', 'flashEntities', 'flashModelFallback', 'flashAnswer', 'flashFill', 'flashSummaryFacts', 'flashSummaryText', 'flashDataNote', 'flashSpecNote', 'flashAgentNote',
  'recordFlashConversation', 'claimFlashPrewarm', 'flashFormFromScope', 'noCodeConversationContext', 'flashConversationContext'], ['FLASH_GENERATOR_PROJECT', 'FLASH_GENERATOR_SEQUENCE', 'FLASH_TEXTS', 'FLASH_NOTE_CREATED']);

function server({ scope = {}, answers = [], userKeys = false, keyAnswer = { ok: true, handle: 'lib_ConvertigoAssistant.gatewayKey.abcdef0123456789' }, tokens = ['tok-1', 'tok-2'], spare = '' } = {}) {
  const calls = [], forgotten = [], transcript = [], saved = [], keyCalls = [], takes = [], bridge = [], marks = [];
  const secrets = { 'handle-1': tokens[0], 'handle-2': tokens[1] };
  let handles = ['handle-1', 'handle-2'];
  const context = {
    trim: value => String(value ?? '').trim(),
    now: () => 1795200000000,
    log: { warn: () => {} },
    bridgeCallerRefusal: () => null,
    noCodeAgentRefusal: () => null,
    sequenceScopeValue: (s, name) => (s[name] == null ? '' : String(s[name])),
    withCallerUserId: options => Object.assign({}, options, { userId: 'alice@example.com' }),
    userGatewayKeysOn: options => userKeys && options.agentProfile === 'nocode',
    userGatewayKeyHandle: (options, fetch, margin) => { keyCalls.push({ options: plain(options), fetch, margin }); return keyAnswer; },
    GATEWAY_KEY_TURN_MARGIN_MS: 300000,
    noCodeMcpTokenHandle: () => handles[0] || '',
    sharedSecretGet: handle => secrets[handle] || '',
    forgetNoCodeMcpToken: (options, token) => { forgotten.push(token); handles = handles.slice(1); },
    callLocalSequence: (project, sequence, vars) => {
      calls.push({ project, sequence, vars: plain(vars) });
      const answer = answers.shift();
      if (!answer) throw new Error('no answer for ' + sequence);
      return answer;
    },
    sequencePayload: response => response,
    catalogArray: value => (Array.isArray(value) ? value : []),
    findCatalogValue: (root, names) => root && root[names[0]],
    createState: options => ({ threadid: options.threadid || 'conv-flash-1', userId: options.userId, provider: options.provider || 'vibe', language: options.language || 'fr', created: plain(options) }),
    // the user's spare Vibe (tests/assistant_prewarm.test.cjs): offered once; spare: Error makes the take fail
    takePrewarmedConversation: options => {
      takes.push(plain(options));
      if (spare instanceof Error) throw spare;
      const taken = spare; spare = ''; return taken;
    },
    normalizeProvider: value => String(value || '').trim().toLowerCase(),
    providerSequence: (provider, action) => 'agent_vibe_' + action,
    agentStartPayload: (state, options, provider, install) => ({ handle: state.threadid, conversationId: state.threadid, model: options.model || '', install: install ? 'true' : 'false' }),
    bridgeCall: (state, sequence, payload, timeout, background) => { bridge.push({ sequence, payload: plain(payload), timeout, background, saved: saved.length }); return { ok: true, status: 'background' }; },
    sendMark: name => marks.push(name),
    ensureState: state => state,
    normalizeAssistantLanguage: value => String(value || '').slice(0, 2),
    appendTranscript: (state, role, content) => transcript.push({ role, content }),
    saveState: state => saved.push(plain(state))
  };
  vm.runInNewContext(SERVER, context);
  const run = () => plain(context.flashFormFromScope(Object.assign({ request: 'Fais un questionnaire de satisfaction', reasoning: 'medium', provider: 'convertigo', model: 'mistral-large-4' }, scope)));
  return { context, run, calls, forgotten, transcript, saved, keyCalls, takes, bridge, marks };
}

const CREATED = { status: 'created', id: 'form-42', route: 'form', attempts: 1, durationMs: 11400, summary: { name: 'Satisfaction', pages: 1, fields: 4, sections: 1, language: 'fr' },
  usage: { cost: 0.0031, keySource: 'server' } };

test('a created form: the generator with the user\'s token, then a conversation that keeps the exchange', () => {
  const s = server({ answers: [CREATED] });
  const out = s.run();
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].project + '.' + s.calls[0].sequence, 'lib_ConvertigoMCP.nocode_form_generate');
  assert.deepEqual(s.calls[0].vars, { token: 'tok-1', userId: 'alice@example.com', mode: 'create', __nolog: 'true', request: 'Fais un questionnaire de satisfaction', reasoning: 'medium',
    model: 'mistral-large-4' });
  assert.equal(out.status, 'created');
  assert.equal(out.formId, 'form-42');
  assert.equal(out.sections, 1);
  assert.equal(out.costUsd, 0.0031);
  assert.equal(out.threadid, 'conv-flash-1');
  assert.deepEqual(s.transcript, [
    { role: 'user', content: 'Fais un questionnaire de satisfaction' },
    { role: 'assistant', content: '⚡ Flash a créé le formulaire « Satisfaction » en 11 s : 1 page, 4 champs. Il est ouvert dans l’éditeur.' }
  ]);
  const state = s.saved[0];
  assert.equal(state.status, 'completed');
  assert.equal(state.answerIsFinal, true);
  assert.equal(state.created.provider, 'convertigo');
  assert.equal(state.created.agentProfile, 'nocode');
  assert.match(state.flashNote, /Flash mode of the panel created the No Code form "Satisfaction" \(id form-42, 1 pages, 4 fields\)/);
  assert.match(state.flashNote, /change it with nocode-form-edit; never create it again/);
});

test('a data application is summed up with its tables and its base', () => {
  const s = server({ answers: [{ status: 'created', id: 'app-7', route: 'app', durationMs: 16000, summary: { name: 'Prêts', pages: 5, tables: 1, base: 'Prêts de matériel' },
    base: { id: 2180, name: 'Prêts de matériel' }, tables: [{ id: 5721, name: 'Prêts', created: true }], usage: {} }] });
  const out = s.run();
  assert.equal(out.route, 'app');
  assert.equal(s.transcript[1].content, '⚡ Flash a créé l’application « Prêts » en 16 s : 5 pages, 1 table dans la base no-code « Prêts de matériel ». Elle est ouverte dans l’éditeur.');
  assert.match(s.saved[0].flashNote, /data application "Prêts" \(id app-7, 5 pages, 1 tables in the no-code database "Prêts de matériel"\)/);
  assert.match(s.saved[0].flashNote, /Its data is in the no-code database "Prêts de matériel" \(id 2180\), in Prêts \(table id 5721, new\); use these ids for its data, with no catalog search and no read of the empty tables before adding rows\./);
  assert.match(s.saved[0].flashNote, /Its outline \(tables, the data, inputs and buttons of each page\) is in the turn context: start from it, read with nocode-form-get only the parts you need/);
});

// test-nocode 10/12: the note said "new and empty tables" of a table an earlier « Suivi de projets » had filled, and named
// neither the fields nor the model. It now says what Flash wrote and each table as it is.
test('the note of a data application says its spec, its model, and each table as it is: new and empty, or reused with its rows', () => {
  const s = server({ answers: [{ status: 'created', id: 'app-8', route: 'app', durationMs: 19000, model: 'mistral/deepseek-v4-1-flash-1017', modelLabel: 'DeepSeek V4.1 Flash',
    summary: { name: 'Suivi de projets', pages: 5, tables: 1, base: 'Suivi de projets 2' },
    base: { id: 3001, name: 'Suivi de projets 2', created: true, insteadOf: 'Suivi de projets' },
    baseNote: 'The application has a base of its own, Suivi de projets 2: base Suivi de projets already has a table Projets (6895) whose primary field is Projet.',
    tables: [{ id: 7001, name: 'Projets', created: true, rows: 0, columns: ['Nom du projet', 'Client', 'Statut'] }],
    entities: [{ name: 'projet', fields: ['Nom du projet:text*', 'Client:text', 'Statut:single_select'], screens: ['list', 'form', 'detail', 'dashboard'] }], usage: {} }] });
  s.run();
  const note = s.saved[0].flashNote;
  assert.match(note, /from the user's request "Fais un questionnaire de satisfaction", with DeepSeek V4\.1 Flash\. It is valid/);
  assert.match(note, /Flash wrote it from this spec \(fields as Name:type, \* mandatory, the first text field is the primary field\): projet \[Nom du projet:text\*, Client:text, Statut:single_select\] with screens list, form, detail, dashboard\. Flash writes no row\./);
  assert.match(note, /database "Suivi de projets 2" \(id 3001\), a base of its own: The application has a base of its own, Suivi de projets 2: base Suivi de projets already has a table Projets \(6895\) whose primary field is Projet\., in Projets \(table id 7001, new, empty; columns Nom du projet, Client, Statut\); use these ids for its data, with no catalog search and no read of the empty tables before adding rows\./);
  // a table reused with rows: never "empty", and its rows may be read
  const reused = server({ answers: [{ status: 'created', id: 'app-9', route: 'app', durationMs: 9000, summary: { name: 'Prêts', pages: 2, tables: 1, base: 'Prêts' },
    base: { id: 2180, name: 'Prêts' }, tables: [{ id: 5721, name: 'Prêts', created: false, rows: 6 }], usage: {} }] });
  reused.run();
  assert.match(reused.saved[0].flashNote, /in Prêts \(table id 5721, reused, 6 rows already in it\); use these ids for its data, with no catalog search\. /);
  assert.doesNotMatch(reused.saved[0].flashNote, /empty/);
});

test('the panel\'s model goes to the generator; the model it wrote with is answered, said and recorded', () => {
  const s = server({ scope: { model: 'deepseek-v4-1-flash-1017', reasoning: 'medium' }, answers: [CREATED_FALLBACK] });
  const out = s.run();
  assert.equal(s.calls[0].vars.model, 'deepseek-v4-1-flash-1017', 'the alias the Agent Bridge shows, as the panel sends it');
  assert.equal(s.calls[0].vars.reasoning, 'medium', 'the generator maps the effort per model');
  assert.equal(out.model, 'mistral/mistral-large-4');
  assert.equal(out.modelLabel, 'Mistral Large 4');
  assert.deepEqual(out.modelFallback, CREATED_FALLBACK.modelFallback);
  assert.equal(out.requests, 2);
  assert.equal(s.transcript[1].content, '⚡ Flash a créé le formulaire « Sondage cantine » en 4 s avec Mistral Large 4 : 1 page, 5 champs. Il est ouvert dans l’éditeur.');
  const flash = s.saved[0].flash;
  assert.deepEqual(flash, { model: 'mistral/mistral-large-4', modelLabel: 'Mistral Large 4', requestedModel: 'deepseek-v4-1-flash-1017', modelFallback: CREATED_FALLBACK.modelFallback,
    reasoning: 'medium', durationMs: 4200, requests: 2, inputTokens: 11664, cachedTokens: 10752, outputTokens: 422, costUsd: 0.0023, keySource: 'server',
    formId: 'form-43', formName: 'Sondage cantine', route: 'form' });
  assert.equal(s.saved[0].created.model, 'deepseek-v4-1-flash-1017', 'the conversation goes on with the panel\'s model');
  // a resumed call sends no model: the job keeps the one it started with
  const resumed = server({ scope: { jobId: 'gen-1', model: 'deepseek-v4-1-flash-1017' }, answers: [CREATED] });
  resumed.run();
  assert.equal(resumed.calls[0].vars.model, undefined);
  // an older generator names no model: the summary says none
  assert.equal(server().context.flashSummaryText({ route: 'form', formName: 'S', formId: 'f', pages: 1, fields: 1, tables: 0, base: '', durationMs: 900, model: '', modelLabel: '' }, 'en'),
    '⚡ Flash created the form "S" in 1 s: 1 page, 1 field. It is open in the editor.');
  assert.equal(server().context.flashSummaryText({ route: 'form', formName: 'S', formId: 'f', pages: 1, fields: 1, tables: 0, base: '', durationMs: 900, modelLabel: 'DeepSeek V4.1 Flash' }, 'en'),
    '⚡ Flash created the form "S" in 1 s with DeepSeek V4.1 Flash: 1 page, 1 field. It is open in the editor.');
});

test('the summary follows the language of the conversation', () => {
  const s = server();
  const answer = { route: 'form', formName: 'Survey', formId: 'f', pages: 2, fields: 1, tables: 0, base: '', durationMs: 900 };
  assert.equal(s.context.flashSummaryText(answer, 'en'), '⚡ Flash created the form "Survey" in 1 s: 2 pages, 1 field. It is open in the editor.');
  assert.equal(s.context.flashSummaryText(answer, 'es'), '⚡ Flash creó el formulario «Survey» en 1 s: 2 páginas, 1 campo. Está abierto en el editor.');
  assert.equal(s.context.flashSummaryText(answer, 'it'), '⚡ Flash ha creato il modulo «Survey» in 1 s: 2 pagine, 1 campo. È aperto nell’editor.');
  assert.equal(s.context.flashSummaryText(answer, 'de'), s.context.flashSummaryText(answer, 'fr'));
  // test-nocode 11/12: "Il est ouvert" was said of an application
  const app = { route: 'app', formName: 'Visites', formId: 'f', pages: 2, fields: 0, tables: 1, base: '', durationMs: 900, model: '', modelLabel: '' };
  assert.equal(s.context.flashSummaryText(app, 'fr'), '⚡ Flash a créé l’application « Visites » en 1 s : 2 pages, 1 table. Elle est ouverte dans l’éditeur.');
  assert.equal(s.context.flashSummaryText(app, 'es'), '⚡ Flash creó la aplicación «Visites» en 1 s: 2 páginas, 1 tabla. Está abierta en el editor.');
  assert.equal(s.context.flashSummaryText(app, 'it'), '⚡ Flash ha creato l’applicazione «Visites» in 1 s: 2 pagine, 1 tabella. È aperta nell’editor.');
  assert.equal(s.context.flashSummaryText(app, 'en'), '⚡ Flash created the application "Visites" in 1 s: 2 pages, 1 table. It is open in the editor.');
});

test('on a server with one gateway key per user, the user\'s key goes with the call, and nothing runs without it', () => {
  const s = server({ userKeys: true, answers: [CREATED] });
  s.run();
  assert.equal(s.calls[0].vars.gatewayKeyHandle, 'lib_ConvertigoAssistant.gatewayKey.abcdef0123456789');
  assert.deepEqual(s.keyCalls, [{ options: { userId: 'alice@example.com' }, fetch: true, margin: 300000 }]);

  const refused = server({ userKeys: true, keyAnswer: { ok: false, code: 'budget_exceeded' } });
  const out = refused.run();
  assert.equal(out.status, 'error');
  assert.equal(out.error.code, 'budget_exceeded');
  assert.equal(refused.calls.length, 0);
});

test('running answers no conversation; the next call sends the jobId with the request', () => {
  const s = server({ answers: [{ status: 'running', jobId: 'gen-1', stage: 'repair', attempts: 2, elapsedMs: 38000 }] });
  const out = s.run();
  assert.equal(out.status, 'running');
  assert.equal(out.jobId, 'gen-1');
  assert.equal(out.stage, 'repair');
  assert.equal(s.saved.length, 0);
  const resumed = server({ scope: { jobId: 'gen-1' }, answers: [CREATED] });
  resumed.run();
  assert.equal(resumed.calls[0].vars.jobId, 'gen-1');
  assert.equal(resumed.calls[0].vars.request, undefined, 'the generator resumes the job, it does not start another');
  assert.equal(resumed.transcript[0].content, 'Fais un questionnaire de satisfaction', 'the transcript keeps the request the panel sent again');
});

test('a declined or failed request starts no conversation', () => {
  for (const answer of [{ status: 'declined', kind: 'clarify', reason: 'Dites-moi quoi construire.' }, { status: 'error', error: { code: 'gateway_budget', message: 'Budget' } }]) {
    const s = server({ answers: [answer] });
    const out = s.run();
    assert.equal(out.threadid, undefined);
    assert.equal(s.saved.length, 0);
    assert.equal(out.status, answer.status);
  }
});

test('a token refused before anything was generated is replaced once; after a generation, never', () => {
  const s = server({ answers: [{ status: 'error', error: { code: 'auth_required' } }, CREATED] });
  const out = s.run();
  assert.equal(out.status, 'created');
  assert.deepEqual(s.forgotten, ['tok-1']);
  assert.deepEqual(s.calls.map(c => c.vars.token), ['tok-1', 'tok-2']);

  const late = server({ answers: [{ status: 'error', attempts: 1, error: { code: 'auth_required' } }] });
  assert.equal(late.run().status, 'error');
  assert.equal(late.calls.length, 1, 'no second generation');
});

test('the tables of the designated base are read with the user\'s token and sent to the generator', () => {
  const catalog = { tables: [{ id: 12, path: 'Ventes~>Clients', columns: [{ name: 'Nom', type: 'text' }, { name: 'Statut', type: 'single_select', options: [{ value: 'Actif' }, { value: 'Inactif' }] }] }] };
  const s = server({ scope: { baseId: '77' }, answers: [catalog, CREATED] });
  s.run();
  assert.equal(s.calls[0].sequence, 'tools_nocode_baserow_catalog_list');
  assert.deepEqual(s.calls[0].vars, { token: 'tok-1', includeColumns: 'true', databaseId: '77', __nolog: 'true' });
  assert.deepEqual(JSON.parse(s.calls[1].vars.tables), [{ id: 12, path: 'Ventes~>Clients', columns: [{ name: 'Nom', type: 'text', options: [] }, { name: 'Statut', type: 'single_select', options: ['Actif', 'Inactif'] }] }]);
});

// test-nocode 11/12 (D1): a Flash conversation reopened after a reload, before any agent turn, had "nocodeContext": null in
// its record: the panel showed "Contexte non enregistré", greyed its input, and the conversations of the application did
// not list it. Flash now records the application it created as the context of its conversation.
test('the conversation Flash records is about the application it created', () => {
  const form = server({ answers: [CREATED] });
  form.run();
  assert.deepEqual({ formId: form.saved[0].nocodeContext.formId, formName: form.saved[0].nocodeContext.formName }, { formId: 'form-42', formName: 'Satisfaction' });
  assert.deepEqual({ formId: form.saved[0].flash.formId, formName: form.saved[0].flash.formName, route: form.saved[0].flash.route }, { formId: 'form-42', formName: 'Satisfaction', route: 'form' });
  const app = server({ answers: [{ status: 'created', id: '1796982359988', route: 'app', durationMs: 14000, summary: { name: 'Suivi des prêts de matériel', pages: 3, tables: 1, base: 'Prêts' },
    base: { id: 2180, name: 'Prêts' }, tables: [{ id: 7143, name: 'Prêts', created: true }], usage: {} }] });
  app.run();
  assert.equal(app.saved[0].nocodeContext.formId, '1796982359988');
  assert.equal(app.saved[0].nocodeContext.formName, 'Suivi des prêts de matériel');
  assert.equal(app.saved[0].flash.route, 'app');
});

test('a Flash conversation recorded without its application gets it back from its note, whatever reads the record', () => {
  const parts = backendParts(['savedNoCodeContext', 'noCodeConversationContext', 'flashConversationContext'], ['FLASH_NOTE_CREATED']);
  const context = { trim: value => String(value ?? '').trim(), normalizeSkillProfile: record => record.skillProfile || 'generalist' };
  vm.runInNewContext(parts, context);
  // the record of a conversation Flash made before this fix, as written on test-nocode: no context, no flash.formId
  const made = server({ answers: [{ status: 'created', id: '1796982359988', route: 'app', durationMs: 14000, summary: { name: 'Suivi "prêts" (matériel), 2 pages', pages: 3, tables: 1, base: 'Prêts' },
    base: { id: 2180, name: 'Prêts' }, tables: [{ id: 7143, name: 'Prêts', created: true }], usage: {} }] });
  made.run();
  const old = Object.assign({}, made.saved[0], { skillProfile: 'nocode', nocodeContext: null });
  old.flash = Object.assign({}, old.flash);
  delete old.flash.formId; delete old.flash.formName; delete old.flash.route;
  const restored = plain(context.savedNoCodeContext(old));
  assert.equal(restored.formId, '1796982359988');
  assert.equal(restored.formName, 'Suivi "prêts" (matériel), 2 pages', 'the name as the note quotes it, with its own quotes and commas');
  assert.equal(restored.pageId, '', 'the application, no page of it');
  const form = server({ answers: [CREATED] });
  form.run();
  assert.equal(context.savedNoCodeContext(Object.assign({}, form.saved[0], { skillProfile: 'nocode', nocodeContext: null, flash: null })).formId, 'form-42');
  // what a turn recorded wins; a conversation Flash did not start, or one of the Studio, gets nothing
  const turned = Object.assign({}, old, { nocodeContext: { formId: 'other-form', formName: 'Autre' } });
  assert.equal(context.savedNoCodeContext(turned).formId, 'other-form');
  assert.equal(context.savedNoCodeContext({ skillProfile: 'nocode', nocodeContext: null, flashNote: '', flash: null }), null);
  assert.equal(context.savedNoCodeContext(Object.assign({}, old, { skillProfile: 'generalist' })), null);
  // once the note went to the agent (its first turn), the application Flash created stays the fallback
  assert.equal(context.savedNoCodeContext({ skillProfile: 'nocode', nocodeContext: null, flashNote: '', flash: { formId: 'form-9', formName: 'Neuf' } }).formName, 'Neuf');
});

test('the lists and the reopening of a conversation read its application through savedNoCodeContext; the list cache is a new one', () => {
  const source = read('js/agent_bridge_client.js');
  assert.match(source, /function conversationListEntry\(record, providerFilter\) \{\n\s*var provider = [^\n]*\n\s*var resourceContext = savedNoCodeContext\(record\);/);
  assert.match(source, /nocodeContext: record \? savedNoCodeContext\(record\) : null,/);
  assert.match(source, /var CONVERSATION_LIST_CACHE = "lib_ConvertigoAssistant\.conversationList\.v2";/, 'the entries cached without the application are not served again');
});

// test-nocode 11/12 (D2): the first turn after Flash started a Vibe of its own (18.8 s, and a user_limit stop of another
// conversation) beside the user's live spare: only a message without a conversation id takes the spare, and Flash had
// made that id. The conversation Flash records now is the spare's.
test('the conversation Flash records takes the user\'s spare Vibe, and tells the Bridge it is a conversation now', () => {
  const s = server({ answers: [CREATED], spare: 'agent-spare-1' });
  const out = s.run();
  assert.equal(out.threadid, 'agent-spare-1', 'the conversation is the prewarmed one: its first turn finds its process running');
  assert.equal(s.saved[0].threadid, 'agent-spare-1');
  assert.deepEqual(s.takes.map(o => [o.userId, o.provider, o.skillProfile, o.threadid]), [['alice@example.com', 'convertigo', 'nocode', undefined]], 'asked as a new No Code conversation of the user and of the panel\'s agent');
  assert.equal(s.bridge.length, 1);
  assert.equal(s.bridge[0].sequence, 'agent_vibe_start');
  assert.equal(s.bridge[0].background, true, 'Flash does not wait for it');
  assert.equal(s.bridge[0].payload.conversationId, 'agent-spare-1');
  assert.equal(s.bridge[0].payload.prewarm, undefined, 'a start without the prewarm mark: the Bridge applies the conversation\'s idle time, and the next spare does not replace it');
  assert.equal(s.bridge[0].payload.install, 'false');
  assert.equal(s.bridge[0].saved, 1, 'after the conversation is saved');
  assert.deepEqual(s.marks, ['prewarm/flash']);
});

test('without a spare, or when it cannot be taken, Flash records its conversation as before and starts nothing', () => {
  const none = server({ answers: [CREATED] });
  assert.equal(none.run().threadid, 'conv-flash-1');
  assert.equal(none.takes.length, 1);
  assert.equal(none.bridge.length, 0);
  const failing = server({ answers: [CREATED], spare: new Error('store unavailable') });
  assert.equal(failing.run().threadid, 'conv-flash-1');
  assert.equal(failing.saved.length, 1);
  assert.equal(failing.bridge.length, 0);
  const declined = server({ answers: [{ status: 'declined', kind: 'clarify', reason: 'Précisez.' }], spare: 'agent-spare-1' });
  declined.run();
  assert.equal(declined.takes.length, 0, 'a request Flash declined leaves the spare to the agent turn that follows');
});

test('the first agent turn of a Flash conversation gets the note once, the conversation record keeps it until then', () => {
  const source = read('js/agent_bridge_client.js');
  assert.match(source, /if \(!state\.slashCommand\.length && trim\(state\.flashNote\)\.length\) \{\n\s*question = String\(question\) \+ "\\n\\n" \+ state\.flashNote;\n\s*options\.Question = question;\n\s*state\.flashNote = "";\n\s*firstFlashTurn = true;\n\s*\}/);
  assert.match(source, /flashNote: String\(state\.flashNote \|\| ""\),/);
  assert.match(source, /flashNote: record \? String\(record\.flashNote \|\| ""\) : "",/);
});

test('AgentFlashForm is a sequence of an authenticated session', () => {
  assert.match(read('c8oProject.yaml'), /↓AgentFlashForm \[sequences\.GenericSequence\]: 🗏 sequences\/AgentFlashForm\.yaml\n/);
  const sequence = read('_c8oProject/sequences/AgentFlashForm.yaml');
  assert.match(sequence, /^accessibility: Hidden\nauthenticatedContextRequired: true\n/);
  assert.match(sequence, /C8O\.assistantAgentBridge\.flashFormFromSequenceScope\(this\)/);
  for (const name of ['request', 'jobId', 'language', 'baseId', 'userId', 'workspaceRoot', 'reasoning', 'provider', 'model']) {
    assert.match(sequence, new RegExp('\\n↓' + name + ' \\[variables\\.RequestableVariable-\\d+\\]: \\n'), name);
  }
});

// ---- panel ---------------------------------------------------------------------------------------------------------

const METHODS = ['t', 'flashText', 'flashCount', 'flashAvailable', 'flashOn', 'toggleFlash', 'flashTime', 'flashNotApplicable', 'flashSwitchClass',
  'flashSwitchTitle', 'flashShouldHandle', 'flashInConversation', 'answerSourceShown', 'answerSourceText', 'answerSourceTitle', 'flashReasoning', 'flashModelPlan', 'flashModelName', 'flashWritingText',
  'flashResult', 'runFlash', 'flashErrorText', 'flashDone', 'onFlashCta', 'flashConsumeNote', 'getFormsConversationContext', 'getFormsCatalogContext', 'getFormsContextSummary'];
const pageAst = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
const members = pageAst.statements[0].members.filter(m => m.name && METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(members.map(m => m.name.getText(pageAst)).sort(), [...METHODS].sort());
const pageSandbox = { setInterval: () => 1, clearInterval: () => {} };
vm.runInNewContext(ts.transpileModule('class View { ' + members.map(m => m.getText(pageAst)).join('\n') + ' }; this.View = View;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, pageSandbox);

function page(language = 'fr', answers = []) {
  const p = new pageSandbox.View();
  p.global = { currentLanguage: () => language };
  p.local = { Messages: [], AgentProvider: 'convertigo', AgentModel: 'mistral-large-4', AgentReasoningEffort: 'medium' };
  p.flashModeValue = true;
  p.flashModeThread = p.local.Messages; // the switch holds for the conversation where it was turned on (b.62)
  p.agentUiLanguage = () => language;
  p.calls = [];
  p.updates = [];
  p.submitted = [];
  p.isEmbeddedInC8Oforms = () => true;
  p.isEmbeddedNoCodeAgent = () => true;
  p.getAgentContextUserId = () => 'alice@example.com';
  p.tick = () => {};
  p.scrollChatBottom = () => {};
  p.feedbackCard = (variant, title, message, actions) => ({ variant, title, message, actions, type: 'feedback' });
  p.notifyC8OformsFormUpdated = (detail, id) => p.updates.push(plain(detail));
  p.chatfooter = { getImageFiles: () => [], getAttachFiles: () => [], getQuestionText: () => p.typing || '', setQuestionText: text => p.submitted.push(text), submitQuestionFromUI: () => {} };
  p.c8o = { callJsonObject: (name, params) => {
    p.calls.push({ name, params: plain(params) });
    const answer = answers.shift();
    return { async: () => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ result: answer })) };
  } };
  return p;
}

test('Flash takes the first message of a new conversation only', () => {
  const p = page();
  assert.equal(p.flashShouldHandle('Un questionnaire de satisfaction'), true);
  assert.equal(p.flashShouldHandle('/mesures'), false, 'a slash command');
  assert.equal(p.flashShouldHandle('   '), false);
  p.chatfooter.getAttachFiles = () => ['liste.xlsx'];
  assert.equal(p.flashShouldHandle('Importe ce fichier'), false, 'an attachment goes to the agent');
  p.chatfooter.getAttachFiles = () => [];
  p.local.Messages.push({ type: 'user', msg: 'déjà là' });
  assert.equal(p.flashShouldHandle('Un formulaire'), false, 'not after a message of the user');
  p.local.Messages[0].flashDeclined = true;
  assert.equal(p.flashShouldHandle('Un formulaire de contact'), true, 'a request Flash declined can be rephrased');
  p.local.AgentConversationResumed = true;
  assert.equal(p.flashShouldHandle('Un formulaire'), false, 'a reopened conversation');
  const off = page();
  off.flashModeValue = false;
  assert.equal(off.flashShouldHandle('Un formulaire'), false);
  const bypass = page();
  bypass.local.FlashBypassOnce = true;
  assert.equal(bypass.flashShouldHandle('Un formulaire'), false, 'the request handed to the agent');
  assert.equal(bypass.flashShouldHandle('Un formulaire'), true, 'once');
});

test('a created form: the card sums it up, the form opens, the recorded conversation becomes the current one', async () => {
  const p = page('fr', [
    { status: 'running', jobId: 'gen-1', stage: 'repair', attempts: 2 },
    { status: 'created', formId: 'form-42', formName: 'Satisfaction', pages: 1, fields: 4, route: 'form', threadid: 'conv-flash-1' }
  ]);
  p.runFlash('Un questionnaire de satisfaction');
  const card = p.local.Messages[1];
  assert.equal(p.local.Messages[0].msg, 'Un questionnaire de satisfaction');
  assert.equal(card.title, 'En cours · 0 s');
  assert.equal(p.flashNotApplicable(), 'Used', 'while Flash runs');
  assert.equal(card.message, 'Écriture du formulaire (Mistral Large 4, effort medium)…');
  await flush();
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[0].name, 'lib_ConvertigoAssistant.AgentFlashForm');
  assert.deepEqual(p.calls[0].params, { request: 'Un questionnaire de satisfaction', userId: 'alice@example.com', reasoning: 'medium', provider: 'convertigo', model: 'mistral-large-4', language: 'fr' },
    'the panel language: the summary of the recorded conversation is written in it');
  assert.deepEqual(p.calls[1].params, { request: 'Un questionnaire de satisfaction', jobId: 'gen-1', userId: 'alice@example.com', provider: 'convertigo', model: 'mistral-large-4', reasoning: 'medium' });
  assert.equal(card.state, 'ready');
  assert.equal(card.title, 'Formulaire créé en 1 s', 'the badge of the card carries the bolt');
  assert.equal(card.message, '« Satisfaction » : 1 page, 4 champs. Il est ouvert dans l’éditeur ; vos prochains messages vont à Tigo pour le modifier.');
  assert.equal(p.local.Conversation, 'conv-flash-1');
  assert.equal(p.flashConsumeNote(), '', 'the server keeps the note of a recorded conversation');
  assert.equal(p.updates[0].formId, 'form-42');
  assert.equal(p.updates[0].toolName, 'nocode-form-generate');
  assert.equal(p.flashShouldHandle('Ajoute un champ téléphone'), false, 'the next message goes to the agent');
  assert.equal(p.flashNotApplicable(), 'Used');
  assert.equal(p.flashSwitchClass(), 'agent-confirm-switch agent-flash-switch is-on is-inapplicable', 'greyed, the preference kept on');
  assert.equal(p.flashSwitchTitle(), 'Flash utilisé : la suite passe par Tigo');
  assert.equal(p.flashOn(), true);
});

test('right after Flash, the header names the application it opened, whatever the panel held before', async () => {
  // what the panel held before: a conversation without recorded context, one bound to another application, or a choice
  // made in the picker (bench tb83 and test-nocode 11/12: "Aucune application sélectionnée", or the other application, until a reload)
  const before = [
    { FormsContextMissing: true, Conversation: 'conv-old', NoCodeSelectedKind: '' },
    { FormsConversationContext: { formId: 'form-1', formName: 'Congés' }, Conversation: 'conv-old', NoCodeSelectedKind: 'form', NoCodeSelectedFormId: 'form-1', NoCodeSelectedFormName: 'Congés', NoCodeSelectedPageName: 'Demande' },
    { NoCodeContextSelectionTouched: true, NoCodeSelectedKind: '', Conversation: 'conv-old', FormsConversationContext: null }
  ];
  for (const held of before) {
    const p = page('fr', [{ status: 'created', formId: 'form-42', formName: 'Demandes', pages: 3, tables: 1, base: 'Demandes', route: 'app', threadid: 'conv-flash-9' }]);
    Object.assign(p.local, held);
    p.host = { formId: 'form-1', currentRoute: '/editor/form-1' };
    p.getAgentHostContextObject = () => p.host;
    p.getFormsUxText = key => (key === 'none' ? 'Aucune application sélectionnée' : key);
    p.runFlash('Une application pour suivre les demandes');
    await flush();
    assert.equal(p.getFormsContextSummary(), 'Demandes', JSON.stringify(held));
    assert.equal(p.local.Conversation, 'conv-flash-9');
    assert.deepEqual(plain(p.local.FormsConversationContext), { formId: 'form-42', formName: 'Demandes', selectionKind: 'form' });
    assert.equal(p.local.FormsContextMissing, false);
    assert.equal(p.local.NoCodeContextSelectionTouched, false, 'the host that opens the application leads again');
    assert.equal(p.local.NoCodeSelectedPageName, '');
    // the host then opens the application: it stays the one named
    p.host = { formId: 'form-42', currentRoute: '/editor/form-42' };
    assert.equal(p.getFormsCatalogContext(p.host).formId, 'form-42');
  }
});

test('the card names the model Flash writes with, and the one it fell back to', async () => {
  // the panel's DeepSeek: medium is not one of its efforts, Flash writes at high
  const p = page('fr', [
    { status: 'running', jobId: 'gen-1', stage: 'generate', attempts: 1, model: 'mistral/mistral-large-4', modelLabel: 'Mistral Large 4', reasoning: 'medium' },
    { status: 'created', formId: 'form-43', formName: 'Sondage cantine', pages: 1, fields: 5, route: 'form', threadid: 'conv-flash-2', model: 'mistral/mistral-large-4',
      modelLabel: 'Mistral Large 4', modelFallback: { from: 'mistral/deepseek-v4-1-flash-1017', to: 'mistral/mistral-large-4', reason: 'HTTP 403' } }
  ]);
  p.local.AgentModel = 'deepseek-v4-1-flash-1017';
  p.runFlash('Un sondage pour les parents sur la cantine');
  const card = p.local.Messages[1];
  assert.equal(card.message, 'Écriture du formulaire (DeepSeek V4.1 Flash, effort high)…');
  await flush();
  assert.equal(p.calls[0].params.model, 'deepseek-v4-1-flash-1017');
  assert.equal(card.title, 'Formulaire créé en 1 s avec Mistral Large 4');
  assert.equal(card.message, '« Sondage cantine » : 1 page, 5 champs. Il est ouvert dans l’éditeur ; vos prochains messages vont à Tigo pour le modifier. ' +
    'DeepSeek V4.1 Flash n’a pas répondu ou n’est pas accessible avec votre clé : Flash a utilisé Mistral Large 4.');

  // a model Flash does not know (another agent's): its default model, DeepSeek V4.1 Flash; every effort of the panel goes to the generator
  const other = page('en');
  other.local.AgentModel = 'gpt-5.5';
  other.local.AgentReasoningEffort = 'max';
  assert.equal(other.flashReasoning(), 'max');
  assert.deepEqual(plain(other.flashModelPlan('max')), { label: 'DeepSeek V4.1 Flash', effort: 'max' });
  assert.deepEqual(plain(other.flashModelPlan('medium')), { label: 'DeepSeek V4.1 Flash', effort: 'high' });
  assert.deepEqual(plain(other.flashModelPlan('')), { label: 'DeepSeek V4.1 Flash', effort: '' });
  other.local.AgentModel = 'mistral-large-4';
  assert.deepEqual(plain(other.flashModelPlan('max')), { label: 'Mistral Large 4', effort: 'max' });
  other.local.AgentModel = 'mistral/deepseek-v4-1-flash-1017';
  assert.deepEqual(plain(other.flashModelPlan('max')), { label: 'DeepSeek V4.1 Flash', effort: 'max' });
  assert.equal(other.flashWritingText('DeepSeek V4.1 Flash', ''), 'Writing the form (DeepSeek V4.1 Flash)…');
  assert.equal(other.flashModelName('mistral/zai-glm-5-3'), 'zai-glm-5-3');
});

test('without a recorded conversation, the first agent message carries the note once', async () => {
  const p = page('en', [{ status: 'created', formId: 'app-7', formName: 'Loans', pages: 5, tables: 1, base: 'Loans', route: 'app' }]);
  p.runFlash('Equipment loans with their list');
  await flush();
  const card = p.local.Messages[1];
  assert.equal(card.title, 'Application created in 1 s');
  assert.equal(card.message, '"Loans": 5 pages, 1 table in the no-code database « Loans ». It is open in the editor; your next messages go to Tigo to change it.');
  assert.equal(p.local.Conversation, undefined);
  const note = p.flashConsumeNote();
  assert.match(note, /^\[Context from the Tigo panel, not typed by the user: before this turn, the Flash mode of the panel created the No Code data application "Loans" \(id app-7/);
  assert.equal(p.flashConsumeNote(), '');
});

test('a declined request offers the agent, which gets the same request', async () => {
  const p = page('fr', [{ status: 'declined', kind: 'app', reason: 'Un circuit de validation entre plusieurs personnes dépasse Flash.' }]);
  p.runFlash('Un circuit de validation des congés');
  await flush();
  const card = p.local.Messages[1];
  assert.equal(card.title, 'Flash ne peut pas le faire seul');
  assert.equal(card.message, 'Un circuit de validation entre plusieurs personnes dépasse Flash. Tigo en mode agent peut s’en charger.');
  assert.deepEqual(plain(card.actions), [{ id: 'agent', label: 'Passer en mode agent', primary: true }, { id: 'dismiss', label: 'Reformuler' }]);
  assert.equal(p.flashNotApplicable(), '', 'a declined request leaves Flash on for a rephrased one');
  p.onFlashCta(card, { id: 'agent' });
  assert.equal(p.local.Messages.length, 0, 'the declined bubble and card leave the thread');
  p.local.Messages.push({ type: 'user', msg: 'Un circuit de validation des congés' });
  assert.equal(p.flashNotApplicable(), 'First_Only', 'greyed once the request went to the agent');
  assert.deepEqual(p.submitted, ['Un circuit de validation des congés']);
  assert.equal(p.local.FlashBypassOnce, true);
});

test('a refusal of the key, of the budget or of the session is said in the user\'s words', async () => {
  for (const [code, text] of [['gateway_budget', 'Le budget Tigo de ce compte est atteint.'], ['gateway_credential_missing', 'La clé Tigo de ce compte n’a pas pu être obtenue.'],
    ['auth_required', 'La session No Code a expiré : rechargez la page.']]) {
    const p = page('fr', [{ status: 'error', error: { code, message: 'English server text' } }]);
    p.runFlash('Un formulaire de contact');
    await flush();
    assert.equal(p.local.Messages[1].message, text + ' Tigo en mode agent peut s’en charger.');
    assert.equal(p.local.Messages[1].title, 'Flash n’a pas abouti');
  }
});

test('every text of Flash exists in the four languages of the panel', () => {
  const keys = ['Label', 'Title', 'Running', 'Writing', 'Effort', 'With_Model', 'Fallback', 'Repairing', 'Created', 'Created_Body', 'Created_App', 'App_Body', 'Declined', 'Declined_Body',
    'Failed', 'To_Agent', 'Rephrase', 'Page1', 'Pages', 'Field1', 'Fields', 'Table1', 'Tables', 'Error_Budget', 'Error_Key', 'Error_Auth',
    'Switch_Used', 'Switch_First_Only', 'Badge', 'Badge_Agent', 'Badge_Title', 'Badge_Agent_Title'];
  // every key is used by the Flash methods, and they use no other one
  const flashSource = members.filter(m => /^flash|^runFlash|^onFlashCta|^answerSource/.test(m.name.getText(pageAst))).map(m => m.getText(pageAst)).join('\n');
  // 10/12: the chip of the composer (LightRagFooterComponent) reads the label of the page through its owner.
  const switchSource = (read('_c8oProject/mobilePages/Page.yaml').match(/this\.flashText\(''[A-Za-z_]+''\)/g) || []).join('\n').replace(/''/g, '"')
    + (read('_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml').match(/o\.flashText\("[A-Za-z_]+"\)/g) || []).join('\n') + '"Switch_Used" "Switch_First_Only"';
  for (const key of keys) assert.ok((flashSource + switchSource).includes('"' + key + '"'), 'used: ' + key);
  for (const m of flashSource.matchAll(/flashText\("([A-Za-z0-9_]+)"[,)]/g)) assert.ok(keys.includes(m[1]), 'known: ' + m[1]);
  assert.match(flashSource, /this\.flashText\("Switch_" \+ why\)/, 'the two reasons of flashNotApplicable are Switch_ keys');
  for (const language of ['fr', 'en', 'es', 'it']) {
    const p = page(language);
    for (const key of keys) {
      assert.notEqual(p.t('Agent_Flash_' + key), 'Agent_Flash_' + key, language + ' ' + key);
    }
  }
  assert.equal(page('es').flashText('Repairing', { attempt: 1 }), 'Comprobación y reparación automática (1/2)…');
});

test('Flash is a chip of the control row while it applies, and the send hook takes the first message', () => {
  const yaml = read('_c8oProject/mobilePages/Page.yaml');
  const footer = read('_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml');
  // 10/12: no row of switches above the input bar any more; the footer asks the page that owns it.
  assert.doesNotMatch(yaml, /↓SwitchesRow \[|↓FlashSwitchIf \[/);
  assert.match(footer, /↓ModeChips \[ngx\.components\.UICustom-\d+\]: \n[\s\S]{0,300}htmlTemplate: '<button \*ngIf="flashChipShown\(\)"[^\n]*\[attr\.title\]="flashChipTitle\(\)" \(click\)="toggleFlashChip\(\)"/);
  assert.match(footer, /public flashChipShown\(\) \{\n\s*try \{ const o: any = this\.owner; return !!\(o && o\.flashAvailable && o\.flashAvailable\(\) && o\.flashNotApplicable && !o\.flashNotApplicable\(\)\.length\); \}/);
  assert.match(footer, /public toggleFlashChip\(\) \{\n\s*const o: any = this\.owner;\n\s*if \(o && o\.toggleFlash\) \{ o\.toggleFlash\(\); \}/);
  assert.match(footer, /\[attr\.aria-checked\]="flashChipOn\(\) \? ''true'' : ''false''"/);
  assert.match(pageClass(), /public runLocalCommand\(text\) \{\n\s*\/\/ Flash mode: the first message of a new No Code conversation, while the Flash switch is on\n\s*if \(this\.flashShouldHandle && this\.flashShouldHandle\(text\)\) \{\n\s*this\.runFlash\(text\);\n\s*return true;/);
  assert.match(yaml, /var flashNote = page\.flashConsumeNote \? page\.flashConsumeNote\(\) : "";/);
  assert.doesNotMatch(yaml + read('js/agent_bridge_client.js') + read('_c8oProject/sequences/AgentFlashForm.yaml'), /PROTOTYPE/);
});

test('the switch greys out once Flash no longer applies to the conversation, with its reason in the four languages', () => {
  const fresh = page();
  assert.equal(fresh.flashNotApplicable(), '');
  assert.equal(fresh.flashSwitchClass(), 'agent-confirm-switch agent-flash-switch is-on');
  assert.equal(fresh.flashSwitchTitle(), fresh.flashText('Title'));
  fresh.typing = '/mesures';
  assert.equal(fresh.flashNotApplicable(), 'First_Only', 'a slash command in the composer');
  fresh.typing = '';
  fresh.chatfooter.getAttachFiles = () => ['liste.xlsx'];
  assert.equal(fresh.flashNotApplicable(), 'First_Only', 'an attachment in the composer');
  const resumed = page();
  resumed.local.AgentConversationResumed = true;
  assert.equal(resumed.flashNotApplicable(), 'First_Only');
  const reopenedFlash = page();
  reopenedFlash.local.AgentConversationResumed = true;
  reopenedFlash.local.Messages.push({ type: 'user', msg: 'Un questionnaire' }, { type: 'assistant', msg: '⚡ Flash a créé…', answerSource: 'flash' });
  assert.equal(reopenedFlash.flashNotApplicable(), 'Used', 'a reopened Flash conversation says Flash was used');
  const off = page();
  off.flashModeValue = false;
  off.local.Messages.push({ type: 'user', msg: 'x' });
  assert.equal(off.flashSwitchClass(), 'agent-confirm-switch agent-flash-switch is-inapplicable');
  for (const [language, used, first] of [['fr', 'Flash utilisé : la suite passe par Tigo', 'Flash ne s’applique qu’au premier message'],
    ['en', 'Flash used: the rest goes through Tigo', 'Flash only applies to the first message'],
    ['es', 'Flash utilizado: lo siguiente pasa por Tigo', 'Flash solo se aplica al primer mensaje'],
    ['it', 'Flash usato: il seguito passa da Tigo', 'Flash si applica solo al primo messaggio']]) {
    const p = page(language);
    p.local.Messages.push({ type: 'user', msg: 'x', flash: true });
    assert.equal(p.flashSwitchTitle(), used, language);
    p.local.Messages[0].flash = false;
    assert.equal(p.flashSwitchTitle(), first, language);
  }
});

test('each answer says which path answered, where Flash is on or was used', () => {
  const p = page();
  const agent = { type: 'assistant', msg: 'C’est fait.' };
  const flash = { type: 'assistant', msg: '⚡ Flash a créé…', answerSource: 'flash' };
  assert.equal(p.answerSourceShown(agent), true);
  assert.equal(p.answerSourceText(agent), 'Tigo');
  assert.equal(p.answerSourceTitle(agent), 'Réponse de l’agent Tigo');
  assert.equal(p.answerSourceText(flash), '⚡ Flash');
  assert.equal(p.answerSourceTitle(flash), 'Réponse de Flash, sans tour d’agent');
  assert.equal(p.answerSourceShown({ type: 'assistant', msg: '' }), false, 'nothing under an empty answer');
  p.flashModeValue = false;
  assert.equal(p.answerSourceShown(agent), false, 'no marker where Flash is off and unused');
  p.local.Messages.push(flash);
  assert.equal(p.answerSourceShown(agent), true, 'a conversation Flash answered keeps its markers');
  p.isEmbeddedNoCodeAgent = () => false;
  assert.equal(p.answerSourceShown(agent), false, 'never in the Studio panel');
  const yaml = read('_c8oProject/mobilePages/Page.yaml');
  const foot = yaml.slice(yaml.indexOf('↓AnswerFoot ['), yaml.indexOf('↓IsMetrics [ngx.components.UIControlDirective-1792267235603]'));
  assert.ok(yaml.indexOf('↓AnswerFoot [') > yaml.indexOf('↓AssistantMessage [ngx.components.UIUseShared-1773100000008]'));
  assert.match(foot, /plain:agent-answer-foot/);
  assert.match(foot, /↓AnswerSourceIf [\s\S]*script:this\.answerSourceShown\(item\)[\s\S]*script:this\.answerSourceTitle\(item\)[\s\S]*script:this\.answerSourceText\(item\)[\s\S]*↓CopyAssistantMessage \[/);
  const head = yaml.slice(yaml.indexOf('↓CardHead [ngx.components.UIDynamicElement-1792600000007]'), yaml.indexOf('↓CardTime [ngx.components.UIDynamicElement-1792600000017]'));
  assert.match(head, /↓FlashBadgeIf [\s\S]*script:item\.variant === 'flash'[\s\S]*plain:agent-answer-source is-flash/);
  assert.match(yaml, /\.agent-flash-switch\.is-inapplicable \{ opacity: 0\.5; \}/);
});

test('the history marks what Flash answered', () => {
  const source = read('js/agent_bridge_client.js');
  assert.match(source, /appendTranscript\(state, "user", request, "flash"\);\n(\s*\/\/[^\n]*\n)*\s*appendTranscript\(state, "assistant", summary, "flash", flashSummaryFacts\(answer\)\);/);
  assert.match(source, /if \(source === "flash"\) \{\n\s*entry\.source = "flash";\n\s*\}/);
  assert.match(source, /if \(item\.source === "flash" \|\| \(!item\.runid && content\.indexOf\("⚡ Flash "\) === 0\)\) \{\n\s*message\.answerSource = "flash";/);
});
