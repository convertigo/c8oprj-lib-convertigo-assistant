// The conversation of the Tigo panel formatted after Mistral Vibe's terminal UI: a finished turn folds its work log
// under one line counting its messages and tool calls, the answer streams while the agent writes it, and a failed or
// stopped turn says so above its answer.
// node --test tests/assistant_conversation_format.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, formattedEntries } = require('./helpers/assistant-source.cjs');

const METHODS = ['getAgentTurnTitle', 'agentTurnCounts', 'isWorklogOpen', 'answerErrorLabel', 'conversationText', 'agentLayoutText',
  'agentUiLanguage', 'formatAgentDuration', 'getProgressTitle', 'getProgressToolCalls', 'worklogTrim'];
const pageAst = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
const members = pageAst.statements[0].members.filter(m => m.name && METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(members.map(m => m.name.getText(pageAst)).sort(), [...METHODS].sort());
const sandbox = {};
vm.runInNewContext(ts.transpileModule('class View { ' + members.map(m => m.getText(pageAst)).join('\n') + ' }; this.View = View;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);

function page(language) {
  const p = new sandbox.View();
  p.global = { currentLanguage: () => language };
  p.local = {};
  p.t = (_key, fallback) => fallback;
  return p;
}

const steps = [
  { type: 'narrative', text: 'Je lis le projet.' },
  { type: 'tool', calls: [{ label: 'a' }, { label: 'b' }, { label: 'c' }] },
  { type: 'reasoning' },
  { type: 'narrative', text: 'Je crée la page.' },
  { type: 'tool', calls: [{ label: 'd' }] },
  { type: 'subagent' },
  { type: 'activity', text: 'J’analyse la demande.' }
];

test('a finished turn counts the messages and tool calls its fold hides; a running one keeps its steps', () => {
  const p = page('fr');
  const done = { progressItems: steps, progressStartedAt: 1000, progressEndedAt: 73000, turnTime: '18:03', writing: false };
  assert.deepEqual({ ...p.agentTurnCounts(done) }, { messages: 2, calls: 5 });
  assert.equal(p.getAgentTurnTitle(done), 'Tour de 18:03 · 1 min 12 s · 2 messages · 5 appels');
  const running = { ...done, writing: true, progressNow: 13000 };
  assert.match(p.getAgentTurnTitle(running), /^Tour de 18:03 · en cours depuis 12 s · 7 étapes$/);
  assert.equal(page('en').getAgentTurnTitle({ ...done, progressItems: [steps[1]] }), 'Turn at 18:03 · 1 min 12 s · 3 tool calls');
  assert.equal(page('it').getAgentTurnTitle({ ...done, progressItems: [steps[0], steps[4]] }), 'Turno delle 18:03 · 1 min 12 s · 1 messaggio · 1 chiamata');
});

test('the work log is open while its turn runs and folds once the answer is written', () => {
  const p = page('fr');
  assert.equal(p.isWorklogOpen({ writing: true }), true);
  assert.equal(p.isWorklogOpen({ writing: false }), false);
  assert.equal(p.isWorklogOpen({ type: 'assistant', runEvents: [] }), false, 'a turn opened from the history is folded');
  assert.equal(p.isWorklogOpen(null), false);
});

test('a failed turn and a stopped turn say so above their answer, in the four languages', () => {
  assert.equal(page('fr').answerErrorLabel({ errorKind: 'failed' }), "La demande n'a pas abouti");
  assert.equal(page('fr').answerErrorLabel({ errorKind: 'stopped' }), 'Tour arrêté avant la fin');
  assert.equal(page('en').answerErrorLabel({ errorKind: 'failed' }), 'The request did not complete');
  assert.equal(page('es').answerErrorLabel({ errorKind: 'stopped' }), 'Turno detenido antes del final');
  assert.equal(page('de').conversationText('calls', { count: 4 }), '4 tool calls', 'another language reads English');
});

test('the template folds the log, streams the answer and marks failed answers', () => {
  const yaml = read('_c8oProject/mobilePages/Page.yaml');
  assert.match(yaml, /MobileSmartSourceType: script:this\.isWorklogOpen\(item\)\n\s+↓Flow \[ngx\.components\.UIDynamicElement-1782146116475\]/);
  assert.match(yaml, /↓LiveAnswerIf \[[^\n]+\n[\s\S]{0,400}script:item && item\.writing === true && !!item\.liveAnswer/);
  assert.match(yaml, /↓LiveAnswerIf [\s\S]{0,2000}MobileSmartSourceType: script:item\.liveAnswer\n\s+↓LiveIf \[/, 'the streamed answer sits above the live card');
  assert.match(yaml, /↓AnswerErrorIf [\s\S]{0,2500}script:this\.answerErrorLabel\(item\)\n\s+↓AssistantMessage \[/);
  const action = formattedEntries('_c8oProject/mobilePages/Page.yaml').map(e => e.code).find(c => c.includes('batchToolItems'));
  assert.match(action, /active\.target\.liveAnswer = aiData && aiData\.explanation != null \? trimText\(aiData\.explanation\) : "";/);
  assert.match(action, /target\.liveAnswer = "";/, 'the frozen log drops the streamed text');
  assert.match(action, /target\.errorKind = isFailed \? \(status === "cancelled" \? "stopped" : "failed"\) : "";/);
});

test('attached files show as chips under the user bubble, not as an English list in its text', () => {
  const yaml = read('_c8oProject/mobilePages/Page.yaml');
  assert.doesNotMatch(yaml, /Attached files:/);
  assert.match(yaml, /↓UserAttachmentsIf [\s\S]{0,3000}MobileSmartSourceType: script:attachment\n\s+↓CopyUserMessage \[/);
  const send = formattedEntries('_c8oProject/mobilePages/Page.yaml').map(e => e.code).find(c => c.includes('var messageForDisplay = message;'));
  assert.match(send, /time: hh \+ ":" \+ mm,\n\s+attachments: attachmentNames\n/);
});

test('answers highlight the usual languages and style their headings and tables', () => {
  const md = read('_c8oProject/mobileSharedComponents/MdReader.yaml');
  for (const language of ['bash', 'json', 'yaml', 'typescript', 'java', 'python', 'sql', 'diff']) {
    assert.match(md, new RegExp('↑value: node_modules/prismjs/components/prism-' + language + '\\.min\\.js'), language);
  }
  assert.ok(md.indexOf('prism-typescript') > md.indexOf('prismjs/./prism.js'), 'the languages load after Prism itself');
  assert.match(md, /:host ::ng-deep markdown th \{ background: color-mix/);
  assert.match(md, /:host ::ng-deep markdown h1 \{ font-size: 1\.3em;/);
});

// ----- Lot 2: the client keeps a structured, bounded view of each tool call -----
const { backendParts } = require('./helpers/assistant-source.cjs');
const VIEW_PARTS = ['toolViewString', 'cleanToolOutput', 'boundedToolText', 'setToolViewText', 'compactToolArgs', 'setToolViewArgs',
  'pushToolViewDiff', 'toolViewMcpName', 'toolViewMcpOutput', 'vibeToolView', 'codexToolView', 'claudeToolView', 'codexItemFailed',
  'toolCallView', 'rememberAgentPlan', 'panelToolViews'];
const VIEW_CONSTANTS = ['TOOL_VIEW_HEAD_LINES', 'TOOL_VIEW_TAIL_LINES', 'TOOL_VIEW_OUTPUT_MAX', 'TOOL_VIEW_TEXT_MAX', 'TOOL_VIEW_DIFF_MAX',
  'TOOL_VIEW_ARGS_MAX', 'TOOL_VIEW_EFFECT_KINDS', 'PANEL_TOOL_VIEWS_MAX', 'TOOL_VIEW_HEAVY_FIELDS'];
function client() {
  const box = { trim: v => String(v ?? '').trim(), now: () => 1000 };
  vm.runInNewContext(backendParts(VIEW_PARTS, VIEW_CONSTANTS), box);
  return box;
}
const plain = value => JSON.parse(JSON.stringify(value));

test('a Vibe command streams its output, then keeps the whole output of its result, newlines and all', () => {
  const c = client();
  const meta = { tool_name: 'bash', effect_kind: 'shell' };
  let view = c.toolCallView({}, { update: { toolCallId: 't1', title: 'bash: npm test', rawInput: { command: 'npm test' }, _meta: meta,
    content: [{ type: 'content', content: { type: 'text', text: 'line 1\n' } }] } }, null, 'in_progress');
  view = c.toolCallView({}, { update: { toolCallId: 't1', _meta: meta, content: [{ type: 'content', content: { type: 'text', text: '\u001b[32mline 2\u001b[0m\n' } }] } }, view, 'in_progress');
  assert.deepEqual(plain(view), { kind: 'shell', tool: 'bash', command: 'npm test', output: 'line 1\nline 2', nl: true, streaming: true, v: 1 });
  view = c.toolCallView({}, { update: { toolCallId: 't1', _meta: meta, rawOutput: { stdout: 'ok 1\nok 2\n', stderr: 'warn\n', truncated: false },
    content: [{ type: 'content', content: { type: 'text', text: 'Ran npm test' } }] } }, view, 'completed');
  assert.equal(view.output, 'ok 1\nok 2');
  assert.equal(view.stderr, 'warn');
  assert.equal(view.command, 'npm test', 'kept from the start of the call');
  assert.equal(view.streaming, undefined, 'a settled call no longer streams');
});

test('reads, edits, writes, searches and MCP calls of Vibe give their typed view', () => {
  const c = client();
  const read = c.toolCallView({}, { update: { toolCallId: 'r', rawInput: { filePath: '/w/p/pca.js' }, _meta: { tool_name: 'read_file', effect_kind: 'file_read' },
    rawOutput: { filePath: '/w/p/pca.js', content: '     1→const a = 1;\n     2→const b = 2;', numLines: 2, startLine: 1 } } }, null, 'completed');
  assert.deepEqual(plain(read), { kind: 'read', tool: 'read_file', path: '/w/p/pca.js', lines: 2, startLine: 1, output: 'const a = 1;\nconst b = 2;', v: 1 });
  const edit = c.toolCallView({}, { update: { toolCallId: 'e', rawInput: { filePath: '/w/p/a.ts', oldString: 'x', newString: 'y' }, _meta: { tool_name: 'edit', effect_kind: 'file_edit' },
    content: [{ type: 'diff', path: '/w/p/a.ts', oldText: 'x', newText: 'y' }],
    rawOutput: { file: '/w/p/a.ts', occurrences: [{ startLine: 12, oldText: 'let x = 1;', newText: 'let x = 2;' }] } } }, null, 'completed');
  assert.deepEqual(plain(edit.diffs), [{ path: '/w/p/a.ts', oldText: 'let x = 1;', newText: 'let x = 2;', startLine: 12 }]);
  const write = c.toolCallView({}, { update: { toolCallId: 'w', rawInput: { filePath: '/w/p/new.md', content: '# T' }, _meta: { tool_name: 'write_file', effect_kind: 'file_write' },
    content: [{ type: 'diff', path: '/w/p/new.md', oldText: null, newText: '# T' }], rawOutput: { filePath: '/w/p/new.md', content: '# T', fileExisted: false } } }, null, 'completed');
  assert.equal(write.created, true);
  assert.deepEqual(plain(write.diffs), [{ path: '/w/p/new.md', oldText: '', newText: '# T' }]);
  const grep = c.toolCallView({}, { update: { toolCallId: 'g', rawInput: { pattern: 'useForm', path: 'src' }, _meta: { tool_name: 'grep', effect_kind: 'file_search' },
    rawOutput: { matches: 'src/a.ts:3: useForm()', matchCount: 1 } } }, null, 'completed');
  assert.equal(grep.pattern, 'useForm');
  assert.equal(grep.matches, 1);
  const web = c.toolCallView({}, { update: { toolCallId: 's', rawInput: { query: 'convertigo mcp' }, _meta: { tool_name: 'web_search', effect_kind: 'web_search' },
    rawOutput: { query: 'convertigo mcp', answer: 'An MCP server.', sources: [{ title: 'Docs', url: 'https://docs.convertigo.com' }] } } }, null, 'completed');
  assert.deepEqual(plain(web.sources), [{ title: 'Docs', url: 'https://docs.convertigo.com' }]);
  const mcp = c.toolCallView({}, { update: { toolCallId: 'm', title: 'mcp_Convertigo.databaseobject_tree_get', rawInput: { target: 'App.Application.NgxApp.pg:Home' },
    _meta: { tool_name: 'mcp_Convertigo.databaseobject_tree_get', effect_kind: 'tool' }, rawOutput: { content: [{ type: 'text', text: '{"name":"Home"}' }] } } }, null, 'completed');
  assert.equal(mcp.kind, 'mcp');
  assert.equal(mcp.server, 'Convertigo');
  assert.equal(mcp.tool, 'databaseobject_tree_get');
  assert.deepEqual(plain(mcp.args), { target: 'App.Application.NgxApp.pg:Home' });
  assert.equal(mcp.output, '{\n  "name": "Home"\n}');
  assert.equal(mcp.json, true);
});

test('Codex items: a command that exits non-zero failed, a file change carries its unified diffs', () => {
  const c = client();
  const failing = { item: { type: 'commandExecution', command: '/bin/zsh -lc "npm test"', aggregatedOutput: 'FAIL', exitCode: 1, status: 'completed' } };
  assert.equal(c.codexItemFailed(failing), true);
  assert.equal(c.codexItemFailed({ item: { type: 'commandExecution', exitCode: 0, status: 'completed' } }), false);
  const shell = c.toolCallView({}, failing, null, 'failed');
  assert.equal(shell.command, 'npm test');
  assert.equal(shell.exitCode, 1);
  const change = c.toolCallView({}, { item: { type: 'fileChange', changes: [{ path: 'src/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }] } }, null, 'completed');
  assert.deepEqual(plain(change.patches), [{ path: 'src/a.ts', change: 'update', diff: '@@ -1 +1 @@\n-a\n+b' }]);
  assert.equal(change.path, 'src/a.ts');
});

test('Claude tools map to the same kinds; MCP tool names give their server and tool', () => {
  const c = client();
  assert.equal(c.toolCallView({}, { provider: 'claude', toolName: 'Bash', input: { command: 'ls' }, detail: 'a\nb' }, null, 'completed').output, 'a\nb');
  assert.equal(c.toolCallView({}, { provider: 'claude', toolName: 'Edit', input: { file_path: '/w/x.js' } }, null, 'completed').kind, 'edit');
  const mcp = c.toolCallView({}, { provider: 'claude', toolName: 'mcp__convertigo__project-list', input: {} }, null, 'running');
  assert.deepEqual([mcp.kind, mcp.server, mcp.tool], ['mcp', 'convertigo', 'project-list']);
});

test('outputs keep their first 40 and last 80 lines, and say how many they left out', () => {
  const c = client();
  const text = Array.from({ length: 300 }, (_, i) => 'line ' + (i + 1)).join('\n');
  const bounded = c.boundedToolText(text);
  assert.equal(bounded.omitted, 180);
  assert.ok(bounded.text.startsWith('line 1\n'));
  assert.ok(bounded.text.endsWith('line 300'));
  assert.equal(c.cleanToolOutput('50%\r100%\nok\u0007'), '100%\nok');
});

test('a Codex plan-mode text does not empty the plan; an update with entries replaces it', () => {
  const c = client();
  const state = { runid: 'r1', plan: { entries: [{ content: 'Step', status: 'pending', priority: '' }] } };
  c.rememberAgentPlan(state, { provider: 'codex', text: 'Plan in prose', item: {} });
  assert.equal(state.plan.entries.length, 1);
  c.rememberAgentPlan(state, { update: { entries: [] } });
  assert.equal(state.plan.entries.length, 0);
});

test('past the budget, the oldest views go without their output and diffs', () => {
  const c = client();
  const big = 'x'.repeat(5000);
  const events = Array.from({ length: 80 }, (_, i) => ({ key: 'k' + i, type: 'tool', view: { kind: 'shell', command: 'c' + i, output: big } }));
  const shown = c.panelToolViews(events);
  assert.equal(shown[0].view.light, true);
  assert.equal(shown[0].view.output, undefined);
  assert.equal(shown[0].view.command, 'c0');
  assert.equal(shown[79].view.output, big, 'the newest keep theirs');
  assert.equal(events[0].view.output, big, 'the state itself is untouched');
});
