// The Tigo panel passes the MCP's preview captures (nocode-form-preview-capture) to the No Code Studio page that hosts
// it, and brings the page's PNG back to AgentHostRequestResult. A page that cannot capture answers unsupported at once;
// a page whose tab is not shared yet makes the panel show a card, whose click lets the page ask the browser to share. A page
// in a browser that cannot share a tab (Safari, Firefox) draws the preview itself after the same click: the card says so.
// node --test tests/assistant_preview_capture_panel.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ts, pageClass } = require('./helpers/assistant-source.cjs');
const root = path.resolve(__dirname, '..');
const pageYaml = fs.readFileSync(path.join(root, '_c8oProject/mobilePages/Page.yaml'), 'utf8');

const METHODS = ['forwardAgentHostRequests', 'onPreviewCaptureResult', 'sendPreviewCaptureResult', 'offerPreviewShare', 'onPreviewShareCta', 'previewShareUnavailable', 'previewTurnCard', 'previewCardWaits', 'previewSharedText',
  'agentPreviewText', 'agentUiLanguage', 'feedbackCard', 'normalizeAgentHostContextValue', 'onFeedbackCta', 'agentFeedbackText', 'toolCallMedia',
  'applyAgentHostContext', 'endAgentHostTurn'];
const pageAst = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
const members = pageAst.statements[0].members.filter((m) => m.name && METHODS.includes(m.name.getText(pageAst)));
assert.deepEqual(members.map((m) => m.name.getText(pageAst)).sort(), [...METHODS].sort());
const sandbox = {};
vm.runInNewContext(ts.transpileModule('class View { ' + members.map((m) => m.getText(pageAst)).join('\n') + ' }; this.View = View;',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, sandbox);

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
function panel({ capabilities = ['preview-capture'], embedded = true } = {}) {
  const view = new sandbox.View();
  const posted = [], calls = [];
  view.global = { currentLanguage: () => 'fr' };
  view.local = { Messages: [{ type: 'assistant', writing: true }], Conversation: 'agent-1' };
  view.agentHostContext = { capabilities };
  view.tick = () => {};
  view.scrollChatBottom = () => {};
  view.isEmbeddedInC8Oforms = () => embedded;
  view.postAgentHostMessage = (message) => { posted.push(JSON.parse(JSON.stringify(message))); return embedded; };
  view.getAgentContextUserId = () => 'gregoryv@convertigo.com';
  view.c8o = { callJsonObject: (name, params) => { calls.push([name, JSON.parse(JSON.stringify(params))]); return { async: () => Promise.resolve({}) }; } };
  return { view, posted, calls };
}
const request = (id, extra) => Object.assign({ requestId: id, kind: 'preview-capture', formId: '1792769924346', formName: 'Congés', page: '2', device: 'mobile' }, extra);

test('a request is passed to the page that declares preview-capture, once', () => {
  const { view, posted, calls } = panel();
  view.forwardAgentHostRequests([request('cap-1')], 'agent-1');
  view.forwardAgentHostRequests([request('cap-1')], 'agent-1');
  assert.deepEqual(posted, [{ type: 'ConvertigoAssistant.preview-capture', payload: { requestId: 'cap-1', formId: '1792769924346', formName: 'Congés', page: '2', device: 'mobile' } }]);
  assert.equal(calls.length, 0);
  view.forwardAgentHostRequests([request('cap-2', { kind: 'other' }), request('', {})], 'agent-1');
  assert.equal(posted.length, 1, 'only preview captures, with an id');
});

test('a page that cannot capture, or no page, answers unsupported at once', () => {
  for (const options of [{ capabilities: [] }, { embedded: false }]) {
    const { view, posted, calls } = panel(options);
    view.forwardAgentHostRequests([request('cap-1')], 'agent-1');
    assert.equal(posted.length, 0);
    assert.deepEqual(calls, [['lib_ConvertigoAssistant.AgentHostRequestResult',
      { threadid: 'agent-1', requestId: 'cap-1', status: 'failed', image: '', reason: 'unsupported', userId: 'gregoryv@convertigo.com' }]]);
  }
});

test('the page\'s PNG goes to AgentHostRequestResult; anything else than a PNG fails the capture', () => {
  const { view, calls } = panel();
  view.forwardAgentHostRequests([request('cap-1'), request('cap-2')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'done', image: PNG });
  view.onPreviewCaptureResult({ requestId: 'cap-2', status: 'done', image: 'data:text/html;base64,PGI+' });
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'done', image: PNG });
  assert.deepEqual(calls.map(([, p]) => [p.requestId, p.status, p.image, p.reason]), [['cap-1', 'done', PNG, ''], ['cap-2', 'failed', '', 'capture_failed']]);
  const failing = panel();
  failing.view.forwardAgentHostRequests([request('cap-3')], 'agent-1');
  failing.view.onPreviewCaptureResult({ requestId: 'cap-3', status: 'failed', reason: 'render_timeout' });
  assert.equal(failing.calls[0][1].reason, 'render_timeout');
});

test('a tab not shared yet: the request waits and one card of the turn asks the user', () => {
  const { view, posted, calls } = panel();
  view.forwardAgentHostRequests([request('cap-1'), request('cap-2')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'waiting_sharing' });
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'waiting_sharing' });
  view.onPreviewCaptureResult({ requestId: 'cap-2', status: 'waiting_sharing' });
  assert.deepEqual(calls.map(([, p]) => [p.requestId, p.status]), [['cap-1', 'waiting_sharing'], ['cap-2', 'waiting_sharing']]);
  const cards = view.local.Messages.filter((m) => m.type === 'feedback');
  assert.equal(cards.length, 1);
  const card = cards[0];
  assert.equal(card.variant, 'preview');
  assert.equal(card.title, 'Aperçu pour Tigo');
  assert.match(card.message, /voir l’aperçu de « Congés »/);
  assert.match(card.message, /Autorisez le partage de cet onglet : il prend fin au plus tard avec cette réponse de Tigo/);
  assert.doesNotMatch(card.message, /session de votre navigateur/, 'the page stops the share at the end of the turn at the latest');
  assert.deepEqual(JSON.parse(JSON.stringify(card.actions)).map((a) => a.label), ['Autoriser l’aperçu', 'Pas maintenant']);
  assert.deepEqual(JSON.parse(JSON.stringify(card.previewRequestIds)), ['cap-1', 'cap-2']);
  view.onFeedbackCta(card, card.actions[0]);
  assert.deepEqual(posted.at(-1), { type: 'ConvertigoAssistant.preview-share.start', payload: { requestIds: ['cap-1', 'cap-2'] } });
  assert.equal(card.actions.length, 0);
  assert.equal(card.message, 'Si le navigateur ouvre une fenêtre, acceptez-y le partage de cet onglet. Sinon, la page prépare elle-même l’image de l’aperçu…');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'done', image: PNG });
  assert.equal(calls.at(-1)[1].status, 'done');
  assert.equal(card.message, 'Aperçu partagé avec Tigo.');
});

test('Pas maintenant declines what waits, and the page drops it', () => {
  const { view, posted, calls } = panel();
  view.forwardAgentHostRequests([request('cap-1')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'waiting_sharing' });
  const card = view.local.Messages.find((m) => m.variant === 'preview');
  view.onFeedbackCta(card, card.actions[1]);
  assert.deepEqual(posted.at(-1), { type: 'ConvertigoAssistant.preview-share.decline', payload: { requestIds: ['cap-1'] } });
  assert.deepEqual(calls.at(-1)[1], { threadid: 'agent-1', requestId: 'cap-1', status: 'failed', image: '', reason: 'declined', userId: 'gregoryv@convertigo.com' });
  assert.equal(card.message, 'D’accord, Tigo continue sans voir l’aperçu.');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'done', image: PNG });
  assert.equal(calls.length, 2, 'a late image of a declined capture is not sent');
});

test('the capture shows as a thumbnail in its call row, with its description', () => {
  const { view, calls } = panel();
  const media = view.toolCallMedia({ rawTitle: 'convertigo_nocode-form-preview-capture', status: 'completed', input: '{"formId":"1","question":"Le bouton est-il visible ?"}',
    detail: '{"status":"captured","captureId":"cap-1","path":"/workspace/agents/vibe/users/g/conversations/agent-1/attachments/preview-1-2-mobile-1.png","width":780,"description":"**Formulaire** Congés"}' });
  assert.equal(media.path, '/workspace/agents/vibe/users/g/conversations/agent-1/attachments/preview-1-2-mobile-1.png');
  assert.equal(media.question, 'Le bouton est-il visible ?');
  assert.equal(media.description, 'Formulaire Congés');
  assert.deepEqual(calls[0], ['lib_ConvertigoAssistant.AgentWorkspaceImage', { path: media.path }]);
  assert.equal(view.toolCallMedia({ rawTitle: 'nocode-form-preview-capture', status: 'completed', detail: '{"status":"unavailable","reason":"no_page"}' }), null);
});

test('the host context keeps what the page can do; the read of the turn and the page\'s answer are wired', () => {
  const { view } = panel();
  for (const name of ['ensureC8OformsEmbeddedStyles', 'applyC8OformsHostLanguage', 'applyC8OformsHostTheme', 'scheduleAgentSettingsRefreshAfterHostContext', 'syncFooterPlaceholder']) {
    view[name] = () => {};
  }
  view.applyAgentHostContext({ embedMode: 'c8oforms', capabilities: ['preview-capture', 7], previewSharing: false });
  assert.deepEqual(JSON.parse(JSON.stringify(view.local.AgentHostContext)), { embedMode: 'c8oforms', previewSharing: false, capabilities: ['preview-capture', '7'] });
  assert.match(pageYaml, /if \(response\.hostRequests && page\.forwardAgentHostRequests\) \{\n\s+page\.forwardAgentHostRequests\(\[\]\.concat\(response\.hostRequests\), state\.threadid \|\| response\.threadid \|\| page\.local\.Conversation\);/);
  assert.match(pageYaml, /if \(type === ''ConvertigoAssistant\.preview-capture\.result''\) \{\n\s+this\.onPreviewCaptureResult\(data\.payload \|\| \{\}\);/);
});

test('the end of a turn tells the page that captures previews, once per turn, so that it stops the share of its tab', () => {
  const { view, posted } = panel();
  assert.equal(view.endAgentHostTurn('run-1'), true);
  view.endAgentHostTurn('run-1');
  assert.deepEqual(posted, [{ type: 'ConvertigoAssistant.turn-end', payload: { runid: 'run-1' } }]);
  view.endAgentHostTurn(42);
  assert.deepEqual(posted.at(-1), { type: 'ConvertigoAssistant.turn-end', payload: { runid: '42' } }, 'the next turn too');
  for (const options of [{ capabilities: [] }, { embedded: false }]) {
    const other = panel(options);
    assert.equal(other.view.endAgentHostTurn('run-1'), false);
    assert.equal(other.posted.length, 0, 'a page that captures nothing hears nothing');
  }
  assert.match(pageYaml, /if \(\(isCompleted \|\| isFailed\) && page\.endAgentHostTurn\) \{\n\s+page\.endAgentHostTurn\(state\.runid != null \? state\.runid : response\.id\);/);
});

test('a page that draws the preview itself (Safari, Firefox): the same card, which says that no tab is shared', () => {
  const { view, posted, calls } = panel();
  view.forwardAgentHostRequests([request('cap-1'), request('cap-2')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'waiting_sharing', mode: 'render' });
  view.onPreviewCaptureResult({ requestId: 'cap-2', status: 'waiting_sharing', mode: 'render' });
  assert.deepEqual(calls.map(([, p]) => [p.requestId, p.status]), [['cap-1', 'waiting_sharing'], ['cap-2', 'waiting_sharing']]);
  const cards = view.local.Messages.filter((m) => m.type === 'feedback');
  assert.equal(cards.length, 1);
  const card = cards[0];
  assert.equal(card.title, 'Aperçu pour Tigo');
  assert.equal(card.message, 'Tigo voudrait voir l’aperçu de « Congés » pour vérifier son rendu. Si vous l’autorisez, la page en fait elle-même une image, sans partager cet onglet : seule l’image de l’aperçu est envoyée, et votre accord prend fin au plus tard avec cette réponse de Tigo.');
  assert.deepEqual(JSON.parse(JSON.stringify(card.actions)).map((a) => a.label), ['Autoriser l’aperçu', 'Pas maintenant'], 'the consent is asked all the same');
  view.onFeedbackCta(card, card.actions[0]);
  assert.deepEqual(posted.at(-1), { type: 'ConvertigoAssistant.preview-share.start', payload: { requestIds: ['cap-1', 'cap-2'] } }, 'the page decides how');
  assert.equal(card.message, 'La page prépare l’image de l’aperçu…', 'no window of the browser to accept');
  view.onPreviewCaptureResult({ requestId: 'cap-1', status: 'done', image: PNG });
  assert.equal(card.message, 'Aperçu partagé avec Tigo.');
  view.onPreviewCaptureResult({ requestId: 'cap-2', status: 'failed', reason: 'unsupported_browser' });
  assert.equal(calls.at(-1)[1].reason, 'unsupported_browser');

  const declining = panel();
  declining.view.forwardAgentHostRequests([request('cap-3')], 'agent-1');
  declining.view.onPreviewCaptureResult({ requestId: 'cap-3', status: 'waiting_sharing', mode: 'render' });
  const other = declining.view.local.Messages.find((m) => m.variant === 'preview');
  declining.view.onFeedbackCta(other, other.actions[1]);
  assert.equal(declining.calls.at(-1)[1].reason, 'declined');
  assert.equal(other.message, 'D’accord, Tigo continue sans voir l’aperçu.');
});

test('the card of each mode has its texts in the four languages, and each says how long the consent lasts', () => {
  const { view } = panel();
  const texts = {};
  for (const language of ['fr', 'en', 'it', 'es']) {
    view.global = { currentLanguage: () => language };
    texts[language] = Object.fromEntries(['text', 'textRender', 'allowing', 'allowingRender'].map((key) => [key, view.agentPreviewText(key)]));
  }
  for (const language of ['fr', 'it', 'es']) {
    for (const key of ['text', 'textRender', 'allowing', 'allowingRender']) {
      assert.notEqual(texts[language][key], texts.en[key], language + ' ' + key + ' is translated');
    }
  }
  for (const language of ['fr', 'en', 'it', 'es']) {
    assert.match(texts[language].text, /\{form\}/);
    assert.match(texts[language].textRender, /\{form\}/);
    assert.doesNotMatch(texts[language].text, /session/, language + ': the share does not last the browser session');
  }
  assert.match(texts.en.textRender, /without sharing this tab/);
  assert.match(texts.it.textRender, /senza condividere questa scheda/);
  assert.match(texts.es.textRender, /sin compartir esta pestaña/);
});

test('after Allow on a tab share, the card holds whether the browser opens its share window or the page falls back', () => {
  // Since C8Oforms 2.4.0-beta23 a browser that opens no share window (an embedded browser) gets the preview from the page
  // itself, 20 s or so after the click: "Accept the share in the browser window" then pointed at a window that never came
  // (test-nocode 11/12). The panel learns which case it is only when the page answers, so the sentence says both.
  const { view } = panel();
  const window = { fr: /Si le navigateur ouvre une fenêtre, /, en: /^If the browser opens a window, /, it: /^Se il browser apre una finestra, /, es: /^Si el navegador abre una ventana, / };
  const fallback = { fr: /Sinon, la page prépare elle-même l’image de l’aperçu/, en: /Otherwise the page makes the image of the preview itself/,
    it: /Altrimenti la pagina crea da sola l’immagine dell’anteprima/, es: /Si no, la página crea ella misma la imagen de la vista previa/ };
  for (const language of ['fr', 'en', 'it', 'es']) {
    view.global = { currentLanguage: () => language };
    const text = view.agentPreviewText('allowing');
    assert.match(text, window[language], language + ': the share window is a case, not a promise');
    assert.match(text, fallback[language], language + ': the fallback of the page is said');
    assert.notEqual(text, view.agentPreviewText('allowingRender'), language + ': a page that only draws keeps its own sentence');
  }
  // the card of a tab share shows it after the click, and still ends on the shared preview when the image comes
  view.forwardAgentHostRequests([request('cap-9')], 'agent-1');
  view.onPreviewCaptureResult({ requestId: 'cap-9', status: 'waiting_sharing' });
  view.global = { currentLanguage: () => 'fr' };
  const card = view.local.Messages.find((m) => m.variant === 'preview');
  view.onFeedbackCta(card, card.actions[0]);
  assert.match(card.message, /Si le navigateur ouvre une fenêtre, .* Sinon, la page prépare elle-même/);
  view.onPreviewCaptureResult({ requestId: 'cap-9', status: 'done', image: PNG });
  assert.equal(card.message, 'Aperçu partagé avec Tigo.');
});
