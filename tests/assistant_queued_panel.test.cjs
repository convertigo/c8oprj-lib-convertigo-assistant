// The panel side of the messages sent during a turn (10/12): the composer no longer drops a message typed while the
// agent works; it waits under the turn (Edit, Cancel), and the whole queue goes as one prompt when the turn ends or its
// stop is done, through the composer's own send, marked queued=true for the server. A failed turn holds the queue, a
// card of the turn is never answered by the composer, two tabs never send it twice.
// node --test tests/assistant_queued_panel.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass, blockWith } = require('./helpers/assistant-source.cjs');

const PAGE_METHODS = ['getQueuedTigoMessages', 'trackQueuedTigoMessage', 'tigoQueueText', 'applyQueuedTigoMessages', 'callTigoQueue',
  'dropPendingTigoQueueItem', 'restoreTigoComposerText', 'showTigoQueueNotice', 'queueTigoMessage', 'sendPendingTigoQueueItem', 'editQueuedTigoMessage',
  'removeQueuedTigoMessage', 'refreshQueuedTigoMessages', 'sendQueuedTigoMessagesNow', 'afterTigoTurnEnded', 'maybeDispatchQueuedTigoMessages',
  'dispatchQueuedTigoMessages', 'takeTigoQueueDispatch', 'restoreTigoQueueDraft', 'onTigoQueueSendAnswer', 'recoverFailedTigoQueueSend',
  'noteTigoQueueFromResponse', 'recoverFailedTigoSend', 'installAgentSessionRecovery', 'withTigoSendTimeout', 'rotateTigoCallContext', 'tigoTabContextId'];

function subject(source, names, sandbox) {
  const ast = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const members = ast.statements.find(ts.isClassDeclaration).members.filter((m) => m.name && names.includes(m.name.getText(ast)));
  assert.deepEqual(members.map((m) => m.name.getText(ast)).sort(), [...names].sort());
  vm.runInNewContext(ts.transpileModule('class Subject { ' + members.map((m) => m.getText(ast)).join('\n') + ' }; this.Subject = Subject;',
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  return new sandbox.Subject();
}

// timers run when the test says so
function clock() {
  const timers = [];
  return { timers, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, run() { while (timers.length) { timers.shift().fn(); } } };
}

// a server queue answering AgentQueueMessage as js/agent_bridge_client.js does
function server(threadid, running = true) {
  const s = { threadid, running, items: [], calls: [], fail: false, seq: 0 };
  s.answer = (params) => {
    s.calls.push(Object.assign({}, params));
    if (s.fail) { return Promise.reject(new Error('network')); }
    const queue = () => s.items.map((item) => Object.assign({}, item));
    if (params.action === 'add') {
      if (!s.running) { return Promise.resolve({ result: { status: 'not_running', threadid, queue: queue() } }); }
      const item = { id: 'q-' + (++s.seq), text: params.text, createdAt: 1 };
      s.items.push(item);
      return Promise.resolve({ result: { status: 'queued', threadid, item, queue: queue() } });
    }
    if (params.action === 'remove') {
      const before = s.items.length;
      s.items = s.items.filter((item) => item.id !== params.id);
      return Promise.resolve({ result: { status: before === s.items.length ? 'not_found' : 'removed', threadid, queue: queue() } });
    }
    return Promise.resolve({ result: { status: 'listed', threadid, queue: queue() } });
  };
  return s;
}

function panel(options = {}) {
  const timers = clock();
  const sandbox = { setTimeout: timers.setTimeout, clearTimeout() {}, Promise, Date, Math, Object, Array, String, Number, window: { sessionStorage: { getItem: () => null, setItem() {} } } };
  const p = subject(pageClass(), PAGE_METHODS, sandbox);
  const srv = options.server || server('agent-1');
  const emitted = [];
  let composer = options.composer || '';
  Object.assign(p, {
    local: Object.assign({ Conversation: 'agent-1', IsProcessing: true, Messages: [] }, options.local || {}),
    tick() {},
    t: (key, fallback) => fallback,
    agentUiLanguage: () => 'fr',
    getAgentProvider: () => 'convertigo',
    getAgentContextUserId: () => 'studio',
    scrollChatBottom() {},
    focusQuestionInput() {},
    c8o: { callJsonObject: (requestable, params) => ({ async: () => (requestable === 'lib_ConvertigoAssistant.AgentQueueMessage' ? srv.answer(params) : Promise.reject(new Error(requestable))) }) },
    chatfooter: {
      RunQuestion: { emit: (event) => emitted.push(event) },
      getQuestionText: () => composer,
      setQuestionText: (text) => { composer = text; }
    }
  });
  return { p, srv, emitted, timers, composer: () => composer };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
// values made in the sandbox's realm, compared here as plain data
const plain = (value) => JSON.parse(JSON.stringify(value));

test('a message typed during a turn shows waiting at once, then as the server keeps it', async () => {
  const { p, srv } = panel();
  assert.equal(p.queueTigoMessage('  Ajoute un filtre par date.  '), true, 'the composer gives it up');
  assert.deepEqual(plain(p.getQueuedTigoMessages()).map((item) => [item.text, item.pending === true]), [['Ajoute un filtre par date.', true]]);
  await flush();
  assert.deepEqual(plain(p.getQueuedTigoMessages()).map((item) => [item.id, item.text, item.pending === true]), [['q-1', 'Ajoute un filtre par date.', false]]);
  assert.deepEqual(srv.calls[0], { threadid: 'agent-1', provider: 'convertigo', userId: 'studio', action: 'add', text: 'Ajoute un filtre par date.' });
  p.local.Conversation = 'agent-2';
  assert.deepEqual(plain(p.getQueuedTigoMessages()), [], 'another conversation shows its own queue only');
});

test('a read of the turn that comes before the server answers keeps the waiting message (headless bench 10/12)', async () => {
  const { p } = panel();
  p.queueTigoMessage('Ajoute aussi un filtre par date.');
  // the turn's read answers first, with the queue as the server has it (empty yet)
  p.applyQueuedTigoMessages([], 'agent-1');
  assert.deepEqual(plain(p.getQueuedTigoMessages()).map((item) => item.text), ['Ajoute aussi un filtre par date.']);
  await flush();
  // then the server's item replaces the page's own, once
  p.applyQueuedTigoMessages([{ id: 'q-1', text: 'Ajoute aussi un filtre par date.' }], 'agent-1');
  assert.deepEqual(plain(p.getQueuedTigoMessages()).map((item) => [item.id, item.pending === true]), [['q-1', false]]);
});

test('a message typed before a new conversation has its id waits, then goes to its queue', async () => {
  const { p, srv } = panel({ local: { Conversation: '', IsProcessing: true } });
  assert.equal(p.queueTigoMessage('Tapé tout de suite.'), true);
  assert.deepEqual(plain(p.getQueuedTigoMessages()).map((item) => item.text), ['Tapé tout de suite.'], 'shown at once');
  assert.equal(srv.calls.length, 0, 'nothing to queue it in yet');
  p.local.Conversation = 'agent-1';
  p.applyQueuedTigoMessages([], 'agent-1');
  await flush();
  assert.deepEqual(srv.calls.map((c) => [c.action, c.threadid, c.text]), [['add', 'agent-1', 'Tapé tout de suite.']]);
  assert.deepEqual(plain(p.getQueuedTigoMessages()).map((item) => [item.id, item.text]), [['q-1', 'Tapé tout de suite.']]);
  p.applyQueuedTigoMessages([{ id: 'q-1', text: 'Tapé tout de suite.' }], 'agent-1');
  await flush();
  assert.equal(srv.calls.length, 1, 'queued once');
  const idle = panel({ local: { Conversation: '', IsProcessing: false } });
  assert.equal(idle.p.queueTigoMessage('Rien ne tourne.'), false, 'no turn and no conversation: the composer sends it as usual');
});

test('a queue that fails gives the message back to the composer with a notice', async () => {
  const srv = server('agent-1');
  srv.fail = true;
  const { p, timers, composer } = panel({ server: srv, composer: 'brouillon' });
  p.queueTigoMessage('Mon message.');
  await flush();
  assert.deepEqual(plain(p.getQueuedTigoMessages()), []);
  assert.equal(composer(), 'brouillon\n\nMon message.', 'after what the composer holds');
  assert.match(p.local.TigoQueueNotice, /revenu dans la zone de saisie/);
  timers.run();
  assert.equal(p.local.TigoQueueNotice, '', 'the notice goes after a while');
});

test('a message queued just as the turn ends is sent as usual', async () => {
  const srv = server('agent-1', false);
  const { p, emitted } = panel({ server: srv, local: { IsProcessing: false } });
  p.queueTigoMessage('Juste à temps.');
  await flush();
  assert.deepEqual(plain(emitted), [{ question: 'Juste à temps.', images: [], attachments: [] }]);
  assert.deepEqual(plain(p.getQueuedTigoMessages()), []);
});

test('Edit takes the message back to the composer, Cancel drops it; one already sent is left alone', async () => {
  const { p, srv, composer } = panel();
  p.queueTigoMessage('Premier.');
  p.queueTigoMessage('Second.');
  await flush();
  const [first, second] = p.getQueuedTigoMessages();
  p.editQueuedTigoMessage(first);
  await flush();
  assert.equal(composer(), 'Premier.');
  assert.deepEqual(plain(p.getQueuedTigoMessages()).map((item) => item.text), ['Second.']);
  srv.items = [];
  p.editQueuedTigoMessage(second);
  await flush();
  assert.equal(composer(), 'Premier.', 'a message gone with a turn does not come back');
  srv.items = [{ id: 'q-9', text: 'Troisième.' }];
  p.applyQueuedTigoMessages(srv.items, 'agent-1');
  p.removeQueuedTigoMessage(p.getQueuedTigoMessages()[0]);
  await flush();
  assert.deepEqual(plain(p.getQueuedTigoMessages()), []);
});

test('the end of a turn sends the whole queue as one prompt through the composer, keeping the draft', () => {
  const { p, emitted, timers } = panel({ local: { IsProcessing: false, TigoLastRunStatus: 'completed' }, composer: 'je tape encore' });
  p.applyQueuedTigoMessages([{ id: 'q-1', text: 'Ajoute un filtre.' }, { id: 'q-2', text: ' Et trie par nom. ' }], 'agent-1');
  p.afterTigoTurnEnded();
  timers.run();
  assert.deepEqual(plain(emitted), [{ question: 'Ajoute un filtre.\n\nEt trie par nom.', images: [], attachments: [] }]);
  assert.deepEqual(plain(p.getQueuedTigoMessages()), [], 'hidden while on its way');
  const dispatch = p.takeTigoQueueDispatch();
  assert.equal(dispatch.count, 2);
  assert.equal(dispatch.draft, 'je tape encore');
  assert.equal(p.takeTigoQueueDispatch(), null, 'one send only carries it');
});

test('a stopped turn sends the queue too; a failed one holds it for "Send now"', () => {
  const stopped = panel({ local: { IsProcessing: false, TigoLastRunStatus: 'cancelled' } });
  stopped.p.applyQueuedTigoMessages([{ id: 'q-1', text: 'Fais plutôt ça.' }], 'agent-1');
  stopped.p.afterTigoTurnEnded();
  stopped.timers.run();
  assert.equal(stopped.emitted.length, 1);
  const failed = panel({ local: { IsProcessing: false, TigoLastRunStatus: 'failed' } });
  failed.p.applyQueuedTigoMessages([{ id: 'q-1', text: 'Et ensuite ?' }], 'agent-1');
  failed.p.afterTigoTurnEnded();
  failed.timers.run();
  assert.equal(failed.emitted.length, 0);
  assert.equal(failed.p.local.TigoQueueHeld, true);
  assert.equal(failed.p.getQueuedTigoMessages().length, 1);
  failed.p.sendQueuedTigoMessagesNow();
  assert.deepEqual(failed.emitted.map((e) => e.question), ['Et ensuite ?']);
  const busy = panel({ local: { IsProcessing: true, TigoLastRunStatus: 'completed' } });
  busy.p.applyQueuedTigoMessages([{ id: 'q-1', text: 'Pas encore.' }], 'agent-1');
  busy.p.afterTigoTurnEnded();
  busy.timers.run();
  assert.equal(busy.emitted.length, 0, 'never while a turn runs (a card waiting included)');
});

test('the server\'s answer to the send: its text in the bubble, the queue it left, the draft back', () => {
  const { p, timers, composer } = panel({ local: { IsProcessing: true, Messages: [{ type: 'user', msg: 'texte de la page' }, { type: 'assistant', writing: true }] } });
  p.local.TigoQueueSending = true;
  p.local.TigoQueueSendingAt = Date.now();
  p.onTigoQueueSendAnswer({ draft: 'brouillon' }, { result: { status: 'queued', userQuestion: 'texte du serveur', state: { threadid: 'agent-1', queuedMessages: [] } } });
  assert.equal(p.local.Messages[0].msg, 'texte du serveur');
  assert.equal(p.local.TigoQueueSending, false);
  timers.run();
  assert.equal(composer(), 'brouillon');
  assert.throws(() => p.onTigoQueueSendAnswer({}, { result: { status: 'queue_empty' } }), /tigo_queue_empty/);
});

test('a send another tab made first leaves no trace here; another failure keeps its bubble but never puts the text back', async () => {
  const msgs = () => [{ type: 'assistant', msg: 'A1' }, { type: 'user', msg: 'merged' }, { type: 'assistant', writing: true, msg: '' }];
  const aborted = panel({ local: { Messages: msgs(), StreamingIndex: 2, LastSentQuestion: 'merged' } });
  aborted.p.local.TigoQueueSendInFlight = { draft: '' };
  aborted.p.local.TigoQueueSendError = 'turn_running';
  aborted.p.recoverFailedTigoSend();
  assert.deepEqual(plain(aborted.p.local.Messages).map((m) => m.msg), ['A1']);
  assert.equal(aborted.p.local.IsProcessing, false);
  assert.equal(aborted.composer(), '', 'the queue keeps the text, not the composer');
  await flush();
  assert.equal(aborted.srv.calls[0].action, 'list', 'the queue is read again');
  const failed = panel({ local: { Messages: msgs(), StreamingIndex: 2, LastSentQuestion: 'merged', AgentOperationError: 'L’opération a échoué.' } });
  failed.p.local.TigoQueueSendInFlight = { draft: '' };
  failed.p.local.TigoQueueSendError = 'agent_send_timeout';
  failed.p.recoverFailedTigoSend();
  assert.deepEqual(plain(failed.p.local.Messages).map((m) => m.msg), ['A1', 'merged', 'L’opération a échoué.']);
  assert.equal(failed.composer(), '');
});

test('page.call marks the dispatch\'s send queued=true, and a reopened conversation sends its queue once its turn ended', async () => {
  const { p, timers, emitted } = panel({ local: { IsProcessing: false } });
  const seen = [];
  p.call = (requestable, params) => { seen.push([requestable, params]); return Promise.resolve(requestable.endsWith('SendMessageRouter')
    ? { result: { status: 'queued', id: 'run-2', userQuestion: 'A\n\nB', state: { threadid: 'agent-1', queuedMessages: [] } } }
    : { result: { id: 'agent-1', state: { threadid: 'agent-1', status: 'completed', queuedMessages: [{ id: 'q-1', text: 'Reste.' }] } } }); };
  p.global = {};
  p.installAgentSessionRecovery();
  await p.call('lib_ConvertigoAssistant.AgentResumeConversation', { threadid: 'agent-1' });
  assert.deepEqual(plain(p.getQueuedTigoMessages()).map((item) => item.text), ['Reste.']);
  assert.equal(p.local.TigoLastRunStatus, 'completed');
  timers.run();
  assert.deepEqual(emitted.map((e) => e.question), ['Reste.'], 'the reopened conversation sends its waiting message');
  await p.call('lib_ConvertigoAssistant.AgentSendMessageRouter', { Question: 'Reste.' });
  assert.equal(seen[1][1].queued, 'true');
  await p.call('lib_ConvertigoAssistant.AgentSendMessageRouter', { Question: 'Autre.' });
  assert.equal(seen[2][1].queued, undefined, 'a later send is a plain one');
});

test('the composer queues during a turn, and its send button stays while there is text', () => {
  const footerScript = blockWith('_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml', '/*Begin_c8o_CompImport*/');
  const f = subject('class Footer {' + footerScript.slice(footerScript.indexOf('/*Begin_c8o_CompFunction*/')) + '}',
    ['submitQuestionFromUI', 'canQueueQuestion'], {});
  let text = 'Corrige aussi le titre.';
  const queued = [];
  const emitted = [];
  Object.assign(f, {
    EnableChat: true, IsProcessing: true, Question: text,
    owner: { runLocalCommand: () => false, queueTigoMessage: (t) => { queued.push(t); return true; } },
    getQuestionText: () => text, setQuestionText: (t) => { text = t; },
    RunQuestion: { emit: (e) => emitted.push(e) }
  });
  assert.equal(f.canQueueQuestion(), true);
  f.submitQuestionFromUI({ preventDefault() {} });
  assert.deepEqual(queued, ['Corrige aussi le titre.']);
  assert.equal(text, '');
  assert.deepEqual(plain(emitted), [], 'never a send, never an answer of a card');
  assert.equal(f.canQueueQuestion(), false, 'no text: Stop alone');
  const footerYaml = read('_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml');
  assert.match(footerYaml, /↓Hidden \[ngx\.components\.UIAttribute-1782125441588\]: \n[^↓]+MobileSmartSourceType: script:this\.IsProcessing === true && !this\.canQueueQuestion\(\)\n/);
});

test('the page draws the queue under the turn, hooks the end of the reads, and keeps the YAML loadable', () => {
  const page = read('_c8oProject/mobilePages/Page.yaml');
  assert.match(page, /↓QueuedMessages \[ngx\.components\.UICustom-\d+\]: \n {10}comment: [^\n]+\n {10}htmlTemplate: '<div class="tigo-queue-wrap">/);
  assert.ok(page.indexOf('↓QueuedMessages [ngx.components.UICustom') < page.indexOf('↓SpinnerWrap [ngx.components.UIDynamicElement-1773100000015]'));
  assert.match(page, /↓StopMonitorProgress \[ngx\.components\.UICustomAction-1749377229589\]: [\s\S]{0,2400}page\.afterTigoTurnEnded\(\);/);
  assert.match(page, /page\.applyQueuedTigoMessages\(state\.queuedMessages, state\.threadid\);/);
  assert.match(page, /↓TigoQueueStyle \[ngx\.components\.UIStyle-\d+\]: \n/);
  for (const file of ['_c8oProject/mobilePages/Page.yaml', '_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml']) {
    const lines = read(file).split('\n');
    const bare = lines.filter((line) => /^ *(- )?(↑|→|↓)[^:]*:$|^ *(- )?(comment|htmlTemplate|styleContent|xmlizable|attrValue|varValue|actionValue|directiveSource|beanData|expression):$/.test(line));
    assert.deepEqual(bare, [], file + ': a node line keeps its trailing space');
  }
});
