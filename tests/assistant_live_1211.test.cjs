// Defects of the live check of 11/12 (test-nocode, MCP b.81 / Bridge b.48 / Assistant b.62) that are not about the
// conversation Flash records (those are in assistant_flash_mode.test.cjs and assistant_prewarm.test.cjs):
// - D3: on an application Flash created, the suggestion of its state said "La table « 7143 » est vide": a table bound by
//   its id has no name in the form, the Baserow catalog read by the same call has it.
// node --test tests/assistant_live_1211.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, backendParts } = require('./helpers/assistant-source.cjs');

const plain = (value) => JSON.parse(JSON.stringify(value));
const backend = read('js/agent_bridge_client.js');

function subject(names, sandbox = {}) {
  const source = pageClass();
  const ast = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const members = ast.statements.find(ts.isClassDeclaration).members.filter((m) => m.name && names.includes(m.name.getText(ast)));
  assert.deepEqual(members.map((m) => m.name.getText(ast)).sort(), [...names].sort());
  vm.runInNewContext(ts.transpileModule('class Subject { ' + members.map((m) => m.getText(ast)).join('\n') + ' }; this.Subject = Subject;',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  return new sandbox.Subject();
}

// ---- D3, server: the name of a table bound by its id ------------------------------------------------------------------------

function tableServer() {
  const context = { trim: (v) => String(v == null ? '' : v).replace(/^\s+|\s+$/g, '') };
  vm.runInNewContext(backendParts(['noCodeFormBaserowTables', 'nameNoCodeFormTables'], []), context);
  return context;
}

test('a table a form binds by its id gets its name from the Baserow catalog of the user', () => {
  const c = tableServer();
  // as Flash and nocode-app-create bind a grid: the id alone; as the editor of C8Oforms binds one: the path
  const doc = { formulaire: [{ config: { forms_config: { str: JSON.stringify({ table_id: '7143' }) } } },
    { config: { forms_config: { table_id: 'Espace~>Prêts de matériel~>Emprunteurs', table_id_int: 7150 } } }, { config: { forms_config: { table_id_int: 7199 } } }] };
  const tables = plain(c.noCodeFormBaserowTables(doc));
  assert.deepEqual(tables, [{ id: '7143', name: '', base: '' }, { id: '7150', name: 'Emprunteurs', base: 'Prêts de matériel' }, { id: '7199', name: '', base: '' }]);
  const rows = [{ id: '7143', name: '', rows: 0 }, { id: '7150', name: 'Emprunteurs', rows: 3 }, { id: '7199', name: '', rows: 0 }];
  c.nameNoCodeFormTables(rows, [{ id: 7150, name: 'Autre nom' }, { id: 7143, name: 'Prêts' }, { tableId: '7143', tableName: 'Doublon' }, { id: 1, name: 'Ailleurs' }]);
  assert.deepEqual(plain(rows), [{ id: '7143', name: 'Prêts', rows: 0 }, { id: '7150', name: 'Emprunteurs', rows: 3 }, { id: '7199', name: '', rows: 0 }],
    'the name the form gives is kept; a table the catalog does not list stays without a name');
  for (const [list, catalog] of [[null, [{ id: 1, name: 'A' }]], [[], [{ id: 1, name: 'A' }]], [[{ id: '1', name: '' }], null], [[{ id: '1', name: '' }], []]]) {
    assert.doesNotThrow(() => c.nameNoCodeFormTables(list, catalog));
  }
  // read where the catalog of the open application is built: after the Baserow catalog, by the same call
  const catalog = backend.slice(backend.indexOf('function noCodeContextCatalogFromScope('), backend.indexOf('// ---- Flash mode of the No Code panel'));
  assert.ok(catalog.indexOf('baserow = loadNoCodeBaserowCatalog(options);') < catalog.indexOf('nameNoCodeFormTables(details.form.tables, baserow.tables);'));
  assert.match(catalog, /if \(details\.form\) \{\n\s+nameNoCodeFormTables\(details\.form\.tables, baserow\.tables\);\n\s+\}\n\s+return \{/);
});

// ---- D3, panel: never the id of a table in a suggestion ----------------------------------------------------------------------

function statePage({ form, language = 'fr' }) {
  const p = subject(['getNoCodeStateSuggestions', 'noCodeStateText']);
  p.isEmbeddedNoCodeAgent = () => true;
  p.agentUiLanguage = () => language;
  p.local = { NoCodeContextCatalog: { selectedForm: form }, NoCodeSelectedFormId: form.id };
  return p;
}
const sample = (list) => plain(list).find((s) => s.target === 'sample-data');

test('an empty table without a name is offered sample data without showing its id, in the four languages', () => {
  const form = { id: 'f1', name: 'Prêts', elementCount: '9', tableCount: '1', publication: { status: 'published', version: '1' },
    tables: [{ id: '7143', name: '', rows: 0 }], lists: { count: 1, page: 'Prêts', detail: true } };
  const expected = {
    fr: ['Une table de l’application est vide', 'Ajoute quelques lignes d’exemple réalistes dans la table encore vide de l’application « Prêts ».'],
    en: ['A table of the application is empty', 'Add a few realistic sample rows to the table of the application “Prêts” that is still empty.'],
    it: ['Una tabella dell’applicazione è vuota', 'Aggiungi alcune righe di esempio realistiche nella tabella ancora vuota dell’applicazione «Prêts».'],
    es: ['Una tabla de la aplicación está vacía', 'Añade algunas filas de ejemplo realistas a la tabla todavía vacía de la aplicación «Prêts».']
  };
  for (const language of Object.keys(expected)) {
    const s = sample(statePage({ form, language }).getNoCodeStateSuggestions());
    assert.deepEqual([s.why, s.question], expected[language], language);
    assert.doesNotMatch(JSON.stringify(s), /7143|\{table\}/, language);
  }
  const named = sample(statePage({ form: { ...form, tables: [{ id: '7143', name: 'Prêts', rows: 0 }] } }).getNoCodeStateSuggestions());
  assert.deepEqual([named.label, named.why, named.question], ['Ajouter des données d’exemple', 'La table « Prêts » est vide',
    'Ajoute quelques lignes d’exemple réalistes dans la table « Prêts » de l’application « Prêts ».']);
});
