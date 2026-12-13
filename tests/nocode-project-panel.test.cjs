// Tigo No Code in project-manager mode, stage 1: the strip of requests under the header of the No Code panel, its list,
// the publication box, the journal and the clearing of both (Page.yaml pm* methods, ProjectStrip, TigoProjectStyle).
// The list itself is js/nocode_project.js (tests/nocode-project.test.cjs).
// node --test tests/nocode-project-panel.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, '_private/ionic/node_modules/typescript'));
const { read, pageClass } = require('./helpers/assistant-source.cjs');

const plain = value => JSON.parse(JSON.stringify(value));
const PM = ['pmActive', 'pmFormId', 'pmView', 'pmLoad', 'pmKeep', 'pmTrackKind', 'pmTrackId', 'pmTrackEntry', 'pmTrackFolded', 'pmShape', 'pmText', 'pmLanguage', 'pmAppName', 'pmTitle', 'pmOnlineVersion', 'pmPageText',
  'pmStrip', 'pmGroups', 'pmItemLine', 'pmPublication', 'pmPrepare', 'pmWhen', 'pmEntryTitle', 'pmEntryAnswer', 'pmEntryDetail',
  'pmToggle', 'pmToggleMenu', 'pmShowJournal', 'pmOpen', 'pmAskClear', 'pmCancelClear', 'pmClear',
  'pmCardsFor', 'pmFoldedFor', 'pmFoldedText', 'pmRefusalText', 'pmTime', 'pmRequestTitle', 'pmFrameSrc', 'pmAccessView', 'pmGoView', 'pmCardInput', 'pmOpenInput', 'pmAct'];

function subject(source, names, sandbox = {}) {
  const ast = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const members = ast.statements.find(ts.isClassDeclaration).members.filter(m => m.name && names.includes(m.name.getText(ast)));
  assert.deepEqual(members.map(m => m.name.getText(ast)).sort(), [...names].sort());
  vm.runInNewContext(ts.transpileModule('class Subject { ' + members.map(m => m.getText(ast)).join('\n') + ' }; this.Subject = Subject;',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  return new sandbox.Subject();
}

// a page in the No Code panel on application 4521, the sequences answered by `answers`
function panel({ nocode = true, formId = '4521', name = 'Cong\u00e9s', answers = {}, lang = 'fr' } = {}) {
  const p = subject(pageClass(), PM, { window: { location: { href: 'http://pmui.localhost:38087/convertigo/projects/lib_ConvertigoAssistant/DisplayObjects/mobile/index.html' } } });
  p.calls = [];
  p.ticks = 0;
  p.isEmbeddedNoCodeAgent = () => nocode;
  p.isNoCodeAppOpen = () => !!String(p.local.NoCodeSelectedFormId || '').trim().length;
  p.translate = { currentLang: lang };
  p.tick = () => { p.ticks++; };
  p.local = { NoCodeSelectedFormId: formId, NoCodeSelectedFormName: name };
  p.c8o = {
    callJsonObject(requestable, params) {
      p.calls.push([requestable, plain(params)]);
      const key = requestable.split('.').pop() + ':' + (params.action || 'read');
      const answer = answers[key];
      const promise = answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ result: answer || { ok: true, project: { formId, empty: true } } });
      return { async: () => promise };
    }
  };
  p.chatfooter = { setQuestionText(text) { p.composer = text; } };
  return p;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

const VIEW = {
  formId: '4521', empty: 'false',
  online: { version: '2', at: '2026-12-09T17:05:00.000Z' },
  counts: { waiting: '2', inProgress: '1', notStarted: '1', done: '3', online: '1' },
  groups: {
    waiting: [{ id: 'r7k2p', title: 'Ajouter le motif d\u2019absence', status: 'to_decide', decisionId: 'd4m1q', question: 'Liste fixe ou texte libre ?' },
      { id: 'r2b8c', title: 'Boutons Valider et Refuser pour le manager', status: 'to_validate', validationId: 'v8k2c', page: 'Validation' }],
    inProgress: { id: 'r5t1z', title: 'Afficher le solde de cong\u00e9s', status: 'in_progress', note: 'Essai dans l\u2019aper\u00e7u.', attachment: { name: 'capture.png', available: 'false' } },
    notStarted: [{ id: 'r6y3w', title: 'Calculer la date de retour', status: 'not_started', after: 'r5t1z', afterTitle: 'Afficher le solde de cong\u00e9s', page: 'Demande' }],
    done: [{ id: 'r1a0b', title: 'Mail au manager', status: 'done' }, { id: 'r3c4d', title: 'Couleurs de l\u2019entreprise', status: 'done' }, { id: 'r9z9z', title: 'Export du mois', status: 'done' }]
  },
  open: { publish: null },
  journal: [
    { kind: 'changed', at: '2026-12-10T21:39:00.000Z', id: 'd4m1q', question: 'Motif ?', answer: 'texte libre', from: 'Liste fixe', recommended: 'false', current: 'true', request: 'Ajouter le motif d\u2019absence' },
    { kind: 'decided', at: '2026-12-10T21:12:00.000Z', id: 'd4m1q', question: 'Motif ?', answer: 'liste fixe', recommended: 'true', current: 'false', request: 'Ajouter le motif d\u2019absence' },
    { kind: 'published', at: '2026-12-09T17:05:00.000Z', id: 'p1aaaa', version: '2', losingCount: '1', gainingCount: '0' }
  ]
};

test('outside the No Code panel or without an open application, no strip and no call', () => {
  for (const options of [{ nocode: false }, { formId: '' }, { formId: '../x' }]) {
    const p = panel(options);
    assert.equal(p.pmView(), null);
    assert.deepEqual(p.calls, []);
  }
});

test('the list of the open application is read once, nothing is ever swept; another application starts over', async () => {
  const p = panel({ answers: { 'AgentProjectState:read': { ok: true, project: VIEW } } });
  assert.equal(p.pmView(), null, 'nothing shown before the answer');
  assert.equal(p.pmView(), null);
  await settle();
  assert.deepEqual(p.calls, [['lib_ConvertigoAssistant.AgentProjectState', { formId: '4521' }]]);
  const pm = p.pmView();
  assert.equal(pm.counts.waiting, 2);
  assert.equal(pm.groups.inProgress.length, 1, 'a single item comes back as a list');
  assert.equal(pm.empty, false);
  p.local.PmSheetOpen = true;
  p.local.NoCodeSelectedFormId = '4522';
  assert.equal(p.pmView(), null);
  assert.equal(p.local.PmSheetOpen, false);
  await settle();
  assert.deepEqual(p.calls.slice(1), [['lib_ConvertigoAssistant.AgentProjectState', { formId: '4522' }]]);
});

test('the strip counts as on the S1 boards, and says it in words when the list is empty or nothing waits', () => {
  const p = panel();
  const pm = p.pmShape(VIEW);
  assert.deepEqual(plain(p.pmStrip(pm)), { empty: '', parts: [
    { kind: 'waiting', text: '2 vous attendent' }, { kind: 'progress', text: '1 en cours' }, { kind: 'done', text: '3 faites' }] });
  assert.equal(p.pmGroups(pm).find(g => g.kind === 'done').items.length, 3, 'the strip counts what the list shows');
  assert.equal(p.pmStrip(p.pmShape({ formId: '4521', empty: true })).empty, 'Aucune demande pour l\u2019instant');
  const quiet = p.pmShape({ ...VIEW, counts: { waiting: 0, inProgress: 0, notStarted: 0, done: 0, online: 4 }, online: { version: '3' } });
  assert.equal(p.pmStrip(quiet).empty, 'Rien ne vous attend \u00b7 v3 en ligne');
  const one = p.pmShape({ ...VIEW, counts: { waiting: 1, inProgress: 0, notStarted: 2, done: 0, online: 0 } });
  assert.deepEqual(plain(p.pmStrip(one).parts.map(part => part.text)), ['1 vous attend']);
  assert.equal(panel({ lang: 'en' }).pmStrip(pm).parts[0].text, '2 waiting for you');
});

test('the list: groups in order, the lines under the titles, the publication box and its next version', () => {
  const p = panel();
  const pm = p.pmShape(VIEW);
  assert.deepEqual(plain(p.pmGroups(pm).map(g => [g.kind, g.title, g.items.length])), [
    ['waiting', 'Vous attendent', 2], ['progress', 'En cours', 1], ['notstarted', 'Pas commenc\u00e9es', 1], ['done', 'Faites depuis la v2', 3]]);
  assert.equal(p.pmItemLine(pm.groups.waiting[0]), 'Liste fixe ou texte libre ?', 'the question, without its page');
  assert.equal(p.pmItemLine(pm.groups.waiting[1]), 'Page Validation');
  assert.equal(p.pmItemLine({ status: 'in_progress', page: 'Page 1' }), 'Page 1', 'never "Page Page 1" (bench 11/12)');
  assert.equal(p.pmEntryDetail({ kind: 'validated', page: 'Page 1' }), 'Page 1');
  assert.equal(p.pmItemLine(pm.groups.inProgress[0]), 'Essai dans l\u2019aper\u00e7u. \u00b7 capture supprim\u00e9e avec sa conversation');
  assert.equal(p.pmItemLine(pm.groups.notStarted[0]), 'Apr\u00e8s \u00ab Afficher le solde de cong\u00e9s \u00bb');
  assert.equal(p.pmItemLine({ status: 'to_decide', putOff: 'true', question: 'Q ?' }), 'D\u00e9cision remise \u00e0 plus tard');
  const pub = p.pmPublication(pm);
  assert.match(pub.title, /^v2 en ligne depuis le 09\/12$/);
  assert.equal(pub.line, '3 changements valid\u00e9s ne sont pas encore en ligne.');
  assert.equal(pub.next, '3');
  p.pmPrepare(pub.next);
  assert.equal(p.composer, 'Pr\u00e9pare la publication de la v3 : dis-moi ce qu\u2019elle contient avant de publier.', 'put in the composer, never sent');
  // the catalog of the open application says for sure what is online; the list only adds its date
  p.local.NoCodeContextCatalog = { selectedForm: { id: '4521', publication: { status: 'never' } } };
  assert.deepEqual(plain(p.pmPublication(p.pmShape({ formId: '4521', counts: { done: 1 } }))),
    { title: 'Pas encore publi\u00e9e', line: '1 changement valid\u00e9 n\u2019est pas encore en ligne.', next: '1' });
  p.local.NoCodeContextCatalog = { selectedForm: { id: '4521', publication: { status: 'published', version: '4' } } };
  assert.equal(p.pmPublication(pm).title, 'v4 en ligne', 'the catalog wins; no date seen for v4');
  p.local.NoCodeContextCatalog = {};
  assert.equal(p.pmPublication(p.pmShape({ formId: '4521', empty: true })), null, 'a cleared list says nothing it does not know');
});

test('the journal: the answer, (Recommand\u00e9), the request, the change from before, the publication with its counts', () => {
  const p = panel();
  const [changed, decided, published] = p.pmShape(VIEW).journal;
  assert.equal(p.pmEntryAnswer(changed), 'texte libre');
  assert.equal(p.pmEntryDetail(changed), 'avant : Liste fixe \u00b7 Ajouter le motif d\u2019absence');
  assert.equal(p.pmEntryAnswer(decided), 'liste fixe');
  assert.equal(p.pmEntryTitle(published), 'Publi\u00e9e \u00b7 v2');
  assert.equal(p.pmEntryAnswer(published), '1 ont perdu l\u2019acc\u00e8s');
  assert.match(p.pmWhen(new Date().toISOString()), / \u00b7 aujourd\u2019hui$/);
  assert.match(p.pmWhen('2026-12-09T17:05:00.000Z'), /^09\/12 \u00b7 \d\d:\d\d$/);
});

test('clearing: asked from the menu, confirmed, then the list is empty; a failure says so and keeps the list', async () => {
  const p = panel({ answers: { 'AgentProjectState:read': { ok: true, project: VIEW }, 'AgentProjectAction:clear': { ok: true, cleared: true, project: { formId: '4521', empty: true } } } });
  p.pmView();
  await settle();
  p.pmToggle(true);
  p.pmToggleMenu();
  assert.equal(p.local.PmMenuOpen, true);
  p.pmAskClear();
  assert.deepEqual([p.local.PmMenuOpen, p.local.PmConfirmClear], [false, true]);
  p.pmCancelClear();
  assert.equal(p.local.PmConfirmClear, false);
  assert.equal(p.calls.filter(c => c[0].endsWith('AgentProjectAction')).length, 0, 'nothing cleared without the confirmation');
  p.pmAskClear();
  p.pmClear();
  p.pmClear();
  await settle();
  const clears = p.calls.filter(c => c[0].endsWith('AgentProjectAction'));
  assert.deepEqual(clears, [['lib_ConvertigoAssistant.AgentProjectAction', { formId: '4521', action: 'clear' }]], 'once');
  assert.equal(p.pmView().empty, true);
  assert.equal(p.local.PmNotice, 'Demandes et journal effac\u00e9s.');

  const failing = panel({ answers: { 'AgentProjectState:read': { ok: true, project: VIEW }, 'AgentProjectAction:clear': new Error('network') } });
  failing.pmView();
  await settle();
  failing.pmAskClear();
  failing.pmClear();
  await settle();
  assert.equal(failing.pmView().counts.waiting, 2, 'the list stays');
  assert.equal(failing.local.PmNotice, 'L\u2019effacement n\u2019a pas abouti. R\u00e9essayez.');
});

test('every text exists in the four languages', () => {
  const source = pageClass();
  const block = source.slice(source.indexOf('public pmText('), source.indexOf('public pmLanguage('));
  const keys = lang => [...new RegExp(lang + ': \\{([^\\n]*)\\},?\\n').exec(block)[1].matchAll(/(\w+): "/g)].map(m => m[1]).sort();
  const fr = keys('fr');
  assert.ok(fr.length > 60);
  for (const lang of ['en', 'it', 'es']) assert.deepEqual(keys(lang), fr, lang);
});

test('the strip is the last part of the header; the clear action sits in the menu of the list, behind a confirmation', () => {
  const page = read('_c8oProject/mobilePages/Page.yaml');
  const strip = page.indexOf('  \u2193ProjectStrip [ngx.components.UICustom-1797610000101]: \n');
  assert.ok(strip > page.indexOf('\u2193Header ['), 'inside the header');
  assert.equal(page.indexOf('\u2193Content [ngx.components.UIDynamicElement-1772100000030]: \n'), page.indexOf('\n', page.indexOf('htmlTemplate: ', strip)) + 1, 'just before the content');
  const template = page.slice(page.indexOf('htmlTemplate: ', strip), page.indexOf('\n', page.indexOf('htmlTemplate: ', strip)));
  assert.match(template, /class="tigo-pm-strip" \(click\)="pmToggle\(\)" \[attr\.aria-expanded\]="local\?\.PmSheetOpen === true"/);
  assert.match(template, /role="menu">.*\(click\)="pmAskClear\(\)"/);
  assert.match(template, /role="alertdialog".*\(click\)="pmClear\(\)"/);
  assert.ok(page.includes('\u2193TigoProjectStyle [ngx.components.UIStyle-1797610000102]: '));
  assert.match(page, /@media \(max-width: 429px\) \{\n {10}\.tigo-pm-strip \{/);
});

// ---- the cards under the last answer ------------------------------------------------------------------------------------

const DECISION = { id: 'd4m1q', state: 'open', question: 'Motif ?', why: 'Pourquoi.', topic: 'Motif', requestId: 'r7k2p', askedAt: '2026-12-11T09:00:00.000Z',
  options: [{ label: 'Liste fixe', recommended: 'true' }, { label: 'Texte libre' }] };
const VALIDATION = { id: 'v8k2c', state: 'open', requestId: 'r2b8c', page: { name: 'Validation', techName: 'validation_page' }, beforeVersion: '2', askedAt: '2026-12-11T09:05:00.000Z' };
const PUBLISH = { id: 'p3n7d', state: 'asked', rev: '45-abc', version: '3', current: { version: '2', access: 'authenticated' },
  access: { status: 'computed', key: 'k1', losingCount: 7, gainingCount: 0, reach: { users: 12, groups: 2, anyone: false } },
  validation: { errorCount: 0, warningCount: 1 }, checks: '3 pages regard\u00e9es', askedAt: '2026-12-11T09:10:00.000Z' };
const CARDS_VIEW = { ...VIEW, open: { decisions: DECISION, validations: [VALIDATION], publish: PUBLISH }, decided: [] };

function cardsPanel(answers = {}) {
  const p = panel({ answers: { 'AgentProjectState:read': { ok: true, project: CARDS_VIEW }, ...answers } });
  p.answer = { type: 'assistant', id: 'run-1', msg: 'Une question.' };
  p.lastAgentMessageItem = () => p.answer;
  p.pmSanitizer = { bypassSecurityTrustResourceUrl: url => ({ safe: url }) };
  p.sent = [];
  p.chatfooter = { setQuestionText(text) { p.composer = text; }, submitQuestionFromUI() { p.sent.push(p.composer); } };
  return p;
}

test('the open cards show under the last answer only, once the turn is over; the calls of a turn read the list again', async () => {
  const p = cardsPanel();
  p.pmView();
  await settle();
  const cards = p.pmCardsFor(p.answer);
  assert.deepEqual(plain(cards.decisions.map(d => d.id)), ['d4m1q'], 'a single decision comes back as a list');
  assert.deepEqual(plain(cards.decisions[0].options.map(o => o.label)), ['Liste fixe', 'Texte libre']);
  assert.equal(cards.validations[0].id, 'v8k2c');
  assert.equal(cards.publish.id, 'p3n7d');
  assert.equal(p.pmCardsFor({ type: 'assistant', id: 'run-0' }), null, 'never under an older answer');
  p.local.IsProcessing = true;
  assert.equal(p.pmCardsFor(p.answer), null, 'not while a turn runs');
  p.local.IsProcessing = false;
  await settle();
  const before = p.calls.length;
  p.pmCardsFor(p.answer);
  await settle();
  assert.equal(p.calls.length, before, 'the same answer: no new read');
  p.answer.projectCalls = [{ kind: 'decision', callId: 'c1', answer: { status: 'ok', id: 'd4m1q' } }];
  p.pmCardsFor(p.answer);
  p.pmCardsFor(p.answer);
  await settle();
  assert.equal(p.calls.length, before + 1, 'read again once for the calls of this turn');
  p.local.PmSheetOpen = true;
  p.answer = { type: 'assistant', id: 'run-2', msg: 'Suite.' };
  p.pmCardsFor(p.answer);
  await settle();
  assert.equal(p.calls.length, before + 2, 'a new answer reads the list again');
  assert.equal(p.local.PmSheetOpen, true, 'without closing what the user opened');
});

test('the frames: the viewer of the open application on the page of the card, the version online or the draft, never an address from the answer', () => {
  const p = cardsPanel();
  p.local.NoCodeSelectedFormId = '4521';
  const after = p.pmFrameSrc(VALIDATION, false).safe;
  const before = p.pmFrameSrc(VALIDATION, true).safe;
  assert.match(after, /\/projects\/C8Oforms\/DisplayObjects\/mobile\/viewer\/4521\/:edit\/:i\?previewFrame=1&previewPage=validation_page$/);
  assert.match(before, /\/projects\/C8Oforms\/DisplayObjects\/mobile\/viewer\/published_4521\/:edit\/:i\?previewFrame=1&previewPage=validation_page$/);
  assert.equal(p.pmFrameSrc(VALIDATION, false), p.pmFrameSrc(VALIDATION, false), 'one safe value per address');
  assert.equal(p.pmFrameSrc({ ...VALIDATION, page: { techName: '../x' } }, false), null);
});

test('the go card says access as section 3.5: names and "et N autres", "personne" only for a computed 0, nothing guessed', () => {
  const p = cardsPanel();
  const calls = [{ kind: 'publish', answer: { id: 'p3n7d', access: { status: 'computed', losingCount: 7, gainingCount: 0,
    losing: [1, 2, 3, 4, 5].map(i => ({ who: 'u' + i + '@corp.example', kind: 'user', roles: ['shared'] })), reach: { users: 12, groups: 2 } } } }];
  const live = p.pmAccessView(PUBLISH, calls);
  assert.equal(live.losing, 'u1@corp.example \u00b7 partage ; u2@corp.example \u00b7 partage ; u3@corp.example \u00b7 partage ; u4@corp.example \u00b7 partage ; u5@corp.example \u00b7 partage et 2 autres');
  assert.equal(live.gaining, 'personne');
  assert.deepEqual([live.losingAlert, live.gainingPositive], [true, false], 'red for a real loss only, a computed zero said plainly');
  assert.equal(live.reach, '12 comptes, 2 groupes');
  assert.equal(p.pmAccessView(PUBLISH, []).losing, '7 comptes', 'reopened: the list keeps the numbers only');
  const first = p.pmAccessView({ ...PUBLISH, access: { status: 'computed', firstPublication: true, losingCount: 0, reach: { users: 3, anyone: true } } }, []);
  assert.deepEqual(plain(first), { computed: true, losing: '', losingAlert: false, gaining: '', gainingPositive: false, reach: '3 comptes, toute personne qui a le lien' }, 'a first publication takes access from nobody');
  // bench 11/12: a first publication that reaches no account showed "Perd l'acc\u00e8s : personne" and no reach
  const alone = p.pmAccessView({ ...PUBLISH, access: { status: 'computed', firstPublication: true, losingCount: 0, reach: { users: 0, groups: 0, anyone: false } } }, []);
  assert.deepEqual(plain(alone), { computed: true, losing: '', losingAlert: false, gaining: '', gainingPositive: false, reach: 'ses auteurs seulement' });
  const nobodyLoses = p.pmAccessView({ ...PUBLISH, access: { status: 'computed', losingCount: 0, gainingCount: 2, reach: { users: 4 } } }, []);
  assert.deepEqual([nobodyLoses.losing, nobodyLoses.losingAlert, nobodyLoses.gaining, nobodyLoses.gainingPositive], ['personne', false, '2 comptes', true]);
  assert.ok(read('_c8oProject/mobilePages/Page.yaml').includes('<p *ngIf="access.losing" [class.is-losing]="access.losingAlert">'), 'red only with the alert');
  assert.ok(read('_c8oProject/mobilePages/Page.yaml').includes('<p *ngIf="access.gaining" [class.is-gaining]="access.gainingPositive">'), 'a gain is never red');
  const template = read('_c8oProject/mobilePages/Page.yaml');
  assert.ok(template.includes('<p *ngIf="access.losing" [class.is-losing]="access.losingAlert">'), 'no losing line when there is none to say');
  const unavailable = p.pmAccessView({ ...PUBLISH, access: { status: 'unavailable', reason: 'unsupported', settingsChanged: true } }, []);
  assert.deepEqual(plain(unavailable), { computed: false, online: 'En ligne : avec connexion', settingsChanged: 'Les r\u00e9glages d\u2019acc\u00e8s ont chang\u00e9 depuis la v2.' });
  const go = p.pmGoView(PUBLISH);
  assert.equal(go.title, 'Publier la v3 de Cong\u00e9s ?');
  assert.equal(go.checked, 'aucune erreur \u00b7 1 avertissement \u00b7 3 pages regard\u00e9es');
  assert.equal(go.button, 'Publier la v3');
  const source = pageClass();
  assert.equal(/comme la v|same as v|come la v|como la v/i.test(source.slice(source.indexOf('public pmText('), source.indexOf('public pmLanguage('))), false, 'never "as vN"');
});

test('a click is recorded, then its message sent as the user\u2019s; put off and not now send nothing', async () => {
  const p = cardsPanel({
    'AgentProjectAction:decide': { ok: true, message: 'Liste fixe', line: 'x', project: CARDS_VIEW },
    'AgentProjectAction:put_off': { ok: true, message: '', line: '', project: CARDS_VIEW },
    'AgentProjectAction:go': { ok: false, error: { code: 'stale_card' }, project: CARDS_VIEW }
  });
  p.pmView();
  await settle();
  p.pmAct({ action: 'decide', decisionId: 'd4m1q', option: 1 });
  p.pmAct({ action: 'decide', decisionId: 'd4m1q', option: 2 });
  await settle();
  assert.deepEqual(p.calls.slice(-1), [['lib_ConvertigoAssistant.AgentProjectAction', { formId: '4521', action: 'decide', decisionId: 'd4m1q', option: '1' }]], 'one click at a time');
  assert.deepEqual(p.sent, ['Liste fixe']);
  p.pmAct({ action: 'put_off', decisionId: 'd4m1q' });
  await settle();
  assert.deepEqual(p.sent, ['Liste fixe'], 'put off sends nothing');
  p.pmAct({ action: 'go', publishId: 'p3n7d', text: 'Publie la v3.' });
  await settle();
  assert.deepEqual(p.sent, ['Liste fixe'], 'a refused click sends nothing');
  assert.equal(p.local.PmCardError, 'Le clic n\u2019a pas \u00e9t\u00e9 enregistr\u00e9. R\u00e9essayez.');
});

test('the catalog says never published while the journal speaks of a v2: the box says why and offers no v1', () => {
  const p = panel();
  p.local.NoCodeContextCatalog = { selectedForm: { id: '4521', publication: { status: 'never' } } };
  const pm = p.pmShape(VIEW);
  assert.deepEqual(plain(p.pmPublication(pm)), { title: 'Pas encore publi\u00e9e',
    line: 'Le journal parle d\u2019une v2, mais l\u2019appli n\u2019est plus en ligne. 3 changements valid\u00e9s ne sont pas encore en ligne.', next: '' });
  assert.equal(p.pmGroups(pm).find(g => g.kind === 'done').title, 'Faites', 'the same title at every width, from the catalog');
  p.local.NoCodeContextCatalog = { selectedForm: { id: '4521', publication: { status: 'published', version: '2' } } };
  assert.equal(p.pmGroups(pm).find(g => g.kind === 'done').title, 'Faites depuis la v2');
  assert.equal(p.pmPublication(pm).next, '3');
});

test('an answer whose send failed: the panel says it has not reached Tigo and sends it again on demand', async () => {
  const p = cardsPanel({ 'AgentProjectState:read': { ok: true, project: { ...CARDS_VIEW, open: {}, undelivered: { card: 'p3n7d', message: 'Publie la v3.', at: '2026-12-11T10:00:00.000Z' } } } });
  p.pmResend = undefined;
  const source = pageClass();
  assert.ok(source.includes('public pmResend(entry: any) {'));
  p.pmView();
  await settle();
  const cards = p.pmCardsFor(p.answer);
  assert.deepEqual(plain(cards.undelivered), [{ card: 'p3n7d', message: 'Publie la v3.', at: '2026-12-11T10:00:00.000Z' }]);
  assert.equal(p.pmText('undelivered', { m: 'Publie la v3.' }), 'Votre r\u00e9ponse \u00ab Publie la v3. \u00bb n\u2019est pas encore partie vers Tigo.');
  const template = read('_c8oProject/mobilePages/Page.yaml');
  assert.match(template, /<section \*ngFor="let u of cards\.undelivered" class="tigo-pm-card is-undelivered" role="status">.*\(click\)="pmResend\(u\)"/);
});

test('an answered card folds at its place: one line under the answer of its turn, Changer within reach, after a reload too', async () => {
  const folded = [
    { kind: 'decided', id: 'd4m1q', runId: 'run-1', title: 'Motif d\u2019absence', answer: 'liste fixe' },
    { kind: 'validated', id: 'v8k2c', runId: 'run-2', title: 'Th\u00e8me \u00c9meraude' },
    { kind: 'go', id: 'p3n7d', runId: 'run-3', version: '2' },
    { kind: 'published', id: 'p1aaaa', runId: 'run-0', version: '1' },
    { kind: 'put_off', id: 'd1bbbb', runId: 'run-2', title: 'Couleurs' }
  ];
  const p = panel({ answers: { 'AgentProjectState:read': { ok: true, project: { ...VIEW, folded } } } });
  p.pmView();
  await settle();
  assert.deepEqual(plain(p.pmFoldedFor({ id: 'run-2' }).map(f => p.pmFoldedText(f))), ['Valid\u00e9 \u00b7 Th\u00e8me \u00c9meraude', 'D\u00e9cision remise \u00e0 plus tard \u00b7 Couleurs']);
  assert.equal(p.pmFoldedText(p.pmFoldedFor({ id: 'run-1' })[0]), 'D\u00e9cid\u00e9 \u00b7 Motif d\u2019absence : liste fixe');
  assert.equal(p.pmFoldedText(p.pmFoldedFor({ id: 'run-3' })[0]), 'Go donn\u00e9 \u00b7 v2');
  assert.equal(p.pmFoldedText(p.pmFoldedFor({ id: 'run-0' })[0]), 'Publi\u00e9e \u00b7 v1');
  assert.equal(p.pmFoldedFor({ id: 'run-9' }), null);
  const template = read('_c8oProject/mobilePages/Page.yaml');
  assert.match(template, /<div \*ngIf="pmFoldedFor\(item\) as folded" class="tigo-pm-folded">.*\(click\)="pmOpen\(\{ decisionId: f\.id, change: true \}\)">\{\{pmText\(''change''\)\}\}/);
});

test('nothing published after a go (contract 3.7): each refusal says why on the up-to-date card, in the four languages; the go folds in "nothing left"', () => {
  const p = panel();
  const said = {
    draft: p.pmRefusalText({ code: 'go_required', reason: 'draft_changed' }, true),
    expired: p.pmRefusalText({ code: 'go_required', reason: 'expired' }, true),
    access: p.pmRefusalText({ code: 'access_moved' }, true),
    noGo: p.pmRefusalText({ code: 'go_required', reason: 'no_pass' }, true)
  };
  assert.equal(said.draft, 'Rien n’est publié : l’application a changé depuis votre go. Voici la carte à jour : vérifiez-la, puis publiez de nouveau.');
  assert.equal(said.expired, 'Rien n’est publié : votre go date de plus de 10 minutes. Voici la carte à jour : vérifiez-la, puis publiez de nouveau.');
  assert.equal(said.access, 'Rien n’est publié : qui verra l’application a changé depuis votre go. Voici la carte à jour : vérifiez-la, puis publiez de nouveau.');
  assert.equal(said.noGo, 'Rien n’est publié : Tigo a voulu publier sans votre go. Voici la carte à jour : vérifiez-la, puis publiez de nouveau.');
  assert.equal(p.pmRefusalText({ code: 'conflict', reason: 'draft_changed' }, false), 'Rien n’est publié : l’application a changé depuis votre go.');
  assert.equal(p.pmRefusalText({ code: 'invalid' }, false), 'Rien n’est publié : la publication n’a pas abouti.');
  for (const lang of ['en', 'it', 'es']) {
    const other = panel({ lang });
    const texts = ['draft_changed', 'expired', 'no_pass'].map(reason => other.pmRefusalText({ code: 'go_required', reason }, true))
      .concat([other.pmRefusalText({ code: 'access_moved' }, true), other.pmFoldedText({ kind: 'refused', version: '3', newer: 'true' })]);
    assert.equal(new Set(texts).size, 5, lang + ': five different texts');
    for (const text of texts) assert.doesNotMatch(text, /^refused|^fold|\{v\}/, lang + ': ' + text);
  }
  // the go of the card that went nowhere: short when the newer card says why (newer comes as text after the XML), else the reason
  assert.equal(p.pmFoldedText({ kind: 'refused', version: '3', newer: 'true', refusal: { code: 'access_moved' } }), 'Go donné · v3 · rien n’est parti');
  assert.equal(p.pmFoldedText({ kind: 'refused', version: '3', newer: 'false', refusal: { code: 'go_required', reason: 'expired' } }), 'Rien n’est publié : votre go date de plus de 10 minutes.');
  // the up-to-date card shows the accounts of the refusal's card, which the list keeps as numbers only
  const card = { id: 'p5f2a9', version: '3', access: { status: 'computed', losingCount: '1', reach: { users: '1' } } };
  const calls = [{ kind: 'published', answer: { status: 'refused', card: { id: 'p5f2a9', access: { status: 'computed', losingCount: 1, losing: [{ who: 'pm-bob', kind: 'user', roles: ['edit'] }], reach: { users: 1 } } } } }];
  assert.match(p.pmAccessView(card, calls).losing, /pm-bob/);
  // "access" alone adds nothing to a name (bench pmgo: « pm-bob@test.local · accès »): only telling roles are shown
  const accessOnly = [{ kind: 'published', answer: { status: 'refused', card: { id: 'p5f2a9', access: { status: 'computed', losingCount: 1,
    losing: [{ who: 'pm-bob@test.local', kind: 'user', roles: ['access'] }], reach: { users: 1 } } } } }];
  assert.equal(p.pmAccessView(card, accessOnly).losing, 'pm-bob@test.local');
  const withRoles = [{ kind: 'published', answer: { status: 'refused', card: { id: 'p5f2a9', access: { status: 'computed', losingCount: 1,
    losing: [{ who: 'pm-bob@test.local', kind: 'user', roles: ['responses', 'access'] }], reach: { users: 1 } } } } }];
  assert.match(p.pmAccessView(card, withRoles).losing, /^pm-bob@test\.local · [^,]+$/, 'one telling role, no « accès »');
  const template = read('_c8oProject/mobilePages/Page.yaml');
  assert.ok(template.includes('<p *ngIf="p.notice" class="tigo-pm-card-notice" role="status"><ion-icon name="alert-circle-outline" aria-hidden="true"></ion-icon><span>{{pmRefusalText(p.notice, true)}}</span></p>'));
  assert.ok(template.includes("(f.kind === ''refused'' ? ''alert-circle-outline'' : ''checkmark-circle-outline'')"), 'the template is a quoted YAML string');
  assert.ok(template.includes('.tigo-pm-card-notice {'));
});

// test-nocode 12/12: the list blinked while the agent wrote with the sheet open. The template asked pmGroups for new
// groups at each check of the page (many a second during a turn), and ngFor without a key drew the list again each time.
test('the list stays drawn while a turn runs: same groups, same list on an identical reading, keys on every repeated line', async () => {
  const p = panel({ answers: { 'AgentProjectState:read': { ok: true, project: VIEW } } });
  p.pmView();
  await settle();
  const pm = p.pmView();
  const groups = p.pmGroups(pm);
  assert.equal(p.pmGroups(pm), groups, 'the same groups at each check of the page');
  assert.equal(p.pmGroups(p.pmView()), groups);
  // a reading that brings the same list keeps the list shown, and its groups
  p.pmLoad();
  await settle();
  assert.equal(p.pmView(), pm, 'identical reading: the list shown is kept');
  assert.equal(p.pmGroups(p.pmView()), groups);
  // a reading that brings a change replaces it once
  const changed = JSON.parse(JSON.stringify(VIEW));
  changed.groups.done.push({ id: 'r0new', title: 'Nouvelle', status: 'done' });
  changed.counts.done = '4';
  p.c8o.callJsonObject = (requestable, params) => ({ async: () => Promise.resolve({ result: { ok: true, project: changed } }) });
  p.pmLoad();
  await settle();
  const next = p.pmView();
  assert.notEqual(next, pm);
  assert.notEqual(p.pmGroups(next), groups);
  assert.equal(p.pmGroups(next).find(g => g.kind === 'done').items.length, 4);
  // the language or the version online changes the titles: new groups then
  const again = p.pmGroups(next);
  p.translate.currentLang = 'en';
  assert.notEqual(p.pmGroups(next), again);
  assert.equal(p.pmGroups(next).find(g => g.kind === 'done').title, 'Done since v2');
  // keys: the kind of a group or of a count, the id of a request, a journal entry by its kind, id and date
  assert.equal(p.pmTrackKind(0, { kind: 'done' }), 'done');
  assert.equal(p.pmTrackId(3, { id: 'r1a0b' }), 'r1a0b');
  assert.equal(p.pmTrackId(3, {}), 3);
  assert.equal(p.pmTrackEntry(0, VIEW.journal[0]), 'changed:d4m1q:2026-12-10T21:39:00.000Z');
  assert.notEqual(p.pmTrackEntry(0, VIEW.journal[0]), p.pmTrackEntry(1, VIEW.journal[1]));
  assert.equal(p.pmTrackFolded(0, { kind: 'decided', id: 'd4m1q' }), 'decided:d4m1q');
  const template = read('_c8oProject/mobilePages/Page.yaml');
  for (const loop of ['*ngFor="let part of s.parts; let i = index; trackBy: pmTrackKind"', '*ngFor="let group of pmGroups(pm); trackBy: pmTrackKind"',
    '*ngFor="let item of group.items; trackBy: pmTrackId" class="tigo-pm-item"', '*ngFor="let item of group.items; trackBy: pmTrackId" class="tigo-pm-done-line"',
    '*ngFor="let entry of pm.journal; trackBy: pmTrackEntry"', '*ngFor="let f of folded; trackBy: pmTrackFolded"']) {
    assert.ok(template.includes(loop), loop);
  }
  assert.equal((template.match(/\*ngFor="let (?:part|group|item|entry|f) of (?:s\.parts|pmGroups\(pm\)|group\.items|pm\.journal|folded)(?:; let i = index)?"/g) || []).length, 0, 'no list of the strip without its key');
});
