// Three defects of the 1.6.0-beta.60 live check (No Code, English interface):
// - D1: after a turn that changed the open app, its suggestion stayed "Check the application" until a reload: the end of a
//   turn that wrote in No Code now reads the app again, once (nocodeWrites of the reads, or a form it saved);
// - D2: in a reopened conversation the user's messages showed the engine's time zone (UTC on a server), the header of the
//   turn the local time: the reads give the instant, the panel formats it where it runs;
// - D3: French texts in the English panel ("Nouvelle conversation", "Conversations précédentes", "En réflexion"): the page
//   asked for the language before the app, its translation service has no loader and recorded an empty table, the
//   language file was never read. t() now reads it once.
// node --test tests/assistant_panel_b61.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, backendParts } = require('./helpers/assistant-source.cjs');

const pageYaml = read('_c8oProject/mobilePages/Page.yaml');
const plain = (value) => JSON.parse(JSON.stringify(value));

function subject(names, sandbox = {}) {
  const source = pageClass();
  const ast = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const members = ast.statements.find(ts.isClassDeclaration).members.filter((m) => m.name && names.includes(m.name.getText(ast)));
  assert.deepEqual(members.map((m) => m.name.getText(ast)).sort(), [...names].sort());
  vm.runInNewContext(ts.transpileModule('class Subject { ' + members.map((m) => m.getText(ast)).join('\n') + ' }; this.Subject = Subject;',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  return new sandbox.Subject();
}

// ---- D1, server: the turn that wrote in No Code ---------------------------------------------------------------------------

function server() {
  const context = {
    trim: (value) => String(value == null ? '' : value).replace(/^\s+|\s+$/g, ''),
    now: () => 1765370000000,
    lang: () => ({ toolRetry: 'retry' })
  };
  vm.runInNewContext(backendParts(['namesNoCodeWriteTool', 'toolInputText', 'rememberToolCall', 'markNoCodeTurnWrite', 'turnNoCodeWrites',
    'toolCallId', 'toolNameFromData', 'eventToolTitle', 'eventToolStatus', 'isSuccessfulToolStatus', 'isOpaqueCallId'], ['NOCODE_WRITE_TOOL']), context);
  return context;
}

test('the No Code tools that write, as each runtime names them or calls them from run_typescript, and no read', () => {
  const c = server();
  for (const value of ['mcp_Convertigo.nocode_form_edit', 'Convertigo_nocode-form-update', 'mcp__convertigo__nocode-form-publish', 'nocode-app-create',
    'nocode-form-version-create', 'nocode-baserow-schema-apply', 'nocode-baserow-rows-delete', 'nocode-workflow-publish', 'nocode-report-create',
    '{"code":"const r = await tools.mcp_Convertigo.nocode_form_edit({id: \\"f1\\", operations: []}); return r.status;"}']) {
    assert.equal(c.namesNoCodeWriteTool(value), true, value);
  }
  for (const value of ['mcp_Convertigo.nocode_form_get', 'nocode-form-list', 'nocode-form-validate', 'nocode-baserow-rows-list', 'nocode-baserow-schema-get',
    'nocode-form-preview-capture', 'nocode-form-contract-get', 'next-steps', 'run_typescript', '{"code":"return await tools.mcp_Convertigo.nocode_form_get({id: 1});"}', '', null]) {
    assert.equal(c.namesNoCodeWriteTool(value), false, String(value));
  }
});

test('a run_typescript call that edits the form counts for its turn: known at its start, counted at its end', () => {
  const c = server();
  const state = { runid: 'r1', toolCalls: {} };
  const code = 'await tools.mcp_Convertigo.nocode_form_edit({id: "f1", operations: [{action: "add_field"}]}); '.repeat(40) + 'return "done";';
  c.rememberToolCall(state, { toolCallId: 'c1', toolName: 'run_typescript', rawInput: { code } }, 'run_typescript');
  assert.equal(state.toolCalls.c1.nocodeWrite, true, 'the code names a write tool, past the 1,500 characters of the preview');
  c.markNoCodeTurnWrite(state, {}, { toolCallId: 'c1', status: 'running' }, 'tool/update');
  assert.equal(state.nocodeWrites, undefined, 'not before it ends');
  c.markNoCodeTurnWrite(state, {}, { toolCallId: 'c1', status: 'completed' }, 'tool/update');
  c.markNoCodeTurnWrite(state, {}, { toolCallId: 'c2', toolName: 'mcp_Convertigo.nocode_baserow_schema_apply', status: 'completed' }, 'tool/update');
  assert.deepEqual(plain(c.turnNoCodeWrites(state)), { count: 2, at: 1765370000000 });
  state.runid = 'r2';
  assert.equal(c.turnNoCodeWrites(state), null, 'the writes of another run');
});

test('a turn that only read, or whose write failed, wrote nothing', () => {
  const c = server();
  const state = { runid: 'r1', toolCalls: {} };
  c.rememberToolCall(state, { toolCallId: 'c1', toolName: 'run_typescript', rawInput: { code: 'return await tools.mcp_Convertigo.nocode_form_get({id: "f1"});' } }, 'run_typescript');
  c.markNoCodeTurnWrite(state, {}, { toolCallId: 'c1', status: 'completed' }, 'tool/update');
  c.markNoCodeTurnWrite(state, {}, { toolCallId: 'c2', toolName: 'nocode-form-edit', status: 'failed' }, 'tool/update');
  c.markNoCodeTurnWrite(state, {}, { toolCallId: 'c3', toolName: 'nocode-form-list', status: 'completed' }, 'tool/update');
  assert.equal(c.turnNoCodeWrites(state), null);
});

test('the reads give the writes of the turn to the page, and a new turn starts without them', () => {
  const source = read('js/agent_bridge_client.js');
  assert.equal(source.match(/nocodeWrites: turnNoCodeWrites\(state\),/g).length, 2, 'the response and its AIData');
  assert.match(source, /state\.formMutation = null;\n\s+state\.nocodeWrites = null;/);
  assert.match(source, /rememberNextSteps\(state, event, data, type, preview\);\n\s+markNoCodeTurnWrite\(state, event, data, type\);/);
});

// ---- D1, page: the open app read again at the end of the turn --------------------------------------------------------------

function reloadPage({ embedded = true, selected = 'f1', processing = false } = {}) {
  const published = [];
  const p = subject(['reloadNoCodeStateAfterTurn', 'scheduleNoCodeStateRefresh'], { setTimeout: (fn) => { published.push('timer'); return 1; }, clearTimeout: () => {} });
  p.local = { NoCodeSelectedFormId: selected, AgentHostContext: { formId: selected }, IsProcessing: processing, RunID: 'r1' };
  p.isEmbeddedInC8Oforms = () => embedded;
  p.normalizeAgentHostContextValue = (value) => String(value == null ? '' : value).trim();
  p.events = { publish: (topic, data) => published.push([topic, plain(data)]) };
  return { p, published };
}

test('a turn that wrote: the open app is read again once at its end, at once', () => {
  const { p, published } = reloadPage();
  assert.equal(p.reloadNoCodeStateAfterTurn('r1', true), true);
  assert.deepEqual(published, [['AgentNoCodeContextReload', { formId: 'f1', hostContext: { formId: 'f1' } }]]);
  assert.equal(p.reloadNoCodeStateAfterTurn('r1', true), false, 'the next reads of the same ended turn');
  assert.equal(published.length, 1);
  assert.equal(p.reloadNoCodeStateAfterTurn('r2', true), true, 'the next turn that writes');
});

test('a turn that wrote nothing reads nothing, nor a panel outside No Code or without an open app', () => {
  let page = reloadPage();
  assert.equal(page.p.reloadNoCodeStateAfterTurn('r1', false), false);
  page = reloadPage({ embedded: false });
  assert.equal(page.p.reloadNoCodeStateAfterTurn('r1', true), false);
  page = reloadPage({ selected: '' });
  assert.equal(page.p.reloadNoCodeStateAfterTurn('r1', true), false);
  assert.deepEqual([page.published, reloadPage().published], [[], []]);
});

test('a form saved during a turn is only noted, the end of the turn reads it (a stopped turn too)', () => {
  const { p, published } = reloadPage({ processing: true });
  p.scheduleNoCodeStateRefresh('f1');
  assert.deepEqual(published, [], 'no read while the turn runs');
  assert.equal(p.local.NoCodeTurnWroteForm, 'f1');
  p.local.IsProcessing = false;
  assert.equal(p.reloadNoCodeStateAfterTurn('', false), true, 'noted, even without nocodeWrites');
  assert.equal(p.local.NoCodeTurnWroteForm, '');
  assert.deepEqual(published.map((entry) => entry[0]), ['AgentNoCodeContextReload']);
  const flash = reloadPage();
  flash.p.scheduleNoCodeStateRefresh('f1');
  assert.deepEqual(flash.published, ['timer'], 'outside a turn (Flash) the form is read 4 s later, as before');
});

test('the reads of an ended turn and a stopped turn call the reload', () => {
  assert.match(pageYaml, /if \(\(isCompleted \|\| isFailed\) && page\.reloadNoCodeStateAfterTurn\) \{\n\s+page\.reloadNoCodeStateAfterTurn\(runid, !!\(\(state && state\.nocodeWrites\) \|\| \(aiData && aiData\.nocodeWrites\) \|\| response\.nocodeWrites\)\);/);
  assert.match(pageYaml, /public afterTigoTurnEnded\(\) \{\n\s+var page: any = this;\n\s+\/\/ [^\n]+\n\s+if \(page\.local && page\.local\.NoCodeTurnWroteForm && page\.reloadNoCodeStateAfterTurn\) \{ page\.reloadNoCodeStateAfterTurn\("", false\); \}/);
});

// ---- D2: the time of the messages of a reopened conversation -------------------------------------------------------------

test('the reads give the instant of each message, the panel shows it in its own time zone', () => {
  assert.match(read('js/agent_bridge_client.js'), /time: transcriptTime\(item\.time\),\n\s+\/\/ [^\n]+\n\s+at: Number\(item\.time\) \|\| 0,/);
  const line = pageYaml.split('\n').find((l) => l.includes('time: Number(msg.at) > 0 ?'));
  assert.ok(line, 'the restored message takes its time from msg.at');
  const expression = line.trim().replace(/^time: /, '').replace(/,$/, '').replace(/''''/g, "''");
  const at = Date.UTC(2026, 11, 10, 13, 51);
  const local = new Date(at);
  const pad = (n) => ('0' + n).slice(-2);
  assert.equal(vm.runInNewContext(expression, { msg: { at, time: '13:51' } }), pad(local.getHours()) + ':' + pad(local.getMinutes()));
  assert.equal(vm.runInNewContext(expression, { msg: { time: '13:51' } }), '13:51', 'a read without the instant keeps its time');
  assert.equal(vm.runInNewContext(expression, { msg: {} }), '');
});

// ---- D3: the texts of the panel in its language ------------------------------------------------------------------------

function translatedPage({ language = 'en', table = {}, files = { en: { Previous_Conversations: 'Previous conversations' } } } = {}) {
  const fetched = [];
  const set = [];
  const sandbox = {
    URL,
    document: { baseURI: 'http://host/convertigo/projects/lib_ConvertigoAssistant/DisplayObjects/mobile/' },
    fetch: (url) => { fetched.push(String(url)); const lang = String(url).match(/i18n\/(\w+)\.json/)[1]; return Promise.resolve({ ok: !!files[lang], json: () => Promise.resolve(files[lang]) }); }
  };
  const p = subject(['t', 'ensurePanelTranslations'], sandbox);
  const translations = { [language]: table };
  p.translate = {
    currentLang: language,
    translations,
    instant: (key) => (translations[language] && translations[language][key]) || key,
    setTranslation: (lang, json, merge) => { set.push([lang, merge]); translations[lang] = Object.assign({}, merge ? translations[lang] : {}, json); }
  };
  p.global = { currentLanguage: () => language };
  p.tick = () => {};
  return { p, fetched, set };
}

test('an empty table for the panel language: t() reads its file once, then gives its texts', async () => {
  const { p, fetched, set } = translatedPage();
  assert.equal(p.t('Previous_Conversations', 'Conversations précédentes'), 'Conversations précédentes', 'the fallback until the file is read');
  p.t('Previous_Conversations', 'Conversations précédentes');
  assert.deepEqual(fetched, ['http://host/convertigo/projects/lib_ConvertigoAssistant/DisplayObjects/mobile/assets/i18n/en.json']);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(set, [['en', true]]);
  assert.equal(p.t('Previous_Conversations', 'Conversations précédentes'), 'Previous conversations');
  p.t('Unknown_Key', 'Inconnu');
  assert.equal(fetched.length, 1, 'a key the file lacks does not read it again');
});

test('a table already read is not read again, and a file that cannot be read is not asked for at each pass', async () => {
  const known = translatedPage({ table: { Agent_Thinking: 'Thinking' } });
  assert.equal(known.p.t('Agent_Thinking', 'En réflexion'), 'Thinking');
  known.p.t('Missing', 'Manquant');
  assert.deepEqual(known.fetched, []);
  const broken = translatedPage({ language: 'it', files: {} });
  broken.p.t('Agent_Thinking', 'En réflexion');
  await new Promise((resolve) => setTimeout(resolve, 0));
  broken.p.t('Agent_Thinking', 'En réflexion');
  assert.equal(broken.fetched.length, 1);
});

test('every key of t() has its English, Italian and Spanish text, and the new keys their four texts', () => {
  const sources = ['_c8oProject/mobilePages/Page.yaml', '_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml', '_c8oProject/mobileNgxApp.yaml']
    .map((file) => read(file).replace(/''/g, "'")).join('\n');
  const files = Object.fromEntries(['en', 'fr', 'it', 'es'].map((lang) => [lang, JSON.parse(read('DisplayObjects/mobile/assets/i18n/' + lang + '.json'))]));
  const tBody = pageYaml.slice(pageYaml.indexOf('var runtimeTranslations: any = {'), pageYaml.indexOf('var language = this.global && this.global.currentLanguage'));
  const runtime = {};
  for (const lang of ['en', 'it', 'es']) {
    const block = tBody.match(new RegExp('\\n\\s+' + lang + ': \\{([\\s\\S]*?)\\n\\s+\\}'));
    runtime[lang] = new Set(block ? [...block[1].matchAll(/(\w+): "/g)].map((m) => m[1]) : []);
  }
  const keys = new Set([...sources.matchAll(/\bt\(\s*["']([A-Za-z0-9_]+)["']\s*,/g)].map((m) => m[1]));
  assert.ok(keys.size > 200, 'the keys of t()');
  const missing = [];
  for (const key of keys) {
    for (const lang of ['en', 'it', 'es']) {
      if (!(key in files[lang]) && !runtime[lang].has(key)) { missing.push(lang + ':' + key); }
    }
  }
  assert.deepEqual(missing, []);
  for (const key of ['Agent_Analyzing_Request', 'Agent_Editing_Component', 'Previous_Conversations', 'New_Conversation', 'Conversation_List_Copy', 'Agent_Thinking']) {
    assert.deepEqual(['en', 'fr', 'it', 'es'].filter((lang) => !files[lang][key]), [], key);
  }
  assert.equal(files.en.Agent_Editing_Component.includes('{name}'), true);
});

test('no French text left where the panel shows a default progress line', () => {
  assert.doesNotMatch(pageYaml, /lines = \["J''analyse la demande\."\];/);
  assert.equal(pageYaml.match(/page\.t\("Agent_Analyzing_Request", "J''analyse la demande\."\)/g).length, 2);
  assert.doesNotMatch(pageYaml, /msg: progress \|\| phase \|\| "Réflexion en cours\.",/);
  assert.doesNotMatch(pageYaml, /return "édition de " \+ compname;/);
  assert.doesNotMatch(read('_c8oProject/mobileSharedComponents/AssistantMessageComponent.yaml'), /Traitement en cours/);
});

test('the edited YAML keeps the indentation of its blank lines (the engine refuses an empty line inside a block)', () => {
  for (const file of ['_c8oProject/mobilePages/Page.yaml', '_c8oProject/mobileSharedComponents/AssistantMessageComponent.yaml']) {
    const text = read(file);
    assert.equal(text.slice(0, -1).split('\n').filter((line) => line === '').length, 0, file);
  }
});

// ---- D4: the usage ring whole at every width ------------------------------------------------------------------------------

test('the usage ring takes the size of its gauge: under 560 px a 32 px ring in the 28 px gauge was cut by its button', () => {
  const footer = read('_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml');
  const style = footer.slice(footer.indexOf('↓TigoBudgetPercentStyle ['));
  assert.match(style, /\.agent-quota-gauge \.agent-quota-arc \{\n(?:[^\n]*\n){0,3}?\s+width: 100%;\n\s+height: 100%;/);
  assert.match(style, /\.agent-quota-trigger::part\(native\) \{\n\s+padding: 2px;\n\s+overflow: visible;/);
  assert.match(style, /\.agent-quota-gauge \{\n\s+display: grid;\n\s+place-items: center;\n\s+flex: 0 0 auto;/);
  assert.match(footer, /\.agent-quota-trigger \{ flex: 0 0 32px !important; width: 32px !important;[^\n]*\n\s+:host-context\(ion-footer\.agent-footer-codex\) \.agent-quota-gauge \{ width: 28px; height: 28px; \}\n\s+:host-context\(ion-footer\.agent-footer-codex\) \.agent-quota-percent:not\(\.is-long\) \{ font-size: 8px;/);
  assert.doesNotMatch(style, /\.agent-quota-arc \{\n\s+width: 32px;/);
});

// ---- D5, server: the state of the open application besides its document ---------------------------------------------------

function stateServer({ health = null, totals = {}, token = 'tok' } = {}) {
  const calls = [];
  const context = {
    trim: (v) => String(v ?? '').trim(),
    sequencePayload: (r) => r,
    findCatalogValue: (payload, keys) => { for (const k of keys) { if (payload && payload[k] != null) { return payload[k]; } } return null; },
    noCodeMcpTokenHandle: () => (token ? 'h1' : ''),
    sharedSecretGet: () => token,
    callLocalSequence: (project, sequence, vars) => {
      calls.push([project, sequence, vars.id || vars.table, vars.scope || vars.size]);
      if (sequence === 'APIV2_GetFormHealth') { return health || {}; }
      return totals[vars.table] == null ? { status: 'unauthorized' } : { status: 'ok', total: totals[vars.table], rows: [] };
    }
  };
  vm.runInNewContext(backendParts(['noCodeFormLists', 'catalogArray', 'addNoCodeFormState', 'noCodeFormHealth', 'noCodeTableRows'], ['NOCODE_DETAIL_NAME']), context);
  return { context, calls };
}

test('the lists of a draft and its detail page: a page, a flow or a button named as one', () => {
  const { context } = stateServer();
  const pages = { p1: { id: 'p1', name: 'Abonnements' }, p2: { id: 'p2', name: 'Nouvel abonnement' } };
  const grid = { id: 'g', type: 'grid', config: { page: 'p1' } };
  assert.deepEqual(plain(context.noCodeFormLists({ formulaire: [grid], flows: [] }, pages)), { count: 1, page: 'Abonnements', detail: false });
  assert.equal(context.noCodeFormLists({ formulaire: [grid] }, { ...pages, p3: { id: 'p3', name: 'Détail de l’abonnement' } }).detail, true);
  assert.equal(context.noCodeFormLists({ formulaire: [grid], flows: [{ name: 'Voir le détail' }] }, pages).detail, true);
  assert.equal(context.noCodeFormLists({ formulaire: [grid, { type: 'button', config: { label: 'View details' } }] }, pages).detail, true);
  assert.deepEqual(plain(context.noCodeFormLists({ formulaire: [{ type: 'text' }] }, pages)), { count: 0, page: '', detail: false });
});

test('the health of the draft and the rows of its bound tables, three tables at most, with the account of the user', () => {
  const { context, calls } = stateServer({ health: { ok: true, worst: 'error', counts: { blocking: 1, error: 2, risk: 4 } }, totals: { 11: 0, 12: 8, 13: 1 } });
  const form = { id: 'f1' };
  context.addNoCodeFormState(form, [{ id: '11', name: 'Clients' }, { id: '12', name: 'Visites' }, { id: '13', name: 'Notes' }, { id: '14', name: 'Plus' }], {});
  assert.deepEqual(plain(form), { id: 'f1', health: { worst: 'error', problems: 3 }, tables: [{ id: '11', name: 'Clients', rows: 0 }, { id: '12', name: 'Visites', rows: 8 }, { id: '13', name: 'Notes', rows: 1 }] });
  assert.deepEqual(calls, [['C8Oforms', 'APIV2_GetFormHealth', 'f1', 'draft'], ['lib_ConvertigoMCP', 'tools_nocode_baserow_rows_list', '11', '1'],
    ['lib_ConvertigoMCP', 'tools_nocode_baserow_rows_list', '12', '1'], ['lib_ConvertigoMCP', 'tools_nocode_baserow_rows_list', '13', '1']]);
  const old = stateServer({ token: '' });
  const bare = { id: 'f2' };
  old.context.addNoCodeFormState(bare, [{ id: '11' }], {});
  assert.deepEqual(plain(bare), { id: 'f2', health: null, tables: [] }, 'an older C8Oforms and no Baserow account: the rules do without');
  assert.match(read('js/agent_bridge_client.js'), /if \(details\.form\) \{\n\s+addNoCodeFormState\(details\.form, details\.tables \|\| \[\], options\);/);
});

// ---- D5, panel: the suggestions of the open application, generic starters out ---------------------------------------------

const BUILTIN = (slug, fr) => ({ key: 'builtin::prompt:' + slug, kind: 'prompt', title: fr, body: fr, data: { translations: { fr: { title: fr, body: fr } } } });
const LIBRARY = { favorites: ['builtin::prompt:forms-create', 'builtin::prompt:forms-data', 'builtin::prompt:forms-explain', 'builtin::prompt:forms-improve', 'workspace::prompt:mine'],
  items: [BUILTIN('forms-create', 'Créer une application'), BUILTIN('forms-data', 'Connecter des données'), BUILTIN('forms-explain', 'Expliquer mon application'),
    BUILTIN('forms-improve', 'Améliorer mon application'), { key: 'workspace::prompt:mine', kind: 'prompt', title: 'Mon prompt', body: 'Le mien', data: { translations: {} } }] };

function noCodePage({ form = null, selected = form ? form.id : '', forms = undefined, language = 'fr', nocode = true, library = LIBRARY } = {}) {
  const p = subject(['getNoCodeStateSuggestions', 'noCodeStateText', 'getTigoFavoriteSuggestions', 'isNoCodeAppOpen', 'getNoCodeStarterSuggestions', 'noCodeStarterText']);
  p.isEmbeddedNoCodeAgent = () => nocode;
  p.agentUiLanguage = () => language;
  p.translate = { currentLang: language };
  p.local = { NoCodeContextCatalog: { selectedForm: form, forms }, NoCodeSelectedFormId: selected, ResourceCatalog: library };
  p.getDefaultFooterSuggestions = () => [{ label: 'défaut', question: 'défaut' }];
  return p;
}
const labelsOf = (list) => plain(list).map((s) => s.label);

test('an open application: its issues, its data, its detail page, by use, three at most, then Explain my application and my own prompts', () => {
  const form = { id: 'f1', name: 'Suivi', elementCount: '9', tableCount: '1', publication: { status: 'changed', version: '2' },
    health: { worst: 'error', problems: 2 }, tables: [{ id: '11', name: 'Clients', rows: 0 }], lists: { count: 1, page: 'Clients', detail: false } };
  const rules = plain(noCodePage({ form }).getNoCodeStateSuggestions());
  assert.deepEqual(rules.map((r) => [r.label, r.why, r.target]), [
    ['Corriger les problèmes de validation', '2 problèmes à corriger', 'fix-validation'],
    ['Publier la nouvelle version', 'Modifiée depuis la version 2 publiée', 'publish'],
    ['Ajouter des données d’exemple', 'La table « Clients » est vide', 'sample-data']
  ]);
  assert.equal(rules[2].question, 'Ajoute quelques lignes d’exemple réalistes dans la table « Clients » de l’application « Suivi ».');
  const healthy = { ...form, health: { worst: 'risk', problems: 0 }, publication: { status: 'published', version: '2' }, tables: [{ id: '11', name: 'Clients', rows: 4 }] };
  assert.deepEqual(labelsOf(noCodePage({ form: healthy }).getNoCodeStateSuggestions()), ['Ajouter une page de détail', 'Vérifier l’application']);
  assert.equal(plain(noCodePage({ form: healthy }).getNoCodeStateSuggestions())[0].why, 'La liste « Clients » n’ouvre aucune fiche');
  assert.deepEqual(labelsOf(noCodePage({ form: { ...healthy, health: { worst: 'error', problems: 1 } } }).getNoCodeStateSuggestions()),
    ['Corriger les problèmes de validation', 'Ajouter une page de détail'], 'no check offered over issues to fix');
  assert.deepEqual(labelsOf(noCodePage({ form, language: 'en' }).getNoCodeStateSuggestions()), ['Fix the validation issues', 'Publish the new version', 'Add sample data']);
  assert.deepEqual(labelsOf(noCodePage({ form }).getTigoFavoriteSuggestions()),
    ['Corriger les problèmes de validation', 'Publier la nouvelle version', 'Ajouter des données d’exemple', 'Expliquer mon application', 'Mon prompt'],
    'the built-in starters give way; Explain stays last, the prompts of the user after');
});

test('an open application the catalog has not read yet shows Explain only; the Studio keeps every pinned prompt', () => {
  assert.deepEqual(labelsOf(noCodePage({ form: null, selected: 'f1' }).getTigoFavoriteSuggestions()), ['Expliquer mon application', 'Mon prompt']);
  assert.deepEqual(labelsOf(noCodePage({ nocode: false }).getTigoFavoriteSuggestions()),
    ['Créer une application', 'Connecter des données', 'Expliquer mon application', 'Améliorer mon application', 'Mon prompt']);
});

// ---- D6: the starters of the list of applications -------------------------------------------------------------------------

test('no application yet: examples of what Tigo builds, a paper form and a spreadsheet as attachments', () => {
  const list = plain(noCodePage({ forms: [] }).getTigoFavoriteSuggestions());
  assert.deepEqual(list.map((s) => [s.label, s.question]), [
    ['Suivi des demandes clients', 'Crée une appli de suivi des demandes clients avec un tableau de bord'],
    ['Inscription à un événement', 'Crée un formulaire d’inscription à un événement'],
    ['Depuis un formulaire papier', 'Transforme mon formulaire papier en appli (je joins la photo ou le PDF)'],
    ['Depuis un fichier Excel', 'Crée une appli à partir de mon fichier Excel (je le joins)'],
    ['Mon prompt', 'Le mien']
  ]);
  assert.deepEqual(labelsOf(noCodePage({ forms: undefined }).getNoCodeStarterSuggestions()).length, 4, 'the list not read yet: the same examples');
});

test('applications already: resume the last changed, those not published yet, a new one, a paper form', () => {
  const forms = [{ id: 'a', name: 'Registre', updatedAt: '2026-12-01T10:00:00Z', publication: { status: 'published', version: '1' } },
    { id: 'b', name: 'Suivi des visites', updatedAt: '2026-12-09T08:00:00Z', publication: { status: 'never', version: '' } }];
  const list = plain(noCodePage({ forms }).getNoCodeStarterSuggestions());
  assert.deepEqual(list.map((s) => [s.label, s.question]), [
    ['Reprendre « Suivi des visites »', 'Dans l’appli « Suivi des visites », '],
    ['Applis non publiées', 'Quelles applis ne sont pas encore publiées ?'],
    ['Nouvelle appli', 'Crée une nouvelle appli pour '],
    ['Depuis un formulaire papier', 'Transforme mon formulaire papier en appli (je joins la photo ou le PDF)']
  ]);
  const undated = [{ id: '1796916790570', name: 'Demandes de congés' }, { id: '1796916793383', name: 'Suivi des interventions' }, { id: '1796916790972', name: 'Registre' }];
  assert.equal(plain(noCodePage({ forms: undated }).getNoCodeStarterSuggestions())[0].label, 'Reprendre « Suivi des interventions »', 'no date in the list: the last created');
  const published = forms.map((f) => ({ ...f, publication: { status: 'published', version: '1' } }));
  assert.deepEqual(labelsOf(noCodePage({ forms: published }).getNoCodeStarterSuggestions()), ['Reprendre « Suivi des visites »', 'Nouvelle appli', 'Depuis un formulaire papier']);
  assert.deepEqual(labelsOf(noCodePage({ forms, language: 'en' }).getNoCodeStarterSuggestions()), ['Resume “Suivi des visites”', 'Unpublished apps', 'New app', 'From a paper form']);
});

test('the starters and the built-in No Code prompts speak as the user: four languages, never a skill, a tool or the context', () => {
  const p = noCodePage();
  const body = pageYaml.slice(pageYaml.indexOf('public noCodeStarterText(key: string) {'), pageYaml.indexOf('public lastAgentMessageItem() {'));
  const keysOf = (lang) => [...new RegExp('\\b' + lang + ': \\{([\\s\\S]*?)\\n\\s*\\}').exec(body)[1].matchAll(/(\w+): "/g)].map((m) => m[1]).sort();
  for (const lang of ['en', 'it', 'es']) { assert.deepEqual(keysOf(lang), keysOf('fr'), lang); }
  const technical = /\b(skill|tools?|outils?|strumenti|herramientas|MCP|contexte|context|contesto|contexto|Baserow|Convertigo)\b/i;
  for (const lang of ['fr', 'en', 'it', 'es']) {
    for (const key of keysOf('fr')) {
      p.agentUiLanguage = () => lang;
      assert.doesNotMatch(p.noCodeStarterText(key), technical, lang + ' ' + key);
    }
  }
  const fs = require('node:fs');
  const path = require('node:path');
  for (const slug of ['forms-create', 'forms-data', 'forms-explain', 'forms-improve']) {
    const dir = path.join(__dirname, '..', '.tigo', 'prompts', slug);
    const doc = JSON.parse(fs.readFileSync(path.join(dir, 'prompt.json'), 'utf8'));
    assert.deepEqual(Object.keys(doc.translations).sort(), ['en', 'es', 'fr', 'it'], slug);
    for (const lang of ['fr', 'en', 'it', 'es']) {
      const text = fs.readFileSync(path.join(dir, 'prompt.' + lang + '.md'), 'utf8');
      assert.doesNotMatch(text, technical, slug + ' ' + lang);
      assert.ok(text.trim().length > 10 && text.length < 160, slug + ' ' + lang + ': short');
    }
  }
});
