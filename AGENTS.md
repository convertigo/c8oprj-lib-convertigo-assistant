# Convertigo Assistant Notes

This project is the user-facing AI agent assistant embedded in Convertigo
Studio/Web/NoCode. Keep this file current when workflow decisions, UI behavior,
or bridge contracts change, so another agent can resume the work without
rediscovering the same context.

## Convertigo Project Editing

- Do not hand-edit `_c8oProject/*.yaml` or `c8oProject.yaml`.
- Use the Convertigo MCP tools for every Convertigo object mutation, then verify
  the live tree with `databaseobject_tree_get` when needed.
- Direct edits are acceptable for plain source files such as `js/*.js`,
  `css/*.css`, documentation, and this `AGENTS.md`.
- After editing JavaScript helpers, run `node --check` on the touched files.
- Local Bridge `postForm` calls bypass the proxy only for the literal loopback
  hosts `localhost`, `127.0.0.1` and `::1`. Remote Bridge URLs keep the engine's
  proxy selection through `Engine.theApp.httpClient4`, with bounded requests and
  explicit per-session cookies (no shared client cookie handling). The legacy
  URL connection path remains for engines without that client. Cover this with
  `tests/assistant_proxy_loopback.test.cjs`.
- Stack archives are imported through the engine's referenced-project manager;
  this library does not start a separate npm/pip installer. Runtime processes
  belong to the Bridge and use the engine's single subprocess proxy relay.
- Do not patch generated frontend output under `DisplayObjects`, `_private`,
  `dist`, or similar generated directories.

## Current Purpose

- The former "component assistant" UI is becoming Tigo, the general Convertigo
  agent surface.
- The agent should act on the currently selected Convertigo project through the
  bridge and Convertigo MCP, not only generate component snippets.

## backend-apps deployment boundary

- For `assistant.convertigo.com`, deploy only `lib_ConvertigoAssistant` on
  `backend-apps.convertigo.net`. Neither `lib_ConvertigoAgentBridge` nor
  `lib_ConvertigoMCP` is required on this hosting server; do not deploy them there
  when publishing or updating the Studio bundle.
- The Studio bundle still contains all three projects. Install the Assistant,
  Bridge and MCP together in the developer's Studio, where the CLI agents, MCP
  tools, conversations and wrapper quotas run.
- A separate server/NoCode installation that actually executes agents has its
  own full-stack requirements. Do not apply those requirements to backend-apps
  merely because it hosts the public Assistant frontend. TigoAccess is a
  separate hosted service and is unaffected by this rule.
- Existing Figma and LightRAG areas still exist; keep agent-specific changes
  scoped to the agent page/bridge path unless the user asks otherwise.
- Built-in prompt titles and bodies must use the selected UI language (English
  and French). Do not append a French response instruction to an English body.
  Source comments and repository documentation remain in English.

## Current 1.2.0 Roadmap

- Rework the Tigo agent page toward the Codex Desktop interaction model while keeping
  it usable in a narrow Studio/C8Oforms drawer.
- Keep conversation management in a compact top cartouche or popover, not in a
  permanent left sidebar. Show provider, model, state, and creation time.
- Agent provider selection is a global setting exposed in the agent management
  panel/drawer, not in the prompt footer and not asked again for every new
  conversation. Model and reasoning remain lightweight prompt/runtime controls.
  Managed Convertigo skills remain invisible to the user. On the private Flow
  integration branch, the `studio` user has one history and one Codex home with
  both `convertigo-generalist` and the Flow skill pack; the routing profile is
  only a hint. C8Oforms/NoCode uses a different authenticated user and only
  `convertigo-nocode`. Do not expose Flow from the 8.4.4 release branch yet.
- Treat Flow as an alpha capability. The Assistant may expose or mention it only
  when the running Convertigo version is at least 8.5.0 and both
  `lib_flow_engine` and `lib_flow_mcp` are loaded. Normalize stale conversation
  profiles back to the standard Studio profile when that gate is closed.
- Models and reasoning choices must come from the bridge/CLI capability contract,
  not from UI-only hardcoded lists.
- The prompt effort selector uses both the selected model's `reasoningLevels`
  and the provider's `supports.reasoning`. The Bridge must keep those consistent
  when restoring a gateway offer. Cover returning from settings and restoring
  the saved effort with `tests/assistant_reasoning_effort.test.cjs`.
- Tigo 1.5 favorites can insert prompts into the draft of new or existing
  conversations, without auto-send. Keep classic How-To suggestions separate.
- Preserve accumulated progress steps after completion and collapse them by
  default, similar to Codex Desktop.
- Build the style with light/dark theme variables now, then align it with
  C8Oforms in a second pass.

## Bridge Contract

- The panel interceptor, Assistant-to-Bridge HTTP transport and internal sequence
  helper always mark Tigo requests with `__nolog=true` or `X-Convertigo-No-Log`.
  The Assistant's entry sequences include `js/tigo_request_logs.js` to read
  `agentbridge.mcp.nolog` on each request. When false, it removes the MDC flag for
  the rest of the sequence. `GetVersion` reports version and host. Keep managed
  token creation, key bootstrap and calls that exchange credentials under
  `__nolog=true`, including in diagnostic mode.
- Main client file: `js/agent_bridge_client.js`.
- Bridge project: `c8oprj-lib-convertigo-agent-bridge`.
- Codex is the priority provider; Vibe remains supported. Claude Code is the
  third provider: it follows the Codex resident path (`agent_claude_start` /
  `agent_claude_prompt`), keeps its session id in `externalSessionId`, and stores
  its managed home in `claudeHome`. Provider-specific sequence names come from
  `providerSequence(provider, action)` and resident behaviour from
  `isResidentProvider(provider)` in `js/agent_bridge_client.js`; do not add new
  `provider === "codex"` forks for behaviour Claude shares.
- Claude authentication has no in-app sign-in flow: the bridge copies local
  Claude credentials, and the UI asks the user to run `claude auth login`.
- Non-resident setup returning `authentication_required` must preserve a
  structured `setup_required` response and its credential diagnostic, including
  after explicit installation. Do not start the agent or suggest reinstalling
  to repair missing credentials. Convertigo NoCode guidance refers to server
  administration; Studio retains its workspace instructions. Cover this with
  `node --test tests/assistant_setup_failure.test.cjs`.
- In the C8Oforms embedded surface, successful `nocode-form-create`,
  `nocode-app-create`, `nocode-form-edit`, `nocode-form-update`, and `nocode-form-get` results are
  returned as `state.formMutation`. Derive the subject ID only from the
  structured saved/fetched form, never from the previous host selection or
  narrative text. Reads use `changed: false`; a read of the same form after a
  mutation must retain the mutation signal.
  The Assistant then posts `ConvertigoAssistant.form-updated` to the validated
  `hostOrigin` on the first polling response containing the saved/fetched form,
  without waiting for run completion; C8Oforms checks access, selects the subject,
  and opens its editor if needed. On the current form, preserve the active
  page/selection when they still exist, and never replace local editor contents
  for a read-only focus. Keep Studio and collapsed progress/final UI unchanged.
- The Bridge status of a session carries `sandbox` (`scope`, `policy`, `source`,
  `configured`, `confined`, `landlockAbi`; Bridge 0.4.28 and later): what the
  agent may do, as the Bridge applied it at start. `rememberSessionSandbox` keeps
  it on the conversation, `publicState` hands it to the page, which shows the
  sandbox badge in the side column (wide) and in the status dock (chip, tab and
  drawer, narrow), in Studio and C8Oforms alike. A Studio session reads
  "Unrestricted"; a No Code session on Codex or Claude reads "Full access" (only
  Vibe applies `agents.tool_policy`). Texts live in `agentSandboxText` (fr, en,
  it, es). Cover with `node --test tests/assistant_sandbox_badge.test.cjs`.
- Deduplicate form notifications per run/resource/result, including the terminal
  polling response. Baserow auto-navigation is intentionally out of scope: the
  user does not want changes to the authenticated `/c8o/` gateway.
- The agent configuration panel shows the managed CLI installed/latest version
  and exposes explicit install, update, and reinstall actions. Opening the panel
  may request a latest-version check cached for six hours under
  `<workspaceRoot>/agents`; normal prompts must not query the package registry
  or silently update the runtime. Startup uses the Bridge presence-only check
  and must not invoke either CLI.
- In the texts the panel shows, the program installed for the chosen agent is
  its harness: "harnais" in French, "harness" in English, Italian and Spanish,
  with the program's display name beside the section title
  (`getAgentHarnessLabel`). Keys, variables and classes keep `Runtime`.
  "Runtime" stays only for other things (Python, Node, the Tigo stack). Cover
  with `node --test tests/assistant_panel_glossary.test.cjs`.
- Refresh provider settings after a successful runtime update so model and
  reasoning choices come from the newly installed CLI. Existing agent processes
  may require a restart or a new conversation before using the new runtime.
- Settings that show are always the settings page (`isAgentSettingsPageShown`), also
  while the chosen agent is not ready once the page was closed. A note under the agent
  cards says how to connect that agent (sign-in, install, check running) and offers the
  way back to a ready agent (`getAgentNotReadyText`, `useReadyAgentProvider`). Closing
  the settings on an agent that is not ready goes back to the agent in use when they
  opened, else the saved default, else the first ready one; a runtime install still
  running keeps its agent (`AgentRuntimeInstallProvider`). The No Code router reads
  only the agent in use: a card whose agent the panel has not read starts the settings
  check (`startAgentProviderCheck`), never shows a runtime to install. Cover with
  `node --test tests/nocode-agent-not-ready.test.cjs`.
- The settings page shows one section at a time. `SettingsTabs` (a UICustom at the
  top of `CreateSettings`) lists Agent and model, Preferences, Account, Advanced and
  the Library (Prompts, Skills, MCP connections), each with its state; a tab only
  calls `onTigoResourcesAccordionChange`, so the active tab is the open accordion
  (`local.ResourceAccordion`) and code that opens a section keeps working.
  Preferences (`PrefsCategory`) holds Reveal, the feedback mode and confirm-before-
  modifying. `TigoSettingsTabsStyle` hides the accordion headers, shows the tabs as a
  row in narrow views (the docked Studio panel) and as a side list from 1100 px, puts
  agents and model side by side from 760 px, and keeps each agent card to one compact
  row with its ready state. Cover with `node --test tests/assistant_settings_tabs.test.cjs`.
- Settings and runtime discovery may use the visible user-scoped Codex home.
  Studio/generalist conversations that expose the managed JxBrowser viewer use
  a conversation-scoped Codex home so each resident Playwright MCP keeps its own
  stable CDP endpoint.
- Managed Codex homes are visible directories under the Convertigo workspace,
  ending with `codex-home`, not `.codex-home`.
- Do not auto-start Vibe when no conversation exists; the user should be able to
  choose the agent/provider for a new conversation.
- Do not auto-resume the latest conversation on view startup. Startup should
  prepare settings and list conversations; the first prompt creates a new
  conversation unless an explicit conversation is resumed.
- Forms conversations persist an allowlisted `nocodeContext` (form, page and
  element identity only). Never persist host URLs, tokens or form contents in
  this metadata. Older conversations without reliable context remain readable
  but require an explicit target selection; never infer a form id from prose.
- Forms welcome lists at most three recent conversations for the selected app;
  the full history supports title/context search and an application filter.
  Resuming restores messages, then validates resource access with the context
  catalog before posting a read-only (`changed:false`) focus event. Never replay
  a mutation. Missing elements/pages fall back to the application; inaccessible
  applications keep their history with a warning and block contextual sends.
- Within one app, host navigation may update the page/selection. Navigating to
  another app must not silently retarget an active conversation. Keep the bound
  context and offer return/new-conversation controls. Ignore stale catalog
  responses by comparing `requestedFormId` with the current intended resource.
- Run `node --test tests/nocode-*.test.cjs` with TypeScript installed for startup, history,
  context persistence, scoped filtering, access fallback and Studio isolation.
- A reload of No Code Studio keeps the panel open and asks it, with `restoreConversation=1`,
  to open again the conversation of the tab (`sessionStorage`
  `lib_ConvertigoAssistant.FormsOpenConversation`). The quiet resume waits for the answer of
  the start of the page (`AgentStartupDone`, AgentCreateConversationRouter sets its own
  conversation) and for the history. Only a new conversation started by the user drops that
  conversation; an empty panel keeps it. The `Agent` entry page opens the agent at once for
  the No Code and server surfaces, never How-To. Cover with
  `node --test tests/nocode-restore-conversation*.test.cjs`.
- "Confirmer avant de modifier" (No Code, off by default): while a user has it on,
  lib_ConvertigoMCP holds each No Code write (create, edit, update, publish with
  confirm, app-create, schema-apply in apply mode) until the user answers a card of
  the conversation, whatever the provider. The choice is kept per user
  (`agents/nocode/users/<userKey>/write-confirm.json`) and published in the server
  store `lib_ConvertigoAssistant.writeConfirm` (`user:<owner>`, and `grant:<conversation>`
  for "Tout autoriser pour ce tour") by `js/agent_write_confirm.js`, at each switch and
  each message; the held change is a `write-confirm` request of
  `lib_ConvertigoAssistant.hostRequests` that readResponse hands to the page while it
  waits, and `AgentWriteConfirm` answers it (allow, allow_turn, refuse), or closes it at
  the end of the turn (the MCP refuses it). A message drops what the last turn left.
  Switching off answers no open card. The switch sits in the + menu of the composer (with a
  chip of the control row while it is on), the setting
  after the feedback one, `/confirmer` and `/confirm` turn it on or off, and a message
  such as "ne modifie rien sans mon accord" while it is off offers it once per
  conversation. The prompt's No Code block says whether it is on. Texts in
  `agentConfirmText` (fr, en, it, es). Cover with `node --test tests/nocode-write-confirm.test.cjs`.
- The Studio (Eclipse 8.4, web and Electron 8.5) has the same choice with a third value:
  "Modifications des projets" is off, Confirmer (each write of a Tigo agent, held by
  lib_ConvertigoMCP `js/studio_write_confirm.js` for the managed tokens, waits for a card)
  or Lecture seule (every write refused, the agent told why). The Studio panel's user is
  `studio` (one choice per engine, `agents/assistant/write-confirm.json`, published as
  `user:studio` {on, mode}); its cards have `scope: "studio"`, the projects and the items
  (action, project, target QName, name, names, to, detail), worded by `writeConfirmItemText`
  with the Studio texts of `agentConfirmText`. Read-only is refused for a No Code user; the
  Studio's choice is changed from a WEB_ADMIN session only. `/confirmer lecture` (or
  `/confirm readonly`) sets read-only; the switch above the input bar turns it off. The
  Studio prompt says the mode ("Change mode"). Cover with `node --test tests/studio-write-confirm.test.cjs`.
- Embedded C8Oforms startup (`embedMode=c8oforms` and the `nocode` profile) must
  query server agent settings and conversations without waiting for Studio's
  local-stack capability flags. Keep the Studio capability checks unchanged.
  No Code settings checks are presence-only by default, bounded to 15 seconds,
  and settle into an explicit error/configuration state on failure. The start of a
  No Code panel (AgentCreateConversationRouter) reads them presence-only too, and in
  full only when a model catalog is not cached yet; settings reads go to a Bridge
  context of their own (the shared one orders starts and prompts, and the check
  waited behind them); a panel that opens again the conversation of a reloaded No
  Code Studio (`restoreConversation`) prewarms no Vibe. Cover with
  `node --test tests/nocode-panel-start-cost.test.cjs`. Never infer
  a working project from an unrelated Studio selection for these checks.
  No Code defaults to `lib_ConvertigoAgentBridge`; explicit bridge URLs take
  precedence, and Studio keeps its existing default endpoint. HTTP-200 engine
  error documents must be treated as failures in the No Code bridge path.
  Never infer NoCode from the selected `C8Oforms` project when the caller is
  Studio: `userId=studio` wins over stale profile metadata; an explicit
  Studio/generalist profile never overrides the authenticated identity.
  Preserve that identity when creating/restoring conversation state and
  filtering history. Missing identities retain the standard Studio profile;
  non-Studio users use NoCode regardless of stale project/profile hints.
  `tests/nocode-studio-profile.test.cjs` covers routing, token isolation,
  history and Codex/Vibe/Claude state creation without launching agents or writing data.
  Server/NoCode startup also checks the published stack and `AgentStackStatus`
  independently of Bridge settings: the repair panel can open automatically
  when the Bridge is absent. Keep this read-only, deduplicated, and out of the
  Studio startup path. A cached manifest must not skip the server status check.
  Distinguish unchecked/loading/failed diagnostics from actual permission denial,
  and missing projects from unknown versions. Status checks time out after 15
  seconds, discard stale authorization, ignore late results, and retry on an
  explicit settings reopen. Cover this with `node --test tests/assistant_stack_ui.test.cjs`.
  Request-fallback profile parameters must be verified through an HTTP call:
  MCP internal execution does not populate the original servlet parameters.
  Run `node --test tests/nocode-agent-startup.test.cjs` after Mobile Builder has
  installed its TypeScript dependency to check this separation and timeout paths.
- A Vibe process keeps its managed MCP token for its whole life. When the token's lease ended during the work, the
  Bridge's state says `mcpTokenRenewal: "needed"` (warning `mcp_token_expired`): the event read (`readResponseOf`,
  the user's session) creates a token with `managedMcpTokenHandle` and gives its handle with an `agent_events` read
  (`mcpBearerTokenHandle`, a short read that does not move the cursor), and the Bridge restarts Vibe with it within
  the turn. Cover with `node --test tests/assistant_mcp_token_renewal.test.cjs`.
- Only the errors of the run's own prompt end the run (`agentErrorEndsRun`): not an `acp/response_error` of another
  method (a setting Vibe refused), not an event flagged `otherRequest`, not the `acp/response_error` that repeats a
  `turn/error` already read; a `turn/error` with `busy: true` (Vibe still finishing a turn) shows `turnBusy` and is no
  feedback error. One send of a conversation at a time (`lockConversationSend`, `send.lock` beside it) from the
  running-turn check to the first save: two sends at once otherwise both wrote the conversation and the busy one put
  back the state from before it, over the other's turn. Cover with `node --test tests/assistant_send_lock.test.cjs`.

- The Bridge's guard against a tool failing the same way again and again (`warning` `tool_loop_noted` then
  `tool_loop_stopped`, `phase: "turn/loop"`, with `tool`, `count`, `error`): `rememberBridgeWarning` keeps it on the
  run (`state.toolLoop`), the work log says its `progress/message` lines in the user's language
  (`toolLoopProgressText`, `TOOL_LOOP_TEXTS` in fr, en, it, es) instead of the Bridge's English, and a stopped turn ends
  as a stopped turn (`endTurnOnToolLoop`: status `cancelled`, the page's amber line), whether the runtime ends it with
  `turn/end` or an error, with why, which action, the last error and what the user can do; never "the task is
  complete". A call the Bridge names by its title's first word ("Reading", a harness that gives no tool name) is named
  by the tool its view knows (`toolLoopCallTool`). A warning with `variedArguments: true` (calls with other arguments and
  a similar error, noted at the 4th in a row, stopped at the 8th) is said with the `*Varied` texts: several attempts failed
  in a similar way, never "the same action" or "the same error", with the same help and last error. Cover with
  `node --test tests/assistant_tool_loop.test.cjs`.
- A failed call whose result carries its error as an object (`{"error": {"code", "message"}}`, the Convertigo agent's
  harness) says its message (`toolViewErrorText`), never "[object Object]". Cover with
  `node --test tests/assistant_conversation_format.test.cjs`.
- Feedback reports (`js/agent_feedback.js`, docs/tigo-feedback.md "Masking") never send the text of an error of a run of
  the customer's project, whatever its form: `runReport` says it with items of a closed list only (what failed, the
  family, the JavaScript type, the whole Java class, a SQLSTATE, the step kind, a known engine message without its
  values). No item is taken for its form: Java classes of `KNOWN_JAVA_CLASSES` (JRE, engine jars, drivers), step kinds
  of `STEP_KINDS`, a SQLSTATE of a known class, a numeric database code only with a driver exception the engine gives.
  Do not add masking patterns for run errors: add a family or a known message. The refusals of `requestable-execute`
  and `sql-select` are constant sentences (`OWN_RUN_REFUSALS`); batches never send a call id or a `Not applied` text.
  Every word of such a report is in `F.reportVocabulary()` (vocabulary test). An answer's error is read at its first level
  (or its `result` envelope, or an MCP result's text) only, never deeper (`namedErrorMessage`, `levelFailure`). No text the
  agent or the customer chose decides how the rest is read: a batch's stop is read with a tool of `MCP_TOOLS` checked
  against its calls (`batchStop`), else said without its cause. The tests read the MCP's phrases from its own code
  (`tests/helpers/mcp-phrases.cjs`, `CONVERTIGO_MCP_DIR`); keep `MCP_TOOLS` in step with its `tools_*` sequences. Our other tools' errors keep their text,
  the names the agent asked for marked. A `partial` batch with a failed run is reported. Reports queued with older rules
  (`MASKING`) are dropped before a send. Cover with `node --test tests/assistant_feedback.test.cjs`.

## UI Expectations

- Studio only (the Eclipse view and the Web Studio of a Studio engine, never No Code
  or a server engine), a card under the toolbar offers the reviewed stack of the update
  channel when it is newer than what is installed (`getAgentStackOfferView`). The
  channel (`getAgentStackChannel`, localStorage `lib_ConvertigoAssistant.AgentStackChannel`)
  is stable by default; "preview" also reads `GetPreviewManifest` and takes per project
  the higher version. Manifests are read a few seconds after the host context, at most
  once a day per channel (`...AgentStackStableCheck` / `...AgentStackPreviewCheck`); only
  manifests of their own channel with official release CARs count, and only the projects
  older than the offer are installed (the Eclipse host imports whatever it is sent).
  "Later" is remembered per offered release. Never while a turn runs; Git checkouts, `assistant.stack.selfupdate=false`
  and server session policies show why and offer no update. A Web Studio needs
  `AgentStackStatus.surface === "studio"`. Cover with
  `node --test tests/assistant_stack_update_offer.test.cjs`.
- The global symbol `assistant.stack.channel` (`stable` by default, also when empty
  or unknown, or `preview`) is the update channel of a whole server: `channelSetting`
  in `js/agent_stack_server.js`, returned by `AgentStackStatus`
  (`localAgentStackChannel`, `localAgentStackChannelSource`). On a server, No Code
  included (`isAgentStackChannelFixed`), `refreshAgentStackRelease` reads the
  manifests of that channel once the status is known (preview: per project the
  higher version; a preview read that fails leaves stable), and the stack settings
  show the channel read-only with the symbol (`getAgentStackChannelView().readOnly`);
  never a card. In a Studio the symbol is the default of `getAgentStackChannel`
  until the panel keeps a choice, and the settings follow the same channel; the
  Eclipse view reads it with the engine policy, once a page
  (`refreshAgentStackEngineStatus`). The channel never limits `AgentStackInstall`
  of an official CAR URL. Cover with
  `node --test tests/assistant_stack_channel.test.cjs tests/agent_stack_server.test.cjs`.
- Forms-only UI uses `forms-integrated` on the page header/content/footer and
  `FormsIntegratedStyle`; leave the Studio layout unaffected. Context expansion
  and history navigation use SetLocal beans. Suggestions only prepare drafts.
- Pass dynamic MCP properties as `{mode, value}` objects. A `plain:` or `script:`
  prefix inside a plain value is literal text and breaks icons/actions.
- To validate the C8Oforms iframe, reload the saved Assistant project and run
  `npm run ionic:build:fast` in its generated `_private/ionic` directory, then
  reload the browser. Dev-viewer HMR alone does not refresh `DisplayObjects/mobile`.
- The assistant is a product UI seen by customers. It must feel like talking to
  an agent that is working for the user.
- Progress should accumulate like Codex Desktop: meaningful steps remain visible,
  then collapse when the final answer arrives. Do not replace progress with the
  final answer or duplicate the final answer.
- Vibe emits each agent narration through the same ACP message event. When a
  narration is followed by a tool call, move it into progress and clear the
  answer buffer; only the narration remaining at turn end is the final answer.
- Model reasoning (Vibe/Convertigo `agent_thought_chunk`, Claude `thinking_delta`;
  Codex reasoning summaries stay comments) is shown in two places only. While it
  streams, the live card at the end of the work log becomes a thinking bubble
  (`.agent-live.is-thinking`): the last two lines of `reasoningLive.text` (700
  characters from the client, 38 px high: models such as DeepSeek reason in long
  English paragraphs), italic, newest at the bottom, with a light sweeping
  its accent border, no animation under `prefers-reduced-motion`. The dock and the
  side column keep the plan line, never the reasoning. Once settled, the reasoning
  folds into its work log step: a bulb, "Réflexion · duration — first sentence"
  in the accent colour (size in the tooltip), the text in the normal colour.
  Every block is folded, while the turn runs too and in the history: there is
  no `[open]` binding, only the user opens one. A block over 8,000
  characters keeps its head and tail with an "omitted" marker, and the client
  also writes it whole to `runs/<runid>.reasoning/r<n>.txt` (`full` refs), which
  "show all" reads through `AgentReasoningText` (caller's own conversation only).
  Cover with `node --test tests/assistant_reasoning_steps.test.cjs`.
- A sub-agent at work (browser-verify, subagent-run) takes that live card: title
  "Sous-agent vérificateur au travail · model", what it says it checks with the
  end of its reasoning (activity lines of kind "thought", MCP 0.3.0-beta.20) in
  the bubble style, then its two latest steps. The client reads them from
  `<user workspace>/subagents/<runId>/activity.jsonl` at each read
  (`syncSubagentRuns`, `subagentSteps` without the successful network lines,
  `subagentThought`); the block of the run keeps its steps and report. The main
  agent's bubble is six lines high. Cover with
  `node --test tests/assistant_subagent_live.test.cjs`.
- The panel shows one screen at a time (`getPanelScreen`: settings, history,
  conversation, home), in every frame. The settings and the list of conversations
  are screens of their own: the conversation (`ChatPreview`), its side column, its
  dock, its scroll button and the input bar are hidden while they show, and the
  start card never shows over an open conversation or its first message. Their
  way back (`ScreenBarIf`, first child of `Center`) names the screen it returns to
  with the existing labels (`getPanelBackLabel`); `closeAgentSettingsPage` and
  `closeConversationsPanel` find the conversation again where it was read
  (`rememberPanelScroll` / `restorePanelScroll`). Settings shown because no agent
  is ready yet keep their continue button as their only way out. Cover with
  `node --test tests/assistant_panel_screens.test.cjs`.
- One toolbar in every frame: + (a new conversation), the list of conversations
  (`agent-list-button`, which reads the list again with `reloadAgentConversationList`)
  and the settings. Reveal, the language and the theme live in Preferences (the
  Interface section is hidden in No Code, where C8Oforms sets them); toolbar
  buttons have no background of their own, the settings button shows one while
  open. Escape leaves the settings and the list (`bindPanelEscapeKey`, never from a
  field or a popover). The menu keeps the former assistants and no settings entry.
- One list of conversations for the Studio and the No Code Studio: `HistoryTools`,
  days, states and pages in both; there `historyText` takes the C8Oforms labels and
  `historyCurrentProject` is the open application (`NoCodeSelectedFormId`). The
  No Code home keeps its three recent conversations (`getFormsHistoryItems`).
- The lists of conversations carry summaries (`conversationSummary` in `js/agent_bridge_client.js`): id, title, agent,
  model, status, projects, No Code context, dates, pins and archives, and the last messages cut to 160 characters,
  masked. Never the turn log (`progressEvents`, `progress`, `phase`), the session details or a server path: one
  conversation's details come with its resume. `AgentListConversations` without `limit` lists every conversation
  (latest activity first, as older panels ask); with `limit`/`offset` it answers a page in the order the history
  shows (pinned first, then latest change) with `total`, `totalAll`, `archivedCount`, `hasMore` and `nextOffset`, and
  filters by `query`, `targetProject` (projects and No Code application) and `archived`. Listing writes nothing.
  A summary is kept in memory (`sharedStorage`, `CONVERSATION_LIST_CACHE`) per record file while the file keeps its
  date and size: bump the key's version when the summary or the list entry changes. The panel reads its first 30 when
  it starts and when the toolbar opens the list, the next 30 at the end of the history (`getHistoryItems`), the
  server's first page for a search, the project filter or the archived ones (`scheduleAgentConversationReload`),
  and the latest three of a No Code application or a reloaded conversation when the page lacks them
  (`agentRecentConversations`, `agentConversationById`). `AgentConversationsPage` describes the list it was read
  with: a whole list another call hands back (create, resume, delete, rename, settings) is complete again. Cover
  with `node --test tests/assistant_conversation_list.test.cjs tests/assistant_conversation_pages.test.cjs`.
- The Windows diagnostic is hidden while the checks pass, even with the agents
  directory figures, and otherwise shows one line
  (`getAgentWindowsDiagnosticSummary`) with its figures and steps under Details.
  Cover with `node --test tests/assistant_panel_navigation.test.cjs`.
- Home: the Studio lists its three latest conversations with View all, as the No
  Code home does (`isFormsRecentHistory` → `isStudioHomeRecent`), without the
  "resume" strip; its two start choices are a compact pair, "With <project>" and
  "No project" (`agent-start-compact`). The model and the effort picked in the
  input bar are for their conversation: + starts again from those of the settings
  (`AgentSettingsChoice`, read at load and when the settings close;
  `restoreDefaultAgentChoice`), the No Code Studio keeps its server model and
  stored user effort. The budget shows its percent in the middle of its ring
  (`Gauge`: the ring and `percentText` stacked in one grid cell, "100 %"
  smaller through `is-long`); the composer controls wrap instead of leaving the
  bar. Cover
  with `node --test tests/assistant_panel_home.test.cjs`.
- Glossary, one word per thing in the four languages: Settings / Réglages /
  Impostazioni / Ajustes (`Agent_Settings_Title`), Compétences for skills in French,
  prompts are pinned under the input bar (never "favorites"), the runtime and
  stack tab is Advanced / Avancé. "1 conversation" in the singular. An agent card
  reads "Checking…" while the settings check runs (`is-checking`), never "Needs
  setup" before the check answers; choices read as chosen on light backgrounds.
  Cover with `node --test tests/assistant_panel_glossary.test.cjs`.
- Panel language: the header and Preferences choices call `setPanelLanguage`,
  which reads `assets/i18n/<lang>.json` itself and hands it to the page's
  translation service (`TranslateModule.forChild()` gives the page a service
  without a loader: `use()` alone never fetched the file), then switches. When the
  page asked for the language before the app, that service recorded an empty table
  and the file was never read: `t()` then calls `ensurePanelTranslations`, which
  reads the file of the panel language once and hands it over (keys showed their
  French fallbacks in an English panel, b.60). The
  choice is kept in `lib_ConvertigoAssistant.PanelLanguage`, read by the app at
  load after the URL language and before the Studio language. The quick
  suggestions and the placeholder follow the language once its file is read
  (`bindPanelLanguageRefresh`). The library (`tigoText`) and budget
  (`quotaLabel`) texts exist in en, fr, it, es with the same keys.
- A ready agent opens on the conversation, its choice confirmed or not: the
  settings show by themselves only while the chosen agent cannot work yet
  (host-context refresh, `PrepareAgentSettingsLocal`, `RequireExplicitAgentChoice`).
- Settings tabs: Agent and model, Preferences (Reveal, confirm, interface; its
  state says Reveal and the language), Account, Advanced, Library. Account shows
  the usage of the chosen agent as the Usage window of the input bar does
  (`getAgentQuotaView`, Refresh, extension request) and holds the feedback to
  Convertigo; its state is `getAccountTabStatus()` (budget percent, feedback
  mode). Cover with `node --test tests/assistant_panel_account_language.test.cjs`.
- Delete asks for a second click: the first one arms the button of that
  conversation ("Confirm delete", danger color, its words shown in the No Code
  Studio too), a second one within five seconds deletes; the delete call sits
  under an IfAction (`confirmConversationDelete`). The feedback invitation is a
  banner of the home screen (`getFeedbackInviteBanner`, the buttons of the former
  card through `onFeedbackCta`), never a card in the thread; the reminders of
  waiting reports stay in the thread. One + menu in the input bar holds the
  files, the image and the library (prompts, skills, MCP connections:
  `LibraryOptions` → `toggleResourceTab`); next to it only the open part of the
  library stays, as the way to close it. The composer library words
  (`resourceCaption`) exist in the four languages. Cover with
  `node --test tests/assistant_panel_delete_invite_menu.test.cjs`.
- A conversation can be pinned (first in the list under "Pinned", and first in
  the latest conversations of the home screens) or archived (out of the list and
  of the home screens; the Archived (n) filter shows them instead of the others).
  `markConversation` shows the mark at once and calls `AgentMarkConversation`
  (`C8O.assistantAgentBridge.markConversation`), which keeps it in the live state
  and the conversation record (`pinned`, `archived`, carried by the list); a
  failed call puts it back. On a wide panel (from 1100 px: Studio view maximized,
  No Code page) the list stays beside the home screen and the conversation
  (`WideList`, `slot="fixed"` as the side column, `isWideListShown`,
  `resumeFromWideList`). Cover with
  `node --test tests/assistant_panel_wide_marks.test.cjs`.
- The home screen is read from its top (`isPanelHomeShown`): opening the panel
  or leaving a conversation for a new one shows its title, and the thread-bottom
  follow never applies to it. Cover with
  `node --test tests/assistant_panel_delete_invite_menu.test.cjs`.
- The first agent settings answer of a fresh Studio describes an agent from its
  configuration (Convertigo: one model with one effort; source `fallback`,
  `config` or `presence`, no cached catalog) until the agent lists its models.
  Meanwhile the panel never offers that single model: the input bar shows one
  locked "Configuring…" choice with no effort, and the agent tab and the model
  section of the settings say the agent is still being set up
  (`isAgentModelCatalogPending`, `agentConfiguringText`, at most three minutes
  per agent). The effort that provisional catalog offered is no choice
  (`AgentReasoningProvisional`): when the agent lists its models, its answer
  echoes that effort back (`AgentReasoningEchoIgnored`), and the stored or
  confirmed effort, else the model default, applies; "Use these settings and
  continue" never saves it. An answer that resumes no conversation keeps the
  project the panel shows (`SetConversationProject`). Cover with
  `node --test tests/assistant_panel_catalog_pending.test.cjs` and
  `node --test tests/assistant_reasoning_effort.test.cjs`.
- Do not force scroll-to-bottom while the user is manually scrolling. Sticky
  bottom should resume only when the user returns to the bottom or presses the
  bottom control.
- Scroll controls should be discreet and must not block the conversation content.
- Diagnostic/setup UI should be integrated in the page, not implemented with
  blocking browser popups.
- Keep i18n keys translated before committing UI text changes.
- Times of a reopened conversation: `transcriptMessages` gives each message its instant (`at`, ms) besides `time`
  (HH:mm in the engine's time zone, UTC on a server); the page formats `at` where it runs, as the turn headers.
- Unproven changes under an answer: just before a Vibe turn ends, the Bridge may send the
  `warning` `{phase: "turn/proof", reason: "unverified_changes", items: [{qname, kind}]
  (15 at most), count, nudged, message}` for the objects the turn changed through the MCP
  with no successful proof after their last change. The client keeps it on the turn
  (`rememberBridgeWarning`: `state.unverifiedChanges` for its run, handed to the page as
  `AIData.unverified` by `turnUnverifiedChanges`, and a `{kind: "proof"}` line of
  `runs/<runid>.ndjson` that `readRunDetails` / `transcriptMessages` give a reopened
  conversation as `message.unverified`). The page shows, between the answer and its foot
  (Copier), a `details` line "Non vérifié après la dernière modification : getCategories,
  Home (et 3 autres)" (`unverifiedView`, short names by `unverifiedShortName`, texts in
  `unverifiedText`, fr/en/it/es); its tooltip and the list it opens give every QName. No
  line without the warning (an older Bridge). The warning is also a feedback report,
  without the QNames (docs/tigo-feedback.md). Cover with
  `node --test tests/assistant_unverified_changes.test.cjs`.

## Runtime Notes

- Eclipse Studio Agent onboarding is early access. `AppEvent.HandlePostMessage`
  owns `agentReleasePolicy` (`publiclyAvailable: false`,
  `minimumStudioVersion: '8.4.4'`). The exact `#early-access-agent` fragment
  opts in, subject to the Studio version requirement. Capture it before initial
  routing and preserve it across hosted navigation. Both activation URL fields
  sent to Eclipse must use the local root URL without a fragment. When the host
  reports `assistantRuntime: 'local'` and `localAgentStackAvailable: true`, Tigo
  is enabled without the fragment, still subject to the minimum Studio version.
  Installed projects alone must not unlock a remotely hosted Assistant. Do not
  persist the opt-in in localStorage. A fresh hosted view without the configured
  fragment must return to classic assistants.
- Use the shared `global.isAssistantAgentReleaseEnabled()` for automatic agent
  routing, menu visibility, direct route checks and onboarding actions. Keep
  explicit Studio Web server and NoCode integrations working. The fragment is
  a release flag, never an authentication bypass. Validate with
  `node tests/assistant_early_access.test.js`.

- Studio Web keeps the Assistant iframe URL stable. Project/profile/theme changes
  arrive through `lib_ConvertigoAssistant.context` and `select`, not iframe
  navigation. `GetTheme.applyAssistantHostTheme` applies Studio theme updates
  without persisting them and replays context received before initialization.
  Keep the NoCode light-theme policy unchanged. Run
  `node tests/assistant_host_theme.test.js` when changing this contract.

- No WebSocket dependency for now. Use the existing long-polling path for agent
  event reads.
- Keep polling reasonable; avoid noisy idle polling in Studio logs.
- Runtime surface must drive navigation and capabilities:
  - Admin Console / knowledge context shows only the How-To assistant.
  - Studio Java bridge context may show How-To, component assistant, Figma, and
    Agent IA.
  - C8Oforms / NoCode context should open Agent IA by default through the
    Assistant iframe with `assistantContext=nocode`, `agentProfile=nocode`,
    the authenticated `userId`, `projectContext=optional`, and `user` home
    scopes for Codex and Vibe. Do not force a working project from the iframe;
    conversations are user/agent/conversation scoped and projects are only
    metadata when explicitly selected or inferred from the conversation.
  - Server/NoCode Agent IA is allowed only when an explicit server/no-code
    capability flag is provided; never infer it from the remote host alone.
- In C8Oforms/NoCode, the MCP bearer token is created automatically from the
  authenticated C8Oforms session. The raw token is persisted per user under the
  Convertigo workspace `agents/nocode/users/<userKey>/mcp-token.json`, then
  reloaded behind an opaque server-memory handle. The Assistant may pass the
  handle to the bridge, but must never expose the raw token in URLs, UI state,
  prompts, logs, or conversation records. Token labels must include the readable
  authenticated user, for example `Convertigo Agent Bridge - user@example.com`.
- In Studio generalist or Flow mode, the Assistant creates one leased managed
  token through `lib_ConvertigoMCP.McpManagedTokenCreate` (`idleSeconds`) using
  the current `WEB_ADMIN` session. It stays valid while a turn uses it (the MCP
  slides its lease on each call, the Bridge on the events of a running turn) and
  ends `MANAGED_MCP_TOKEN_IDLE_SECONDS` after the last activity, at a restart of
  the engine or with `McpTokenRevoke`. Only an opaque server-memory handle
  crosses into the Bridge; renew the token when its lease is about to end and
  never expose it to browser state, prompts, logs, or conversation files. The
  same token authenticates both the Legacy and Flow MCP endpoints.
- Eclipse can renew the local Assistant's admin session without navigating the
  view. `AuthenticateStudioSession` owns a single-flight, timeout-bounded
  `renewStudioSession` exchange via `lib_ConvertigoAssistant.authenticate.request`
  and `.response`. Java authorizes only the main frame at the local Assistant
  URL. The one-use Studio token is exchanged immediately, never persisted or
  logged. Only a missing WEB_ADMIN check may trigger one retry; generic network
  or operation failures must not be replayed. Web/NoCode keeps its own login flow.
- Page's `installAgentSessionRecovery` checks protected call responses before
  generated success actions run. A failed resume preserves conversation state
  and shows an inline error. Clear old messages/polling only when applying a
  successful history response. Test with `node tests/assistant_session_recovery.test.js`.
- In a desktop Studio the engine runs every request without a `studio_` context
  name in one context per sequence, shared by every browser and tab and locked
  for the whole request, with `responseTimeout` ignored (up to 24 h). The panel
  therefore names its own contexts: `installTigoCallContexts` wraps
  `c8o.callJsonObject` so each `lib_ConvertigoAssistant`/`lib_ConvertigoAgentBridge`
  call of a Studio tab runs in `studio_tigo_<tab>_<sequence>` (reads in
  `studio_tigo_read_<tab>`). The tab id lives in `sessionStorage`, so reloads
  reuse the same contexts instead of adding new ones; it rotates when a send
  times out or a resources call fails. No Code and server surfaces keep their
  contexts. No panel or agent state may live in a context: conversations,
  settings and tokens stay in files, the HTTP session or shared storage, so a
  conversation continues from any tab or the Eclipse view.
- Only the send call (`AgentSendMessageRouter`) is bounded, to 5 minutes; the
  turn itself is read through the response polling and has no such limit. A send
  that fails or times out runs `RecoverFailedSend`: the panel leaves the thinking
  state, the bubble says why, the draft goes back to the composer (set
  `local.Question` too, it is bound two ways), and the action rejects so the
  actions that follow a sent message (`ChatReset`) do not run. In generated NGX
  code a Failure handler that resolves continues with the success actions.
  Library writes in `js/tigo_resources.js` hold a monitor of their own, never
  `Engine.theApp`, which every requestable takes at start and end. Test with
  `node --test tests/assistant_tab_contexts.test.cjs`.
- New embedded NoCode conversations use an explicit resource context picker:
  users can choose any accessible C8Oforms form, optionally an exact element of
  that form, or a Baserow base/table. When the iframe is opened from a form
  editor, that form and the currently selected element are the defaults; the
  home screen leaves the choice open. Catalog reads must remain authenticated
  server-side, must respect C8Oforms ACLs, and must never expose the raw MCP
  bearer token to the browser.
- Context prompts must distinguish `nocode-form-get` (saved form contents) from
  `nocode-form-contract-get` (supported component contract). Audits/suggestions
  must stay read-only. Never suggest generic Studio tools or empty updates as a
  fallback when a no-code read fails.
- `agentBridge=1` is not enough to call the bridge. If the Assistant is served
  remotely inside Studio and no local bridge capability/local URL is provided,
  show an integrated local-agent activation message and do not call the remote
  beta/prod bridge.
- Conversation management must expose resume/delete/new conversation flows and
  show useful metadata such as provider, model, state, and creation time.
- Conversations are scoped by user and agent/conversation id. Projects are
  optional metadata (`projectNames`, `primaryProject`) and must not be inferred
  from an unrelated Studio or NoCode selection unless the caller explicitly asks
  for current/selected project context.
- Never filter the `studio` conversation list by Legacy/Flow routing profile.
  Keep that profile on each record for diagnostics and future badges. NoCode
  history remains naturally isolated by its non-Studio user identity.
- Keep `surface`, `authoringPolicy`, installed `capabilities`, and
  `projectContext` independent. Consume the capability descriptor returned by
  AgentBridge settings. Flow tool names and recipes belong to `lib_flow_mcp`;
  do not duplicate them in Assistant prompts.
- `assistantSurface=studio` identifies the host UI only. It must not select the
  Legacy profile; the managed `convertigo-studio` skill routes each task from
  explicit intent and the target project's model.
- When a conversation starts without a selected project, infer its first
  `primaryProject` only from successful structured project/viewer tool events,
  such as an imported project or a `mobile-builder-open` result. Never infer it
  from narrative answer text. Persist the inferred project so resumed prompts
  use the created project as their structured context.
- Image attachment from files exists; clipboard image paste is a desired feature.
- Sending a message, creating a conversation and reading the settings write what
  each step takes to `agents/assistant/send-timings.ndjson` of the workspace (one
  JSON line per call, rotated at 512 KB); each Bridge call is a step named after
  its sequence. With the Bridge's `agents/vibe/startup-timings.ndjson` it tells
  where a cold start spends its time. Cover with
  `node --test tests/assistant_send_timings.test.cjs`.
- Before a Vibe message, `callAgentSetup` asks the Bridge for a presence check
  only (`startupPresenceOnly`, Bridge 0.4.28 and later): the full check ran
  `vibe-acp --version` twice, 7 to 10 s on every message. The setup screen and an
  installation keep the full check. Cover with
  `node --test tests/assistant_setup_presence.test.cjs`.
- Opening the No Code panel (createConversation without a conversation) prewarms
  the Vibe of the user's next conversation: `prewarmNoCodeConversation` posts
  agent_vibe_start with `prewarm` from a background thread (Bridge 0.4.28 and
  later) and keeps the conversation id in the server store under its user and
  agent (`PREWARM_STORE_KEY`; the HTTP session only without a server store), so
  a new HTTP session of the user finds it; the first message of a new
  conversation takes it (`takePrewarmedConversation`: removed atomically, one
  taker, never the id of a started conversation) and, once its prompt is sent,
  prewarms the next conversation's. A panel opening again past 150 s asks the
  Bridge again for the same conversation, which keeps the spare from expiring
  (never a second process). Nothing is saved before that message; the Bridge
  stops the process after `agentbridge.vibe.prewarm_ttl_seconds` idle without a
  message (30 min by default; the Assistant takes a spare within the same time)
  and keeps one prewarm per user. Never in the Studio, nor for Codex or
  Claude. Cover with `node --test tests/assistant_prewarm.test.cjs`.
- AgentWorkspaceImage serves the thumbnails of the agent's image calls: the
  Studio (WEB_ADMIN) as before; a No Code session the images of its user's own
  attachments (agents/<provider>/users/<user>/conversations/<id>/attachments,
  agents/attachments/<user>/) and of its agent's working folder
  (agents/vibe/homes-<profile>/users/<user>/scratch/<conversation>/), the user
  taken from the session, so the images the Agent Bridge describes for a model
  that cannot see, and those the agent makes or opens, show as in the Studio.
  Cover with `node --test tests/assistant_workspace_image.test.cjs`.

## Validation

- After merges, run `node --test tests/assistant_*.test.js tests/assistant_merge.test.cjs tests/nocode-*.test.cjs`.
  NoCode tests read the checked-in YAML rather than stale generated app files;
  they require the installed TypeScript/Sass dependencies but no reload or agent
  process. These offline checks do not replace a Mobile Builder build or a live
  Studio/C8Oforms smoke test.
- For client JavaScript changes, run `node --check js/agent_bridge_client.js`.
- Convertigo gateway errors distinguish HTTP 401 (credential rejection) from
  HTTP 403 (access denied; check model permissions on both the key and its
  LiteLLM user). Vibe ACP may discard the HTTP status and report only
  `Invalid API key`; use neutral access guidance in that case instead of
  asserting that the key is invalid. Cover this with
  `node --test tests/assistant_error_text.test.cjs`.
- For Convertigo UI/object changes, use MCP validation such as
  `mobile_builder_open` or the relevant requestable execution instead of manual
  edits to generated files.
- Before a demo, verify a fresh Codex conversation can list Convertigo projects
  through the Convertigo Generalist skill and MCP, without using a local
  hardcoded fast path.

## Viewer automation for Claude and Vibe

- `agentStartPayload`, `agentSetupPayload`, and the Claude prompt payload carry
  the Studio viewer endpoints (`browserDebugUrl`, `playwrightCdpEndpoint`, ...)
  for every provider. `providerHomeScopeForRun` switches Claude and Vibe to a
  conversation-scoped home as soon as a viewer endpoint is known, mirroring
  `codexHomeScopeForRun`.
- `codexViewerSessionNeedsFreshThread` also covers Claude: a session recorded in
  a user-scoped `claude-home` cannot be resumed from the viewer-scoped home.
- The Claude sequence prompt names the `mcp__convertigo__*` and
  `mcp__playwright__browser_*` tool routes explicitly.

## Prompt attachments

- The generic picker sets `accept=.*` only in the macOS Eclipse view. Its SWT
  chooser otherwise starts with an empty filter and disables file selection.
  Chrome treats `.*` as an extension filter, so keep the generic web input
  unrestricted.
- The prompt footer sends files through `UploadFilesRouter`. With
  `agentBridgeOperational=true` the uploaded temporary files are copied under
  `<conversationDir>/attachments/` by `storeAttachments` and returned as `file`
  entries with a local `path`; the legacy `UploadFiles` (OpenAI Files API) is
  only used by the hosted assistant. The router never rejects the send chain:
  errors are reported in `result.errors`.
- `AgentSendMessage` receives the entries as `AIFiles`; the sequence prompt
  lists `name=`/`path=` lines so Codex, Vibe, and Claude read the files locally.

## Provider browser sign-in (8.4.6)

- Convertigo request flags are strings: parse each login/loginStatus and provider
  alias with `boolValue` before combining them. A literal `"false"` must never
  mask a later true flag or route login polling through normal runtime setup.
- Keep the `agent.login` response envelope, including verification/manual URLs,
  until authentication completes. The UI opens a delayed URL once, polls without
  installing/updating a runtime, and refreshes provider settings after success.
- Display signing-in and updating as different action labels. Validate with
  `node --test tests/assistant_login.test.cjs` and a native Studio browser login;
  the tests cover string-valued flags for Codex, Claude and Vibe.

## Quota display (8.4.6)

- TigoAccess credential installation uses `js/tigo_access_files.js`: POSIX
  permissions on Unix, current-process-user ACLs on Windows. Java File permission
  toggles cannot make a Windows file private. Keep symlink rejection, private
  temporary files and atomic replacement. Every turn refreshes the access: write
  nothing identical, keep one installation at a time (`serialized`), retry a
  held file's move, and answer ok when the selected key is already in place.
  Run `node --test tests/tigo_access_files.test.cjs tests/tigo_access_switch.test.cjs`
  and the native test (interpreted and compiled Rhino) after changing this path.
- A `local_installation_failed` response means the remote key was already
  obtained. Keep its sanitized operation/cause diagnostic and propagate the local
  error through AgentSetup; do not replace it with PSC troubleshooting or log
  credential values. Native Windows validation is still required after mocked
  ACL tests. See `docs/windows-tigo-access.md`.

- The native NGX `LightRagFooterComponent` quota arc reads the authenticated `AgentQuota`
  facade through a `CallSequenceAction` subscriber (`AgentQuotaRefresh`). Keep
  this visible when the prompt is disabled or agent settings are open.
- Convertigo uses `TigoAccessStatus` (HTTPS `getQuota(apiKey)`), never the Vibe
  harness's context usage. The portal link comes from the server-owned
  `assistant.tigo.portal_url` symbol, with the backend-apps TigoAccess portal as
  default; no PSC, key, email or session token belongs in the link.
- Codex/Claude/Vibe quotas come from the private native `agent_quota` sequence.
  Keep them out of public bridge diagnostics and event buffers. The server-only
  runtime handle is chosen after checking conversation ownership and provider.
  Codex and Claude expose reported account limit windows. ACP `usage_update`
  carries context tokens and optional cost, not a remaining account budget:
  display those separately and leave account quota unknown.
- Startup/settings, provider selection, explicit refresh and completed turns
  refresh quota. Active-turn polling may refresh it at most every 30 seconds,
  retaining the current snapshot. Never add idle polling or create a conversation to populate the arc. An explicit
  authenticated refresh may run the Bridge’s cached metadata-only CLI probe
  before the first prompt; it must never send a user message or model request.
  Discard late provider/conversation responses; failures release the pending
  flag so an explicit retry works. Do not show context from a prior conversation.
- `tests/assistant_quota.test.cjs` consumes a canonical Page tree exported through
  MCP, not project descriptors. Set `CONVERTIGO_QUOTA_UI_SNAPSHOT` to that JSON
  file and run `node tests/assistant_quota.test.cjs` after Mobile Builder has
  installed TypeScript. Native compilation and backend proof remain required.

## Compact quota popup

- Display ACP context as "Context before compaction" and show its session token
  cost separately as an estimate rounded to four decimals. Explain that actual
  charges depend on the account plan/provider billing; never imply that a CLI
  API key means pay-as-you-go. Unknown account quota keeps the arc neutral.
- Cost can be present without context counters. Missing/invalid costs stay
  hidden, while an explicitly reported zero remains visible. Translate both
  labels and the billing explanation in French/English.
- `Page.getAgentQuotaView()` derives the compact account usage and detail rows. Pick the highest known utilization window; use its actual duration before its primary/secondary id to label it. Unknown account quota stays neutral; Vibe context never fills the account arc.
- The shared footer uses the native `InlinePopover`, with a stable unique trigger id per component instance. Keep the trigger a button independent from prompt enablement. Ionic handles outside click, Escape and focus return. Refresh emits `QuotaRefresh` to the Page, which keeps the existing authenticated subscriber and API transport.
- `ensureAgentNativeContextBridge()` installs the Java receiver wrapper during host-context retries too: the native receiver can appear after Page initialization or be replaced on reload. Forward native context exactly once, retain the original delegate and restore it only when the wrapper is still current. Check `tests/assistant_native_context.test.cjs`.

- Release 1.4.46 pairs Bridge 0.4.21 with Mistral reasoning/cache corrections and the clarified usage popup. Both `stack-release.json` and the Page fallback must pin those exact CAR versions. CI builds and publishes without deployment. Hosted deployment is a separate manual workflow.

## Windows diagnostics and startup model restoration

- Assistant 1.4.47 pairs Bridge 0.4.22 with MCP 0.2.20. Update both manifest
  copies together, publishing dependency CARs before the public master manifest.
- Assistant 1.4.48 pairs Bridge 0.4.22 with MCP 0.2.23 (inline ping, setup
  sequences writing `X-Convertigo-No-Log`). Only the manifest copies changed.
- Assistant 1.4.49 keeps Bridge 0.4.22 and MCP 0.2.23. Convertigo/LiteLLM
  errors explain key and user model permissions, distinguish HTTP 401/403 when
  available, and keep neutral guidance when Vibe omits the HTTP status.
- Windows runtime warnings come from structured Bridge `diagnostics`. Distinguish
  disabled registry settings, failed long-path probes and inconclusive write
  checks. Show the Microsoft documentation through `openAgentExternalUrl`.
  PATH issue details include source/index/length/category only, never raw paths.
- A provider-less startup conversation response must not overwrite the model
  restored from confirmed preferences. A real resumed provider restores its model.
- Validate with `node --test tests/assistant_windows_diagnostics.test.cjs`.

## Tigo 1.5 resource library

- See `docs/tigo-library.md` for format, ownership and runtime contracts.
- Assistant 1.5.6 / Bridge 0.4.28 / MCP 0.2.28 is the stable bundle (the 1.5
  line with the opt-in feedback to Convertigo and the Studio update offer); the
  preview manifest lists the pre-releases checked together on test-nocode, its
  update being the last step of each such set (RELEASING.md), and points at the
  stable bundle until the next such set.
  `stack-release.json` must equal `stack-release-stable.json`; the Page default
  fallback pins stable too. Preview uses `stack-release-preview.json` explicitly.
- `js/tigo_resources.js` owns the portable resource core and its Java host. The
  authenticated `AgentResources` facade derives identity, checks conversation
  ownership and requires a session CSRF token for mutations. A Studio auth
  failure must remain an EngineException so the existing renewal interceptor
  can retry once. Never accept a client-selected filesystem path or user.
- Project resources live in `.tigo/`, protected by `.httpignore`; personal
  resources/preferences/selections/secrets live under `agents/tigo/users`.
  Built-ins are read-only, with Studio/NoCode surfaces and EN/FR translations.
- Page configuration uses native NGX accordions. Footer favorites remain
  available during a conversation, append to drafts and never auto-send. Their
  row folds once the conversation starts (the page's `hasConversationStarted`:
  the thread shows a message the user sent, from the send on, or a reopened
  conversation has one) and shows again for a new or empty conversation; the
  "Prompts" toggle of the composer opens it in between, and it folds again with
  the next message. The skills and MCP rows stay as the user left them. Cover
  with `node --test tests/assistant_hide_suggestions.test.cjs`.
- Skills are injected once per revision/provider session. Track the accepted
  submission only, and bind a newly returned session ID without reinjection.
  Disabling cannot erase model history. Missing selections must remain visible
  with a recovery action; changed active MCP declarations require reapproval.
- Skills on by default: the user's personal skills (workspace) and the skills
  of the conversation's project (`<project>/.tigo/skills`, project =
  `state.projectId`, the panel's `getEffectiveProjectName`, sent as
  `contextProject`, never `project`, which stays the save target), in every
  Studio (8.4 Eclipse, Electron, web) and for No Code personal skills;
  `prepare()` reads them from disk at each turn. `preferences.json`
  `notDefault` (action `skillDefault`, panel lightning button, not offered to
  the MCP tool; at most 100, removed skills dropped first) sets one off by default
  for the user; a personal skill the agent creates (`host.agentInitiated`) starts
  in it. A conversation's selection
  file keeps the skills turned on by hand and `off`, the default skills turned
  off for it. A compaction (Vibe session count `usage.metrics.compactions`, or
  `/compact`) clears `resourceSkillVersions` so skills are supplied again. The draft selection belongs to
  the next new conversation only: its first message takes it and clears it. A
  skill that is gone is skipped and reported in the turn (narrative event), never
  failing the send; MCP problems still fail with guidance. Default project skills
  share a 48,000-character budget, past it the agent gets the SKILL.md path. The
  panel lists the library per project in context, refreshes it on a Studio
  project selection, when the composer opens Skills/MCP, and after 30 s. Cover
  with `node --test tests/tigo_resources*.test.cjs tests/tigo_compact_resources.test.cjs`.
- A skill's `skill.json` may ask for an agent profile (`"agentProfile"`, only
  `flow` today, `SKILL_AGENT_PROFILES`): a library ships it in its own
  `.tigo/skills`. When a new Studio conversation starts and the request names no
  profile, `applySkillAgentProfile` (conversation creation and first message)
  asks `C8O.tigoResources.agentProfile`, a read of the skills on for it (its
  selection, else the draft, which it leaves for `prepare()`), and starts it in
  that profile if the engine offers it, as a project's settings do. The
  conversation keeps its profile; No Code users never get one from a skill.
  Cover with `node --test tests/tigo_resources.test.cjs tests/tigo_skill_agent_profile.test.cjs`.
- MCP activation uses an opaque private-memory handle and conversation homes;
  raw secrets never enter browser state, prompts, records or generated configs.
  Keep the managed Convertigo skill/MCP intact.
- `tigo-resources` in lib_ConvertigoMCP independently requires a full MCP bearer.
  Local Studio owners can author project or personal prompts/skills. MCP saves
  produce pending proposals, never declarations or activation. The authenticated
  UI alone confirms a displayed proposal (digest/revision checked, 15-minute TTL).
  Agent calls cannot confirm, alter favorites/activation or read/write secrets.
  No Code self-configuration stays disabled; keep server confinement unchanged.
- Run `node --test tests/tigo_resources*.test.cjs` plus the existing Assistant
  and NoCode checks. Quota tests require a current canonical Page snapshot
  with the current LightRagFooterComponent tree in `snapshot.footer`.
- The 8.4.6 release line must keep the module-based NGX legacy template, pinned
  to `8ca383ae844129df72bd3436a7869bfdc0a69d5c` (8.4.0.18). The floating
  `mobilebuilder_tpl_8_4_0_ngx` branch is now standalone and causes silent
  generation exceptions with the official 8.4.6 plugin. Validate log contents,
  not only Gradle's exit status.
- New/resumed conversations defer provider startup until the next authenticated
  send. Optional detached prewarm is disabled in 1.5 because it can race MCP
  selection and start the shared user home without conversation resources.

## Release policy

- See `docs/release-channels.md`. All newly tagged releases are pre-releases,
  never Latest automatically. Promote only after review and functional acceptance.
- Push/tag CI cannot deploy, regardless of commit message. Only the Assistant has
  a deployment workflow: it runs for production when a release becomes stable
  (`released` event: published as stable or promoted from pre-release), and by
  hand (`workflow_dispatch`) for development or a redeploy. It verifies and deploys
  a published CAR without rebuilding master. Production accepts only the reviewed
  stable tag; pre-releases never deploy on their own.
- Changing channels does not downgrade installed Studios. Preserve existing tags
  and CAR bytes. Never mix independently selected companion versions.

## Tigo 1.5 review refinements

- The composer exposes compact, mutually exclusive Prompts, Skills and MCP panels.
  Clicking the active panel closes it. Prompt insertion preserves the draft and
  never sends a message; resource activation remains owned by the authenticated
  Page facade and is disabled while a turn is running.
- Library list actions use accessible icon buttons with translated tooltips.
  Favorites can move up or down. Search/provenance filters are disabled for the
  initial small catalog; retain source labels on each resource.
- Native library inputs use the paired `--modern-surface` / `--modern-text`
  theme variables, including the actual input background. All four provider
  choices live in the same container to keep their widths identical.
- Refresh models (and a sign-in, or a Convertigo key read again) refreshes provider
  metadata via `refreshModelCatalog` (`refreshAgentSettingsAfterHostContext(true,
  false, true)`); this must never install/update a runtime. Opening the settings
  reads the cached catalog: `refreshModelCatalog` false and `settingsCacheMaxAgeMs`
  one week, so no settings Vibe starts to rediscover it (60 to 90 s on test-nocode,
  16/11, longer than the page waited). A user of a No Code server (no agent or
  runtime tab) opens the settings without a full check. Presence-only startup
  remains cached. Forward the flags through AgentSettings and its client,
  independently from package version checks.
- The settings page says every network wait (`getSettingsWaitState`, texts in
  `settingsWaitText`, fr/en/it/es): a banner under the tabs (`SettingsWait`, spinner,
  a check that did not finish with Retry) and the footer status instead of
  "synchronized". Continue is disabled while it saves (`AgentSettingsSaving`), gives
  up after 30 s, and saves nothing for a No Code user. Full settings reads use a
  Bridge context of their own (`studio_assistant_settings_full_<session>`): the
  engine serializes the requests of one context, and a Continue waited ~40 s behind
  the full check of its screen. The screen's check, Continue and the setup refresh
  send `withConversations` false: `settingsSteps` lists no conversations for them
  (5 s per call for a No Code user with many). Cover with `node --test
  tests/settings-wait.test.cjs tests/nocode-panel-start-cost.test.cjs`.
- Keep Ionic standalone component imports out of shared actions in this 8.4.6
  module template. Its IonicModule already provides those components; importing
  both forms causes Angular NG0300 at runtime.
- Validate `tests/tigo_compact_resources.test.cjs` with the existing resource,
  host-theme, login and NoCode checks. Keep these changes in preview until review.

- Resource toggles belong beside attachments inside the composer control row.
  Keep captions optional in narrow drawers and accessible names/tooltips intact.
- Resource editor labels sit above fields, separate from their input background.
  Save/Cancel use full-size editor actions, never the 30px library card style.
  Switching accordion categories hides the editor and preserves its unsaved draft
  until the category is reopened; explicit Cancel or successful Save clears it.
- Skill MCP requirements are optional inline checkboxes, shown only when there
  are available connections. Never open an empty dependency selector.
- Reload library refreshes project/workspace resource files, not models or runtime.

- Page native messages must wait until `window.receiveFromJava` is a function.
  AppEvent.HandlePostMessage installs that receiver independently of initial Java
  detection, so late bridge injection is supported. Preserve bounded context
  retries and the original delegate; no placeholder receiver may swallow init,
  select, capture or authentication messages. Cover startup ordering and late
  injection in `tests/assistant_native_context.test.cjs`.
- Prompt configuration lists favorites first in personal order, then non-favorites
  alphabetically in the current language. Show up/down only for favorites, next
  to the star. All three resource categories use outlined `+ New` buttons.
- Skill editors show instructions only. Saving generates SKILL.md `name` from
  the stable resource id and `description` from its translated description (title
  fallback). Preserve other frontmatter keys and untranslated bodies. Accept
  pasted full SKILL.md documents without adding a second header.

## Tigo personal and team access

- TigoAccess chooses a personal or per-user/team credential after PSC validation.
  Preserve manual keys and never send credentials to the Page or quota DTO.
- Refresh managed access before each Studio Convertigo-agent turn. Quota can
  request PSC rebootstrap after membership changes; an exhausted team never
  silently falls back to personal credit.
- The quota popup distinguishes active scope, shared team budget, own member
  usage and preserved personal credit. Respect `member.budgetReported`; unknown
  budgets/spend must not become zero or an unlimited allowance.
- When the active scope changes, refresh model metadata without installing a
  runtime. Keep local file replacement private/atomic and roll back the key if
  its paired metadata replacement fails.
- Run `tests/tigo_access_refresh.test.cjs`, `tests/tigo_access_switch.test.cjs`
  and `tests/tigo_team_quota.test.cjs` with existing quota and setup checks.

## No Code Studio administration of Tigo

- Tigo is a right of each No Code Studio user (C8Oforms `tigo_rights`, granted by
  its administrators to users or groups, default `C8Oforms.tigo_rights_default_enabled`,
  granted when unset). `noCodeAgentRefusal` asks `C8Oforms.APIV2_AgentAccess`
  for the user of the session (once per HTTP request, never a page value) at the
  start of `createConversation` (prewarm included), `settings`, `setupAgent`,
  `sendMessage` and the No Code context catalog, right after `bridgeCallerRefusal`.
  The Studio, a WEB_ADMIN session, a server without C8Oforms or with a C8Oforms
  older than the right are not concerned; an unanswered check refuses with
  `agent_access_unavailable`. Close, interrupt and readResponse stay open.
- The former chat sequences (SendMessage, CreateConversation, ReadResponse,
  UploadFiles, GetMessages, LRagQuery) start with
  `C8O.assistantAgentBridge.requireAgentAccess()`: on the server of a No Code
  Studio that knows the right (APIV2_AgentAccess), the callers and the right of
  the agent. The Studio and the hosted Assistant (assistant.convertigo.com, whose
  chat and LightRAG relay are called without a session) keep them as they were.
- No Code MCP tokens are created with `client: "tigo"`: C8Oforms creates them
  only with the right and stops accepting them once it is withdrawn (personal
  tokens too). The Bridge checks the token again at each start and prompt.
- The No Code agent is set for the whole server in global symbols:
  `assistant.nocode.provider|model|reasoning|write_confirm`,
  `assistant.feedback.policy`, `assistant.stack.channel`; `agents.tool_policy`
  (or the platform property) is the operator's, read only.
  Only where C8Oforms knows the right (`agentAccessSequenceAvailable`): elsewhere
  the users keep their own choice.
  `withNoCodeServerSettings` puts the server's agent, the model the user runs on
  and their effort on every No Code request, clears the service tier and the runtime update flags of a
  user, and saves no preference (`savePreferences` "false", kept by
  `keepNoCodeServerValues` after the request fallbacks of `agentSettingsForOptions`).
  A conversation of another agent than the server's answers `agent_changed`
  (`noCodeAgentChanged`). `saveNoCodeServerSettings` checks every value before
  writing any symbol. `applyNoCodeServerDefaults`
  answers them as `settings.defaults`/`preferences` with `serverSettings`
  (`administrator` for an administrator of the No Code Studio). The settings
  screen of an administrator is the server's: Continue saves the symbols, the
  Preferences tab sets the default of "confirm before changing" and the feedback
  policy, the Runtime tab the update channel (`AgentServerSettings`). A user
  keeps Reveal, confirm before changing, feedback when the policy is `user`,
  prompts and skills, their own model on the Convertigo agent, and their own
  reasoning effort; no agent, runtime or MCP tab.
  The page keys this on `serverSettings.managed === true` (never on the surface
  alone). Every user, administrators included, sees the server's agent read only
  (settings note `getNoCodeAgentNote`). On the Convertigo agent
  (`serverSettings.userModelAllowed`, `NOCODE_USER_MODEL_PROVIDERS`) each user picks
  their own model among the models the server's gateway key sees, the list of the
  administrators' picker (`getNoCodeServerAgent`, `setNoCodeUserModel`; the composer
  select, `getNoCodeComposerModels` with a « Default (<administrators' model>) »
  entry `__nocode_server_model__`, and the « Your model » block of the Preferences
  tab, `UserModelSettings`, in the look of the agent tab's model list):
  `AgentServerSettings` action `model` (`saveCallerModel`, `saveNoCodeUserModel`)
  refuses a model the Bridge's catalog of the server's agent does not list and keeps
  it in `agents/nocode/users/<userKey>/model.json` with its levels and default
  effort; `withNoCodeServerSettings` runs the user's turns on it while the server
  keeps that agent and the gateway still offers it (`noCodeUserModel` reads the
  Bridge's `agents/convertigo/gateway-models.json`, no call), else on the
  administrators' model (`serverSettings.userModel`, `userModelUnavailable`). On
  another agent the composer holds the server's model alone, `locked`, disabled.
  Each user chooses their own effort among the levels of the model they run on
  (`setNoCodeUserReasoning`; composer select and the Preferences tab):
  `AgentServerSettings` action `reasoning` (`saveCallerReasoning`) checks the level
  against the Bridge's cached catalog and keeps it in
  `agents/nocode/users/<userKey>/reasoning.json` with the agent and model it was
  chosen for; `withNoCodeServerSettings` runs the user's turns on it while they run
  that agent and model, else on the default (`noCodeUserReasoning`,
  `noCodeDefaultReasoning`: the server's default when the model offers it, else the
  model's own). A model change carries the effort only to a model with the same
  levels (`carryNoCodeUserReasoning`). The answers carry it as
  `serverSettings.userReasoning`.
  The C8Oforms GESTION menu entry "Tigo" opens the panel on these settings.
- Server settings writes (`noCodeServerSettingsWriteRefusal`): a supplied
  `x-xsrf-token` is compared with the session's only when the engine issued one to
  that session; otherwise the server Origin decides. The panel's c8o SDK sends the
  token the engine's administration console left in the origin's localStorage, and
  the engine issues none to a No Code session: before this, every save of such an
  administrator was refused (`request_token_required`, beta.18 to beta.30) and the
  Agent tab closed on the old model. Continue now keeps the screen open on
  `serverSettings.saveError` (`ServerSaveError`). A request whose `Sec-Fetch-Site`
  is `cross-site` is refused first (validated with Nicolas in
  convertigo/c8oprj-lib-convertigo-assistant#5). See `docs/nocode-server-settings.md`.
- Cover with `tests/nocode-tigo-right.test.cjs`, `tests/nocode-server-settings.test.cjs`,
  `tests/nocode-server-settings-ui.test.cjs`, `tests/nocode-user-reasoning.test.cjs` and
  `tests/nocode-user-model.test.cjs` (the server side runs in `tests/helpers/nocode-server-fixture.cjs`).
- A Convertigo agent without a usable gateway key: the three places that say so (the
  settings read, the Convertigo check of the agent settings, the answer of a runtime
  install) all go through `getConvertigoKeyText(authentication)`. A refused key
  (`authentication.status === "rejected"` from the Bridge) shows the refused text, else
  the missing one. On a server or in No Code Studio (`isServerAgentSurface`) the
  `_Server` texts tell the user to ask their administrator, who sets the global symbol
  `agentbridge.gateway.apikey.secret` (Convertigo console, Symbols page) or the key file;
  the Studio keeps its wording. Never show a key or the Bridge's message. A gateway the
  network blocks (`authentication.status === "blocked"` from Bridge 0.5.0 with the
  gateway-blocked fix: a proxy's or firewall's 403, a 407, a refused CONNECT) shows the
  `Agent_Auth_Convertigo_Blocked*` texts instead (`_Proxy_Auth` for a 407, `_Server` on a
  server), filled with `httpStatus` (digits only) and `gatewayHost` (host characters only).
  The button (`Agent_Auth_Convertigo_Check`) re-reads the settings: "Check again", for a key
  and a network alike. Run
  `node --test tests/convertigo_key_text.test.cjs`.



## Tigo budget gate and No Code per-user keys

- Contract `tigo-nocode-contract.md` sections 5, 6 and 8 (convertigo/c8oprj-tigoaccess#5). Design and the
  isolation analysis: lib_ConvertigoAgentBridge `docs/nocode-user-keys.md`.
- `convertigoTurnRefusal` runs before a Convertigo turn writes anything (`sendMessage`, before `starting`). It
  refuses the turn when the effective balance is zero or below: TigoAccess in the Studio (the refresh is kept in
  `options.tigoAccessResult`), C8Oforms `APIV2_TigoUserQuota` on a No Code server. An unknown balance lets the turn go.
- On a No Code server registered with TigoAccess (`C8Oforms.tigo.server.id`) whose C8Oforms has `APIV2_TigoUserKey`,
  the user's key is asked under the log4j MDC
  `nolog` (`callLocalSequenceQuietly`, which restores the previous value). It is kept in `context.server` behind a
  random handle, `lib_ConvertigoAssistant.gatewayKey.<random>`: 10 min for new starts, at least 5 left when a turn
  starts, purged 2 h after that. A renewal that returns the same key keeps its handle (one copy in server memory); a
  new key gets a new handle. The HTTP session that obtained it holds the handle, and a cached key is served only to
  that session while its user owns it. Only that handle goes to the Bridge (`attachGatewayKeyHandle`, which drops any
  handle that came with the request), and it is fetched for a gateway agent only. A conversation of another account is
  refused (`conversation_not_owned`). A key never stays past its `expiresAt` minus 15 min (TigoAccess expires
  server keys in LiteLLM). A running turn asks for it again every 10 min (`keepUserGatewayKeyAlive`), which keeps the
  same key alive. An expired or rejected key (`userGatewayKeyRejected`) ends the turn with `userKeyExpired` and is
  asked for again, never read as a budget. `context.server` can be read by any Rhino code of the engine: see the Bridge's
  `docs/nocode-user-keys.md` about co-hosted low-code projects.
  A refused key ends the turn with its reason (`userKeyRefusalMessage`), never with another key. A withdrawn right
  or a 401 forgets it.
- What the panel says of a refused send (AB-870): the panel threw every refused send away for its generic « L'opération
  a échoué… ». A refusal of the user's key, the Tigo right, the isolation of agents, the conversation's owner or the
  budget now comes with `error.reason`, from a closed list (`panelRefusalReason`: `user_key_unavailable`,
  `server_not_registered`, `tigo_revoked`, `team_full`, `email_missing`, `tigo_not_allowed`, `tigo_access_unavailable`,
  `agent_not_isolated`, `conversation_not_owned`, `budget_exceeded` with `scope`, `credit` and `resetAt`). The turn gate
  (`convertigoTurnRefusalResponse`), the access check (`noCodeAgentRefusal`) and a start or prompt the Bridge refused
  (`bridgeRefusalCode`, the Bridge's own codes as b.56 answers them) set it. `Page.yaml` `tigoRefusalText` says it in
  the panel's language (fr, en, it, es) with what to do next; anything else keeps the generic sentence. The panel never
  shows a code, a key or a server detail. In the Studio, a turn of the Convertigo agent refreshes its TigoAccess key
  first and stops on a refusal with "TigoAccess (<code>): ..."; `bridgeRefusalCode` reads that code
  (`studioTigoAccessCode`, code `tigo_access:<code>`) and `studioTigoAccessRefusal` names it: `tigo_access_unreachable`
  (service_unavailable), `tigo_account_blocked` (member_blocked, key_revoked), `studio_not_registered` (psc_required),
  `studio_signed_out`, `tigo_key_not_saved` (local_installation_failed), `tigo_migration_required`, else
  `tigo_access_refused`. Cover with `node --test tests/assistant_refusal_message.test.cjs`.
- A turn the gateway stopped (`budget_exceeded`, or a gateway rate limit while the quota reads zero) ends with
  `budgetErrorAnswer`: the quota is read again for the level and the reset date, or the generic sentence if that read
  fails. `AgentQuota` serves No Code through `noCodeTigoQuota`, in the shape of the Studio's TigoAccess quota. On a
  server whose C8Oforms has no `APIV2_TigoUserQuota` (its users share the server's gateway key, as on test-nocode in
  2.4.0-beta9), it answers `serverManaged`: a neutral arc that says « Tigo credit managed by the server administrator »,
  and no TigoAccess portal link (that portal is the Studio's; a No Code user has no account there). The
  team figure is `team.allocatableUsd`, else spent + balance, never `team.envelopeUsd`: TigoAccess counts the team
  balance against the envelope minus its safety margin. The gate reads `effective.balanceUsd` only.
- A team in per-user mode (onboarding, trials; contract sections 3 and 5) answers `team: {unlimited: true}` with its
  spend and `effective.scope: member`, and a member enrolled before their activation has a credit of 0
  (`perUserTigoQuota`). The gate then says « no Tigo credit yet » (`budgetNoCredit`: credit 0, nothing spent) or
  « credit used up » (`budgetCreditUsed`), with a renewal date only when the quota gives one. The arc shows the member's
  own credit (`perUserTigoQuotaView`: `perUser: true`, `activeScope: personal`, `team: null`, a balance never below 0,
  `keyState` `no_credit` or `exhausted`), never the team, its spend or an envelope; the panel titles it « Tigo credit »
  and says `no_credit` in the four languages. The Studio's `AgentQuota` uses the same view when TigoAccess's answer
  carries a per-user `contract`.
- A prewarm (`payload.prewarm`) never carries a key handle, even its own user's: the start of the first message does.
  The key lives in the memory of the engine that asked for it and its handle in the (shared) session: on a cluster the
  Tigo pin keeps the session on that engine; another engine asks for the key again at the next start.
- The Convertigo agent on a Claude model of the gateway (`anthropic/claude-*`, listed by the Bridge's catalog for the
  key) runs with the Claude harness: `convertigoClaudeRoute` (at the end of `withNoCodeServerSettings` for a turn, in the
  Studio too, never for the settings read) makes the request Claude Code on the model's gateway name, and
  `attachConvertigoAgent` (first step of `attachGatewayKeyHandle`) tells the Bridge's `agent_claude_start`
  (`convertigoAgent`) that it runs the Convertigo agent of a No Code session, which the Bridge confines. Another harness's conversation answers `model_harness_changed`. Run
  `node --test tests/convertigo-claude-route.test.cjs`.
- The quota a No Code server shows is chosen by `assistant.nocode.quota` (`auto` by default: the per-user quota where
  C8Oforms has it, else serverManaged, as before; `user`: per-user only, `user_quota_unavailable` without it;
  `server`: the shared credit of the server's gateway key through the private sequence `TigoServerQuota`, figures only)
  and `assistant.nocode.quota.visibility` (`admins` by default, or `all`). The server key resolver of the Assistant is
  `C8O.tigoServerGatewayKey` in `js/agent_storage.js`, the same as lib_ConvertigoMCP's. See
  `docs/nocode-server-settings.md`.
- Run `node --test tests/tigo_budget_gate.test.cjs`.
- The « Server symbols » page of the C8Oforms administration shows the `assistant.` symbols through the private
  sequence `SymbolsCatalog` (`js/symbols_catalog.js`: `{ library, version, symbols }`, never a value, labels and
  descriptions in en, fr, es, it, zh-CN). A new `assistant.` symbol read by the code goes into that catalog or its
  `leftOut` list. Run `node --test tests/symbols_catalog.test.cjs`. See `docs/nocode-server-settings.md`.

## Server settings request contract

- Every global No Code settings save, including the implicit admin preference path,
  requires POST. A supplied Origin must match the server before any session token
  is considered; a missing Origin requires an existing engine session token.
  Empty and opaque origins are refused. Reads do not require these write checks.
- Compare session tokens with MessageDigest.isEqual. A token-fetch header is not
  an existing token. The shared save helper owns the request checks.
- Behind TLS termination, configure the server's public HTTPS URL as described
  in docs/nocode-server-settings.md.
- Run `node --test tests/nocode-server-settings.test.cjs` for T9, T9b and T9c.

## Provider settings home and model catalog

- Settings use providerHomeScopeForRun for Vibe, as installation/start do: user
  by default, conversation when a viewer is attached, explicit paths preserved.
  Do not read a shared-home catalog for an agent installed in a user home.
- A settings read that says it is full (runtimePresenceOnly false) refreshes the
  ACP catalog by default. Presence-only startup stays passive; an explicit refresh
  choice is retained. A panel start or a conversation creation says neither and
  keeps the Bridge's caches: a refresh starts a Vibe process, probes the gateway
  models' efforts and starts the wrapper metadata process.
- The Studio configuration reads each provider in its own Convertigo context
  and applies each answer as it arrives. The cards show elapsed check time and
  the last result of each check. A loaded catalogue stays usable during a failed
  refresh. Without a loaded catalogue, show its missing state and offer reload
  or sign-in. Run `node --test tests/settings-wait.test.cjs tests/nocode-panel-start-cost.test.cjs`.
- Run tests/assistant_settings_home.test.cjs with setup and panel-start tests.

## Conversation formatting (after Mistral Vibe)

The thread follows the rules of Vibe's terminal UI (Apache-2.0; rules rewritten, no code copied). The study is in
`~/dev/test-assistant/tigo-format-conversations-vibe.md`. Cover changes with
`node --test tests/assistant_conversation_format.test.cjs`.

- A finished turn folds its work log (`isWorklogOpen`) under "Tour de 18:03 · 1 min 12 s · 2 messages · 5 appels"
  (`agentTurnCounts`), so the answer reads right under the question. While the turn runs, the message the agent is
  writing streams above the live card (`liveAnswer`, from `AIData.explanation`). A failed or stopped turn gets a red
  or amber line above its answer (`errorKind`). Attached files are chips under the user's bubble.
- The client keeps a bounded, structured `view` for each tool call (`toolCallView`). It is read from the Vibe ACP
  update (`_meta.effect_kind`, `rawInput`, `rawOutput`, diff blocks), the Codex item or the Claude input.
  - Outputs keep their lines (first 40 and last 80, 6,000 characters).
  - Views are masked like previews and saved in `runs/*.ndjson` once settled.
  - Past 300 KB per read, the oldest go light; the page keeps them per call.
  - A Codex item with a non-zero exit or a failed status reads failed. A plan-mode text no longer empties the plan.
- Rows read "<verb> <target>": "Ran npm test", "Edited a.ts · +2 −1" (`describeToolView`, `toolVerb`, four
  languages). Groups count by kind with distinct files ("Ran 2 commands, read 2 files": `toolGroupTitle`).
  Convertigo calls name their object from their arguments. No Code tools read as words (`toolMcpTitle`). Tools that
  come with only their agent's English title read in the user's language: Vibe's tool lookup
  (`search_tool_functions`, Claude `ToolSearch`), agent questions, and outside English any other tool as
  "Outil <name>" (`describeToolView`; `describeProgressToolCall` for calls saved before their view).
- Calls are lines without a card. A group of two calls or more has a header line (kind badge, counts by kind, ✓/✕,
  time), then one line per call under a thin guide line: "<verb> <target> · time", the status in colour, why a call
  failed on its line (`toolFailureReason`: its error, else the `message` of an MCP error result as Codex gives it,
  else the first line of stderr/output), each line opening on its arguments and result. A lone call is only its own line (`is-single`).
  A long group lists its latest five calls under one "N appels précédents" line (`visibleToolCalls`,
  `olderToolCallCount`, `toggleOlderToolCalls`; six calls or less all show). Lists never scroll on their own.
- An upload adds no "<file> successfully uploaded" bubble: attached files are chips under the user's bubble, images
  included unless their card already shows them (the card reads the file input, which the send empties, so it can
  miss); a failed upload still says why.
- Bodies come from the view (`toolViewMarkdown`): the command and its output, stderr, a non-zero exit code; a file
  read in its language; matches; web sources as links; Convertigo arguments and JSON. Edits show a Vibe-style diff
  (`toolViewDiffHtml`, `toolDiffRows`: two context lines, gap rows, line numbers from the start line).
- Prism languages (bash, JSON, YAML, TypeScript, Java, Python, SQL, diff) are loaded by the page once Prism is there
  (`loadPrismLanguages`). Never list them as component `build_scripts`: Convertigo does not keep their order, and a
  language running before Prism stops `scripts.js`.
- Messages sent while a turn runs (queue, 10/12):
  - The composer no longer drops them: during a turn its send (Enter or the send button, shown again while there is
    text) calls `queueTigoMessage`. The message shows at once under the turn (`QueuedMessages` UICustom, Edit takes it
    back to the composer, Cancel drops it), also before a new conversation has its id (`early`, queued at its first read).
  - The server keeps them in `queue.json` beside the conversation (`AgentQueueMessage`: add while a turn runs, update,
    remove, list), never in the conversation record, which its readers save all along the turn. Every change holds the
    conversation's `send.lock`. An add when no turn runs answers `not_running`: the panel sends the message as usual.
  - Every response shows the queue (`publicState.queuedMessages`); a read never drops what the page shows before the
    server answers.
  - The end of the reads of a turn (`StopMonitorProgress`, a stop included) and a conversation opened on an ended turn
    (`noteTigoQueueFromResponse`) send the whole queue as ONE prompt (messages in order, a blank line between them)
    through the composer's own send, marked `queued=true` by `page.call`; `sendMessage` takes the queue whole under the
    send lock, so of two tabs one sends it (`queue_empty`, `turn_running` for the other, removed without trace). A
    busy refusal puts the queue back; a stop during that send keeps the messages in the transcript.
  - After a failed or expired turn the queue is held ("Send now"); a card of the turn (question, permission) keeps its
    own fields, a message typed in the composer is never its answer. Attachments stay unavailable during a turn.
  - Run `node --test tests/assistant_queued_messages.test.cjs tests/assistant_queued_panel.test.cjs`.
- Agent questions and held permissions (Bridge contract "Panel interactions"):
  - The client sends `panelInteractions=questions,permissions` at Vibe start.
  - A Studio prompt in "Confirmer avant de modifier" or "Lecture seule" sends `permissionMode=ask`.
  - Waiting requests reach the page in `AIData.interactions` and show as cards in the work log
    (`panelInteractionsOf`).
  - The answer goes through `AgentInteractionAnswer` (Bridge `agent_interaction_answer`).
  - A template free-text field is a `textarea`: Convertigo writes a closing tag for `input`, which Angular refuses.
  - Send of a question card is never greyed. With a required question (`schema.required`, every question for Vibe)
    still without an answer, it marks it (`is-missing`) and says which (`interactionHint`) instead of sending. With
    several questions each has a "Skip this question" chip; a skipped question is sent as a sentence the agent reads,
    since Vibe refuses an empty answer, and an optional question left empty is left out. The buttons keep their
    objects between checks (`interactionActions`), so a read of the turn does not rebuild them under a click.
- Template and style changes in `Page.yaml` are text patches in the 8.4 format, checked by reloading the project in a
  Studio (`projects.Reload`, then `projects.List`: a YAML error unloads the project, and the reload still answers
  success). An MCP save from a Studio or engine rewrites the whole project in its own format: an 8.5 engine bumps the
  version, and even an 8.4 Studio dropped `accessibility: Private` from transactions. Lines that open nested content
  end with `: ` (key, colon, space), and the loader refuses a node line without that trailing space.

## Panel bottom (10/12)

- Variant A of the mockup https://claude.ai/artifact/9RVBdsv4eBMFpXSCT5k1ms: no row of switches above the input bar,
  one row of controls in a panel of about 560 px (`TigoPanelBottomStyle` of `LightRagFooterComponent`).
- Flash is a chip of the control row (`ModeChips`) while it applies, that is on an empty No Code conversation; it is
  never shown greyed. It holds for the conversation where the user turned it on (`flashOn` compares the thread the
  switch was turned on in, `local.Messages`): a new conversation, another one or a reload starts with it off, and the
  old browser choice (`lib_ConvertigoAssistant.FlashMode`) is forgotten (b.62: kept from one empty conversation to the
  next, it sent to Flash a message meant for the agent). The Flash call sends the panel language; the transcript keeps
  the facts of its summary (`facts`, `flashSummaryFacts`) and a reopened conversation writes them in the language of
  the panel (`flashSummaryText` of the page, the same sentence as the server's).
- Preview captures (`nocode-form-preview-capture`): a turn keeps one card (`previewTurnCard`, by conversation and run).
  A new request of the turn joins it; when its share was answered already, the same card asks again. It counts the
  previews shared ("2 aperçus partagés avec Tigo.") and folds into a muted line of the log of the turn once nothing
  waits (`folded`, `is-folded`). The cards live in the panel only: a reload shows the turn and its tool calls, no card.
- The write mode ("Confirmer avant de modifier", and "Lecture seule" in the Studio) is a switch of
  the + menu (`WriteMode`) and a chip of the control row while it is on; `/confirmer` and `/confirm` still work. The
  footer reads and changes both through `this.owner` (the page): a footer without a page shows neither.
- The narrow status dock shows while a turn runs (`getAgentRunView().active`) or once opened. Between turns the usage
  popover of the ring names the plan of the last turn and the sandbox (`getAgentStatusForQuota`), and its Details
  button (`StatusDetails`) opens the dock drawer (plan, context and its compaction, sandbox).
- In No Code the provider label leaves the control row; the usage popover names the provider.
- One control row down to a panel of about 360 px (`TigoComposerNarrowStyle`, b.60): under 560 px the mode chips
  are icons (their title says which) and the selects and buttons are tighter; under 430 px the reasoning effort and the
  voice input leave the row for the top of the + menu (`NarrowControls`, same `ReasoningChange` and `requestVoice`),
  and the model select takes the room left. The No Code panel is `clamp(380px, 34vw, 560px)` wide, full width on a
  phone.
- Suggestions of the state of the open No Code application come before the pinned prompts
  (`getNoCodeStateSuggestions`, at most three, by use): describe an empty application, fix its validation issues
  (blocking or error issues of its draft), create its database when no table is bound, publish it (never published,
  or changed since a version), add sample data to an empty bound table, add a detail page when a list opens none,
  check it (validation and preview, no change) while there is room and no issue. Each carries `why`; the footer shows
  them as rows above the chips of the pinned prompts, and counts them on the Prompts toggle while the row is folded in
  a started conversation. A click puts the text in the composer, never sends it. Sample rows are not told apart from
  real ones (the MCP marks none), so no "remove the sample data" suggestion.
- With an application open, the built-in No Code starters of the library (`builtin::prompt:forms-create`, `forms-data`,
  `forms-improve`) give way to those suggestions and `forms-explain` comes last; on the list of applications (no form
  selected, `isNoCodeAppOpen`) they give way to `getNoCodeStarterSuggestions`: examples of what Tigo builds, a paper
  form (photo or PDF) and a spreadsheet as attachments when the user has no application; resume the last changed,
  those not published yet, a new one and a paper form when they have some (the forms of the No Code context catalog).
  The prompts the user pinned stay after. Starters and built-in prompts speak as the user would type, short, open
  where they complete it, in fr/en/it/es, never about skills, tools, MCP or context: the Bridge and the skill give the
  agent those.
- They read `selectedForm` of the No Code context catalog: `publication` (never, published, changed, version),
  `pageCount`, `elementCount` and `tableCount` (`loadNoCodeFormDetails`). `APIV2_getDocument` carries no publication
  (C8Oforms 2.4.0-beta20 included): it comes from the list views of the No Code home, `formsV2/out_folder` that the
  catalog reads anyway, else one `formsV2/search` by name (the view of nocode-form-list, forms in folders included),
  once per catalog read, never per turn (`noCodeSelectedFormPublication`). With the same read (`addNoCodeFormState`):
  the health of the draft (C8Oforms `APIV2_GetFormHealth`, scope draft, kept by revision for the session), the rows of
  its bound tables (at most three, `tools_nocode_baserow_rows_list` with size 1, the user's Baserow account) and its
  lists with whether a detail page opens them (`noCodeFormLists`, from the document: a page, a flow or a button named
  as a detail). An older C8Oforms or no Baserow account leaves them out. The catalog is read again once at the end of a
  turn that wrote in No Code (`reloadNoCodeStateAfterTurn`): the reads say so with `nocodeWrites` (any successful No Code
  write tool, by name or in the code of a run_typescript call: form, app, publication, Baserow tables or rows, workflow,
  report), or a form saved during the turn was noted (`scheduleNoCodeStateRefresh` only notes it while a turn runs; a
  stopped turn reads it from `afterTigoTurnEnded`). A turn that wrote nothing reads nothing more. Outside a turn (Flash)
  the form is read 4 s after its last change.
- Cover with `node --test tests/assistant_panel_bottom.test.cjs` and `tests/assistant_panel_b61.test.cjs`.

## Next steps of the agent (10/12)

- Source (b) of the mockup: the agent ends a turn that offers more with the MCP tool `next-steps` of lib_ConvertigoMCP
  (`js/next_steps.js`, its last tool call before the final answer), 1 to 3 steps `{label, prompt, kind, target}`.
  `kind` is `prompt` or `ui-action` (a screen of No Code Studio the user opens himself: `share`, `qr`, `templates`,
  `preview`); `target` names what a step acts on (`publish`, `validate`, `database`, `sample-data`, `design`,
  `page:<name>`, `table:<name>`). The MCP lists the tool only to a Tigo conversation (`X-Convertigo-Conversation-Id`).
- `js/agent_bridge_client.js` reads the call from the tool events (`rememberNextSteps`, from `appendToolEvent`): the
  answer the MCP cleaned first, else the arguments, cleaned by the same rules (`normalizeNextSteps`).
  - Vibe: the ACP update carries `rawInput` and the answer (`rawOutput` with Vibe's `structured`, or content blocks);
  - Codex: the item carries `arguments` and `result`;
  - Claude Code: the answer only, as `detail` text cut at 1,800 characters by the Bridge (its tool input keeps no array):
    the steps written whole before the cut are kept (`nextStepsOfCutAnswer`).
  - A failed call or an answer `no_steps` shows nothing; a later call of the turn replaces an earlier one; a message
    drops them (`state.nextSteps`, `state.nextStepsPending`).
- The turn keeps them: `AIData.nextSteps` (`turnNextSteps`, the run of the state only) and `{kind: "nextSteps"}` in
  `runs/<runid>.ndjson`, which `transcriptMessages` puts back on the answer of a reopened conversation.
- `Page.yaml`: `target.nextSteps` at the end of a turn (none after a failed or stopped turn) and in the history; the
  chips "Proposé par Tigo" (`NextSteps`, a `UICustom` after Copier) under the last answer only, between turns.
  `nextStepChips` puts the agent's steps first, then the suggestions of the state of the No Code application
  (`getNoCodeStateSuggestions`, each with its `target`) on another target or label, three at most; the footer leaves out
  what the chips show and what has their target. A click (`useNextStep`) puts the prompt in the input bar after the draft
  and never sends it; a ui-action chip shows where to click (`item.nextStepHint`), since the panel has no message toward
  C8Oforms to open its screens yet.
- Cover with `node --test tests/assistant_next_steps.test.cjs`.
