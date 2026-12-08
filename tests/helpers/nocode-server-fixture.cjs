// The server side of the No Code settings of Tigo (js/agent_bridge_client.js serverSettings and its helpers), run in a
// sandbox: the global symbols, the request of the settings page, the files of the workspace, what the Bridge offers
// (agent_settings, its cached catalog) and the gateway catalog it keeps (agents/convertigo/gateway-models.json).
// Shared by tests/nocode-server-settings.test.cjs and tests/nocode-user-model.test.cjs.
const vm = require('node:vm');
const { read, backendParts } = require('./assistant-source.cjs');

function fixture({ studio = false, webAdmin = false, admin = false, user = 'alice@example.com', symbols = {}, platformPolicy = '', c8oformsRight = true, tigoRight = true, method = 'POST', origin = 'https://settings.example.test', token = '', sessionToken = '', fetchSite = null, configuredUrl = '', requestUrl = 'https://settings.example.test/convertigo/projects/lib_ConvertigoAssistant/.json', bridgeLevels = { 'mistral-large-4': ['low', 'medium', 'high'], 'glm-5-3': ['low', 'high', 'max'] }, bridgeDown = false, files = new Map(),
  gatewayModels = null } = {}) {
  // the gateway catalog the Bridge keeps for the server's key (its catalog reads write it): the full gateway names, none by default
  if (gatewayModels !== null && !files.has('/workspace/agents/convertigo/gateway-models.json')) {
    files.set('/workspace/agents/convertigo/gateway-models.json', JSON.stringify({ url: 'https://llm.example.test', at: 1794850000000, models: gatewayModels, efforts: {} }));
  }
  const store = new Map(Object.entries(symbols));
  const edits = [];
  const bridgeCalls = [];
  // a file of the workspace: its path, read and written through the helpers of the Assistant
  function File(parent, name) { this.path = (parent && parent.path ? parent.path : String(parent)) + '/' + name; }
  File.prototype.exists = function () { return files.has(this.path); };
  File.prototype.getParentFile = function () { const parent = Object.create(File.prototype); parent.path = this.path.slice(0, this.path.lastIndexOf('/')); return parent; };
  File.prototype.delete = function () { return files.delete(this.path); };
  // what the Bridge offers (agent_settings, cached catalog): the Convertigo agent and its models' levels
  const bridgeSettings = () => ({ ok: true, providers: [{ id: 'convertigo', defaultModel: 'glm-5-3', supports: { reasoning: true },
    models: Object.keys(bridgeLevels).map(id => ({ id, defaultReasoning: bridgeLevels[id][0], reasoningLevels: bridgeLevels[id].map(level => ({ id: level, label: level })) })) }] });
  const uri = value => {
    const u = new URL(value);
    return { getScheme: () => u.protocol.slice(0, -1), getHost: () => u.hostname,
      getPort: () => u.port ? Number(u.port) : -1, getUserInfo: () => u.username || u.password || null,
      getRawPath: () => u.pathname, getRawQuery: () => u.search || null, getRawFragment: () => u.hash || null };
  };
  const sandbox = {
    context: { httpSession: {}, httpServletRequest: {
      getMethod: () => method,
      getHeader: name => name.toLowerCase() === 'origin' ? origin : (name.toLowerCase() === 'x-xsrf-token' ? token : (name.toLowerCase() === 'sec-fetch-site' ? fetchSite : null)),
      getParameter: () => null, getRequestURL: () => requestUrl
    } },
    configuredConvertigoBaseUrl: () => configuredUrl,
    Packages: { com: { twinsoft: { convertigo: { engine: { enums: { SessionAttribute: { xsrfToken: { get: () => sessionToken } } } } } } } },
    MessageDigest: { isEqual: (a, b) => a.length === b.length && require('node:crypto').timingSafeEqual(a, b) },
    trim: value => String(value ?? '').trim(),
    log: { info() {}, warn() {} },
    java: { net: { URI: function (value) { return uri(value); } }, lang: { String: function (value) { return { getBytes: () => Buffer.from(String(value), 'utf8') }; }, System: { getProperty: name => (name === 'convertigo.engine.agents.tool_policy' ? platformPolicy : null) } } },
    Engine: {
      isStudioMode: () => studio,
      theApp: { databaseObjectsManager: {
        symbolsGetValue: name => (store.has(name) ? store.get(name) : null),
        symbolsEdit: (oldName, name, value) => { edits.push(['edit', name, value]); store.delete(oldName); store.set(name, value); },
        symbolsDelete: name => { edits.push(['delete', name]); store.delete(name); }
      } }
    },
    normalizeProvider: value => {
      const provider = String(value ?? '').trim().toLowerCase();
      return provider === 'mistral-vibe' ? 'vibe' : (provider === 'claude-code' ? 'claude' : provider || 'vibe');
    },
    assistantProfileDescriptor: options => ({ id: String(options.userId || '').trim() && options.userId !== 'studio' ? 'nocode' : 'generalist' }),
    truthyAccess: value => value === true || String(value ?? '').trim().toLowerCase() === 'true',
    isWebAdminSession: () => webAdmin,
    agentAccessSequenceAvailable: () => c8oformsRight,
    publicState: state => ({ threadid: state.threadid, provider: state.provider }),
    normalizeSkillProfile: options => (options && options.skillProfile === 'nocode' ? 'nocode' : 'generalist'),
    agentAccessOfSession: () => ({ admin }),
    bridgeCallerRefusal: () => null,
    noCodeAgentRefusal: () => (tigoRight ? null : { ok: false, status: 'failed', error: { code: 'agent_not_allowed', message: 'agent_not_allowed' } }),
    withCallerUserId: options => Object.assign(options || {}, { userId: user }),
    File,
    resolveWorkspaceRoot: () => '/workspace',
    agentsDirectory: root => new File(root, 'agents'),
    safePathPart: value => String(value),
    normalizeUserKey: value => String(value ?? '').trim().toLowerCase(),
    readJsonFile: file => (files.has(file.path) ? JSON.parse(files.get(file.path)) : null),
    writeJsonFile: (file, value) => { files.set(file.path, JSON.stringify(value)); },
    now: () => 1794850000000,
    agentSettingsForOptions: (options, workspaceRoot, userKey, projectFilter, provider) => {
      bridgeCalls.push({ options: { ...options }, userKey, provider });
      if (bridgeDown) { return { ok: false, status: 'error', error: 'bridge down' }; }
      return bridgeSettings();
    },
    C8O: { assistantAgentBridge: {} }
  };
  const requestHelpers = read('js/agent_bridge_client.js').includes('function noCodeServerSettingsWriteRefusal(')
    ? ['noCodeServerSettingsWriteRefusal', 'noCodeSettingsOrigin'] : [];
  vm.runInNewContext(backendParts([...requestHelpers,'serverSymbolValue', 'noCodeServerChoice', 'readNoCodeServerSettings', 'noCodeServerSettings',
    'isNoCodeAdministrator', 'withNoCodeServerSettings', 'applyNoCodeServerDefaults', 'saveNoCodeServerSettings',
    'keepNoCodeServerValues', 'noCodeAgentChanged', ...['settingsObjectOf', 'noCodeUserReasoningFile', 'noCodeUserReasoning',
      'noCodeServerModelLevels', 'saveNoCodeUserReasoning', 'saveCallerReasoning', 'providerSettings', 'modelSettings',
      // the model of each user (AgentServerSettings action model)
      'noCodeDefaultReasoning', 'noCodeUserModelFile', 'noCodeUserModelChoice', 'noCodeGatewayModelAlias', 'noCodeGatewayModelAliases',
      'noCodeLevelList', 'noCodeUserModel', 'noCodeServerCatalog', 'noCodeCatalogModel', 'noCodeRunModel', 'carryNoCodeUserReasoning',
      'saveNoCodeUserModel', 'noCodeCallerChoice', 'saveCallerModel',
      // the Convertigo agent on a Claude model of the gateway (convertigoClaudeRoute)
      'isClaudeGatewayModelName', 'convertigoClaudeGatewayModel', 'convertigoClaudeRoute', 'runsConvertigoAgent', 'attachConvertigoAgent']
      .filter(name => read('js/agent_bridge_client.js').includes('function ' + name + '('))],
  ['NOCODE_SERVER_SYMBOLS', 'NOCODE_SERVER_PROVIDERS', 'NOCODE_SERVER_REASONING', 'NOCODE_SERVER_CHOICES',
    ...['NOCODE_USER_MODEL_PROVIDERS'].filter(name => read('js/agent_bridge_client.js').includes('var ' + name + ' '))]), sandbox);
  // the public entry point is an assignment: run it with the same helpers
  const source = read('js/agent_bridge_client.js');
  const start = source.indexOf('  C8O.assistantAgentBridge.serverSettings = function (options) {');
  const end = source.indexOf('\n  };\n', start) + 5;
  vm.runInNewContext(source.slice(start, end), sandbox);
  return { sandbox, store, edits, user, files, bridgeCalls };
}

module.exports = { fixture };
