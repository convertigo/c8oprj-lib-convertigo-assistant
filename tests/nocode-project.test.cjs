// Tigo No Code in project-manager mode, stage 1: the requests, decisions, validations and go of one user on one
// application, kept by the Assistant (js/nocode_project.js). The MCP half (the four shared tools) is tested in
// lib_ConvertigoMCP.
// node --test tests/nocode-project.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'js', 'nocode_project.js'), 'utf8');

// A small java.io / java.nio over Node's fs, enough for the engine side.
function fakePackages() {
  class JString {
    constructor(value, charset) { this.text = Buffer.isBuffer(value) ? value.toString('utf8') : String(value); }
    getBytes() { return Buffer.from(this.text, 'utf8'); }
    toString() { return this.text; }
  }
  class JPath { constructor(p) { this.p = p; } }
  class JFile {
    constructor(parent, child) {
      this.p = child === undefined ? String(parent) : path.join(parent instanceof JFile ? parent.p : String(parent), String(child));
    }
    getPath() { return this.p; }
    getName() { return path.basename(this.p); }
    getParentFile() { const d = path.dirname(this.p); return d === this.p ? null : new JFile(d); }
    getCanonicalFile() { return new JFile(path.resolve(this.p)); }
    isDirectory() { try { return fs.statSync(this.p).isDirectory(); } catch (e) { return false; } }
    isFile() { try { return fs.statSync(this.p).isFile(); } catch (e) { return false; } }
    exists() { return fs.existsSync(this.p); }
    mkdirs() { fs.mkdirSync(this.p, { recursive: true }); return true; }
    length() { return fs.statSync(this.p).size; }
    listFiles() { return this.isDirectory() ? fs.readdirSync(this.p).map(n => new JFile(this.p, n)) : null; }
    delete() { try { fs.rmSync(this.p, { recursive: false }); return true; } catch (e) { try { fs.rmdirSync(this.p); return true; } catch (e2) { return false; } } }
    toPath() { return new JPath(this.p); }
    toString() { return this.p; }
    static createTempFile(prefix, suffix, dir) { const f = new JFile(dir, prefix + Math.random().toString(36).slice(2) + suffix); fs.writeFileSync(f.p, ''); return f; }
  }
  const locks = new Set();
  return {
    java: {
      io: {
        File: JFile,
        RandomAccessFile: class {
          constructor(file) { this.file = file.p; fs.writeFileSync(this.file, ''); }
          getChannel() {
            const file = this.file;
            return {
              tryLock() { if (locks.has(file)) return null; locks.add(file); return { release() { locks.delete(file); } }; },
              close() {}
            };
          }
        }
      },
      lang: { String: JString, Thread: { sleep() {} } },
      nio: {
        file: {
          Files: {
            readAllBytes: p => fs.readFileSync(p.p),
            write: (p, bytes) => fs.writeFileSync(p.p, bytes),
            move: (a, b) => fs.renameSync(a.p, b.p)
          },
          StandardCopyOption: { ATOMIC_MOVE: 'ATOMIC_MOVE', REPLACE_EXISTING: 'REPLACE_EXISTING' }
        },
        charset: { StandardCharsets: { UTF_8: 'UTF-8' } }
      }
    },
    locks
  };
}

function load() {
  const box = { Packages: fakePackages() };
  vm.runInNewContext(source, box);
  return { api: box.C8O.nocodeProject, Packages: box.Packages };
}

const { api } = load();
const plain = value => JSON.parse(JSON.stringify(value));
// values made in the vm realm: compared as plain JSON
const deq = (actual, expected, message) => assert.deepEqual(plain(actual), plain(expected), message);
const T0 = Date.parse('2026-12-10T22:00:00Z');
const at = minutes => T0 + minutes * 60000;

function withRequests() {
  const project = api.empty('4521', T0);
  api.applyCall(project, { tool: 'mcp__convertigo__nocode-requests-update', callId: 'c1', runId: 'run1', conversationId: 'conv1', answer: {
    status: 'ok',
    requests: [
      { id: 'r7k2p', title: 'Ajouter le motif d’absence', status: 'not_started', page: 'Demande' },
      { id: 'r2b8c', title: 'Boutons Valider et Refuser pour le manager', status: 'in_progress', page: 'Validation' },
      { id: 'r5t1z', title: 'Afficher le solde de congés', status: 'in_progress', page: 'Demande', attachment: 'capture.png' },
      { id: 'r6y3w', title: 'Calculer la date de retour', status: 'not_started', after: 'r5t1z', page: 'Demande' }
    ],
    created: ['r7k2p', 'r2b8c', 'r5t1z', 'r6y3w'], next: '...'
  } }, at(1));
  return project;
}

function askDecision(project, callId, runId, id = 'd4m1q') {
  return api.applyCall(project, { tool: 'Convertigo_nocode-decision-ask', callId, runId, conversationId: 'conv1', answer: JSON.stringify({
    status: 'ok', id, question: 'Motif d’absence : une liste fixe ou un texte libre ?', why: 'Votre réponse change la page Demande.',
    topic: 'Motif d’absence', requestId: 'r7k2p',
    options: [
      { label: 'Liste fixe : Congés payés, RTT, Maladie, Sans solde', short: 'liste fixe', recommended: true },
      { label: 'Texte libre', short: 'texte libre' },
      { label: 'Liste fixe et précision libre' }
    ]
  }) }, at(2));
}

test('formId: only a C8Oforms application id ever reaches a path', () => {
  for (const ok of ['1', '4521', '12345678901234567890']) assert.equal(api.validFormId(ok), true, ok);
  for (const bad of [undefined, null, '', ' 12', '12 ', '..', '../1', '1/2', '1\\2', '12a', 'published_12', '%2e%2e',
    '1\u0000', '123456789012345678901', '-1', '1.5', 'C8Oreserved_x']) {
    assert.equal(api.validFormId(bad), false, JSON.stringify(bad));
  }
});

test('the engine refuses an invalid formId before building any path, and keeps each user in their folder', () => {
  const { api: engineSide } = load();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-'));
  const host = { callerRefusal: () => null, writeRefusal: () => null, userDirectory: () => null, now: () => T0 };
  const Packages = fakePackages();
  const box = { Packages };
  vm.runInNewContext(source, box);
  const pm = box.C8O.nocodeProject;
  host.userDirectory = () => new Packages.java.io.File(path.join(dir, 'users', 'alice'));
  for (const bad of ['../bob', '..', '1/../../x', '']) {
    const read = pm.handleState(host, { formId: bad });
    assert.equal(read.ok, false);
    assert.equal(read.error.code, 'invalid_form_id');
    const write = pm.handleAction(host, { formId: bad, action: 'clear' });
    assert.equal(write.error.code, 'invalid_form_id');
  }
  assert.equal(fs.existsSync(path.join(dir, 'users')), false, 'nothing created for a refused id');
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(engineSide);
});

test('requests: created and updated by id, once per call, a failed call changes nothing', () => {
  const project = withRequests();
  deq(project.requests.map(r => r.id), ['r7k2p', 'r2b8c', 'r5t1z', 'r6y3w']);
  assert.equal(project.requests[2].attachment.name, 'capture.png');
  assert.equal(project.requests[2].attachment.conversationId, 'conv1');
  const again = api.applyCall(project, { tool: 'nocode-requests-update', callId: 'c1', answer: { status: 'ok', requests: [{ id: 'r7k2p', title: 'X', status: 'done' }] } }, at(3));
  assert.equal(again.reason, 'already_applied');
  assert.equal(project.requests[0].title, 'Ajouter le motif d’absence');
  const failed = api.applyCall(project, { tool: 'nocode-requests-update', callId: 'c2', answer: { status: 'error', error: { code: 'x' } } }, at(3));
  assert.equal(failed.applied, false);
  api.applyCall(project, { tool: 'mcp_Convertigo.nocode_requests_update', callId: 'c3', answer: { status: 'ok', requests: [{ id: 'r5t1z', status: 'done' }] } }, at(4));
  const solde = project.requests.find(r => r.id === 'r5t1z');
  assert.equal(solde.status, 'done');
  assert.equal(solde.title, 'Afficher le solde de congés', 'a field left out keeps its value');
  assert.ok(solde.doneAt);
  assert.equal(api.applyCall(project, { tool: 'nocode-form-get', callId: 'c4', answer: { status: 'ok' } }).reason, 'not_a_project_tool');
});

test('a decision: one card per turn, the request waits, a choice answers it once', () => {
  const project = withRequests();
  askDecision(project, 'c5', 'run2', 'd1aaaa');
  askDecision(project, 'c6', 'run2', 'd4m1q');
  deq(project.decisions.map(d => [d.id, d.state]), [['d1aaaa', 'replaced'], ['d4m1q', 'open']]);
  assert.equal(project.decisions[1].options[0].recommended, true);
  const view = api.view(project);
  assert.equal(view.groups.waiting[0].id, 'r7k2p');
  assert.equal(view.groups.waiting[0].decisionId, 'd4m1q');
  assert.equal(view.counts.waiting, 1);
  const answer = api.click(project, { action: 'decide', decisionId: 'd4m1q', option: 1 }, at(5));
  assert.equal(answer.ok, true);
  assert.equal(answer.message, 'Liste fixe : Congés payés, RTT, Maladie, Sans solde');
  assert.equal(answer.line, 'This message answers decision d4m1q: option 1 "Liste fixe : Congés payés, RTT, Maladie, Sans solde" (recommended).');
  assert.equal(api.click(project, { action: 'decide', decisionId: 'd4m1q', option: 2 }, at(6)).error.code, 'stale_card');
  const changed = api.click(project, { action: 'change', decisionId: 'd4m1q', option: 2 }, at(7));
  assert.match(changed.line, /^This message changes decision d4m1q: from "Liste fixe : .*" to "Texte libre"\.$/);
  const journal = api.journal(project);
  deq(journal.map(e => e.kind), ['changed', 'decided']);
  assert.equal(api.click(project, { action: 'decide', decisionId: 'dzzzzz', option: 1 }).error.code, 'unknown_card');
  assert.equal(api.click(project, { action: 'decide_own', decisionId: 'd4m1q', text: '' }).error.code, 'stale_card');
});

test('put off: the question stays waiting, the next turn is told once; own words answer it', () => {
  const project = withRequests();
  askDecision(project, 'c5', 'run2');
  const later = api.click(project, { action: 'put_off', decisionId: 'd4m1q' }, at(5));
  deq([later.message, later.line], ['', '']);
  assert.equal(api.view(project).groups.waiting[0].putOff, true);
  const waiting = api.pendingLines(project);
  deq(waiting.lines, ['Decision d4m1q put off by the user: do not ask it again unless the user brings it back.']);
  assert.equal(api.confirmDelivered(project, waiting.cards, waiting.lines), 1);
  deq(api.pendingLines(project).lines, [], 'told once');
  assert.equal(api.click(project, { action: 'decide_own', decisionId: 'd4m1q', text: '   ' }).error.code, 'empty_answer');
  const own = api.click(project, { action: 'decide_own', decisionId: 'd4m1q', text: 'Une liste, mais avec Autre' }, at(8));
  assert.equal(own.message, 'Une liste, mais avec Autre');
  assert.equal(own.line, "This message answers decision d4m1q in the user's own words.");
});

test('a validation: Valider makes the request done, Retoucher sends it back with the user’s words', () => {
  const project = withRequests();
  api.applyCall(project, { tool: 'nocode-validation-ask', callId: 'c7', runId: 'run3', answer: {
    status: 'ok', id: 'v8k2c', requestId: 'r2b8c', page: { name: 'Validation', pageTechName: 'validation_page' },
    after: { url: 'viewer/4521/:edit/:i?previewFrame=1&previewPage=validation_page' },
    before: { url: 'viewer/published_4521/:edit/:i?previewFrame=1&previewPage=validation_page', version: '2' }
  } }, at(3));
  assert.equal(api.view(project).groups.waiting[0].validationId, 'v8k2c');
  assert.equal(project.validations[0].page.techName, 'validation_page');
  assert.equal(project.validations[0].beforeVersion, '2');
  assert.equal(api.click(project, { action: 'retouch', validationId: 'v8k2c', text: '' }).error.code, 'empty_answer');
  const ok = api.click(project, { action: 'validate', validationId: 'v8k2c', text: 'C’est validé.' }, at(4));
  assert.equal(ok.line, 'This message validates v8k2c (request r2b8c): it is done.');
  assert.equal(project.requests.find(r => r.id === 'r2b8c').status, 'done');
  assert.equal(api.view(project).groups.done[0].id, 'r2b8c');
  assert.equal(api.click(project, { action: 'retouch', validationId: 'v8k2c', text: 'plus grand' }).error.code, 'stale_card');
  assert.equal(api.journal(project)[0].kind, 'validated');
});

test('the go: counts only are kept, never the accounts; the click carries the access key; unavailable carries none', () => {
  const project = withRequests();
  api.applyCall(project, { tool: 'nocode-publish-ask', callId: 'c8', answer: {
    status: 'ok', id: 'p3n7d', rev: '45-abc',
    access: { status: 'computed', key: 'k1f00d', losing: [{ who: 'bob@corp.example', kind: 'user', roles: ['shared'] }], losingCount: 1,
      gaining: [{ who: 'ines.t@corp.example', kind: 'user', roles: ['edit'] }], gainingCount: 1, reach: { users: 12, groups: 2, anyone: false } },
    version: '3', current: { version: '2', access: 'authenticated' }, validation: { errorCount: 0, warningCount: 1 },
    checks: ['3 pages regardées dans l’aperçu']
  } }, at(5));
  const stored = JSON.stringify(project);
  assert.equal(stored.includes('bob@corp.example'), false);
  assert.equal(stored.includes('ines.t@corp.example'), false);
  deq(plain(project.publishes[0].access), { status: 'computed', key: 'k1f00d', losingCount: 1, gainingCount: 1, reach: { users: 12, groups: 2, anyone: false } });
  assert.equal(api.view(project).open.publish.id, 'p3n7d');
  assert.equal(api.view(project).counts.waiting, 1);
  const go = api.click(project, { action: 'go', publishId: 'p3n7d', text: 'Publier la v3' }, at(6));
  assert.equal(go.line, 'This message gives the go p3n7d: publish revision 45-abc of application 4521 now (nocode-form-publish confirm:true, accessKey k1f00d).');
  assert.equal('pass' in go, false, 'the lock of the go is not wired');
  assert.equal(JSON.stringify(project).includes('pass'), false, 'the list never keeps a pass');
  assert.equal(api.click(project, { action: 'not_now', publishId: 'p3n7d' }).error.code, 'stale_card');

  const other = withRequests();
  api.applyCall(other, { tool: 'nocode-publish-ask', callId: 'c9', answer: { status: 'ok', id: 'p1unav', rev: '9-x', version: '1',
    access: { status: 'unavailable', reason: 'unsupported', key: 'ignored' }, current: null, validation: { errorCount: 0, warningCount: 0 } } }, at(5));
  deq(plain(other.publishes[0].access), { status: 'unavailable', reason: 'unsupported' });
  const goUnavailable = api.click(other, { action: 'go', publishId: 'p1unav', text: 'Publie la v1.' }, at(6));
  assert.equal(goUnavailable.line, 'This message gives the go p1unav: publish revision 9-x of application 4521 now (nocode-form-publish confirm:true).');
});

test('the pass of the go (contract 3.7): what the user saw when clicking, 10 minutes, the server store', () => {
  const publish = { id: 'p3n7d', rev: '45-abc', access: { status: 'computed', key: 'k1f00d' } };
  deq(api.goPass(publish, '4521', 'pm-alice_test.local--d6f9e37a163c7e70', at(6)),
    { user: 'pm-alice_test.local--d6f9e37a163c7e70', formId: '4521', rev: '45-abc', goId: 'p3n7d', at: at(6), accessKey: 'k1f00d' });
  deq(api.goPass({ id: 'p1unav', rev: '9-x', access: { status: 'unavailable', key: 'ignored' } }, '4521', 'u', at(6)),
    { user: 'u', formId: '4521', rev: '9-x', goId: 'p1unav', at: at(6) });
  assert.equal(api.GO_PASS_TTL_MS, 10 * 60 * 1000);
  assert.equal(api.PUBLISH_PASSES_KEY, 'lib_ConvertigoMCP.publishPasses');
  assert.equal(api.GO_PASS_ENABLED, undefined, 'no switch left: the go writes its pass');
});

// The engine side with the server store of the passes, shared by the users of one engine: each host is one session.
function goBench() {
  const Packages = fakePackages();
  const box = { Packages };
  vm.runInNewContext(source, box);
  const pm = box.C8O.nocodeProject;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-go-'));
  const store = new Map();
  const writes = [];
  const hostOf = (user, extra = {}) => Object.assign({
    callerRefusal: () => null, writeRefusal: () => null, now: () => at(6),
    userDirectory: () => new Packages.java.io.File(path.join(dir, 'users', user)),
    userKey: () => user,
    writePublishPass(pass) { if (pass.user !== user) { throw new Error('go_not_saved'); } writes.push(user); store.set(user + '|' + pass.formId, JSON.stringify(pass)); },
    dropPublishPass(formId) { store.delete(user + '|' + formId); }
  }, extra);
  const seed = (host, id = 'p3n7d', rev = '45-abc') => pm.engine(host).update('4521', project => {
    pm.applyCall(project, { tool: 'nocode-publish-ask', callId: 'ask-' + id, runId: 'run1', answer: { status: 'ok', id, rev, version: '3',
      current: { version: '2', access: 'authenticated' }, access: { status: 'computed', key: 'k1f00d', losingCount: 0, reach: { users: 2, groups: 0 } },
      validation: { errorCount: 0, warningCount: 0 } } }, at(5));
  });
  const done = () => fs.rmSync(dir, { recursive: true, force: true });
  return { pm, Packages, store, writes, hostOf, seed, done };
}

test('the click on Publish vN writes the pass of the session user before its message; a second click writes none', () => {
  const b = goBench();
  const alice = b.hostOf('pm-alice_test.local--d6f9e37a163c7e70');
  b.seed(alice);
  const go = b.pm.handleAction(alice, { formId: '4521', action: 'go', publishId: 'p3n7d', text: 'Publie la v3.' });
  assert.equal(go.ok, true, JSON.stringify(go.error));
  assert.equal(go.message, 'Publie la v3.');
  deq(JSON.parse(b.store.get('pm-alice_test.local--d6f9e37a163c7e70|4521')),
    { user: 'pm-alice_test.local--d6f9e37a163c7e70', formId: '4521', rev: '45-abc', goId: 'p3n7d', at: at(6), accessKey: 'k1f00d' });
  // the list never keeps it
  const file = fs.readFileSync(path.join(alice.userDirectory().getPath(), 'apps', '4521', 'project.json'), 'utf8');
  assert.equal(/k1f00d"?,?\s*"?goId|publishPasses|"pass"/.test(file), false);
  const again = b.pm.handleAction(alice, { formId: '4521', action: 'go', publishId: 'p3n7d', text: 'Publie la v3.' });
  assert.equal(again.ok, false);
  assert.equal(again.error.code, 'stale_card');
  assert.deepEqual(b.writes, ['pm-alice_test.local--d6f9e37a163c7e70'], 'one pass for one click');
  b.done();
});

test('not now takes the pending pass away; another user neither inherits a pass nor takes one away', () => {
  const b = goBench();
  const alice = b.hostOf('alice');
  const bob = b.hostOf('bob');
  b.seed(alice);
  assert.equal(b.pm.handleAction(alice, { formId: '4521', action: 'go', publishId: 'p3n7d', text: 'Publie.' }).ok, true);
  // bob, co-author of the same application: his own list, his own key; his not now leaves alice's pass
  b.seed(bob, 'p9bob1');
  assert.equal(b.pm.handleAction(bob, { formId: '4521', action: 'not_now', publishId: 'p9bob1' }).ok, true);
  assert.equal(b.store.has('alice|4521'), true, 'alice keeps her pass');
  assert.equal(b.store.has('bob|4521'), false, 'bob never had one');
  // a pass written for another user than the session's is refused, and the card stays as it was
  const intruder = b.hostOf('bob', { userKey: () => 'alice' });
  b.seed(bob, 'p9bob2');
  const stolen = b.pm.handleAction(intruder, { formId: '4521', action: 'go', publishId: 'p9bob2', text: 'Publie.' });
  assert.equal(stolen.ok, false);
  assert.equal(b.pm.handleState(bob, { formId: '4521' }).project.open.publish.id, 'p9bob2', 'still to answer');
  // alice is asked again (a new card) and says not now: her pass goes
  b.seed(alice, 'p4new2', '46-def');
  assert.equal(b.pm.handleAction(alice, { formId: '4521', action: 'not_now', publishId: 'p4new2' }).ok, true);
  assert.equal(b.store.has('alice|4521'), false);
  b.done();
});

test('the agent cannot click for the user: no authenticated session, or another user with a card that is not theirs, writes no pass', () => {
  const b = goBench();
  const alice = b.hostOf('alice');
  b.seed(alice);
  // a call without the user's session (a bearer token is no session): the caller check refuses before anything is read
  const anonymous = b.hostOf('alice', { callerRefusal: () => ({ ok: false, status: 'failed', error: { code: 'authentication_required', message: 'authentication_required: Authenticated Assistant session required' } }) });
  const refused = b.pm.handleAction(anonymous, { formId: '4521', action: 'go', publishId: 'p3n7d', text: 'Publie.' });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, 'authentication_required');
  assert.equal(b.store.size, 0, 'no pass');
  assert.equal(b.pm.handleState(alice, { formId: '4521' }).project.open.publish.id, 'p3n7d', 'the card is still to answer');
  // bob, signed in, sends the publishId of alice's card: his own list has no such card, nothing is written anywhere
  const bob = b.hostOf('bob');
  const stolen = b.pm.handleAction(bob, { formId: '4521', action: 'go', publishId: 'p3n7d', text: 'Publie.' });
  assert.equal(stolen.ok, false);
  assert.equal(stolen.error.code, 'unknown_card');
  assert.equal(b.store.size, 0, 'no pass for bob nor for alice');
  assert.deepEqual(b.writes, []);
  assert.equal(fs.existsSync(path.join(bob.userDirectory().getPath(), 'apps', '4521', 'project.json')), false, 'bob has no list for it');
  b.done();
});

test('a pass that cannot be written leaves the card to answer; a list that cannot be saved takes its pass away', () => {
  const b = goBench();
  const broken = b.hostOf('alice', { writePublishPass() { throw new Error('go_not_saved: no server store'); } });
  b.seed(broken);
  const go = b.pm.handleAction(broken, { formId: '4521', action: 'go', publishId: 'p3n7d', text: 'Publie.' });
  assert.equal(go.ok, false);
  const view = b.pm.handleState(broken, { formId: '4521' }).project;
  assert.equal(view.open.publish.id, 'p3n7d', 'the card is still to answer');
  assert.equal(view.undelivered.length, 0, 'no message waits');
  // the pass is written, then the list fails to save: the pass goes again, nothing can publish without a saved go
  const alice = b.hostOf('alice');
  const move = b.Packages.java.nio.file.Files.move;
  b.Packages.java.nio.file.Files.move = () => { throw new Error('disk full'); };
  const lost = b.pm.handleAction(alice, { formId: '4521', action: 'go', publishId: 'p3n7d', text: 'Publie.' });
  b.Packages.java.nio.file.Files.move = move;
  assert.equal(lost.ok, false);
  assert.equal(b.store.has('alice|4521'), false);
  b.done();
});

// The four refusals of the lock, as the MCP answers them: nothing published, the reason, the up-to-date card.
const freshCard = id => ({ status: 'ok', id, rev: '47-new', version: '3', current: { version: '2', access: 'authenticated' },
  access: { status: 'computed', key: 'k2beef', losingCount: 1, losing: [{ who: 'pm-bob', kind: 'user', roles: ['edit'] }], reach: { users: 1, groups: 0 } },
  validation: { errorCount: 0, warningCount: 0 } });
function goGiven() {
  const project = api.empty('4521', T0);
  api.applyCall(project, { tool: 'nocode-publish-ask', callId: 'ask', runId: 'run1', answer: { status: 'ok', id: 'p3n7d', rev: '45-abc', version: '3',
    access: { status: 'computed', key: 'k1f00d', losingCount: 0 } } }, at(1));
  assert.equal(api.click(project, { action: 'go', publishId: 'p3n7d', text: 'Publie.' }, at(2)).ok, true);
  return project;
}

for (const [label, error, reason] of [
  ['the draft changed since the go', { code: 'go_required', reason: 'draft_changed', message: 'go_required: ...' }, 'draft_changed'],
  ['the go expired (10 minutes)', { code: 'go_required', reason: 'expired', message: 'go_required: ...' }, 'expired'],
  ['the access moved', { code: 'access_moved', message: 'access_moved: ...' }, undefined],
  ['the agent published without a card', { code: 'go_required', reason: 'no_pass', message: 'go_required: ...' }, 'no_pass']
]) {
  test('refused publication, ' + label + ': the go card never stays at Go given, an up-to-date card says why', () => {
    const project = goGiven();
    const applied = api.applyCall(project, { tool: 'mcp_Convertigo.nocode_form_publish', callId: 'pub', runId: 'run2', conversationId: 'conv1',
      answer: JSON.stringify({ status: 'refused', published: false, error, id: '4521', card: freshCard('p5f2a9'), next: 'Ask the user.' }) }, at(3));
    assert.equal(applied.applied, true);
    assert.equal(applied.card, 'p5f2a9');
    const view = api.view(project);
    const notice = reason ? { code: error.code, reason } : { code: error.code };
    deq(view.open.publish.notice, notice, 'the new card says why');
    assert.equal(view.open.publish.id, 'p5f2a9');
    assert.equal(view.open.publish.rev, '47-new');
    assert.equal(view.open.publish.runId, 'run2', 'under the answer of the turn that tried');
    const folded = view.folded.filter(f => f.id === 'p3n7d');
    deq(folded.map(f => ({ kind: f.kind, refusal: f.refusal, newer: f.newer })), [{ kind: 'refused', refusal: notice, newer: true }]);
    assert.equal(view.folded.some(f => f.kind === 'go'), false, 'no Go given left');
    assert.equal(view.journal.some(e => e.kind === 'published'), false, 'nothing published');
    assert.notEqual(project.online && project.online.version, '3', 'v3 is not online');
  });
}

test('a refusal without a card still folds the go in "nothing left" with its reason; a running publication or another tool changes nothing', () => {
  const project = goGiven();
  api.applyCall(project, { tool: 'nocode-form-publish', callId: 'run', runId: 'run2', answer: { status: 'running', publishId: 'j1', next: 'Wait.' } }, at(3));
  assert.equal(api.view(project).folded[0].kind, 'go', 'still running: the go stays');
  api.applyCall(project, { tool: 'nocode-form-publish', callId: 'pub', runId: 'run2', answer: { status: 'refused', published: false,
    error: { code: 'access_moved', message: 'access_moved: ...' }, id: '4521' } }, at(4));
  const view = api.view(project);
  deq(view.folded.map(f => ({ kind: f.kind, refusal: f.refusal, newer: f.newer })), [{ kind: 'refused', refusal: { code: 'access_moved' }, newer: false }]);
  assert.equal(view.open.publish, null, 'no card to click: the line says why');
  // an unknown go_required reason is read as no go; a conflict as a draft that changed
  deq(api.cleanRefusal({ code: 'go_required', reason: 'whatever' }), { code: 'go_required', reason: 'no_pass' });
  deq(api.cleanRefusal({ code: 'conflict' }), { code: 'conflict', reason: 'draft_changed' });
  assert.equal(api.publishRefusal({ status: 'ok', published: true }), null);
  assert.equal(api.publishRefusal({ status: 'refused', published: false }), null, 'no error: not a refusal it can say');
  // another revision than the click's, the draft unchanged: the pass still holds, the go given stands (no card)
  const stands = goGiven();
  const other = api.applyCall(stands, { tool: 'nocode-form-publish', callId: 'pub-other', runId: 'run2', answer: { status: 'refused', published: false,
    error: { code: 'go_required', reason: 'other_revision', message: 'go_required: publish revision 45-abc, the one of the go.' }, rev: '45-abc' } }, at(4));
  assert.equal(other.applied, false);
  deq(api.view(stands).folded.map(f => f.kind), ['go']);
  // a refused decision tool is still a failed call
  assert.equal(api.applyCall(project, { tool: 'nocode-decision-ask', callId: 'd', answer: { status: 'refused', error: { code: 'x' } } }, at(5)).applied, false);
});

test('not now is told to the next turn; the publication marks done requests online and keeps its counts', () => {
  const project = withRequests();
  api.applyCall(project, { tool: 'nocode-requests-update', callId: 'c2', answer: { status: 'ok', requests: [{ id: 'r2b8c', status: 'done' }] } }, at(2));
  api.applyCall(project, { tool: 'nocode-publish-ask', callId: 'c3', answer: { status: 'ok', id: 'p1aaaa', rev: '1-a', version: '3', current: { version: '2', access: 'authenticated' },
    access: { status: 'computed', key: 'k', losingCount: 0, gainingCount: 0 } } }, at(3));
  api.click(project, { action: 'not_now', publishId: 'p1aaaa' }, at(4));
  deq(api.pendingLines(project).lines.slice(-1), ['The user said "not now" to p1aaaa: do not publish.']);
  api.applyCall(project, { tool: 'nocode-publish-ask', callId: 'c3b', answer: { status: 'ok', id: 'p1unav', rev: '9-x', version: '3',
    access: { status: 'unavailable', reason: 'unsupported', settingsChanged: true } } }, at(4));
  deq(project.publishes.find(p => p.id === 'p1unav').access, { status: 'unavailable', reason: 'unsupported', settingsChanged: true });
  api.applyCall(project, { tool: 'nocode-publish-ask', callId: 'c4', answer: { status: 'ok', id: 'p2bbbb', rev: '2-b', version: '3',
    access: { status: 'computed', key: 'k2', losingCount: 1, gainingCount: 0 } } }, at(5));
  api.click(project, { action: 'go', publishId: 'p2bbbb' }, at(6));
  api.applyCall(project, { tool: 'nocode-form-publish', callId: 'c5', answer: { status: 'ok', published: true, version: '3',
    sharing: { losing: [{ who: 'bob' }], gaining: [] } } }, at(7));
  assert.equal(project.online.version, '3');
  assert.equal(project.requests.find(r => r.id === 'r2b8c').publishedIn, '3');
  deq(project.publishes.find(p => p.id === 'p2bbbb').sharing, { losingCount: 1, gainingCount: 0 });
  assert.equal(JSON.stringify(project).includes('"bob"'), false);
  const view = api.view(project);
  assert.equal(view.counts.online, 1);
  assert.equal(view.groups.done.length, 0);
  deq(api.journal(project).map(e => e.kind).filter(k => k !== 'replaced'), ['published', 'not_now']);
});

test('the context lines of a turn follow the contract and stay under 2,000 characters', () => {
  const project = withRequests();
  askDecision(project, 'c5', 'run2');
  const text = api.contextLines(project, ['This message answers decision d4m1q: option 1 "Liste fixe" (recommended).']);
  assert.match(text, /^- Project mode: on\. [^\n]+\n- Requests of this application \(yours, kept by the panel; change them with nocode-requests-update by id\):\n/);
  assert.match(text, /\n  - r7k2p · to decide \(d4m1q\) · "Ajouter le motif d’absence" · page Demande\n/);
  assert.match(text, /\n  - r6y3w · not started · after r5t1z · "Calculer la date de retour" · page Demande/);
  assert.match(text, /\n- Open decision: d4m1q "Motif/);
  assert.match(text, /\n- This message answers decision d4m1q: option 1 "Liste fixe" \(recommended\)\.$/);
  const big = api.empty('4521', T0);
  const many = [];
  for (let i = 0; i < 120; i++) many.push({ id: 'r' + String(10000 + i).padStart(5, '0').slice(-5).replace(/^/, '').slice(0, 5), title: 'Demande numéro ' + i + ' avec un titre assez long', status: i % 2 ? 'done' : 'in_progress' });
  many.forEach((r, i) => { r.id = 'r' + (i + 36 * 36 * 36 * 36).toString(36).slice(-5); });
  for (let i = 0; i < many.length; i += 4) api.applyCall(big, { tool: 'nocode-requests-update', callId: 'b' + i, answer: { status: 'ok', requests: many.slice(i, i + 4) } }, at(1));
  const long = api.contextLines(big, ['This message validates v8k2c (request r2b8c): it is done.']);
  assert.ok(long.length <= 2000, String(long.length));
  assert.match(long, /This message validates v8k2c/);
});

// Real-model trial 11/12: with an empty list the turn said nothing of the mode, so neither model read the drawer of the
// project mode nor noted a request. Each turn of the mode now opens with its line, the first gesture in it.
test('project mode: every turn says the mode is on, even with no request yet, and what comes first', () => {
  const fresh = api.empty('4521', T0);
  const text = api.contextLines(fresh, []);
  assert.equal(text, api.MODE_LINE);
  assert.match(api.MODE_LINE, /^- Project mode: on\. /);
  assert.match(api.MODE_LINE, /nocode-requests-update before you build/);
  assert.match(api.MODE_LINE, /decision card/);
  assert.match(api.MODE_LINE, /project-mode\.md/);
  assert.ok(api.MODE_LINE.length <= 220, String(api.MODE_LINE.length));
  const listed = api.contextLines(withRequests(), []);
  assert.equal(listed.split('\n')[0], api.MODE_LINE, 'the line comes first, before the requests');
  const answered = api.contextLines(fresh, ['This message answers decision d4m1q: option 1 "Liste fixe" (recommended).']);
  assert.match(answered, /^- Project mode: on\. [^\n]+\n- This message answers decision d4m1q/);
});

test('bounds: answered entries are trimmed, open ones always stay, applied ids are bounded', () => {
  const project = withRequests();
  for (let i = 0; i < 230; i++) {
    const id = 'd' + (i + 36 * 36 * 36 * 36).toString(36).slice(-5);
    askDecision(project, 'k' + i, 'run' + i, id);
    if (i < 229) api.click(project, { action: 'decide', decisionId: id, option: 1 }, at(10 + i));
  }
  assert.equal(project.decisions.filter(d => d.state === 'decided').length, 200);
  assert.equal(project.decisions.filter(d => d.state === 'open').length, 1);
  assert.ok(project.applied.length <= api.LIMITS.applied);
  assert.ok(api.journal(project).length <= api.LIMITS.journal);
});

test('reading a file: another application, another version or broken entries never come back', () => {
  const project = withRequests();
  const text = JSON.parse(JSON.stringify(project));
  assert.equal(api.normalize(text, '9999').requests.length, 0);
  assert.equal(api.normalize({ ...text, v: 2 }, '4521').requests.length, 0);
  text.requests.push({ id: '../x', title: 'bad' }, { id: 'r00000', title: '' }, { id: 'r7k2p', title: 'duplicate' });
  text.decisions = [{ id: 'd00000', question: 'q', options: [{ label: 'only one' }] }];
  const read = api.normalize(text, '4521');
  deq(read.requests.map(r => r.id), ['r7k2p', 'r2b8c', 'r5t1z', 'r6y3w']);
  assert.equal(read.decisions.length, 0);
});

test('no sweep at stage 1: the decision table kept for a later source deletes only on an unambiguous "gone"', () => {
  deq(api.sweepPlan(['1', '2', '3', '4', '5', '../6'], { 1: 'gone', 2: 'present', 3: 'unknown', 4: 'error', '../6': 'gone' }), ['1']);
  assert.equal(api.sweepDue('', T0), true);
  assert.equal(api.sweepDue(new Date(T0).toISOString(), at(60)), false);
  assert.equal(api.sweepDue(new Date(T0).toISOString(), at(24 * 60)), true);
  assert.equal(api.sweepDue(new Date(at(60)).toISOString(), T0), true, 'a date in the future does not block it');
  const { api: engineSide, Packages } = load();
  const engine = engineSide.engine({ userDirectory: () => null, now: () => T0 });
  assert.equal(typeof engine.sweep, 'undefined', 'nothing wired');
  assert.equal(source.includes('formVerdict'), false);
  assert.ok(Packages);
});

test('engine: files on disk per user and application, written whole, cleared on demand only', () => {
  const Packages = fakePackages();
  const box = { Packages };
  vm.runInNewContext(source, box);
  const pm = box.C8O.nocodeProject;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-'));
  let user = 'alice';
  let clock = T0;
  const host = {
    callerRefusal: () => null, writeRefusal: () => null, now: () => clock,
    userDirectory: () => new Packages.java.io.File(path.join(dir, 'agents', 'nocode', 'users', user))
  };
  const engine = pm.engine(host);
  engine.update('4521', project => { pm.applyCall(project, { tool: 'nocode-requests-update', callId: 'c1', answer: { status: 'ok', requests: [{ id: 'r7k2p', title: 'Motif', status: 'not_started' }] } }, clock); });
  const file = path.join(dir, 'agents', 'nocode', 'users', 'alice', 'apps', '4521', 'project.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).requests[0].title, 'Motif');
  deq(fs.readdirSync(path.dirname(file)).sort(), ['project.json', 'project.lock'], 'no temporary file left');
  const read = pm.handleState(host, { formId: '4521' });
  assert.equal(read.project.groups.notStarted[0].id, 'r7k2p');
  user = 'bob';
  assert.equal(pm.handleState(host, { formId: '4521' }).project.empty, true, 'another user does not see alice’s list');
  user = 'alice';
  engine.update('4523', project => { project.archivedDone = 1; });
  assert.equal(pm.handleState(host, { formId: '4521', action: 'sweep' }).project.groups.notStarted.length, 1, 'no sweep: the file stays');
  const cleared = pm.handleAction(host, { formId: '4523', action: 'clear' });
  assert.equal(cleared.ok, true);
  assert.equal(fs.existsSync(path.join(dir, 'agents', 'nocode', 'users', 'alice', 'apps', '4523')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('entry points: the caller checks first; a write also needs the same-site checks of the settings', () => {
  const Packages = fakePackages();
  const box = { Packages };
  vm.runInNewContext(source, box);
  const pm = box.C8O.nocodeProject;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-'));
  const denied = { ok: false, status: 'failed', error: { code: 'authentication_required', message: 'authentication_required: x' } };
  const crossSite = { ok: false, status: 'failed', error: { code: 'request_origin_required', message: 'request_origin_required: x' } };
  const host = { callerRefusal: () => denied, writeRefusal: () => crossSite, now: () => T0,
    userDirectory: () => new Packages.java.io.File(path.join(dir, 'u')) };
  deq(pm.handleState(host, { formId: '4521' }), denied);
  deq(pm.handleAction(host, { formId: '4521', action: 'clear' }), denied);
  host.callerRefusal = () => null;
  assert.equal(pm.handleState(host, { formId: '4521' }).ok, true, 'reading needs no same-site check');
  deq(pm.handleAction(host, { formId: '4521', action: 'clear' }), crossSite);
  assert.equal(fs.existsSync(path.join(dir, 'u', 'apps')), false, 'a refused write creates nothing');
  host.writeRefusal = () => null;
  assert.equal(pm.handleAction(host, { formId: '4521', action: 'decide', decisionId: 'd4m1q', option: 1 }).error.code, 'unknown_card');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the two sequences: Hidden, authenticated, listed in the project, no variable named steps; the host takes the user of the session', () => {
  const project = fs.readFileSync(path.join(root, 'c8oProject.yaml'), 'utf8');
  for (const [name, call, variables] of [
    ['AgentProjectState', 'handleState', ['formId']],
    ['AgentProjectAction', 'handleAction', ['formId', 'action', 'decisionId', 'validationId', 'publishId', 'option', 'text']]
  ]) {
    const yaml = fs.readFileSync(path.join(root, '_c8oProject', 'sequences', name + '.yaml'), 'utf8');
    assert.match(yaml, /^accessibility: Hidden\nauthenticatedContextRequired: true\n/, name);
    assert.ok(yaml.includes('result = C8O.nocodeProject.' + call + '(C8O.assistantAgentBridge.noCodeProjectHost(), {'), name);
    assert.ok(project.includes('↓' + name + ' [sequences.GenericSequence]: \u{1F5CF} sequences/' + name + '.yaml'), name);
    const declared = [...yaml.matchAll(/^↓(\w+) \[variables\.RequestableVariable-\d+\]: $/gm)].map(m => m[1]);
    deq(declared, variables);
    assert.equal(declared.includes('steps'), false);
    assert.equal(/\n\s*\n/.test(yaml), false, 'no empty line inside a block');
  }
  const client = fs.readFileSync(path.join(root, 'js', 'agent_bridge_client.js'), 'utf8');
  const host = client.slice(client.indexOf('C8O.assistantAgentBridge.noCodeProjectHost = function'));
  assert.ok(host.includes('callerUserId("")'), 'the user of the session, never a page value');
  assert.ok(host.includes('bridgeCallerRefusal() || noCodeAgentRefusal(false)'));
  assert.ok(host.includes('noCodeServerSettingsWriteRefusal()'));
  assert.ok(host.includes('if (isLocalStudio())'));
  assert.equal(host.includes('formVerdict'), false, 'no sweep source at stage 1');
});

test('the journal reads like the board: question, answer, recommended, request, Changer on the newest entry only', () => {
  const project = withRequests();
  askDecision(project, 'c5', 'run2');
  api.click(project, { action: 'decide', decisionId: 'd4m1q', option: 1 }, at(5));
  let journal = api.journal(project);
  deq(journal.map(e => [e.kind, e.answer, e.recommended, e.request, e.current]), [['decided', 'liste fixe', true, 'Ajouter le motif d’absence', true]]);
  assert.equal(journal[0].question, 'Motif d’absence : une liste fixe ou un texte libre ?');
  api.click(project, { action: 'change', decisionId: 'd4m1q', option: 2 }, at(7));
  journal = api.journal(project);
  deq(journal.map(e => [e.kind, e.answer, e.recommended, e.current]), [['changed', 'texte libre', false, true], ['decided', 'liste fixe', true, false]]);
});

test('a file at the bounds stays readable: written under 256 KB, the oldest answered entries go first, open cards stay', () => {
  const L = (n, c) => c.repeat(n);
  const p = api.empty('1796944226491', T0);
  let k = 0;
  const id = letter => letter + (1e7 + k++).toString(36).slice(-6);
  const requests = [];
  for (let i = 0; i < 300; i++) requests.push({ id: id('r'), title: L(70, 'é'), status: i < 100 ? 'done' : 'in_progress', page: L(40, 'p'), note: L(100, 'n'), attachment: L(60, 'a') });
  for (let i = 0; i < requests.length; i += 4) api.applyCall(p, { tool: 'nocode-requests-update', callId: id('c'), conversationId: L(36, 'c'), answer: { status: 'ok', requests: requests.slice(i, i + 4) } }, at(i));
  api.applyCall(p, { tool: 'nocode-form-publish', callId: id('c'), answer: { status: 'ok', published: true, version: '12' } }, at(400));
  for (let i = 0; i < 210; i++) {
    const d = id('d');
    api.applyCall(p, { tool: 'nocode-decision-ask', callId: id('c'), runId: 'r' + i, answer: { status: 'ok', id: d, question: L(140, 'q'), why: L(140, 'w'), topic: L(40, 't'), requestId: requests[150].id,
      options: [0, 1, 2, 3].map(j => ({ label: L(79, 'l') + j, detail: L(110, 'd'), short: L(29, 's') + j, recommended: j === 0 })) } }, at(500 + i));
    if (i < 209) api.click(p, { action: 'decide', decisionId: d, option: 1 }, at(500 + i));
  }
  assert.ok(api.sizeOf(p) > 256 * 1024, 'over the budget before');
  api.fitToSize(p);
  assert.ok(api.sizeOf(p) <= 256 * 1024, String(api.sizeOf(p)));
  assert.equal(p.decisions.filter(d => d.state === 'open').length, 1, 'the open card stays');
  assert.equal(p.requests.filter(r => r.status === 'in_progress').length, 200, 'requests not online stay');
  assert.ok(api.journal(p).length > 0);
});

test('a click leaves its line for the message it sends, with the attachment by its name only in the context', () => {
  const project = withRequests();
  askDecision(project, 'c5', 'run2');
  const answer = api.click(project, { action: 'decide', decisionId: 'd4m1q', option: 1 }, at(5));
  deq(api.pendingLines(project), { lines: [answer.line], cards: ['d4m1q'] });
  const text = api.contextLines(project, []);
  assert.match(text, /r5t1z \u00b7 in progress \u00b7 "Afficher le solde de cong\u00e9s" \u00b7 page Demande \u00b7 from attachment "capture.png"/);
  api.applyCall(project, { tool: 'nocode-validation-ask', callId: 'cv', runId: 'run3', answer: { status: 'ok', id: 'v1aaaa', requestId: 'r6y3w', page: { name: 'Demande', pageTechName: 'demande' }, after: { url: 'x' }, before: null, neverPublished: true } }, at(6));
  assert.equal(project.validations[0].neverPublished, true);
});

test('the values of a sequence arrive as Java strings (objects): a click still finds its card (bench 11/12, unknown_card)', () => {
  const Packages = fakePackages();
  const box = { Packages };
  vm.runInNewContext(source, box);
  const pm = box.C8O.nocodeProject;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-'));
  const passes = new Map();
  const host = { callerRefusal: () => null, writeRefusal: () => null, now: () => T0,
    userDirectory: () => new Packages.java.io.File(path.join(dir, 'u')), userKey: () => 'u',
    writePublishPass: pass => passes.set(pass.user + '|' + pass.formId, JSON.stringify(pass)), dropPublishPass: id => passes.delete('u|' + id) };
  // what Rhino gives a sequence variable: an object, never === a primitive
  const javaString = value => vm.runInContext('new String(v)', Object.assign(box, { v: value }));
  assert.notEqual(javaString('d4m1q'), 'd4m1q');
  pm.engine(host).update('4521', project => {
    pm.applyCall(project, { tool: 'nocode-requests-update', callId: 'c1', answer: { status: 'ok', requests: [{ id: 'r7k2p', title: 'Motif', status: 'not_started' }] } }, T0);
    pm.applyCall(project, { tool: 'nocode-decision-ask', callId: 'c2', runId: 'run1', answer: { status: 'ok', id: 'd4m1q', question: 'Q ?', requestId: 'r7k2p',
      options: [{ label: 'Liste fixe', recommended: true }, { label: 'Texte libre' }] } }, T0);
    pm.applyCall(project, { tool: 'nocode-validation-ask', callId: 'c3', runId: 'run2', answer: { status: 'ok', id: 'v8k2c', requestId: 'r7k2p', page: { name: 'Demande', pageTechName: 'demande' }, before: null } }, T0);
    pm.applyCall(project, { tool: 'nocode-publish-ask', callId: 'c4', answer: { status: 'ok', id: 'p3n7d', rev: '1-a', version: '1', access: { status: 'computed', key: 'k', losingCount: 0 } } }, T0);
  });
  const read = pm.handleState(host, { formId: javaString('4521') });
  assert.equal(read.ok, true);
  assert.equal(read.project.open.decisions[0].id, 'd4m1q');
  const decide = pm.handleAction(host, { formId: javaString('4521'), action: javaString('decide'), decisionId: javaString('d4m1q'), option: javaString('1') });
  assert.equal(decide.ok, true, JSON.stringify(decide.error));
  assert.equal(decide.message, 'Liste fixe');
  const validate = pm.handleAction(host, { formId: javaString('4521'), action: javaString('validate'), validationId: javaString('v8k2c'), text: javaString('C’est validé.') });
  assert.equal(validate.ok, true, JSON.stringify(validate.error));
  assert.equal(validate.message, 'C’est validé.');
  const go = pm.handleAction(host, { formId: javaString('4521'), action: javaString('go'), publishId: javaString('p3n7d'), text: javaString('Publie la v1.') });
  assert.equal(go.ok, true, JSON.stringify(go.error));
  const pass = JSON.parse(passes.get('u|4521'));
  assert.equal(typeof pass.formId, 'string');
  deq({ formId: pass.formId, goId: pass.goId, rev: pass.rev }, { formId: '4521', goId: 'p3n7d', rev: '1-a' }, 'plain strings in the pass');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a send that fails keeps the line of a click; the next send carries it once; the card says its answer has not gone yet', () => {
  const project = withRequests();
  askDecision(project, 'c5', 'run2');
  api.applyCall(project, { tool: 'nocode-publish-ask', callId: 'cp', answer: { status: 'ok', id: 'p3n7d', rev: '45-abc', version: '3',
    access: { status: 'computed', key: 'k1', losingCount: 0 } } }, at(4));
  const go = api.click(project, { action: 'go', publishId: 'p3n7d', text: 'Publie la v3.' }, at(5));
  // the first send reads the line, then fails: nothing is confirmed
  const first = api.pendingLines(project);
  deq(first.lines, [go.line]);
  deq(api.view(project).undelivered, [{ card: 'p3n7d', message: 'Publie la v3.', at: new Date(at(5)).toISOString() }], 'the panel says the go has not reached Tigo');
  // the next send carries it, once, and is accepted
  const second = api.pendingLines(project);
  deq(second.lines, [go.line]);
  assert.equal(api.confirmDelivered(project, second.cards, second.lines), 1);
  deq(api.pendingLines(project).lines, [], 'never twice');
  deq(api.view(project).undelivered, []);
  // a card answered again before its line went keeps one line, the newest
  api.click(project, { action: 'decide', decisionId: 'd4m1q', option: 1 }, at(6));
  const changed = api.click(project, { action: 'change', decisionId: 'd4m1q', option: 2 }, at(7));
  deq(api.pendingLines(project).lines, [changed.line], 'one line per card');
  // a line written while a send was on its way stays when that send is confirmed with the older line
  const onTheWay = api.pendingLines(project);
  api.click(project, { action: 'change', decisionId: 'd4m1q', option: 1 }, at(8));
  api.confirmDelivered(project, onTheWay.cards, onTheWay.lines);
  assert.equal(api.pendingLines(project).lines.length, 1, 'the newer answer still goes');
});

test('an answered card folds into one line under the answer of its turn, redrawn from the list', () => {
  const project = withRequests();
  askDecision(project, 'c5', 'run2');
  api.click(project, { action: 'decide', decisionId: 'd4m1q', option: 1 }, at(5));
  api.applyCall(project, { tool: 'nocode-validation-ask', callId: 'c7', runId: 'run3', answer: { status: 'ok', id: 'v8k2c', requestId: 'r2b8c', page: { name: 'Validation', pageTechName: 'validation' }, before: null } }, at(6));
  api.click(project, { action: 'validate', validationId: 'v8k2c', text: 'Ok.' }, at(7));
  api.applyCall(project, { tool: 'nocode-publish-ask', callId: 'c8', runId: 'run4', answer: { status: 'ok', id: 'p3n7d', rev: '1-a', version: '2', access: { status: 'computed', key: 'k', losingCount: 0 } } }, at(8));
  api.click(project, { action: 'go', publishId: 'p3n7d', text: 'Publie la v2.' }, at(9));
  let folded = api.view(project).folded;
  deq(folded.map(f => [f.kind, f.runId, f.title || f.version, f.answer || '']), [
    ['decided', 'run2', 'Motif d’absence', 'liste fixe'],
    ['validated', 'run3', 'Boutons Valider et Refuser pour le manager', ''],
    ['go', 'run4', '2', '']]);
  api.applyCall(project, { tool: 'nocode-form-publish', callId: 'c9', runId: 'run5', answer: { status: 'ok', published: true, version: '2' } }, at(10));
  folded = api.view(project).folded;
  deq(folded.slice(-1).map(f => [f.kind, f.runId, f.version]), [['published', 'run4', '2']], 'the go line becomes Published at its place');
  const reread = api.normalize(JSON.parse(JSON.stringify(project)), '4521');
  assert.equal(api.view(reread).folded.length, 3, 'it survives a reload');
});

// The request that created the application (test-nocode 12/12): the panel notes it, first and done, once.
test('the creation: noted first and done in the user’s words, once; the file keeps that it is settled', () => {
  const project = withRequests();
  const added = api.noteCreation(project, { text: '  Crée une application de congés\n avec motif et solde pour toute l’équipe et un tableau de bord  ', conversationId: 'conv0', at: T0 }, at(9));
  assert.equal(added.added, true);
  const first = project.requests[0];
  assert.equal(first.id, added.id);
  assert.ok(api.validId('request', first.id), first.id);
  assert.equal(first.status, 'done');
  assert.equal(first.createdAt, new Date(T0).toISOString());
  assert.ok(first.title.length <= 70 && first.title.startsWith('Crée une application de congés avec motif'), first.title);
  assert.equal(project.creation, first.id);
  deq(api.noteCreation(project, { text: 'encore' }, at(10)), { added: false, reason: 'settled' });
  assert.equal(api.settleCreation(project, 'none'), false, 'settled once');
  const again = api.normalize(JSON.parse(JSON.stringify(project)), '4521', at(11));
  assert.equal(again.creation, first.id, 'kept by the file');
  assert.equal(again.requests[0].id, first.id);
  // the view lists it first among the done requests
  api.applyCall(again, { tool: 'nocode-requests-update', callId: 'c9', runId: 'run9', answer: { status: 'ok', requests: [{ id: 'r7k2p', status: 'done' }] } }, at(12));
  deq(api.view(again).groups.done.map(r => r.id), [first.id, 'r7k2p']);
  // a mark settles without a request; nothing else is a mark; an empty message notes nothing
  const other = api.empty('77', T0);
  deq(api.noteCreation(other, { text: '   ' }, T0), { added: false, reason: 'no_text' });
  assert.equal(api.settleCreation(other, 'whatever'), false);
  assert.equal(api.settleCreation(other, 'agent'), true);
  assert.equal(api.normalize(JSON.parse(JSON.stringify(other)), '77', T0).creation, 'agent');
  assert.equal(api.normalize(Object.assign(JSON.parse(JSON.stringify(other)), { creation: '../x' }), '77', T0).creation, undefined);
  // two creations of the same words in one list get two ids
  const twice = api.empty('78', T0);
  api.noteCreation(twice, { text: 'Même texte' }, T0);
  delete twice.creation;
  api.noteCreation(twice, { text: 'Même texte' }, T0);
  assert.notEqual(twice.requests[0].id, twice.requests[1].id);
});

test('an application made before 12/12: its list reads the creation from the history once; nothing found settles it too', () => {
  const b = goBench();
  let asked = 0;
  let source = { text: 'Crée une application de suivi des macros.', conversationId: 'agent-made', at: at(-60) };
  const alice = b.hostOf('alice', { creationSource: () => { asked++; return source; } });
  // a list with two requests done and a v1 online: the creation came first, so it is online since v1
  b.pm.engine(alice).update('4521', project => {
    api.applyCall(project, { tool: 'nocode-requests-update', callId: 'c1', runId: 'run1', answer: { status: 'ok',
      requests: [{ id: 'r1aaaa', title: 'Mettre des données dans la base', status: 'done' }] } }, at(1));
  });
  const first = b.pm.handleState(alice, { formId: '4521' }).project;
  deq(first.groups.done.map(r => r.title), ['Crée une application de suivi des macros.', 'Mettre des données dans la base']);
  assert.equal(first.counts.done, 2);
  b.pm.handleState(alice, { formId: '4521' });
  assert.equal(asked, 1, 'read once');
  // nothing found: settled as none, never asked again, nothing shown
  source = null;
  const bob = b.hostOf('bob', { creationSource: () => { asked++; return source; } });
  assert.equal(b.pm.handleState(bob, { formId: '4521' }).project.empty, true);
  b.pm.handleState(bob, { formId: '4521' });
  assert.equal(asked, 2);
  // a history that cannot be read settles nothing: asked again next time
  const carol = b.hostOf('carol', { creationSource: () => { asked++; throw new Error('io'); } });
  assert.equal(b.pm.handleState(carol, { formId: '4521' }).ok, true);
  b.pm.handleState(carol, { formId: '4521' });
  assert.equal(asked, 4);
  // online already: the oldest version the list knows
  const dave = b.hostOf('dave', { creationSource: () => ({ text: 'Crée une appli', at: at(-1) }) });
  b.pm.engine(dave).update('4521', project => {
    api.applyCall(project, { tool: 'nocode-requests-update', callId: 'c1', runId: 'run1', answer: { status: 'ok', requests: [{ id: 'r1aaaa', title: 'Une', status: 'done' }] } }, at(1));
    api.applyCall(project, { tool: 'nocode-form-publish', callId: 'c2', runId: 'run1', answer: { status: 'ok', published: true, version: '1' } }, at(2));
  });
  const online = b.pm.handleState(dave, { formId: '4521' }).project;
  assert.equal(online.counts.done, 0, 'nothing waits to go online');
  assert.equal(online.counts.online, 2);
  b.done();
});
