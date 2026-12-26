# Tigo feedback: frictions and bugs sent to Convertigo

Customers who agree can send Convertigo the frictions and bugs Tigo meets, so they are fixed in the next
releases. Nothing is sent without consent, nothing of the project is sent, and the user can read every report
before it leaves the Studio.

## Consent

| Mode | What happens |
| --- | --- |
| `off` (default) | Nothing is collected; `/signaler` still prepares a report the user sends by hand. |
| `ask` | Reports wait in the Studio; the user reads them with `/retours` and sends them with `/retours envoyer`. |
| `auto` | Reports are sent after each turn. |

The user chooses with `/retours demander`, `/retours auto` or `/retours off` (`/feedback ask|auto|off` in English),
or with the setting "Retours à Convertigo" of Tigo's settings (Agent and model).
An administrator can impose a mode with the global symbol `assistant.feedback.policy`: `user` (default, the user
chooses), `off`, `ask` or `auto`. In the Studio, feedback needs the Tigo key TigoAccess issued (its `tigo-access.json`
proves it): with a key set by hand, or none, feedback is neither offered nor kept, nothing is collected, and the setting
and `/retours` say it is paused and why (`reason: "not_connected"`), with the reports kept from before. Such a Studio
once answered `not_connected` to every send for three weeks while its full outbox dropped its oldest reports without a
word (triage of 22/12). On a server (No Code Studio), it needs the server's feedback key (see "On a server") and each
signed-in user chooses for themselves.

## Putting it forward

- **Invitation.** After a finished turn, while nobody chose a mode and nothing is imposed, the thread shows a card that
  asks the user to share. It cites the tool calls of the turn that failed, if any. It stays at the end of the thread
  until it is answered: the next turn moves it below the new answer, and a reopened conversation shows it again after
  its last finished turn. Its buttons: "Activer avec relecture" (`ask`), "Toujours partager" (`auto`), "Pas
  maintenant" (asked again in seven days). Any choice of a mode, `off` included, ends the invitation.
- **Nudge.** In `off` mode chosen by the user, a turn with tool errors shows a card that asks again: "Activer avec
  relecture" turns `ask` on and collects the errors of that turn at once (from its saved events), "Signaler ce tour"
  puts `/signaler ` in the draft, "Pas maintenant" puts it aside for seven days.
- **Reminder.** In `ask` mode, when the reports waiting grow after a turn, a card says how many wait, with "Envoyer",
  "Relire" (the `/retours` card) and "Toujours partager" (`auto`); a reopened conversation shows it again while reports
  wait. The thread keeps one open feedback card.
- **Imposed automatic mode.** When the administrator imposes `auto`, each user sees once a card saying that Tigo's
  errors are shared with Convertigo, masked, with "Compris" (`seen`).
- **Automatic mode.** After a send made by hand in `ask` mode, the card offers "Passer en automatique" or "Garder la
  relecture" (asked again in thirty days).
- **Report a problem.** The last finished turn carries a "Signaler un problème" link that puts `/signaler ` in the
  draft (`/report ` in the other languages). Hidden when an administrator imposes `off`.
- **Setting.** "Retours à Convertigo", with the three modes and the number of reports waiting, the reason of the last
  failed send (until a send works) and the reports a full outbox lost; read-only when the mode
  is imposed.

## What is collected

| Kind | Source | Content |
| --- | --- | --- |
| `agent_friction` | the agent, with the MCP tool `report-create` (listed only with consent) | area, subject, severity, summary, suggestion |
| `agent_friction` (`missing-capability:*`) | Tigo, after a completed No Code or Studio turn whose answer or comments tell the user a capability is missing, when the agent filed no friction itself | the capability (subject), the product's fixed sentences for it, and as template a short masked excerpt of the agent's clause that told it |
| `tool_error` | a Convertigo MCP tool that fails or answers an error: the MCP result says `isError`, or the first level of the answer, or of the `result` envelope a requestable run answers in, has `status` `error` or `failed`, `code` `-1`, `isError` or a non-empty `error`; a status deeper in the answer (a step of a batch, a returned tree, the customer's data) is not the tool's, and a `partial` batch is an error only when one of its runs answered an error | tool, error template; for a call the agent runtime could not complete, its code, whether it retries it, the duration of the call and what the code means |
| `tool_error` (`<server>:<tool>`) | a failed call to another MCP server of the agent (`playwright:browser_click`, `convertigo-flow:<tool>`...); a server Tigo does not know (an MCP connection the user added) is `custom-mcp`, its name and tool left out | the masked line of the error that tells it (`Error: async initializeServer: connect ECONNREFUSED 127.0.0.1:<port>`), the runtime code in brackets for a call the runtime could not complete, and the same summary as above |
| `runtime_error` | a turn that fails (agent process, gateway, protocol) | provider, error template |
| `runtime_error` (`bridge:<reason>`) | a warning of the Agent Bridge that the agent lost or never had the Convertigo MCP: `convertigo_mcp_suspended`, `core_rejected_input`, `mcp_lost_turn_stopped`, `mcp_lost_process_stopped`, `mcp_lost_resumed`, `convertigo_mcp_unavailable_at_start`, `convertigo_mcp_restarted`, `convertigo_mcp_unreachable`, `mcp_token_expired` (its MCP token ended: the Bridge asks the panel for a new one) | the masked template of the warning's message (the runtime code and the enum values of a refusal of Vibe's core kept), and those values in the summary |
| `agent_friction` (`bridge:unverified_changes`, area `proof`, severity `low`) | a turn that ended with changes made through the MCP and not proven after their last change (the warning `turn/proof` of the Bridge): the agent skipped a proof, nothing failed | the template `<count> change(s) not proven after their last change, nudged: yes\|no` and, in the summary, the count by kind (backend, ui, file): never the QNames |
| `runtime_error` (`vibe:mcp_connect`) | Vibe's notice that an MCP server failed to connect when its session started (the session then has none of its tools) | `MCP server '<server>' failed to connect: <error template>`; Convertigo, Playwright and the other known servers keep their names, another one is `<name>` |
| `user_report` | `/signaler <comment>` (`/report <comment>`) on the last turn | comment, the turn's tools and their status |

Each report carries the versions (Assistant, Bridge, MCP, Studio), the provider and model, the channel, the surface
(`studio` or `nocode`), a count and its first and last dates; on a server, the user's pseudonym. The channel is `dev` when the Assistant runs from a git clone on a branch (a developer's
checkout, or a project reference that follows a branch) and `release` otherwise (a CAR install, or a clone checked out
at a tag): Convertigo reads its colleagues' reports apart from its customers'. Reports with the same fingerprint (kind, subject or tool, error template) are counted, not repeated.

Never sent: project files, forms and their data, prompts, agent answers, tool arguments or results, credentials, the
account email, the name of a server user. One exception to agent answers: for a `missing-capability:*` friction, the
masked sentence of 200 characters at most where the agent says what it lacks (see Masking). The invitation and the
notice of an imposed automatic mode say so.

## Masking

Every text is masked before it is stored and again before it is sent: emails, URLs, host names (public services such
as `llm.convertigo.com` aside), IP addresses (a loopback address such as `127.0.0.1` stays, its port becomes `<port>`),
absolute paths, keys and tokens, UUIDs, long hexadecimal or base64 values,
the names of the projects open in the Studio (libraries aside) and, on the No Code surface, the names the user's turns
showed: form, page, component and Baserow workspace, database, table and field names, from the context the page sends
and from the results of the `nocode-*` tools (the contract aside). They become `<name>`, whatever their case (in an error template, a one-word name only as written: "position" in a
message is not the column "Position"); generic words (component types, common business words such as "Clients" or
"Test", the vocabulary of the product's messages) stay readable. These names are kept with the user's reports
(`names.json`, 500 at most) only while feedback can be sent. Error templates also replace quoted values and numbers (a duration keeps its unit, glued or not: `Timeout 5000ms` gives `Timeout N ms`, so one wait counts once whatever it lasted), and identifiers (qualified, snake_case or camelCase names), the
words of the product aside (runtime codes, the subtype of a failed Claude Code turn such as `error_during_execution`, Playwright's `initializeServer` or `locator.click`). Texts are cut (summary 500, template 300, comment
1,000 characters).

Values in the known forms of an error are masked too: the values a database error quotes (PostgreSQL's
`Key (email, name)=(<values>)` and `Failing row contains (<values>)`, SQL Server's `key value is (<values>)`, the
statement MySQL quotes after `near`, whose quotes are nested: `near <sql> at line N`), IBANs (`<iban>`), phone numbers
(international, five pairs of digits, 3-3-4: `<phone>`) and runs of ten letters and digits or more with at least three
digits and two letters, as a customer reference is (`<data>`). In a template, what nested quotes leave between two
marks (`…Smith…Paris…`) is one value.

The error of a tool's answer is read at the first level of the answer only, or of its `result` envelope, or in the text
of an MCP result: `error` (a text, or the `message` of an object), then `message`. Whatever is deeper (a call of a
batch with its run kept in `calls[].result` or `payload`, the proofs of `crud-proof`, `seed-proof` or `upsert-crud`,
the steps of `browser-verify`) is never quoted, whether the call is marked failed or not. A cut answer gives what is
there of a first-level text the cut ends in, else nothing. A failed call whose text goes on with its JSON answer gives
its own words and that answer's first level. Errors of our tools that end with a text of the project they relay keep
their fixed part only (`signInAs <user> failed (<status>): ...` of `browser-verify`, its status from a closed list).

No text the agent or the customer chose decides how the rest of a message is read. Where it could, the report is vaguer
rather than wrong: a tool name, an operation or a call id typed by the agent, a code inside an answer, a phrase of our
tools quoted in a cause.

Free text of the customer's project cannot be masked safely, so the error of a run of the project is never sent as text,
whatever its form. A run of the project is the `result` envelope `{requestable, status: "error", error}` of
`requestable-execute`, any error `requestable-execute` or `sql-select` answers without that envelope, a run `batch-call`
lists as having answered an error, the cause of a batch stopped on a `requestable-execute` or `sql-select` call, and a
failed step of a project that is not a library of the Tigo stack (`lib_ConvertigoAssistant`, `lib_ConvertigoAgentBridge`,
`lib_ConvertigoMCP`, `lib_flow_*`), `Step <project>.<...> failed: <text>`, wherever it sits (lifted without its run,
inside `crud-proof`). Its report is made of items of closed lists only, never a piece of the error's texts. No item is
taken for its form alone: a text of the customer can have the form of any of them.

- what failed: `Run of a requestable failed`, `Query of the project failed`, `A step of the project failed`, or the
  batch's own sentence;
- the family: a script error the project threw (`A Javascript error has occured: ...`, a `JavaScriptException`), an
  error step of the project (`XMLErrorStep`), a requestable not found, an access refused, a timeout, a database error,
  a Java exception, a JavaScript engine error (Rhino's runtime and evaluation errors), an engine error, an error the
  project answered (`attr.type` `project`, nothing else known), else an error;
- the JavaScript error type (`TypeError`...);
- a Java class (the error's own or the last `Caused by:` of its stack; the engine's generic wrappers aside) only when it
  is one of `KNOWN_JAVA_CLASSES`: about 440 exceptions and errors of the Java runtime (JRE 25), of the engine, of the
  libraries and database drivers a Convertigo 8.5 engine ships (read in its jars), and of the drivers it expects without
  shipping them (MySQL, SQL Server, Oracle, DB2). Any other class, `java.lang.DupontException` included, is said `(a
  class of the project)`;
- the kind of the failed step where the engine writes it (at the end of the step's QName), only when it is one of the
  94 step classes of the engine (`STEP_KINDS`);
- a `SQLSTATE` whose class is one of the SQL standard, of ODBC or of the drivers and whose subclass has two digits at
  least (`23505`, `42S02`, `HY000`, `P0001`; not `DUPON`); a numeric code of the database (`ORA-00001`, a SQL Server
  error, an error code) only when the engine gives the run's exception as a database driver's or JDBC's (the whole
  `exception` field, or the stack's last cause), never from a class read in a message;
- a known message of the engine or its database drivers, without its values, when it is recognized for sure: `cannot
  read a property of null`, `cannot set a property of a missing value` (`Impossible de changer la propriété ... de
  undefined en ...` too), `a value is not a function`, `a name is not defined`, `a JSON text could not be parsed`
  (Rhino's `JSON.parse`), `syntax error`, `duplicate key`, `foreign key violation`, `null value not allowed`, `check
  constraint violation`, `object not found`, `a Java method was called on null`, `a text is not a number`, `the source
  of a step is missing`... Otherwise nothing.

The refusals and errors of the tools that run the project (`requestable-execute`, `sql-select`) are said with constant
sentences by their fixed phrases (`OWN_RUN_REFUSALS`), never with the names the agent typed nor the texts they quote:
`There is no sequence named <name> in project <name>.`, `sql-select: the project is not loaded.`, `A requestable of
before failed: error. The requestable was not run.`; the database's text that `sql-select` relays is a run's error
(`Query of the project failed: database error SQLSTATE 42601: SQL syntax error.`), in the same closed families as a
transaction's error run by `requestable-execute`: SQL syntax error, incomplete statement, column not in GROUP BY, value
cannot be converted, incompatible types in comparison, duplicate key, foreign key violation, null value not allowed,
check constraint violation, object not found, value too long, deadlock. A refusal of our MCP to run again a run that
failed (`Refused without running anything: ...` and `Refused once, without running anything: ...`) is said as such,
whatever cause it quotes, never as an error of the project. A refusal not in that list is said with its tool's generic
sentence. A call of these tools that the agent runtime could not complete says only the runtime's code (`The agent
runtime could not complete the call. [mcp_transport_failed]`): its text may relay the server's error. Only the runtime's
own envelope (`"type": "failure"`) says so, never a code inside the tool's answer.

A batch is said without the id of the call or operation it stopped at (`Batch call stopped on error at a call
(sql-select): ...`), the runs that answered an error by their number (1 to 3, else `more than 3`) and their families, and
the changes it did not apply without their texts (`Not applied: changes of the calls (their texts are not sent).`).
The agent writes the id, the tool and the operation of each call, and may put parentheses, colons and names of our tools
in them, so no place of the message alone says where the cause starts. The stop is read with its cause only when one
call (or operation) of the whole answer, whose tool is one of lib_ConvertigoMCP's (`MCP_TOOLS`, its `tools_*`
sequences) or whose operation is one of `databaseobject-tree-apply`'s, gives that exact start. Without that check (a
cut answer), a stop that reads as `requestable-execute` or `sql-select` at one place only is said in their closed
vocabulary; any other stop is said without its cause (`Batch call stopped on error at a call.`). These calls are read to
check the message only, never quoted. `Unknown tool`, `Invalid tool identifier` and `Unsupported operation type` are
said without the name the agent typed.

`F.reportVocabulary()` gives the constant phrases and the closed lists. A test checks that every word of a report of a
failed run, of a refusal of those tools or of the runs of a batch is one of them, on texts made to imitate each item
(forged classes, step kinds, SQLSTATEs and codes, call ids with spaces, `Not applied:` in a cause, quotes in a repeated
cause, names typed in `sql-select`), in every field of a run's error and every shape of the answers, and on the real
answers of an 8.5 engine with their attributes. The refusals and the errors of `sql-select` the tests check are written
by the MCP's own code (`tests/helpers/mcp-phrases.cjs` runs its `js/util.js`, `js/before_guard.js` and
`js/tools_sql_select.js` with stubs, from `CONVERTIGO_MCP_DIR` or the checkout of c8oprj-lib-c8o-mcp beside this
repository), never copies: a copy kept an older wording and hid that the reports no longer knew the new one. The same
test checks that every `tools_*` sequence of that MCP is in `MCP_TOOLS`. Without such a checkout it is skipped.

The errors of our other tools (`databaseobject-tree-apply`, refused arguments) keep their text, masked as above, but the
names the agent asked for, which they quote back (`There is no sequence named <name>`, `Database object not found:
<name>`), become a mark, up to the end of their sentence: the agent may have typed any words. A `partial` batch is reported when one of its runs answered an error (its message lists them,
its calls carry `run_failed`); a `partial` batch without one is not.

Over the 50 turns of the December test round (327 reports), the distinct templates went from 69 to 72 (counted per tool)
with the closed list: 97 reports of runs say their family instead of the engine's generic `An exception occured while
executing step` or of the database's message. The closed vocabularies of 23/12 changed 4 of them (the project name an
agent typed in a requestable not found, now a mark).

Reports waiting in the outbox carry the version of the masking rules they were made with (`masking`, not sent). A
report an older version queued is dropped before anything is read or sent (counted with the reports a full outbox
dropped): its template cannot be masked again by the current rules. A report the user wrote is masked again and kept.

The excerpt of a missing capability is the agent's own text, so it is masked further. It is the one clause that told the
capability (sentences and clauses split at a mark followed by a space, so that an email or a URL stays whole), masked
as an error template is, then every capitalized word but the first of the clause and the product's own (Tigo,
Convertigo, C8Oforms, Baserow, Playwright, No Code...) and acronyms becomes `<name>`: a person, a customer or a form
named in prose. An apostrophe inside a word stays (typographic `’`), where a template would take it for a quote. It is
cut at 200 characters and masked again before sending, with the names learnt since.

## On a server

Tigo in the No Code Studio of a server (C8Oforms) offers the same feedback to each signed-in user.

- **Server key.** Convertigo ops install the server's feedback key, issued by TigoAccess (`AdminFeedbackClient`): the
  environment variable `TIGO_FEEDBACK_KEY` (a Kubernetes Secret), or the file `<workspace>/agents/feedback/server-key`.
  It only sends reports: no inference, no budget. Without it, nothing shows (no invitation, no link, no setting,
  `nocode-report-create` not listed) and `AgentFeedback` answers `unavailable`.
- **One user, one store.** The user is the authenticated one (`context.getAuthenticatedUser()`), never a name the page
  sends: the email of a C8Oforms OAuth user, the whole name otherwise. Their consent and reports live in
  `<workspace>/agents/feedback/users/<userKey>/` (same files as the Studio's, plus `names.json`), with the key of their
  conversations. A session without a user name has no feedback.
- **Pseudonym.** Each report carries `reporter`, an HMAC of the user key with a secret created once on the server
  (`agents/feedback/reporter-salt`, never sent): Convertigo counts the users behind a report without knowing who they
  are. Reports say their surface: `stack.surface` = `nocode`.
- **Limits.** 50 waiting reports per user. In automatic mode a user's reports leave at most every ten minutes, so that
  the server key stays under TigoAccess's hourly limit (600 batches per server key); a refused or limited send keeps
  them.
- **Agent frictions.** With the user's consent, the MCP lists `nocode-report-create` to the No Code token of that user
  only; its reports land in the user's `incoming/`. A resident agent reads its tool list once: when the user turns
  feedback on or off, the next turn restarts it on the same session (Bridge `mcpCatalogKey`, Vibe). While the tool is
  listed, the turn's prompt reminds the agent to file a capability it lacked or a workaround, not only a failing tool.
- **Missing capabilities.** An agent that tells the user it cannot do something (see the saved form in a browser, read
  the rows of a Baserow table) and works around it rarely files the friction. After a completed turn in which the
  agent filed none, in No Code and in a Studio (where no agent ever filed a friction of its own, triage of 22/12), Tigo looks for such a statement in its answer and comments (French or English: a lack, its object,
  and the agent or its tools as subject; limits by design such as server logs or the user's rights are left out) and
  files an `agent_friction` per capability, two at most: `missing-capability:form-preview`,
  `missing-capability:table-rows`, or alone `missing-capability:<no-code tool>` / `missing-capability:other`; in a Studio
  `missing-capability:lowcode-preview` (a browser it lacked) or `missing-capability:lowcode-other`. The report
  holds the product's fixed summary and suggestion for that subject and, as `template`, the masked excerpt of the
  clause that told it (see Masking): "other" alone said nothing of what was missing (feedback group `fee7dbe3`, 28/10).
  Its fingerprint stays the subject and the fixed summary, so the excerpt never splits a group; a report counted again
  keeps its first excerpt. It follows the user's mode (reviewed in `ask`, sent after the turn in `auto`). An agent's own
  friction under such a subject gets the fixed sentences and no excerpt.

## Storage in the Studio

`<engine workspace>/agents/feedback/`:

- `settings.json`: `{ "mode": "off|ask|auto", "updatedAt": ms, "decidedAt": ms, "snoozedUntil": ms, "nudgeUntil": ms,
  "autoOfferUntil": ms, "delivery": { "failure": { "code", "at" }, "dropped": n, "refused": n, "refusedReason" } }`
  (`decidedAt` when the user chose a mode; the three others after "Pas maintenant" on the invitation or the nudge, or
  "Garder la relecture"; `delivery`: the last failed send and the reports dropped unsent (full outbox, or older
  masking rules), cleared by a send that works, and the reports TigoAccess refused in the last send; choosing a mode
  keeps it)
- `outbox/<reportId>.json`: reports waiting to be sent (100 at most, the oldest dropped first and counted in `delivery`)
- `sent.json`: the 50 last reports sent (id, kind, subject, date), for `/retours`

## Report format (`tigo-feedback/1`)

```json
{
  "schemaVersion": "tigo-feedback/1",
  "reportId": "uuid",
  "kind": "agent_friction | tool_error | runtime_error | user_report",
  "fingerprint": "sha256 hex",
  "count": 1,
  "firstAt": "ISO date",
  "lastAt": "ISO date",
  "finding": { "area": "", "subject": "", "severity": "low|medium|high", "summary": "", "suggestion": "", "template": "" },
  "turn": { "steps": 0, "tools": [{ "name": "", "calls": 0, "failures": 0 }] },
  "comment": "",
  "stack": { "assistant": "", "bridge": "", "mcp": "", "studio": "", "provider": "", "model": "", "channel": "dev|release", "surface": "studio|nocode" },
  "reporter": "hmac-sha256 hex (server only)"
}
```

`turn` and `comment` are only set for `user_report`; `template` for `tool_error` and `runtime_error`.

Vibe answers every tool call it could not complete with "The provided tool call failed": the cause is its error code
(`mcp_transport_failed`, `mcp_timeout`, `mcp_authorization_required`...), which the Bridge passes with the tool update
(`failure`: code, retryable, details, duration). The template of such a `tool_error` ends with the code in brackets, so
each cause has its own fingerprint, and its `summary` says the code, whether Vibe retries it, the duration of the call
and what the code means (`mcp_transport_failed, not retryable, after 0.4 s: the MCP client failed on the call or on its
answer: ...`). Runtime codes are words of the product: they are never masked. A call the tool itself answered with an
error (`mcp_tool_error`, `connector_tool_error`) is told by the tool's own text: its code is said in the summary only, so
that the fingerprint of a Convertigo tool's error does not depend on the runtime that ran it.

## Sending

`POST https://<assistant.tigo.access.host>/convertigo/projects/TigoAccess/.json?__sequence=submitFeedback` with the
form fields `apiKey` (the local Tigo key, or the server's feedback key, never shown) and `reports` (a JSON array, 50 reports and 256 KB at most).
TigoAccess checks the key as `getQuota` does, validates every report and stores the batch under the account's
pseudonymous id (a hash, never the email). It answers `{ "status": "ok", "accepted": [ids], "rejected": [{ id, reason }] }`;
accepted reports leave the outbox, and so do the rejected ones: TigoAccess checked them and would refuse them again
(`invalid_id`, `empty_finding`, `too_long`...), and a refused report at the head of the outbox blocked the next ones.
A refusal of the whole batch, a rate limit (`rate_limited`, 60 batches per hour for a Studio key, 600 for a server key)
or an unreachable service keeps them for the next attempt, and the status keeps the code as `lastFailure`; a report
sent again after a lost answer is counted once by TigoAccess (same account, same report id). A loopback host
(`localhost`, `127.0.0.1`, `*.localhost`) is reached in plain HTTP, to test against a local TigoAccess.

Convertigo reads them with the admin sequence `AdminFeedback` of TigoAccess, one list per channel (`release`, `dev`,
and `unknown` for reports without a channel), grouped by fingerprint (count, accounts, versions, last date, a sample).
