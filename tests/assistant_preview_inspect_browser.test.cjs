// The inspection of Page.yaml run for real in Chromium, on a fake No Code Studio page and a fake viewer served here:
// the report names the texts, the controls, the layout defects at 390 px, the errors and failed calls of the viewer,
// plays steps, and holds the write a step would send while the calls the viewer made at load go on. Skipped when
// Playwright and its Chromium are not installed.
// node --test tests/assistant_preview_inspect_browser.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { ts, pageClass } = require('./helpers/assistant-source.cjs');

let chromium = null;
try {
  ({ chromium } = require('playwright'));
} catch (_noPlaywright) {
  chromium = null;
}

const METHODS = ['runPreviewInspect', 'previewInspectPage', 'previewInspectRead', 'previewInspectDetail', 'previewInspectTracer', 'previewInspectStep'];
function viewClass() {
  const ast = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
  const members = ast.statements[0].members.filter((m) => m.name && METHODS.includes(m.name.getText(ast)));
  assert.equal(members.length, METHODS.length);
  return ts.transpileModule('window.InspectView = class InspectView { ' + members.map((m) => m.getText(ast)).join('\n') + ' };',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
}

// As the real viewer, at viewer/<form>/:edit/:i, with the base the engine writes for that depth: its relative URLs
// (scripts, icons) are those of DisplayObjects/mobile/ of C8Oforms.
const VIEWER = `<!doctype html><html><head><base href="../../../"><title>Business trip request</title><style>
body { margin: 0; font: 16px sans-serif; } .wide { width: 600px; background: #eee; } .ghost { color: #eee; background: #fff; }
</style></head><body>
<h1>Business trip request</h1>
<span id="flag"></span>
<label for="n">Full name</label><input id="n" required>
<div id="secret" style="display:flex;gap:8px;padding:12px 4px"><label for="pw">Password</label><input id="pw" type="password" name="password"></div>
<div class="wide">Total of the trip</div>
<p class="ghost">Add a file</p>
<img src="/missing.png" alt="logo" width="40" height="40">
<button id="send">send</button>
<div id="msg"></div>
<input id="qty" aria-label="Quantity"> <span id="total"></span> <button id="order">Order</button>
<div id="scroller" style="position:fixed;left:0;right:0;top:700px;bottom:56px;overflow-y:auto;background:#fff"><div style="height:100px">List</div><button style="width:200px;height:30px">Print</button></div>
<nav style="position:fixed;left:0;right:0;bottom:0;height:56px;background:#ddd"><button style="width:100%;height:56px">Tab</button></nav>
<img id="partner" alt="partner" width="40" height="40">
<script src="app.js" defer></script>
</body></html>`;
// The code of the viewer, as the real one loads it: a deferred script (Ionic modules), run after the frame is hooked.
const APP = `console.error("TypeError: x is undefined");
document.getElementById("partner").src = "http://localhost:" + location.port + "/partner-logo.png";
fetch("assets/images/svg/lucide/menu.svg").then(function (r) { document.getElementById("flag").setAttribute("data-icon", String(r.status)); });
var xhr = new XMLHttpRequest(); xhr.open("GET", "assets/images/svg/lucide/chevron-down.svg"); xhr.send();
document.getElementById("flag").textContent = "panel:" + sessionStorage.getItem("c8oforms.agentMenuOpen");
// As the viewer of C8Oforms: its answers, its flows run step by step, a formula, a submit that computes then sends
var answers = { qty: { type: "text", value: "" }, price: { type: "text", value: "12.5" }, total: { type: "text", value: "" } };
window.ro = {
  form: { flows: [
    { id: "f1", name: "Send order", elements: [{ name: "computeTotal", type: "business_logic" }, { name: "sendOrder", type: "submit" }] },
    { id: "f2", name: "Keep offline", elements: [{ name: "queue", type: "offline" }] }
  ], formulaire: [{ name: "btn_order", type: "button", flow: "f1", config: { label: "Order" } }] },
  formsSubmit: answers,
  actions: {},
  getRuntimeFieldValue: function (name) { return answers[name] && answers[name].value; },
  computeVariable: async function (findVars, variables) { Object.keys(findVars).forEach(function (k) { variables[k] = Number(answers.qty.value) * Number(answers.price.value); }); return variables; },
  executeStep: async function (step, submitActions, executeSubmit) {
    if (step.type === "business_logic") { var v = {}; await this.computeVariable({ selfVar: "qty * price" }, v, step); this.actions[step.name] = { value: v.selfVar }; }
    if (step.type === "submit") {
      submitActions.submit = (submitActions.submit || []).concat([{ name: step.name, actions: { "lib_BaseRow.forms_create": { enabled: true, vars: { amount: answers.total.value, password: "s3cret-pw" } } } }]);
      if (executeSubmit) { await window.api.c8o.callJsonObject("C8Oforms.APIV2_Execute_Sequences", { doc: JSON.stringify([{ item: { actions: submitActions } }]) }); }
    }
    if (step.type === "offline") { await window.api.c8o.callJsonObject("fs://c8oforms_response_fs.post", { answer: answers.total.value }); }
  },
  executeFlow: async function (item, executeSubmit) {
    if (executeSubmit === undefined) { executeSubmit = true; }
    var flow = this.form.flows.find(function (f) { return f.id === item.flow; });
    var submitActions = {};
    try { for (var i = 0; i < flow.elements.length; i++) { await this.executeStep(flow.elements[i], submitActions, executeSubmit); } return submitActions; }
    catch (e) { console.error("an error occurred while executing flow", String(e && e.message || e)); }
  }
};
document.getElementById("qty").addEventListener("input", function () {
  answers.qty.value = this.value;
  answers.total.value = String(Number(this.value) * Number(answers.price.value));
  document.getElementById("total").textContent = answers.total.value;
});
document.getElementById("order").onclick = function () { window.ro.executeFlow({ flow: "f1" }); };
fetch("/projects/C8Oforms/.json", { method: "POST", body: "__sequence=Load" }).then(function () {
  window.api = { c8o: { callJsonObject: function (requestable, params) { return fetch("/projects/C8Oforms/.json", { method: "POST", body: "__sequence=" + requestable.split(".").pop() }); } },
    page: { ready: true, pages: [{ index: 0, pageTechName: "Trip", name: "Trip" }, { index: 1, pageTechName: "Done", name: "Thanks" }] },
    router: { currentIndex: 0, navigateAtIndex: function (i) { window.api.router.currentIndex = i; document.querySelector("h1").textContent = i === 1 ? "Thanks" : "Business trip request"; return Promise.resolve(); } } };
  if (window.installDebug) { window.installDebug(); }
});
document.getElementById("send").onclick = function () {
  var name = document.getElementById("n").value;
  if (!name) { document.getElementById("msg").textContent = "This field must be filled."; return; }
  fetch("/projects/C8Oforms/.json", { method: "POST", body: "__sequence=Save&name=" + encodeURIComponent(name) })
    .then(function () { document.getElementById("msg").textContent = "Saved"; }, function () { document.getElementById("msg").textContent = "Not saved"; });
};
document.getElementById("n").addEventListener("input", function () { document.getElementById("msg").textContent = ""; });
`;
// C8Oforms 2.4.1 (#2219), as the viewer of a draft's preview has it: api.debug tells each step, each value computed, each
// flow error, and dry-runs the steps that send or leave the page; window.ro stays.
const DEBUG = `
(function () {
  var ro = window.ro, local = { tracer: null, dry: false }, stack = [];
  var emit = function (e) { if (typeof local.tracer === "function") { try { local.tracer(e); } catch (x) {} } };
  var top = function () { return stack.length ? stack[stack.length - 1] : null; };
  ro.form.flows[0].elements[0].id = "s11"; ro.form.flows[0].elements[1].id = "s12"; ro.form.flows[1].elements[0].id = "s21";
  ro.form.flows.push({ id: "f3", name: "Next page", elements: [{ id: "s31", name: "goNext", type: "push_page", config: { targetPage: "Done" } }] });
  ro.form.flows.push({ id: "f4", name: "Go next", elements: [{ id: "s41", name: "goOn", type: "push_page", config: { targetPage: "__c8o_next" } }] });
  var compute = ro.computeVariable, step0 = ro.executeStep;
  ro.computeVariable = async function (findVars, variables, item) {
    var r = await compute.apply(this, arguments);
    Object.keys(findVars).forEach(function (k) { emit({ phase: "expr", flowId: top(), item: item && item.id || null, name: item && item.name || null, key: k, value: variables[k] }); });
    return r;
  };
  ro.executeStep = async function (step, submitActions, executeSubmit) {
    var t = { flowId: top(), stepId: step.id, name: step.name, type: step.type }, error = null;
    emit(Object.assign({ phase: "start" }, t));
    var skipped = local.dry && ["submit", "push_page", "push_app", "reload_app", "export_page"].indexOf(step.type) >= 0;
    try {
      if (skipped) {
        emit(Object.assign({ phase: "skipped" }, t));
        if (step.type === "submit") {
          var vars = { amount: answers.total.value, password: "s3cret-pw" };
          Object.keys(vars).forEach(function (k) { emit({ phase: "expr", flowId: top(), item: step.id, name: step.name, key: k, value: vars[k] }); });
          submitActions.submit = (submitActions.submit || []).concat([{ name: step.name, actions: { "lib_BaseRow.forms_create": { enabled: true, vars: vars } } }]);
        }
      } else if (step.type === "push_page") { await window.api.router.navigateAtIndex(1); }
      else { await step0.apply(this, arguments); }
    } catch (e) { error = String(e && e.message || e); throw e; }
    finally { emit(Object.assign({ phase: "end", value: this.actions[step.name] ? this.actions[step.name].value : undefined, error: error }, t)); }
  };
  ro.executeFlow = async function (item, executeSubmit) {
    if (executeSubmit === undefined) { executeSubmit = true; }
    var flow = this.form.flows.find(function (f) { return f.id === item.flow; });
    var submitActions = {};
    stack.push(item.flow);
    try { for (var i = 0; i < flow.elements.length; i++) { await this.executeStep(flow.elements[i], submitActions, executeSubmit); } return submitActions; }
    catch (e) { emit({ phase: "flowError", flowId: item.flow, error: String(e && e.message || e) }); console.error("an error occurred while executing flow", String(e && e.message || e)); }
    finally { stack.pop(); }
  };
  // a formula of the page computed on a fill, outside any flow
  document.getElementById("qty").addEventListener("input", function () {
    if (isNaN(Number(this.value))) { emit({ phase: "expr", flowId: null, item: "i_total", name: "total", key: "selfVar", error: "TypeError: not a number" }); }
  });
  window.installDebug = function () {
    Object.defineProperty(window.api, "debug", { configurable: true, enumerable: false, writable: false, value: Object.freeze({
      trace: function (fn) { local.tracer = typeof fn === "function" ? fn : null; },
      dryRun: function (on) { local.dry = !!on; return local.dry; },
      runFlow: async function (idOrName) {
        var f = ro.form.flows.find(function (x) { return String(x.id) === String(idOrName); }) || ro.form.flows.find(function (x) { return x.name === idOrName; });
        if (!f) { throw new Error("api.debug.runFlow: no flow " + JSON.stringify(String(idOrName))); }
        var r = await ro.executeFlow({ flow: f.id }, false);
        return { flowId: f.id, ok: r !== undefined, submitActions: JSON.parse(JSON.stringify(r || {})) };
      }
    }) });
  };
})();
`;

function serve() {
  const received = [];
  const state = { debug: false };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push(req.method + ' ' + req.url + (body ? ' ' + body : ''));
      if (req.url.startsWith('/projects/C8Oforms/DisplayObjects/mobile/assets/')) {
        res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg"/>');
      } else if (req.url.endsWith('/app.js')) {
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(state.debug ? APP + DEBUG : APP);
      } else if (req.url.startsWith('/projects/C8Oforms/DisplayObjects/mobile/viewer/1797616184534/')) {
        res.writeHead(200, { 'content-type': 'text/html' }).end(VIEWER);
      } else if (req.url === '/projects/C8Oforms/DisplayObjects/mobile/index.html') {
        // No Code Studio, with the Tigo panel in its frame
        res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><body><p>No Code Studio</p>' +
          '<iframe class="agent-assistant-frame" src="/projects/lib_ConvertigoAssistant/DisplayObjects/mobile/panel.html"></iframe></body></html>');
      } else if (req.url === '/projects/lib_ConvertigoAssistant/DisplayObjects/mobile/panel.html') {
        res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><body><p>Tigo</p></body></html>');
      } else if (req.url === '/projects/C8Oforms/.json') {
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      } else {
        res.writeHead(404).end();
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, received, state, port: server.address().port })));
}

test('the panel inspects a viewer in Chromium: texts, controls, layout, errors, steps, and the write held', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try {
    browser = await chromium.launch();
  } catch (_noBundledChromium) {
    try {
      // the Chrome of the machine when the Chromium of this Playwright is not downloaded
      browser = await chromium.launch({ channel: 'chrome', headless: true });
    } catch (e) {
      t.skip('no Chromium for Playwright: ' + String(e.message).split('\n')[0]);
      return;
    }
  }
  const { server, received, state, port } = await serve();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto('http://127.0.0.1:' + port + '/projects/C8Oforms/DisplayObjects/mobile/index.html');
    await page.evaluate(() => sessionStorage.setItem('c8oforms.agentMenuOpen', 'true'));
    const panelFrame = page.frames().find((f) => /panel\.html$/.test(f.url()));
    await panelFrame.waitForLoadState();
    await panelFrame.addScriptTag({ content: viewClass() });
    // the code runs in the panel and puts the viewer in No Code Studio's document, as previewInspectHost chooses
    const inspect = (steps, inPanel, detail) => panelFrame.evaluate(([steps, inPanel, detail]) => new window.InspectView().runPreviewInspect({ requestId: 'insp-1', formId: '1797616184534', page: '', device: 'mobile', steps, detail },
      inPanel ? { win: window, doc: document } : { win: window.parent, doc: window.parent.document }), [steps, !!inPanel, detail || null]);
    // a first call reads the page and its refs, a second one plays steps that name them
    const first = await inspect([]);
    assert.equal(first.hookedLate, false, 'a first load is hooked before the code of the viewer');
    assert.ok(first.console.some((c) => c.level === 'error' && /x is undefined/.test(c.text)), JSON.stringify(first.console));
    const sendRef = first.tree.find((n) => n.role === 'button' && n.name === 'send').ref;
    const report = await inspect([{ action: 'click', target: 'send' }, { action: 'fill', target: 'Full name', value: 'Ada' }, { action: 'click', target: sendRef }, { action: 'page', target: 'Thanks' }, { action: 'click', target: 'Nope' }]);
    assert.deepEqual(report.tree.map((n) => n.ref), first.tree.map((n) => n.ref), 'the same refs from one call to the next');
    assert.equal(report.steps[2].tree.find((n) => n.role === 'button').ref, sendRef, 'a ref holds through the steps');
    assert.equal(report.ready, true);
    assert.deepEqual(report.viewport, { width: 390, height: 844 });
    assert.match(report.text, /Business trip request/);
    assert.match(report.text, /panel:null/, 'the viewer does not see the Tigo panel of the tab');
    const lines = report.tree.map((n) => n.ref + ' ' + n.role + ' ' + n.name + (n.required ? ' required' : ''));
    assert.ok(lines.includes('e0 heading Business trip request'), lines.join(' | '));
    assert.ok(lines.some((l) => / textbox Full name required$/.test(l)), lines.join(' | '));
    assert.ok(lines.some((l) => / button send$/.test(l)), lines.join(' | '));
    const kinds = report.issues.map((i) => i.kind);
    assert.ok(kinds.includes('page_wider_than_screen'), kinds.join());
    assert.ok(report.issues.some((i) => i.kind === 'beyond_right_edge' && i.text === 'Total of the trip' && i.overflowPx === 210), JSON.stringify(report.issues));
    assert.ok(report.issues.some((i) => i.kind === 'low_contrast' && i.text === 'Add a file'), JSON.stringify(report.issues));
    assert.ok(kinds.includes('broken_image'), kinds.join());
    assert.ok(report.failedCalls.some((f) => f.url === '/missing.png' && f.status === 404), JSON.stringify(report.failedCalls));
    // the wrappers of the inspection resolve the viewer's relative URLs against the viewer, never against the panel
    assert.ok(!report.failedCalls.some((f) => /lucide/.test(f.url)), JSON.stringify(report.failedCalls));
    // a file of another site keeps its host; one of the application its path
    assert.ok(report.failedCalls.some((f) => /^http:\/\/localhost:\d+\/partner-logo\.png$/.test(f.url)), JSON.stringify(report.failedCalls));
    // the button scrolled out of its list is not under the tab bar
    assert.ok(!report.issues.some((i) => i.kind === 'controls_overlap'), JSON.stringify(report.issues.filter((i) => i.kind === 'controls_overlap')));
    assert.ok(!received.some((r) => /lib_ConvertigoAssistant\/.*lucide/.test(r)), received.filter((r) => /lucide/.test(r)).join(' | '));
    assert.equal(received.filter((r) => /C8Oforms\/DisplayObjects\/mobile\/assets\/images\/svg\/lucide\/menu\.svg/.test(r)).length >= 2, true, 'the icon of each load, under the base of the viewer');
    assert.equal(received.filter((r) => /C8Oforms\/DisplayObjects\/mobile\/assets\/images\/svg\/lucide\/chevron-down\.svg/.test(r)).length >= 2, true, 'the XHR of each load, under the base of the viewer');
    const [empty, fill, send, thanks, nope] = report.steps;
    assert.deepEqual(empty.appeared, ['This field must be filled.']);
    assert.equal(fill.ok, true);
    assert.deepEqual(fill.disappeared, ['This field must be filled.']);
    assert.deepEqual(send.held, ['POST /projects/C8Oforms/.json#Save'], JSON.stringify(send));
    assert.deepEqual(send.appeared, ['Not saved']);
    assert.equal(thanks.page.pageTechName, 'Done');
    assert.ok(thanks.appeared.includes('Thanks'));
    assert.match(nope.error, /No control named or numbered "Nope"/);
    assert.ok(!received.some((r) => /__sequence=Save/.test(r)), 'the write never left the browser');
    assert.equal(received.filter((r) => /__sequence=Load/.test(r)).length >= 2, true, 'the call of each load went on');
    assert.equal(await page.evaluate(() => document.querySelectorAll('iframe').length), 1, 'the frame of the viewer is removed, the panel stays');
    // the detail of elements after the steps: HTML with the secret masked, computed styles, the boxes around
    const detailed = await inspect([{ action: 'fill', target: 'Password', value: 'hunter2' }], false, { targets: ['Password', sendRef, 'Nope'], parents: 2 });
    const [secret, button, missing] = detailed.details;
    assert.equal(secret.tag, 'input');
    assert.match(secret.html, /type="password"/);
    assert.match(secret.html, /value="•••"/);
    assert.ok(!JSON.stringify(detailed).includes('hunter2'), 'a secret value never leaves the browser');
    assert.equal(secret.masked, 1);
    assert.equal(secret.styles.display, 'block', 'a flex item is blockified');
    assert.equal(secret.styles.box.length, 4);
    assert.equal(secret.parents[0].id, 'secret');
    assert.equal(secret.parents[0].styles.display, 'flex');
    assert.equal(secret.parents[0].styles.gap, '8px');
    assert.equal(secret.parents[0].styles.padding, '12px 4px');
    assert.equal(secret.parents[1].tag, 'body');
    assert.equal(button.ref, sendRef);
    assert.match(button.html, /^<button id="send">send<\/button>$/);
    assert.ok(button.styles.fontSize, JSON.stringify(button.styles));
    assert.match(missing.error, /No element "Nope"/);
    // a dry run: the values a fill computes, the steps of a flow and its formula, the answers computed and never sent
    const dry = await inspect([{ action: 'fill', target: 'Quantity', value: '3' }, { action: 'click', target: 'Order' }, { action: 'run', target: 'Keep offline' }, { action: 'run', target: 'Nothing' }]);
    const [qty, order, offline, nothing] = dry.steps;
    assert.equal(dry.trace, 'flows');
    assert.deepEqual(qty.values, { qty: '3', total: '37.5' }, JSON.stringify(qty));
    assert.equal(order.flows[0].flow, 'Send order', JSON.stringify(order));
    assert.equal(order.flows[0].steps, 2);
    assert.deepEqual(order.flowSteps.map((x) => x.name + ':' + x.type), ['computeTotal:business_logic', 'sendOrder:submit']);
    assert.equal(order.flowSteps[0].value, '37.5');
    assert.equal(order.flowSteps[0].vars.selfVar, '37.5');
    const vars = order.flows[0].notSent[0].actions['lib_BaseRow.forms_create'].vars;
    assert.equal(vars.amount, '37.5');
    assert.equal(vars.password, '•••', 'a secret of a payload is masked');
    assert.ok(!order.flows[0].failed, JSON.stringify(order.flows[0]));
    assert.ok(!received.some((r) => /APIV2_Execute_Sequences/.test(r)), 'the answers were never sent');
    assert.match(offline.held.join(), /fs:\/\/c8oforms_response_fs\.post/);
    assert.equal(offline.flows[0].failed, true);
    assert.equal(offline.calls[0].params.answer, '37.5');
    assert.match(nothing.error, /No button with a flow nor flow named "Nothing"/);
    assert.ok(!order.flowSteps.some((x) => x.skipped), 'window.ro skips no step');
    // with api.debug (C8Oforms 2.4.1): the same reads from its events, its dry run, runFlow, a formula failing on a fill
    state.debug = true;
    const viaDebug = await inspect([{ action: 'fill', target: 'Quantity', value: '4' }, { action: 'click', target: 'Order' }, { action: 'run', target: 'Send order' },
      { action: 'run', target: 'Next page' }, { action: 'run', target: 'Keep offline' }, { action: 'run', target: 'Nothing' }, { action: 'fill', target: 'Quantity', value: 'abc' },
      { action: 'run', target: 'Go next' }]);
    state.debug = false;
    const [q4, clicked, sendRun, next, kept, none, bad, goOn] = viaDebug.steps;
    assert.equal(viaDebug.trace, 'flows');
    assert.deepEqual(q4.values, { qty: '4', total: '50' }, JSON.stringify(q4));
    assert.equal(clicked.flows[0].flow, 'Send order', JSON.stringify(clicked));
    assert.equal(clicked.flows[0].steps, 2);
    assert.deepEqual(clicked.flowSteps.map((x) => x.name + ':' + x.type), ['computeTotal:business_logic', 'sendOrder:submit']);
    assert.equal(clicked.flowSteps[0].value, '50');
    assert.equal(clicked.flowSteps[0].vars.selfVar, '50');
    assert.equal(clicked.flowSteps[1].skipped, 'dry run', 'the events of api.debug, not window.ro');
    assert.equal(clicked.flows[0].notSent[0].step, 'sendOrder');
    assert.equal(clicked.flows[0].notSent[0].vars.amount, '50');
    assert.equal(clicked.flows[0].notSent[0].vars.password, '•••', 'a secret of what a submit computes is masked');
    assert.equal(sendRun.flows[0].notSent[0].actions['lib_BaseRow.forms_create'].vars.amount, '50', 'runFlow answers what it would have sent');
    assert.equal(sendRun.flows[0].notSent[0].actions['lib_BaseRow.forms_create'].vars.password, '•••');
    assert.equal(next.flowSteps[0].skipped, 'dry run');
    assert.equal(next.page.pageTechName, 'Trip', 'a step that leaves the page is skipped');
    assert.deepEqual(next.wouldOpen, [{ page: 2, name: 'Thanks', pageTechName: 'Done' }], 'the page it would have opened, read in the step');
    assert.deepEqual(next.flowSteps[0].opens, { page: 2, name: 'Thanks', pageTechName: 'Done' });
    assert.deepEqual(goOn.wouldOpen, [{ page: 2, name: 'Thanks', pageTechName: 'Done', relative: 'next' }], 'the next page, from the current one');
    assert.equal(clicked.wouldOpen, undefined, 'no page for a flow that opens none');
    assert.match(kept.held.join(), /fs:\/\/c8oforms_response_fs\.post/);
    assert.equal(kept.flows[0].failed, true);
    assert.match(kept.flows[0].error, /Not sent: Tigo inspects the preview read-only/);
    assert.match(none.error, /No button with a flow nor flow named "Nothing"/);
    assert.deepEqual(bad.flowSteps, [{ name: 'total', type: 'formula', key: 'selfVar', error: 'TypeError: not a number' }]);
    assert.ok(!JSON.stringify(viaDebug).includes('s3cret-pw'), 'a secret never leaves the browser');
    assert.ok(!received.some((r) => /APIV2_Execute_Sequences/.test(r)), 'the answers were never sent with api.debug either');
    // No Code Studio out of reach: the viewer goes in the panel's own document, at the address of C8Oforms
    const alone = await inspect([], true);
    assert.equal(alone.ready, true);
    assert.ok(!alone.failedCalls.some((f) => /lucide/.test(f.url)), JSON.stringify(alone.failedCalls));
    assert.equal(await page.evaluate(() => sessionStorage.getItem('c8oforms.agentMenuOpen')), 'true', 'the mark of the Tigo panel is put back');
    assert.ok(report.timings.total < 20000, String(report.timings.total));
  } finally {
    await browser.close();
    server.close();
  }
});
