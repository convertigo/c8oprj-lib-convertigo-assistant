// The part of lib_ConvertigoAssistant in the "Server symbols" page of C8Oforms (Administration): the Private sequence
// SymbolsCatalog and its entries (js/symbols_catalog.js). The shape C8Oforms validates (prefix, topic, types, levels,
// effects, five languages), the typing of secrets, the defaults and choices of each entry against the code that reads
// the symbol, and every assistant. name the code reads either in the catalog or left out with a reason.
// node --test tests/symbols_catalog.test.cjs
// The default of assistant.nocode.contract_preload is read by lib_ConvertigoAgentBridge: set CONVERTIGO_AGENT_BRIDGE_DIR to
// a checkout of it (a sibling checkout is found on its own) to check it against that code too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { backendParts } = require('./helpers/assistant-source.cjs');
const { fixture } = require('./helpers/nocode-server-fixture.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
// values of another realm compared as plain JSON
const plain = value => JSON.parse(JSON.stringify(value));

function loadCatalog() {
  const sandbox = {};
  vm.runInNewContext(read('js/symbols_catalog.js'), sandbox);
  return sandbox.C8O.assistantSymbolsCatalog;
}
const catalog = loadCatalog();
const symbols = plain(catalog.symbols());
const entry = name => {
  const found = symbols.find(s => s.name === name);
  assert.ok(found, name + ' is in the catalog');
  return found;
};

// what C8Oforms' merge accepts from a library (js/symbols_catalog.js of C8Oforms, the format agreed for 2.4)
const FIELDS = ['name', 'topic', 'type', 'def', 'values', 'level', 'effect', 'readers', 'feature', 'advanced', 'label', 'description'];
const TYPES = ['text', 'number', 'boolean', 'enum', 'url', 'secret'];
const LEVELS = ['app', 'server'];
const EFFECTS = ['now', 'start', 'login', 'run'];
const LANGUAGES = ['en', 'fr', 'es', 'it', 'zh-CN'];
const PROJECTS = ['lib_ConvertigoAssistant', 'lib_ConvertigoAgentBridge', 'lib_ConvertigoMCP'];

const SEQUENCE = '_c8oProject/sequences/SymbolsCatalog.yaml';

test('SymbolsCatalog is a Private sequence without variables that answers library, version and symbols', () => {
  const yaml = read(SEQUENCE);
  assert.match(yaml, /^accessibility: Private$/m);
  assert.doesNotMatch(yaml, /RequestableVariable|authenticatedContextRequired/, 'it takes nothing from its caller');
  assert.match(read('c8oProject.yaml'), /^ {2}↓SymbolsCatalog \[sequences\.GenericSequence\]: 🗏 sequences\/SymbolsCatalog\.yaml$/m);
  // one JsonToXmlStep per key of the answer, at its root: { library, version, symbols }
  const steps = [...yaml.matchAll(/^↓(\w+) \[steps\.JsonToXmlStep-\d+\]: \n([\s\S]*?)(?=^↓|(?![\s\S]))/gm)];
  assert.deepEqual(steps.map(m => m[1]), ['library', 'version', 'symbols']);
  for (const [, key, body] of steps) {
    assert.match(body, new RegExp('↑mode: JS\\n {8}- →→: catalog\\.' + key + '\\n'), key + ' is catalog.' + key);
    assert.match(body, new RegExp('↑mode: PLAIN\\n {8}- →→: ' + key + '\\n'), key + ' is its key');
  }
  // the space after "key: " that the Convertigo YAML needs, which an editor may strip
  for (const line of yaml.split('\n')) {
    assert.doesNotMatch(line, /^\s*(↓.*\]|jsonObject|key|- xmlizable|- SmartType):$/, 'trailing space kept: ' + line);
  }
});

test('the step of the sequence builds the answer from js/symbols_catalog.js with the version of the project', () => {
  const yaml = read(SEQUENCE);
  const block = /^ {2}expression: \|\n((?: {4}.*\n)+)/m.exec(yaml);
  assert.ok(block, 'the Catalog step has a script');
  const script = block[1].replace(/^ {4}/gm, '');
  const sandbox = {
    context: { project: { getVersion: () => '1.6.0-beta.99' } },
    include: file => vm.runInContext(read(file), sandbox)
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  const answer = plain({ library: sandbox.catalog.library, version: sandbox.catalog.version, symbols: sandbox.catalog.symbols });
  assert.deepEqual(answer, { library: 'lib_ConvertigoAssistant', version: '1.6.0-beta.99', symbols });
  // each call gets its own copy: a caller that changes it changes nothing for the next one
  const first = catalog.symbols();
  first[0].name = 'changed';
  assert.equal(catalog.symbols()[0].name, symbols[0].name);
});

test('every entry has the shape C8Oforms accepts from a library, under the assistant. prefix only', () => {
  assert.equal(catalog.library, 'lib_ConvertigoAssistant');
  assert.equal(catalog.prefix, 'assistant.');
  assert.deepEqual(plain(catalog.languages), LANGUAGES);
  assert.ok(symbols.length >= 10);
  assert.equal(new Set(symbols.map(s => s.name)).size, symbols.length, 'one entry per name');
  for (const s of symbols) {
    const where = s.name;
    assert.deepEqual(Object.keys(s).filter(key => !FIELDS.includes(key)), [], where + ': no field C8Oforms does not know, never a value');
    assert.match(s.name, /^assistant\.[a-z0-9_]+(\.[a-z0-9_]+)+$/, where);
    assert.ok(s.name.length <= 200, where + ': C8Oforms takes names of 200 characters at most');
    assert.equal(s.topic, 'tigo', where);
    assert.ok(TYPES.includes(s.type), where + ': type ' + s.type);
    assert.ok(LEVELS.includes(s.level), where + ': level ' + s.level);
    assert.ok(EFFECTS.includes(s.effect), where + ': effect ' + s.effect);
    assert.ok(Array.isArray(s.readers) && s.readers.length > 0, where + ': readers');
    assert.deepEqual(s.readers.filter(r => !PROJECTS.includes(r)), [], where + ': readers are Tigo projects');
    assert.equal(new Set(s.readers).size, s.readers.length, where + ': readers once each');
    assert.ok(s.def === null || (typeof s.def === 'string' && s.def.length > 0), where + ': def is a text or null');
    if (s.advanced !== undefined) assert.equal(s.advanced, true, where + ': advanced is true or absent');
    for (const field of ['label', 'description']) {
      assert.deepEqual(Object.keys(s[field]), LANGUAGES, where + ': ' + field + ' in the five languages of C8Oforms');
      for (const language of LANGUAGES) {
        const text = s[field][language];
        assert.ok(typeof text === 'string' && text.trim() === text && text.length > 2, where + ': ' + field + '.' + language);
        // C8Oforms cuts a label past 120 characters and a description past 1000
        assert.ok(text.length <= (field === 'label' ? 120 : 1000), where + ': ' + field + '.' + language + ' is too long');
      }
      // a label may be a name kept in every language; a description is a sentence, translated
      if (field === 'description') assert.equal(new Set(LANGUAGES.map(l => s[field][l])).size, LANGUAGES.length, where + ': description translated');
    }
    if (s.type === 'enum') {
      assert.ok(Array.isArray(s.values) && s.values.length >= 2, where + ': values of an enum');
      assert.equal(new Set(s.values).size, s.values.length, where + ': values once each');
      assert.ok(s.values.every(v => typeof v === 'string' && v.length > 0), where + ': values are texts');
      assert.ok(s.def === null || s.values.includes(s.def), where + ': the default is one of the values');
    } else {
      assert.equal(s.values, undefined, where + ': values only for an enum');
    }
    if (s.type === 'boolean') assert.ok([null, 'true', 'false'].includes(s.def), where + ': boolean default');
    if (s.type === 'url' && s.def !== null) assert.match(s.def, /^https:\/\/[^\s]+$/, where);
  }
});

test('a name ending in .secret is a secret, a secret has such a name and no default', () => {
  // the rule of C8Oforms, kept by the helper of the catalog whatever type an entry gives
  assert.match(read('js/symbols_catalog.js'), /if \(\/\\\.secret\$\/\.test\(name\)\) \{\n\s+entry\.type = "secret";/);
  for (const s of symbols) {
    assert.equal(/\.secret$/.test(s.name), s.type === 'secret', s.name);
    if (s.type === 'secret') assert.equal(s.def, null, s.name);
  }
});

test('the module is data only: it reads no symbol and no engine state', () => {
  assert.doesNotMatch(read('js/symbols_catalog.js'), /symbolsGetValue|Packages|Engine\b|context\./);
});

// The levels are a proposal for the product owner (a security choice): app, a C8Oforms administrator may change it;
// server, the server administrator only.
test('levels: secrets, addresses that receive a secret, costs, installs and data leaving the server are server', () => {
  const levels = Object.fromEntries(symbols.map(s => [s.name, s.level]));
  assert.deepEqual(levels, {
    'assistant.nocode.quota': 'app',
    'assistant.nocode.quota.visibility': 'app',
    'assistant.nocode.provider': 'server',
    'assistant.nocode.model': 'server',
    'assistant.nocode.reasoning': 'server',
    'assistant.nocode.write_confirm': 'app',
    'assistant.nocode.contract_preload': 'app',
    'assistant.stack.channel': 'server',
    'assistant.stack.selfupdate': 'server',
    'assistant.feedback.policy': 'server',
    'assistant.agents.directory': 'server',
    'assistant.tigo.access.host': 'server',
    'assistant.tigo.portal_url': 'server',
    'assistant.lrag.host.url': 'server',
    'assistant.lrag.apikey.secret': 'server'
  });
});

test('Studio and hosted Assistant only: listed, advanced, with the defaults their readers write', () => {
  const portal = entry('assistant.tigo.portal_url');
  const quota = read('_c8oProject/sequences/AgentQuota.yaml');
  const written = /symbolsGetValue\("assistant\.tigo\.portal_url"\);url=url==null\?"([^"]+)":String\(url\);/.exec(quota);
  assert.ok(written, 'AgentQuota reads the portal url with its default');
  assert.equal(portal.def, written[1]);
  assert.match(quota, /if\(noCodeQuota!==null\)\{[^}]*response\.portalUrl="";/, 'a server never sends the portal link');
  assert.match(portal.description.en, /^Studio only, no effect on a server/);

  const host = entry('assistant.lrag.host.url');
  const key = entry('assistant.lrag.apikey.secret');
  const query = read('_c8oProject/sequences/LRagQuery.yaml') + read('_c8oProject/connectors/LightRAG.yaml');
  // ${name=} everywhere: no default written, the knowledge base of the hosted Assistant only
  assert.deepEqual([...new Set([...query.matchAll(/\$\{(assistant\.lrag\.[a-z.]+)(=[^}]*)?\}/g)].map(m => m[1] + (m[2] || '')))].sort(),
    ['assistant.lrag.apikey.secret=', 'assistant.lrag.host.url=']);
  assert.equal(host.def, null);
  assert.equal(key.def, null);
  assert.equal(key.type, 'secret');
  for (const s of [portal, host, key]) {
    assert.equal(s.advanced, true, s.name);
    assert.equal(s.level, 'server', s.name);
  }
  assert.match(host.description.en, /^Hosted Assistant only/);
  assert.match(key.description.en, /^Hosted Assistant only/);
});

test('quota of a No Code server: modes and visibility as noCodeTigoQuota reads them', () => {
  const values = {};
  const sandbox = {
    trim: value => String(value ?? '').trim(),
    Engine: { theApp: { databaseObjectsManager: { symbolsGetValue: name => (name in values ? values[name] : null) } } }
  };
  vm.runInNewContext(backendParts(['noCodeQuotaMode', 'noCodeQuotaVisibleToAll', 'serverSymbolValue'],
    ['NOCODE_QUOTA_SYMBOL', 'NOCODE_QUOTA_VISIBILITY_SYMBOL', 'NOCODE_QUOTA_MODES']), sandbox);
  const quota = entry('assistant.nocode.quota');
  assert.equal(sandbox.NOCODE_QUOTA_SYMBOL, quota.name);
  assert.deepEqual(plain(sandbox.NOCODE_QUOTA_MODES), quota.values);
  assert.equal(sandbox.noCodeQuotaMode(), quota.def, 'not set');
  assert.equal((values[quota.name] = 'unknown', sandbox.noCodeQuotaMode()), quota.def, 'an unknown value');
  for (const value of quota.values) assert.equal((values[quota.name] = value, sandbox.noCodeQuotaMode()), value);

  const visibility = entry('assistant.nocode.quota.visibility');
  assert.equal(sandbox.NOCODE_QUOTA_VISIBILITY_SYMBOL, visibility.name);
  assert.deepEqual(visibility.values, ['admins', 'all']);
  assert.equal(visibility.def, 'admins');
  assert.equal(sandbox.noCodeQuotaVisibleToAll(), false, 'not set: the administrators only');
  assert.equal((values[visibility.name] = 'admins', sandbox.noCodeQuotaVisibleToAll()), false);
  assert.equal((values[visibility.name] = 'all', sandbox.noCodeQuotaVisibleToAll()), true);
});

test('agent of a No Code server: defaults and choices as AgentServerSettings reads them', () => {
  const answer = plain(fixture().sandbox.C8O.assistantAgentBridge.serverSettings({ action: 'get' }));
  const keys = { provider: 'assistant.nocode.provider', model: 'assistant.nocode.model', reasoning: 'assistant.nocode.reasoning',
    writeConfirm: 'assistant.nocode.write_confirm', feedbackPolicy: 'assistant.feedback.policy', stackChannel: 'assistant.stack.channel' };
  for (const [key, name] of Object.entries(keys)) {
    const s = entry(name);
    assert.equal(answer.symbols[key].name, name);
    assert.equal(answer.symbols[key].set, false);
    // a default the code writes, or "" when the agent or the model decides (null in the catalog)
    assert.equal(answer.settings[key], s.def === null ? '' : s.def, name + ' default');
    if (answer.choices[key]) assert.deepEqual(answer.choices[key].filter(v => v !== ''), s.values, name + ' choices');
  }
  assert.equal(entry('assistant.nocode.model').type, 'text');
  assert.deepEqual(answer.choices.reasoning[0], '', 'empty reasoning: the model\'s own default, not a value of the page');
  // a value the page saves is one AgentServerSettings saves too
  const { sandbox, store } = fixture({ admin: true });
  const saved = plain(sandbox.C8O.assistantAgentBridge.serverSettings({ action: 'save', settings: {
    provider: 'claude', reasoning: 'xhigh', writeConfirm: 'on', feedbackPolicy: 'ask', stackChannel: 'preview', model: 'mistral-large-4' } }));
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(Object.fromEntries(Object.values(keys).map(name => [name, store.get(name)])), {
    'assistant.nocode.provider': 'claude', 'assistant.nocode.model': 'mistral-large-4', 'assistant.nocode.reasoning': 'xhigh',
    'assistant.nocode.write_confirm': 'on', 'assistant.feedback.policy': 'ask', 'assistant.stack.channel': 'preview' });
});

function stackServer(values) {
  const manager = { symbolsGetValue: name => (name in values ? values[name] : null) };
  const sandbox = { log: { info() {}, warn() {} },
    Packages: { com: { twinsoft: { convertigo: { engine: { Engine: { theApp: { databaseObjectsManager: manager } } } } } } } };
  vm.runInNewContext(read('js/agent_stack_server.js'), sandbox);
  return sandbox.C8O.assistantAgentStack;
}

test('updates of Tigo: channel and self-update policy as js/agent_stack_server.js reads them', () => {
  const channel = entry('assistant.stack.channel');
  assert.equal(stackServer({}).channelSetting().channel, channel.def);
  assert.equal(stackServer({ [channel.name]: 'nightly' }).channelSetting().channel, channel.def, 'an unknown value');
  for (const value of channel.values) assert.equal(stackServer({ [channel.name]: value }).channelSetting().channel, value);

  const selfupdate = entry('assistant.stack.selfupdate');
  assert.match(read('js/agent_stack_server.js'), /var SELF_UPDATE_SYMBOL = "assistant\.stack\.selfupdate";/);
  assert.equal(stackServer({}).selfUpdatePolicy(), selfupdate.def);
  assert.equal(stackServer({ [selfupdate.name]: 'whoever' }).selfUpdatePolicy(), selfupdate.def, 'an unknown value');
  for (const value of selfupdate.values) assert.equal(stackServer({ [selfupdate.name]: value }).selfUpdatePolicy(), value);
});

test('feedback to Convertigo: the policy as js/agent_feedback.js reads it', () => {
  const policy = entry('assistant.feedback.policy');
  const sandbox = {};
  vm.runInNewContext(read('js/agent_feedback.js'), sandbox);
  const F = sandbox.C8O.assistantFeedback;
  const value = v => { F._store = { symbol: name => (name === policy.name ? v : '') }; return F.policy(); };
  assert.equal(value(''), policy.def);
  assert.equal(value('sometimes'), policy.def, 'an unknown value');
  for (const v of policy.values) assert.equal(value(v), v);
});

test('the TigoAccess host: the default of its connector and of the feedback endpoint', () => {
  const host = entry('assistant.tigo.access.host');
  assert.match(read('_c8oProject/connectors/TigoAccess.yaml'), new RegExp('^server: \\$\\{' + host.name.replace(/\./g, '\\.') + '=' + host.def.replace(/\./g, '\\.') + '\\}$', 'm'));
  const sandbox = {};
  vm.runInNewContext(read('js/agent_feedback.js'), sandbox);
  assert.ok(sandbox.C8O.assistantFeedback.endpoint('').startsWith('https://' + host.def + '/convertigo/projects/TigoAccess/'));
  assert.match(read('js/agent_feedback.js'), /this\.symbol\("assistant\.tigo\.access\.host"\)/);
});

test('the folder of the agents: no default value, the workspace agents folder when not set', () => {
  const directory = entry('assistant.agents.directory');
  assert.equal(directory.def, null);
  const source = read('js/agent_storage.js');
  const block = source.slice(source.indexOf('// Shared storage contract'), source.indexOf('// End shared storage contract.'));
  const values = {};
  function FakeFile(parent, child) { this.path = child === undefined ? String(parent) : (parent.path || String(parent)) + '/' + child; }
  FakeFile.prototype.isAbsolute = function () { return this.path.startsWith('/'); };
  FakeFile.prototype.getParentFile = function () { return this.path.lastIndexOf('/') > 0 ? new FakeFile(this.path.slice(0, this.path.lastIndexOf('/'))) : null; };
  const sandbox = { Packages: { com: { twinsoft: { convertigo: { engine: { Engine: { theApp: { databaseObjectsManager: {
    symbolsGetValue: name => (name in values ? values[name] : null) } } } } } } } } };
  vm.runInNewContext(block, sandbox);
  assert.equal(sandbox.C8O.tigoAgentsDirectory('/workspace', FakeFile).path, '/workspace/agents');
  values[directory.name] = '/data/tigo-agents';
  assert.equal(sandbox.C8O.tigoAgentsDirectory('/workspace', FakeFile).path, '/data/tigo-agents');
});

test('the form contract in the instructions: read by lib_ConvertigoAgentBridge, on unless set to false', t => {
  const preload = entry('assistant.nocode.contract_preload');
  assert.deepEqual(preload.readers, ['lib_ConvertigoAgentBridge']);
  assert.equal(preload.type, 'boolean');
  assert.equal(preload.def, 'true');
  const candidates = [process.env.CONVERTIGO_AGENT_BRIDGE_DIR, path.join(root, '..', 'c8oprj-convertigo-agent-bridge'),
    path.join(root, '..', 'c8oprj-lib-convertigo-agent-bridge')].filter(Boolean)
    .map(dir => path.join(dir, 'js', 'agent_bridge_common.js'));
  const source = candidates.filter(file => fs.existsSync(file)).map(file => fs.readFileSync(file, 'utf8'))
    .find(text => text.includes('"' + preload.name + '"'));
  if (!source) {
    t.skip('no checkout of lib_ConvertigoAgentBridge that reads ' + preload.name + ' (CONVERTIGO_AGENT_BRIDGE_DIR)');
    return;
  }
  // the Bridge turns it off only for "false", whatever its case: true when not set
  assert.match(source, /var NOCODE_CONTRACT_PRELOAD_SYMBOL = "assistant\.nocode\.contract_preload";/);
  assert.match(source, /function noCodeContractPreloadEnabled\(\) \{[\s\S]{0,400}?return value\.toLowerCase\(\) !== "false";\n {2}\}/);
});

// Names under assistant. that the code of this project reads: quoted names in js/, ${…} and symbolsGetValue in the YAML.
function namesReadByThisProject() {
  const names = new Set();
  for (const file of fs.readdirSync(path.join(root, 'js')).filter(f => f.endsWith('.js') && f !== 'symbols_catalog.js')) {
    for (const m of read('js/' + file).matchAll(/"(assistant\.[a-z0-9_]+(?:\.[a-z0-9_]+)+)"/g)) names.add(m[1]);
  }
  const yamls = [];
  const walk = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).forEach(d => {
    if (d.isDirectory()) walk(dir + '/' + d.name); else if (d.name.endsWith('.yaml')) yamls.push(dir + '/' + d.name);
  });
  walk('_c8oProject');
  for (const file of yamls) {
    const text = read(file);
    for (const m of text.matchAll(/\$\{(assistant\.[a-z0-9_.]+?)(?:=[^}]*)?\}/g)) names.add(m[1]);
    for (const m of text.matchAll(/symbolsGetValue\("(assistant\.[a-z0-9_.]+)"\)/g)) names.add(m[1]);
  }
  return names;
}

test('every assistant. name the code reads is in the catalog or left out with a reason, and no entry is stale', () => {
  const read = namesReadByThisProject();
  const listed = new Set(symbols.map(s => s.name));
  const leftOut = plain(catalog.leftOut);
  for (const name of read) {
    assert.ok(listed.has(name) || Object.prototype.hasOwnProperty.call(leftOut, name), name + ' is read: add it to js/symbols_catalog.js or to its leftOut');
  }
  for (const s of symbols.filter(s => s.readers.includes('lib_ConvertigoAssistant'))) {
    assert.ok(read.has(s.name), s.name + ' says lib_ConvertigoAssistant reads it');
  }
  for (const s of symbols.filter(s => !s.readers.includes('lib_ConvertigoAssistant'))) {
    assert.ok(!read.has(s.name), s.name + ' is read here too: add lib_ConvertigoAssistant to its readers');
  }
  for (const [name, reason] of Object.entries(leftOut)) {
    assert.ok(read.has(name), name + ' is left out but no longer read');
    assert.ok(!listed.has(name), name + ' is both listed and left out');
    assert.ok(reason.length > 20, name + ' says why');
  }
});
