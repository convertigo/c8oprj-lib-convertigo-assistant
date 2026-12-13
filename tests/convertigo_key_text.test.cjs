// The Convertigo agent without a usable gateway key: the three places of the panel that say so (the settings read of
// the page, the Convertigo check of the agent settings, the answer of a runtime install) show the refused-key text when
// the Bridge reports authentication.status "rejected", the missing-key text otherwise. On a server or in No Code Studio
// the user is told to ask their administrator, who sets the global symbol agentbridge.gateway.apikey.secret (Convertigo
// console) or the key file; the Studio keeps its wording. No key value is ever shown.
// node --test tests/convertigo_key_text.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass } = require('./helpers/assistant-source.cjs');

const SYMBOL = 'agentbridge.gateway.apikey.secret';
const KEY_FILE = 'agents/convertigo/llm-api-key';
const LANGUAGES = ['en', 'fr', 'it', 'es'];
const page = read('_c8oProject/mobilePages/Page.yaml');

let PageClass = null;
function newPage({ server = false, language = 'fr' } = {}) {
  if (PageClass === null) {
    const code = ts.transpileModule(pageClass(), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
    const box = { console, Date, Promise, JSON, window: {}, document: {}, setTimeout, clearTimeout };
    vm.runInNewContext(code + ';this.Page=Page;', box);
    PageClass = box.Page;
  }
  const p = new PageClass();
  p.translate = { currentLang: language, instant: key => key };
  p.global = { currentLanguage: () => language, language };
  p.local = {};
  p.isServerAgentSurface = () => server;
  p.getConvertigoAccessRefusalText = () => '';
  p.tick = () => {};
  return p;
}

// the action code of a FormatedContent block of the page that holds `marker`
function action(marker) {
  const lines = page.split('\n');
  const at = lines.findIndex(line => line.includes(marker));
  assert.ok(at > 0, marker);
  let start = at;
  while (start > 0 && !/→: \|\s*$/.test(lines[start])) { start--; }
  const indent = lines[start].search(/\S/);
  const body = [];
  for (let i = start + 1; i < lines.length && (!lines[i].trim() || lines[i].search(/\S/) > indent); i++) { body.push(lines[i].slice(indent + 2)); }
  let code = body.join('\n').trim();
  assert.ok(code.startsWith("'") && code.endsWith("'"), marker);
  return code.slice(1, -1).replace(/''/g, "'");
}
const run = (code, p, globals = {}) => new Promise((resolve, reject) => {
  // the actions are TypeScript, compiled with the page
  const js = ts.transpileModule('(function (page, props, vars, event, resolve, reject) {\n' + code + '\n})', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const fn = vm.runInNewContext(js, Object.assign({ console, Date, JSON, Promise }, globals));
  fn(p, { stack: {} }, {}, null, resolve, reject);
});

const provider = (status) => ({ id: 'convertigo', runtime: { installed: true, installedVersion: '3.1.0' },
  authentication: { configured: false, status, action: 'convertigo_key',
    message: 'The Convertigo gateway rejected the agent key. Set a valid key in the global symbol ' + SYMBOL + '.' } });
const texts = (key) => {
  // the translations of the panel (t()), not the fallbacks of getConvertigoKeyText
  const translations = page.slice(0, page.indexOf('public getConvertigoKeyText('));
  const found = translations.match(new RegExp('\\n\\s+' + key + ': "([^"\\n]+)"', 'g')) || [];
  return found.map(line => line.replace(/^\s+[A-Za-z_]+: "/, '').replace(/"$/, '').replace(/''/g, "'"));
};

test('the texts: four languages, the server ones send the user to the administrator and name the symbol and the key file', () => {
  for (const key of ['Agent_Auth_Convertigo_Required', 'Agent_Auth_Convertigo_Rejected', 'Agent_Auth_Convertigo_Required_Server', 'Agent_Auth_Convertigo_Rejected_Server']) {
    assert.equal(texts(key).length, LANGUAGES.length, key + ' in ' + LANGUAGES.join(', '));
  }
  for (const text of texts('Agent_Auth_Convertigo_Required_Server').concat(texts('Agent_Auth_Convertigo_Rejected_Server'))) {
    assert.match(text, /administra|amministra/i, text);
    assert.ok(text.includes(SYMBOL) && text.includes(KEY_FILE), text);
    assert.match(text, /Symbols/, 'the page of the console');
  }
  for (const text of texts('Agent_Auth_Convertigo_Rejected')) { assert.ok(text.includes(SYMBOL) && text.includes(KEY_FILE), text); }
  for (const text of texts('Agent_Auth_Convertigo_Required')) { assert.doesNotMatch(text, /administra|amministra|symbol|simbolo|símbolo/i, 'the Studio keeps its activation text'); }
});

test('getConvertigoKeyText: refused or missing, Studio or server, in each language, never a key', () => {
  const expected = {
    fr: { rejected: /a refusé la clé d’agent de ce serveur\. Demandez à votre administrateur/, missing: /^Aucune clé d’agent Convertigo sur ce serveur\. Demandez à votre administrateur/ },
    en: { rejected: /refused the agent key of this server\. Ask your administrator/, missing: /^No Convertigo agent key on this server\. Ask your administrator/ },
    it: { rejected: /rifiutato la chiave dell’agente di questo server\. Chiedi al tuo amministratore/, missing: /^Nessuna chiave agente Convertigo su questo server/ },
    es: { rejected: /rechazó la clave del agente de este servidor\. Pide a tu administrador/, missing: /^No hay clave del agente Convertigo en este servidor/ }
  };
  for (const language of LANGUAGES) {
    const server = newPage({ server: true, language });
    assert.match(server.getConvertigoKeyText({ configured: false, status: 'rejected' }), expected[language].rejected, language);
    assert.match(server.getConvertigoKeyText({ configured: false, status: 'missing' }), expected[language].missing, language);
    assert.match(server.getConvertigoKeyText(null), expected[language].missing, language + ' without an authentication');
  }
  const studio = newPage({ server: false, language: 'fr' });
  assert.match(studio.getConvertigoKeyText({ status: 'rejected' }), /^La passerelle Convertigo a refusé la clé d’agent\. Remplacez-la dans le fichier agents\/convertigo\/llm-api-key du workspace ou dans le symbole global/);
  assert.equal(studio.getConvertigoKeyText({ status: 'missing' }), "Clé d'agent Convertigo absente. Elle sera fournie automatiquement à l'activation.");
  // what the Bridge sends is never echoed: a key, or its own message
  const leaky = { configured: false, status: 'rejected', message: 'sk-should-never-show-0123456789', key: 'sk-should-never-show-0123456789' };
  assert.doesNotMatch(newPage({ server: true }).getConvertigoKeyText(leaky), /sk-should-never-show/);
});

test('path 1, the settings read of the page: a refused key shows the refused text, a missing one the missing text', () => {
  const lines = page.split('\n');
  const statusLine = lines.find(line => line.includes('this.local.AgentRuntimeStatusText = accessRefusalText ? accessRefusalText : authenticationRequired ?'));
  assert.ok(statusLine, 'the status line of refreshAgentSettingsAfterHostContext');
  const statement = statusLine.trim().replace(/''/g, "'");
  const evaluate = (p, authentication, prov = 'convertigo') => {
    const scope = { self: p, accessRefusalText: '', authenticationRequired: true, provider: prov, authentication, runtime: {},
      authenticationKey: prov === 'codex' ? 'Agent_Auth_Codex_Required' : 'Agent_Auth_Convertigo_Required', authenticationFallback: 'fallback',
      tr: (key, fallback) => p.t(key, fallback) };
    vm.runInNewContext('(function () { ' + statement + ' }).call(self);', scope);
    return p.local.AgentRuntimeStatusText;
  };
  const server = newPage({ server: true });
  assert.match(evaluate(server, provider('rejected').authentication), /a refusé la clé d’agent de ce serveur/);
  assert.match(evaluate(server, provider('missing').authentication), /^Aucune clé d’agent Convertigo sur ce serveur/);
  assert.match(evaluate(newPage({ server: false }), provider('rejected').authentication), /^La passerelle Convertigo a refusé la clé d’agent\. Remplacez-la/);
  assert.match(evaluate(server, {}, 'codex'), /Codex/, 'the other agents keep their own text');
});

test('path 2, the Convertigo check of the agent settings, run as the panel runs it', async () => {
  const code = action('// a Convertigo agent refused by TigoAccess: its reason and what to do');
  for (const [status, server, text] of [['rejected', true, /a refusé la clé d’agent de ce serveur\. Demandez à votre administrateur de la remplacer dans le symbole global agentbridge\.gateway\.apikey\.secret/],
    ['missing', true, /^Aucune clé d’agent Convertigo sur ce serveur/], ['rejected', false, /^La passerelle Convertigo a refusé la clé d’agent\. Remplacez-la/],
    ['missing', false, /^Clé d'agent Convertigo absente\./]]) {
    const p = newPage({ server });
    p.local.AgentSettings = { providers: [provider(status)] };
    await run(code, p);
    assert.equal(p.local.AgentAuthenticationRequired, true);
    assert.match(p.local.AgentRuntimeStatusText, text, status + (server ? ' on a server' : ' in the Studio'));
    assert.doesNotMatch(p.local.AgentRuntimeStatusText, /sk-/);
  }
  // a TigoAccess refusal still comes first
  const refused = newPage({ server: true });
  refused.getConvertigoAccessRefusalText = () => 'Tigo is not activated: refused';
  refused.local.AgentSettings = { providers: [provider('rejected')] };
  await run(code, refused);
  assert.equal(refused.local.AgentRuntimeStatusText, 'Tigo is not activated: refused');
});

test('path 3, the answer of a runtime install, run as the panel runs it', async () => {
  const code = action("if (selected && installedRuntime.installed === true && installedAuthentication.configured === false) {");
  for (const [status, text] of [['rejected', /a refusé la clé d’agent de ce serveur/], ['missing', /^Aucune clé d’agent Convertigo sur ce serveur/]]) {
    const p = newPage({ server: true });
    p.local.AgentRuntimeProvider = 'convertigo';
    p.local.AgentSettings = { providers: [] };
    p.c8o = { callJsonObject: () => ({ async: () => Promise.resolve({ result: { ok: true, status: 'ready', settings: { providers: [provider(status)] } } }) }) };
    await run(code, p, { window: { setTimeout: () => {} }, setTimeout: () => {} });
    assert.equal(p.local.AgentAuthenticationRequired, true, status);
    assert.match(p.local.AgentRuntimeStatusText, text, status);
  }
});

// The gateway blocked by the network (authentication.status "blocked" from the Bridge 13/12: a proxy's or a firewall's
// 403, a 407, a refused CONNECT): the key is not in question, the user (or the administrator) checks the proxy. Only
// the HTTP status and the gateway's host reach the text, cleaned.
const BLOCKED_KEYS = ['Agent_Auth_Convertigo_Blocked', 'Agent_Auth_Convertigo_Blocked_Server', 'Agent_Auth_Convertigo_Blocked_Proxy_Auth', 'Agent_Auth_Convertigo_Blocked_Proxy_Auth_Server'];
const blockedProvider = (httpStatus, gatewayHost = 'llm.convertigo.com') => ({ id: 'convertigo', runtime: { installed: true, installedVersion: '3.2.2' },
  authentication: { configured: false, status: 'blocked', action: 'convertigo_network', httpStatus, gatewayHost,
    message: 'The Convertigo gateway could not be reached through the network (HTTP ' + httpStatus + ' from a proxy or firewall). Check that the proxy allows ' + gatewayHost + '.' } });

test('the blocked texts: four languages, the status and the host as placeholders, the server ones send the user to the administrator', () => {
  for (const key of BLOCKED_KEYS) { assert.equal(texts(key).length, LANGUAGES.length, key + ' in ' + LANGUAGES.join(', ')); }
  for (const text of texts('Agent_Auth_Convertigo_Blocked').concat(texts('Agent_Auth_Convertigo_Blocked_Server'))) {
    assert.ok(text.includes('HTTP {status}') && text.includes('{host}'), text);
    assert.doesNotMatch(text, /refus|rifiutato|rechaz|refused/i, 'never a refused key');
  }
  for (const text of texts('Agent_Auth_Convertigo_Blocked_Proxy_Auth').concat(texts('Agent_Auth_Convertigo_Blocked_Proxy_Auth_Server'))) {
    assert.ok(text.includes('HTTP 407') && text.includes('{host}'), text);
  }
  for (const text of texts('Agent_Auth_Convertigo_Blocked_Server').concat(texts('Agent_Auth_Convertigo_Blocked_Proxy_Auth_Server'))) { assert.match(text, /administra|amministra/i, text); }
  for (const text of texts('Agent_Auth_Convertigo_Blocked').concat(texts('Agent_Auth_Convertigo_Blocked_Proxy_Auth'))) { assert.doesNotMatch(text, /administra|amministra/i, text); }
});

test('getConvertigoKeyText: a blocked gateway in each language, Studio or server, 403 or 407, never the key, a body or a url', () => {
  const expected = {
    fr: [/^La passerelle Convertigo est inaccessible par le réseau \(HTTP 403 renvoyé par un proxy ou un pare-feu\)\. Vérifiez que le proxy autorise llm\.convertigo\.com ; la clé d’agent n’est pas en cause\.$/,
      /^La passerelle Convertigo est inaccessible depuis le réseau de ce serveur \(HTTP 403 renvoyé par un proxy ou un pare-feu\)\. Demandez à votre administrateur de vérifier que le proxy autorise llm\.convertigo\.com/],
    en: [/^The Convertigo gateway could not be reached through the network \(HTTP 403 from a proxy or firewall\)\. Check that the proxy allows llm\.convertigo\.com; the agent key is not in question\.$/,
      /^The Convertigo gateway could not be reached through the network of this server \(HTTP 403 from a proxy or firewall\)\. Ask your administrator to check that the proxy allows llm\.convertigo\.com/],
    it: [/^Il gateway Convertigo non è raggiungibile dalla rete \(HTTP 403 restituito da un proxy o da un firewall\)\. Verifica che il proxy consenta llm\.convertigo\.com/,
      /^Il gateway Convertigo non è raggiungibile dalla rete di questo server \(HTTP 403 .*\)\. Chiedi al tuo amministratore/],
    es: [/^No se puede acceder a la pasarela Convertigo a través de la red \(HTTP 403 devuelto por un proxy o un cortafuegos\)\. Comprueba que el proxy permite llm\.convertigo\.com/,
      /^No se puede acceder a la pasarela Convertigo desde la red de este servidor \(HTTP 403 .*\)\. Pide a tu administrador/]
  };
  for (const language of LANGUAGES) {
    assert.match(newPage({ server: false, language }).getConvertigoKeyText(blockedProvider(403).authentication), expected[language][0], language);
    assert.match(newPage({ server: true, language }).getConvertigoKeyText(blockedProvider(403).authentication), expected[language][1], language + ' on a server');
    for (const server of [false, true]) {
      const text = newPage({ server, language }).getConvertigoKeyText(blockedProvider(407).authentication);
      assert.match(text, /HTTP 407/, language);
      assert.match(text, /llm\.convertigo\.com/, language);
      assert.doesNotMatch(text, /\{status\}|\{host\}/, language);
    }
  }
  const fr = newPage({ server: false, language: 'fr' });
  assert.match(fr.getConvertigoKeyText(blockedProvider(407).authentication), /^Le proxy demande une authentification avant la passerelle Convertigo \(HTTP 407\)\. Vérifiez les réglages du proxy du moteur Convertigo/);
  // only digits for the status and host characters for the host: a crafted value shows nothing else
  const crafted = fr.getConvertigoKeyText({ status: 'blocked', httpStatus: '403<img src=x>', gatewayHost: 'evil.example/<script>?k=sk-should-never-show', message: 'sk-should-never-show <html>' });
  assert.doesNotMatch(crafted, /<|>|\/|\?|=|sk-should/);
  assert.match(crafted, /HTTP 403 .* autorise evil\.example ;/);
  assert.match(newPage({ language: 'fr' }).getConvertigoKeyText({ status: 'blocked' }), /HTTP 403 .* autorise llm\.convertigo\.com/, 'defaults without a status or a host');
  // the button re-reads the settings: its label suits a key and a network alike
  assert.deepEqual(texts('Agent_Auth_Convertigo_Check'), ['Check again', 'Vérifier à nouveau', 'Verifica di nuovo', 'Comprobar de nuevo']);
});

test('the three places show the blocked text, and the button reads check again', async () => {
  // path 1
  const lines = page.split('\n');
  const statusLine = lines.find(line => line.includes('this.local.AgentRuntimeStatusText = accessRefusalText ? accessRefusalText : authenticationRequired ?'));
  const p1 = newPage({ server: true });
  vm.runInNewContext('(function () { ' + statusLine.trim().replace(/''/g, "'") + ' }).call(self);',
    { self: p1, accessRefusalText: '', authenticationRequired: true, provider: 'convertigo', authentication: blockedProvider(403).authentication, runtime: {},
      authenticationKey: 'Agent_Auth_Convertigo_Required', authenticationFallback: 'fallback', tr: (key, fallback) => p1.t(key, fallback) });
  assert.match(p1.local.AgentRuntimeStatusText, /^La passerelle Convertigo est inaccessible depuis le réseau de ce serveur \(HTTP 403/);
  // path 2
  const check = action('// a Convertigo agent refused by TigoAccess: its reason and what to do');
  for (const [server, text] of [[false, /^La passerelle Convertigo est inaccessible par le réseau \(HTTP 403/], [true, /Demandez à votre administrateur de vérifier que le proxy autorise llm\.convertigo\.com/]]) {
    const p = newPage({ server });
    p.local.AgentSettings = { providers: [blockedProvider(403)] };
    await run(check, p);
    assert.equal(p.local.AgentAuthenticationRequired, true);
    assert.match(p.local.AgentRuntimeStatusText, text);
    assert.equal(p.local.AgentRuntimeActionText, 'Vérifier à nouveau');
  }
  const rejected = newPage({ server: false });
  rejected.local.AgentSettings = { providers: [provider('rejected')] };
  await run(check, rejected);
  assert.equal(rejected.local.AgentRuntimeActionText, 'Vérifier à nouveau', 'the same button for a refused key');
  // path 3
  const install = action("if (selected && installedRuntime.installed === true && installedAuthentication.configured === false) {");
  const p3 = newPage({ server: true });
  p3.local.AgentRuntimeProvider = 'convertigo';
  p3.local.AgentSettings = { providers: [] };
  p3.c8o = { callJsonObject: () => ({ async: () => Promise.resolve({ result: { ok: true, status: 'ready', settings: { providers: [blockedProvider(407)] } } }) }) };
  await run(install, p3, { window: { setTimeout: () => {} }, setTimeout: () => {} });
  assert.match(p3.local.AgentRuntimeStatusText, /^Le proxy de ce serveur demande une authentification avant la passerelle Convertigo \(HTTP 407\)/);
  assert.equal(p3.local.AgentRuntimeActionText, 'Vérifier à nouveau');
});
