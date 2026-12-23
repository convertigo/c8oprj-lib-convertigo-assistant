// The Agent Bridge's guard against a tool failing the same way again and again (bridge-contract.md, tool_loop_noted and
// tool_loop_stopped): the panel says it in the user's language, and a turn the guard stopped is a stopped turn, never
// "the task is complete" followed by the Bridge's English lines.
// node --test tests/assistant_tool_loop.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { backendParts } = require('./helpers/assistant-source.cjs');

const LOOP_FUNCTIONS = ['rememberBridgeWarning', 'toolLoopTexts', 'toolLoopCallTool', 'toolLoopToolName', 'toolLoopFill', 'toolLoopStopped', 'toolLoopProgressText', 'endTurnOnToolLoop'];
const LOOP_CONSTANTS = ['TOOL_LOOP_TEXTS', 'TOOL_LOOP_ERROR_MAX'];

const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const ERROR = 'Error: target: Database object not found: Demo.pg:Home.Content.S0. QName shape: <Project>.pg:<page>';

// The Bridge's events of a turn whose agent called tree-apply with the same failure: noted at the 4th, stopped at the 5th,
// then the runtime ends the turn (turn/end, or an error for the interrupted prompt).
function loopEvents(end, options = {}) {
  const warning = (reason, count) => ({ type: 'warning', data: { phase: 'turn/loop', reason, tool: 'mcp__convertigo__databaseobject-tree-apply', count, error: ERROR,
    message: 'The agent got the same failure from `mcp__convertigo__databaseobject-tree-apply` ' + count + ' times.' } });
  const progress = (code, count) => ({ type: 'progress/message', data: { code, text: 'Agent Bridge: `mcp__convertigo__databaseobject-tree-apply` failed ' + count + ' times in this turn with the same error; the turn was stopped.' } });
  const events = [
    warning('tool_loop_noted', 4), progress('tool_loop_noted', 4),
    { type: 'turn/interrupt_requested', data: { reason: 'tool_loop' } }
  ];
  if (options.stopped !== false) {
    events.push(warning('tool_loop_stopped', 5), progress('tool_loop_stopped', 5));
  }
  events.push(end);
  return events.map((event, index) => ({ seq: index + 1, ...event }));
}

function readTurn(events, language = 'fr') {
  let store = { threadid: 'agent-demo', runid: 'run-1', status: 'in_progress', provider: 'codex', model: 'demo', language,
    // what the agent wrote before the stop
    answer: 'I will try the page again.', progressLog: '',
    progressEvents: [], warnings: [], toolCalls: {}, cursor: 0, userKey: 'studio' };
  const progress = [];
  const transcript = [];
  const runtimeErrors = [];
  const noop = () => {};
  const sandbox = {
    C8O: {}, include: noop, Engine: { isStudioMode: () => true },
    bridgeCallerRefusal: () => null, withCallerUserId: o => o || {}, normalizeThreadId: v => String(v || ''), trim: v => String(v == null ? '' : v).trim(),
    readState: () => clone(store), recoverState: () => { throw new Error('unexpected recoverState'); }, ensureState: v => v,
    isResidentProvider: () => false, keepUserGatewayKeyAlive: noop, intValue: (v, d) => d, DEFAULT_EVENT_WAIT_MS: 10000,
    bridgeCall: () => ({ ok: true, status: 'ok', events: clone(events), nextCursor: events.length, state: { status: 'ready', alive: true, turnActive: false } }),
    lockConversationRead: () => ({}), unlockConversationRead: noop, latestSavedState: s => s, recordedByAnotherReader: () => false,
    lang: () => ({ bridgeReadError: 'Read error', thinking: 'Thinking', toolRetry: 'Retrying', closedEarly: 'Closed early', turnBusy: 'Busy' }),
    appendProgress: (state, text) => { progress.push(text); }, appendProgressChunk: (state, text) => { progress.push(text.trim()); },
    appendTranscript: (state, role, text) => { transcript.push([role, text]); }, now: () => 1,
    readEarlyAgentCommands: noop, syncSubagentRuns: noop, markProgressEventsIdle: noop, cancellationRequested: () => false, ingestFeedback: noop,
    completedFallbackAnswer: () => 'The task is complete, but no detailed final summary was sent.', answerLooksIncomplete: () => false,
    saveState: s => { store = clone(s); }, setStateBuffer: noop, responseForState: s => ({ status: s.status }), finishTurnReasoning: noop,
    collectFeedbackRuntimeError: (state, text) => { runtimeErrors.push(text); }, collectFeedbackMcpConnect: noop, collectFeedbackBridgeWarning: noop,
    flushVibeInterimAnswerToProgress: () => false, holdStepReasoning: noop, settleReasoning: () => null, reasoningCaptured: () => false,
    codexAnswerChunkIsProgress: () => false, isVibeHarness: () => false, isClaudeHarness: () => false, eventText: data => String(data && data.text || ''),
    unverifiedChangesOf: () => null, appendRunDetail: noop,
    extractAgentErrorText: data => String(data && data.message || ''), isBudgetError: () => false, gatewayRateLimitIsBudget: () => false,
    userGatewayKeyRejected: () => false, userFacingAgentError: () => 'The agent failed.', isCodexAuthenticationError: () => false
  };
  vm.runInNewContext(backendParts(['readResponseOf', 'bridgeProcessGone', 'keepRunAliveAfterBridgeReadFailure', 'bridgeProcessLostMessage', 'releasedTigoInstance',
    'clusterWithoutInstancePins', 'isTerminalStatus', 'endTurnOnLostAgent', 'handMcpTokenRenewal', 'mcpTokenRenewalHandle', 'agentErrorEndsRun',
    'rememberRunErrorRequest', ...LOOP_FUNCTIONS], ['MAX_TRANSIENT_READ_ERRORS', 'INSTANCE_RELEASED_ATTRIBUTE', ...LOOP_CONSTANTS]), sandbox);
  sandbox.readResponseOf({ threadid: 'agent-demo', runid: 'run-1' });
  assert.ok(!progress.includes('Read error'), 'the read failed: ' + store.error);
  return { state: store, progress, transcript, runtimeErrors };
}

test('a turn the guard stopped is a stopped turn: why, which action, the last error and what to do, in the user\'s language', () => {
  const { state, progress, transcript, runtimeErrors } = readTurn(loopEvents({ type: 'turn/end', data: {} }));
  assert.equal(state.status, 'cancelled');
  assert.equal(state.answerIsFinal, true);
  assert.match(state.answer, /^Tigo s'est arrêté : la même action échouait en boucle \(`databaseobject-tree-apply`, 5 fois de suite avec la même erreur\)/);
  assert.match(state.answer, /renvoyer votre demande\.\n\nDernière erreur : `Error: target: Database object not found/);
  assert.doesNotMatch(state.answer, /terminé|complete|Agent Bridge/);
  assert.deepEqual(transcript, [['assistant', state.answer]]);
  // The work log says both steps in French, never the Bridge's English lines; what the agent wrote before the stop stays a step.
  assert.ok(progress.includes('`databaseobject-tree-apply` a échoué 4 fois de suite avec la même erreur : Tigo a été interrompu et invité à changer d\'approche.'), progress.join('\n'));
  assert.ok(progress.includes('`databaseobject-tree-apply` a encore échoué de la même façon : le tour est arrêté.'), progress.join('\n'));
  assert.ok(progress.includes('I will try the page again.'));
  assert.ok(!progress.some(line => /Agent Bridge/.test(line)));
  assert.deepEqual(runtimeErrors, []);
});

test('the runtime\'s error for the interrupted turn ends it the same way, and is no defect of the runtime', () => {
  const { state, runtimeErrors } = readTurn(loopEvents({ type: 'turn/error', data: { message: 'Turn interrupted' } }), 'en');
  assert.equal(state.status, 'cancelled');
  assert.equal(state.error, '');
  assert.match(state.answer, /^Tigo stopped: the same action kept failing \(`databaseobject-tree-apply`, 5 times in a row with the same error\)/);
  assert.match(state.answer, /\n\nLast error: `Error: target: /);
  assert.deepEqual(runtimeErrors, []);
});

test('a guard note alone does not end the turn: the agent changed its approach and finished', () => {
  const { state, progress } = readTurn(loopEvents({ type: 'turn/end', data: {} }, { stopped: false }), 'en');
  assert.equal(state.status, 'completed');
  assert.ok(progress.includes('`databaseobject-tree-apply` failed 4 times in a row with the same error: Tigo was interrupted and asked to change its approach.'));
});

test('the guard\'s texts exist in the four languages of the panel, English for another one', () => {
  const sandbox = { trim: v => String(v == null ? '' : v).trim() };
  vm.runInNewContext(backendParts(['toolLoopTexts', 'toolLoopToolName', 'toolLoopFill'], ['TOOL_LOOP_TEXTS']), sandbox);
  const keys = Object.keys(sandbox.TOOL_LOOP_TEXTS.en).sort();
  for (const code of ['fr', 'en', 'it', 'es']) {
    assert.deepEqual(Object.keys(sandbox.TOOL_LOOP_TEXTS[code]).sort(), keys, code);
    const state = { language: code, toolLoop: { tool: 'edit_file', count: 5 } };
    assert.match(sandbox.toolLoopFill(state, 'stopped'), /^Tigo .*`edit_file`.*5/, code);
  }
  assert.match(sandbox.toolLoopFill({ language: 'de', toolLoop: { tool: '', count: 5 } }, 'stopped'), /^Tigo stopped: the same action kept failing \(an action, 5 times/);
  assert.equal(sandbox.toolLoopToolName('mcp_Convertigo.databaseobject_tree_apply'), 'databaseobject_tree_apply');
});

test('a call the Bridge names by its title\'s first word is named by its tool when the call\'s view knows it', () => {
  const sandbox = { trim: v => String(v == null ? '' : v).trim() };
  vm.runInNewContext(backendParts(['toolLoopCallTool'], []), sandbox);
  // the Convertigo agent's file reads have no tool name, only a title: the Bridge said "Reading" (bench of 23/12)
  const failed = { type: 'tool', status: 'failed', title: 'Reading /nonexistent/bench/report.txt', toolName: 'Reading /nonexistent/bench/report.txt',
    view: { kind: 'read', tool: 'read_file', path: '/nonexistent/bench/report.txt' } };
  const state = { progressEvents: [{ type: 'tool', status: 'completed', title: 'Reading /a.txt', view: { tool: 'other_read' } }, failed] };
  assert.equal(sandbox.toolLoopCallTool(state, 'Reading'), 'read_file');
  // a name no failed call of the turn has, or a call whose view names no tool, stays as the Bridge gave it
  assert.equal(sandbox.toolLoopCallTool(state, 'Writing'), 'Writing');
  assert.equal(sandbox.toolLoopCallTool({ progressEvents: [{ ...failed, view: { kind: 'read' } }] }, 'Reading'), 'Reading');
  assert.equal(sandbox.toolLoopCallTool({}, 'mcp__convertigo__databaseobject-tree-apply'), 'mcp__convertigo__databaseobject-tree-apply');
});
