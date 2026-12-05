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
