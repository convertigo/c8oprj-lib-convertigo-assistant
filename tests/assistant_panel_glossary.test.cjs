// Lot 4 of the panel redesign: one word per thing (Settings / Réglages, Compétences, prompts pinned under the input
// bar, Advanced), one conversation in the singular, agents being checked say so, choices readable on light backgrounds.
// node --test tests/assistant_panel_glossary.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ts, read, pageClass } = require('./helpers/assistant-source.cjs');

const page = read('_c8oProject/mobilePages/Page.yaml');
const footer = read('_c8oProject/mobileSharedComponents/LightRagFooterComponent.yaml');
const plain = text => text.replace(/''/g, "'");
const ast = ts.createSourceFile('page.ts', pageClass(), ts.ScriptTarget.Latest, true);
function methods(names) {
  const found = ast.statements[0].members.filter(m => names.includes(m.name?.getText(ast))).map(m => m.getText(ast));
  assert.equal(found.length, names.length, names.join());
  const context = {};
  vm.runInNewContext(ts.transpileModule('class P {' + found.join('\n') + '}\nthis.P = P;', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, context);
  return new context.P();
}

test('the settings are Settings, Réglages, Impostazioni and Ajustes', () => {
  for (const title of ['Settings', 'Réglages', 'Impostazioni', 'Ajustes']) {
    assert.match(page, new RegExp('\\n\\s+Agent_Settings_Title: "' + title + '",'), title);
  }
  assert.doesNotMatch(page, /Agent_Settings_Title: "(AI Agent settings|Configuration Agent IA|Configurazione Agente IA|Configuración del Agente IA)"/);
  assert.match(page, /this\.t\("Agent_Settings_Title", "Réglages"\)/);
});

test('skills are Compétences in French, prompts are pinned under the input bar, the runtime tab is Advanced', () => {
  const text = plain(page);
  assert.match(text, /prompts:'Prompts', skills:'Compétences', mcp:'Connexions MCP', agent:'Agent et modèle', runtime:'Avancé'/);
  assert.match(text, /runtime:'Advanced'/);
  assert.match(text, /favorite:'Épingler sous la saisie', unfavorite:'Retirer de la saisie'/);
  assert.match(text, /favorite:'Pin under the input bar', unfavorite:'Unpin'/);
  assert.doesNotMatch(text, /'(Ajouter aux favoris|Retirer des favoris|Add to favorites|Remove from favorites|Runtime et stack|Runtime and stack)'/);
  assert.doesNotMatch(text, /promptHint:'[^']*favori/i);
  assert.match(plain(footer), /const fr = \{prompts:'Prompts',skills:'Compétences',/);
});

test('the program an agent runs on is its harness, never a runtime, in every language', () => {
  // 13/12: "Runtime local" read as jargon; the program installed for the chosen agent (Vibe, Codex, Claude Code) is its harness.
  const block = name => page.match(new RegExp('\\n\\s+' + name + ': \\{\\n([\\s\\S]*?)\\n\\s+\\}'))[1];
  const words = {
    en: { Agent_Runtime_Local: 'Agent harness', Agent_Runtime_Install: 'Install harness', Agent_Runtime_Reinstall: 'Reinstall harness',
      Agent_Runtime_Not_Installed: 'Harness not installed', Agent_Runtime_Ready: 'Harness ready.', Agent_Runtime_Up_To_Date: 'The harness is up to date.' },
    fr: { Agent_Runtime_Local: 'Harnais de l’agent', Agent_Runtime_Install: 'Installer le harnais', Agent_Runtime_Reinstall: 'Réinstaller le harnais',
      Agent_Runtime_Not_Installed: 'Harnais non installé', Agent_Runtime_Ready: 'Harnais prêt.', Agent_Runtime_Up_To_Date: 'Le harnais est à jour.' },
    it: { Agent_Runtime_Local: 'Harness dell’agente', Agent_Runtime_Install: 'Installa harness', Agent_Runtime_Reinstall: 'Reinstalla harness',
      Agent_Runtime_Not_Installed: 'Harness non installato', Agent_Runtime_Ready: 'Harness pronto.', Agent_Runtime_Up_To_Date: 'L’harness è aggiornato.' },
    es: { Agent_Runtime_Local: 'Harness del agente', Agent_Runtime_Install: 'Instalar harness', Agent_Runtime_Reinstall: 'Reinstalar harness',
      Agent_Runtime_Not_Installed: 'Harness no instalado', Agent_Runtime_Ready: 'Harness listo.', Agent_Runtime_Up_To_Date: 'El harness está actualizado.' }
  };
  for (const [language, entries] of Object.entries(words)) {
    const dictionary = block(language);
    for (const [key, text] of Object.entries(entries)) {
      assert.ok(dictionary.includes(key + ': "' + text + '"'), language + ' ' + key);
    }
    assert.doesNotMatch(dictionary.replace(/\bAgent_Runtime_\w+/g, ''), /runtime/i, language + ': no value says runtime');
  }
  assert.match(page, /Agent_Not_Ready_Install: "Le harnais de \{agent\} n’est pas installé/);
  const p = methods(['getAgentHarnessLabel', 'normalizeAgentProviderValue']);
  p.t = (key, fallback) => fallback;
  p.cleanProjectName = value => String(value || '').trim();
  for (const [provider, label] of Object.entries({ convertigo: 'Harnais de l’agent · Vibe', vibe: 'Harnais de l’agent · Vibe',
    codex: 'Harnais de l’agent · Codex', claude: 'Harnais de l’agent · Claude Code', '': 'Harnais de l’agent' })) {
    p.local = { AgentRuntime: {}, AgentRuntimeProvider: provider };
    assert.equal(p.getAgentHarnessLabel(), label, provider);
  }
  p.local = { AgentRuntime: { provider: 'vibe' }, AgentRuntimeProvider: 'convertigo' };
  assert.equal(p.getAgentHarnessLabel(), 'Harnais de l’agent · Vibe', 'the program the settings check names');
});

test('one conversation is in the singular', () => {
  const p = methods(['historySummary', 'historyText']);
  p.agentUiLanguage = () => 'fr';
  p.isEmbeddedInC8Oforms = () => false;
  p.local = { AgentConversations: [{ conversationId: 'a' }] };
  p.getHistoryItems = () => p.local.AgentConversations;
  p.historyMatches = 1;
  assert.equal(p.historySummary(), '1 conversation');
  p.local.AgentConversations = [{ conversationId: 'a' }, { conversationId: 'b' }];
  p.historyMatches = 2;
  assert.equal(p.historySummary(), '2 conversations');
  for (const one of ['one: "1 conversation", count: "{total} conversations", countSome: "{shown} sur {total}"', 'one: "1 conversazione", ', 'one: "1 conversación", ']) {
    assert.ok(page.includes(one), one);
  }
});

test('an agent being checked says so instead of "Needs setup"', () => {
  const p = methods(['getAgentProviderCheckState', 'agentProviderSettingsText']);
  p.local = { AgentSettingsRefreshRunning: true, AgentProviderChecks: { convertigo: { pending: true, startedAt: Date.now() } } };
  p.getAgentProviderDescriptor = () => null;
  for (const [language, text] of Object.entries({ fr: 'Vérification en cours', it: 'Verifica in corso', es: 'Verificando', en: 'Checking' })) {
    p.global = { currentLanguage: () => language };
    const state = p.getAgentProviderCheckState('convertigo');
    assert.equal(state.kind, 'checking');
    assert.match(state.text, new RegExp('^' + text + ' · \\d+ s$'));
  }
});

test('choices read as chosen on light backgrounds', () => {
  const style = plain(page.slice(page.indexOf('↓TigoLot4Style [')));
  assert.match(style, /\.forms-integrated \.agent-choice-button\.active,\n\s+:host-context\(\.force-light\) \.agent-choice-button\.active \{\n\s+--background: #0e7490;/);
  assert.match(style, /\.agent-provider-state\.is-checking \{/);
});
