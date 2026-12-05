// The model of each No Code user: on a server whose administrators set Tigo with the Convertigo agent, a user with the
// Tigo right runs any model the server's gateway key sees (AgentServerSettings action model, js/agent_bridge_client.js
// saveCallerModel); the administrators' model stays the default and the agent stays theirs.
// node --test tests/nocode-user-model.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, formattedEntries } = require('./helpers/assistant-source.cjs');
const { fixture } = require('./helpers/nocode-server-fixture.cjs');

const ALICE_DIR = '/workspace/agents/nocode/users/alice@example.com';
const GATEWAY = '/workspace/agents/convertigo/gateway-models.json';
const SERVER = { 'assistant.nocode.provider': 'convertigo', 'assistant.nocode.model': 'mistral-large-4', 'assistant.nocode.reasoning': 'high' };
const CATALOG = ['mistral/mistral-large-4', 'mistral/zai-glm-5-3'];
const json = (value) => JSON.parse(JSON.stringify(value));
const chooseModel = (f, model) => f.sandbox.C8O.assistantAgentBridge.serverSettings({ action: 'model', settings: JSON.stringify({ model }) });
const chooseEffort = (f, reasoning) => f.sandbox.C8O.assistantAgentBridge.serverSettings({ action: 'reasoning', settings: JSON.stringify({ reasoning }) });
const turn = (f, user = 'alice@example.com') => f.sandbox.withNoCodeServerSettings({ userId: user, provider: 'codex', model: 'gpt', reasoningEffort: 'max' });
const answer = (f, user = 'alice@example.com', extra = {}) => f.sandbox.applyNoCodeServerDefaults({ userId: user, ...extra }, { providers: [] });

test('a user picks a model the gateway offers; their turns run on it, another user stays on the administrators\' model', () => {
  const files = new Map();
  const alice = fixture({ symbols: SERVER, files, gatewayModels: CATALOG });
  const saved = chooseModel(alice, 'glm-5-3');
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.userModel, 'glm-5-3');
  assert.deepEqual(json(saved.levels), ['low', 'high', 'max']);
  assert.deepEqual(JSON.parse(files.get(ALICE_DIR + '/model.json')),
    { provider: 'convertigo', model: 'glm-5-3', levels: ['low', 'high', 'max'], defaultReasoning: 'low', at: 1794850000000 });
  // the list of the administrators' picker: the Bridge's cached catalog, no runtime check or refresh
  assert.equal(alice.bridgeCalls.length, 1);
  assert.equal(alice.bridgeCalls[0].provider, 'convertigo');
  assert.equal(alice.bridgeCalls[0].options.runtimePresenceOnly, 'true');
  assert.equal(alice.bridgeCalls[0].options.refreshModelCatalog, 'false');
  // nothing of the server changes
  assert.equal(alice.edits.length, 0);
  assert.equal(alice.store.get('assistant.nocode.model'), 'mistral-large-4');
  // her turn: her model, the server's agent whatever the page sends, the server's default effort (glm-5-3 offers high)
  const options = turn(alice);
  assert.equal(options.provider, 'convertigo');
  assert.equal(options.agentProvider, 'convertigo');
  assert.equal(options.model, 'glm-5-3');
  assert.equal(options.agentModel, 'glm-5-3');
  assert.equal(options.reasoningEffort, 'high');
  assert.equal(options.savePreferences, 'false');
  const again = alice.sandbox.keepNoCodeServerValues({ ...options, model: 'from-request', provider: 'claude' });
  assert.equal(again.model, 'glm-5-3', 'the request fallbacks of agentSettingsForOptions do not bring the page\'s model back');
  assert.equal(again.provider, 'convertigo');
  // the Bridge is not asked at each turn: the gateway catalog file is read
  assert.equal(alice.bridgeCalls.length, 1);
  // another user: the administrators' model
  const bob = fixture({ symbols: SERVER, files, gatewayModels: CATALOG, user: 'bob@example.com' });
  assert.equal(turn(bob, 'bob@example.com').model, 'mistral-large-4');
  assert.equal(turn(bob, 'bob@example.com').reasoningEffort, 'high');
  // the settings answer: her model and its effort as her preference, the administrators' as the defaults
  const settings = answer(alice);
  assert.equal(settings.serverSettings.userModelAllowed, true);
  assert.equal(settings.serverSettings.userModel, 'glm-5-3');
  assert.equal(settings.serverSettings.userModelUnavailable, '');
  assert.equal(settings.serverSettings.model, 'mistral-large-4');
  assert.equal(settings.preferences.model, 'glm-5-3');
  assert.equal(settings.preferences.reasoning, 'high');
  assert.equal(settings.defaults.model, 'mistral-large-4');
  assert.equal(answer(bob, 'bob@example.com').serverSettings.userModel, '');
  // an administrator's screen stays the server's; their own model is told apart
  const admin = fixture({ symbols: SERVER, files, gatewayModels: CATALOG, admin: true });
  const screen = answer(admin, 'alice@example.com', { noCodeServerAdministrator: true });
  assert.equal(screen.preferences.model, 'mistral-large-4');
  assert.equal(screen.preferences.reasoning, 'high');
  assert.equal(screen.serverSettings.userModel, 'glm-5-3');
  // back to the administrators' model
  const back = chooseModel(alice, '');
  assert.equal(back.ok, true);
  assert.equal(back.userModel, '');
  assert.deepEqual(json(back.levels), ['low', 'medium', 'high']);
  assert.equal(files.has(ALICE_DIR + '/model.json'), false);
  assert.equal(turn(alice).model, 'mistral-large-4');
});

test('never the client\'s word: only a model of the catalog of the server\'s agent is saved', () => {
  for (const [model, code] of [['gpt-5', 'invalid_value'], ['mistral/zai-glm-5-3', 'invalid_value'], ['glm 5.3', 'invalid_value'], ['../../x', 'invalid_value']]) {
    const f = fixture({ symbols: SERVER, gatewayModels: CATALOG });
    const refused = chooseModel(f, model);
    assert.equal(refused.ok, false, model);
    assert.equal(refused.error.code, code, model);
    assert.equal(f.files.has(ALICE_DIR + '/model.json'), false, model);
  }
  assert.match(chooseModel(fixture({ symbols: SERVER, gatewayModels: CATALOG }), 'gpt-5').error.message, /not offered by the server's agent \(mistral-large-4, glm-5-3\)/);
  // the Bridge does not answer: nothing is taken on trust
  const down = fixture({ symbols: SERVER, gatewayModels: CATALOG, bridgeDown: true });
  assert.equal(chooseModel(down, 'glm-5-3').error.code, 'models_unavailable');
  assert.equal(down.files.has(ALICE_DIR + '/model.json'), false);
  // another agent than the Convertigo one: its model is the administrators' alone
  for (const provider of ['mistral-vibe', 'codex', 'claude']) {
    const locked = fixture({ symbols: { ...SERVER, 'assistant.nocode.provider': provider }, gatewayModels: CATALOG });
    assert.equal(chooseModel(locked, 'glm-5-3').error.code, 'model_locked', provider);
    assert.equal(answer(locked).serverSettings.userModelAllowed, false, provider);
  }
  // a hand-written file is checked too: another agent's, or a model id that is no model id, is ignored
  const files = new Map([[ALICE_DIR + '/model.json', JSON.stringify({ provider: 'codex', model: 'glm-5-3' })]]);
  assert.equal(turn(fixture({ symbols: SERVER, files, gatewayModels: CATALOG })).model, 'mistral-large-4');
  files.set(ALICE_DIR + '/model.json', JSON.stringify({ provider: 'convertigo', model: 'glm 5.3' }));
  assert.equal(turn(fixture({ symbols: SERVER, files, gatewayModels: CATALOG })).model, 'mistral-large-4');
});

test('back on the administrators\' model when the gateway no longer offers hers or the administrators change the agent', () => {
  const files = new Map();
  const alice = fixture({ symbols: SERVER, files, gatewayModels: CATALOG });
  assert.equal(chooseModel(alice, 'glm-5-3').ok, true);
  // the gateway key no longer sees the model (the Bridge's catalog read rewrote its file)
  files.set(GATEWAY, JSON.stringify({ url: 'https://llm.example.test', at: 1794860000000, models: ['mistral/mistral-large-4'], efforts: {} }));
  const retired = fixture({ symbols: SERVER, files });
  assert.equal(turn(retired).model, 'mistral-large-4');
  assert.equal(turn(retired).reasoningEffort, 'high');
  const settings = answer(retired);
  assert.equal(settings.serverSettings.userModel, '');
  assert.equal(settings.serverSettings.userModelUnavailable, 'glm-5-3', 'the page says why');
  assert.equal(settings.preferences.model, 'mistral-large-4');
  assert.equal(files.has(ALICE_DIR + '/model.json'), true, 'kept for when the model comes back');
  // it comes back
  files.set(GATEWAY, JSON.stringify({ url: 'https://llm.example.test', at: 1794870000000, models: CATALOG, efforts: {} }));
  assert.equal(turn(fixture({ symbols: SERVER, files })).model, 'glm-5-3');
  // no catalog of the gateway at all (never read, unreadable): no model of hers is known to be offered
  files.delete(GATEWAY);
  assert.equal(turn(fixture({ symbols: SERVER, files })).model, 'mistral-large-4');
  files.set(GATEWAY, '{not json');
  assert.equal(turn(fixture({ symbols: SERVER, files })).model, 'mistral-large-4');
  files.set(GATEWAY, JSON.stringify({ url: 'https://llm.example.test', at: 1794870000000, models: CATALOG, efforts: {} }));
  // the administrators change the agent: theirs, with their model, and no model of hers applies (nor is said unavailable)
  const vibe = fixture({ symbols: { ...SERVER, 'assistant.nocode.provider': 'mistral-vibe', 'assistant.nocode.model': 'devstral-2' }, files });
  assert.equal(turn(vibe).provider, 'vibe');
  assert.equal(turn(vibe).model, 'devstral-2');
  assert.equal(answer(vibe).serverSettings.userModel, '');
  assert.equal(answer(vibe).serverSettings.userModelUnavailable, '');
  // and back to the Convertigo agent: her model again
  assert.equal(turn(fixture({ symbols: SERVER, files })).model, 'glm-5-3');
  // the administrators change their model: hers stays hers
  assert.equal(turn(fixture({ symbols: { ...SERVER, 'assistant.nocode.model': '' }, files })).model, 'glm-5-3');
});

test('the effort is checked against the levels of the model the user runs on, and follows them only to the same levels', () => {
  const bridgeLevels = { 'mistral-large-4': ['low', 'medium', 'high'], 'glm-5-3': ['low', 'high', 'max'], 'mistral-medium-4': ['low', 'medium', 'high'] };
  const gatewayModels = [...CATALOG, 'mistral/mistral-medium-4'];
  const files = new Map();
  const alice = fixture({ symbols: SERVER, files, gatewayModels, bridgeLevels });
  // on the administrators' model: medium
  assert.equal(chooseEffort(alice, 'medium').ok, true);
  assert.equal(turn(alice).reasoningEffort, 'medium');
  // to a model with the same levels: her effort follows her
  const same = chooseModel(alice, 'mistral-medium-4');
  assert.equal(same.ok, true);
  assert.equal(same.userReasoning, 'medium');
  assert.deepEqual(JSON.parse(files.get(ALICE_DIR + '/reasoning.json')), { provider: 'convertigo', model: 'mistral-medium-4', reasoning: 'medium', at: 1794850000000 });
  assert.equal(turn(alice).model, 'mistral-medium-4');
  assert.equal(turn(alice).reasoningEffort, 'medium');
  // to a model with other levels: not carried, the default of that model (the server's high, which glm-5-3 offers)
  const other = chooseModel(alice, 'glm-5-3');
  assert.equal(other.userReasoning, '');
  assert.equal(turn(alice).reasoningEffort, 'high');
  assert.equal(answer(alice).serverSettings.userReasoning, '');
  // the levels of the model she runs on decide: max is glm-5-3's, medium is not
  assert.equal(chooseEffort(alice, 'medium').error.code, 'invalid_value');
  assert.match(chooseEffort(alice, 'medium').error.message, /not offered by glm-5-3 \(low, high, max\)/);
  const max = chooseEffort(alice, 'max');
  assert.equal(max.ok, true);
  assert.deepEqual(json(max.levels), ['low', 'high', 'max']);
  assert.equal(JSON.parse(files.get(ALICE_DIR + '/reasoning.json')).model, 'glm-5-3');
  assert.equal(turn(alice).reasoningEffort, 'max');
  assert.equal(answer(alice).preferences.reasoning, 'max');
  // back on the administrators' model: max is no level of it, so not carried; the server's default
  assert.equal(chooseModel(alice, '').userReasoning, '');
  assert.equal(turn(alice).reasoningEffort, 'high');
  // the server's default effort that the user's model does not offer: that model's own default
  const files2 = new Map();
  const bob = fixture({ symbols: { ...SERVER, 'assistant.nocode.reasoning': 'medium' }, files: files2, gatewayModels, bridgeLevels, user: 'bob@example.com' });
  assert.equal(chooseModel(bob, 'glm-5-3').ok, true);
  assert.equal(turn(bob, 'bob@example.com').reasoningEffort, 'low', 'glm-5-3 has no medium: its default (low in this catalog)');
  assert.equal(answer(bob, 'bob@example.com').preferences.reasoning, 'low');
  // a model whose gateway left it: her effort for it does not apply to the administrators' model
  const files3 = new Map();
  const carol = fixture({ symbols: SERVER, files: files3, gatewayModels, bridgeLevels, user: 'carol@example.com' });
  chooseModel(carol, 'glm-5-3');
  chooseEffort(carol, 'max');
  files3.set(GATEWAY, JSON.stringify({ url: 'https://llm.example.test', at: 1, models: ['mistral/mistral-large-4'], efforts: {} }));
  const fallback = fixture({ symbols: SERVER, files: files3, bridgeLevels, user: 'carol@example.com' });
  assert.equal(turn(fallback, 'carol@example.com').model, 'mistral-large-4');
  assert.equal(turn(fallback, 'carol@example.com').reasoningEffort, 'high');
});

test('the effort files of beta.51 and before still apply, with no model file', () => {
  const files = new Map([[ALICE_DIR + '/reasoning.json', JSON.stringify({ provider: 'convertigo', model: 'mistral-large-4', reasoning: 'low', at: 1794000000000 })]]);
  const alice = fixture({ symbols: SERVER, files, gatewayModels: CATALOG });
  assert.equal(turn(alice).model, 'mistral-large-4');
  assert.equal(turn(alice).reasoningEffort, 'low');
  assert.equal(answer(alice).serverSettings.userReasoning, 'low');
  assert.equal(answer(alice).serverSettings.userModel, '');
});

test('the model of a user: only where the administrators set Tigo, with the right, from the page (the checks of the effort)', () => {
  const choose = (options, model = 'glm-5-3') => {
    const f = fixture({ symbols: SERVER, gatewayModels: CATALOG, ...options });
    return { result: chooseModel(f, model), f };
  };
  for (const [options, code] of [
    [{ studio: true }, 'not_managed'],
    [{ c8oformsRight: false }, 'not_managed'],
    [{ tigoRight: false }, 'agent_not_allowed'],
    [{ user: '' }, 'authentication_required'],
    [{ method: 'GET' }, 'post_required'],
    [{ origin: 'https://other.example.test' }, 'request_origin_required'],
    [{ origin: null }, 'request_token_required'],
    [{ origin: 'https://settings.example.test', fetchSite: 'cross-site' }, 'request_origin_required'],
    [{ origin: null, token: 'wrong', sessionToken: 'expected' }, 'request_token_required']
  ]) {
    const { result, f } = choose(options);
    assert.equal(result.ok, false, JSON.stringify(options));
    assert.equal(result.error.code, code, JSON.stringify(options));
    assert.equal(f.files.has(ALICE_DIR + '/model.json'), false, JSON.stringify(options));
    assert.equal(f.edits.length, 0);
  }
  assert.match(choose({ user: '' }).result.error.message, /to choose your model/);
  assert.match(choose({ studio: true }).result.error.message, /the model of each user/);
  // accepted: the server origin, a token the engine issued to the session, a token it never issued with the server origin
  for (const options of [{}, { origin: null, token: 'expected', sessionToken: 'expected' }, { token: 'stale-console-token' }]) {
    assert.equal(choose(options).result.ok, true, JSON.stringify(options));
  }
  // the settings: a JSON object
  const f = fixture({ symbols: SERVER, gatewayModels: CATALOG });
  assert.equal(f.sandbox.C8O.assistantAgentBridge.serverSettings({ action: 'model', settings: 'not json' }).error.code, 'invalid_value');
  assert.equal(f.sandbox.C8O.assistantAgentBridge.serverSettings({ action: 'model', settings: { model: 'glm-5-3' } }).ok, true, 'an object as is');
  // an administrator saves their own model here too: the server's symbols stay
  const admin = choose({ admin: true });
  assert.equal(admin.result.ok, true);
  assert.equal(admin.f.edits.length, 0);
  assert.equal(admin.f.store.get('assistant.nocode.model'), 'mistral-large-4');
});

// The drawer (Page.yaml): the model picker of the composer and the « Your model » block of the Preferences tab.
const PAGE = '_c8oProject/mobilePages/Page.yaml';
const pageYaml = read(PAGE);

function subject(names) {
  const source = pageClass();
  const ast = ts.createSourceFile('page.ts', source, ts.ScriptTarget.Latest, true);
  const members = ast.statements.find(ts.isClassDeclaration).members.filter((m) => m.name && names.includes(m.name.getText(ast)));
  assert.deepEqual(members.map((m) => m.name.getText(ast)).sort(), [...names].sort());
  const sandbox = {};
  vm.runInNewContext(ts.transpileModule('class Subject { ' + members.map((m) => m.getText(ast)).join('\n') + ' }; this.Subject = Subject;',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  return new sandbox.Subject();
}

const ML4 = { id: 'mistral-large-4', label: 'Mistral Large 4', defaultReasoning: 'medium', reasoningLevels: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] };
const GLM = { id: 'glm-5-3', label: 'GLM 5.3', defaultReasoning: 'high', reasoningLevels: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'max', label: 'Max' }] };

// A page of the No Code Studio, as the settings answer leaves it (applyNoCodeServerDefaults), on the Convertigo agent.
function drawer({ server = {}, language = 'fr', answer = { ok: true, userModel: 'glm-5-3', userReasoning: '' } } = {}) {
  const page = subject(['isNoCodeServerManaged', 'noCodeEffortText', 'getNoCodeServerAgent', 'getNoCodeAgentNote', 'setNoCodeUserReasoning',
    'setNoCodeUserModel', 'getNoCodeComposerModels', 'getNoCodeComposerModel']);
  const calls = [];
  const descriptor = { id: 'convertigo', defaultModel: 'mistral-large-4', supports: { reasoning: true }, models: [ML4, GLM] };
  Object.assign(page, {
    local: { AgentSettings: { providers: [descriptor], serverSettings: { managed: true, provider: 'convertigo', model: 'mistral-large-4', reasoning: 'high',
      userModelAllowed: true, userModel: '', userModelUnavailable: '', userReasoning: '', administrator: false, ...server } }, AgentModel: 'mistral-large-4', AgentReasoningEffort: 'high' },
    global: { currentLanguage: () => language },
    ticks: 0,
    tick() { this.ticks++; },
    normalizeAgentProviderValue: (value) => String(value ?? '').trim().toLowerCase(),
    getAgentProviderDescriptor: (provider) => (provider === 'convertigo' ? descriptor : null),
    getAgentSettingsRoot() { return this.local.AgentSettings; },
    getAgentProviderLabel: (provider) => (provider === 'convertigo' ? 'Convertigo' : 'Agent'),
    c8o: { callJsonObject: (name, payload) => {
      calls.push({ name, payload });
      return { async: () => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ result: answer })) };
    } }
  });
  return { page, calls, descriptor };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('the drawer: the model a user runs on, the administrators\' as the default entry, every model of the agent to pick', () => {
  const { page, descriptor } = drawer();
  const agent = page.getNoCodeServerAgent();
  assert.equal(agent.modelChoice, true);
  assert.equal(agent.model, 'mistral-large-4');
  assert.equal(agent.serverModelLabel, 'Mistral Large 4');
  assert.equal(agent.models, descriptor.models, 'the catalog array itself: the list is not rebuilt at each check');
  assert.equal(page.getNoCodeComposerModel(), '__nocode_server_model__', 'the default entry while she follows the administrators');
  const models = page.getNoCodeComposerModels();
  assert.equal(JSON.stringify(models), JSON.stringify([{ id: '__nocode_server_model__', label: 'Par défaut (Mistral Large 4)' },
    { id: 'mistral-large-4', label: 'Mistral Large 4' }, { id: 'glm-5-3', label: 'GLM 5.3' }]));
  assert.equal(page.getNoCodeComposerModels(), models, 'the same array while nothing changes');
  assert.equal(page.getNoCodeAgentNote(), 'Agent : Convertigo, choisi par les administrateurs du No Code Studio. Modèle par défaut : Mistral Large 4.');
  // her own model: its levels, its label, the server's effort when it offers it
  page.local.AgentSettings.serverSettings.userModel = 'glm-5-3';
  const own = page.getNoCodeServerAgent();
  assert.equal(own.model, 'glm-5-3');
  assert.equal(own.modelLabel, 'GLM 5.3');
  assert.deepEqual(own.levels.map((level) => level.id), ['low', 'high', 'max']);
  assert.equal(own.reasoning, 'high');
  assert.equal(page.getNoCodeComposerModel(), 'glm-5-3');
  assert.equal(page.getNoCodeComposerModels(), models, 'the list does not depend on her choice');
  // the server's effort that her model does not offer: her model's own default
  page.local.AgentSettings.serverSettings.reasoning = 'medium';
  assert.equal(page.getNoCodeServerAgent().reasoning, 'high', 'glm-5-3 defaults to high');
  // a model the gateway no longer offers: the server says so, the administrators' model runs
  const gone = drawer({ server: { userModelUnavailable: 'glm-5-3' } }).page.getNoCodeServerAgent();
  assert.equal(gone.model, 'mistral-large-4');
  assert.equal(gone.userModelUnavailableLabel, 'GLM 5.3');
  // another agent than the Convertigo one: the administrators' model alone, read only, as before
  const locked = drawer({ server: { userModelAllowed: false, userModel: 'glm-5-3' } }).page;
  assert.equal(locked.getNoCodeServerAgent().model, 'mistral-large-4');
  assert.equal(locked.getNoCodeServerAgent().models.length, 0);
  assert.equal(JSON.stringify(locked.getNoCodeComposerModels()), JSON.stringify([{ id: 'mistral-large-4', label: 'Mistral Large 4', locked: true,
    title: 'Modèle choisi par les administrateurs du No Code Studio' }]));
  assert.equal(locked.getNoCodeAgentNote(), 'Agent et modèle : Convertigo · Mistral Large 4, choisis par les administrateurs du No Code Studio.');
});

test('the texts of the model choice exist in French, English, Italian and Spanish', () => {
  const keys = ['modelTitle', 'modelHint', 'modelAdminHint', 'modelDefaultChoice', 'modelUnavailable', 'agentNoteModel', 'userHintOwn'];
  const seen = {};
  for (const language of ['fr', 'en', 'it', 'es']) {
    const { page } = drawer({ language });
    for (const key of keys) {
      const text = page.noCodeEffortText(key);
      assert.ok(text.length && text !== key, language + ' ' + key);
      seen[key] = (seen[key] || new Set()).add(text);
    }
    assert.match(page.noCodeEffortText('modelDefaultChoice'), /\{model\}/);
    assert.match(page.noCodeEffortText('modelUnavailable'), /\{model\}/);
    assert.match(page.noCodeEffortText('agentNoteModel'), /\{agent\}.*\{model\}/);
    assert.match(page.noCodeEffortText('userHintOwn'), /\{model\}/);
  }
  for (const key of keys) {
    assert.equal(seen[key].size, 4, key + ' translated');
  }
});

test('a user picks their model: saved for them on the server, shown at once, their next message runs on it', async () => {
  const { page, calls } = drawer({ answer: { ok: true, userModel: 'glm-5-3', userReasoning: '' } });
  page.setNoCodeUserModel('glm-5-3');
  assert.equal(page.getNoCodeServerAgent().model, 'glm-5-3', 'shown at once');
  assert.equal(page.getNoCodeServerAgent().saving, true);
  page.setNoCodeUserModel('mistral-large-4');
  page.setNoCodeUserReasoning('max');
  assert.equal(calls.length, 1, 'one save at a time, the effort included');
  await settle();
  assert.equal(JSON.stringify(calls[0]), JSON.stringify({ name: 'lib_ConvertigoAssistant.AgentServerSettings', payload: { action: 'model', settings: '{"model":"glm-5-3"}' } }));
  const server = page.local.AgentSettings.serverSettings;
  assert.equal(server.userModel, 'glm-5-3');
  assert.equal(page.local.AgentModel, 'glm-5-3');
  assert.equal(page.local.AgentReasoningEffort, 'high', 'the default effort of her model');
  assert.equal(page.getNoCodeServerAgent().saving, false);
  page.setNoCodeUserModel('glm-5-3');
  assert.equal(calls.length, 1, 'the same choice saves nothing');
  // the effort the server carried over (same levels) is the one shown
  const carried = drawer({ server: { userReasoning: 'low' }, answer: { ok: true, userModel: 'glm-5-3', userReasoning: 'low' } });
  carried.page.setNoCodeUserModel('glm-5-3');
  await settle();
  assert.equal(carried.page.getNoCodeServerAgent().userReasoning, 'low');
  // the default entry: back on the administrators' model
  const back = drawer({ server: { userModel: 'glm-5-3' }, answer: { ok: true, userModel: '', userReasoning: '' } });
  back.page.setNoCodeUserModel('__nocode_server_model__');
  await settle();
  assert.equal(back.calls[0].payload.settings, '{"model":""}');
  assert.equal(back.page.getNoCodeServerAgent().model, 'mistral-large-4');
  // following the default already: nothing to save, unless her model left the gateway (the default clears it)
  const none = drawer();
  none.page.setNoCodeUserModel('');
  assert.equal(none.calls.length, 0);
  const gone = drawer({ server: { userModelUnavailable: 'glm-5-3' }, answer: { ok: true, userModel: '', userReasoning: '' } });
  gone.page.setNoCodeUserModel('');
  await settle();
  assert.equal(gone.calls.length, 1);
  assert.equal(gone.page.getNoCodeServerAgent().userModelUnavailable, '');
  // refused: the previous model stays, the reason is shown
  const refused = drawer({ answer: { ok: false, error: { code: 'invalid_value', message: 'invalid_value: model glm-5-3 is not offered by the server\'s agent (mistral-large-4)' } } });
  refused.page.setNoCodeUserModel('glm-5-3');
  await settle();
  assert.equal(refused.page.getNoCodeServerAgent().model, 'mistral-large-4');
  assert.match(refused.page.getNoCodeServerAgent().modelError, /not offered/);
  // another agent than the Convertigo one: nothing is sent
  const locked = drawer({ server: { userModelAllowed: false } });
  locked.page.setNoCodeUserModel('glm-5-3');
  assert.equal(locked.calls.length, 0);
  // an administrator's composer: their own model, their screen keeps the server's values
  const admin = drawer({ server: { administrator: true } });
  admin.page.setNoCodeUserModel('glm-5-3');
  await settle();
  assert.equal(admin.page.getNoCodeServerAgent().model, 'glm-5-3');
  assert.equal(admin.page.local.AgentModel, 'mistral-large-4', 'the server\'s model on the administrator\'s screen');
});

const action = (marker) => {
  const entries = formattedEntries(PAGE).filter((entry) => entry.code.includes(marker));
  assert.equal(entries.length, 1, marker);
  return entries[0].code;
};

test('the composer\'s model select: editable where the user chooses, the change saves their model', async () => {
  const code = action('// No Code server: the user own model among those of the server agent');
  const run = (page, model) => new Promise((resolve) => new Function('page', 'event', 'props', 'resolve', code)(page, { model }, {}, resolve));
  const { page, calls } = drawer();
  await run(page, '__nocode_server_model__');
  assert.equal(calls.length, 0, 'the entry already in use');
  await run(page, 'glm-5-3');
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(page.local.AgentSettings.serverSettings.userModel, 'glm-5-3');
  let opened = 0;
  page.openAgentSettingsPage = () => { opened++; };
  await run(page, '__configure_agent__');
  assert.equal(opened, 1, 'the settings shortcut stays');
  // the select is disabled only for a model handed alone and locked
  const footer = read('_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml');
  assert.match(footer, /"Disabled": "script:!!\(this\.AgentModels && this\.AgentModels\.length === 1 && this\.AgentModels\[0\] && this\.AgentModels\[0\]\.locked === true\)"/);
  assert.match(pageYaml, /↓AgentModel \[ngx\.components\.UIUseVariable-\d+\]: \n[^\n]+\n[^\n]+\n[^\n]+\n\s+- MobileSmartSourceType: 'script:\(this\.getNoCodeServerAgent && this\.getNoCodeServerAgent\(\)\) \? this\.getNoCodeComposerModel\(\) :/);
});

test('the Preferences tab: « Your model » before the effort, in the look of the agent tab\'s model list', () => {
  const block = /↓UserModelSettings \[ngx\.components\.UICustom-\d+\]: \n[^\n]+\n\s+htmlTemplate: '([^\n]+)'\n/.exec(pageYaml);
  assert.ok(block, 'UserModelSettings');
  const template = block[1].replace(/''/g, "'");
  assert.match(template, /^<ng-container \*ngIf="getNoCodeServerAgent\(\) as agent"><div \*ngIf="agent\.modelChoice && agent\.models\.length"/);
  // not the agent-model-setting block of the agent tab: narrow views (the drawer) hide its sentences, the note of a model
  // no longer offered and a refused save among them
  assert.doesNotMatch(template, /agent-model-setting/);
  assert.match(template, /class="agent-choice-button agent-model-option agent-user-model-default" \[class\.active\]="!agent\.userModel" \[disabled\]="agent\.saving" \(click\)="setNoCodeUserModel\(''\)"/);
  assert.match(template, /\*ngFor="let model of agent\.models"[^>]+\[class\.active\]="agent\.userModel === model\.id"[^>]+\(click\)="setNoCodeUserModel\(model\.id\)"/);
  assert.match(template, /\*ngIf="agent\.userModelUnavailable"[^>]*role="note">\{\{noCodeEffortText\('modelUnavailable'\)/);
  assert.match(template, /\*ngIf="agent\.modelError"[^>]*role="alert"/);
  const prefs = pageYaml.indexOf('↓PrefsCategory [');
  const model = pageYaml.indexOf('↓UserModelSettings [');
  assert.ok(prefs < model && model < pageYaml.indexOf('↓UserReasoningSettings ['));
  // the effort says for which model: hers or the administrators'
  assert.match(pageYaml, /noCodeEffortText\(agent\.userModel \? ''userHintOwn'' : \(agent\.administrator \? ''adminHint'' : ''userHint''\)\)\.replace\(''\{model\}'', agent\.modelLabel\)/);
});
