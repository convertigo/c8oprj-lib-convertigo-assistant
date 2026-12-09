// The edit profile of a Studio conversation, for the A/B of the surfaces an agent changes a project with: "/profil yaml"
// (the project's YAML files, no MCP edit tool), "/profil html" (the generated NGX files, imported back), "/profil mcp"
// (the default). The page sends the asked profile with the next messages until the server has it; the server keeps it in
// the conversation record, passes it to the Bridge at each Vibe setup and start and says it in the turn's prompt. The
// Bridge and the MCP apply it (lib_ConvertigoAgentBridge tests/edit_profile.test.js, lib_ConvertigoMCP
// tests/scripts/validate_edit_profile.cjs). Without a profile nothing changes.
// node --test tests/assistant_edit_profile.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ts, read, pageClass } = require('./helpers/assistant-source.cjs');

const root = path.resolve(__dirname, '..');
const javaProxy = new Proxy(function () {}, {
  get(_target, property) { return property === Symbol.toPrimitive ? () => '' : javaProxy; },
  apply() { return javaProxy; },
  construct() { return javaProxy; }
});

function serverApi(packages) {
  const sandbox = { Packages: packages || javaProxy, context: javaProxy, request: javaProxy, log: javaProxy, C8O: {}, java: javaProxy };
  let source = fs.readFileSync(path.join(root, 'js/agent_bridge_client.js'), 'utf8');
  source = source.replace(/\}\(\)\);\s*$/, 'C8O.assistantAgentBridge._editProfileTest = { normalizeEditProfile, editProfileApplies, effectiveEditProfile, availableEditProfiles, agentStartPayload, agentSetupPayload, buildSequencePrompt, EDIT_PROFILE_PROMPT_LINES, setHtml: function (v) { htmlEditProfileCache = v; } };}());');
  vm.runInNewContext(source, sandbox, { filename: 'agent_bridge_client.js' });
  return sandbox.C8O.assistantAgentBridge._editProfileTest;
}

const api = serverApi();
const studioState = (extra) => Object.assign({ threadid: 'agent-1', handle: 'agent-1', provider: 'vibe', userId: 'studio', skillProfile: 'generalist', agentProfile: 'generalist', primaryProject: 'SalesPipeline', mcpEndpoint: 'http://localhost/convertigo/api/mcp' }, extra || {});

test('a profile is yaml or html; anything else is the default', () => {
  assert.equal(api.normalizeEditProfile('yaml'), 'yaml');
  assert.equal(api.normalizeEditProfile(' HTML '), 'html');
  for (const value of ['mcp', '', null, undefined, 'files', 'nocode']) {
    assert.equal(api.normalizeEditProfile(value), '', String(value));
  }
});

test('the profile applies to a Studio conversation run by Vibe, and by Codex or Claude for yaml (its c8o command)', () => {
  assert.equal(api.editProfileApplies(studioState(), { userId: 'studio' }), true);
  assert.equal(api.editProfileApplies(studioState({ provider: 'convertigo' }), { userId: 'studio' }), true, 'Tigo on the gateway runs Vibe');
  assert.equal(api.editProfileApplies(studioState({ provider: 'codex' }), { userId: 'studio' }), true, 'Codex, the default');
  assert.equal(api.editProfileApplies(studioState({ provider: 'codex' }), { userId: 'studio' }, 'yaml'), true);
  assert.equal(api.editProfileApplies(studioState({ provider: 'codex' }), { userId: 'studio' }, 'mcp'), true);
  assert.equal(api.editProfileApplies(studioState({ provider: 'codex' }), { userId: 'studio' }, 'html'), false, 'no html for Codex');
  assert.equal(api.editProfileApplies(studioState({ provider: 'codex', editProfile: 'html' }), { userId: 'studio' }), false);
  assert.equal(api.editProfileApplies(studioState({ provider: 'codex', userId: 'person@example.invalid', skillProfile: 'nocode', agentProfile: 'nocode' }), { userId: 'person@example.invalid' }), false);
  // Claude as Codex, but not on a model of the Convertigo gateway (its key would be in the environment of its commands)
  assert.equal(api.editProfileApplies(studioState({ provider: 'claude' }), { userId: 'studio' }), true);
  assert.equal(api.editProfileApplies(studioState({ provider: 'claude' }), { userId: 'studio' }, 'yaml'), true);
  assert.equal(api.editProfileApplies(studioState({ provider: 'claude' }), { userId: 'studio' }, 'html'), false, 'no html for Claude');
  assert.equal(api.editProfileApplies(studioState({ provider: 'claude', model: 'claude-sonnet-5-5' }), { userId: 'studio' }, 'yaml'), true);
  assert.equal(api.editProfileApplies(studioState({ provider: 'claude', model: 'mistral/mistral-large-4' }), { userId: 'studio' }, 'yaml'), false);
  assert.equal(api.editProfileApplies(studioState({ provider: 'claude' }), { userId: 'studio', model: 'zai/glm-5-3' }, 'yaml'), false);
  assert.equal(api.editProfileApplies(studioState({ userId: 'person@example.invalid', skillProfile: 'nocode', agentProfile: 'nocode' }), { userId: 'person@example.invalid' }), false);
});

test('the Vibe start passes the conversation profile to the Bridge, "" by default', () => {
  api.setHtml(true);
  const options = { userId: 'studio' };
  assert.equal(api.agentStartPayload(studioState({ editProfile: 'yaml' }), options, 'vibe', false).editProfile, 'yaml');
  assert.equal(api.agentStartPayload(studioState({ editProfile: 'html' }), options, 'vibe', false).editProfile, 'html');
  assert.equal(api.agentStartPayload(studioState(), options, 'vibe', false).editProfile, '');
  assert.equal(api.agentStartPayload(studioState({ editProfile: 'nonsense' }), options, 'vibe', false).editProfile, '');
  // an engine without the round-trip (8.4, or 8.5 without the method): html runs as the default, yaml stays
  api.setHtml(false);
  assert.deepEqual(Array.from(api.availableEditProfiles()), ['yaml']);
  assert.equal(api.agentStartPayload(studioState({ editProfile: 'html' }), options, 'vibe', false).editProfile, '');
  assert.equal(api.agentStartPayload(studioState({ editProfile: 'yaml' }), options, 'vibe', false).editProfile, 'yaml');
  assert.equal(api.effectiveEditProfile('html'), '');
  api.setHtml(true);
  assert.deepEqual(Array.from(api.availableEditProfiles()), ['yaml', 'html']);
  assert.equal(api.effectiveEditProfile('html'), 'html');
  api.setHtml(null);
});

// A Codex conversation of the yaml profile: its start and its setup pass the profile, its Codex home gets the c8o command
// (lib_ConvertigoAgentBridge tests/codex_legacy_cli.test.js); the default profile passes "".
test('the Codex start and setup pass the yaml profile, "" by default', () => {
  api.setHtml(true);
  const options = { userId: 'studio' };
  assert.equal(api.agentStartPayload(studioState({ provider: 'codex', editProfile: 'yaml' }), options, 'codex', false).editProfile, 'yaml');
  assert.equal(api.agentStartPayload(studioState({ provider: 'codex' }), options, 'codex', false).editProfile, '');
  assert.equal(api.agentSetupPayload(studioState({ provider: 'codex', editProfile: 'yaml' }), options, false).editProfile, 'yaml');
  assert.equal(api.agentSetupPayload(studioState({ provider: 'codex' }), options, false).editProfile, '');
  assert.equal(api.agentStartPayload(studioState({ provider: 'codex', editProfile: 'html' }), options, 'codex', false).editProfile, '');
  // Claude too (lib_ConvertigoAgentBridge tests/claude_legacy_cli.test.js); html is not its own
  assert.equal(api.agentStartPayload(studioState({ provider: 'claude', editProfile: 'yaml' }), options, 'claude', false).editProfile, 'yaml');
  assert.equal(api.agentStartPayload(studioState({ provider: 'claude' }), options, 'claude', false).editProfile, '');
  assert.equal(api.agentSetupPayload(studioState({ provider: 'claude', editProfile: 'yaml' }), options, false).editProfile, 'yaml');
  assert.equal(api.agentSetupPayload(studioState({ provider: 'claude' }), options, false).editProfile, '');
  assert.equal(api.agentStartPayload(studioState({ provider: 'claude', editProfile: 'html' }), options, 'claude', false).editProfile, '');
  api.setHtml(null);
});

// The setup before each message (Vibe is not resident) writes the home it resolves again, the conversation's own once
// its project's viewer runs: without the profile, the default one under the running process, its c8o removed.
test('the Vibe setup passes the conversation profile too, as the start', () => {
  api.setHtml(true);
  const options = { userId: 'studio', playwrightCdpEndpoint: 'http://127.0.0.1:41234' };
  const yaml = api.agentSetupPayload(studioState({ editProfile: 'yaml' }), options, false);
  assert.equal(yaml.vibeHomeScope, 'conversation', 'the viewer of the project gives the setup the conversation home');
  assert.equal(yaml.configure, 'true');
  assert.equal(yaml.editProfile, 'yaml');
  assert.equal(api.agentSetupPayload(studioState({ editProfile: 'html' }), options, false).editProfile, 'html');
  assert.equal(api.agentSetupPayload(studioState(), options, false).editProfile, '');
  assert.equal(api.agentSetupPayload(studioState({ editProfile: 'nonsense' }), options, false).editProfile, '');
  api.setHtml(false);
  assert.equal(api.agentSetupPayload(studioState({ editProfile: 'html' }), options, false).editProfile, '');
  assert.equal(api.agentSetupPayload(studioState({ editProfile: 'yaml' }), options, false).editProfile, 'yaml');
  api.setHtml(null);
});

test('without a Version and the method (this test engine), html is not offered', () => {
  api.setHtml(null);
  assert.deepEqual(Array.from(api.availableEditProfiles()), ['yaml']);
  const source = read('js/agent_bridge_client.js');
  assert.match(source, /versionAtLeast\(trim\(Packages\.com\.twinsoft\.convertigo\.engine\.Version\.version\), EDIT_PROFILE_HTML_MINIMUM_VERSION\)/);
  assert.match(source, /String\(methods\[i\]\.getName\(\)\) === "importIntoLoadedProject" && parameters\.length === 2/);
  assert.match(source, /requestedEditProfile === "mcp" \|\| effectiveEditProfile\(requestedEditProfile\)\.length/);
  assert.match(read('_c8oProject/sequences/AgentEditProfiles.yaml'), /result = C8O\.assistantAgentBridge\.editProfiles\(\);/);
  assert.match(read('c8oProject.yaml'), /↓AgentEditProfiles \[sequences\.GenericSequence\]: 🗏 sequences\/AgentEditProfiles\.yaml\n/);
});

test('the turn prompt says the profile; the default prompt is unchanged', () => {
  const base = { rawUserQuestion: 'x', userId: 'studio', provider: 'vibe', threadid: 'agent-1', targetProject: 'SalesPipeline' };
  const plain = api.buildSequencePrompt('Add a sequence', base);
  assert.doesNotMatch(plain, /Edit profile of this conversation/);
  assert.equal(api.buildSequencePrompt('Add a sequence', Object.assign({}, base, { editProfile: '' })), plain);
  const yaml = api.buildSequencePrompt('Add a sequence', Object.assign({}, base, { editProfile: 'yaml' }));
  assert.ok(yaml.indexOf(api.EDIT_PROFILE_PROMPT_LINES.yaml) >= 0);
  // the way to change a project is the edit profile section of the agent's home (with c8o or without it)
  assert.match(api.EDIT_PROFILE_PROMPT_LINES.yaml, /the edit profile section of your instructions says, with the `c8o` command when it has it/);
  assert.doesNotMatch(api.EDIT_PROFILE_PROMPT_LINES.yaml, /file tools|project-reload|guides\/yaml-editing/);
  assert.match(api.EDIT_PROFILE_PROMPT_LINES.html, /convertigo:\/\/guides\/html-roundtrip/);
  const html = api.buildSequencePrompt('Show the city', Object.assign({}, base, { editProfile: 'html' }));
  assert.ok(html.indexOf(api.EDIT_PROFILE_PROMPT_LINES.html) >= 0);
  assert.match(api.EDIT_PROFILE_PROMPT_LINES.html, /fromIonic:true/);
  // the prompt with a profile is the default one plus its line
  assert.equal(yaml.replace('\n' + api.EDIT_PROFILE_PROMPT_LINES.yaml, ''), plain);
  // Codex in yaml: no Convertigo MCP route (the c8o command replaces them), the Playwright proof routes stay
  const codexBase = Object.assign({}, base, { provider: 'codex' });
  const codexPlain = api.buildSequencePrompt('Add a sequence', codexBase);
  const codexYaml = api.buildSequencePrompt('Add a sequence', Object.assign({}, codexBase, { editProfile: 'yaml' }));
  assert.match(codexPlain, /tools\.mcp__convertigo__databaseobject_tree_get/);
  assert.doesNotMatch(codexYaml, /tools\.mcp__convertigo__|marketplace_import|mobile_builder_open/);
  assert.match(codexYaml, /tools\.mcp__playwright__browser_tabs/);
  assert.ok(codexYaml.indexOf(api.EDIT_PROFILE_PROMPT_LINES.yaml) >= 0);
  // Claude in yaml: no Convertigo MCP route either, the Playwright proof routes stay
  const claudeBase = Object.assign({}, base, { provider: 'claude' });
  const claudePlain = api.buildSequencePrompt('Add a sequence', claudeBase);
  const claudeYaml = api.buildSequencePrompt('Add a sequence', Object.assign({}, claudeBase, { editProfile: 'yaml' }));
  assert.match(claudePlain, /mcp__convertigo__databaseobject-tree-apply/);
  assert.doesNotMatch(claudeYaml, /mcp__convertigo__/);
  assert.match(claudeYaml, /mcp__playwright__browser_tabs/);
  assert.ok(claudeYaml.indexOf(api.EDIT_PROFILE_PROMPT_LINES.yaml) >= 0);
  // never in No Code
  const noCode = api.buildSequencePrompt('x', { rawUserQuestion: 'x', userId: 'person@example.invalid', provider: 'vibe', editProfile: 'yaml' });
  assert.doesNotMatch(noCode, /Edit profile of this conversation/);
});

test('the conversation keeps its profile: state, record, public views, send and scope', () => {
  const source = read('js/agent_bridge_client.js');
  assert.match(source, /editProfile: normalizeEditProfile\(record && record\.editProfile\),/);
  assert.match(source, /state\.editProfile = normalizeEditProfile\(state\.editProfile\);/);
  assert.match(source, /editProfile: normalizeEditProfile\(record\.editProfile\),/);
  assert.equal((source.match(/editProfile: normalizeEditProfile\(state\.editProfile\),/g) || []).length, 2, 'record, public state');
  assert.match(source, /editProfile: effectiveEditProfile\(state\.editProfile\),/, 'Vibe start: the profile this engine offers');
  assert.match(source, /if \(requestedEditProfile\.length && editProfileApplies\(state, options, requestedEditProfile\)\n\s+&& \(requestedEditProfile === "mcp" \|\| effectiveEditProfile\(requestedEditProfile\)\.length\)\) \{\n\s+state\.editProfile = normalizeEditProfile\(requestedEditProfile\);/);
  assert.match(source, /"agentProfile", "skillProfile", "assistantContext", "assistantSurface", "editProfile", "model",/);
  assert.match(source, /"assistantSurface", "editProfile", "codexHomeScope",/);
});

// ---- The page ----------------------------------------------------------------------------------------------------

const METHODS = ['agentEditProfileText', 'editProfileAvailable', 'editProfileHtmlAllowed', 'agentEditProfile', 'agentEditProfileShown', 'rememberAgentEditProfile',
  'editProfileCommand', 'editProfileOptions', 'loadEditProfileOptions', 'feedbackCard', 'agentUiLanguage', 'runLocalCommand', 'localSlashCommands'];
const pageAst = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
const members = pageAst.statements[0].members.filter((m) => m.name && METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(members.map((m) => m.name.getText(pageAst)).sort(), [...METHODS].sort());
const sandbox = {};
vm.runInNewContext(ts.transpileModule('class View { ' + members.map((m) => m.getText(pageAst)).join('\n') + ' }; this.View = View;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);

// profiles: what AgentEditProfiles answers (an 8.5 engine with the round-trip by default); its calls are synchronous here
function panel({ language = 'fr', provider = 'vibe', nocode = false, profiles = ['yaml', 'html'] } = {}) {
  const view = new sandbox.View();
  view.calls = [];
  view.c8o = { callJsonObject: (name) => {
    view.calls.push(name);
    return { async: () => ({ then: (ok) => ok({ result: { status: 'ok', profiles } }) }) };
  } };
  view.global = { currentLanguage: () => language };
  view.local = { Messages: [], Conversation: 'agent-1' };
  view.tick = () => {};
  view.scrollChatBottom = () => {};
  view.getAgentProvider = () => provider;
  view.getAgentSkillProfile = () => (nocode ? 'nocode' : 'generalist');
  view.feedbackCommand = () => false;
  view.writeConfirmCommand = () => false;
  view.writeConfirmAvailable = () => false;
  view.offerWriteConfirmFor = () => {};
  view.showSessionMetrics = () => {};
  view.agentMetricsText = (key) => key;
  view.agentFeedbackText = (key) => key;
  view.agentConfirmText = (key) => key;
  return view;
}
const lastCard = (view) => view.local.Messages.filter((m) => m.type === 'feedback').at(-1);

test('/profil yaml asks the profile for the next messages, until the server has it', () => {
  const view = panel();
  assert.equal(view.agentEditProfile(), '');
  assert.equal(view.runLocalCommand('/profil yaml'), true);
  assert.equal(view.agentEditProfile(), 'yaml');
  assert.equal(lastCard(view).state, 'ready');
  assert.match(lastCard(view).message, /^YAML : l’agent modifie les fichiers YAML du projet|^YAML : l'agent modifie les fichiers YAML du projet/);
  assert.match(lastCard(view).message, /prochain message/);
  // a state of another conversation does not take it
  view.rememberAgentEditProfile({ threadid: 'agent-2', editProfile: '' });
  assert.equal(view.agentEditProfile(), 'yaml');
  // the server has it: no longer sent, shown
  view.rememberAgentEditProfile({ threadid: 'agent-1', editProfile: 'yaml' });
  assert.equal(view.agentEditProfile(), '');
  assert.equal(view.agentEditProfileShown(), 'yaml');
  view.runLocalCommand('/profil');
  assert.match(lastCard(view).message, /Profil de cette conversation : yaml\./);
  // back to the default: "mcp" is sent until the server has ""
  view.runLocalCommand('/profile mcp');
  assert.equal(view.agentEditProfile(), 'mcp');
  assert.equal(view.agentEditProfileShown(), '');
  view.rememberAgentEditProfile({ threadid: 'agent-1', editProfile: '' });
  assert.equal(view.agentEditProfile(), '');
  view.runLocalCommand('/profil html');
  assert.equal(view.agentEditProfile(), 'html');
});

test('/profil refuses an unknown profile and No Code; the "/" menu lists it where it applies', () => {
  const view = panel();
  view.runLocalCommand('/profil xml');
  assert.equal(lastCard(view).state, 'error');
  assert.equal(view.agentEditProfile(), '');
  assert.ok(view.localSlashCommands().some((c) => c.name === 'profil' && c.hint === 'yaml | html | mcp'));
  for (const other of [panel({ nocode: true })]) {
    other.runLocalCommand('/profil yaml');
    assert.equal(lastCard(other).state, 'error');
    assert.equal(other.agentEditProfile(), '');
    assert.ok(!other.localSlashCommands().some((c) => c.name === 'profil'));
  }
  const english = panel({ language: 'en' });
  english.runLocalCommand('/profile html');
  assert.match(lastCard(english).message, /^HTML: the agent edits the generated files/);
  // Codex: /profil yaml (its c8o command)
  const codex = panel({ provider: 'codex' });
  codex.runLocalCommand('/profil yaml');
  assert.equal(lastCard(codex).state, 'ready');
  assert.equal(codex.agentEditProfile(), 'yaml');
  assert.ok(codex.localSlashCommands().some((c) => c.name === 'profil' && c.hint === 'yaml | mcp'), 'no html for Codex');
  // Claude: /profil yaml too (its c8o command), no html
  const claude = panel({ provider: 'claude' });
  claude.runLocalCommand('/profil yaml');
  assert.equal(lastCard(claude).state, 'ready');
  assert.equal(claude.agentEditProfile(), 'yaml');
  assert.ok(claude.localSlashCommands().some((c) => c.name === 'profil' && c.hint === 'yaml | mcp'), 'no html for Claude');
  claude.local.AgentEditProfiles = ['yaml', 'html'];
  claude.runLocalCommand('/profil html');
  assert.equal(lastCard(claude).state, 'error');
  assert.equal(claude.agentEditProfile(), 'yaml');
  // html, even where the engine offers it: refused, the asked profile stays
  codex.local.AgentEditProfiles = ['yaml', 'html'];
  codex.runLocalCommand('/profil html');
  assert.equal(lastCard(codex).state, 'error');
  assert.equal(codex.agentEditProfile(), 'yaml');
  // html asked under Vibe, then the conversation runs on Codex: not sent
  const switched = panel();
  switched.runLocalCommand('/profil html');
  assert.equal(switched.agentEditProfile(), 'html');
  switched.getAgentProvider = () => 'codex';
  assert.equal(switched.agentEditProfile(), '');
  // a message for the agent is not a command
  assert.equal(panel().runLocalCommand('profil yaml please'), false);
});

test('the template sends the asked profile and the reopened conversation shows its own', () => {
  const page = read('_c8oProject/mobilePages/Page.yaml');
  assert.match(page, /↓editProfile \[ngx\.components\.UIControlVariable-\d+\]: \n\s+varValue: \n[\s\S]{0,300}MobileSmartSourceType: 'script:this\.agentEditProfile \? this\.agentEditProfile\(\) : '''''/);
  assert.match(page, /this\.local\.AgentSandbox = state\.sandbox \? \{ threadid: state\.threadid, sandbox: state\.sandbox \} : null;\n\s+if \(this\.rememberAgentEditProfile\) \{\n\s+this\.rememberAgentEditProfile\(state\);/);
  assert.match(page, /page\.rememberAgentEditProfile\(state\);/);
});

test('/profil html where the engine does not offer it (8.4, or 8.5 without the method): refused, menu without html', () => {
  const view = panel({ profiles: ['yaml'] });
  assert.ok(view.localSlashCommands().some((c) => c.name === 'profil' && c.hint === 'yaml | mcp'));
  assert.deepEqual(view.calls, ['lib_ConvertigoAssistant.AgentEditProfiles'], 'read once, for the menu');
  view.runLocalCommand('/profil html');
  assert.equal(lastCard(view).state, 'error');
  assert.match(lastCard(view).message, /Studio 8\.5/);
  assert.equal(view.agentEditProfile(), '');
  view.runLocalCommand('/profil yaml');
  assert.equal(view.agentEditProfile(), 'yaml');
  assert.equal(view.calls.length, 1);
  // html asked before the menu was read: the panel reads the profiles, then answers
  const fresh = panel({ profiles: ['yaml'] });
  fresh.runLocalCommand('/profil html');
  assert.equal(lastCard(fresh).state, 'error');
  assert.equal(fresh.agentEditProfile(), '');
  const offered = panel();
  offered.runLocalCommand('/profil html');
  assert.equal(lastCard(offered).state, 'ready');
  assert.equal(offered.agentEditProfile(), 'html');
  assert.ok(offered.localSlashCommands().some((c) => c.name === 'profil' && c.hint === 'yaml | html | mcp'));
});

test('with -Dconvertigo.agent.legacyCli=false a Codex or Claude conversation stays in the default profile; Vibe keeps it', () => {
  const switchOff = new Proxy(function () {}, {
    get(_target, property) {
      if (property === 'getProperty') return (name) => (name === 'convertigo.agent.legacyCli' ? 'false' : null);
      return property === Symbol.toPrimitive ? () => '' : switchOff;
    },
    apply() { return switchOff; },
    construct() { return switchOff; }
  });
  const off = serverApi(switchOff);
  assert.equal(off.editProfileApplies(studioState({ provider: 'codex' }), { userId: 'studio' }, 'yaml'), false);
  assert.equal(off.editProfileApplies(studioState({ provider: 'codex', editProfile: 'yaml' }), { userId: 'studio' }), false);
  assert.equal(off.editProfileApplies(studioState({ provider: 'claude', editProfile: 'yaml' }), { userId: 'studio' }), false);
  assert.equal(off.editProfileApplies(studioState(), { userId: 'studio' }, 'yaml'), true, 'Vibe keeps its yaml profile without c8o');
  assert.equal(api.editProfileApplies(studioState({ provider: 'codex' }), { userId: 'studio' }, 'yaml'), true, 'switch on');
});
