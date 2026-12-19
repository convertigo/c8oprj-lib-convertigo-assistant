// nocode-form-preview-inspect: the MCP leaves a request "preview-inspect" in context.server; the Tigo panel takes it
// while it reads the turn, opens the viewer of the form out of sight in the user's tab, reads it and sends its JSON
// report back through AgentHostRequestResult, which marks the request done with it. A tab in the background waits
// (waiting_visible, the note hidden_tab). A panel outside No Code Studio answers unsupported.
// node --test tests/assistant_preview_inspect.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ts, pageClass } = require('./helpers/assistant-source.cjs');
const root = path.resolve(__dirname, '..');
const plain = (value) => JSON.parse(JSON.stringify(value));

class FakeMap {
  constructor() { this.m = new Map(); }
  get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  put(k, v) { this.m.set(k, v); }
  replace(k, before, after) { if (this.m.get(k) !== before) return false; this.m.set(k, after); return true; }
  keySet() { const keys = [...this.m.keys()]; return { toArray: () => keys }; }
}

function store() {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'js/agent_host_requests.js'), 'utf8'), sandbox);
  const requests = new FakeMap();
  const conversations = new FakeMap();
  conversations.put('agent-1', requests);
  const server = new Map([['lib_ConvertigoAssistant.hostRequests', conversations]]);
  const clock = { now: 1793000001000 };
  const host = { server: () => ({ get: k => server.has(k) ? server.get(k) : null }), now: () => clock.now, decodeBase64: () => Buffer.alloc(0), write: () => { throw new Error('no file for an inspection'); } };
  const leave = changes => requests.put('insp-1', JSON.stringify(Object.assign({ id: 'insp-1', kind: 'preview-inspect', conversationId: 'agent-1',
    user: 'testuser@example.com', formId: '1797616184534', formName: 'Business trip request', page: 'Trip', device: 'mobile',
    steps: [{ action: 'click', target: 'send' }], createdAt: 1793000000000, expiresAt: 1793000060000, status: 'pending', takenAt: 0, note: '', result: null, error: null }, changes)));
  const request = () => JSON.parse(requests.get('insp-1'));
  return { api: sandbox.C8O.assistantHostRequests, host, clock, leave, request };
}

test('the panel takes an inspection with its steps', () => {
  const w = store();
  w.leave({});
  assert.deepEqual(plain(w.api.take('agent-1', 'TestUser@example.com', w.host)), [{ requestId: 'insp-1', kind: 'preview-inspect', formId: '1797616184534',
    formName: 'Business trip request', page: 'Trip', device: 'mobile', steps: [{ action: 'click', target: 'send' }] }]);
  assert.equal(w.request().status, 'taken');
});

test('the panel takes the elements to read in detail, bounded', () => {
  const w = store();
  w.leave({ detail: { targets: ['e1', 'Order', 'e3', 'e4'], parents: 9 } });
  assert.deepEqual(plain(w.api.take('agent-1', 'testuser@example.com', w.host))[0].detail, { targets: ['e1', 'Order', 'e3'], parents: 5 });
});

test('the report of the panel marks the inspection done; a report that is no JSON object, or too long, fails it', () => {
  const w = store();
  w.leave({ status: 'taken', takenAt: 1793000000500 });
  const report = { v: 1, ready: true, text: 'Business trip request', tree: [{ ref: 'e0', role: 'heading', name: 'Business trip request' }] };
  const answer = w.api.result({ conversationId: 'agent-1', userId: 'testuser@example.com', requestId: 'insp-1', status: 'done', report: JSON.stringify(report) }, w.host);
  assert.deepEqual([answer.ok, answer.status], [true, 'done']);
  assert.deepEqual([w.request().status, w.request().result], ['done', { report }]);
  for (const bad of ['', 'not json', '[1,2]', '"text"', JSON.stringify({ text: 'x'.repeat(262200) })]) {
    const v = store();
    v.leave({ status: 'taken', takenAt: 1793000000500 });
    v.api.result({ conversationId: 'agent-1', userId: 'testuser@example.com', requestId: 'insp-1', status: 'done', report: bad }, v.host);
    assert.deepEqual([v.request().status, v.request().error.reason], ['failed', 'inspect_failed'], bad.slice(0, 20));
  }
});

test('a tab in the background keeps the inspection taken with the note hidden_tab; a failure keeps a known reason', () => {
  const w = store();
  w.leave({ status: 'taken', takenAt: 1793000000500 });
  w.api.result({ conversationId: 'agent-1', userId: 'testuser@example.com', requestId: 'insp-1', status: 'waiting_visible' }, w.host);
  assert.deepEqual([w.request().status, w.request().note], ['taken', 'hidden_tab']);
  w.api.result({ conversationId: 'agent-1', userId: 'testuser@example.com', requestId: 'insp-1', status: 'failed', reason: 'unknown_page' }, w.host);
  assert.deepEqual([w.request().status, w.request().error.reason], ['failed', 'unknown_page']);
  const v = store();
  v.leave({ status: 'taken', takenAt: 1793000000500 });
  v.api.result({ conversationId: 'agent-1', userId: 'testuser@example.com', requestId: 'insp-1', status: 'failed', reason: 'anything <b>' }, v.host);
  assert.equal(v.request().error.reason, 'inspect_failed');
  const other = store();
  other.leave({ status: 'taken', takenAt: 1793000000500 });
  other.api.result({ conversationId: 'agent-1', userId: 'someone@example.com', requestId: 'insp-1', status: 'done', report: '{}' }, other.host);
  assert.equal(other.request().status, 'taken', 'another user writes nothing');
});

test('AgentHostRequestResult and the bridge pass the report', () => {
  const client = fs.readFileSync(path.join(root, 'js/agent_bridge_client.js'), 'utf8');
  assert.match(client, /report: options\.report/);
  const sequence = fs.readFileSync(path.join(root, '_c8oProject/sequences/AgentHostRequestResult.yaml'), 'utf8');
  assert.match(sequence, /report: typeof report === "undefined" \? "" : report/);
  assert.match(sequence, /↓report \[variables\.RequestableVariable-\d+\]: \n/);
  const ids = [...sequence.matchAll(/RequestableVariable-(\d+)/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
});

// The panel side, with the page methods of Page.yaml.
const METHODS = ['forwardAgentHostRequests', 'queuePreviewInspect', 'previewInspectHost', 'drainPreviewInspects', 'sendPreviewInspectResult', 'normalizeAgentHostContextValue'];
const pageAst = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
const members = pageAst.statements[0].members.filter((m) => m.name && METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(members.map((m) => m.name.getText(pageAst)).sort(), [...METHODS].sort());
const sandbox = {};
vm.runInNewContext(ts.transpileModule('class View { ' + members.map((m) => m.getText(pageAst)).join('\n') + ' }; this.View = View;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);

function fakeDocument(state) {
  const listeners = [];
  return {
    get visibilityState() { return state.visibility; },
    addEventListener: (type, fn) => listeners.push(fn),
    removeEventListener: (type, fn) => { const at = listeners.indexOf(fn); if (at >= 0) listeners.splice(at, 1); },
    fire: () => listeners.slice().forEach((fn) => fn()),
    listeners
  };
}
function panel({ embedded = true, visibility = 'visible' } = {}) {
  const view = new sandbox.View();
  const calls = [], runs = [];
  const state = { visibility };
  const doc = fakeDocument(state);
  view.isEmbeddedInC8Oforms = () => embedded;
  view.previewInspectHost = () => ({ win: {}, doc });
  view.getAgentContextUserId = () => 'testuser@example.com';
  view.queuePreviewCapture = () => {};
  view.offerWriteConfirm = () => {};
  view.c8o = { callJsonObject: (name, params) => { calls.push([name, plain(params)]); return { async: () => Promise.resolve({}) }; } };
  view.runPreviewInspect = (entry) => { runs.push(plain(entry)); return Promise.resolve(entry.formId === 'boom' ? Promise.reject(new Error('x')) : { v: 1, ready: true, text: 'ok' }); };
  return { view, calls, runs, state, doc };
}
const inspect = (id, extra) => Object.assign({ requestId: id, kind: 'preview-inspect', formId: '1797616184534', page: 'Trip', device: 'mobile', steps: [{ action: 'click', target: 'send' }] }, extra);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('the panel runs an inspection once and sends its report to AgentHostRequestResult', async () => {
  const { view, calls, runs } = panel();
  view.forwardAgentHostRequests([inspect('insp-1')], 'agent-1');
  view.forwardAgentHostRequests([inspect('insp-1')], 'agent-1');
  await settle(); await settle();
  assert.equal(runs.length, 1, 'once');
  assert.deepEqual(runs[0], { requestId: 'insp-1', threadid: 'agent-1', formId: '1797616184534', page: 'Trip', device: 'mobile', steps: [{ action: 'click', target: 'send' }], detail: null });
  assert.deepEqual(calls, [['lib_ConvertigoAssistant.AgentHostRequestResult', { threadid: 'agent-1', requestId: 'insp-1', status: 'done', report: '{"v":1,"ready":true,"text":"ok"}', reason: '', userId: 'testuser@example.com' }]]);
});

test('one inspection at a time, in order; a failure sends inspect_failed and the next one runs', async () => {
  const { view, calls, runs } = panel();
  view.forwardAgentHostRequests([inspect('insp-1', { formId: 'boom' }), inspect('insp-2')], 'agent-1');
  await settle(); await settle(); await settle(); await settle();
  assert.deepEqual(runs.map((r) => r.requestId), ['insp-1', 'insp-2']);
  assert.deepEqual(calls.map(([, p]) => [p.requestId, p.status, p.reason]), [['insp-1', 'failed', 'inspect_failed'], ['insp-2', 'done', '']]);
});

test('outside No Code Studio, or a form id that is no id, answers unsupported at once', async () => {
  for (const [options, req] of [[{ embedded: false }, inspect('insp-1')], [{}, inspect('insp-2', { formId: '../x' })]]) {
    const { view, calls, runs } = panel(options);
    view.forwardAgentHostRequests([req], 'agent-1');
    await settle();
    assert.equal(runs.length, 0);
    assert.deepEqual(calls.map(([, p]) => [p.status, p.reason]), [['failed', 'unsupported']]);
  }
});

test('a tab in the background: waiting_visible once, then the inspection runs when the user comes back', async () => {
  const { view, calls, runs, state, doc } = panel({ visibility: 'hidden' });
  view.forwardAgentHostRequests([inspect('insp-1'), inspect('insp-2')], 'agent-1');
  await settle();
  assert.equal(runs.length, 0);
  assert.deepEqual(calls.map(([, p]) => [p.requestId, p.status]), [['insp-1', 'waiting_visible']]);
  doc.fire();
  assert.equal(runs.length, 0, 'still hidden');
  state.visibility = 'visible';
  doc.fire();
  await settle(); await settle(); await settle(); await settle();
  assert.deepEqual(runs.map((r) => r.requestId), ['insp-1', 'insp-2']);
  assert.equal(doc.listeners.length, 0, 'the listener goes away');
});

test('the steps are bounded to 10 and the device is desktop unless mobile', async () => {
  const { view, runs } = panel();
  view.forwardAgentHostRequests([inspect('insp-1', { device: 'tablet', steps: new Array(14).fill({ action: 'wait' }) })], 'agent-1');
  await settle();
  assert.equal(runs[0].device, 'desktop');
  assert.equal(runs[0].steps.length, 10);
});

test('the inspection code of Page.yaml writes nothing it did not see at load and stays in the viewer of the form', () => {
  const source = pageClass();
  assert.match(source, /frame\.setAttribute\("sandbox", "allow-scripts allow-same-origin allow-forms"\)/, 'no popup, no top navigation, no modal');
  assert.match(source, /var holds = \(key: string, method: string\) => \{\n\s+if \(!guard\.on\) \{ known\[key\] = true; return false; \}\n\s+return method !== "GET" && method !== "HEAD" && !known\[key\];/);
  assert.match(source, /w\.open = function \(url: any\) \{ log\.popups\.push/);
  assert.match(source, /String\(k\) === "c8oforms\.agentMenuOpen"/, 'the viewer opens no Tigo panel of its own');
  assert.match(source, /frame\.src = new URL\(viewerPath \+ ":edit\/:i\?previewFrame=1", root\)\.href;/, 'the address is built from the form id');
  assert.match(source, /if \(request\.kind === "preview-inspect"\) \{\n\s+this\.queuePreviewInspect\(request, threadid\);/);
  const yaml = fs.readFileSync(path.join(root, '_c8oProject/mobilePages/Page.yaml'), 'utf8');
  assert.ok(yaml.includes('public async runPreviewInspect('));
});
