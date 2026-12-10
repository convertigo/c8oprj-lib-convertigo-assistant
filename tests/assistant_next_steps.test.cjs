// The agent's offers at the end of a turn ("Prochaines étapes", 10/12, source (b) of the mockup
// https://claude.ai/artifact/9RVBdsv4eBMFpXSCT5k1ms): the agent calls the MCP tool next-steps (lib_ConvertigoMCP
// js/next_steps.js) with 1 to 3 steps {label, prompt, kind, target}; the Assistant reads them from the events of the call
// (Vibe, Codex and Claude Code each carry them their way), keeps them on the turn (AIData.nextSteps, runs/<runid>.ndjson)
// and the page shows them as chips "Proposé par Tigo" under the last answer, merged with the suggestions of the state of
// the No Code application on another target, three at most. A click puts the prompt in the input bar and never sends it;
// the next message removes them.
// node --test tests/assistant_next_steps.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, backendParts } = require('./helpers/assistant-source.cjs');

const plain = value => JSON.parse(JSON.stringify(value));
const pageYaml = read('_c8oProject/mobilePages/Page.yaml');
const client = read('js/agent_bridge_client.js');

const STEPS = [
  { label: 'Supprimer les données d’exemple', prompt: 'Supprime les lignes d’exemple de la table Migrations.', kind: 'prompt', target: 'sample-data' },
  { label: 'Ajouter une page de détail', prompt: 'Ajoute une page de détail qui s’ouvre au clic sur une migration.', kind: 'prompt', target: 'page:Détail' },
  { label: 'Publier pour mon équipe', prompt: 'Valide l’application puis publie-la pour mon équipe.', kind: 'prompt', target: 'publish' }
];
// The answer of next-steps (lib_ConvertigoMCP js/next_steps.js run)
const ANSWER = { status: 'ok', steps: STEPS, shown: true, next: 'The Tigo panel shows these steps as buttons under your final answer. Call no other tool: write your final answer now.' };

// ---- server: the steps read from the events of the call ----------------------------------------------------------------

function server() {
  const files = new Map();
  class File {
    constructor(path) { this.path = String(path); }
    exists() { return files.has(this.path); }
  }
  const context = {
    File,
    trim: value => String(value ?? '').trim(),
    isOpaqueCallId: value => /^call_[A-Za-z0-9_-]+$/.test(String(value ?? '').trim()),
    readTextFile: file => files.get(file.path) || '',
    runDetailsFile: (state, runid) => new File('runs/' + (runid || state.runid) + '.ndjson'),
    appendRunDetail: (state, value) => {
      const path = 'runs/' + state.runid + '.ndjson';
      files.set(path, (files.get(path) || '') + JSON.stringify(value) + '\n');
    },
    unverifiedChangesOf: () => null,
    maskRecordedEvents: () => {},
    panelPlan: (holder, plan) => plan,
    answerLooksIncomplete: () => false,
    incompleteFinalAnswer: () => '',
    rememberSecretValues: () => {},
    userAsksForCredentials: () => false,
    maskSecretText: (holder, text) => text,
    transcriptTime: () => '10:00',
    providerLabel: provider => provider,
    intValue: (value, fallback) => fallback
  };
  vm.runInNewContext(backendParts(['isNextStepsTool', 'nextStepText', 'nextStepKey', 'nextStepField', 'normalizeNextSteps', 'nextStepsArguments',
    'jsonObjectEnd', 'nextStepsOfCutAnswer', 'nextStepsAnswer', 'rememberNextSteps', 'turnNextSteps', 'toolCallId', 'toolNameFromData',
    'eventToolTitle', 'eventToolStatus', 'isSuccessfulToolStatus', 'readRunDetails', 'transcriptMessages'],
  ['NEXT_STEPS_MAX', 'NEXT_STEP_LABEL_MAX', 'NEXT_STEP_PROMPT_MAX', 'NEXT_STEP_TARGET_MAX', 'NEXT_STEP_UI_TARGETS', 'RUN_DETAIL_MAX_EVENTS']), context);
  return { context, files };
}

// What appendToolEvent hands it: the event, its data, its type and the preview of its result.
function feed(context, state, type, data) {
  context.rememberNextSteps(state, { type }, data, type, '');
}

test('next-steps as each runtime names it, and no other tool', () => {
  const { context } = server();
  for (const name of ['mcp_Convertigo.next_steps', 'Convertigo_next-steps', 'mcp__convertigo__next-steps', 'convertigo.next-steps', 'next-steps', 'Convertigo.next_steps']) {
    assert.equal(context.isNextStepsTool(name), true, name);
  }
  for (const name of ['mcp_Convertigo.nocode_form_get', 'next-steps-old', 'steps', 'run_typescript', '']) {
    assert.equal(context.isNextStepsTool(name), false, name);
  }
});

test('Vibe from run_typescript: the arguments at the start, the answer of the MCP once completed', () => {
  const { context, files } = server();
  const state = { runid: 'run-1', provider: 'vibe' };
  const update = { sessionUpdate: 'tool_call', toolCallId: 'effect-1', title: 'mcp_Convertigo.next_steps', status: 'in_progress', kind: 'other', rawInput: { steps: STEPS } };
  feed(context, state, 'tool/start', { sessionId: 's', toolCallId: 'effect-1', title: update.title, status: 'in_progress', update });
  assert.equal(state.nextSteps, undefined, 'nothing before the call answers');
  assert.equal(state.nextStepsPending.steps.length, 3);
  // Vibe's MCPToolResult envelope ({ok, server, tool, text, structured}) in rawOutput
  feed(context, state, 'tool/update', { toolCallId: 'effect-1', title: update.title, status: 'completed',
    update: { sessionUpdate: 'tool_call_update', toolCallId: 'effect-1', status: 'completed', rawOutput: { ok: true, server: 'http://localhost/convertigo/api/mcp', tool: 'next-steps', text: null, structured: ANSWER } } });
  assert.deepEqual(plain(context.turnNextSteps(state)), STEPS);
  assert.equal(state.nextStepsPending, null);
  assert.deepEqual(plain(JSON.parse(files.get('runs/run-1.ndjson'))), { kind: 'nextSteps', steps: STEPS });
});

test('Vibe calling the tool directly: the answer in the content blocks of the ACP update', () => {
  const { context } = server();
  const state = { runid: 'run-1', provider: 'vibe' };
  feed(context, state, 'tool/update', { toolCallId: 'call-2', title: 'Convertigo_next-steps', status: 'completed',
    update: { sessionUpdate: 'tool_call_update', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: JSON.stringify(ANSWER, null, 2) } }] } });
  assert.deepEqual(plain(context.turnNextSteps(state)).map(step => step.label), STEPS.map(step => step.label));
  // rawOutput as a success with its text and structured_content (run logs of 10/11)
  const other = { runid: 'run-1' };
  feed(context, other, 'tool/update', { toolCallId: 'effect-3', title: 'mcp_Convertigo.next_steps', status: 'completed',
    update: { rawOutput: { type: 'success', content: [{ type: 'text', text: JSON.stringify(ANSWER) }], structured_content: ANSWER } } });
  assert.equal(context.turnNextSteps(other).length, 3);
});

test('Codex: the item of the call carries the arguments and the result', () => {
  const { context } = server();
  const state = { runid: 'run-1', provider: 'codex' };
  const item = { type: 'mcpToolCall', id: 'item-7', server: 'convertigo', tool: 'next-steps', status: 'inProgress', arguments: { steps: STEPS } };
  feed(context, state, 'tool/start', { title: 'convertigo.next-steps', toolName: 'next-steps', status: 'in_progress', callId: 'item-7', item, provider: 'codex' });
  feed(context, state, 'tool/update', { title: 'convertigo.next-steps', toolName: 'next-steps', status: 'completed', callId: 'item-7', provider: 'codex',
    item: Object.assign({}, item, { status: 'completed', result: { content: [{ type: 'text', text: JSON.stringify(ANSWER) }], structuredContent: ANSWER } }) });
  assert.deepEqual(plain(context.turnNextSteps(state)), STEPS);
  // a result without the answer (an older runtime): the arguments of the call, cleaned by the same rules
  const older = { runid: 'run-1' };
  feed(context, older, 'tool/update', { toolName: 'next-steps', status: 'completed', callId: 'item-8', provider: 'codex',
    item: { type: 'mcpToolCall', id: 'item-8', server: 'convertigo', tool: 'next-steps', arguments: JSON.stringify({ steps: STEPS.concat([{ label: 'Un quatrième', prompt: 'x' }]) }), result: { content: [] } } });
  assert.equal(context.turnNextSteps(older).length, 3, 'three at most');
});

test('Claude Code: the answer only, as text cut at 1,800 characters; the steps written whole are kept', () => {
  const { context } = server();
  const state = { runid: 'run-1', provider: 'claude' };
  feed(context, state, 'tool/start', { title: 'next-steps', toolName: 'mcp__convertigo__next-steps', status: 'running', callId: 'toolu_1', detail: '', provider: 'claude' });
  const whole = JSON.stringify(ANSWER, null, 2).replace(/\s+/g, ' ');
  feed(context, state, 'tool/update', { title: 'next-steps', toolName: 'mcp__convertigo__next-steps', status: 'completed', callId: 'toolu_1', detail: whole, provider: 'claude' });
  assert.deepEqual(plain(context.turnNextSteps(state)), STEPS);
  // the Agent Bridge cuts a longer result (claudePreview): 1,797 characters and "..."
  const long = { status: 'ok', steps: STEPS.map(step => Object.assign({}, step, { prompt: step.prompt + ' ' + 'détail '.repeat(75) })) };
  const text = JSON.stringify(long);
  assert.ok(text.length > 1800);
  const cut = text.substring(0, 1797) + '...';
  const later = { runid: 'run-1' };
  feed(context, later, 'tool/update', { toolName: 'mcp__convertigo__next-steps', status: 'completed', callId: 'toolu_2', detail: cut, provider: 'claude' });
  const kept = plain(context.turnNextSteps(later));
  assert.ok(kept.length >= 1 && kept.length < 3, String(kept.length));
  assert.deepEqual(kept.map(step => step.label), STEPS.slice(0, kept.length).map(step => step.label));
});

test('a failed call, an answer with no step or another tool shows nothing; a later call replaces an earlier one', () => {
  const { context } = server();
  const state = { runid: 'run-1', provider: 'vibe' };
  feed(context, state, 'tool/start', { toolCallId: 'e1', title: 'mcp_Convertigo.next_steps', status: 'in_progress', update: { rawInput: { steps: STEPS } } });
  feed(context, state, 'tool/update', { toolCallId: 'e1', title: 'mcp_Convertigo.next_steps', status: 'failed', update: { rawOutput: { error: { code: 'x' } } } });
  assert.equal(state.nextSteps, undefined);
  assert.equal(state.nextStepsPending, null);
  feed(context, state, 'tool/update', { toolCallId: 'e2', title: 'mcp_Convertigo.next_steps', status: 'completed',
    update: { rawInput: { steps: STEPS }, rawOutput: { structured: { status: 'error', steps: [], error: { code: 'no_steps', message: 'No step' } } } } });
  assert.equal(state.nextSteps, undefined, 'the MCP kept no step: the arguments do not stand in');
  feed(context, state, 'tool/update', { toolCallId: 'e3', title: 'mcp_Convertigo.nocode_form_get', status: 'completed', update: { rawOutput: { structured: ANSWER } } });
  assert.equal(state.nextSteps, undefined, 'only next-steps');
  feed(context, state, 'tool/update', { toolCallId: 'e4', title: 'mcp_Convertigo.next_steps', status: 'completed', update: { rawOutput: { structured: ANSWER } } });
  feed(context, state, 'tool/update', { toolCallId: 'e5', title: 'mcp_Convertigo.next_steps', status: 'completed', update: { rawOutput: { structured: { status: 'ok', steps: [STEPS[2]] } } } });
  assert.deepEqual(plain(context.turnNextSteps(state)).map(step => step.label), ['Publier pour mon équipe']);
});

test('the steps are cleaned as the MCP does: three, a line, no duplicate, a ui-action for a known screen only', () => {
  const { context } = server();
  const steps = plain(context.normalizeNextSteps({ steps: [
    { title: '  Voir le QR code\n', message: 'Cliquez sur Voir QR.', type: 'ui_action', screen: 'QR' },
    { label: 'Ouvrir les réglages', prompt: 'Ouvrez Réglages.', kind: 'ui-action', target: 'settings' },
    { label: 'voir le qr code.', prompt: 'doublon' },
    { label: 'Publier', prompt: 'Publie-la.', target: 'publish' },
    { label: 'Mettre en ligne', prompt: 'Mets-la en ligne.', target: 'Publish' },
    { label: 'Ajouter un champ justificatif obligatoire au formulaire de saisie des migrations', prompt: '' },
    { label: 'Quatrième', prompt: 'x' }
  ] }));
  assert.deepEqual(steps, [
    { label: 'Voir le QR code', prompt: 'Cliquez sur Voir QR.', kind: 'ui-action', target: 'qr' },
    { label: 'Publier', prompt: 'Publie-la.', kind: 'prompt', target: 'publish' },
    { label: 'Ajouter un champ justificatif obligatoire au formulaire de…', prompt: 'Ajouter un champ justificatif obligatoire au formulaire de…', kind: 'prompt' }
  ]);
});

test('the turn keeps them: for its answer, in its history for a reopened conversation; a message drops them', () => {
  const { context, files } = server();
  const state = { runid: 'run-1', provider: 'vibe', status: 'completed', conversationFile: 'conversation.json' };
  feed(context, state, 'tool/update', { toolCallId: 'e1', title: 'mcp_Convertigo.next_steps', status: 'completed', update: { rawOutput: { structured: ANSWER } } });
  assert.equal(context.turnNextSteps(state).length, 3);
  assert.equal(context.turnNextSteps(Object.assign({}, state, { runid: 'run-2' })), null, 'never under the answer of another turn');
  // the history of the run gives them back to its answer
  const details = context.readRunDetails(state, 'run-1');
  assert.deepEqual(plain(details.nextSteps), STEPS);
  assert.ok(files.has('runs/run-1.ndjson'));
  assert.match(client, /if \(details && details\.nextSteps\) \{\n\s+message\.nextSteps = details\.nextSteps;/, 'transcriptMessages puts them on the answer');
  assert.match(client, /messages: responseMessages\(state\),\n\s+\/\/ The agent's offers at the end of the turn \(MCP next-steps\): the chips under the answer\.\n\s+nextSteps: turnNextSteps\(state\),/,
    'the answer the page reads at the end of the turn carries them (AIData.nextSteps)');
  assert.match(client, /state\.unverifiedChanges = null;\n\s+state\.nextSteps = null;\n\s+state\.nextStepsPending = null;/, 'a message drops them');
  assert.match(client, /markSuccessfulNoCodeFormMutation\(state, event, data, type\);\n\s+rememberNextSteps\(state, event, data, type, preview\);/, 'every tool event is read');
  assert.match(client, /if \(isNextStepsTool\(text\)\) \{\n\s+return t\.nextSteps;/, 'the work log names the call');
});

// ---- page: the chips under the last answer -----------------------------------------------------------------------------

function subject(source, names, sandbox = {}) {
  const ast = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const members = ast.statements.find(ts.isClassDeclaration).members.filter(m => m.name && names.includes(m.name.getText(ast)));
  assert.deepEqual(members.map(m => m.name.getText(ast)).sort(), [...names].sort());
  vm.runInNewContext(ts.transpileModule('class Subject { ' + members.map(m => m.getText(ast)).join('\n') + ' }; this.Subject = Subject;',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  return new sandbox.Subject();
}

const FORM = { id: 'f1', name: 'Suivi des migrations', elementCount: 12, tableCount: 1, publication: { status: 'never' } };

function chipsPage({ nocode = true, form = FORM, steps = STEPS, processing = false, draft = '' } = {}) {
  const p = subject(pageClass(), ['getNoCodeStateSuggestions', 'noCodeStateText', 'getTigoFavoriteSuggestions', 'lastAgentMessageItem',
    'nextStepKey', 'nextStepShown', 'nextStepChips', 'nextStepIcon', 'useNextStep']);
  p.isEmbeddedNoCodeAgent = () => nocode;
  p.agentUiLanguage = () => 'fr';
  p.translate = { currentLang: 'fr' };
  const answer = { type: 'assistant', msg: 'L’application est prête.', id: 'run-1', writing: false, nextSteps: steps };
  p.local = {
    NoCodeContextCatalog: { selectedForm: form },
    NoCodeSelectedFormId: form ? form.id : '',
    ResourceCatalog: { favorites: [], items: [] },
    IsProcessing: processing,
    Messages: [{ type: 'user', msg: 'Crée une application de suivi des migrations' }, answer]
  };
  p.getDefaultFooterSuggestions = () => [];
  p.inserted = [];
  p.ticks = 0;
  p.setSuggestion = text => { p.inserted.push(text); p.local.Question = text; };
  p.tick = () => { p.ticks++; };
  p.chatfooter = { getQuestionText: () => p.local.Question || draft, submitQuestionFromUI: () => { throw new Error('a chip never sends'); } };
  return { p, answer };
}

const labels = list => plain(list).map(chip => chip.label);

test('the agent\'s steps first, then the suggestions of the app on another target, three at most', () => {
  // the rules offer: publish (never published), check (validate); the agent already offers publish
  const { p, answer } = chipsPage({ steps: [STEPS[0], STEPS[2]] });
  assert.deepEqual(labels(p.getNoCodeStateSuggestions()), ['Publier l’application', 'Vérifier l’application']);
  const chips = p.nextStepChips(answer);
  assert.deepEqual(labels(chips), ['Supprimer les données d’exemple', 'Publier pour mon équipe', 'Vérifier l’application']);
  assert.deepEqual(plain(chips).map(chip => chip.source), ['agent', 'agent', 'rules']);
  assert.equal(chips[2].prompt, 'Valide l’application « Suivi des migrations » et capture son aperçu sur mobile, puis dis-moi ce qui ne va pas, sans rien modifier.');
  assert.equal(chips[2].why, 'Validation et aperçu, sans modification');
  assert.deepEqual(plain(chips).map(chip => chip.icon), ['trash-outline', 'globe-outline', 'checkmark-done-outline']);
  assert.equal(p.nextStepChips(answer), chips, 'the same array while nothing changed');
  // the footer leaves out what the chips show, and what has their target
  assert.deepEqual(labels(p.getTigoFavoriteSuggestions()), []);
  // three agent steps leave no room for the rules, which stay in the footer
  const full = chipsPage();
  assert.deepEqual(labels(full.p.nextStepChips(full.answer)), STEPS.map(step => step.label));
  assert.deepEqual(labels(full.p.getTigoFavoriteSuggestions()), ['Vérifier l’application'], 'publish has the target of an agent step');
});

test('only under the last answer, between turns, and only when the agent offered steps', () => {
  const { p, answer } = chipsPage();
  assert.equal(p.nextStepChips(p.local.Messages[0]).length, 0, 'not under a message of the user');
  p.local.IsProcessing = true;
  assert.equal(p.nextStepChips(answer).length, 0, 'not while a turn runs');
  p.local.IsProcessing = false;
  p.local.Messages.push({ type: 'user', msg: 'Supprime les lignes d’exemple de la table Migrations.' });
  assert.equal(p.nextStepChips(answer).length, 0, 'the next message removes them');
  assert.equal(p.lastAgentMessageItem().type, 'user');
  const none = chipsPage({ steps: null });
  assert.equal(none.p.nextStepChips(none.answer).length, 0, 'no step of the agent: the rules stay in the footer only');
  assert.deepEqual(labels(none.p.getTigoFavoriteSuggestions()), ['Publier l’application', 'Vérifier l’application']);
  // in the Studio (no No Code rules) the agent's steps alone
  const studio = chipsPage({ nocode: false, form: null });
  assert.deepEqual(labels(studio.p.nextStepChips(studio.answer)), STEPS.map(step => step.label));
});

test('a click puts the prompt in the input bar after the draft and never sends it; a ui-action says where to click', () => {
  const { p, answer } = chipsPage();
  const [first] = p.nextStepChips(answer);
  p.useNextStep(first, answer);
  assert.deepEqual(p.inserted, ['Supprime les lignes d’exemple de la table Migrations.']);
  p.useNextStep(first, answer);
  assert.deepEqual(p.inserted.slice(1), ['Supprime les lignes d’exemple de la table Migrations.'], 'twice the same chip: one prompt');
  const drafted = chipsPage({ draft: 'Et aussi :' });
  drafted.p.useNextStep(drafted.p.nextStepChips(drafted.answer)[1], drafted.answer);
  assert.deepEqual(drafted.p.inserted, ['Et aussi :\n\nAjoute une page de détail qui s’ouvre au clic sur une migration.']);
  const share = { label: 'Partager l’application', prompt: 'Cliquez sur Partager, en haut à droite de l’éditeur.', kind: 'ui-action', target: 'share' };
  const ui = chipsPage({ steps: [share] });
  const [chip] = ui.p.nextStepChips(ui.answer);
  assert.equal(chip.icon, 'share-social-outline');
  ui.p.useNextStep(chip, ui.answer);
  assert.equal(ui.answer.nextStepHint, share.prompt);
  assert.deepEqual(ui.p.inserted, [], 'a ui-action fills nothing');
  ui.p.useNextStep(chip, ui.answer);
  assert.equal(ui.answer.nextStepHint, '', 'a second click hides the line');
});

test('the page wires them: the answer of the turn, a reopened conversation, the template, its title and style', () => {
  assert.match(pageYaml, /target\.nextSteps = !isFailed && aiData && aiData\.nextSteps && aiData\.nextSteps\.length \? aiData\.nextSteps : null;/);
  assert.match(pageYaml, /unverified: msg\.unverified \|\| null,\n.*\n\s+nextSteps: msg\.nextSteps \|\| null\n/);
  const block = /↓NextSteps \[ngx\.components\.UICustom-\d+\]: \n {14}comment: '[^\n]+'\n {14}htmlTemplate: '([^\n]+)'\n {10}↓IsMetrics /.exec(pageYaml);
  assert.ok(block, 'after the foot of the answer, inside the message, before the metrics card');
  const template = block[1].replace(/''/g, '\'');
  for (const part of ['*ngIf="nextStepChips(item).length"', '{{agentUiText(\'nextStepsTitle\')}}', '*ngFor="let step of nextStepChips(item)"',
    '(click)="useNextStep(step, item)"', '[attr.title]="step.why || step.prompt"', '{{step.label}}', '*ngIf="item.nextStepHint"', 'role="status"']) {
    assert.ok(template.includes(part), part);
  }
  assert.doesNotMatch(template, /submit|send/i, 'nothing in it sends');
  for (const title of ['fr: { nextStepsTitle: "Proposé par Tigo",', 'en: { nextStepsTitle: "Suggested by Tigo",', 'it: { nextStepsTitle: "Proposto da Tigo",', 'es: { nextStepsTitle: "Propuesto por Tigo",']) {
    assert.ok(pageYaml.includes(title), title);
  }
  assert.match(pageYaml, /\.agent-next-steps-chips \{ display: flex; flex-wrap: wrap; gap: 6px; \}/);
  assert.match(pageYaml, /\.agent-next-step:focus-visible \{ outline: 2px solid/);
});
