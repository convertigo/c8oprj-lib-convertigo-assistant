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
  assert.match(yaml, /↓LiveAnswerIf [\s\S]{0,2000}MobileSmartSourceType: script:item\.liveAnswer\n\s+↓(InteractionLoop|LiveIf) \[/, 'the streamed answer sits above the live card');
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

test('an upload adds no "<file> successfully uploaded" bubble: the image card or the chip shows the file; errors still show', () => {
  const yaml = read('_c8oProject/mobilePages/Page.yaml');
  assert.doesNotMatch(yaml, /successfully uploaded/);
  const loop = yaml.indexOf('↓Loop_Handler [ngx.components.UIActionLoopEvent-1751354620854]: ');
  const handler = yaml.substring(loop, yaml.indexOf('↓If [ngx.components.UIDynamicAction-1751354620878]: ', loop));
  assert.match(handler, /↓AddImageMessage \[/, 'an image keeps its card in the thread');
  assert.match(handler, /condition":"script:item\.error"[\s\S]*vars\.file\.error\.message/, 'a failed upload still says why');
  // The image card reads the file input, which the send empties: an image it has not shown yet keeps a chip.
  assert.match(yaml, /↓attachments \[ngx\.components\.UIControlVariable-1777701000003\]: \n[\s\S]{0,500}getAttachFiles\(\)[^\n]*getImageFiles\(\)[^\n]*isImage: true/);
  const send = formattedEntries('_c8oProject/mobilePages/Page.yaml').map(e => e.code).find(c => c.includes('var messageForDisplay = message;'));
  const names = new Function('vars', 'messages', send.substring(send.indexOf('var attachmentNames = [];'), send.indexOf('// The attached files show as chips')).replace(/this\.local/g, 'local') + 'return attachmentNames;');
  const run = (messages, attachments) => { globalThis.local = { Messages: messages }; try { return names({ attachments }, messages); } finally { delete globalThis.local; } };
  const picked = [{ name: 'notes.pdf' }, { name: 'formes-test.png', isImage: true }];
  assert.deepEqual(run([], picked), ['notes.pdf', 'formes-test.png'], 'no card yet: the image is a chip');
  assert.deepEqual(run([{ type: 'user' }, { type: 'image', file: { name: 'formes-test.png' } }], picked), ['notes.pdf'], 'its card shows it: no chip');
  assert.deepEqual(run([{ type: 'image', file: { name: 'formes-test.png' } }, { type: 'user' }], picked), ['notes.pdf', 'formes-test.png'], 'a card of an earlier message does not count');
});

test('answers highlight the usual languages and style their headings and tables', () => {
  const md = read('_c8oProject/mobileSharedComponents/MdReader.yaml');
  // The build's global scripts do not keep their order: a language listed there ran before Prism and broke scripts.js.
  assert.doesNotMatch(md, /prismjs\/components\/prism-/);
  const code = pageClass();
  const loader = /public loadPrismLanguages\(\) \{[\s\S]*?\n\t\}/.exec(code)[0];
  for (const language of ['bash', 'json', 'yaml', 'typescript', 'java', 'python', 'sql', 'diff']) {
    assert.match(loader, new RegExp('import\\("prismjs/components/prism-' + language + '\\.min\\.js"\\)'), language);
  }
  assert.match(loader, /!w\.Prism \|\| !w\.Prism\.languages/, 'only once Prism is there');
  const page = formattedEntries('_c8oProject/mobilePages/Page.yaml').map(e => e.code).find(c => c.includes('/*Begin_c8o_PageConstructor*/'));
  assert.match(page, /\/\*Begin_c8o_PageConstructor\*\/[\s\S]*this\.loadPrismLanguages\(\);[\s\S]*\/\*End_c8o_PageConstructor\*\//);
  assert.match(md, /:host ::ng-deep markdown th \{ background: color-mix/);
  assert.match(md, /:host ::ng-deep markdown h1 \{ font-size: 1\.3em;/);
});

// ----- Lot 2: the client keeps a structured, bounded view of each tool call -----
const { backendParts } = require('./helpers/assistant-source.cjs');
const VIEW_PARTS = ['toolViewErrorText', 'toolViewString', 'cleanToolOutput', 'boundedToolText', 'setToolViewText', 'compactToolArgs', 'setToolViewArgs',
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

test('a Vibe command that wrote only to stderr shows it, as Vibe 3.1 sends output as an empty string', () => {
  const c = client();
  const view = c.toolCallView({}, { update: { toolCallId: 's', rawInput: { command: 'sed -i x f' }, _meta: { tool_name: 'bash', effect_kind: 'shell' },
    rawOutput: { stdout: '', stderr: 'sed: 1: command c expects \\ followed by text\n', output: '', truncated: false } } }, null, 'completed');
  assert.equal(view.output, undefined);
  assert.equal(view.stderr, 'sed: 1: command c expects \\ followed by text');
  const both = c.toolCallView({}, { update: { toolCallId: 't', rawInput: { command: 'cat f' }, _meta: { tool_name: 'bash', effect_kind: 'shell' },
    rawOutput: { stdout: 'un\nDEUX\n', stderr: '', output: '', truncated: false } } }, null, 'completed');
  assert.equal(both.output, 'un\nDEUX');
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

test('a failed call whose result carries its error as an object says its message, never [object Object]', () => {
  const c = client();
  // the result of a file read that failed, as the Convertigo agent's harness sends it (bench of 23/12)
  const update = { toolCallId: 'r1', title: 'Reading /nonexistent/bench/report.txt', _meta: { tool_name: 'read_file', effect_kind: 'read' },
    rawInput: { filePath: '/nonexistent/bench/report.txt' },
    rawOutput: { type: 'failure', content: [], error: { code: 'tool_failed', message: 'File not found at: /nonexistent/bench/report.txt', retryable: false } } };
  assert.equal(c.toolCallView({}, { update }, null, 'failed').error, 'File not found at: /nonexistent/bench/report.txt');
  // the same, one level deeper ({"result": {"type": "error", "error": {...}}}), and an error that is only a text
  const nested = { ...update, rawOutput: { result: { type: 'error', error: { name: 'tool_failed', message: 'File not found' } } } };
  assert.equal(c.toolCallView({}, { update: nested }, null, 'failed').error, 'File not found');
  assert.equal(c.toolCallView({}, { update: { ...update, rawOutput: { error: 'Permission denied' } } }, null, 'failed').error, 'Permission denied');
  assert.equal(c.toolCallView({}, { update: { ...update, rawOutput: 'Plain failure' } }, null, 'failed').error, 'Plain failure');
  // an object without any message keeps its JSON, never "[object Object]"
  assert.doesNotMatch(c.toolCallView({}, { update: { ...update, rawOutput: { code: 42 } } }, null, 'failed').error, /object Object/);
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

// ----- Lot 3: one line per call, Vibe's wording; groups count their calls by kind -----
const LINE_METHODS = ['describeToolView', 'toolViewRunning', 'toolVerb', 'toolDiffRows', 'toolViewDiffStat', 'toolMcpTitle', 'toolViewTarget',
  'conversationText', 'agentUiLanguage', 'shortenAgentPath', 'worklogTrim', 'toolGroupPhrase', 'toolGroupTitle', 'toolCallLine',
  'getProgressGroupView', 'getProgressToolCalls', 'progressToolKeyArgument', 'formatToolDuration', 'formatAgentDuration',
  'describeProgressToolCall', 'compactToolTitle', 'toolFailureReason', 'olderToolCallCount', 'visibleToolCalls', 'olderToolCallsLabel', 'toggleOlderToolCalls'];
const lineMembers = pageAst.statements[0].members.filter(m => m.name && LINE_METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(lineMembers.map(m => m.name.getText(pageAst)).sort(), [...LINE_METHODS].sort());
const lineBox = {};
vm.runInNewContext(ts.transpileModule('class Lines { ' + lineMembers.map(m => m.getText(pageAst)).join('\n') + ' }; this.Lines = Lines;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, lineBox);
function lines(language) {
  const p = new lineBox.Lines();
  p.global = { currentLanguage: () => language };
  p.local = { AgentWorkspaceDir: '/w/projects' };
  p.t = (_key, fallback) => fallback;
  return p;
}

test('each call reads as a verb and its target, done or running, in the user language', () => {
  const en = lines('en');
  const done = { status: 'completed' };
  assert.equal(en.describeToolView({ kind: 'shell', command: 'npm test\nnpm run lint' }, done).label, 'Ran npm test');
  assert.equal(en.describeToolView({ kind: 'shell', command: 'npm test' }, { status: 'running' }).label, 'Running npm test');
  assert.equal(en.describeToolView({ kind: 'shell', command: 'false', exitCode: 1 }, { status: 'failed' }).label, 'Ran false · exit 1');
  assert.equal(en.describeToolView({ kind: 'read', path: '/w/projects/App/js/pca.js', lines: 120 }, done).label, 'Read App/js/pca.js · 120 lines');
  assert.equal(en.describeToolView({ kind: 'edit', path: '/w/projects/App/a.ts', diffs: [{ oldText: 'a\nb\nc', newText: 'a\nB\nc\nd' }] }, done).label, 'Edited App/a.ts · +2 −1');
  assert.equal(en.describeToolView({ kind: 'write', created: true, path: '/w/projects/App/new.md', diffs: [{ oldText: '', newText: '# T\n\nText' }] }, done).label, 'Created App/new.md · +3');
  assert.equal(en.describeToolView({ kind: 'search', pattern: 'useForm', path: '/w/projects/App/src', matches: 12 }, done).label, "Searched 'useForm' in App/src · 12 matches");
  assert.equal(en.describeToolView({ kind: 'web_search', query: 'convertigo mcp' }, done).label, "Searched the web 'convertigo mcp'");
  assert.equal(en.describeToolView({ kind: 'web_fetch', url: 'https://docs.convertigo.com/x?y' }, done).label, 'Fetched docs.convertigo.com');
  const fr = lines('fr');
  assert.equal(fr.describeToolView({ kind: 'shell', command: 'ls' }, done).label, 'Exécuté ls');
  assert.equal(fr.describeToolView({ kind: 'read', path: '/w/projects/a.js', lines: 1 }, done).label, 'Lu a.js · 1 ligne');
  assert.equal(fr.describeToolView({ kind: 'todo' }, done).label, 'Plan mis à jour');
});

test('Convertigo calls name their object from the arguments; No Code tools read as words', () => {
  const fr = lines('fr');
  const tree = fr.describeToolView({ kind: 'mcp', server: 'Convertigo', tool: 'databaseobject_tree_get', args: { target: 'Prets.Application.NgxApp.pg:Home' } }, { status: 'completed' });
  assert.deepEqual({ ...tree }, { kind: 'convertigo', label: 'Convertigo · databaseobject-tree-get · Prets.Application.NgxApp.pg:Home', verb: '', target: 'Convertigo · databaseobject-tree-get · Prets.Application.NgxApp.pg:Home', suffix: '' });
  assert.equal(fr.describeToolView({ kind: 'mcp', server: 'convertigo', tool: 'nocode-form-get', args: { id: '1712' } }, {}).label, 'Convertigo · Formulaire · lecture · 1712');
  assert.equal(lines('en').toolMcpTitle('convertigo', 'nocode-baserow-rows-list'), 'Baserow rows · list');
  assert.equal(lines('en').toolMcpTitle('convertigo', 'nocode-unknown-thing'), 'nocode-unknown-thing');
  assert.equal(fr.describeToolView({ kind: 'browser', server: 'playwright', tool: 'browser_navigate', args: { url: 'http://x' } }, {}).label, 'playwright · browser-navigate · http://x');
});

test('tools that came with only their English title read in the user language', () => {
  const done = { status: 'completed' };
  const lookup = { kind: 'other', tool: 'search_tool_functions', args: { mode: 'details' } };
  assert.deepEqual({ ...lines('fr').describeToolView(lookup, done) }, { kind: 'search', label: 'Outils utiles cherchés', verb: 'Outils utiles cherchés', target: '', suffix: '' });
  assert.equal(lines('fr').describeToolView(lookup, { status: 'running' }).label, 'Cherche les outils utiles');
  assert.equal(lines('en').describeToolView(lookup, done).label, 'Searched for relevant tools');
  assert.equal(lines('it').describeToolView(lookup, done).label, 'Strumenti utili cercati');
  assert.equal(lines('es').describeToolView({ kind: 'other', tool: 'ToolSearch' }, done).label, 'Herramientas útiles buscadas', 'the same lookup in Claude');
  assert.equal(lines('fr').describeToolView({ kind: 'question', args: { questions: [{ question: 'Quel formulaire ?' }] } }, done).label, 'Question posée Quel formulaire ?');
  assert.equal(lines('fr').describeToolView({ kind: 'other', tool: 'exit_plan_mode' }, done).label, 'Outil exit_plan_mode', 'another tool: its name, not its English title');
  assert.equal(lines('fr').describeToolView({ kind: 'other', tool: 'Doing something else' }, done).label, 'Outil', 'a title is not a name');
  assert.equal(lines('en').describeToolView({ kind: 'other', tool: 'exit_plan_mode' }, done), null, 'English keeps the agent\'s own title');
  // A call saved before its view: the same words from its title.
  assert.deepEqual({ ...lines('fr').describeProgressToolCall({ title: 'Searching for relevant tools', status: 'completed' }) }, { kind: 'search', label: 'Outils utiles cherchés' });
});

test('a diff keeps two lines of context, numbers its lines from the start line, and marks the gaps', () => {
  const p = lines('en');
  const before = Array.from({ length: 12 }, (_, i) => 'l' + (i + 1)).join('\n');
  const after = before.replace('l3', 'L3').replace('l11', 'L11');
  const rows = [...p.toolDiffRows(before, after, 40)].map(r => r.t + (r.o || '') + '/' + (r.n || '') + ' ' + r.text);
  assert.deepEqual(rows, [' 40/40 l1', ' 41/41 l2', '-42/ l3', '+/42 L3', ' 43/43 l4', ' 44/44 l5', '…/ ', ' 48/48 l9', ' 49/49 l10', '-50/ l11', '+/50 L11', ' 51/51 l12']);
  assert.deepEqual([...p.toolDiffRows('', 'a\nb', 0)].map(r => r.t + r.text), ['+a', '+b'], 'a new file is all added, no numbers without a start line');
  assert.deepEqual({ ...p.toolViewDiffStat({ patches: [{ diff: '--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n-a\n+b\n+c' }] }) }, { added: 2, removed: 1 });
});

test('a group counts its calls in Vibe words, reads and edits by distinct file; a lone call is its own line', () => {
  const en = lines('en');
  const calls = [
    { kind: 'command', label: 'Ran ls', status: 'completed' }, { kind: 'command', label: 'Ran pwd', status: 'completed' },
    { kind: 'read', view: { path: '/w/a.js' } }, { kind: 'read', view: { path: '/w/a.js' } }, { kind: 'read', view: { path: '/w/b.js' } },
    { kind: 'convertigo' }];
  assert.equal(en.toolGroupTitle(calls), 'Ran 2 commands, read 2 files, 1 Convertigo call');
  assert.equal(lines('fr').toolGroupTitle(calls), '2 commandes lancées, 2 fichiers lus, 1 appel Convertigo');
  const single = en.getProgressGroupView({ calls: [{ kind: 'command', label: 'Ran npm test', status: 'failed', view: { error: 'Command failed\nat line 2' } }] });
  assert.equal(single.single, true);
  assert.equal(single.title, 'Ran npm test — Command failed');
  // A failed MCP call (Codex) has no error text: its line reads the message of its JSON result, even cut.
  const mcp = { kind: 'convertigo', label: 'Convertigo · databaseobject-tree-get · X.agent_none', status: 'failed',
    view: { kind: 'mcp', error: '', output: '{\n  "code": "-1",\n  "message": "target: Database object not found: X.agent_none. QName shape: <Pro' } };
  assert.equal(en.toolCallLine(mcp), 'Convertigo · databaseobject-tree-get · X.agent_none — target: Database object not found: X.agent_none. QName shape: <Pro');
  assert.equal(en.toolFailureReason({ output: '{\n[\nsed: no such file\n' }), 'sed: no such file', 'else the first line that is not only brackets');
  assert.equal(en.toolFailureReason({ stderr: 'boom', output: 'ok' }), 'boom', 'stderr before the output');
  assert.equal(en.toolCallLine({ ...mcp, status: 'completed' }), mcp.label, 'a successful call has no reason');
  assert.equal(single.sub, undefined, 'no line of targets under a group: its calls are listed below it');
  assert.equal(en.getProgressGroupView({ calls }).single, false);
});

test('a long group lists its latest five calls under one "N earlier calls" line that shows the others', () => {
  const fr = lines('fr');
  const make = n => ({ type: 'tool', calls: Array.from({ length: n }, (_, i) => ({ callId: 'c' + i, kind: 'convertigo', label: 'call ' + i })) });
  const six = make(6);
  assert.equal(fr.olderToolCallCount(six), 0, 'six calls or less all show: never "1 earlier call"');
  assert.equal(fr.visibleToolCalls(six).length, 6);
  const step = make(13);
  assert.equal(fr.olderToolCallCount(step), 8);
  assert.equal(fr.olderToolCallsLabel(step), '8 appels précédents');
  assert.equal(lines('en').olderToolCallsLabel(step), '8 earlier calls');
  assert.equal(lines('it').olderToolCallsLabel(step), '8 chiamate precedenti');
  assert.equal(lines('es').olderToolCallsLabel(step), '8 llamadas anteriores');
  const shown = fr.visibleToolCalls(step);
  assert.deepEqual([...shown].map(c => c.label), ['call 8', 'call 9', 'call 10', 'call 11', 'call 12']);
  assert.equal(fr.visibleToolCalls(step), shown, 'the same list while nothing changes (no new array per check)');
  fr.toggleOlderToolCalls(step);
  assert.equal(fr.visibleToolCalls(step).length, 13, 'opened: every call');
  step.calls = step.calls.concat([{ callId: 'c13', kind: 'convertigo', label: 'call 13' }]);
  assert.equal(fr.visibleToolCalls(step).length, 14, 'a new call while open shows at once');
  fr.toggleOlderToolCalls(step);
  assert.deepEqual([...fr.visibleToolCalls(step)].map(c => c.label), ['call 9', 'call 10', 'call 11', 'call 12', 'call 13'], 'closed again: the latest five');
  assert.deepEqual([...fr.visibleToolCalls(null)], []);
});

// ----- Lots 4 and 5: readable call bodies, and the diffs of edits -----
const BODY_METHODS = [...LINE_METHODS, 'toolFence', 'toolFenceLanguage', 'toolMarkdownLink', 'toolViewMarkdown', 'callHasBody', 'toolViewDiffHtml'];
const bodyMembers = pageAst.statements[0].members.filter(m => m.name && BODY_METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(bodyMembers.map(m => m.name.getText(pageAst)).sort(), [...BODY_METHODS].sort());
const bodyBox = {};
vm.runInNewContext(ts.transpileModule('class Bodies { ' + bodyMembers.map(m => m.getText(pageAst)).join('\n') + ' }; this.Bodies = Bodies;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, bodyBox);
function bodies(language) {
  const p = new bodyBox.Bodies();
  p.global = { currentLanguage: () => language };
  p.local = { AgentWorkspaceDir: '/w/projects' };
  p.t = (_key, fallback) => fallback;
  return p;
}
const FENCE = '\x60\x60\x60';

test('a command shows itself and its output with its lines, how many lines were left out, and a non-zero exit', () => {
  const md = bodies('en').toolViewMarkdown({ kind: 'shell', command: 'npm test', output: 'a\nb', outputOmitted: 120, exitCode: 2 }, 'failed');
  assert.equal(md, FENCE + 'bash\nnpm test\n' + FENCE + '\n\n*… 120 lines left out …*\n\n' + FENCE + 'text\na\nb\n' + FENCE + '\n\n*exit code 2*');
  assert.equal(bodies('fr').toolViewMarkdown({ kind: 'shell', command: 'true' }, 'completed'), FENCE + 'bash\ntrue\n' + FENCE + '\n\n*(aucune sortie)*');
  assert.match(bodies('en').toolViewMarkdown({ kind: 'shell', command: 'x', output: 'has ' + FENCE + ' inside' }, 'completed'), /has ''' inside/, 'an output cannot close its block');
});

test('a file read is highlighted in its language; web sources are links; Convertigo calls show their arguments and JSON result', () => {
  const p = bodies('en');
  assert.equal(p.toolViewMarkdown({ kind: 'read', path: '/w/a.ts', output: 'const a = 1;' }, 'completed'), FENCE + 'typescript\nconst a = 1;\n' + FENCE);
  assert.equal(p.toolViewMarkdown({ kind: 'web_search', answer: 'An MCP server.', sources: [{ title: 'Docs [beta]', url: 'https://docs.convertigo.com/a (b)' }] }, 'completed'),
    'An MCP server.\n\n- [Docs beta](https://docs.convertigo.com/a%20%28b%29)');
  assert.equal(p.toolViewMarkdown({ kind: 'mcp', args: { target: 'P.sq:x' }, output: '{\n  "ok": true\n}', json: true }, 'completed'),
    'Arguments\n\n' + FENCE + 'json\n{\n  "target": "P.sq:x"\n}\n' + FENCE + '\n\n' + FENCE + 'json\n{\n  "ok": true\n}\n' + FENCE);
  assert.equal(p.toolViewMarkdown({ kind: 'mcp', error: 'Not found\nstack' }, 'failed'), '**✕** Not found stack');
  assert.equal(p.toolViewMarkdown({ kind: 'shell', light: true, command: 'x' }, 'completed'), '', 'a light view keeps the former preview');
});

test('an edit shows its diff rows; a Codex patch keeps its hunk line numbers; the call has a body even without text', () => {
  const p = bodies('en');
  const call = { status: 'completed', detail: '', view: { kind: 'edit', path: '/w/a.ts', diffs: [{ path: '/w/a.ts', oldText: 'a\nb', newText: 'a\nc', startLine: 10 }] } };
  const html = p.toolViewDiffHtml(call);
  assert.match(html, /<div class="agent-diff-row is-ctx"><span class="agent-diff-no">10<\/span><span class="agent-diff-sign"><\/span><span class="agent-diff-text">a<\/span><\/div>/);
  assert.match(html, /is-del"><span class="agent-diff-no">11<\/span><span class="agent-diff-sign">−<\/span><span class="agent-diff-text">b</);
  assert.match(html, /is-add"><span class="agent-diff-no">11<\/span><span class="agent-diff-sign">\+<\/span><span class="agent-diff-text">c</);
  assert.equal(p.toolViewDiffHtml(call), html, 'built once per view');
  assert.equal(p.callHasBody(call), true);
  assert.match(p.toolViewDiffHtml({ view: { kind: 'edit', diffs: [{ path: 'x', oldText: '', newText: '<b>&' }] } }), /&lt;b&gt;&amp;/, 'code is escaped');
  const patch = p.toolViewDiffHtml({ view: { kind: 'edit', patches: [{ path: '/w/projects/App/a.ts', diff: '--- a/a.ts\n+++ b/a.ts\n@@ -5,2 +5,2 @@\n ctx\n-old\n+new' }] } });
  assert.match(patch, /agent-diff-file">App\/a\.ts</);
  assert.match(patch, /is-ctx"><span class="agent-diff-no">5</);
  assert.match(patch, /is-del"><span class="agent-diff-no">6</);
  assert.match(patch, /is-add"><span class="agent-diff-no">6</);
  assert.equal(p.callHasBody({ detail: '', view: { kind: 'shell' } }), false);
});

test('calls are lines without a card: a header line, the latest calls, each opening on its body; the diff above its text', () => {
  const yaml = read('_c8oProject/mobilePages/Page.yaml');
  assert.match(yaml, /MobileSmartSourceType: script:step && step\.type == 'tool'\n\s+↓ToolDetails \[/, 'every tool step lists its calls');
  assert.match(yaml, /↓ToolDetails \[[^\n]+\n\s+beanData: [^\n]+\n\s+comment: [^\n]+\n\s+tagName: div\n/, 'the group is no folding card');
  assert.match(yaml, /↓Summary \[ngx\.components\.UIDynamicElement-1782245569900\]: \n\s+beanData: [^\n]+\n\s+tagName: div\n/, 'its header is a plain line');
  assert.match(yaml, /↓OlderCallsIf \[[\s\S]{0,800}script:this\.olderToolCallCount\(step\)[\s\S]{0,4000}page\.toggleOlderToolCalls\(props\.stack\.root\.scope\.step\);\n[^\n]+\n\s+↓Calls \[/);
  assert.match(yaml, /↓Calls \[[^\n]+\n(?:\s+[^\n]+\n){5}\s+- MobileSmartSourceType: script:this\.visibleToolCalls\(step\)\n/);
  for (const gone of ['↓OpenSingle [', '↓LatestCalls [', '↓HasPeek [', '↓IsToolNoDetail [', '↓HasSub [', 'scrollToolListBottom', 'followToolList', 'agent-media-peek', 'agent-tool-latest']) {
    assert.ok(!yaml.includes(gone), gone);
  }
  assert.match(yaml, /\.agent-worklog-tool \{ margin: 6px 0 2px; \}/, 'no card background or border');
  assert.match(yaml, /\.agent-worklog-tool\.is-single > \.agent-worklog-tool-summary \{ display: none !important; \}/, 'a lone call is only its line');
  assert.match(yaml, /↓DiffIf [\s\S]{0,4000}attrName: '\[innerHTML\]'[\s\S]{0,600}script:this\.toolViewDiffHtml\(call\)\n\s+↓CallMd \[/);
  assert.match(yaml, /MobileSmartSourceType: script:this\.callHasBody\(call\)\n\s+↓CallDetails \[/);
  assert.match(yaml, /MobileSmartSourceType: script:!this\.callHasBody\(call\)\n\s+↓CallLine \[/);
});

// ----- Lot 6: the agent's questions and permission requests, answered from the panel -----
function interactionsClient() {
  const box = { trim: v => String(v ?? '').trim(), now: () => 5000, isTerminalStatus: s => /^(completed|failed|cancelled|closed|deleted)$/.test(String(s)),
    maskSecretsDeep: (_state, value) => value };
  vm.runInNewContext(backendParts([...VIEW_PARTS, 'rememberInteraction', 'forgetInteraction', 'panelInteractions'], VIEW_CONSTANTS), box);
  return box;
}

test('the client keeps the questions and permissions waiting for the user, and drops them once answered', () => {
  const c = interactionsClient();
  const state = { runid: 'r1', status: 'in_progress' };
  c.rememberInteraction(state, 'question', { requestId: 'q-1', message: 'User input required', schema: { properties: { q0: { type: 'string' } } }, expiresInMs: 600000 });
  c.rememberInteraction(state, 'question', { requestId: 'q-1', message: 'twice' });
  c.rememberInteraction(state, 'permission', { requestId: 'p-1', title: 'bash: rm -rf build', options: [{ optionId: 'allow_once' }],
    toolCall: { toolCallId: 'e1', title: 'bash: rm -rf build', rawInput: { command: 'rm -rf build' }, _meta: { tool_name: 'bash', effect_kind: 'shell' } } });
  const shown = plain(c.panelInteractions(state));
  assert.deepEqual(shown.map(i => [i.kind, i.requestId]), [['question', 'q-1'], ['permission', 'p-1']]);
  assert.equal(shown[0].expiresAt, 605000);
  assert.equal(shown[1].view.command, 'rm -rf build', 'the command it asks to run, as the work log shows it');
  assert.equal(c.forgetInteraction(state, 'q-1'), true);
  assert.deepEqual(plain(c.panelInteractions(state)).map(i => i.requestId), ['p-1']);
  assert.deepEqual(c.panelInteractions({ ...state, status: 'completed' }).length, 0, 'an ended turn waits for nothing');
});

test('the client sends the interactions it shows at start, the ask mode with a Studio prompt in confirm mode, and answers through the Bridge', () => {
  const client = read('js/agent_bridge_client.js');
  assert.match(client, /panelInteractions: "questions,permissions",\n\s+requestTimeoutMs: "60000"/);
  assert.match(client, /promptPayload\.permissionMode = confirmMode === "confirm" \|\| confirmMode === "readonly" \? "ask" : "auto";/);
  assert.match(client, /bridgeCall\(state, "agent_interaction_answer", params, 20000\)/);
  assert.match(client, /interactions: typeof panelInteractions === "function" \? panelInteractions\(state\) : \[\]\n/);
  const project = read('c8oProject.yaml');
  assert.match(project, /↓AgentInteractionAnswer \[sequences\.GenericSequence\]: 🗏 sequences\/AgentInteractionAnswer\.yaml/);
  assert.match(read('_c8oProject/sequences/AgentInteractionAnswer.yaml'), /C8O\.assistantAgentBridge\.answerInteraction\(\{/);
});

const CARD_METHODS = [...BODY_METHODS, 'panelInteractionsOf', 'interactionTitle', 'interactionQuestions', 'interactionChosen', 'chooseInteractionOption',
  'setInteractionOther', 'interactionContent', 'interactionActions', 'interactionDetailMarkdown', 'interactionDiffHtml', 'normalizeToolView',
  'interactionAnswered', 'interactionMissing', 'interactionMarked', 'interactionQuestionClass', 'interactionOptionClass', 'interactionHint', 'runInteractionAction'];
const cardMembers = pageAst.statements[0].members.filter(m => m.name && CARD_METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(cardMembers.map(m => m.name.getText(pageAst)).sort(), [...CARD_METHODS].sort());
const cardBox = {};
vm.runInNewContext(ts.transpileModule('class Cards { ' + cardMembers.map(m => m.getText(pageAst)).join('\n') + ' }; this.Cards = Cards;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, cardBox);
function cards(language) {
  const p = new cardBox.Cards();
  p.global = { currentLanguage: () => language };
  p.local = { AgentWorkspaceDir: '/w' };
  p.t = (_key, fallback) => fallback;
  return p;
}

test('a question card offers its choices and a free answer, and sends the answers keyed like the schema', () => {
  const p = cards('fr');
  const item = { writing: true, interactions: { requestId: 'q-1', kind: 'question', message: 'User input required', schema: { description: 'Avant de continuer', properties: {
    q0: { type: 'string', title: 'Base', description: 'Quelle base ?', oneOf: [{ const: 'Prod', title: 'Prod' }, { const: 'Test', title: 'Test' }] },
    q1: { type: 'array', title: 'Tables', items: { anyOf: [{ const: 'Clients', title: 'Clients' }, { const: 'Factures', title: 'Factures' }] } } } } } };
  const [card] = p.panelInteractionsOf(item);
  assert.equal(p.panelInteractionsOf(item)[0], card, 'the same card from a read to the next');
  assert.equal(p.interactionTitle(card), 'Avant de continuer');
  const [base, tables] = p.interactionQuestions(card);
  assert.deepEqual([base.label, base.help, base.multi, tables.multi], ['Quelle base ?', 'Base', false, true]);
  assert.equal(!!p.interactionActions(card)[0].disabled, false, 'Send is never greyed: it says what is missing instead');
  assert.equal(p.interactionHint(card), '', 'nothing to say before the user acts');
  p.chooseInteractionOption(card, base, base.options[1]);
  p.chooseInteractionOption(card, tables, tables.options[0]);
  p.setInteractionOther(card, tables, { target: { value: 'Contrats' } });
  assert.equal(p.interactionChosen(card, base, base.options[1]), true);
  assert.deepEqual(plain(p.interactionContent(card)), { q0: 'Test', q1: ['Clients', 'Contrats'] });
  assert.deepEqual(plain(p.interactionActions(card)).map(a => [a.id, a.label, !!a.disabled]), [['accept', 'Envoyer', false], ['decline', 'Tout ignorer', false]]);
  p.setInteractionOther(card, base, { target: { value: 'Recette' } });
  assert.equal(p.interactionContent(card).q0, 'Recette', 'a free answer replaces the choice');
  assert.equal(p.panelInteractionsOf({ ...item, writing: false }).length, 0, 'nothing once the turn has ended');
});

test('a question card marks the questions still without an answer, says why it does not send, and lets each question be passed', () => {
  const p = cards('fr');
  const calls = [];
  p.c8o = { callJsonObject: (name, params) => { calls.push([name, params]); return { async: () => Promise.resolve({ ok: true }) }; } };
  const item = { writing: true, interactions: { requestId: 'q-2', kind: 'question', message: 'User input required', schema: { required: ['q0', 'q1', 'q2'], properties: {
    q0: { type: 'string', title: 'Base', description: 'Quelle base ?', oneOf: [{ const: 'Prod', title: 'Prod' }, { const: 'Test', title: 'Test' }] },
    q1: { type: 'array', title: 'Tables', description: 'Quelles tables ?', items: { anyOf: [{ const: 'Clients', title: 'Clients' }] } },
    q2: { type: 'string', title: 'Nom', description: 'Quel nom ?', oneOf: [{ const: 'A', title: 'A' }] } } } } };
  const [card] = p.panelInteractionsOf(item);
  const [base, tables, name] = p.interactionQuestions(card);
  assert.deepEqual([base.index, base.required, name.index], [1, true, 3]);
  assert.deepEqual(plain(base.options).map(o => [o.title, !!o.skip]), [['Prod', false], ['Test', false], ['Passer cette question', true]], 'each question can be passed');
  const actions = p.interactionActions(card);
  assert.equal(p.interactionActions(card), actions, 'the same buttons from a check to the next');
  // The user checks one option and presses Send: nothing is sent, the two other questions are marked and named.
  p.chooseInteractionOption(card, base, base.options[0]);
  assert.equal(p.interactionQuestionClass(card, tables), 'agent-interaction-question is-missing');
  assert.equal(p.interactionQuestionClass(card, base), 'agent-interaction-question');
  p.runInteractionAction(card, actions[0]);
  assert.equal(calls.length, 0, 'not sent with questions left');
  assert.equal(card.tried, true);
  assert.equal(p.interactionHint(card), '2 questions attendent une réponse (2, 3) : choisissez une option, écrivez votre réponse ou passez-les.');
  // A free answer and a passed question complete it.
  p.setInteractionOther(card, tables, { target: { value: 'Contrats' } });
  p.chooseInteractionOption(card, name, name.options[1]);
  assert.equal(p.interactionChosen(card, name, name.options[1]), true);
  assert.equal(p.interactionQuestionClass(card, name), 'agent-interaction-question is-skipped');
  assert.equal(p.interactionOptionClass(card, name, name.options[1]), 'agent-interaction-option is-skip is-chosen');
  assert.equal(p.interactionHint(card), '');
  assert.deepEqual(plain(p.interactionContent(card)), { q0: 'Prod', q1: ['Contrats'], q2: "Pas de réponse : l'utilisateur a passé cette question." }, 'Vibe refuses an empty answer');
  // Choosing an option takes a passed question back.
  p.chooseInteractionOption(card, name, name.options[0]);
  assert.equal(p.interactionChosen(card, name, name.options[1]), false);
  assert.equal(p.interactionContent(card).q2, 'A');
  p.runInteractionAction(card, actions[0]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'lib_ConvertigoAssistant.AgentInteractionAnswer');
  assert.deepEqual(JSON.parse(calls[0][1].content), { q0: 'Prod', q1: ['Contrats'], q2: 'A' });
});

test('a single question has no skip chip, says what to do on Send, and an optional question left empty is left out', () => {
  const p = cards('en');
  const [card] = p.panelInteractionsOf({ writing: true, interactions: { requestId: 'q-3', kind: 'question', schema: { properties: {
    q0: { type: 'string', description: 'Which base?', oneOf: [{ const: 'Prod', title: 'Prod' }] } } } } });
  const [only] = p.interactionQuestions(card);
  assert.equal(only.options.length, 1);
  assert.deepEqual(plain(p.interactionActions(card)).map(a => a.label), ['Send', 'Skip']);
  p.runInteractionAction(card, p.interactionActions(card)[0]);
  assert.equal(p.interactionHint(card), 'Choose an option or write your answer, or skip the question.');
  const [optional] = p.panelInteractionsOf({ writing: true, interactions: { requestId: 'q-4', kind: 'question', schema: { required: ['q0'], properties: {
    q0: { type: 'string', description: 'Name?' }, q1: { type: 'string', description: 'Comment?' } } } } });
  const [named] = p.interactionQuestions(optional);
  p.setInteractionOther(optional, named, { target: { value: 'Orders' } });
  assert.deepEqual(plain(p.interactionMissing(optional)), []);
  assert.deepEqual(plain(p.interactionContent(optional)), { q0: 'Orders' });
});

test('a permission card shows what is asked and its options, the deny one marked', () => {
  const p = cards('en');
  const [card] = p.panelInteractionsOf({ writing: true, interactions: [{ requestId: 'p-1', kind: 'permission', title: 'bash: rm -rf build',
    options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'allow_always', kind: 'allow_always' }, { optionId: 'reject_once', kind: 'reject_once' }],
    view: { kind: 'shell', command: 'rm -rf build' } }] });
  assert.equal(p.interactionTitle(card), 'The agent asks for permission: bash: rm -rf build');
  assert.deepEqual(plain(p.interactionActions(card)).map(a => [a.id, a.label, !!a.primary, !!a.danger]),
    [['allow_once', 'Allow once', true, false], ['allow_always', 'Allow for this session', false, false], ['reject_once', 'Deny', false, true]]);
  assert.equal(p.interactionDetailMarkdown(card), '\x60\x60\x60bash\nrm -rf build\n\x60\x60\x60');
  assert.equal(p.interactionDiffHtml(card), '');
});

test('the interaction cards sit in the work log above the live card, with a textarea for the free answer', () => {
  const yaml = read('_c8oProject/mobilePages/Page.yaml');
  assert.match(yaml, /↓InteractionLoop \[[^\n]+\n\s+directiveItemName: interaction[\s\S]{0,300}script:this\.panelInteractionsOf\(item\)/);
  assert.ok(yaml.indexOf('↓InteractionLoop [') < yaml.indexOf('↓LiveIf [ngx.components.UIControlDirective-1792254383271]'));
  assert.match(yaml, /↓Other \[[^\n]+\n\s+beanData: '\{"ionBean":"DivTag"\}'\n\s+tagName: textarea/, 'Convertigo closes an input, which Angular refuses');
  // The generated textarea holds a line break between its tags, which hid the "Other answer…" placeholder: its value is
  // bound to the answer the user typed, empty at first.
  const other = yaml.slice(yaml.indexOf('tagName: textarea'), yaml.indexOf('↓Placeholder', yaml.indexOf('tagName: textarea')));
  assert.match(other, /attrName: '\[value\]'[\s\S]*script:\(interaction\.answers && interaction\.answers\[question\.key\] && interaction\.answers\[question\.key\]\.other\) \|\| ''''/);
  assert.match(yaml, /attrName: \(click\)[\s\S]{0,300}script:this\.runInteractionAction\(interaction, action\)/);
  assert.match(yaml, /script:this\.interactionQuestionClass\(interaction, question\)/, 'the missing questions are marked');
  assert.match(yaml, /script:this\.interactionOptionClass\(interaction, question, option\)/);
  assert.match(yaml, /script:interaction\.error \|\| interaction\.answered \|\| this\.interactionHint\(interaction\)/, 'Send says why it does not send');
  assert.match(yaml, /\.agent-interaction-question\.is-missing \{/);
  assert.match(yaml, /\.agent-interaction-status\.is-hint \{/);
});
