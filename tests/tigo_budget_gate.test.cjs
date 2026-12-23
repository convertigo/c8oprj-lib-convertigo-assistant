// The Tigo budget and the No Code per-user keys in the Assistant (tigo-nocode-contract.md sections 5, 6 and 8):
// a Convertigo turn is refused before anything is written when the effective balance is zero or below (Studio and No
// Code); on a No Code server whose C8Oforms issues user keys, the user's key is asked to C8Oforms without a log and
// only its handle goes to the Bridge; a turn the gateway stopped on a used-up budget ends with its level and reset
// date read again, or a generic sentence; the No Code quota arc reads the user's C8Oforms quota.
// node --test tests/tigo_budget_gate.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { backendParts, ts, pageClass } = require('./helpers/assistant-source.cjs');

const src = fs.readFileSync(path.resolve(__dirname, '../js/agent_bridge_client.js'), 'utf8');
function assignment(name) {
  const start = src.indexOf('  C8O.assistantAgentBridge.' + name + ' = function');
  assert.ok(start >= 0, name);
  let depth = 0;
  for (let k = src.indexOf('{', start); k < src.length; k++) {
    if (src[k] === '{') depth++;
    if (src[k] === '}' && --depth === 0) return src.slice(start, k + 2);
  }
}

const NAMES = ['isLocalStudio', 'c8oformsSequenceAvailable', 'userGatewayKeysOn', 'usesConvertigoGateway', 'newGatewayKeyHandle', 'sessionGatewayKeyHandle', 'callLocalSequenceQuietly',
  'userGatewayKeyHandle', 'forgetUserGatewayKey', 'userTigoQuota', 'usdValue', 'tigoBudgetScope', 'perUserTigoQuota', 'effectiveTigoBalance', 'perUserTigoQuotaView', 'twoDigits',
  'formatResetDate', 'budgetExhaustedMessage', 'userKeyRefusalMessage', 'convertigoTurnRefusalResponse', 'convertigoTurnRefusal',
  'readConvertigoBalance', 'isBudgetError', 'budgetErrorAnswer', 'gatewayRateLimitIsBudget', 'bridgeRefusalAnswer', 'bridgeRefusalCode', 'studioTigoAccessCode', 'studioTigoAccessRefusal', 'panelRefusalReason', 'attachGatewayKeyHandle', 'attachConvertigoAgent', 'isClaudeGatewayModelName', 'noCodeGatewayModelAlias',
  'lang', 'extractAgentErrorText', 'purgeUserGatewayKeys', 'keepUserGatewayKeyAlive', 'userGatewayKeyRejected', 'isTerminalStatus',
  'agentHttpErrorStatus', 'noCodeQuotaMode', 'noCodeQuotaVisibleToAll', 'serverManagedQuota', 'serverSharedTigoQuota'];
const CONSTANTS = ['USER_KEY_SEQUENCE', 'USER_QUOTA_SEQUENCE', 'USER_KEY_SERVER_SYMBOL', 'GATEWAY_KEY_HANDLE_PREFIX', 'GATEWAY_KEY_TTL_MS', 'GATEWAY_KEY_PATTERN',
  'GATEWAY_KEY_TURN_MARGIN_MS', 'GATEWAY_KEY_PURGE_MS', 'GATEWAY_KEY_INDEX', 'GATEWAY_KEY_SESSION_ATTRIBUTE', 'GATEWAY_KEY_EXPIRY_MARGIN_MS',
  'TIGO_BUDGET_SCOPES', 'AGENT_ACCESS_PROJECT', 'TRANSLATIONS', 'NOCODE_QUOTA_SYMBOL', 'NOCODE_QUOTA_VISIBILITY_SYMBOL', 'NOCODE_QUOTA_MODES',
  'SERVER_QUOTA_SEQUENCE', 'STUDIO_TIGO_ACCESS_PREFIX', 'STUDIO_TIGO_ACCESS_ERROR'];
const USER_KEY = 'sk-user-' + 'a'.repeat(32);

function load({ studio = false, desktop = false, sequences = ['APIV2_TigoUserKey', 'APIV2_TigoUserQuota'], key = { status: 'ok', key: USER_KEY, generation: 2 },
  quota = null, tigoAccess = { status: 'ok', state: 'ready', quota: null }, tigoStatus = null, nolog = null, registered = true,
  symbols = {}, admin = false, serverQuota = null } = {}) {
  const calls = [];
  const mdc = [];
  let mdcValue = nolog;
  const store = new Map();
  const logs = [];
  let clock = 1_000_000;
  // an HTTP session of the user; sessionFor(other) switches to another one (another tab, another user)
  const sessions = new Map();
  const sessionFor = name => {
    if (!sessions.has(name)) {
      const attributes = new Map();
      sessions.set(name, { getAttribute: k => (attributes.has(k) ? attributes.get(k) : null), setAttribute: (k, v) => attributes.set(k, v),
        removeAttribute: k => attributes.delete(k), attributes });
    }
    return sessions.get(name);
  };
  const sandbox = {
    trim: value => String(value ?? '').trim(),
    log: { warn: m => logs.push(String(m)), info: m => logs.push(String(m)) },
    context: { httpSession: sessionFor('ann') },
    UUID: { randomUUID: () => require('node:crypto').randomUUID() },
    now: () => clock,
    hashShort: value => require('node:crypto').createHash('sha256').update(String(value)).digest('hex').slice(0, 16),
    normalizeProvider: value => String(value || 'vibe').trim().toLowerCase(),
    normalizeSkillProfile: options => (options && options.skillProfile === 'nocode' ? 'nocode' : 'generalist'),
    sharedSecretGet: handle => store.get(handle) || '',
    sharedSecretSet: (handle, value) => store.set(handle, String(value)),
    sharedSecretRemove: handle => store.delete(handle),
    unwrapSequenceResult: response => response && response.document && response.document.result,
    // the global symbols of the server (assistant.nocode.quota...) and whether the caller administers the No Code Studio
    serverSymbolValue: name => String(Object.prototype.hasOwnProperty.call(symbols, name) ? symbols[name] : '').trim(),
    isNoCodeAdministrator: () => admin,
    Packages: { org: { apache: { log4j: { MDC: { get: () => mdcValue, put: (k, v) => { mdcValue = v; mdc.push(['put', k, v]); },
      remove: k => { mdcValue = null; mdc.push(['remove', k]); } } } } } },
    Engine: {
      isStudioMode: () => studio,
      isDesktopStudio: () => desktop,
      theApp: { databaseObjectsManager: {
        getOriginalProjectByName: name => (name === 'C8Oforms' ? { getSequenceByName: sequence => (sequences.includes(sequence) ? {} : null) } : null),
        symbolsGetValue: name => (name === 'C8Oforms.tigo.server.id' && registered ? 'server-test' : null)
      } }
    },
    callLocalSequence(project, sequence, variables) {
      calls.push({ project, sequence, variables, nolog: mdc.length > 0 && mdc[mdc.length - 1][0] === 'put' });
      if (sequence === 'APIV2_TigoUserKey') {
        if (key instanceof Error) throw key;
        return { document: { result: key } };
      }
      if (sequence === 'APIV2_TigoUserQuota') {
        if (quota instanceof Error) throw quota;
        return { document: { result: quota } };
      }
      if (sequence === 'TigoServerQuota') {
        if (serverQuota instanceof Error) throw serverQuota;
        return { document: { response: serverQuota } };
      }
      if (sequence === 'TigoAccessStatus') {
        if (tigoStatus instanceof Error) throw tigoStatus;
        return { document: { response: tigoStatus } };
      }
      throw new Error('unexpected ' + sequence);
    },
    C8O: { assistantAgentBridge: { refreshTigoAccess: () => { calls.push({ sequence: 'TigoAccessBootstrap' }); if (tigoAccess instanceof Error) throw tigoAccess; return tigoAccess; } } }
  };
  vm.runInNewContext(backendParts(NAMES, CONSTANTS) + '\n' + assignment('perUserTigoQuotaView') + '\n' + assignment('noCodeTigoQuota'), sandbox);
  return { sandbox, calls, mdc, store, logs, sessionFor, use: name => { sandbox.context.httpSession = sessionFor(name); }, tick: ms => { clock += ms; } };
}

const NOCODE = { skillProfile: 'nocode', userId: 'ann@example.com', provider: 'convertigo', model: 'glm-5-3', language: 'en', threadid: 't1' };
const STUDIO = { skillProfile: 'generalist', userId: 'studio', provider: 'convertigo', model: 'glm-5-3', language: 'fr', threadid: 't2' };
const contractQuota = (balanceUsd, extra = {}) => ({ status: 'ok', quota: {
  member: { budgetUsd: 5, spentUsd: 5 - (balanceUsd ?? 0), balanceUsd, resetAt: '2026-12-01T00:00:00Z' },
  team: { envelopeUsd: 100, spentUsd: 40, balanceUsd: 50, resetAt: '2026-12-01T00:00:00Z' },
  effective: Object.assign({ balanceUsd, resetAt: '2026-12-01T00:00:00Z', scope: 'member' }, extra),
  key: { state: 'active', generation: 2 } } });

test('the effective balance: the contract shape, TigoAccess getQuota, unknown and unlimited are never zero', () => {
  const { sandbox } = load();
  const of = q => JSON.parse(JSON.stringify(sandbox.effectiveTigoBalance(q)));
  assert.deepEqual(of(contractQuota(0).quota), { balanceUsd: 0, resetAt: '2026-12-01T00:00:00Z', scope: 'member', exhausted: true });
  assert.equal(of(contractQuota(-0.4).quota).exhausted, true, 'crossed by reservations');
  assert.equal(of(contractQuota(1.5).quota).exhausted, false);
  assert.equal(of(contractQuota(null).quota).exhausted, false, 'unknown');
  assert.equal(of(contractQuota('').quota).balanceUsd, null, 'an empty XML value is unknown');
  assert.equal(of(contractQuota('0').quota).exhausted, true, 'a text zero from the XML answer is a real zero');
  assert.equal(of(contractQuota(0, { unlimited: 'true' }).quota).exhausted, false, 'unlimited');
  assert.equal(of(contractQuota(0, { scope: 'Team=x' }).quota).scope, 'unknown', 'only the contract scopes');
  // TigoAccess (Studio)
  assert.deepEqual(of({ activeScope: 'personal', balanceUsd: 0, keyState: 'exhausted' }), { balanceUsd: 0, resetAt: '', scope: 'key', exhausted: true });
  const team = { budgetUsd: 1000, balanceUsd: 900, member: { balanceUsd: 0, budgetUsd: 50, budgetResetAt: '2026-11-30T00:00:00Z' } };
  assert.deepEqual(of({ activeScope: 'team', balanceUsd: 900, keyState: 'active', team }), { balanceUsd: 0, resetAt: '2026-11-30T00:00:00Z', scope: 'member', exhausted: true });
  assert.equal(of({ activeScope: 'team', balanceUsd: 0, keyState: 'active', team: Object.assign({}, team, { balanceUsd: 0, member: { balanceUsd: 3 } }) }).scope, 'team');
  assert.equal(of({ activeScope: 'team', balanceUsd: 900, team: Object.assign({}, team, { member: { balanceUsd: 0, budgetReported: false } }) }).exhausted, false,
    'a member cap that was not reported is not a zero');
  assert.equal(of({ activeScope: 'personal', balanceUsd: 4, team: Object.assign({}, team) }).exhausted, false, 'the team only counts when it is the active scope');
  assert.equal(of({}).balanceUsd, null);
});

test('Studio: a Convertigo turn on an exhausted TigoAccess quota is refused before anything is written', () => {
  const exhausted = { status: 'ok', state: 'ready', quota: { activeScope: 'team', balanceUsd: 10, keyState: 'active',
    team: { balanceUsd: 10, member: { balanceUsd: 0, budgetResetAt: '2026-11-30T00:00:00Z' } } } };
  const { sandbox, calls } = load({ studio: true, tigoAccess: exhausted });
  const options = {};
  const refused = sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO), options);
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 'failed');
  assert.equal(refused.error.code, 'budget_exceeded');
  assert.equal(refused.error.scope, 'member');
  assert.equal(refused.error.retryable, false);
  assert.equal(refused.error.message, 'Votre budget Tigo est épuisé. Il sera renouvelé le 30/11/2026.');
  assert.equal(options.tigoAccessResult, exhausted, 'the refresh is not made twice');
  assert.equal(calls.filter(call => call.sequence === 'TigoAccessBootstrap').length, 1);
  // a balance left, a manual key (no quota), another agent: the turn goes
  assert.equal(load({ studio: true, tigoAccess: { status: 'ok', state: 'ready', quota: { activeScope: 'personal', balanceUsd: 3 } } }).sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO), {}), null);
  assert.equal(load({ studio: true, tigoAccess: { status: 'ok', state: 'external_key' } }).sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO), {}), null);
  const codex = load({ studio: true, tigoAccess: exhausted });
  assert.equal(codex.sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO, { provider: 'codex' }), {}), null);
  assert.equal(codex.calls.length, 0, 'no TigoAccess call for an agent off the gateway');
  // a failed refresh is left to the turn, which stops on it as before (kept in tigoAccessResult)
  const failed = { status: 'error', code: 'service_unavailable', error: 'down' };
  const kept = {};
  assert.equal(load({ studio: true, tigoAccess: failed }).sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO), kept), null);
  assert.equal(kept.tigoAccessResult, failed);
});

test('the desktop Studio (not in Studio mode) has the same budget gate and balance read as the Eclipse Studio', () => {
  const exhausted = { status: 'ok', state: 'ready', quota: { activeScope: 'personal', balanceUsd: 0, keyState: 'exhausted' } };
  const desktop = load({ desktop: true, tigoAccess: exhausted, tigoStatus: exhausted });
  const options = {};
  const refused = desktop.sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO), options);
  assert.equal(refused.error.code, 'budget_exceeded');
  assert.equal(options.tigoAccessResult, exhausted);
  const event = { code: 'budget_exceeded', scope: 'key', retryable: false, message: 'budget_exceeded' };
  assert.equal(desktop.sandbox.budgetErrorAnswer(Object.assign({ runid: 'd1' }, STUDIO), event), 'Le crédit Tigo de cette clé est épuisé.');
  assert.ok(desktop.calls.some(call => call.sequence === 'TigoAccessStatus'), 'the balance is read again after the gateway stopped the turn');
  assert.equal(desktop.calls.filter(call => call.sequence === 'TigoAccessBootstrap').length, 1);
  assert.equal(desktop.calls.filter(call => call.sequence === 'TigoAccessStatus').length, 1);
  const funded = load({ desktop: true, tigoAccess: { status: 'ok', quota: { activeScope: 'personal', balanceUsd: 2 } } });
  assert.equal(funded.sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO), {}), null);
  // a server is neither: no TigoAccess call for a low-code profile there
  const server = load({ tigoAccess: exhausted });
  assert.equal(server.sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO), {}), null);
  assert.equal(server.sandbox.readConvertigoBalance(STUDIO).ok, false);
  assert.equal(server.calls.length, 0);
});

test('No Code: the user key is asked to C8Oforms without a log, kept behind a handle, and the turn refused at zero', () => {
  const { sandbox, calls, mdc, store } = load({ quota: contractQuota(2) });
  const options = { userId: NOCODE.userId };
  assert.equal(sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), options), null);
  assert.match(options.gatewayKeyHandle, /^lib_ConvertigoAssistant\.gatewayKey\.[0-9a-f]{32}$/, "random");
  const keyCall = calls.find(call => call.sequence === 'APIV2_TigoUserKey');
  assert.equal(keyCall.project, 'C8Oforms');
  assert.equal(JSON.stringify(keyCall.variables), '{"__nolog":"true"}', 'the user of the session, never a page value; no log of its answer');
  assert.equal(keyCall.nolog, true, 'under the MDC nolog');
  assert.deepEqual(mdc, [['put', 'nolog', true], ['remove', 'nolog']]);
  const silent = load({ nolog: true });
  silent.sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true);
  assert.deepEqual(silent.mdc.slice(-1), [['put', 'nolog', true]], 'a request already silent stays so');
  const stored = JSON.parse(store.get(options.gatewayKeyHandle));
  assert.equal(stored.key, USER_KEY);
  assert.equal(stored.owner, 'ann@example.com', 'the Bridge checks the owner');
  assert.doesNotMatch(JSON.stringify(options), /sk-/, 'only the handle leaves server memory');
  // zero: refused with the level and the reset date
  const zero = load({ quota: contractQuota(0) });
  const refused = zero.sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId });
  assert.equal(refused.error.code, 'budget_exceeded');
  assert.equal(refused.error.message, 'Your Tigo budget is used up. It renews on 2026-12-01.');
  // an unknown balance or an unread quota lets the turn go: the gateway enforces
  assert.equal(load({ quota: contractQuota(null) }).sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId }), null);
  assert.equal(load({ quota: new Error('down') }).sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId }), null);
  // the Studio, a C8Oforms without user keys, a server not registered with TigoAccess yet: no key asked
  for (const fixture of [load({ studio: true }), load({ sequences: [] }), load({ registered: false })]) {
    fixture.sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId });
    assert.equal(fixture.calls.filter(call => call.sequence === 'APIV2_TigoUserKey').length, 0);
  }
});

test('No Code: a refused key ends the turn with its reason, never another key', () => {
  const messages = {};
  for (const code of ['agent_not_allowed', 'email_missing', 'not_configured', 'key_revoked', 'member_blocked', 'member_limit_reached', 'service_unavailable', 'stale_request', 'revocation_pending']) {
    const { sandbox, store } = load({ key: { status: 'error', error: { code, message: 'TigoAccess said ' + code } } });
    const refused = sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId });
    assert.equal(refused.error.code, code);
    assert.doesNotMatch(refused.error.message, /TigoAccess said/, 'the raw answer is not shown');
    assert.equal(store.size, 0);
    messages[code] = refused.error.message;
  }
  assert.match(messages.agent_not_allowed, /^Tigo is not enabled for your account\. An administrator/, 'a sentence, not the code (AB-870)');
  assert.match(messages.email_missing, /email address/);
  assert.match(messages.not_configured, /not set up on this server/);
  assert.equal(messages.key_revoked, messages.member_blocked);
  assert.match(messages.member_limit_reached, /full/);
  assert.equal(messages.service_unavailable, messages.stale_request);
  assert.equal(messages.revocation_pending, messages.service_unavailable, 'retry later, like a rate limit');
  // an answer without a usable key, or an exception: no key
  assert.equal(load({ key: { status: 'ok', key: 'not-a-key' } }).sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId }).error.code, 'service_unavailable');
  const thrown = load({ key: new Error('boom ' + USER_KEY) });
  assert.equal(thrown.sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId }).error.code, 'service_unavailable');
  assert.deepEqual(thrown.mdc.slice(-1), [['remove', 'nolog']], 'the guard is removed after a failure');
});

test('the key handle: random, held by the session of its owner, kept a few minutes, purged, forgotten on refusal', () => {
  const key = { status: 'ok', key: USER_KEY, generation: 2 };
  const { sandbox, calls, store, tick, use } = load({ key });
  assert.equal(sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, false).ok, false, 'no fetch: memory only');
  const first = sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true);
  assert.match(first.handle, /^lib_ConvertigoAssistant\.gatewayKey\.[0-9a-f]{32}$/, 'random, not derived from the user');
  assert.equal(sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true).handle, first.handle);
  assert.equal(calls.length, 1, 'kept in memory');
  use('bob');
  const bob = sandbox.userGatewayKeyHandle({ userId: 'bob@example.com' }, true);
  assert.notEqual(bob.handle, first.handle);
  use('ann');
  tick(6 * 60 * 1000);
  sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true);
  assert.equal(calls.length, 2, 'still in its lifetime for a start');
  const renewed = sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true, 5 * 60 * 1000);
  assert.equal(calls.filter(call => call.sequence === 'APIV2_TigoUserKey').length, 3, 'a turn needs 5 minutes of it left: asked again');
  assert.equal(renewed.handle, first.handle, 'the same key keeps its handle: one copy in server memory');
  assert.equal(JSON.parse(store.get(first.handle)).expiresAt, 1_000_000 + 6 * 60 * 1000 + 10 * 60 * 1000, 'with a new lifetime');
  const handles = () => [...store.keys()].filter(k => /\.gatewayKey\.[0-9a-f]{32}$/.test(k));
  assert.equal(handles().filter(h => JSON.parse(store.get(h)).owner === 'ann@example.com').length, 1);
  // generation 2: a new handle; the old one stays for the process that holds it, until the purge
  key.key = 'sk-user-' + 'b'.repeat(32);
  key.generation = 3;
  tick(10 * 60 * 1000);
  const generation2 = sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true);
  assert.notEqual(generation2.handle, first.handle, 'a new key, a new handle');
  assert.equal(store.has(first.handle), true, 'kept for the running process');
  // keys of the past: forgotten two hours after the end of their lifetime, at the next key asked
  tick(2 * 60 * 60 * 1000 + 11 * 60 * 1000);
  assert.equal(store.has(bob.handle), true);
  use('carl');
  sandbox.userGatewayKeyHandle({ userId: 'carl@example.com' }, true);
  assert.equal(store.has(bob.handle), false, 'purged');
  assert.equal(store.has(first.handle), false, 'purged');
  assert.deepEqual(Object.keys(JSON.parse(store.get('lib_ConvertigoAssistant.gatewayKey.index'))).length, 1);
  use('ann');
  sandbox.forgetUserGatewayKey();
  assert.equal(store.has(generation2.handle), false);
  assert.equal(sandbox.sessionGatewayKeyHandle(), '');
  assert.equal(sandbox.userGatewayKeyHandle({}, true).code, 'authentication_required');
});

test('T6: a cached key is served to its owner\'s session only; a handle from the request is never used', () => {
  const { sandbox, calls, use, sessionFor } = load();
  const ann = sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true);
  use('mallory');
  assert.equal(sandbox.userGatewayKeyHandle({ userId: 'mallory@example.com' }, false).ok, false, 'another session has nothing');
  sessionFor('mallory').setAttribute('lib_ConvertigoAssistant.gatewayKeyHandle', ann.handle);
  assert.equal(sandbox.userGatewayKeyHandle({ userId: 'mallory@example.com' }, false).ok, false, 'even holding the handle, not its owner');
  const payload = { gatewayKeyHandle: ann.handle };
  sandbox.attachGatewayKeyHandle(payload, Object.assign({}, NOCODE, { userId: 'mallory@example.com' }), 'agent_vibe_prompt');
  assert.equal(payload.gatewayKeyHandle, undefined, 'a handle that came with the call is dropped');
  assert.equal(calls.length, 1);
});

test('T8: a key past its lifetime, then purged, is never served', () => {
  const { sandbox, store, tick } = load();
  const first = sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true);
  tick(10 * 60 * 1000 + 1);
  const payload = {};
  sandbox.attachGatewayKeyHandle(payload, Object.assign({}, NOCODE), 'agent_vibe_prompt');
  assert.equal(payload.gatewayKeyHandle, undefined, 'past its lifetime: no handle without asking again');
  store.delete(first.handle);
  assert.equal(sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, false).ok, false, 'purged');
});

test('T5: the key never reaches a log, a refusal, an answer, the options or the conversation', () => {
  const thrown = load({ key: new Error('TigoAccess failed for ' + USER_KEY) });
  thrown.sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId });
  const ok = load({ quota: contractQuota(0) });
  const options = { userId: NOCODE.userId };
  const state = Object.assign({ runid: 'r1' }, NOCODE);
  const refused = ok.sandbox.convertigoTurnRefusal(state, options);
  const answer = ok.sandbox.budgetErrorAnswer(state, { code: 'budget_exceeded', scope: 'member' });
  const quota = ok.sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({});
  const visible = JSON.stringify({ logs: thrown.logs.concat(ok.logs), refused, answer, quota, options, state });
  assert.ok(!visible.includes(USER_KEY), visible);
  assert.match(thrown.logs.join('\n'), /sk-\*\*\*/, 'the log line says a key was there, not which');
});

test('no key is asked for an agent off the gateway (it would enrol the user), nor by a prewarm', () => {
  const { sandbox, calls } = load();
  const payload = {};
  sandbox.attachGatewayKeyHandle(payload, Object.assign({}, NOCODE, { provider: 'codex' }), 'agent_codex_start');
  assert.equal(payload.gatewayKeyHandle, undefined);
  const prewarm = { prewarm: 'true' };
  sandbox.attachGatewayKeyHandle(prewarm, Object.assign({}, NOCODE), 'agent_vibe_start');
  assert.equal(prewarm.gatewayKeyHandle, undefined, 'the panel opening never waits for TigoAccess');
  assert.equal(calls.length, 0);
});

test("TigoAccess's getQuota of a managed team's key: its contract shape decides, a revoked key is not a budget", () => {
  const { sandbox } = load();
  const of = q => JSON.parse(JSON.stringify(sandbox.effectiveTigoBalance(q)));
  const legacy = { activeScope: 'team', balanceUsd: 3, keyState: 'active', team: { balanceUsd: 40, member: { balanceUsd: 3 } } };
  const contract = { member: { budgetUsd: 5, spentUsd: 5, balanceUsd: 0, resetAt: '2026-12-01T00:00:00Z' },
    team: { envelopeUsd: 100, spentUsd: 60, balanceUsd: 40, resetAt: null }, effective: { balanceUsd: 0, resetAt: '2026-12-01T00:00:00Z', scope: 'member' },
    key: { state: 'active', generation: 1 } };
  assert.deepEqual(of(Object.assign({}, legacy, { surface: 'server', contract })), { balanceUsd: 0, resetAt: '2026-12-01T00:00:00Z', scope: 'member', exhausted: true });
  const revoked = Object.assign({}, contract, { key: { state: 'revoked', generation: 1 } });
  assert.equal(of(Object.assign({}, legacy, { contract: revoked })).exhausted, false);
  assert.equal(of(revoked).exhausted, false, 'the No Code quota too');
});

test('a conversation of another account, a revoked key, a failed refresh: never a budget refusal by mistake', () => {
  const { sandbox, calls } = load({ quota: contractQuota(2) });
  const foreign = sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE, { userId: 'bob@example.com' }), { userId: 'ann@example.com' });
  assert.equal(foreign.error.code, 'conversation_not_owned');
  assert.equal(calls.length, 0, 'no key asked for it');
  assert.equal(sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), {}).error.code, 'conversation_not_owned', 'no caller');
  const { sandbox: studio } = load();
  for (const keyState of ['revoked', 'blocked', 'expired']) {
    assert.equal(studio.effectiveTigoBalance({ activeScope: 'team', balanceUsd: 0, keyState, team: { balanceUsd: 0 } }).exhausted, false, keyState);
  }
  const thrown = load({ studio: true, tigoAccess: new Error('TigoAccess down') });
  const options = {};
  assert.equal(thrown.sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO), options), null);
  assert.equal(options.tigoAccessResult.status, 'error', 'the turn stops on it as before');
});

test('the Bridge calls carry the handle: a start or setup asks for the key, a prompt or a settings read uses memory', () => {
  const { sandbox, calls } = load();
  const state = Object.assign({}, NOCODE);
  const prompt = {};
  sandbox.attachGatewayKeyHandle(prompt, state, 'agent_vibe_prompt');
  assert.equal(prompt.gatewayKeyHandle, undefined, 'nothing in memory yet');
  const start = {};
  sandbox.attachGatewayKeyHandle(start, state, 'agent_vibe_start');
  assert.match(start.gatewayKeyHandle, /^lib_ConvertigoAssistant\.gatewayKey\./);
  for (const sequence of ['agent_vibe_prompt', 'agent_claude_prompt', 'agent_settings', 'agent_vibe_setup']) {
    const payload = {};
    sandbox.attachGatewayKeyHandle(payload, state, sequence);
    assert.equal(payload.gatewayKeyHandle, start.gatewayKeyHandle, sequence);
  }
  assert.equal(calls.filter(call => call.sequence === 'APIV2_TigoUserKey').length, 1);
  const other = {};
  sandbox.attachGatewayKeyHandle(other, state, 'agent_events');
  assert.equal(other.gatewayKeyHandle, undefined, 'not on the event reads');
  const studio = load({ studio: true });
  const studioPayload = {};
  studio.sandbox.attachGatewayKeyHandle(studioPayload, state, 'agent_vibe_start');
  assert.equal(studioPayload.gatewayKeyHandle, undefined);
  assert.equal(studio.calls.length, 0);
});

test('a turn the gateway stopped on a used-up budget ends with its level and reset date, or the generic sentence', () => {
  const { sandbox, calls } = load({ quota: contractQuota(0, { scope: 'team' }) });
  const state = Object.assign({ runid: 'r1' }, NOCODE);
  const event = { code: 'budget_exceeded', scope: 'member', retryable: false, message: 'budget_exceeded: The Tigo budget is used up.' };
  assert.equal(sandbox.isBudgetError(event), true);
  assert.equal(sandbox.isBudgetError({ budget: { code: 'budget_exceeded', scope: 'key' } }), true);
  assert.equal(sandbox.isBudgetError({ message: 'Rate limit exceeded' }), false);
  assert.equal(sandbox.budgetErrorAnswer(state, event), "Your team's Tigo budget is used up. It renews on 2026-12-01.", 'the quota read again says team');
  assert.equal(sandbox.budgetErrorAnswer(state, event), state.budgetAnswer, 'once per run');
  assert.equal(calls.filter(call => call.sequence === 'APIV2_TigoUserQuota').length, 1);
  assert.equal(state.errorCode, 'budget_exceeded');
  const unread = load({ quota: new Error('down') });
  assert.equal(unread.sandbox.budgetErrorAnswer(Object.assign({ runid: 'r2' }, NOCODE), event), 'Your Tigo budget is used up.', 'the generic sentence');
  // Studio: TigoAccess's quota
  const studio = load({ studio: true, tigoStatus: { status: 'ok', quota: { activeScope: 'personal', balanceUsd: 0, keyState: 'exhausted' } } });
  assert.equal(studio.sandbox.budgetErrorAnswer(Object.assign({ runid: 'r3' }, STUDIO), event), 'Le crédit Tigo de cette clé est épuisé.');
  // a rate limit is a budget only when the quota says so
  const rate = { error: { code: -31001, message: 'Rate limit exceeded for convertigo (model: glm-5-3).' } };
  assert.equal(load({ quota: contractQuota(0) }).sandbox.gatewayRateLimitIsBudget(Object.assign({ runid: 'r4' }, NOCODE), rate), true);
  const left = load({ quota: contractQuota(3) });
  const leftState = Object.assign({ runid: 'r5' }, NOCODE);
  assert.equal(left.sandbox.gatewayRateLimitIsBudget(leftState, rate), false);
  assert.equal(left.sandbox.gatewayRateLimitIsBudget(leftState, rate), false);
  assert.equal(left.calls.length, 1, 'one quota read per run');
  assert.equal(left.sandbox.gatewayRateLimitIsBudget(Object.assign({}, leftState, { provider: 'codex', runid: 'r6' }), rate), false);
});

test('a start or prompt the Bridge refused reads as a sentence', () => {
  const { sandbox, store } = load({ quota: new Error('down') });
  const state = Object.assign({ runid: 'r1' }, NOCODE);
  sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true);
  store.delete('lib_ConvertigoAssistant.gatewayKey.index');
  assert.equal(sandbox.bridgeRefusalAnswer(state, 'Error: gateway_credential_missing: The Tigo key of this account is not available.'),
    'The Tigo key of your account could not be obtained. Try again in a moment; if it happens again, tell an administrator of the No Code Studio.');
  assert.equal(store.size, 0, 'the next turn asks C8Oforms again');
  assert.match(sandbox.bridgeRefusalAnswer(state, 'Error: agent_isolation_unavailable: ...'), /cannot run on this server with per-user Tigo keys/);
  assert.equal(sandbox.bridgeRefusalAnswer(state, 'Error: budget_exceeded: The Tigo budget is used up.'), 'Your Tigo budget is used up.');
  assert.equal(sandbox.bridgeRefusalAnswer(state, 'Error: something else'), '');
});

test('the No Code quota arc reads the user\'s C8Oforms quota as the Studio arc reads TigoAccess', () => {
  const { sandbox } = load({ quota: contractQuota(0) });
  const answer = JSON.parse(JSON.stringify(sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({ userId: 'ann@example.com' })));
  assert.equal(answer.status, 'ok');
  const q = answer.quota;
  assert.equal(q.provider, 'convertigo');
  assert.equal(q.kind, 'credit');
  assert.equal(q.available, true);
  assert.equal(q.activeScope, 'team');
  assert.equal(q.keyState, 'exhausted');
  assert.equal(q.team.member.balanceUsd, 0);
  assert.equal(q.team.member.budgetResetAt, '2026-12-01T00:00:00Z');
  // envelope 100 with a 10 margin: the team figure adds up with spent 40 + balance 50, never the envelope
  assert.equal(q.team.budgetUsd, 90);
  assert.equal(q.budgetUsd, 90);
  assert.equal(q.team.balanceUsd, 50);
  const withAllocatable = contractQuota(0);
  withAllocatable.quota.team = { envelopeUsd: 100, allocatableUsd: 90, spentUsd: 95, balanceUsd: 0 };
  assert.equal(load({ quota: withAllocatable }).sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({}).quota.team.budgetUsd, 90, 'allocatableUsd first, when TigoAccess sends it');
  const unknownSpend = contractQuota(0);
  unknownSpend.quota.team = { envelopeUsd: 100, spentUsd: null, balanceUsd: null };
  assert.equal(load({ quota: unknownSpend }).sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({}).quota.team.budgetUsd, null, 'unknown spend: no figure rather than the envelope');
  assert.doesNotMatch(JSON.stringify(answer), /sk-|ann@example|generation/, 'no key, email or key generation');
  assert.equal(load({ studio: true }).sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({}), null, 'the Studio keeps TigoAccessStatus');
  // a C8Oforms without the per-user quota (test-nocode 2.4.0-beta9): the users share the server's gateway key, the
  // arc says the server's administrator manages the credit, and AgentQuota sends no TigoAccess portal link
  const shared = load({ sequences: ['APIV2_TigoUserKey'] });
  const sharedAnswer = JSON.parse(JSON.stringify(shared.sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({ userId: 'ann@example.com' })));
  assert.equal(sharedAnswer.status, 'ok');
  assert.deepEqual(sharedAnswer.quota, { provider: 'convertigo', source: 'server', kind: 'credit', available: false, serverManaged: true, windows: [], updatedAt: null });
  assert.equal(shared.calls.length, 0, 'nothing to read without the quota sequence');
  assert.equal(load({ sequences: [] }).sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({}).quota.serverManaged, true, 'no C8Oforms sequence at all');
  const down = JSON.parse(JSON.stringify(load({ quota: new Error('down') }).sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({})));
  assert.equal(down.status, 'error');
  assert.equal(down.quota.available, false, 'the arc stays neutral');
  // the panel draws it with the Studio's rules: an exhausted member is a full red arc
  const code = ts.transpileModule(pageClass(), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const box = {};
  vm.runInNewContext(code + ';this.Page=Page;', box);
  const page = new box.Page();
  page.global = { language: 'fr' }; page.translate = { currentLang: 'fr' };
  page.local = { Conversation: 'c', AgentQuotaConversation: 'c', AgentQuota: q };
  page.isAgentBridgeMode = () => true; page.getAgentProvider = () => 'convertigo'; page.getAgentProviderLabel = () => 'Tigo';
  const view = page.getAgentQuotaView();
  assert.equal(view.percent, 100);
  assert.equal(view.color, '#ef4444');
  assert.match(view.summary, /Crédit épuisé/);
  // the server's credit: a neutral arc that names who manages it, no extension link, in the four languages
  page.events = { publish() {} }; page.tick = () => {};
  page.local = { Conversation: 'c', AgentQuotaPortalUrl: 'https://backend-apps.convertigo.net/old' };
  page.agentUiLanguage = () => page.translate.currentLang;
  page.applyAgentQuotaSnapshot(sharedAnswer.quota, 'convertigo', '');
  assert.equal(page.local.AgentQuotaMessage, 'Crédit Tigo géré par l’administrateur du serveur');
  assert.equal(page.local.AgentQuotaPortalUrl, '', 'no TigoAccess portal for a No Code user');
  const serverView = page.getAgentQuotaView();
  assert.equal(serverView.percent, null);
  assert.equal(serverView.color, '#94a3b8');
  assert.equal(serverView.summary, 'Crédit Tigo géré par l’administrateur du serveur');
  assert.match(serverView.label, /Crédit Tigo géré par l’administrateur du serveur$/);
  assert.equal(serverView.portalUrl, '');
  for (const [language, text] of [['en', 'Tigo credit managed by the server administrator'], ['it', 'Credito Tigo gestito dall’amministratore del server'],
    ['es', 'Crédito Tigo gestionado por el administrador del servidor']]) {
    page.translate.currentLang = language;
    assert.equal(page.getAgentQuotaView().summary, text, language);
  }
  page.translate.currentLang = 'fr';
  page.applyAgentQuotaSnapshot(sharedAnswer.quota, 'convertigo', '', true);
  assert.equal(page.local.AgentQuotaMessage, 'Quota indisponible', 'a failed read stays a failure');
});

test('every place keeps its guard: before the turn is written, on the error events, on a refused start, in the arc and the page', () => {
  // (only the claim of the waiting messages, which writes nothing of the turn, may come between: tests/assistant_queued_messages.test.cjs)
  assert.match(src, /var convertigoRefusal = convertigoTurnRefusal\(state, options\);\n\s+if \(convertigoRefusal !== null\) \{\n\s+return convertigoRefusal;\n\s+\}\n\s+(?:if \(fromQueue\) \{\n\s+claimed = claimQueuedMessages\(state\);[^]*?\n {6}\}\n\s+)?state\.status = "starting";/);
  assert.match(src, /var tigoAccess = options\.tigoAccessResult \|\| C8O\.assistantAgentBridge\.refreshTigoAccess\(\);/);
  assert.match(src, /if \(isBudgetError\(data\) \|\| gatewayRateLimitIsBudget\(state, data\)\) \{\n\s+state\.error = budgetErrorAnswer\(state, data\);/);
  assert.match(src, /\} else if \(userGatewayKeyRejected\(state, data\)\) \{[\s\S]{0,200}forgetUserGatewayKey\(state\);\n\s+state\.error = lang\(state\)\.userKeyExpired;/);
  assert.match(src, /state = ensureState\(state\);\n[\s\S]{0,260}keepUserGatewayKeyAlive\(state, options\);/, 'each read of a running turn');
  assert.match(src, /state\.error = bridgeRefusalAnswer\(state, String\(e\)\) \|\| String\(e\);/);
  assert.match(src, /attachMcpTokenHandle\(payload, options\);\n    \}\n    attachGatewayKeyHandle\(payload, options, sequence\);/);
  const quota = fs.readFileSync(path.resolve(__dirname, '../_c8oProject/sequences/AgentQuota.yaml'), 'utf8');
  assert.match(quota, /if\(provider==="convertigo"&&!studio\)\{include\("js\/agent_bridge_client\.js"\);var noCodeQuota=C8O\.assistantAgentBridge\.noCodeTigoQuota\(\{userId:trustedUserId\}\);if\(noCodeQuota!==null\)\{response\.status=noCodeQuota\.status;response\.quota=noCodeQuota\.quota;response\.portalUrl="";/,
    'on a server the answer of noCodeTigoQuota (never null there) replaces the Studio portal link');
  const page = fs.readFileSync(path.resolve(__dirname, '../_c8oProject/mobilePages/Page.yaml'), 'utf8');
  assert.match(page, /if \(vars\.error && vars\.error\.code === "budget_exceeded" && typeof page\.requestAgentQuota === "function"\) \{\n\s+page\.requestAgentQuota\(true\);/);
  for (const language of ['fr', 'en']) {
    const block = src.slice(src.indexOf('    ' + language + ': {', src.indexOf('var TRANSLATIONS')));
    for (const name of ['budgetExhausted', 'budgetTeamExhausted', 'budgetKeyExhausted', 'budgetRenews', 'userKeyUnavailable', 'userKeyEmailMissing',
      'userKeyNotConfigured', 'userKeyRevoked', 'userKeyTeamFull', 'agentIsolationUnavailable', 'conversationNotOwned', 'userKeyExpired']) {
      assert.match(block.slice(0, block.indexOf('\n    }')), new RegExp('\\n      ' + name + ': "'), language + ' ' + name);
    }
  }
});

test('a key never stays in memory past its own expiry (TigoAccess makes server keys expire in LiteLLM)', () => {
  const soon = new Date(1_000_000 + 20 * 60 * 1000).toISOString();
  const { sandbox, store, calls, tick } = load({ key: { status: 'ok', key: USER_KEY, generation: 3, expiresAt: soon } });
  const first = sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true);
  const bundle = JSON.parse(store.get(first.handle));
  assert.equal(bundle.expiresAt, 1_000_000 + 5 * 60 * 1000, 'its expiry minus 15 minutes, before the 10 minutes in memory');
  assert.equal(bundle.keyExpiresAt, Date.parse(soon));
  tick(5 * 60 * 1000 + 1);
  sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true);
  assert.equal(calls.length, 2, 'asked again before it expires');
  const later = load({ key: { status: 'ok', key: USER_KEY, generation: 3, expiresAt: null } });
  const handle = later.sandbox.userGatewayKeyHandle({ userId: 'ann@example.com' }, true).handle;
  assert.equal(JSON.parse(later.store.get(handle)).expiresAt, 1_000_000 + 10 * 60 * 1000, 'no expiry given: the 10 minutes');
});

test('a running turn keeps its key alive: asked again once its time in memory is over, for its own user and session only', () => {
  const { sandbox, calls, tick, use } = load();
  const state = Object.assign({ status: 'in_progress' }, NOCODE);
  sandbox.keepUserGatewayKeyAlive(state, { userId: NOCODE.userId });
  assert.equal(calls.length, 0, 'a session without a key asks nothing (a viewer, a reload)');
  sandbox.userGatewayKeyHandle({ userId: NOCODE.userId }, true);
  sandbox.keepUserGatewayKeyAlive(state, { userId: NOCODE.userId });
  assert.equal(calls.length, 1, 'still in memory');
  tick(10 * 60 * 1000 + 1);
  sandbox.keepUserGatewayKeyAlive(state, { userId: NOCODE.userId });
  assert.equal(calls.length, 2, 'asked again: TigoAccess pushes the same key\'s expiry back');
  tick(10 * 60 * 1000 + 1);
  sandbox.keepUserGatewayKeyAlive(Object.assign({}, state, { status: 'completed' }), { userId: NOCODE.userId });
  sandbox.keepUserGatewayKeyAlive(state, { userId: 'bob@example.com' });
  sandbox.keepUserGatewayKeyAlive(Object.assign({}, state, { provider: 'codex' }), { userId: NOCODE.userId });
  assert.equal(calls.length, 2, 'not for an ended turn, another user or an agent off the gateway');
  use('other');
  sandbox.keepUserGatewayKeyAlive(state, { userId: NOCODE.userId });
  assert.equal(calls.length, 2, 'not from another session');
});

test('an expired or rejected user key reads as such, never as a budget, and is asked again', () => {
  const { sandbox } = load();
  const state = Object.assign({}, NOCODE);
  assert.equal(sandbox.userGatewayKeyRejected(state, { error: { message: 'Authentication Error - Expired Key. Key Expiry time 2026-11-10 18:00:00' } }), true);
  assert.equal(sandbox.userGatewayKeyRejected(state, { error: { message: 'HTTP 401 Unauthorized' } }), true);
  assert.equal(sandbox.userGatewayKeyRejected(state, { error: { message: 'Invalid API key' } }), true, 'Vibe may drop the status');
  assert.equal(sandbox.userGatewayKeyRejected(state, { code: 'budget_exceeded', scope: 'member', message: 'budget_exceeded: The Tigo budget is used up.' }), false);
  assert.equal(sandbox.userGatewayKeyRejected(state, { error: { message: 'Rate limit exceeded for convertigo' } }), false);
  assert.equal(load({ studio: true }).sandbox.userGatewayKeyRejected(state, { error: { message: 'HTTP 401' } }), false, 'the Studio keeps its own message');
  assert.equal(sandbox.lang({ language: 'en' }).userKeyExpired, 'The Tigo key of your account had expired. Send your message again: a renewed key will be used.');
});

// The quota of a No Code server, chosen by the global symbol assistant.nocode.quota: auto (default) keeps the behavior
// of before, user is the per-user quota only, server the credit the users share, shown to the administrators of the No
// Code Studio unless assistant.nocode.quota.visibility is all.
test('assistant.nocode.quota: auto keeps the behavior of before, user and server choose one source', () => {
  const MODE = 'assistant.nocode.quota', VISIBILITY = 'assistant.nocode.quota.visibility';
  const of = context => JSON.parse(JSON.stringify(context.sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({ userId: 'ann@example.com' })));
  const SERVER_QUOTA = { status: 'ok', quota: { budgetUsd: 500, spentUsd: 347.5, balanceUsd: 152.5, keyState: 'active' } };
  const managed = { provider: 'convertigo', source: 'server', kind: 'credit', available: false, serverManaged: true, windows: [], updatedAt: null };

  // auto, no symbol or an unknown value: per-user quota where C8Oforms has it, else serverManaged, as before
  for (const symbols of [{}, { [MODE]: '' }, { [MODE]: 'auto' }, { [MODE]: 'whatever' }]) {
    const perUser = load({ quota: contractQuota(3), symbols, serverQuota: SERVER_QUOTA });
    assert.equal(of(perUser).quota.activeScope, 'team', JSON.stringify(symbols));
    assert.ok(!perUser.calls.some(c => c.sequence === 'TigoServerQuota'), 'auto never reads the server credit');
    assert.deepEqual(of(load({ sequences: [], symbols, serverQuota: SERVER_QUOTA })).quota, managed);
  }
  // user: per-user only; a C8Oforms without APIV2_TigoUserQuota says so instead of falling back
  assert.equal(of(load({ quota: contractQuota(3), symbols: { [MODE]: 'USER' } })).quota.activeScope, 'team');
  const noUserQuota = of(load({ sequences: ['APIV2_TigoUserKey'], symbols: { [MODE]: 'user' } }));
  assert.deepEqual([noUserQuota.status, noUserQuota.code, noUserQuota.quota.available], ['error', 'user_quota_unavailable', false]);

  // server: an administrator of the No Code Studio sees the shared credit of the server's gateway key
  const adminRead = load({ symbols: { [MODE]: 'server' }, admin: true, serverQuota: SERVER_QUOTA });
  const shared = of(adminRead);
  assert.equal(shared.status, 'ok');
  assert.deepEqual(shared.quota, { provider: 'convertigo', source: 'server', kind: 'credit', available: true, serverShared: true, activeScope: '',
    personal: null, team: null, offerAmountUsd: null, budgetUsd: 500, spentUsd: 347.5, balanceUsd: 152.5, keyState: 'active',
    expiresAt: null, extensionMode: 'manual', updatedAt: 1000000, windows: [] });
  const serverCall = adminRead.calls.find(c => c.sequence === 'TigoServerQuota');
  assert.ok(serverCall && serverCall.nolog, 'read through the quiet internal call');
  assert.ok(!adminRead.calls.some(c => c.sequence === 'APIV2_TigoUserQuota'), 'the per-user quota is not read');
  // anyone else sees serverManaged, unless the visibility is all; nothing is read for them
  const userRead = load({ symbols: { [MODE]: 'server' }, admin: false, serverQuota: SERVER_QUOTA });
  assert.deepEqual(of(userRead).quota, managed);
  assert.equal(userRead.calls.length, 0);
  assert.equal(of(load({ symbols: { [MODE]: 'server', [VISIBILITY]: 'all' }, admin: false, serverQuota: SERVER_QUOTA })).quota.balanceUsd, 152.5);
  assert.deepEqual(of(load({ symbols: { [MODE]: 'server', [VISIBILITY]: 'everyone' }, admin: false, serverQuota: SERVER_QUOTA })).quota, managed,
    'a value other than all keeps it to the administrators');
  // states: exhausted when nothing is left, the key state TigoAccess gives, a failed read stays a failure
  assert.equal(of(load({ symbols: { [MODE]: 'server' }, admin: true, serverQuota: { status: 'ok', quota: { budgetUsd: 10, spentUsd: 10, balanceUsd: 0, keyState: 'active' } } })).quota.keyState, 'exhausted');
  assert.equal(of(load({ symbols: { [MODE]: 'server' }, admin: true, serverQuota: { status: 'ok', quota: { budgetUsd: 10, spentUsd: 1, balanceUsd: 9, keyState: 'revoked' } } })).quota.keyState, 'revoked');
  for (const [serverQuota, code] of [[{ status: 'error', code: 'no_gateway_key' }, 'no_gateway_key'], [new Error('down'), 'service_unavailable'], [null, 'service_unavailable']]) {
    const failed = of(load({ symbols: { [MODE]: 'server' }, admin: true, serverQuota }));
    assert.deepEqual([failed.status, failed.code, failed.quota.available, failed.quota.serverShared], ['error', code, false, true]);
  }
  // the Studio keeps TigoAccessStatus
  assert.equal(load({ studio: true, symbols: { [MODE]: 'server' }, admin: true, serverQuota: SERVER_QUOTA }).sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({}), null);
  // nothing but figures: no key, account, team name or email
  assert.doesNotMatch(JSON.stringify(shared), /sk-|@|Convertigo|team-id/);
});

test('TigoServerQuota: a private sequence that reads the credit of the server key and answers figures only', () => {
  const yaml = fs.readFileSync(path.resolve(__dirname, '../_c8oProject/sequences/TigoServerQuota.yaml'), 'utf8');
  assert.match(yaml, /^accessibility: Private\n/);
  assert.match(yaml, /include\("js\/agent_storage\.js"\);\n\s+var apiKey=C8O\.tigoServerGatewayKey\(/);
  assert.match(yaml, /sourceTransaction: lib_ConvertigoAssistant\.TigoAccess\.Status/);
  assert.match(yaml, /response=\{status:"ok",quota:\{budgetUsd:q\.budgetUsd,spentUsd:q\.spentUsd,balanceUsd:q\.balanceUsd,keyState:q\.keyState\}\};/);
  assert.doesNotMatch(yaml.replace(/^comment: .*\n/m, ''), /email|subject|account|team\./, 'nothing that names the account');
  assert.match(yaml, /apiKey=null;remoteStatus=null;/);
  const project = fs.readFileSync(path.resolve(__dirname, '../c8oProject.yaml'), 'utf8');
  assert.match(project, /↓TigoServerQuota \[sequences\.GenericSequence\]: 🗏 sequences\/TigoServerQuota\.yaml/);
  // the same key resolution as lib_ConvertigoAgentBridge and lib_ConvertigoMCP: the symbol, else the file, else the environment
  const storage = fs.readFileSync(path.resolve(__dirname, '../js/agent_storage.js'), 'utf8');
  const block = storage.substring(storage.indexOf('// Shared gateway key contract'), storage.indexOf('// End shared gateway key contract.'));
  const reads = [];
  const files = { '/ws/agents/convertigo/llm-api-key': 'sk-file-key-0123456789\n' };
  const resolve = (symbol, env) => {
    class F { constructor(p, c) { this.p = c === undefined ? String(p) : String(p && p.p || p) + '/' + c; } isFile() { return Object.prototype.hasOwnProperty.call(files, this.p); } toPath() { return this.p; } }
    const box = { C8O: { tigoAgentsDirectory: (ws, FF) => new FF(ws, 'agents') }, Packages: {
      com: { twinsoft: { convertigo: { engine: { Engine: { theApp: { databaseObjectsManager: { symbolsGetValue: n => { reads.push(n); return symbol; } } } } } } } },
      java: { io: { File: F }, lang: { String: function (b) { return new String(b); }, System: { getenv: () => env } }, nio: { file: { Files: { readAllBytes: p => files[p] } } } } } };
    vm.runInNewContext(block, box);
    return box.C8O.tigoServerGatewayKey('/ws');
  };
  assert.equal(resolve('sk-symbol-key-0123456789', 'sk-env'), 'sk-symbol-key-0123456789');
  assert.equal(resolve('', 'sk-env'), 'sk-file-key-0123456789');
  assert.equal(resolve('not a key', 'sk-env'), '', 'a bad symbol gives no key');
  assert.deepEqual([...new Set(reads)], ['agentbridge.gateway.apikey.secret']);
});

test('the panel draws the shared credit of the server: its own title in the four languages', () => {
  const code = ts.transpileModule(pageClass(), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const box = {};
  vm.runInNewContext(code + ';this.Page=Page;', box);
  const page = new box.Page();
  page.global = { language: 'fr' }; page.translate = { currentLang: 'fr' };
  page.agentUiLanguage = () => page.translate.currentLang;
  page.isAgentBridgeMode = () => true; page.getAgentProvider = () => 'convertigo'; page.getAgentProviderLabel = () => 'Tigo'; page.tick = () => {};
  page.local = { Conversation: 'c' };
  const quota = { provider: 'convertigo', source: 'server', kind: 'credit', available: true, serverShared: true, activeScope: '', personal: null, team: null,
    budgetUsd: 500, spentUsd: 400, balanceUsd: 100, keyState: 'active', windows: [] };
  page.applyAgentQuotaSnapshot(quota, 'convertigo', '');
  assert.equal(page.local.AgentQuotaMessage, 'Crédit partagé du serveur · 100.00 $ restants / 500.00 $ · Actif');
  const view = page.getAgentQuotaView();
  assert.equal(view.percent, 80);
  assert.equal(view.rows.length, 1);
  assert.equal(view.rows[0].title, 'Crédit partagé du serveur');
  assert.match(view.summary, /^Crédit partagé du serveur · Accès actif · 100\.00 \$ restants \/ 500\.00 \$ · Actif$/);
  assert.equal(view.portalUrl, '');
  for (const [language, title] of [['en', 'Shared server credit'], ['it', 'Credito condiviso del server'], ['es', 'Crédito compartido del servidor']]) {
    page.translate.currentLang = language;
    assert.equal(page.getAgentQuotaView().rows[0].title, title, language);
  }
});

// A team in per-user mode (onboarding, trials; contract sections 3 and 5): no envelope, so the quota answer says
// team {unlimited: true} with its spend (everyone's) and effective.scope member; a member enrolled before their
// activation has a credit of 0, and inference is refused until it arrives.
const perUserQuota = (budgetUsd, spentUsd, extra = {}) => ({ status: 'ok', quota: Object.assign({
  member: { budgetUsd, spentUsd, balanceUsd: budgetUsd - spentUsd, resetAt: null },
  team: { unlimited: true, spentUsd: 1234.5 },
  effective: { balanceUsd: budgetUsd - spentUsd, resetAt: null, scope: 'member' },
  key: { state: 'active', generation: 1 } }, extra) });

test('per-user mode: the gate refuses a member with no credit yet or a used-up credit, with a clear sentence', () => {
  const of = q => JSON.parse(JSON.stringify(load().sandbox.effectiveTigoBalance(q)));
  assert.deepEqual(of(perUserQuota(0, 0).quota), { balanceUsd: 0, resetAt: '', scope: 'member', exhausted: true, perUser: true, noCredit: true });
  assert.deepEqual(of(perUserQuota(10, 10.25).quota), { balanceUsd: -0.25, resetAt: '', scope: 'member', exhausted: true, perUser: true, noCredit: false });
  assert.deepEqual(of(perUserQuota(10, 2.5).quota), { balanceUsd: 7.5, resetAt: '', scope: 'member', exhausted: false, perUser: true, noCredit: false });
  const lowered = perUserQuota(0, 3).quota;
  assert.equal(of(lowered).noCredit, false, 'a credit lowered to 0 after spending is a used-up credit');
  const xml = perUserQuota(0, 0).quota;
  xml.team = { unlimited: 'true', spentUsd: '12' };
  assert.equal(of(xml).noCredit, true, 'the XML text of the answer');
  assert.equal(of(contractQuota(0).quota).perUser, undefined, 'team mode keeps its shape');
  assert.equal(of({ contract: perUserQuota(0, 0).quota, activeScope: 'team', team: { balanceUsd: 5 } }).noCredit, true, "the Studio's getQuota carries the contract");

  for (const [quota, message] of [
    [perUserQuota(0, 0), 'Your account has no Tigo credit yet.'],
    [perUserQuota(10, 10), 'Your Tigo credit is used up.']]) {
    const { sandbox } = load({ quota });
    const refused = sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId });
    assert.equal(refused.error.code, 'budget_exceeded');
    assert.equal(refused.error.scope, 'member');
    assert.equal(refused.error.retryable, false);
    assert.equal(refused.error.message, message);
    assert.doesNotMatch(JSON.stringify(refused), /1234|unlimited|ann@example|sk-/, 'no team figure, id or key');
  }
  const fr = load({ quota: perUserQuota(0, 0) }).sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE, { language: 'fr' }), { userId: NOCODE.userId });
  assert.equal(fr.error.message, "Votre compte n'a pas encore de crédit Tigo.");
  const used = load({ quota: perUserQuota(10, 10, { effective: { balanceUsd: 0, resetAt: '2027-01-01T00:00:00Z', scope: 'member' } }) });
  assert.equal(used.sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE, { language: 'fr' }), { userId: NOCODE.userId }).error.message,
    'Votre crédit Tigo est épuisé. Il sera renouvelé le 01/01/2027.', 'a reset date only when the quota gives one');
  assert.equal(load({ quota: perUserQuota(10, 2.5) }).sandbox.convertigoTurnRefusal(Object.assign({}, NOCODE), { userId: NOCODE.userId }), null, 'credit left: the turn goes');
  // the Studio: TigoAccess getQuota with the contract shape of an onboarding member
  const studio = load({ studio: true, tigoAccess: { status: 'ok', state: 'ready', quota: { activeScope: 'team', balanceUsd: 5, keyState: 'active',
    team: { balanceUsd: 5 }, contract: perUserQuota(0, 0).quota } } });
  assert.equal(studio.sandbox.convertigoTurnRefusal(Object.assign({}, STUDIO, { language: 'en' }), {}).error.message, 'Your account has no Tigo credit yet.');
});

test('per-user mode: the budget_exceeded the Bridge sends reads the credit again for its sentence', () => {
  const event = { code: 'budget_exceeded', scope: 'member', retryable: false };
  const none = load({ quota: perUserQuota(0, 0) });
  assert.equal(none.sandbox.budgetErrorAnswer(Object.assign({ runid: 'r1' }, NOCODE), event), 'Your account has no Tigo credit yet.');
  const used = load({ quota: perUserQuota(10, 10.4) });
  assert.equal(used.sandbox.budgetErrorAnswer(Object.assign({ runid: 'r1' }, NOCODE), event), 'Your Tigo credit is used up.');
  const unread = load({ quota: new Error('down') });
  assert.equal(unread.sandbox.budgetErrorAnswer(Object.assign({ runid: 'r1' }, NOCODE), event), 'Your Tigo budget is used up.', 'the generic sentence');
  // the credit read again still has some (spend not counted yet): the sentence of the event's scope, never "no credit"
  const lag = load({ quota: perUserQuota(10, 9) });
  assert.equal(lag.sandbox.budgetErrorAnswer(Object.assign({ runid: 'r1' }, NOCODE), event), 'Your Tigo budget is used up.');
});

test('per-user mode: the arc shows the member\'s own credit, never the team, its spend or an envelope', () => {
  const view = quota => JSON.parse(JSON.stringify(load({ quota }).sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({ userId: 'ann@example.com' })));
  const none = view(perUserQuota(0, 0));
  assert.equal(none.status, 'ok');
  const q = none.quota;
  assert.equal(q.perUser, true);
  assert.equal(q.activeScope, 'personal');
  assert.equal(q.team, null, 'no team: no envelope to show or divide by');
  assert.equal(q.keyState, 'no_credit');
  assert.deepEqual([q.budgetUsd, q.spentUsd, q.balanceUsd], [0, 0, 0]);
  assert.deepEqual(q.personal, { budgetUsd: 0, spentUsd: 0, balanceUsd: 0, keyState: 'no_credit', budgetReported: true });
  assert.doesNotMatch(JSON.stringify(none), /1234|unlimited|ann@example|generation|sk-/, "no team spend, email, key or generation");
  const used = view(perUserQuota(10, 10.3)).quota;
  assert.equal(used.keyState, 'exhausted');
  assert.equal(used.balanceUsd, 0, 'crossed by reservations: nothing left, not a negative amount');
  const left = view(perUserQuota(10, 2.5)).quota;
  assert.deepEqual([left.keyState, left.budgetUsd, left.spentUsd, left.balanceUsd], ['active', 10, 2.5, 7.5]);
  assert.equal(view(perUserQuota(10, 2.5, { key: { state: 'revoked', generation: 1 } })).quota.keyState, 'revoked', 'a revoked key is no budget');
  // team mode is unchanged
  assert.equal(view(contractQuota(2)).quota.activeScope, 'team');
  // the Studio's AgentQuota uses the same view for TigoAccess's answer when its contract shape is per-user
  const { sandbox } = load({ studio: true });
  const studio = sandbox.C8O.assistantAgentBridge.perUserTigoQuotaView({ activeScope: 'team', team: { id: 'team-x', name: 'Onboarding' }, contract: perUserQuota(10, 2.5).quota });
  assert.equal(studio.perUser, true);
  assert.equal(studio.team, null);
  assert.equal(sandbox.C8O.assistantAgentBridge.perUserTigoQuotaView({ activeScope: 'team', contract: contractQuota(2).quota }), null, 'team mode: as before');
  assert.equal(sandbox.C8O.assistantAgentBridge.perUserTigoQuotaView({ activeScope: 'personal', balanceUsd: 3 }), null, 'no contract shape');
  const agentQuota = fs.readFileSync(path.resolve(__dirname, '../_c8oProject/sequences/AgentQuota.yaml'), 'utf8');
  assert.match(agentQuota, /\n\s+else\{response\.status=t&&t\.status==="ok"\?"ok":"error";[^\n]*\n\s+if\(t&&t\.status==="ok"&&t\.quota&&t\.quota\.contract\)\{include\("js\/agent_bridge_client\.js"\);var perUser=C8O\.assistantAgentBridge\.perUserTigoQuotaView\(t\.quota\);if\(perUser!==null\)\{perUser\.expiresAt=t\.quota\.expiresAt\|\|null;response\.quota=perUser;\}perUser=null;\}\n/,
    'the Studio arc, after the error branch of the Studio read');
});

test('per-user mode: the panel says "no credit yet" or the credit left, in the four languages, never a team', () => {
  const code = ts.transpileModule(pageClass(), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const box = {};
  vm.runInNewContext(code + ';this.Page=Page;', box);
  const page = new box.Page();
  page.global = { language: 'fr' }; page.translate = { currentLang: 'fr' };
  page.agentUiLanguage = () => page.translate.currentLang;
  page.isAgentBridgeMode = () => true; page.getAgentProvider = () => 'convertigo'; page.getAgentProviderLabel = () => 'Tigo'; page.tick = () => {};
  const arc = quota => JSON.parse(JSON.stringify(load({ quota }).sandbox.C8O.assistantAgentBridge.noCodeTigoQuota({ userId: 'ann@example.com' }))).quota;
  page.local = { Conversation: 'c' };
  page.applyAgentQuotaSnapshot(arc(perUserQuota(0, 0)), 'convertigo', '');
  assert.equal(page.local.AgentQuotaMessage, 'Crédit Tigo · Pas encore de crédit Tigo');
  let view = page.getAgentQuotaView();
  assert.equal(view.summary, 'Crédit Tigo · Pas encore de crédit Tigo');
  assert.equal(view.percent, null, 'no percentage of a zero credit');
  assert.equal(view.color, '#ef4444', 'but a refusal colour');
  assert.match(view.label, /Crédit Tigo · Pas encore de crédit Tigo$/);
  assert.equal(view.rows.length, 1);
  assert.equal(view.rows[0].title, 'Crédit Tigo');
  for (const [language, text] of [['en', 'No Tigo credit yet'], ['it', 'Ancora nessun credito Tigo'], ['es', 'Todavía sin crédito Tigo']]) {
    page.translate.currentLang = language;
    assert.match(page.getAgentQuotaView().summary, new RegExp(text + '$'), language);
  }
  page.translate.currentLang = 'fr';
  page.applyAgentQuotaSnapshot(arc(perUserQuota(10, 2.5)), 'convertigo', '');
  assert.equal(page.local.AgentQuotaMessage, 'Crédit Tigo · 7.50 $ restants / 10.00 $ · Actif');
  view = page.getAgentQuotaView();
  assert.equal(view.summary, 'Crédit Tigo · 7.50 $ restants / 10.00 $ · Actif');
  assert.equal(view.percent, 25);
  assert.equal(view.rows.length, 1, 'one row: the member\'s credit');
  page.applyAgentQuotaSnapshot(arc(perUserQuota(10, 10.3)), 'convertigo', '');
  view = page.getAgentQuotaView();
  assert.equal(view.percent, 100);
  assert.equal(view.color, '#ef4444');
  assert.equal(view.summary, 'Crédit Tigo · 0.00 $ restants / 10.00 $ · Crédit épuisé');
  for (const text of [page.local.AgentQuotaMessage, view.summary, view.label, JSON.stringify(view.rows)]) {
    assert.doesNotMatch(text, /Équipe|Budget partagé|Sans plafond|1234|Accès actif/);
  }
});

test('per-user keys and prewarm or engines: a spare never carries another user\'s key; an engine without the key in memory asks for it again', () => {
  const { sandbox, calls, store, use } = load();
  const state = Object.assign({}, NOCODE);
  const start = {};
  sandbox.attachGatewayKeyHandle(start, state, 'agent_vibe_start');
  const annHandle = start.gatewayKeyHandle;
  assert.match(annHandle, /^lib_ConvertigoAssistant\.gatewayKey\./);
  // a spare (the panel opening) carries no key at all, even Ann's own in memory: the start of her first message does
  const spare = { prewarm: 'true', gatewayKeyHandle: annHandle };
  sandbox.attachGatewayKeyHandle(spare, state, 'agent_vibe_start');
  assert.equal(spare.gatewayKeyHandle, undefined);
  // the same session for another user (sign-out then sign-in), or another session: no key of Ann's in a spare
  const bobSpare = { prewarm: 'true', gatewayKeyHandle: annHandle };
  sandbox.attachGatewayKeyHandle(bobSpare, Object.assign({}, NOCODE, { userId: 'bob@example.com' }), 'agent_vibe_start');
  assert.equal(bobSpare.gatewayKeyHandle, undefined);
  const bobStart = {};
  sandbox.attachGatewayKeyHandle(bobStart, Object.assign({}, NOCODE, { userId: 'bob@example.com' }), 'agent_vibe_start');
  assert.notEqual(bobStart.gatewayKeyHandle, annHandle, 'the owner of the key in memory is checked: Bob gets his own');
  // Ann signs in again in that session; Bob uses a session of his own
  sandbox.forgetUserGatewayKey();
  sandbox.attachGatewayKeyHandle({}, state, 'agent_vibe_start');
  use('bob');
  const otherSession = { prewarm: 'true' };
  sandbox.attachGatewayKeyHandle(otherSession, Object.assign({}, NOCODE, { userId: 'bob@example.com' }), 'agent_vibe_start');
  assert.equal(otherSession.gatewayKeyHandle, undefined);
  assert.equal(calls.filter(call => call.sequence === 'APIV2_TigoUserKey').length, 3, 'a spare never asks for a key (Ann, Bob, Ann again)');
  // another engine of a cluster: the handle is in the shared session, the key in the memory of the engine that got it
  use('ann');
  store.clear();
  const prompt = {};
  sandbox.attachGatewayKeyHandle(prompt, state, 'agent_vibe_prompt');
  assert.equal(prompt.gatewayKeyHandle, undefined, 'a prompt there carries no handle the engine cannot resolve');
  const again = {};
  sandbox.attachGatewayKeyHandle(again, state, 'agent_vibe_start');
  assert.match(again.gatewayKeyHandle, /^lib_ConvertigoAssistant\.gatewayKey\./, 'a start there asks for the key again');
  assert.equal(sandbox.sessionGatewayKeyHandle(), again.gatewayKeyHandle, 'and the session holds the handle of this engine');
  assert.equal(JSON.parse(store.get(again.gatewayKeyHandle)).owner, 'ann@example.com');
});
