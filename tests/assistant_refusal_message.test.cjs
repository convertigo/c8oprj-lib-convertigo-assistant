// A send refused for the user's Tigo key, the isolation of agents, the Tigo right or the budget showed only the generic
// « L'opération a échoué… » in the panel (test-nocode, 21/12 to 23/12, AB-870): the server had the sentence
// (bridgeRefusalAnswer, userKeyRefusalMessage), the panel threw it away. The server now names the refusal with a reason
// from a closed list and the panel says it in its own language (fr, en, it, es), with what the person can do next. Never
// a code, a key or a server detail. Works with the Bridge b.56 refusals as they are.
// node --test tests/assistant_refusal_message.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, backendParts, pageClass } = require('./helpers/assistant-source.cjs');

const src = read('js/agent_bridge_client.js');
const ast = ts.createSourceFile('bridge.js', src, ts.ScriptTarget.Latest, true);
let send;
(function visit(node) {
  if (ts.isBinaryExpression(node) && node.left.getText(ast) === 'C8O.assistantAgentBridge.sendMessage') send = node.right.getText(ast);
  ts.forEachChild(node, visit);
})(ast);
assert.ok(send);

// The refusals of the Agent Bridge 0.5.0-beta.56, as its start and prompt answer them (js/agent_bridge_common.js)
const BRIDGE_B56 = {
  gateway_credential_missing: { ok: false, status: 'failed', code: 'gateway_credential_missing', reason: 'missing',
    error: 'gateway_credential_missing: The Tigo key of this account is not available. Try again in a moment.' },
  agent_isolation_unavailable: { ok: false, status: 'failed', code: 'agent_isolation_unavailable',
    error: "agent_isolation_unavailable: This agent cannot run isolated from the other users' agents on this server. With per-user Tigo keys, only a No Code agent confined by Landlock (files or mcp-only) runs here." },
  budget_exceeded: { ok: false, status: 'failed', code: 'budget_exceeded',
    error: 'budget_exceeded: {"code":"budget_exceeded","scope":"team","retryable":false} The Tigo budget is used up.' }
};
const SECRET = 'sk-user-' + 'a'.repeat(32);
const HELPERS = ['runningTurnOf', 'turnRunningResponse', 'acceptedBridgeAnswer', 'bridgeRefusalCode', 'panelRefusalReason', 'bridgeRefusalAnswer',
  'isBudgetError', 'budgetErrorAnswer', 'userKeyRefusalMessage', 'lang', 'studioTigoAccessCode', 'studioTigoAccessRefusal'];
const HELPER_CONSTANTS = ['TRANSLATIONS', 'STUDIO_TIGO_ACCESS_PREFIX', 'STUDIO_TIGO_ACCESS_ERROR'];

// a No Code send whose Bridge start answers `start`, as the send of a new conversation does
function sendWith(start, studioAccess) {
  const saved = [];
  const state = { threadid: 'agent-1', handle: 'agent-1', status: 'completed', runid: 'run-1', cursor: 0, provider: 'convertigo', language: 'fr',
    updatedAt: 990000, conversationFile: '/ws/agent-1/conversation.json', skillProfile: 'nocode' };
  const sandbox = {
    // a Studio turn of the Convertigo agent refreshes its TigoAccess key first (studioAccess: what the refresh answers)
    Engine: { isStudioMode: () => !!studioAccess }, C8O: { assistantAgentBridge: { refreshTigoAccess: () => studioAccess } }, JSON,
    trim: v => String(v ?? '').trim(), normalizeProvider: v => v, normalizeModel: (_p, m) => m, normalizeReasoningEffort: v => v,
    normalizeSkillProfile: () => (studioAccess ? 'generalist' : 'nocode'),
    optionsWithRequestFallbacks: v => v, enrichNoCodePrompt: v => v, extractUserMessage: v => v, buildSequencePrompt: v => v,
    normalizeThreadId: v => v, readState: () => state, createState: () => state, ensureState: v => v,
    clearCancellationRequested() {}, firstOptionValue: () => '', noCodeConversationContext: () => null, conversationTitleFromText: v => v,
    normalizeAssistantLanguage: () => 'fr', detectLanguage: () => 'fr', enrichViewerDebugOptions() {}, collectFeedbackContextNames() {}, feedbackCatalogKey: () => '',
    addArrayValue: (a, v) => (a || []).concat([v]), agentSlashCommandName: () => '',
    shouldInstallForRun: () => false, shouldShowAgentPreparingProgress: () => false,
    isResidentProvider: () => true, isVibeHarness: () => true, providerSequence: (_p, action) => 'agent_vibe_' + action,
    codexViewerSessionNeedsFreshThread: () => false, agentStartPayload: () => ({}), revealModeOption: () => '', attachedImagePaths: () => [],
    codexPromptRequiresStart: () => false, rememberCodexSessionFromResult() {}, existingViewerCdpEndpoint: () => '',
    callAgentSetup: () => ({ result: { ok: true, status: 'ready' } }), publicSetupReport: v => v, setupRequiredAnswer: () => 'setup',
    appendProgress() {}, appendTranscript() {}, saveState: s => saved.push(JSON.parse(JSON.stringify(s))), setStateBuffer() {},
    now: () => 1000000, makeRunId: v => 'run-' + v,
    publicState: v => ({ threadid: v.threadid, status: v.status }), cancellationRequested: () => false, recoverableBridgeError: () => false,
    isCodexAuthenticationError: () => false, forgetUserGatewayKey() {}, readConvertigoBalance: () => ({ ok: false }),
    effectiveTigoBalance: () => null, formatResetDate: () => '', tigoBudgetScope: v => String(v || 'unknown'), budgetExhaustedMessage: () => 'Le budget Tigo de votre équipe est épuisé.',
    submitTigoPrompt: () => ({ ok: true, status: 'submitted', cursor: 1 }),
    bridgeCall: (_state, sequence) => (sequence === 'agent_vibe_start' ? start : { ok: true, status: 'started' }),
    lockConversationSend: () => null, unlockConversationRead() {}, latestSavedState: s => s, CONVERSATION_SEND_BUSY: 'busy',
    bridgeCallerRefusal: () => null, noCodeAgentRefusal: () => null, withNoCodeServerSettings: options => options, noCodeAgentChanged: () => null,
    convertigoTurnRefusal: () => null, editProfileApplies: () => false, normalizeEditProfile: () => '', sendMark() {},
    takePrewarmedConversation: () => '', prewarmNoCodeConversation() {}, withCallerUserId: o => o, restoreQueuedMessages() {},
    declareNoCodeProjectMode: () => {}, confirmNoCodeProjectLines: () => {}
  };
  vm.runInNewContext(backendParts(HELPERS, HELPER_CONSTANTS) + '\nvar sendMessage = ' + send + ';', sandbox);
  return sandbox.sendMessage({ threadid: 'agent-1', Question: 'Combien de formulaires ?', provider: 'convertigo', model: 'mistral-large-4' });
}

// the panel: its page class compiled from Page.yaml, its send wrapped as in the No Code Studio
function panel(language, answer) {
  const code = ts.transpileModule(pageClass(), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const box = { setTimeout, clearTimeout };
  vm.runInNewContext(code + ';this.Page=Page;', box);
  const page = new box.Page();
  page.global = { language };
  page.translate = { currentLang: language };
  page.agentUiLanguage = () => language;
  page.isServerAgentSurface = () => true;
  page.isEmbeddedNoCodeAgent = () => true;
  page.local = {};
  page.tick = () => {};
  page.t = (_key, fallback) => fallback;
  page.call = () => Promise.resolve(answer);
  page.installAgentSessionRecovery();
  return page;
}

async function panelSays(language, answer) {
  const page = panel(language, answer);
  await page.call('lib_ConvertigoAssistant.AgentSendMessageRouter', {}).catch(() => {});
  return page.local.AgentOperationError;
}

const GENERIC_SERVER = 'L’opération a échoué. Réessayez ; si le problème persiste, contactez l’administrateur pour consulter les logs du serveur.';

test('the send answers a Bridge b.56 refusal with its code and a reason the panel can name, never the key', () => {
  const expected = { gateway_credential_missing: 'user_key_unavailable', agent_isolation_unavailable: 'agent_not_isolated', budget_exceeded: 'budget_exceeded' };
  for (const [code, refusal] of Object.entries(BRIDGE_B56)) {
    const response = sendWith(refusal);
    assert.equal(response.ok, false, code);
    assert.equal(response.status, 'failed', code);
    assert.equal(response.error.code, code, code);
    assert.equal(response.error.reason, expected[code], code);
    assert.ok(!JSON.stringify(response).includes(SECRET), code);
  }
  assert.equal(sendWith(BRIDGE_B56.budget_exceeded).error.scope, 'team');
  assert.match(sendWith(BRIDGE_B56.gateway_credential_missing).error.message, /^La clé Tigo de votre compte n'a pas pu être obtenue\. Réessayez dans un instant ; si cela se reproduit/);
  const other = sendWith({ ok: false, status: 'failed', error: 'vibeStart failed: java.io.IOException: broken pipe' });
  assert.equal(other.error.reason, undefined, 'any other failure: no reason, the panel keeps its generic sentence');
  assert.equal(other.error.code, undefined);
});

test('every refusal of the user key, the right, the isolation or the budget gets a reason; codes outside the list get the key one', () => {
  const { sandbox } = (() => {
    const sandbox = { trim: v => String(v ?? '').trim() };
    vm.runInNewContext(backendParts(['panelRefusalReason', 'convertigoTurnRefusalResponse', 'studioTigoAccessRefusal'], ['STUDIO_TIGO_ACCESS_PREFIX']), sandbox);
    return { sandbox };
  })();
  const table = {
    agent_not_allowed: 'tigo_not_allowed', agent_access_unavailable: 'tigo_access_unavailable', email_missing: 'email_missing', email_invalid: 'email_missing',
    not_configured: 'server_not_registered', unknown_server: 'server_not_registered', bad_secret: 'server_not_registered',
    key_revoked: 'tigo_revoked', member_blocked: 'tigo_revoked', server_removed: 'tigo_revoked', member_limit_reached: 'team_full',
    agent_isolation_unavailable: 'agent_not_isolated', conversation_not_owned: 'conversation_not_owned', budget_exceeded: 'budget_exceeded',
    gateway_credential_missing: 'user_key_unavailable', service_unavailable: 'user_key_unavailable', rate_limited: 'user_key_unavailable'
  };
  for (const [code, reason] of Object.entries(table)) {
    assert.equal(sandbox.panelRefusalReason(code), reason, code);
    assert.equal(sandbox.convertigoTurnRefusalResponse({ threadid: 't' }, code, 'phrase').error.reason, reason, code);
  }
  assert.equal(sandbox.panelRefusalReason(''), '');
});

test('the access refusals carry their reason; agent_not_allowed keeps the code and wording the Tigo UI reads', () => {
  assert.match(src, /error: \{ code: "agent_not_allowed", reason: "tigo_not_allowed",\n\s+message: "agent_not_allowed: Tigo is not enabled/);
  assert.match(src, /error: \{ code: "agent_access_unavailable", reason: "tigo_access_unavailable",/);
  assert.match(src, /case "agent_not_allowed":\n\s+return t\.userKeyNotAllowed;/, 'the turn refusal says a sentence, not the code');
});

test('the panel says the refusal in its language, with what to do next, instead of the generic sentence', async () => {
  const keyRefused = { result: { ok: false, status: 'failed', error: { code: 'gateway_credential_missing', reason: 'user_key_unavailable', message: 'x' } } };
  const said = {
    fr: 'La clé Tigo de votre compte n’a pas pu être obtenue. Réessayez dans un instant ; si cela se reproduit, prévenez un administrateur du No Code Studio.',
    en: 'The Tigo key of your account could not be obtained. Try again in a moment; if it happens again, tell an administrator of the No Code Studio.',
    it: 'Non è stato possibile ottenere la chiave Tigo del tuo account. Riprova tra un momento; se succede di nuovo, avvisa un amministratore del No Code Studio.',
    es: 'No se pudo obtener la clave Tigo de su cuenta. Vuelva a intentarlo en un momento; si vuelve a ocurrir, avise a un administrador del No Code Studio.'
  };
  for (const [language, sentence] of Object.entries(said)) {
    assert.equal(await panelSays(language, keyRefused), sentence, language);
  }
});

test('every reason has its sentence in the four languages, none shows a code, a key or an id', async () => {
  const reasons = ['user_key_unavailable', 'server_not_registered', 'tigo_revoked', 'team_full', 'email_missing', 'tigo_not_allowed',
    'tigo_access_unavailable', 'agent_not_isolated', 'conversation_not_owned', 'budget_exceeded',
    'tigo_access_unreachable', 'tigo_account_blocked', 'studio_not_registered', 'studio_signed_out', 'tigo_key_not_saved',
    'tigo_migration_required', 'tigo_access_refused'];
  for (const language of ['fr', 'en', 'it', 'es']) {
    const seen = new Set();
    for (const reason of reasons) {
      const text = await panelSays(language, { result: { error: { code: 'whatever_code', reason, message: SECRET } } });
      assert.ok(text && text.length > 20, language + ' ' + reason);
      assert.notEqual(text, GENERIC_SERVER, language + ' ' + reason);
      assert.doesNotMatch(text, /[a-z]+_[a-z]+|sk-|https?:/, language + ' ' + reason + ': no code, key or URL');
      seen.add(text);
    }
    assert.equal(seen.size, reasons.length, language + ': one sentence per reason');
  }
});

test('the budget refusal: its level, a credit not granted yet or used up, and the renewal date in the panel language', async () => {
  const budget = extra => ({ result: { error: Object.assign({ code: 'budget_exceeded', reason: 'budget_exceeded' }, extra) } });
  assert.equal(await panelSays('fr', budget({ scope: 'team' })), 'Le budget Tigo de votre équipe est épuisé.');
  assert.equal(await panelSays('en', budget({ scope: 'key' })), 'The Tigo credit of this key is used up.');
  assert.equal(await panelSays('it', budget({ scope: 'member', credit: 'none', resetAt: '2027-01-01T00:00:00Z' })), 'Il tuo account non ha ancora credito Tigo.');
  const used = await panelSays('es', budget({ scope: 'member', credit: 'used', resetAt: '2027-02-01T12:00:00Z' }));
  assert.match(used, /^Su crédito Tigo está agotado\. Se renovará el .*2027.*\.$/);
  assert.equal(await panelSays('fr', budget({ scope: 'unknown', resetAt: 'not a date' })), 'Votre budget Tigo est épuisé.');
});

test('anything else keeps the generic sentence: no reason, an unknown reason, a raw code in the message', async () => {
  assert.equal(await panelSays('fr', { result: { error: { message: 'Error: vibeStart failed: java.io.IOException' } } }), GENERIC_SERVER);
  assert.equal(await panelSays('fr', { result: { error: { code: 'gateway_credential_missing', message: 'gateway_credential_missing: The Tigo key of this account is not available.' } } }),
    GENERIC_SERVER, 'an Assistant b.70 answer (no reason) keeps the panel as it was');
  assert.equal(await panelSays('fr', { result: { error: { reason: 'constructor', message: 'x' } } }), GENERIC_SERVER, 'only the listed reasons');
  assert.equal(await panelSays('fr', { result: { error: { reason: 'toString' } } }), GENERIC_SERVER);
});

test('in the Studio, a refusal of TigoAccess when the turn refreshes its key is named: out of reach, suspended, no PSC, signed out, key not saved', async () => {
  // as TigoAccessBootstrap answers them (its error is in the panel's French whatever the panel language)
  const refusals = {
    service_unavailable: ['tigo_access_unreachable', /^Le Studio n’a pas pu joindre le service d’accès Tigo de Convertigo\./],
    member_blocked: ['tigo_account_blocked', /^Votre accès Tigo a été suspendu\./],
    key_revoked: ['tigo_account_blocked', /^Votre accès Tigo a été suspendu\./],
    psc_required: ['studio_not_registered', /^Ce Studio n’est pas enregistré/],
    authentication_required: ['studio_signed_out', /^Votre session du Studio a expiré/],
    local_installation_failed: ['tigo_key_not_saved', /^La clé Tigo a été obtenue, mais/],
    user_budget_migration_required: ['tigo_migration_required', /^Votre accès personnel doit être migré/],
    some_new_code: ['tigo_access_refused', /^L’accès Tigo n’a pas pu être activé pour votre compte\./]
  };
  for (const [code, [reason, sentence]] of Object.entries(refusals)) {
    const response = sendWith(null, { status: 'error', code, error: 'L’accès Tigo n’a pas pu être activé. Vérifiez votre compte ou réessayez.' });
    assert.equal(response.ok, false, code);
    assert.equal(response.error.reason, reason, code);
    assert.match(response.error.message, sentence, code);
    assert.doesNotMatch(response.error.message, /TigoAccess \(|Error:/, code + ': not the raw error');
  }
  // the panel says it in its own language
  const blocked = { result: { ok: false, status: 'failed', error: { code: 'tigo_access:member_blocked', reason: 'tigo_account_blocked', message: 'x' } } };
  assert.equal(await panelSays('en', blocked), 'Your Tigo access has been suspended. If you belong to a Tigo team, ask its administrator to restore it; otherwise, contact Convertigo.');
  assert.equal(await panelSays('es', { result: { error: { reason: 'tigo_access_unreachable' } } }),
    'El Studio no pudo contactar con el servicio de acceso Tigo de Convertigo. Compruebe el acceso a Internet de este equipo (o su proxy) y vuelva a enviar su mensaje.');
});
