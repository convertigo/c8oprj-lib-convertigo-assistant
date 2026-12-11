// The bottom of the Tigo panel (10/12, variant A of the mockup https://claude.ai/artifact/9RVBdsv4eBMFpXSCT5k1ms): no row of
// switches above the input bar (Flash is a chip on an empty No Code conversation, the write mode a row of the + menu and
// a chip while it is on), the status dock only while a turn runs (between turns the usage popover of the ring names the
// plan and the sandbox, Details opens the drawer), and in No Code suggestions of the state of the open application
// (publication, bound tables, fields) before the pinned prompts, each with why it is offered.
// node --test tests/assistant_panel_bottom.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, blockWith, backendParts } = require('./helpers/assistant-source.cjs');

const footerPath = '_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml';
const footerYaml = read(footerPath);
const pageYaml = read('_c8oProject/mobilePages/Page.yaml');
const footerScript = blockWith(footerPath, '/*Begin_c8o_CompImport*/');
const plain = (value) => JSON.parse(JSON.stringify(value));

function subject(source, names, sandbox = {}) {
  const ast = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const members = ast.statements.find(ts.isClassDeclaration).members.filter((m) => m.name && names.includes(m.name.getText(ast)));
  assert.deepEqual(members.map((m) => m.name.getText(ast)).sort(), [...names].sort());
  vm.runInNewContext(ts.transpileModule('class Subject { ' + members.map((m) => m.getText(ast)).join('\n') + ' }; this.Subject = Subject;',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  return new sandbox.Subject();
}

// ---- page: suggestions of the state of the open No Code application ----------------------------------------------------

function statePage({ nocode = true, language = 'fr', form = null, selected = null, pinned = null } = {}) {
  const p = subject(pageClass(), ['getNoCodeStateSuggestions', 'noCodeStateText', 'getTigoFavoriteSuggestions']);
  p.isEmbeddedNoCodeAgent = () => nocode;
  p.agentUiLanguage = () => language;
  p.translate = { currentLang: language };
  p.local = {
    NoCodeContextCatalog: { selectedForm: form },
    NoCodeSelectedFormId: selected != null ? selected : (form ? form.id : ''),
    ResourceCatalog: pinned
  };
  p.getDefaultFooterSuggestions = () => [{ label: 'défaut', question: 'défaut' }];
  return p;
}

const keys = (list) => plain(list).map((s) => s.label);

test('no suggestion of the app outside No Code, without a form, or for a form the panel no longer has', () => {
  const form = { id: 'f1', name: 'Suivi', elementCount: '0', tableCount: '0', publication: { status: 'never' } };
  assert.deepEqual(plain(statePage({ nocode: false, form }).getNoCodeStateSuggestions()), []);
  assert.deepEqual(plain(statePage({ form: null }).getNoCodeStateSuggestions()), []);
  assert.deepEqual(plain(statePage({ form, selected: 'f2' }).getNoCodeStateSuggestions()), [], 'the catalog of another form');
});

// test-nocode 11/12: "Publier l’application" was offered on an application with nothing in it.
test('an empty application: describe it, with why; its publication is not offered before it holds something', () => {
  const list = plain(statePage({ form: { id: 'f1', name: 'Suivi des migrations', elementCount: '0', tableCount: '0', publication: { status: 'never', version: '' } } }).getNoCodeStateSuggestions());
  assert.deepEqual(list, [
    { label: 'Décrire ce que l’application doit faire', question: 'Construis l’application « Suivi des migrations » : ', why: 'L’application est encore vide', icon: 'create-outline', target: 'describe' }
  ]);
  const unknown = plain(statePage({ form: { id: 'f1', name: 'Suivi des migrations', publication: { status: 'never' } } }).getNoCodeStateSuggestions());
  assert.deepEqual(unknown.map((s) => s.target), ['publish', 'validate'], 'a count the catalog did not give does not hide the publication');
});

test('fields without a table, never published: the database, the publication and a check, three at most', () => {
  const list = plain(statePage({ form: { id: 'f1', name: 'Suivi', elementCount: '12', tableCount: '0', publication: { status: 'never' } } }).getNoCodeStateSuggestions());
  assert.deepEqual(list.map((s) => [s.label, s.why]), [
    ['Créer la base de données de l’application', 'Aucune table de données liée'],
    ['Publier l’application', 'Jamais publiée'],
    ['Vérifier l’application', 'Validation et aperçu, sans modification']
  ]);
  assert.equal(list[2].question, 'Valide l’application « Suivi » et capture son aperçu sur mobile, puis dis-moi ce qui ne va pas, sans rien modifier.');
});

test('changed since its publication: the new version, with the published version when known', () => {
  const changed = plain(statePage({ form: { id: 'f1', name: 'Suivi', elementCount: 8, tableCount: 1, publication: { status: 'changed', version: '3' } } }).getNoCodeStateSuggestions());
  assert.deepEqual(changed.map((s) => [s.label, s.why]), [['Publier la nouvelle version', 'Modifiée depuis la version 3 publiée'], ['Vérifier l’application', 'Validation et aperçu, sans modification']]);
  const noVersion = plain(statePage({ form: { id: 'f1', name: 'Suivi', elementCount: 8, tableCount: 1, publication: { status: 'changed' } } }).getNoCodeStateSuggestions());
  assert.equal(noVersion[0].why, 'Modifiée depuis sa publication');
  const published = plain(statePage({ form: { id: 'f1', name: 'Suivi', elementCount: 8, tableCount: 1, publication: { status: 'published', version: '3' } } }).getNoCodeStateSuggestions());
  assert.deepEqual(keys(published), ['Vérifier l’application'], 'a published application in order only gets the check');
  const unknown = plain(statePage({ form: { id: 'f1', name: 'Suivi', publication: {} } }).getNoCodeStateSuggestions());
  assert.deepEqual(keys(unknown), ['Vérifier l’application'], 'an older server without the counts');
});

test('the four languages have the same texts', () => {
  const form = { id: 'f1', name: 'Tracker', elementCount: '3', tableCount: '0', publication: { status: 'changed', version: '2' } };
  assert.deepEqual(keys(statePage({ language: 'en', form }).getNoCodeStateSuggestions()), ['Create the application’s database', 'Publish the new version', 'Check the application']);
  assert.deepEqual(keys(statePage({ language: 'it', form }).getNoCodeStateSuggestions()), ['Creare il database dell’applicazione', 'Pubblicare la nuova versione', 'Verificare l’applicazione']);
  assert.deepEqual(keys(statePage({ language: 'es', form }).getNoCodeStateSuggestions()), ['Crear la base de datos de la aplicación', 'Publicar la nueva versión', 'Verificar la aplicación']);
  const p = statePage();
  const body = pageClass().slice(pageClass().indexOf('public noCodeStateText(key: string)'));
  const keysOf = (lang) => [...new RegExp('\\b' + lang + ': \\{([\\s\\S]*?)\\n\\s*\\}').exec(body)[1].matchAll(/(\w+): "/g)].map((m) => m[1]).sort();
  for (const lang of ['en', 'it', 'es']) {
    assert.deepEqual(keysOf(lang), keysOf('fr'), lang);
  }
  assert.equal(p.noCodeStateText('nothing'), 'nothing');
});

test('the suggestions of the app come before the pinned prompts, also while the library loads', () => {
  const form = { id: 'f1', name: 'Suivi', elementCount: '5', tableCount: '1', publication: { status: 'never' } };
  const pinned = { favorites: ['p1'], items: [{ key: 'p1', kind: 'prompt', title: 'Expliquer mon application', body: 'Explique', data: { translations: { fr: { title: 'Expliquer mon application', body: 'Explique-moi' } } } }] };
  const ready = plain(statePage({ form, pinned }).getTigoFavoriteSuggestions());
  assert.deepEqual(ready.map((s) => s.label), ['Publier l’application', 'Vérifier l’application', 'Expliquer mon application']);
  assert.equal(ready[2].why, undefined, 'a pinned prompt has no reason');
  assert.deepEqual(keys(statePage({ form, pinned: null }).getTigoFavoriteSuggestions()), ['Publier l’application', 'Vérifier l’application']);
  const failed = statePage({ form, pinned: null });
  failed.local.ResourceError = 'down';
  assert.deepEqual(keys(failed.getTigoFavoriteSuggestions()), ['Publier l’application', 'Vérifier l’application', 'défaut']);
  assert.deepEqual(keys(statePage({ nocode: false, form, pinned }).getTigoFavoriteSuggestions()), ['Expliquer mon application'], 'the Studio keeps its pinned prompts');
});

test('the catalog is read again 4 s after the agent last changed the form of the panel', () => {
  const timers = [];
  const sandbox = { setTimeout: (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length; }, clearTimeout: (id) => { timers[id - 1].live = false; } };
  const p = subject(pageClass(), ['scheduleNoCodeStateRefresh'], sandbox);
  const published = [];
  p.events = { publish: (topic, data) => published.push([topic, plain(data)]) };
  p.normalizeAgentHostContextValue = (v) => String(v ?? '').trim();
  p.local = { NoCodeSelectedFormId: 'f1', AgentHostContext: { formId: 'f1' } };
  p.scheduleNoCodeStateRefresh('f1');
  p.scheduleNoCodeStateRefresh('f1');
  assert.deepEqual(timers.map((t) => [t.ms, t.live]), [[4000, false], [4000, true]], 'one read after the last change');
  timers[1].fn();
  assert.deepEqual(published, [['AgentNoCodeContextReload', { formId: 'f1', hostContext: { formId: 'f1' } }]]);
  p.scheduleNoCodeStateRefresh('f2');
  timers[2].fn();
  assert.equal(published.length, 1, 'not for a form the panel no longer shows');
  assert.match(pageYaml, /payload\.mutationKey = runKey \+ ":" \+ formId \+ ":" \+ completedAt;\n\s*this\.scheduleNoCodeStateRefresh\(formId\);/);
});

// ---- page: the status between turns ---------------------------------------------------------------------------------

test('the usage popover names the plan of the last turn and the sandbox, and Details opens the drawer', () => {
  const p = subject(pageClass(), ['getAgentStatusForQuota', 'openAgentDockDetails']);
  p.agentUiLanguage = () => 'fr';
  p.agentSandboxText = (key) => ({ title: 'Bac à sable' })[key];
  p.getAgentRunView = () => ({ active: false, plan: { done: 3, total: 3 }, planCount: '3/3', sandbox: { label: 'Shell confiné' } });
  assert.deepEqual(plain(p.getAgentStatusForQuota()), { plan: '3/3', planTitle: 'Plan du dernier tour', sandbox: 'Shell confiné', sandboxTitle: 'Bac à sable', detailsLabel: 'Détails' });
  p.getAgentRunView = () => null;
  assert.deepEqual(plain(p.getAgentStatusForQuota()), { plan: '', planTitle: 'Plan du dernier tour', sandbox: '', sandboxTitle: '', detailsLabel: '' }, 'nothing to detail before a conversation');
  const toggles = [];
  p.toggleAgentDock = (tab) => { toggles.push(tab); p.local.AgentDockOpen = true; };
  p.local = { AgentDockOpen: false };
  p.openAgentDockDetails();
  p.openAgentDockDetails();
  assert.deepEqual(toggles, [null], 'an open drawer stays open');
  assert.match(pageYaml, /closeLabel:this\.quotaLabel\(''close''\),\.\.\.this\.getAgentStatusForQuota\(\)\};/);
  assert.match(pageYaml, /↓StatusDetails \[ngx\.components\.UIControlEvent-\d+\]: \n      attrName: \(StatusDetails\)\n      eventName: StatusDetails\n[\s\S]{0,400}→: page\.openAgentDockDetails\(\);resolve\(\);/);
});

test('the dock shows while a turn runs or once opened; the row of switches is gone', () => {
  assert.match(pageYaml, /- MobileSmartSourceType: script:\(this\.getAgentRunView\(\)\) && \(this\.getAgentRunView\(\)\.active \|\| this\.local\.AgentDockOpen === true\) && !\(this\.isPanelScreen/);
  assert.doesNotMatch(pageYaml, /↓SwitchesRow \[|↓FlashSwitchIf \[|↓ConfirmSwitchIf \[/);
  for (const text of ['« Confirmer avant de modifier » reste disponible dans le menu + de la zone de saisie, ou avec /confirmer.',
    '“Confirm before changing” stays available in the + menu of the input bar, or with /confirm.',
    '«Conferma prima di modificare» resta disponibile nel menu + della barra di inserimento, o con /confirm.',
    '«Confirmar antes de modificar» sigue disponible en el menú + de la barra de entrada, o con /confirm.']) {
    assert.ok(pageYaml.includes(text), text);
  }
  assert.doesNotMatch(pageYaml, /au-dessus de la zone de saisie, reste disponible/);
});

// ---- footer: rows of the app, chips, badge ----------------------------------------------------------------------------

function footer(owner = {}, started = false) {
  const f = subject('class Footer {' + footerScript.slice(footerScript.indexOf('/*Begin_c8o_CompFunction*/')) + '}',
    ['getSuggestions', 'buildSuggestions', 'normalizeSuggestionItem', 'getDefaultSuggestions', 'contextSuggestions', 'plainSuggestions', 'contextSuggestionBadge',
      'flashChipShown', 'flashChipOn', 'flashChipTitle', 'flashChipLabel', 'toggleFlashChip', 'writeConfirmMenuShown', 'writeConfirmChipShown', 'writeConfirmChipReadonly',
      'writeConfirmMenuLabel', 'writeConfirmMenuTitle', 'writeConfirmChipLabel', 'toggleWriteConfirmChip', 'panelBottomText', 'openStatusDetails']);
  Object.assign(f, { owner, tick() {}, t: (key, fallback) => fallback, ConversationStarted: started, resourceTab: started ? '' : 'prompts', ResourceLanguage: 'fr',
    suggestionsCache: null, suggestionsSignature: '', contextSuggestionsCache: [], plainSuggestionsCache: [], Suggestions: [] });
  return f;
}

test('the footer shows the suggestions of the app as rows and the pinned prompts as chips, with stable lists', () => {
  const f = footer();
  f.Suggestions = [{ label: 'Publier l’application', question: 'Publie', why: 'Jamais publiée', icon: 'globe-outline' }, { label: 'Expliquer', question: 'Explique' }];
  const rows = f.contextSuggestions(), chips = f.plainSuggestions();
  assert.deepEqual(plain(rows), [{ question: 'Publie', label: 'Publier l’application', icon: 'globe-outline', why: 'Jamais publiée' }]);
  assert.deepEqual(plain(chips).map((s) => s.label), ['Expliquer']);
  f.Suggestions = [{ label: 'Publier l’application', question: 'Publie', why: 'Jamais publiée', icon: 'globe-outline' }, { label: 'Expliquer', question: 'Explique' }];
  assert.equal(f.contextSuggestions(), rows, 'the same array while the content is the same (change detection)');
  assert.equal(f.plainSuggestions(), chips);
  assert.match(footerYaml, /↓ContextSuggestions \[ngx\.components\.UICustom-\d+\]: \n[\s\S]{0,300}htmlTemplate: '<div \*ngIf="contextSuggestions\(\)\.length && !\(EnableResources && resourceTab !== ''prompts''\)"[^\n]*\(click\)="setSuggestion\(s\.question\)"/);
  assert.match(footerYaml, /- MobileSmartSourceType: script:this\.plainSuggestions\(\)\n        ↓Prompt \[/);
});

test('the Prompts toggle counts the suggestions of the app while the row is folded in a started conversation', () => {
  const f = footer({}, true);
  f.Suggestions = [{ label: 'a', question: 'a', why: 'x' }, { label: 'b', question: 'b', why: 'y' }, { label: 'c', question: 'c' }];
  assert.equal(f.contextSuggestionBadge(), '2');
  f.resourceTab = 'prompts';
  assert.equal(f.contextSuggestionBadge(), null, 'the row is open');
  const fresh = footer({}, false);
  fresh.Suggestions = f.Suggestions;
  assert.equal(fresh.contextSuggestionBadge(), null, 'an empty conversation shows the row itself');
  assert.match(footerYaml, /↓Badge \[ngx\.components\.UIAttribute-\d+\]: \n\s*attrName: '\[attr\.data-count\]'\n[\s\S]{0,400}script:this\.contextSuggestionBadge\(\)\n\s*↓Icon \[ngx\.components\.UIDynamicElement-1792164099399\]/);
});

test('Flash is a chip while it applies; the write mode a chip while it is on, read-only in the Studio', () => {
  const calls = [];
  const owner = {
    flashAvailable: () => true, flashNotApplicable: () => '', flashOn: () => false, flashSwitchTitle: () => 'Flash : le premier message…',
    toggleFlash: () => calls.push('flash'),
    writeConfirmAvailable: () => true, writeConfirmOn: () => false, writeConfirmChoice: () => 'off',
    writeConfirmSwitchLabel: () => 'Confirmer avant de modifier', writeConfirmSwitchTitle: () => 'Désactivé : …', toggleWriteConfirm: () => calls.push('confirm')
  };
  const f = footer(owner);
  assert.equal(f.flashChipShown(), true);
  assert.equal(f.flashChipOn(), false);
  assert.equal(f.flashChipTitle(), 'Flash : le premier message…');
  owner.flashText = (key) => ({ Label: '⚡ Flash' })[key];
  assert.equal(f.flashChipLabel(), 'Flash', 'the label of the page without its lightning');
  f.toggleFlashChip();
  owner.flashNotApplicable = () => 'First_Only';
  assert.equal(f.flashChipShown(), false, 'gone once the conversation started, never greyed');
  assert.equal(f.writeConfirmMenuShown(), true);
  assert.equal(f.writeConfirmChipShown(), false, 'no chip while it is off');
  owner.writeConfirmOn = () => true;
  owner.writeConfirmChoice = () => 'on';
  assert.equal(f.writeConfirmChipShown(), true);
  assert.equal(f.writeConfirmChipLabel(), 'Confirmer');
  owner.writeConfirmChoice = () => 'readonly';
  owner.writeConfirmSwitchLabel = () => 'Lecture seule';
  assert.equal(f.writeConfirmChipReadonly(), true);
  assert.equal(f.writeConfirmChipLabel(), 'Lecture seule');
  f.toggleWriteConfirmChip();
  assert.deepEqual(calls, ['flash', 'confirm']);
  owner.writeConfirmAvailable = () => false;
  assert.equal(f.writeConfirmMenuShown(), false);
  assert.equal(f.writeConfirmChipShown(), false);
  const lone = footer(null);
  assert.equal(lone.flashChipShown(), false, 'a footer without a page (LightRag) shows none');
  assert.equal(lone.writeConfirmMenuShown(), false);
  f.ResourceLanguage = 'en';
  assert.equal(f.panelBottomText('modeHint'), '/confirm');
});

test('Details closes the usage popover and asks the page for the drawer', () => {
  const f = footer();
  const emitted = [];
  let dismissed = 0;
  f.StatusDetails = { emit: (value) => emitted.push(value) };
  f.openStatusDetails({ target: { closest: (selector) => (selector === 'ion-popover' ? { dismiss: () => { dismissed++; } } : null) } });
  f.openStatusDetails();
  assert.equal(dismissed, 1);
  assert.equal(emitted.length, 2);
  assert.match(footerYaml, /↓StatusDetails \[ngx\.components\.UICompEvent-\d+\]: \n  attrName: StatusDetails\n/);
  assert.match(footerYaml, /↓Details \[ngx\.components\.UICustom-\d+\]: \n[\s\S]{0,300}\(click\)="openStatusDetails\(\$event\)"/);
  assert.match(footerYaml, /↓Status \[ngx\.components\.UICustom-\d+\]: \n[\s\S]{0,300}AgentQuotaView\?\.plan \|\| AgentQuotaView\?\.sandbox/);
  assert.match(footerYaml, /:host-context\(ion-footer\.forms-integrated\.agent-footer-codex\) \.agent-prompt-provider-label \{ display: none !important; \}/);
});

// ---- server: what the context catalog says of the open form ------------------------------------------------------------

test('the catalog of the open form gives its publication and how many pages, fields and bound tables it has', () => {
  const doc = {
    _id: 'f1', _rev: '7-abc', name: 'Suivi', publication: { status: 'changed', version: '3' },
    formulaire: [{ id: 'p1', type: 'page', name: 'Liste', children: [{ id: 'e1', type: 'text', name: 'Nom', forms_config: { str: JSON.stringify({ table_id_int: '42', table_id: 'w~>Base~>Migrations' }) } }] }]
  };
  const sandbox = {
    trim: (v) => String(v ?? '').trim(),
    callLocalSequence: () => ({ document: doc }),
    sequencePayload: (r) => r,
    log: { warn() {} }
  };
  vm.runInNewContext(backendParts(['loadNoCodeFormDetails', 'noCodeFormPublication', 'noCodeFormBaserowTables', 'flattenNoCodeFormElements', 'noCodePageMap', 'findNoCodeFormDocument', 'catalogArray', 'noCodeFormLists'], ['NOCODE_DETAIL_NAME']) +
    '\nthis.load = loadNoCodeFormDetails; this.publication = noCodeFormPublication;', sandbox);
  const details = plain(sandbox.load('f1'));
  assert.deepEqual({ ...details.form }, { id: 'f1', name: 'Suivi', revision: '7-abc', description: '', publication: { status: 'changed', version: '3' },
    pageCount: details.pages.length, elementCount: details.elements.length, tableCount: 1, lists: details.form.lists });
  assert.ok(details.elements.length >= 1);
  assert.deepEqual(plain(sandbox.publication({ publication: { status: 'never', version: '1' } })), { status: 'never', version: '' });
  assert.deepEqual(plain(sandbox.publication({})), { status: 'unknown', version: '' });
  assert.deepEqual(plain(sandbox.load('')), { form: null, pages: [], elements: [] });
  assert.equal(details.tables.length, 1, 'its bound tables, for the rows the catalog counts');
});

// b.60: APIV2_getDocument carries no publication (C8Oforms 2.4.0-beta20 included); the list views of the home do
// (formsV2/out_folder, read by the catalog anyway, and formsV2/search, the view of nocode-form-list).
test('the publication of the open form comes from the list of the catalog, else from one search of the home', () => {
  const calls = [];
  let searchDocs = [];
  const sandbox = {
    trim: (v) => String(v ?? '').trim(),
    sequencePayload: (r) => r,
    findCatalogValue: (payload, keys) => payload[keys[0]],
    callLocalSequence: (project, sequence, vars) => { calls.push({ project, sequence, target: vars.target, params: JSON.parse(vars.dynamicParams) }); return { docs: searchDocs }; },
    log: { warn() {} }
  };
  vm.runInNewContext(backendParts(['normalizeNoCodeFormSummary', 'noCodeFormPublication', 'searchNoCodeFormPublication', 'noCodeSelectedFormPublication', 'catalogArray'], ['NOCODE_HOME_FILTERS']) +
    '\nthis.summary = normalizeNoCodeFormSummary; this.selected = noCodeSelectedFormPublication;', sandbox);
  // a row of the list views keeps the publication of the draft
  const listed = plain(sandbox.summary({ doc: { _id: 'f1', name: 'Registre', publication: { status: 'changed', version: '1', pwa: 'pwas/published_f1/index.html' } } }));
  assert.deepEqual(listed.publication, { status: 'changed', version: '1' });
  assert.equal(plain(sandbox.summary({ doc: { _id: 'f2', name: 'Suivi' } })).publication, undefined);
  // the list the catalog already read: no call
  assert.deepEqual(plain(sandbox.selected({ id: 'f1', name: 'Registre', publication: { status: 'unknown', version: '' } }, [listed])), { status: 'changed', version: '1' });
  assert.equal(calls.length, 0);
  // a form in a folder: one search of the home by its name, matched by its id
  searchDocs = [{ doc: { _id: 'f9', name: 'Suivi bis', publication: { status: 'never' } } }, { doc: { _id: 'f3', name: 'Suivi', publication: { status: 'never' } } }];
  assert.deepEqual(plain(sandbox.selected({ id: 'f3', name: 'Suivi' }, [listed])), { status: 'never', version: '' });
  assert.deepEqual(calls.map((c) => [c.project, c.sequence, c.target, c.params.query, c.params.filters.show_all_apps]), [['C8Oforms', 'APIV2_ExecuteView', 'formsV2/search', 'Suivi', false]]);
  // not found, or no form: nothing
  searchDocs = [];
  assert.equal(sandbox.selected({ id: 'f4', name: 'Autre' }, []), null);
  assert.equal(sandbox.selected(null, [listed]), null);
  // the catalog passes it to the panel with the details of the form
  const client = read('js/agent_bridge_client.js');
  assert.match(client, /details = loadNoCodeFormDetails\(options\.formId\);\n[^\n]*\n\s*var publication = noCodeSelectedFormPublication\(details\.form, forms\);\n\s*if \(details\.form && publication\) \{\n\s*details\.form\.publication = publication;/);
});

// b.60: one control row in the No Code panel (about 490 px) and down to about 360 px; under 430 px the reasoning effort
// and the voice input leave the row for the top of the + menu, with the same events.
test('the narrow composer: icon chips under 560 px, effort and voice in the + menu under 430 px', () => {
  const f = subject('class Footer {' + footerScript.slice(footerScript.indexOf('/*Begin_c8o_CompFunction*/')) + '}',
    ['pickReasoningFromMenu', 'voiceInMenuShown', 'voiceFromMenu', 'panelBottomText']);
  const emitted = [], voices = [];
  Object.assign(f, { tick() {}, ReasoningChange: { emit: (v) => emitted.push(v) }, requestVoice: (e) => voices.push(e), showAddMenu: true,
    SpeechRecognitionAvailable: true, shouldHideVoiceInput: () => false, ResourceLanguage: 'fr' });
  f.pickReasoningFromMenu({ id: 'high', label: 'High' });
  f.pickReasoningFromMenu('low');
  f.pickReasoningFromMenu({ label: 'none' });
  assert.deepEqual(emitted, ['high', 'low'], 'the same event as the select of the row');
  assert.equal(f.showAddMenu, false, 'the menu closes');
  assert.equal(f.voiceInMenuShown(), true);
  f.showAddMenu = true;
  f.voiceFromMenu('click');
  assert.deepEqual(voices, ['click']);
  assert.equal(f.showAddMenu, false);
  f.shouldHideVoiceInput = () => true;
  assert.equal(f.voiceInMenuShown(), false, 'hidden where the row hides it');
  f.SpeechRecognitionAvailable = false;
  f.shouldHideVoiceInput = () => false;
  assert.equal(f.voiceInMenuShown(), false);
  assert.equal(f.panelBottomText('voice'), 'Dicter');
  f.ResourceLanguage = 'it';
  assert.equal(f.panelBottomText('voice'), 'Detta');
  // at the top of the + menu (the end of the menu can be below a phone screen)
  const menu = footerYaml.slice(footerYaml.indexOf('↓AddMenu ['), footerYaml.indexOf('↓DropPasteNote ['));
  assert.ok(menu.indexOf('↓NarrowControls [') > 0 && menu.indexOf('↓NarrowControls [') < menu.indexOf('↓Title [ngx.components.UIDynamicElement-1782131786783]'));
  assert.match(menu, /\(click\)="pickReasoningFromMenu\(level\)"/);
  assert.match(menu, /\(click\)="voiceFromMenu\(\$event\)"/);
  const css = footerYaml.slice(footerYaml.indexOf('↓TigoComposerNarrowStyle ['), footerYaml.indexOf('↓TigoAddMenuStyle ['));
  assert.match(css, /@media \(max-width: 560px\) \{[\s\S]*\.tigo-mode-chip span \{ display: none; \}[\s\S]*\.agent-quota-trigger \{ flex: 0 0 32px !important;/);
  assert.match(css, /@media \(max-width: 430px\) \{[\s\S]*\.agent-prompt-reasoning-select,\n\s*:host-context\(ion-footer\.agent-footer-codex\) \.codex-prompt-mic \{ display: none !important; \}[\s\S]*\.agent-prompt-controls \{ flex-wrap: nowrap; \}[\s\S]*max-width: calc\(100vw - 222px\)[\s\S]*\.tigo-add-narrow \{ display: block; \}/);
  assert.ok(footerYaml.indexOf('↓TigoComposerNarrowStyle [') > footerYaml.indexOf('↓TigoBudgetPercentStyle ['), 'after the 38 px of the ring');
});
