// The Convertigo agent on a Claude model of the gateway: when the server's gateway key sees a model of Anthropic
// (anthropic/claude-sonnet-5-5), choosing it runs Claude Code through the Bridge, on the gateway's /v1/messages, never
// Vibe. Which keys see such a model is the gateway's business; a key without one changes nothing.
// node --test tests/convertigo-claude-route.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./helpers/assistant-source.cjs');
const { fixture } = require('./helpers/nocode-server-fixture.cjs');

const SERVER = { 'assistant.nocode.provider': 'convertigo', 'assistant.nocode.model': 'mistral-large-4', 'assistant.nocode.reasoning': 'medium' };
const MISTRAL = ['mistral/mistral-large-4', 'mistral/zai-glm-5-3'];
const WITH_CLAUDE = MISTRAL.concat(['anthropic/claude-sonnet-5-5']);
const LEVELS = { 'mistral-large-4': ['low', 'medium', 'high'], 'glm-5-3': ['low', 'high', 'max'], 'claude-sonnet-5-5': ['low', 'medium', 'high', 'xhigh', 'max'] };
const json = value => JSON.parse(JSON.stringify(value));
const route = (f, options) => json(f.sandbox.withNoCodeServerSettings(Object.assign({ userId: 'alice@example.com' }, options || {})));
const chooseModel = (f, model) => f.sandbox.C8O.assistantAgentBridge.serverSettings({ action: 'model', settings: JSON.stringify({ model }) });

test('a key without a Claude model: nothing changes, the Convertigo agent stays on Vibe', () => {
  const turn = route(fixture({ symbols: SERVER, gatewayModels: MISTRAL, bridgeLevels: LEVELS }));
  assert.deepEqual([turn.provider, turn.model], ['convertigo', 'mistral-large-4']);
  assert.equal(turn.noCodeServerValues.agent, undefined);
  // a Claude alias the key does not see is never routed
  const files = new Map();
  const asked = route(fixture({ symbols: { ...SERVER, 'assistant.nocode.model': 'claude-sonnet-5-5' }, gatewayModels: MISTRAL, files }));
  assert.equal(asked.provider, 'convertigo');
});

test('a user who chooses the Claude model runs Claude Code on its gateway name; the others stay on the default', () => {
  const files = new Map();
  const alice = fixture({ symbols: SERVER, files, gatewayModels: WITH_CLAUDE, bridgeLevels: LEVELS });
  const saved = chooseModel(alice, 'claude-sonnet-5-5');
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const turn = route(alice);
  assert.deepEqual([turn.provider, turn.agentProvider, turn.model, turn.agentModel],
    ['claude', 'claude', 'anthropic/claude-sonnet-5-5', 'anthropic/claude-sonnet-5-5']);
  assert.deepEqual(turn.noCodeServerValues, { provider: 'claude', model: 'anthropic/claude-sonnet-5-5', reasoning: 'medium', agent: 'convertigo' });
  // a later read of the request keeps the route
  const kept = alice.sandbox.keepNoCodeServerValues(alice.sandbox.withNoCodeServerSettings({ userId: 'alice@example.com' }));
  assert.deepEqual([kept.provider, kept.model], ['claude', 'anthropic/claude-sonnet-5-5']);
  const bob = fixture({ symbols: SERVER, files, gatewayModels: WITH_CLAUDE, bridgeLevels: LEVELS, user: 'bob@example.com' });
  assert.deepEqual([route(bob, { userId: 'bob@example.com' }).provider, route(bob, { userId: 'bob@example.com' }).model], ['convertigo', 'mistral-large-4']);
  // the administrators' own model can be the Claude one too
  const byDefault = route(fixture({ symbols: { ...SERVER, 'assistant.nocode.model': 'claude-sonnet-5-5' }, gatewayModels: WITH_CLAUDE, bridgeLevels: LEVELS }));
  assert.deepEqual([byDefault.provider, byDefault.model], ['claude', 'anthropic/claude-sonnet-5-5']);
});

test('the Studio: the Convertigo agent on a Claude model of the gateway runs Claude Code as well; another agent is untouched', () => {
  const f = fixture({ studio: true, user: 'studio', gatewayModels: WITH_CLAUDE });
  const studio = json(f.sandbox.convertigoClaudeRoute({ userId: 'studio', provider: 'convertigo', model: 'claude-sonnet-5-5' }));
  assert.deepEqual([studio.provider, studio.model], ['claude', 'anthropic/claude-sonnet-5-5']);
  assert.equal(studio.noCodeServerValues, undefined);
  assert.equal(json(f.sandbox.convertigoClaudeRoute({ provider: 'claude', model: 'sonnet' })).model, 'sonnet', 'Claude Code on its own sign-in');
  assert.equal(json(f.sandbox.convertigoClaudeRoute({ provider: 'vibe', model: 'claude-sonnet-5-5' })).provider, 'vibe');
  assert.equal(json(f.sandbox.convertigoClaudeRoute({ provider: 'convertigo', model: 'glm-5-3' })).provider, 'convertigo');
});

test('the Bridge is told to confine Claude Code only when it runs the Convertigo agent of a No Code session', () => {
  const { sandbox } = fixture({ symbols: SERVER, gatewayModels: WITH_CLAUDE });
  const flag = (sequence, payload, options) => { const p = Object.assign({}, payload); sandbox.attachConvertigoAgent(p, options, sequence); return p.convertigoAgent; };
  const nocode = { skillProfile: 'nocode', provider: 'claude', model: 'anthropic/claude-sonnet-5-5' };
  assert.equal(flag('agent_claude_start', { model: 'anthropic/claude-sonnet-5-5' }, nocode), 'true');
  assert.equal(flag('agent_claude_start', {}, nocode), 'true', 'from the state when the payload has no model');
  assert.equal(flag('agent_claude_start', { model: 'anthropic/claude-sonnet-5-5' }, { skillProfile: 'generalist' }), undefined, 'the Studio keeps its tools');
  assert.equal(flag('agent_claude_start', { model: 'sonnet' }, { skillProfile: 'nocode' }), undefined, 'Claude Code chosen by the administrators, on its own sign-in');
  assert.equal(flag('agent_claude_start', { model: 'mistral/mistral-large-4' }, { skillProfile: 'nocode' }), undefined, 'not a Claude model');
  assert.equal(flag('agent_vibe_start', { model: 'anthropic/claude-sonnet-5-5', convertigoAgent: 'true' }, nocode), undefined, 'never taken from the request');
  assert.equal(flag('agent_claude_prompt', { model: 'anthropic/claude-sonnet-5-5' }, nocode), undefined, 'the start only');
});

test('a conversation of one harness is not continued on a model of the other: it says so', () => {
  const files = new Map();
  const alice = fixture({ symbols: SERVER, files, gatewayModels: WITH_CLAUDE, bridgeLevels: LEVELS });
  const vibeState = { threadid: 't1', provider: 'convertigo', model: 'mistral-large-4' };
  const claudeState = { threadid: 't2', provider: 'claude', model: 'anthropic/claude-sonnet-5-5' };
  // still on Mistral: both continue on their own harness
  assert.equal(alice.sandbox.noCodeAgentChanged(route(alice), vibeState), null);
  chooseModel(alice, 'claude-sonnet-5-5');
  const onClaude = route(alice);
  assert.equal(alice.sandbox.noCodeAgentChanged(onClaude, claudeState), null);
  assert.equal(json(alice.sandbox.noCodeAgentChanged(onClaude, vibeState)).error.code, 'model_harness_changed');
  chooseModel(alice, '');
  assert.equal(json(alice.sandbox.noCodeAgentChanged(route(alice), claudeState)).error.code, 'model_harness_changed');
  // the administrators changed the agent: as before
  assert.equal(json(alice.sandbox.noCodeAgentChanged(route(alice), { threadid: 't3', provider: 'codex', model: 'gpt' })).error.code, 'agent_changed');
});

test('the route runs inside withNoCodeServerSettings for a turn, never for the settings read; the flag with the gateway handle', () => {
  const source = read('js/agent_bridge_client.js');
  assert.match(source, /if \(server === null\) \{\n[^\n]*\n\s+return forSettings === true \? options : convertigoClaudeRoute\(options\);/);
  assert.match(source, /options\.noCodeServerValues = \{ provider: server\.provider, model: model, reasoning: reasoning \};\n[^\n]*\n\s+return forSettings === true \? options : convertigoClaudeRoute\(options\);/);
  assert.match(source, /function attachGatewayKeyHandle\(payload, options, sequence\) \{\n[^\n]*\n\s+attachConvertigoAgent\(payload, options, sequence\);/);
  // the settings read of a No Code user keeps the Convertigo agent and its model alias
  const files = new Map();
  const f = fixture({ symbols: { 'assistant.nocode.provider': 'convertigo', 'assistant.nocode.model': 'claude-sonnet-5-5' }, gatewayModels: WITH_CLAUDE, files });
  const read1 = json(f.sandbox.withNoCodeServerSettings({ userId: 'alice@example.com' }, true));
  assert.deepEqual([read1.provider, read1.model], ['convertigo', 'claude-sonnet-5-5']);
  const turn = json(f.sandbox.withNoCodeServerSettings({ userId: 'alice@example.com' }));
  assert.deepEqual([turn.provider, turn.model], ['claude', 'anthropic/claude-sonnet-5-5']);
});
