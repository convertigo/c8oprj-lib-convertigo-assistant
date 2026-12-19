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

const METHODS = ['runPreviewInspect', 'previewInspectPage', 'previewInspectRead', 'previewInspectStep'];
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
<div class="wide">Total of the trip</div>
<p class="ghost">Add a file</p>
<img src="/missing.png" alt="logo" width="40" height="40">
<button id="send">send</button>
<div id="msg"></div>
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
fetch("/projects/C8Oforms/.json", { method: "POST", body: "__sequence=Load" }).then(function () {
  window.api = { page: { ready: true, pages: [{ index: 0, pageTechName: "Trip", name: "Trip" }, { index: 1, pageTechName: "Done", name: "Thanks" }] },
    router: { currentIndex: 0, navigateAtIndex: function (i) { window.api.router.currentIndex = i; document.querySelector("h1").textContent = i === 1 ? "Thanks" : "Business trip request"; return Promise.resolve(); } } };
});
document.getElementById("send").onclick = function () {
  var name = document.getElementById("n").value;
  if (!name) { document.getElementById("msg").textContent = "This field must be filled."; return; }
  fetch("/projects/C8Oforms/.json", { method: "POST", body: "__sequence=Save&name=" + encodeURIComponent(name) })
    .then(function () { document.getElementById("msg").textContent = "Saved"; }, function () { document.getElementById("msg").textContent = "Not saved"; });
};
document.getElementById("n").addEventListener("input", function () { document.getElementById("msg").textContent = ""; });
`;

function serve() {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push(req.method + ' ' + req.url + (body ? ' ' + body : ''));
      if (req.url.startsWith('/projects/C8Oforms/DisplayObjects/mobile/assets/')) {
        res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg"/>');
      } else if (req.url.endsWith('/app.js')) {
        res.writeHead(200, { 'content-type': 'text/javascript' }).end(APP);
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
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, received, port: server.address().port })));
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
  const { server, received, port } = await serve();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto('http://127.0.0.1:' + port + '/projects/C8Oforms/DisplayObjects/mobile/index.html');
    await page.evaluate(() => sessionStorage.setItem('c8oforms.agentMenuOpen', 'true'));
    const panelFrame = page.frames().find((f) => /panel\.html$/.test(f.url()));
    await panelFrame.waitForLoadState();
    await panelFrame.addScriptTag({ content: viewClass() });
    // the code runs in the panel and puts the viewer in No Code Studio's document, as previewInspectHost chooses
    const inspect = (steps, inPanel) => panelFrame.evaluate(([steps, inPanel]) => new window.InspectView().runPreviewInspect({ requestId: 'insp-1', formId: '1797616184534', page: '', device: 'mobile', steps },
      inPanel ? { win: window, doc: document } : { win: window.parent, doc: window.parent.document }), [steps, !!inPanel]);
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
