// The panel's list of conversations a page at a time (test-nocode 09/12: 131 conversations, 4.27 MB, 5 to 7 s of
// placeholders when Tigo opened). The panel asks AgentListConversations for the first 30 summaries when it starts and when
// the toolbar opens the list, the next 30 at the end of the history, and the server's first page for a search, the project
// filter or the archived ones while it holds part of the conversations. A whole list another call hands back (create,
// resume, delete, rename) is complete again.
// node --test tests/assistant_conversation_pages.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass } = require('./helpers/assistant-source.cjs');

const page = read('_c8oProject/mobilePages/Page.yaml');
const plain = text => text.replace(/''/g, "'");
const ast = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
const PAGE_METHODS = ['agentConversationCriteria', 'agentConversationKey', 'agentConversationPage', 'withAgentConversationPage',
  'rememberAgentConversationPage', 'agentConversationUser', 'loadAgentConversationPage', 'scheduleAgentConversationReload',
  'agentRecentConversations', 'agentConversationById', 'agentConversationCount', 'reloadAgentConversationList'];
const timers = [];
function methods(names) {
  const found = ast.statements[0].members.filter(m => names.includes(m.name?.getText(ast))).map(m => m.getText(ast));
  assert.equal(found.length, names.length, names.join());
  const context = { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = () => {}; }, JSON, Date, Math, Number, String };
  vm.runInNewContext(ts.transpileModule('class P {' + found.join('\n') + '}\nthis.P = P;', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, context);
  return new context.P();
}
const flushTimers = () => { while (timers.length) timers.shift().fn(); };
const settle = () => new Promise(resolve => setImmediate(resolve));
const DAY = 86400000, NOW = Date.now();
const item = (n, fields = {}) => Object.assign({ conversationId: 'c' + n, title: 'Conversation ' + n, updatedAt: NOW - n * 60000, provider: 'convertigo', model: 'mistral-large-4' }, fields);

// A server of `total` conversations (c1 the latest), paged like AgentListConversations.
function panel(total = 95, extra = {}) {
  const p = methods([...PAGE_METHODS, 'getHistoryItems', 'historyText', 'historyDayLabel', 'historyArchivedCount', 'historySummary', 'historyRemaining',
    'getFormsHistoryItems', 'markConversation']);
  const all = [];
  for (let n = 1; n <= total; n++) all.push(item(n, extra.fields ? extra.fields(n) : {}));
  const calls = [];
  p.c8o = {
    callJsonObject(name, params) {
      calls.push({ name, params: JSON.parse(JSON.stringify(params)) });
      const matches = all.filter(c => (params.archived === 'true' ? c.archived === true : params.archived === 'false' ? c.archived !== true : true)
        && (!params.query || (c.title + ' ' + (c.nocodeContext ? c.nocodeContext.formName : '')).toLowerCase().includes(params.query.toLowerCase()))
        && (!params.targetProject || (c.nocodeContext && c.nocodeContext.formId === params.targetProject) || c.primaryProject === params.targetProject)
        && (!params.conversationId || c.conversationId === params.conversationId));
      const limit = Number(params.limit) || 0, offset = limit ? Number(params.offset) || 0 : 0;
      const shown = limit ? matches.slice(offset, offset + limit) : matches;
      const end = offset + shown.length;
      const result = limit ? { conversations: shown, total: matches.length, totalAll: all.length, archivedCount: all.filter(c => c.archived).length,
        offset, limit, hasMore: end < matches.length, nextOffset: end < matches.length ? end : -1 } : { conversations: shown };
      return { async: () => Promise.resolve({ result: JSON.parse(JSON.stringify(result)) }) };
    }
  };
  p.isAgentBridgeMode = () => true;
  p.getConfiguredAgentProvider = () => '';
  p.getAgentContextUserId = () => extra.userId || 'studio';
  p.getAgentSkillProfile = () => extra.profile || '';
  p.agentUiLanguage = () => 'en';
  p.isEmbeddedInC8Oforms = () => extra.profile === 'nocode';
  p.historyCurrentProject = () => extra.project || '';
  p.isFormsRecentHistory = () => false;
  p.getAgentProviderLabel = value => value;
  p.tick = () => {};
  p.local = {};
  return { p, calls, all };
}
const lists = calls => calls.filter(c => c.name === 'lib_ConvertigoAssistant.AgentListConversations');

test('the toolbar reads the first 30 summaries, and the history counts the server\'s conversations', async () => {
  const { p, calls } = panel(95);
  p.reloadAgentConversationList();
  assert.equal(p.local.AgentConversationsLoading, true, 'the placeholders while the first page comes');
  await settle();
  assert.deepEqual(lists(calls).map(c => [c.params.limit, c.params.offset, c.params.archived, c.params.query, c.params.targetProject]), [['30', '0', 'false', '', '']]);
  assert.equal(p.local.AgentConversations.length, 30);
  assert.equal(p.local.AgentConversationsLoading, false);
  assert.equal(p.getHistoryItems().length, 30);
  assert.equal(p.historySummary(), '30 of 95', 'the server\'s total, not the page\'s');
  assert.equal(p.historyRemaining(), 65, 'Show 30 more');
  assert.equal(p.agentConversationCount(), 95);
});

test('the end of the history reads the next page, once, after the pages already read', async () => {
  const { p, calls } = panel(95);
  p.reloadAgentConversationList();
  await settle();
  p.local.HistoryLimit = 60;
  p.getHistoryItems();
  p.getHistoryItems();
  flushTimers();
  flushTimers();
  await settle();
  assert.deepEqual(lists(calls).map(c => c.params.offset), ['0', '30'], 'one next page, while it is read');
  assert.equal(p.local.AgentConversations.length, 60);
  assert.deepEqual(p.getHistoryItems().map(c => c.conversationId).slice(28, 32), ['c29', 'c30', 'c31', 'c32']);
  assert.equal(p.historySummary(), '60 of 95');
  p.local.HistoryLimit = 120;
  p.getHistoryItems();
  flushTimers();
  await settle();
  p.getHistoryItems();
  flushTimers();
  await settle();
  assert.deepEqual(lists(calls).map(c => c.params.offset), ['0', '30', '60', '90']);
  assert.equal(p.local.AgentConversations.length, 95);
  assert.equal(p.historyRemaining(), 0);
  p.getHistoryItems();
  flushTimers();
  assert.equal(lists(calls).length, 4, 'nothing more to read');
});

test('a search, the project filter and the archived ones are asked of the server while the list holds part of them', async () => {
  const { p, calls } = panel(95, { project: 'frm-leave', fields: n => ({ title: n % 10 === 0 ? 'Congés ' + n : 'Conversation ' + n, archived: n > 90,
    nocodeContext: n % 2 ? { formId: 'frm-leave', formName: 'Leave' } : null }) });
  p.reloadAgentConversationList();
  await settle();
  assert.equal(p.historyArchivedCount(), 5, 'the archived ones are counted by the server, none of them is read');
  p.local.HistoryQuery = 'cong';
  p.getHistoryItems();
  p.local.HistoryQuery = 'congés';
  assert.equal(p.getHistoryItems().length, 3, 'the page read, filtered at once');
  flushTimers();
  await settle();
  const asked = lists(calls).slice(1);
  assert.deepEqual(asked.map(c => c.params.query), ['congés'], 'once the typing pauses, the last search only');
  assert.deepEqual(p.getHistoryItems().map(c => c.conversationId), ['c10', 'c20', 'c30', 'c40', 'c50', 'c60', 'c70', 'c80', 'c90']);
  assert.equal(p.historySummary(), '9 of 95');
  p.local.HistoryQuery = '';
  p.local.HistoryProjectOnly = true;
  p.getHistoryItems();
  flushTimers();
  await settle();
  assert.equal(lists(calls).at(-1).params.targetProject, 'frm-leave');
  p.local.HistoryProjectOnly = false;
  p.local.HistoryShowArchived = true;
  p.getHistoryItems();
  flushTimers();
  await settle();
  assert.equal(lists(calls).at(-1).params.archived, 'true');
  assert.deepEqual(p.getHistoryItems().map(c => c.conversationId), ['c91', 'c92', 'c93', 'c94', 'c95']);
});

test('archiving a conversation of a page moves the server\'s counts with it', async () => {
  const { p } = panel(40);
  p.reloadAgentConversationList();
  await settle();
  p.getAgentContextUserId = () => 'studio';
  p.c8o.callJsonObject = () => ({ async: () => Promise.resolve({ result: { ok: true } }) });
  p.markConversation(p.local.AgentConversations[0], 'archived');
  assert.equal(p.historyArchivedCount(), 1);
  assert.equal(p.local.AgentConversationsPage.total, 39);
});

test('a whole list another call hands back is complete: no page is read, the counts are the list\'s', async () => {
  const { p, calls } = panel(95);
  p.reloadAgentConversationList();
  await settle();
  const whole = [item(1), item(2, { archived: true }), item(3)];
  p.local.AgentConversations = whole; // the SetConversations of a resume, a delete or a rename
  assert.equal(p.agentConversationPage(), null);
  p.local.HistoryLimit = 60;
  p.local.HistoryQuery = 'conversation';
  p.getHistoryItems();
  flushTimers();
  await settle();
  assert.equal(lists(calls).length, 1);
  assert.equal(p.historyArchivedCount(), 1);
  assert.equal(p.agentConversationCount(), 3);
});

test('the No Code home asks the server for the latest three of the open application when the page does not hold them', async () => {
  const { p, calls } = panel(60, { profile: 'nocode', userId: 'forms-user', fields: n => ({ nocodeContext: { formId: n > 50 ? 'frm-old' : (n % 2 ? 'frm-a' : 'frm-b'), formName: 'App' } }) });
  p.isFormsRecentHistory = () => true;
  p.reloadAgentConversationList();
  await settle();
  p.local.NoCodeSelectedFormId = 'frm-old';
  assert.deepEqual(p.getFormsHistoryItems(), [], 'none in the first page');
  flushTimers();
  await settle();
  const recent = lists(calls).at(-1).params;
  assert.deepEqual([recent.targetProject, recent.limit, recent.archived, recent.query], ['frm-old', '3', 'false', '']);
  assert.deepEqual(p.getFormsHistoryItems().map(c => c.conversationId), ['c51', 'c52', 'c53']);
  p.getFormsHistoryItems();
  flushTimers();
  assert.equal(lists(calls).length, 2, 'asked once per application');
  p.local.NoCodeSelectedFormId = 'frm-a';
  assert.deepEqual(p.getFormsHistoryItems().map(c => c.conversationId), ['c1', 'c3', 'c5'], 'held by the page: nothing asked');
  flushTimers();
  assert.equal(lists(calls).length, 2);
});

test('a No Code Studio reloaded on a conversation the page does not hold opens it again, asked of the server once', async () => {
  const { p, calls } = panel(60, { profile: 'nocode', userId: 'forms-user' });
  p.reloadAgentConversationList();
  await settle();
  assert.equal(p.agentConversationById('c55'), null);
  assert.equal(p.agentConversationById('c55'), null, 'while it is read');
  await settle();
  assert.equal(p.agentConversationById('c55').conversationId, 'c55');
  assert.deepEqual(lists(calls).slice(1).map(c => [c.params.conversationId, c.params.limit]), [['c55', '1']]);
});

test('the panel reads its first page when it starts, and counts the user\'s conversations in its resume line', () => {
  const start = plain(page.slice(page.indexOf('var listParams = {'), page.indexOf('}).catch(function(error) {', page.indexOf('var listParams = {'))));
  assert.match(start, /listParams = page\.withAgentConversationPage\(listParams, 0\);/);
  assert.match(start, /callJsonObject\('lib_ConvertigoAssistant\.AgentListConversations', listParams\)/);
  assert.match(start, /page\.rememberAgentConversationPage\(result, listParams\);/);
  assert.ok(!/\.replace\(''\{count\}'', '''' \+ this\.local\.AgentConversations\.length\)/.test(page), 'the resume line counts the server\'s conversations');
  assert.match(page, /\.replace\(''\{count\}'', '''' \+ this\.agentConversationCount\(\)\)/);
});
