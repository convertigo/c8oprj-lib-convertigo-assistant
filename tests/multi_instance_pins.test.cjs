// A cluster of engines that share their sessions in Redis, behind a load balancer without session affinity: the
// Assistant reaches the Bridge of its own engine, pins the user's Tigo requests to the engine that starts an agent
// process, and tells clearly when that engine is gone or when the engine cannot pin.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { backendParts } = require('./helpers/assistant-source.cjs');

class FakeUri {
  constructor(text) { this.url = new URL(text); }
  getScheme() { return this.url.protocol.replace(/:$/, ''); }
  getHost() { return this.url.hostname; }
  getPort() { return this.url.port ? Number(this.url.port) : -1; }
  getPath() { return this.url.pathname; }
  normalize() { return this; }
  toString() { return this.url.href; }
}

function fixture({ studio = false, tls = false, pins = true, redis = true, released = null, localPort = 28080,
  configured = 'https://forms.example.com/convertigo', pinThrows = false } = {}) {
  const posts = [], pinned = [], attributes = {};
  const request = {
    getLocalPort: () => localPort,
    getContextPath: () => '/convertigo',
    getAttribute: name => {
      if (name === 'convertigo.instance.released') return request.released;
      if (name === 'javax.servlet.request.ssl_session_id') return tls ? 'abc' : null;
      return null;
    }
  };
  request.released = released;
  if (released && pins) attributes['released:tigo'] = released;
  const httpSession = { admin: true, getAttribute: name => attributes[name] ?? null, setAttribute: (name, value) => { attributes[name] = value; },
    removeAttribute: name => { delete attributes[name]; } };
  const context = { httpSession, getAuthenticatedUser: () => 'alice@example.com', httpServletRequest: request };
  if (pins) {
    context.pinInstance = (name, projects, reason, onLost) => {
      if (pinThrows) throw new Error('no session');
      pinned.push({ name, projects, reason, onLost });
      delete attributes['released:' + name];
      return true;
    };
    // the engine keeps a release in the session until the name is pinned again (InstancePins.release)
    context.getReleasedInstance = name => attributes['released:' + name] ?? null;
  }
  const sandbox = {
    DEFAULT_BRIDGE_PROJECT: 'lib_ConvertigoAgentBridge',
    trim: value => String(value ?? '').trim(),
    java: { net: { URI: FakeUri }, util: { UUID: { randomUUID: () => 'uuid' } },
      lang: { Integer: { toHexString: n => (n >>> 0).toString(16) }, String: class { constructor(t) { this.t = String(t); } hashCode() { return 7; } } } },
    Packages: { com: { twinsoft: { convertigo: { engine: {
      AuthenticatedSessionManager: { Role: { WEB_ADMIN: 'WEB_ADMIN' } },
      sessions: { ConvertigoHttpSessionManager: { isRedisMode: () => redis } }
    } } } } },
    Engine: { isStudioMode: () => studio, authenticatedSessionManager: { hasRole: () => true } },
    context,
    configuredConvertigoBaseUrl: () => configured,
    engineConvertigoBaseUrl: () => configured,
    bridgeCallerKey: () => 'engine-key',
    normalizeSkillProfile: () => 'nocode',
    shouldAttachMcpTokenHandle: () => false,
    attachGatewayKeyHandle() {},
    callerSessionId: () => 'session',
    lang: () => ({ bridgeProcessLost: 'LOST', bridgeInstanceGone: 'GONE', bridgeOtherInstance: 'OTHER' }),
    postForm(url, payload, timeout, headers) { posts.push({ url, payload, headers }); return { result: { ok: true } }; },
    startBackgroundPost(url, payload, timeout, headers) { posts.push({ url, payload, headers, background: true }); },
    sendMark() {}
  };
  vm.runInNewContext(backendParts(['requireBridgeCaller', 'isOwnBridgeUrl', 'bridgeCall', 'defaultBridgeUrl', 'bridgeEngineBaseUrl',
    'pinTigoSessionHere', 'releasedTigoInstance', 'savedBridgeUrl', 'clusterWithoutInstancePins', 'bridgeProcessLostMessage'],
    ['BRIDGE_CALLER_KEY_HEADER', 'BRIDGE_JSON_PATH', 'TIGO_INSTANCE_PIN', 'TIGO_PINNED_PROJECTS', 'INSTANCE_RELEASED_ATTRIBUTE']), sandbox);
  return { sandbox, posts, pinned, request, attributes };
}

test('On a server, the Assistant calls the Bridge of its own engine, never through the public URL', () => {
  const { sandbox, posts } = fixture();
  assert.equal(sandbox.defaultBridgeUrl({}), 'http://127.0.0.1:28080/convertigo/projects/lib_ConvertigoAgentBridge/.json');
  sandbox.bridgeCall({}, 'agent_events', { handle: 'h' });
  assert.equal(posts[0].url, 'http://127.0.0.1:28080/convertigo/projects/lib_ConvertigoAgentBridge/.json');
  assert.equal(posts[0].headers['X-Convertigo-Agent-Bridge-Key'], 'engine-key', 'the local URL is the own Bridge: the caller key goes');
});

test('A TLS connector or the Studio keep the URL they used before', () => {
  assert.equal(fixture({ tls: true }).sandbox.defaultBridgeUrl({}), 'https://forms.example.com/convertigo/projects/lib_ConvertigoAgentBridge/.json');
  assert.equal(fixture({ studio: true, configured: 'http://localhost:18080/convertigo' }).sandbox.defaultBridgeUrl({}),
    'http://localhost:18080/convertigo/projects/lib_ConvertigoAgentBridge/.json');
});

test('An agent start pins the Tigo requests of the session to this engine, released when the engine is gone', () => {
  for (const sequence of ['agent_vibe_start', 'agent_codex_start', 'agent_claude_start']) {
    const { sandbox, pinned } = fixture();
    sandbox.bridgeCall({}, sequence, { handle: 'h' });
    assert.deepEqual(pinned, [{ name: 'tigo', projects: 'lib_ConvertigoAssistant,lib_ConvertigoAgentBridge', reason: sequence, onLost: 'release' }], sequence);
  }
  const prewarm = fixture();
  prewarm.sandbox.bridgeCall({}, 'agent_vibe_start', { handle: 'h', prewarm: 'true' }, 0, true);
  assert.equal(prewarm.pinned.length, 1, 'a prewarm in the background starts a process here too');
  assert.equal(prewarm.posts[0].background, true);
});

test('Nothing else pins, and an engine without pins or a Bridge elsewhere changes nothing', () => {
  for (const sequence of ['agent_events', 'agent_vibe_prompt', 'agent_vibe_setup', 'agent_interrupt', 'agent_vibe_close']) {
    const { sandbox, pinned } = fixture();
    sandbox.bridgeCall({}, sequence, { handle: 'h' });
    assert.equal(pinned.length, 0, sequence);
  }
  const old = fixture({ pins: false });
  assert.doesNotThrow(() => old.sandbox.bridgeCall({}, 'agent_vibe_start', {}));
  assert.equal(old.posts.length, 1);
  const failing = fixture({ pinThrows: true });
  assert.doesNotThrow(() => failing.sandbox.bridgeCall({}, 'agent_vibe_start', {}));
  assert.equal(failing.posts.length, 1, 'a pin that fails never stops the start');
  const remote = fixture();
  remote.sandbox.bridgeCall({ bridgeBaseUrl: 'https://bridge.example.com/convertigo/projects/lib_ConvertigoAgentBridge/.json' }, 'agent_vibe_start', {});
  assert.equal(remote.pinned.length, 0, 'a Bridge of another server: its processes are not in this engine');
  const studio = fixture({ studio: true, configured: 'http://localhost:18080/convertigo' });
  studio.sandbox.bridgeCall({}, 'agent_vibe_start', {});
  assert.equal(studio.pinned.length, 0, 'the Studio is a single engine');
});

test('A lost agent process says why: engine gone, cluster without pins, or plain loss', () => {
  assert.equal(fixture({ released: 'pod-a' }).sandbox.bridgeProcessLostMessage({}, {}), 'GONE');
  assert.equal(fixture({ released: 'pod-a' }).sandbox.releasedTigoInstance(), 'pod-a');
  assert.equal(fixture({ pins: false }).sandbox.bridgeProcessLostMessage({}, {}), 'OTHER');
  assert.equal(fixture({ pins: false, redis: false }).sandbox.bridgeProcessLostMessage({}, {}), 'LOST');
  assert.equal(fixture().sandbox.bridgeProcessLostMessage({}, { lastError: 'exit 1' }), 'LOST\n\nDiagnostic: exit 1');
  assert.equal(fixture({ studio: true, pins: false }).sandbox.clusterWithoutInstancePins(), false);
});

test('The release reaches every later request of the session, until an agent starts again', () => {
  const f = fixture({ released: 'pod-a' });
  assert.equal(f.sandbox.releasedTigoInstance(), 'pod-a');
  f.request.released = null;
  assert.equal(f.sandbox.releasedTigoInstance(), 'pod-a', 'the next requests carry no release: the engine keeps it in the session');
  assert.equal(f.sandbox.bridgeProcessLostMessage({}, {}), 'GONE');
  f.sandbox.bridgeCall({}, 'agent_vibe_start', {});
  assert.equal(f.sandbox.releasedTigoInstance(), '', 'a new agent start here clears it');
  assert.equal(fixture().sandbox.releasedTigoInstance(), '');
  const old = fixture({ pins: false });
  assert.equal(old.sandbox.releasedTigoInstance(), '', 'an engine without pins has no release');
});

test('A conversation keeps no address of the Bridge of an engine: each engine works its own out', () => {
  const { sandbox } = fixture();
  for (const url of ['http://127.0.0.1:38083/convertigo/projects/lib_ConvertigoAgentBridge/.json',
    'http://localhost:28080/convertigo/projects/lib_ConvertigoAgentBridge/.json',
    'https://forms.example.com/convertigo/projects/lib_ConvertigoAgentBridge/.json', '', null, undefined]) {
    assert.equal(sandbox.savedBridgeUrl(url), '', String(url));
  }
  assert.equal(sandbox.savedBridgeUrl('https://bridge.example.com/convertigo/projects/lib_ConvertigoAgentBridge/.json'),
    'https://bridge.example.com/convertigo/projects/lib_ConvertigoAgentBridge/.json', 'a Bridge of its own stays');
});
