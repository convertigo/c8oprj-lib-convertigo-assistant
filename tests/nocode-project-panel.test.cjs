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
const PM = ['pmActive', 'pmFormId', 'pmView', 'pmLoad', 'pmSweepOnce', 'pmShape', 'pmText', 'pmLanguage', 'pmAppName', 'pmTitle', 'pmOnlineVersion',
  'pmStrip', 'pmGroups', 'pmItemLine', 'pmPublication', 'pmPrepare', 'pmWhen', 'pmEntryTitle', 'pmEntryAnswer', 'pmEntryDetail',
  'pmToggle', 'pmToggleMenu', 'pmShowJournal', 'pmOpen', 'pmAskClear', 'pmCancelClear', 'pmClear'];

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
  const p = subject(pageClass(), PM);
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

test('the list of the open application is read once, with one sweep per panel load; another application starts over', async () => {
  const p = panel({ answers: { 'AgentProjectState:read': { ok: true, project: VIEW } } });
  assert.equal(p.pmView(), null, 'nothing shown before the answer');
  assert.equal(p.pmView(), null);
  await settle();
  assert.deepEqual(p.calls, [
    ['lib_ConvertigoAssistant.AgentProjectState', { action: 'sweep' }],
    ['lib_ConvertigoAssistant.AgentProjectState', { formId: '4521' }]
  ]);
  const pm = p.pmView();
  assert.equal(pm.counts.waiting, 2);
  assert.equal(pm.groups.inProgress.length, 1, 'a single item comes back as a list');
  assert.equal(pm.empty, false);
  p.local.PmSheetOpen = true;
  p.local.NoCodeSelectedFormId = '4522';
  assert.equal(p.pmView(), null);
  assert.equal(p.local.PmSheetOpen, false);
  await settle();
  assert.deepEqual(p.calls.slice(2), [['lib_ConvertigoAssistant.AgentProjectState', { formId: '4522' }]], 'one sweep per panel load');
});

test('the strip counts as on the S1 boards, and says it in words when the list is empty or nothing waits', () => {
  const p = panel();
  const pm = p.pmShape(VIEW);
  assert.deepEqual(plain(p.pmStrip(pm)), { empty: '', parts: [
    { kind: 'waiting', text: '2 vous attendent' }, { kind: 'progress', text: '1 en cours' }, { kind: 'done', text: '4 faites' }] });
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
