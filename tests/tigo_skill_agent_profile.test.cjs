// Backend-only checks of the agent profile a Tigo skill asks for; no HTTP requests, runtime files or agent processes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { backendParts } = require('./helpers/assistant-source.cjs');
const snippets = backendParts(['applySkillAgentProfile', 'normalizeSkillProfile', 'assistantProfileDescriptor'], ['ASSISTANT_PROFILE_BOOTSTRAP']);
function fixture(asked, flow = true) {
  const calls = [];
  const context = {
    trim: value => String(value ?? '').trim(),
    flowCapabilityAvailable: () => flow,
    defaultMcpEndpoint: options => '/mcp/' + context.normalizeSkillProfile(options),
    C8O: { tigoResources: { agentProfile: state => { calls.push(state); return asked; } } }
  };
  vm.runInNewContext(snippets, context);
  return { context, calls };
}
test('a skill on for a new Studio conversation puts it in the profile it asks for', () => {
  const { context, calls } = fixture('flow');
  const options = { userId: 'studio', agentProfile: 'generalist', skillProfile: 'generalist', agentCapabilityProfile: { id: 'generalist' }, mcpEndpoint: '/mcp/generalist' };
  context.applySkillAgentProfile(options, '', '', 'Demo');
  assert.equal(options.agentProfile, 'flow');
  assert.equal(options.skillProfile, 'flow');
  assert.equal('agentCapabilityProfile' in options, false, 'the settings profile no longer decides');
  assert.equal(options.mcpEndpoint, '', 'the default endpoint follows the new profile');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ threadid: '', projectId: 'Demo', userId: 'studio' }]);
});
test('an explicit request, a No Code user, a missing Flow or no such skill keep the profile unchanged', () => {
  for (const [asked, flow, requested, userId] of [['flow', true, 'generalist', 'studio'], ['flow', true, '', 'user@example.com'],
    ['flow', false, '', 'studio'], ['', true, '', 'studio'], ['nocode', true, '', 'studio']]) {
    const { context } = fixture(asked, flow);
    const options = { userId, agentProfile: 'generalist', skillProfile: 'generalist', mcpEndpoint: '/custom' };
    context.applySkillAgentProfile(options, requested, 'c1', '');
    assert.equal(options.agentProfile, 'generalist', JSON.stringify([asked, flow, requested, userId]));
    assert.equal(options.mcpEndpoint, '/custom');
  }
});
test('both ways a conversation starts read the skills before creating its state', () => {
  const source = fs.readFileSync(path.join(__dirname, '../js/agent_bridge_client.js'), 'utf8');
  const starts = source.match(/applySkillAgentProfile\([^;]*;\s*state = createState\(options\);/g) || [];
  assert.equal(starts.length, 2);
  assert.match(source, /var requestedProfile = trim\(options\.agentProfile \|\| options\.skillProfile \|\| options\.assistantContext\);[\s\S]*?applyAgentSettingsDefaults\(options, previewSettings/);
});
