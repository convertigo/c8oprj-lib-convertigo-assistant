# No Code server settings

Administrators save the No Code agent settings from this server's settings page.
Saves use POST. A request whose `Sec-Fetch-Site` header is `cross-site` is refused
first, whatever else it carries. A request containing an Origin header must match the server's
origin, including scheme and port, even when a session token is supplied.
A client without an Origin header must supply the existing engine session token
using X-Xsrf-Token or __xsrfToken. Token acquisition is a separate step; Fetch is
not an established session token. Reads retain their existing behavior.

A supplied token is checked against the token the engine issued to the session.
When the session holds none, the token proves nothing and the Origin decides, as
for Fetch. The c8o SDK of the Tigo panel sends the `x-xsrf-token` its origin keeps
in localStorage, a key the engine's administration console writes for its own
sessions, while the engine issues no token to a No Code session (API calls and
user services answer none). Before this rule, every save of a No Code
administrator who had once opened the console in that browser was refused with
`request_token_required` (test-nocode, Assistant 1.6.0-beta.18 to beta.30): the
model chosen in the Agent tab never reached the server. A refused save now keeps
the settings screen open and says why.

## The model and the effort of each user

The administrators set the agent, the model and the default effort. The agent
stays theirs: users never change it.

**The model.** When the server's agent is the Convertigo one, each user with the
Tigo right may run any model the server's gateway key sees: the list of the
administrators' picker, the Bridge's gateway model catalog. The administrators'
model stays the default of every user who did not choose. A user picks it in the
model select of the composer or in the « Your model » block of the Preferences
tab, whose first entry, « Default (<model>) », goes back to the administrators'
model. The page calls `AgentServerSettings` with `action=model` and
`settings={"model":"glm-5-3"}` (empty goes back to the default), with the same
POST and request checks as the server settings, for the user of the session. The
model must be listed by the Bridge's catalog of the server's agent (the names the
Bridge gives the gateway models, `mistral/zai-glm-5-3` is `glm-5-3`); anything else
is refused, and so is any choice when the agent is not the Convertigo one
(`model_locked`). It is kept in `agents/nocode/users/<userKey>/model.json` with the
agent, the levels and the default effort of that model.

At every request the user's model applies while the server runs that agent and
the gateway still offers that model, as the Bridge last read its catalog
(`agents/convertigo/gateway-models.json`, a file read, no gateway call); otherwise
the request runs on the administrators' model. The file stays: the model applies
again if it comes back, and the settings say it is no longer offered
(`serverSettings.userModelUnavailable`).

**The effort.** Each user chooses their own effort among the levels of the model
they run on: `action=reasoning` and `settings={"reasoning":"low"}` (empty goes back
to the default), with the same checks. The level is checked against that model's
levels as the Bridge offers them (its cached catalog). It is kept in
`agents/nocode/users/<userKey>/reasoning.json` with the agent and the model it was
chosen for (the files written before the model choice existed keep applying), and
applies while the user runs them. A user who moves to another model keeps their
effort only when both models offer the same levels; otherwise that model runs on
its default. The default effort is the administrators' on their model; on a model
the user chose, the administrators' default when that model offers it, else the
model's own default.

## Public endpoint behind an ingress

When an ingress terminates TLS, configure **Convertigo Server local URL**
(`application_server.convertigo.url`) to the **public HTTPS Convertigo URL**, for
example `https://studio.example.test/convertigo`. This setting is the primary URL
used by the settings request check; an internal HTTP service URL does not identify
the public browser origin. The endpoint URL setting is used only when the primary
URL is empty.

With a browser Origin of `https://studio.example.test` and an internal request URL
of `http://engine:28080/convertigo`, a missing or incorrect public URL refuses the
browser's settings saves, including requests carrying a session token. Configure
the public URL correctly and retry from the settings page. Do not change global
request checks to accommodate an internal URL.

Verify the public scheme, hostname and port after ingress or endpoint changes.
The same rules apply to implicit administrator preference saves.

The same public URL is also the base used by `defaultBridgeUrl` and
`defaultMcpEndpoint`. Switching it from an internal address to the public HTTPS
address therefore also changes the Assistant-to-Bridge calls and the agents' MCP
endpoint. Check routing, reachability and proxy settings from both the engine and
its agent processes when changing it.

## The Tigo quota of the server

Two global symbols, set by the operator in the Convertigo console (Symbols page), choose which Tigo quota the
usage gauge of the Tigo panel shows on a No Code server. Without them the server keeps its behavior.

| Symbol | Values | Default |
| --- | --- | --- |
| `assistant.nocode.quota` | `auto`, `user`, `server` | `auto` |
| `assistant.nocode.quota.visibility` | `admins`, `all` | `admins` |

- `auto` (also no symbol, an empty or unknown value): each user's own quota where the server's C8Oforms gives one
  (`APIV2_TigoUserQuota`, the per-user keys of TigoAccess); else the gauge stays neutral and says « Tigo credit
  managed by the server administrator ».
- `user`: each user's own quota only. A C8Oforms without `APIV2_TigoUserQuota` makes the gauge say that the quota is
  unavailable (`user_quota_unavailable`), never the shared credit.
- `server`: the credit all users share, the one of the server's gateway key (the global symbol
  `agentbridge.gateway.apikey.secret`, else the `agents/convertigo/llm-api-key` file), as TigoAccess reports it
  for that key (the private sequence `TigoServerQuota`). The gauge shows « Shared server credit », its budget, spent
  amount, balance and state; never the account, team, email or key TigoAccess knows it by. A key that TigoAccess did
  not issue makes the gauge say that the quota is unavailable.
- `assistant.nocode.quota.visibility` (with `server` only): `admins` shows the shared credit to the administrators of
  the No Code Studio; the other users see « Tigo credit managed by the server administrator ». `all` shows it to
  every user with the Tigo right.

The gateway still stops a turn when the budget of the key is used up, whatever these symbols say.

## Claude models of the gateway

The models of the Convertigo agent are those the gateway offers the server's key. Which keys see a model of
Anthropic (for example `anthropic/claude-sonnet-5-5`) is decided at the gateway, key by key or team by team; nothing
in Tigo opens or closes one, and a key without one changes nothing.

When the Convertigo agent runs such a model (the administrators' model, or the one a user chose), Tigo runs it with
the Claude harness, not Vibe: the Assistant starts Claude Code through the Bridge on the model's gateway name
(`convertigoClaudeRoute`), and Claude Code calls the gateway's `/v1/messages` with the same key (the user's own key
where the server issues one). The usage gauge stays the Convertigo agent's (its credit). The server needs the Claude
Code runtime of the Bridge installed.

In a No Code session the Bridge confines that Claude Code to the engine's No Code policy (`agents.tool_policy`):
under every policy but `full` it gets the Convertigo MCP, its skills, a to-do list and the reading of its skill files,
and nothing else (no shell, file writer, web or sub-agent). A conversation is not continued on a model of the other
harness (`model_harness_changed`): the user starts a new one. Servers whose administrators chose the Claude Code
agent itself keep its tools.

## The Server symbols page of C8Oforms

The « Server symbols » page of the C8Oforms administration lists the global symbols of the server, with a label,
a description, a default and who may change each one. It knows Tigo through the private sequence `SymbolsCatalog`
of each Tigo library, which it calls on the server only when the library is loaded and merges with its own catalog.
Each library describes only the symbols under its own prefix (`assistant.` here, `agentbridge.` in
lib_ConvertigoAgentBridge); C8Oforms refuses any other name from a library.

`SymbolsCatalog` takes no variable and answers `{ library, version, symbols }`, never a value. Its entries are in
`js/symbols_catalog.js`, in the format of the C8Oforms catalog: `name`, `topic` (`tigo`), `type` (`text`, `boolean`,
`enum`, `url` or `secret`; a name ending in `.secret` is always a secret), `def` (the default the code applies, or
`null`), `values` (an enum), `level` (`app`: a C8Oforms administrator may change it; `server`: the server
administrator only), `effect` (`now`, or `run` for the agents started next), `readers`, `advanced` and a `label` and
`description` in English, French, Spanish, Italian and Simplified Chinese.

The Assistant's part covers the quota and its visibility, the agent, model, effort and « confirm before modifying »
default of the No Code server, the form contract in the instructions (read by the Bridge), the update channel and
self-update policy, the feedback policy, the folder of the agents and the TigoAccess host. It also lists, as advanced
server symbols, `assistant.tigo.portal_url` (Studio only) and the knowledge base symbols of the hosted Assistant
(`assistant.lrag.*`): C8Oforms shows a defined `assistant.` name it does not know as unknown. `agents.tool_policy`
belongs to the engine.

When the code starts reading a new `assistant.` symbol, add it to `js/symbols_catalog.js` or to its `leftOut` list:
`tests/symbols_catalog.test.cjs` fails otherwise, and when a default or a choice no longer matches the code.
