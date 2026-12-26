// Shared storage contract across Tigo projects. Resolved only on the engine.
if (typeof C8O === "undefined") { var C8O = {}; }
if (typeof C8O.tigoAgentsDirectory !== "function") {
  C8O.tigoAgentsDirectory = function (workspaceRoot, FileClass) {
    var F = FileClass || Packages.java.io.File;
    var configured = "";
    try {
      var value = Packages.com.twinsoft.convertigo.engine.Engine.theApp.databaseObjectsManager.symbolsGetValue("assistant.agents.directory");
      configured = value == null ? "" : String(value).replace(/^\s+|\s+$/g, "");
    } catch (_noAgentsDirectorySymbol) {}
    if (!configured.length) { return new F(workspaceRoot, "agents"); }
    if (configured.indexOf("\u0000") !== -1) { throw new Error("Invalid assistant.agents.directory"); }
    var directory = new F(configured);
    if (!directory.isAbsolute()) { throw new Error("assistant.agents.directory must be an absolute path"); }
    if (directory.getParentFile() === null) { throw new Error("assistant.agents.directory must be a dedicated directory, not a filesystem root"); }
    return directory;
  };
}
// End shared storage contract.

// Feedback to Convertigo: the frictions and bugs Tigo meets, kept in the Studio or, on a server, for each user, and sent
// with the user's consent. Contract, modes and masking: docs/tigo-feedback.md. Every input and output goes through a
// store (F._store, or F._storeFor(userKey) for a server user), so the logic runs in tests without a Convertigo engine.
if (typeof C8O === "undefined") {
  var C8O = {};
}

C8O.assistantFeedback = C8O.assistantFeedback || {};

(function (F) {
  var SCHEMA = "tigo-feedback/1";
  var MODES = { off: true, ask: true, auto: true };
  var POLICIES = { user: true, off: true, ask: true, auto: true };
  var KINDS = { agent_friction: true, tool_error: true, runtime_error: true, user_report: true };
  var CHANNELS = { dev: true, release: true };
  // Where Tigo ran: a Studio, the No Code Studio of a server, or Tigo on a server for its administrators.
  var SURFACES = { studio: true, nocode: true, server: true };
  // The version of the rules a waiting report was masked with. A report an older version queued (its error texts read
  // with rules since found to let customer data through) cannot be masked again from its template alone: it is dropped
  // before anything is sent, but a report the user wrote and chose to send (user_report), masked again as always.
  var MASKING = 3;
  var MAX_PENDING = 100;
  // A server keeps the reports of each of its users: fewer for each.
  var MAX_PENDING_SERVER = 50;
  var MAX_NAMES = 500;
  var MAX_BATCH = 50;
  var MAX_BATCH_BYTES = 256 * 1024;
  var MAX_SENT = 50;
  var LIMITS = { subject: 120, summary: 500, suggestion: 500, template: 300, comment: 1000 };
  var DAY_MS = 24 * 3600 * 1000;
  // What "not now" puts aside, and for how long: the invitation, the nudge of the "off" mode, the offer of "auto".
  var SNOOZES = { invite: { field: "snoozedUntil", ms: 7 * DAY_MS }, nudge: { field: "nudgeUntil", ms: 7 * DAY_MS }, auto: { field: "autoOfferUntil", ms: 30 * DAY_MS } };
  // On a server, the automatic mode sends one user's reports at most every ten minutes: the server key has an hourly
  // limit shared by all its users.
  var AUTO_GAP_SERVER_MS = 10 * 60 * 1000;
  // Words a no-code name can be without naming anything of the customer (component types, generic labels, the masks
  // themselves): never masked, so that the templates stay readable.
  var GENERIC_NAMES = {};
  ("text textfield textarea email number date datetime time phone tel select checkbox checkboxes radio switch toggle button "
    + "submit reset page pages form forms field fields table tables database databases workspace label title name names "
    + "description value values type key required true false null none default image file files upload signature rating "
    + "slider section group panel container row rows column columns html content address link list item items option "
    + "options choice choices yes oui non id ids the and for with new nouveau nouvelle formulaire champ champs tableau "
    + "base nom prenom prénom adresse telephone téléphone message comment comments note notes status state data host "
    + "project secret path hex url ip date_time datagrid grid hidden password currency day month year week "
    // Common words a workspace, table or field is often named after: they say nothing of the customer.
    + "test tests demo essai draft copy copie sample exemple example my apps app apps application applications client "
    + "clients customer customers user users utilisateur utilisateurs employee employees employe employes employé employés "
    + "contact contacts company companies entreprise entreprises project projects projet projets product products produit "
    + "produits service services job jobs task tasks tache taches tâche tâches order orders commande commandes invoice "
    + "invoices facture factures resource resources ressource ressources event events evenement evenements événement "
    + "événements room rooms reservation reservations booking bookings place places location locations department "
    + "departments titles platform platforms team teams equipe equipes équipe équipes ticket tickets request requests "
    + "demande demandes document documents category categories categorie categories catégorie catégories article articles "
    + "stock inventory inventaire supplier suppliers fournisseur fournisseurs payment payments paiement paiements "
    // Words of the product's own messages.
    + "position line lines column index offset length size character characters bracket brackets array arrays object "
    + "objects string strings boolean integer json error errors warning message code result results response input output "
    + "source target action actions step steps flow flows rule rules filter filters view views layout theme color label "
    + "labels header footer menu tab tabs list lists chart charts grid grids image images").split(" ").forEach(function (word) {
    GENERIC_NAMES[word] = true;
  });
  // Public services a message may name: their names say nothing of the customer.
  var KNOWN_HOSTS = { "llm.convertigo.com": true, "backend-apps.convertigo.net": true, "github.com": true, "raw.githubusercontent.com": true,
    "api.mistral.ai": true, "api.openai.com": true, "api.anthropic.com": true, "registry.npmjs.org": true, "pypi.org": true };
  // The no-code tools whose results name the user's forms, pages, fields and Baserow tables; the contract only describes
  // the product.
  var NAMING_TOOLS = /^nocode-(?!form-contract-get$)/;
  // The codes an agent runtime gives a tool call it could not complete (Vibe's MCP and connector runtime, its code
  // mode), and what they mean. Vibe answers all of them with "The provided tool call failed": the code is what tells the
  // cause, so it stays readable in the template and the report says what it means.
  var RUNTIME_CODES = {
    mcp_timeout: "the call ran past the tool timeout of the agent",
    client_tool_timeout: "the call ran past the tool timeout of the agent",
    mcp_transport_disconnected: "the connection to the MCP closed during the call",
    mcp_transport_failed: "the MCP client failed on the call or on its answer: a JSON-RPC error of the server, an answer outside the output schema of the tool, or a broken stream",
    mcp_http_error: "the MCP answered with an HTTP error",
    mcp_invalid_result: "the answer could not be read as an MCP result",
    mcp_invalid_payload: "the answer could not be read as an MCP result",
    mcp_authorization_required: "the MCP refused the token of the agent (HTTP 401), and Vibe then suspends the server for the session",
    mcp_stale_authorization: "the agent held an outdated authorization for the MCP",
    mcp_unknown_route: "the tool was not available to the agent: its MCP server was suspended or not discovered yet",
    effect_recovery_failed: "the agent runtime failed while running the call: up to Vibe 3.0.2, its core refusing the "
      + "suspension of an MCP server after an HTTP 401 (command_type reconfigure, state running), or a call cancelled or not "
      + "resumed after a restart",
    mcp_discovery_pending: "the tool was not available to the agent: its MCP server was not discovered yet",
    mcp_unknown_server: "the MCP server was not configured for the agent",
    mcp_runtime_closed: "the MCP runtime of the agent was closed",
    mcp_invalid_configuration: "the MCP server of the agent is misconfigured",
    connector_invalid_result: "the answer could not be read as a connector result",
    jsonSchemaArgumentValidationError: "the arguments did not match the input schema of the tool",
    mcp_tool_error: "the MCP server ran the call and answered it with an error of the tool, whose own text says why",
    connector_tool_error: "the connector ran the call and answered it with an error, whose own text says why"
  };
  // The codes of a call the tool itself answered with an error: its text is the cause, the code only says who answered.
  // They do not end the template, so that an error of a Convertigo tool keeps its fingerprint whatever runtime ran it.
  var TOOL_ANSWER_CODES = { mcp_tool_error: true, connector_tool_error: true };
  var RUNTIME_CODE_PATTERN = new RegExp("\\b(?:" + Object.keys(RUNTIME_CODES).join("|") + ")\\b", "g");
  // The subtypes of a failed turn of Claude Code ("Claude Code turn failed: error_during_execution"): a closed vocabulary of
  // the runtime that tells why the turn failed. Masked as a snake_case name, they hid that cause (group 4d91e895).
  var RUNTIME_SUBTYPE_PATTERN = /\b(?:error_during_execution|error_max_turns|error_max_budget_usd|error_max_structured_output_retries)\b/g;
  // A duration with its unit, glued or not ("Timeout 5000ms exceeded", "after 12 s"): one count whatever it lasted. Left
  // as a number glued to a unit, it gave one group per duration (nine groups for one Playwright wait).
  var DURATION_PATTERN = /\b\d+(?:[.,]\d+)*\s?(ms|s|sec|secs|seconds?|secondes?|min|mins|minutes?)\b/g;
  // The MCP servers a Tigo agent may use besides Convertigo: their names and the names of their tools are words of
  // products. Another server (an MCP connection the user added) is reported as "custom-mcp", its name and tool left out.
  var KNOWN_MCP_SERVERS = {};
  ("playwright convertigo-flow chrome-devtools github gitlab figma context7 filesystem fetch memory sequential-thinking "
    + "puppeteer sentry atlassian jira linear notion slack").split(" ").forEach(function (name) {
    KNOWN_MCP_SERVERS[name] = true;
  });
  // The agents' own tools (Vibe, Codex, Claude Code): never taken for a tool of an MCP server.
  var AGENT_BUILTIN_TOOLS = {};
  ("run_typescript bash git_bash powershell read_file write_file edit grep web_fetch web_search task todo skill "
    + "search_tool_functions process search_replace list_dir ask_user_question exit_plan_mode wait shell exec_command "
    + "apply_patch update_plan view_image read write glob webfetch websearch todowrite notebookedit multiedit").split(" ").forEach(function (name) {
    AGENT_BUILTIN_TOOLS[name] = true;
  });
  // The warnings of the Agent Bridge (bridge-contract.md, Vibe) that tell Tigo lost, or never had, the Convertigo MCP in a
  // turn, and the changes a turn left unproven: each is a report "bridge:<reason>", a runtime_error, or an agent_friction for
  // the changes left unproven (the agent skipped a proof; nothing failed).
  var BRIDGE_WARNINGS = {
    convertigo_mcp_suspended: true, core_rejected_input: true, mcp_lost_turn_stopped: true, mcp_lost_process_stopped: true,
    mcp_lost_resumed: true, convertigo_mcp_unavailable_at_start: true, convertigo_mcp_restarted: true,
    convertigo_mcp_unreachable: true, unverified_changes: true, mcp_token_expired: true
  };
  // Words of the Playwright MCP and of its errors: they stay readable in a template ("Error: async initializeServer:
  // connect ECONNREFUSED", "locator.click: Timeout"). Any other identifier may be the customer's and is masked.
  var PRODUCT_IDENTIFIERS = {};
  ("initializeServer connectOverCDP browserType launchPersistentContext newPage newContext waitForSelector "
    + "waitForLoadState waitForURL waitForTimeout waitForEvent waitForFunction getByRole getByText getByLabel getByTestId "
    + "getByPlaceholder getByTitle getAttribute innerText textContent inputValue isVisible setInputFiles selectOption "
    + "page locator frame browser context goto click dblclick fill press type hover check uncheck evaluate screenshot "
    + "snapshot tap focus").split(" ").forEach(function (word) {
    PRODUCT_IDENTIFIERS[word] = true;
  });

  function productIdentifier(text) {
    var parts = String(text).split(/[.:]/);
    for (var i = 0; i < parts.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(PRODUCT_IDENTIFIERS, parts[i])) {
        return false;
      }
    }
    return true;
  }
  // A refusal of Vibe's Rust core is the repr of its result ("Core rejected durable input: RustRejectedApplyResult(
  // type='rejected', rejection=RustInvalidStateRejection(code='invalid_state', command_type='tool_succeeded',
  // state='compacting'))"): the enum fields name the core's commands and states, never the customer's, and are the cause.
  var RUST_REPR_PATTERN = /\bRust[A-Z]\w*\(/;
  var RUST_ENUM_FIELD_PATTERN = /\b(?:type|code|command_type|state|purpose)=(['"])[a-z][a-z0-9_]{0,48}\1/g;
  // A No Code agent that tells the user a capability is missing (no browser to see the form, no read of the rows of a
  // table) and works around it rarely files the friction: GLM took "a friction of a tool you had to work around" for
  // failing tools only (gregoryv, test-nocode, 26/10). Tigo files it from the answer and the comments of the turn, with
  // these sentences of the product and, as template, a short masked excerpt of the agent's clause (F.capabilityExcerpt).
  // A subject of its own: an agent filing it gets these sentences too.
  var MISSING_CAPABILITY = "missing-capability:";
  var MISSING_CAPABILITIES = {
    "form-preview": {
      summary: "Detected by Tigo in the No Code agent's answer: it needed to see the saved form in a browser (its rendering, a "
        + "calculation or a behaviour) and had no tool for it in the turn, so it told the user and worked around it (reasoning "
        + "alone, a diagnostic field added to the form, or the user asked to check).",
      suggestion: "Give the No Code agent a view of the saved form as the user's browser runs it, and name that tool in the No "
        + "Code prompt and skill wherever a visual or runtime check is needed."
    },
    "table-rows": {
      summary: "Detected by Tigo in the No Code agent's answer: it needed the rows of a Baserow table the form uses and no "
        + "no-code tool reads them, so it told the user and worked around it (guessing from the schema, a diagnostic field "
        + "added to the form, or the user asked to check the data).",
      suggestion: "Give the No Code agent a read-only look at a few rows of a Baserow table the form binds, with the user's own "
        + "rights."
    },
    other: {
      summary: "Detected by Tigo in the No Code agent's answer: it said that a no-code tool does not allow something it needed, "
        + "or that a tool it needed is not available in the session, and did not file the friction itself.",
      suggestion: ""
    },
    // In a Studio (low-code), where no agent filed a friction of its own from October to December: the same clauses, with
    // the subjects and sentences of a low-code agent.
    "lowcode-preview": {
      summary: "Detected by Tigo in the Studio agent's answer: it needed to see the application in a browser (its rendering or a "
        + "behaviour) and could not in the turn, so it told the user and worked around it (reasoning alone, or the user asked "
        + "to check).",
      suggestion: "Make the viewer and the browser checks of the Studio reachable to the agent, and say in their refusals what to "
        + "do instead."
    },
    "lowcode-other": {
      summary: "Detected by Tigo in the Studio agent's answer: it said that a Convertigo tool does not allow something it needed, "
        + "or that a tool it needed is not available in the session, and did not file the friction itself.",
      suggestion: ""
    }
  };
  // A clause says a capability is missing when it holds a lack, its object, and the agent or its tools as subject:
  // "l'aperçu ne sera pas disponible avant la publication" is advice to the user. Texts are lowercased, without accents.
  var LACK = new RegExp([
    "\\b(?:pas (?:encore )?disponibles?|indisponibles?|non disponibles?|impossible de|aucun outil|pas d'outils?|sans (?:acces|outil)",
    "pas (?:d')?acces|not available|unavailable|unable to|cannot|can ?not|can't|could ?not|couldn't|without (?:access|a tool)",
    "only returns?|no (?:\\w+ ){0,2}(?:tools?|access|way to))\\b",
    "\\bne (?:me |nous |leur |vous )?(?:permet|permettent|peux|peut|peuvent|pouvons|pourrai|pourrais|donne|donnent|retourne|retournent"
      + "|renvoie|renvoient|lit|lisent|vois|voit) (?:pas|que|aucune?)\\b",
    "\\bje n'ai pas (?:pu|eu|acces|d'acces|d'outil|les moyens)\\b|\\bn'(?:ai|avons) (?:pas|aucun) (?:acces|outil|moyen)|\\bje n'ai (?:pas|aucun) (?:de |d')",
    "\\bimpossible (?:en|d')|\\b(?:limite|limitation) du perimetre\\b|\\bhors (?:du )?perimetre\\b|\\boutside (?:the )?no-?code\\b",
    "\\bn'(?:offre|offrent|expose|exposent) pas\\b|\\b(?:does|do|did)(?:n't| not) (?:let|allow|give|return|expose|provide|read|show)\\b",
    "\\b(?:don't|do not) have\\b"
  ].join("|"));
  var AGENT_SUBJECT = /(?:^|[^a-z0-9_-])(?:outils?|tools?|session|catalogue|catalog|no-?code|nocode-[a-z-]+|je|moi|nous|me|i|my|we)(?=[^a-z0-9_]|$)|(?:^|[^a-z])[jm]'/;
  // Limits by design (server logs, the user's rights) are told to the user, not filed.
  var BY_DESIGN = /\b(?:logs?|journaux|log-view|droits?|permissions?|unauthori[sz]ed|proprietaire|owner)\b/;
  var CAPABILITY_OBJECTS = [
    { id: "table-rows", pattern: new RegExp("\\b(?:lignes?|rows?|enregistrements?|records?|donnees|data|contenu|valeurs)\\b[^.]{0,40}\\b(?:tables?|baserow)\\b"
      + "|\\b(?:tables?|baserow)\\b[^.]{0,30}\\b(?:lignes?|rows?|enregistrements?|records?|donnees)\\b"
      + "|\\bschema\\b[^.]{0,30}\\b(?:pas les lignes|sans les lignes|not (?:the )?rows)\\b") },
    { id: "form-preview", pattern: new RegExp("\\b(?:browser|navigateur|apercu|preview|rendu|rendering|render|viewer|capture|screenshot|playwright|visuel(?:le)?s?|visual)\\b"
      + "|\\b(?:controle d'interface|ui control|interface control)\\b"
      + "|\\breprodu\\w*[^.]{0,40}\\b(?:moi-meme|myself|calcul\\w*|probleme|problem|bug|comportement|behaviou?r|erreur|error|saut|issue)\\b"
      + "|\\b(?:execut\\w*|run|lancer|tester|test)\\b[^.]{0,20}\\b(?:formulaire|form|calcul|calculation|formule|formula|flux|flow)\\b") }
  ];
  var CAPABILITY_TOOL = /\b(?:outils?|tools?)\b|dans cette session|in this session|perimetre no-?code|no-?code scope|nocode-[a-z]/;
  // The no-code tools a subject may name: a closed list, so that a subject never carries a name of the user.
  var NOCODE_TOOLS = /^nocode-(?:app-create|form-(?:get|contract-get|compile|validate|create|edit|update|publish|preview-capture)|baserow-(?:catalog-list|schema-apply)|report-create)$/;
  // A visual check the agent says it did not do: it had no way to see the form, or did not use it.
  var VISUAL_CHECK_NOT_DONE = new RegExp("\\b(?:verification|controle|test|check) (?:visuel(?:le)?|visual)|\\bvisual (?:check|verification)\\b");
  var NOT_DONE = new RegExp("\\b(?:non (?:effectuee?|realisee?|faite?)|n'a pas ete (?:effectuee?|realisee?|faite?)|pas (?:ete )?(?:effectuee?|realisee?|faite?)"
    + "|n'ai pas (?:fait|effectue|realise|pu faire)|reste a (?:faire|confirmer)|not (?:done|performed|run))\\b");
  // The clauses of an agent's text: sentence and clause marks split it, not a dot or a colon inside a word, so that an
  // email, a URL or a version stays whole in the clause and is masked whole in its excerpt.
  // No i flag: Rhino refuses a case-insensitive pattern that reaches past U+017F (the ellipsis).
  var CLAUSE_SPLIT = /[.;:!?]+(?=\s|$)|[()\n\u2026]+|,\s*(?:et|and|mais|but|car|because|Et|And|Mais|But|Car|Because)\s+/;
  // The excerpt of the clause that told a missing capability (feedback group fee7dbe3, 28/10: missing-capability:other
  // with no word of what was missing): short, and masked further than an error template, the text being the agent's.
  var EXCERPT_MAX = 200;
  // Capitalized words an excerpt keeps: the product and the tools it names. Any other one but the first word of the
  // clause may be a person, a customer or a form named in prose: it becomes <name>.
  var PRODUCT_WORDS = {};
  ("Tigo Convertigo C8Oforms Baserow Studio No Code NoCode Vibe Codex Claude Mistral GLM Playwright Chrome Chromium Safari "
    + "Firefox JxBrowser Ionic Angular JavaScript TypeScript Excel Word Google Microsoft Windows Linux").split(" ").forEach(function (word) {
    PRODUCT_WORDS[word] = true;
  });

  function folded(text) {
    return String(text == null ? "" : text).toLowerCase().replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[\u00a0*]/g, " ")
      .replace(/[\u00e0\u00e2\u00e4]/g, "a").replace(/[\u00e9\u00e8\u00ea\u00eb]/g, "e").replace(/[\u00ee\u00ef]/g, "i")
      .replace(/[\u00f4\u00f6]/g, "o").replace(/[\u00f9\u00fb\u00fc]/g, "u").replace(/\u00e7/g, "c");
  }
  F.SCHEMA = SCHEMA;
  F.LIMITS = LIMITS;

  function trim(value) {
    return String(value == null ? "" : value).replace(/^\s+|\s+$/g, "");
  }

  function cut(text, max) {
    text = trim(text);
    return text.length > max ? text.substring(0, max - 1) + "…" : text;
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // Masking: what could name the customer, its systems or a credential never leaves the Studio or the server. names: the
  // projects open in the engine (<project>); others: the names a no-code turn showed (<name>), whatever their case, or
  // with exactCase their case as written for a one-word name: an error message copies a name as it is, and "position"
  // in a message is not the column "Position".
  F.redact = function (text, names, others, exactCase) {
    var out = String(text == null ? "" : text);
    out = out.replace(/\b(?:https?|wss?|ftp|file|jdbc:[a-z0-9]+):\/\/[^\s"'<>)\]]+/gi, "<url>");
    out = out.replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "<email>");
    out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "<secret>");
    out = out.replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, "$1 <secret>");
    out = out.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "<secret>");
    out = out.replace(/((?:password|passwd|pwd|secret|token|apikey|api_key|authorization)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, "$1<secret>");
    // The values a database error quotes in its known forms: PostgreSQL's "Key (email, name)=(...)" and "Failing row
    // contains (...)", SQL Server's "The duplicate key value is (...)", and the statement MySQL quotes after "near",
    // whose own quotes are nested ("near ''Smith', 'Paris')' at line 1").
    out = out.replace(/(\)\s*=\s*)\((?:[^()]|\([^()]*\))*\)/g, "$1(<values>)");
    out = out.replace(/(\b(?:row contains|value is)\s*)\((?:[^()]|\([^()]*\))*\)/gi, "$1(<values>)");
    out = out.replace(/(\bnear\s+)'[^\n]*'(?=\s+at line\b)/g, "$1<sql>");
    // An IBAN, with or without its spaces, then a phone number: international (+33 or 0033), or five pairs of digits
    // (06 12 34 56 78), or 3-3-4 digits (555 123 4567). Before the addresses: five pairs with dots are no IP address.
    out = out.replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, "<iban>");
    out = out.replace(/(?:\+|\b00)\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,6}(?!\d)/g, function (number) {
      return number.replace(/\D/g, "").length >= 8 ? "<phone>" : number;
    });
    out = out.replace(/\b\d{2}(?:[ .-]\d{2}){4}\b|\b\d{3}[ .-]\d{3}[ .-]\d{4}\b/g, "<phone>");
    // A loopback address names no system of the customer and tells a local server (a closed port of the Studio's
    // browser): it stays, its port goes.
    out = out.replace(/\b(\d{1,3}(?:\.\d{1,3}){3})(:\d+)?\b/g, function (all, ip, port) {
      return /^127\./.test(ip) || ip === "0.0.0.0" ? ip + (port ? ":<port>" : "") : "<ip>";
    });
    out = out.replace(/\blocalhost:\d{1,5}\b/gi, "localhost:<port>");
    out = out.replace(/(?:\b[A-Za-z]:\\|~\/|\/(?:Users|home|private|var|tmp|opt|etc|Volumes|mnt|srv|root|Library|Applications)\/)[^\s"'<>`]*/g, "<path>");
    out = out.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>");
    out = out.replace(/\b[0-9a-f]{24,}\b/gi, "<hex>");
    // A host name without a URL (acme-forms.example.com), not a qualified class name (java.net.UnknownHostException).
    out = out.replace(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|fr|de|eu|uk|ch|be|es|nl|ca|us|lu|cloud|app|dev|ai|co|info|biz|local|internal|corp|lan)\b(?![\w-]|\.[A-Za-z0-9_])/g, function (host) {
      return KNOWN_HOSTS[host] ? host : "<host>";
    });
    // Long encoded values (keys, tokens): a digit among letters. A long name without digits, such as tools joined with
    // "/", stays readable.
    out = out.replace(/[A-Za-z0-9+\/_-]{40,}={0,2}/g, function (value) {
      return /\d/.test(value) && /[A-Za-z]/.test(value) ? "<data>" : value;
    });
    // A shorter run of letters and digits mixed, as a customer reference, an account or a licence plate number is
    // (CLT2024AB993): ten characters or more with at least three digits and two letters. A name joined with "_" or "." is
    // no run: SYS_FK_13821 stays.
    out = out.replace(/(^|[^A-Za-z0-9_.<])([A-Za-z0-9]{10,})(?![A-Za-z0-9_])/g, function (all, before, value) {
      return /(?:\D*\d){3}/.test(value) && /(?:[^A-Za-z]*[A-Za-z]){2}/.test(value) ? before + "<data>" : all;
    });
    var list = (names || []).filter(function (name) {
      return trim(name).length >= 3;
    }).map(function (name) {
      return { name: String(name), flags: "g", mask: "<project>" };
    }).concat((others || []).filter(function (name) {
      return usableName(name).length > 0;
    }).map(function (name) {
      var one = trim(name);
      return { name: one, flags: exactCase === true && !/\s/.test(one) ? "g" : "gi", mask: "<name>" };
    })).sort(function (a, b) {
      return b.name.length - a.name.length;
    });
    // Accented Latin letters belong to a name. Rhino refuses a case-insensitive class that reaches past U+017F.
    for (var i = 0; i < list.length; i++) {
      out = out.replace(new RegExp("(^|[^A-Za-z0-9_\u00C0-\u017F])" + escapeRegExp(list[i].name) + "(?=[^A-Za-z0-9_\u00C0-\u017F]|$)", list[i].flags), "$1" + list[i].mask);
    }
    return out;
  };

  // A name a no-code turn showed that is worth masking: 3 to 120 characters, not a generic word, a number or a tool.
  function usableName(value) {
    var name = trim(value).replace(/\s+/g, " ");
    if (name.length < 3 || name.length > 120 || GENERIC_NAMES[name.toLowerCase()] || /^[\d\s.,:\/-]+$/.test(name) || /^<[a-z]+>$/.test(name)) {
      return "";
    }
    if (/^[a-z]+(?:-[a-z]+)+$/.test(name) && /^(?:nocode|databaseobject|project|requestable|mobile|ngx|business|sql|report)-/.test(name)) {
      return "";
    }
    return name;
  }
  F.usableName = usableName;

  // The names a no-code tool result shows: titles, labels, names and keys of the form, its pages and components, and of
  // the Baserow workspaces, databases, tables and fields. The result may be cut or hold JSON in JSON.
  F.namesIn = function (text) {
    var source = String(text == null ? "" : text);
    if (source.length > 512 * 1024) {
      source = source.substring(0, 512 * 1024);
    }
    source = source.replace(/\\+"/g, "\"");
    var out = [];
    var seen = {};
    var pattern = /"(title|label|name|key|displayName|formName|pageName|tableName|databaseName|workspaceName|placeholder)"\s*:\s*"((?:[^"\\]|\\.){3,240}?)"/g;
    var match;
    while ((match = pattern.exec(source)) !== null && out.length < MAX_NAMES) {
      var value = match[2];
      try {
        value = JSON.parse("\"" + value + "\"");
      } catch (_ignoreEscape) {}
      value = usableName(value);
      if (value.length && !seen[value.toLowerCase()]) {
        seen[value.toLowerCase()] = true;
        out.push(value);
      }
    }
    return out;
  };

  // An error template: its first two lines, masked, with quoted values and numbers replaced, so that the same error
  // with other names or values gets the same fingerprint. keep: words of the product the caller knows to be such (the
  // enum values of a Bridge warning), kept as written.
  F.template = function (message, names, others, keep) {
    var lines = String(message == null ? "" : message).split(/\r?\n/).map(trim).filter(function (line) {
      return line.length;
    }).slice(0, 2);
    var text = F.redact(lines.join(" / "), names, others, true);
    // A runtime code (mcp_transport_failed) and the enum fields of a Rust core refusal are words of the product: they
    // stay as written.
    var codes = [];
    var protect = function (word) {
      codes.push(word);
      return String.fromCharCode(0xE000 + codes.length - 1);
    };
    if (RUST_REPR_PATTERN.test(text)) {
      text = text.replace(RUST_ENUM_FIELD_PATTERN, protect);
    }
    text = text.replace(RUNTIME_CODE_PATTERN, protect);
    text = text.replace(RUNTIME_SUBTYPE_PATTERN, protect);
    var kept = (keep || []).filter(function (word) {
      return /^[a-z][a-z0-9_]{0,48}$/.test(trim(word));
    });
    if (kept.length) {
      text = text.replace(new RegExp("\\b(?:" + kept.map(escapeRegExp).join("|") + ")\\b", "g"), protect);
    }
    // A loopback address the masking kept (127.0.0.1:<port>).
    text = text.replace(/\b(?:127(?:\.\d{1,3}){3}|0\.0\.0\.0)\b/g, protect);
    // The items of the closed lists a run's error is said with (runReport): a Java class of KNOWN_JAVA_CLASSES, a known
    // SQLSTATE, and the numeric code of a database only where the report writes it, after its family and class.
    text = text.replace(/\bdatabase error((?: (?:(?:[a-z][a-z0-9_]*\.){2,}[A-Z][A-Za-z0-9_$]*|\(a class of the project\)))?) (ORA-\d{5}|SQL Server error \d{3,6}|error code -?\d{1,6})\b/g,
      function (all, classPart, code) {
        return "database error" + classPart + " " + protect(code);
      });
    text = text.replace(/\b(?:[a-z][a-z0-9_]*\.){2,}[A-Z][A-Za-z0-9_$]*(?:Exception|Error)\b/g, function (name) {
      return knownJavaClass(name) ? protect(name) : name;
    });
    text = text.replace(/\bSQLSTATE ([0-9A-Z]{5})\b/g, function (all, code) {
      return knownSqlState(code) ? protect(all) : all;
    });
    text = text.replace(/'[^']*'|"[^"]*"|`[^`]*`|«[^»]*»|“[^”]*”/g, "…");
    // Nested quotes pair the wrong way and leave what they held between two marks ("…Smith…Paris…"): one value.
    text = text.replace(/…(?:[^\s…]{1,80}…)+/g, "…");
    // The customer's own names: qualified names (PcaUpdateTracker.pg:Home), snake_case and camelCase identifiers.
    // Product class names (SimpleStep, SqlTransaction) and the words of the Playwright MCP stay readable.
    text = text.replace(/(?:<project>|\b[A-Za-z_]\w*)(?:[.:][\w*]+)+\b/g, function (name) {
      return productIdentifier(name) ? name : "<name>";
    });
    text = text.replace(/\b[a-z][a-z0-9]*(?:_[A-Za-z0-9]+)+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b/g, function (name) {
      return productIdentifier(name) ? name : "<name>";
    });
    text = text.replace(DURATION_PATTERN, function (all, unit) {
      return "N " + unit;
    });
    text = text.replace(/\b\d+(?:[.,]\d+)*\b/g, "N");
    text = text.replace(/\s+/g, " ");
    text = text.replace(/[-]/g, function (mark) {
      return codes[mark.charCodeAt(0) - 0xE000] || "";
    });
    return cut(text, LIMITS.template);
  };

  // The failure an agent runtime gave a tool call, from the Bridge's failure object or from the error of the result
  // ({"type":"failure",...,"error":{"code":"mcp_transport_failed","retryable":false}}): null for an error of the tool.
  F.runtimeFailure = function (preview, failure) {
    var error = failure && typeof failure === "object" ? failure : null;
    var text = String(preview == null ? "" : preview);
    if (!error) {
      try {
        var value = JSON.parse(text);
        error = value && typeof value === "object" ? (value.error && typeof value.error === "object" ? value.error : value) : null;
      } catch (_ignoreCutPreview) {
        var match = /"code"\s*:\s*"([A-Za-z_]+)"/.exec(text);
        error = match ? { code: match[1], retryable: /"retryable"\s*:\s*true/.test(text) } : null;
      }
    }
    var code = trim(error && error.code);
    if (!Object.prototype.hasOwnProperty.call(RUNTIME_CODES, code)) {
      return null;
    }
    return { code: code, retryable: error.retryable === true, details: error.details == null || error.details === "" ? null : error.details };
  };

  // What a report says of a runtime failure beside its template: the code, whether the runtime retries it, how long the
  // call took and what the code means, then the details the runtime gave. It is not part of the fingerprint.
  F.failureSummary = function (failure, durationMs) {
    if (!failure || !Object.prototype.hasOwnProperty.call(RUNTIME_CODES, failure.code)) {
      return "";
    }
    var parts = [failure.code, failure.retryable === true ? "retryable" : "not retryable"];
    var ms = durationMs == null || durationMs === "" ? NaN : Number(durationMs);
    if (isFinite(ms) && ms >= 0) {
      parts.push("after " + (ms < 10000 ? Math.round(ms / 100) / 10 : Math.round(ms / 1000)) + " s");
    }
    var text = parts.join(", ") + ": " + RUNTIME_CODES[failure.code] + ".";
    if (failure.details != null) {
      text += " Details: " + (typeof failure.details === "string" ? failure.details : JSON.stringify(failure.details));
    }
    return cut(text, LIMITS.summary);
  };

  // The MCP tool a Bridge title names, or "" for another tool (shell, files, browser): only Convertigo tools are ours.
  F.convertigoTool = function (title) {
    var text = trim(title);
    var match = /^(?:mcp_Convertigo\.|mcp__convertigo__|Convertigo_|convertigo\.)([A-Za-z0-9_-]+)/i.exec(text);
    return match ? match[1].replace(/_/g, "-").toLowerCase() : "";
  };

  // The tool of another MCP server a title names (Playwright's browser_click): { server, tool, subject }, or null for a
  // Convertigo tool, an agent's own tool (bash, read_file) or a title that names no MCP tool. The agents name such a tool
  // mcp_<server>.<tool> or <server>_<tool> (Vibe), <server>.<tool> (Codex) or mcp__<server>__<tool> (Claude Code). Without
  // the mcp prefix only a server of KNOWN_MCP_SERVERS is taken, so that a file name (README.md) never passes for one; with
  // it, another server is "custom-mcp" and its names are left out.
  F.mcpTool = function (title) {
    var text = trim(title).split(/[\s(]/)[0];
    if (!text.length || F.convertigoTool(text).length || AGENT_BUILTIN_TOOLS[text.toLowerCase()]) {
      return null;
    }
    var server = "";
    var tool = "";
    var explicit = /^mcp__([A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*?)__([A-Za-z0-9_.-]+)$/.exec(text) || /^mcp_([A-Za-z0-9_-]+)\.([A-Za-z0-9_.-]+)$/.exec(text);
    if (explicit) {
      server = explicit[1];
      tool = explicit[2];
    } else {
      var lower = text.toLowerCase();
      for (var name in KNOWN_MCP_SERVERS) {
        var forms = [name, name.replace(/-/g, "_")];
        for (var f = 0; f < forms.length && !server.length; f++) {
          var mark = lower.charAt(forms[f].length);
          if (lower.indexOf(forms[f]) === 0 && (mark === "." || mark === "_") && text.length > forms[f].length + 1) {
            server = name;
            tool = text.substring(forms[f].length + 1);
          }
        }
      }
    }
    server = server.toLowerCase().replace(/_/g, "-");
    if (!server.length || !/^[A-Za-z0-9_.-]{1,80}$/.test(tool) || server === "convertigo") {
      return null;
    }
    if (!KNOWN_MCP_SERVERS[server]) {
      return explicit ? { server: "custom-mcp", tool: "", subject: "custom-mcp" } : null;
    }
    return { server: server, tool: tool, subject: server + ":" + tool };
  };

  // The line of an error that tells it: after a "### Error" heading when the answer has one (Playwright's answers start with
  // the code they ran), else the first one that is no heading, no bare "Error", no code fence and no line of a code block;
  // cut before a call log or the next heading. The work log may have flattened the answer to one line.
  F.firstErrorLine = function (text) {
    var source = String(text == null ? "" : text);
    var marker = /(?:^|\s)#{1,6}[ \t]*(?:error|erreur)s?[ \t]*:?(?=\s|$)/i.exec(source);
    if (marker) {
      source = source.substring(marker.index + marker[0].length);
    }
    var lines = source.split(/\r?\n/);
    var fenced = false;
    var fallback = "";
    for (var i = 0; i < lines.length; i++) {
      var line = trim(lines[i]);
      if (/^(?:```|~~~)/.test(line)) {
        fenced = !fenced;
        continue;
      }
      if (!fallback.length && line.length) {
        fallback = trim(line.replace(/^#{1,6}\s*/, ""));
      }
      if (fenced || !line.length || /^#{1,6}(?:\s|$)/.test(line) || /^(?:error|erreur|result|r\u00e9sultat)s?\s*:?$/i.test(line) || /^[-=*_]{3,}$/.test(line)) {
        continue;
      }
      return errorLineHead(line);
    }
    return errorLineHead(fallback);
  };

  function errorLineHead(line) {
    var at = line.search(/\s+(?:Call log:|={3,}|#{1,6}\s)/);
    return at > 0 ? trim(line.substring(0, at)) : line;
  }

  // The servers a notice of Vibe says failed to connect: "MCP server 'playwright' failed to connect: mcp_transport_failed."
  // (Vibe 3, several joined by a space) or "The following MCP servers failed to connect:\n- Convertigo: <error>" (Vibe 2).
  // Only a text that is such a notice and nothing else: an answer of the agent quoting one is not. The Agent Bridge (0.5.0
  // and later) turns the notice into a line of the work log prefixed "Vibe: " (progress/message, code mcp_connect_failed).
  F.mcpConnectFailures = function (text) {
    var source = trim(text).replace(/^Vibe:\s+/, "");
    var found = [];
    if (!source.length || source.length > 2000) {
      return found;
    }
    var vibe3 = /MCP server '([^'\n]{1,80})' failed to connect: ([^\n]*?)\.?(?=\s+MCP server '|\s*$)/g;
    var rest = source.replace(vibe3, function (all, server, error) {
      found.push({ server: server, error: trim(error) });
      return "";
    });
    if (found.length && !trim(rest).length) {
      return found;
    }
    found = [];
    var lines = source.split(/\r?\n/);
    if (!/^The following MCP servers failed to connect:?$/.test(trim(lines[0])) || lines.length < 2) {
      return found;
    }
    for (var i = 1; i < lines.length; i++) {
      var line = trim(lines[i]);
      var match = /^-\s*([^:\n]{1,80}):\s*(.*)$/.exec(line);
      if (match) {
        found.push({ server: trim(match[1]), error: trim(match[2]).replace(/\.$/, "") });
      } else if (line.length) {
        return [];
      }
    }
    return found;
  };

  // The text a tool answered: the text blocks of an MCP result ({"content":[{"type":"text","text":...}]}), or the
  // preview itself; a cut preview is unescaped as far as it goes.
  F.resultText = function (preview) {
    var text = String(preview == null ? "" : preview);
    try {
      var value = JSON.parse(text);
      var content = value && (value.content || (value.result && value.result.content));
      if (Array.isArray(value)) {
        content = value;
      }
      var parts = [];
      for (var i = 0; content && i < content.length; i++) {
        var block = content[i] || {};
        var piece = typeof block.text === "string" ? block.text : (block.content && typeof block.content.text === "string" ? block.content.text : "");
        if (piece.length) {
          parts.push(piece);
        }
      }
      if (parts.length) {
        return parts.join("\n");
      }
    } catch (_ignoreParse) {
      // A cut preview is the JSON text of a result whose text holds the MCP answer as JSON again: undo one level of
      // escaping, backslashes included. Undoing only the escaped quotes left a backslash before each inner quote, and the
      // error message stopped at its first quoted name with a trailing backslash ("Objects named", "There is no sequence
      // named": 4 frictions on backend-apps, 26/10).
      if (/\\"/.test(text)) {
        return text.replace(/\\(u[0-9a-fA-F]{4}|["\\\/bfnrt])/g, function (all, code) {
          if (code.length === 5) {
            return String.fromCharCode(parseInt(code.substring(1), 16));
          }
          return { "\"": "\"", "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }[code];
        });
      }
    }
    return text;
  };

  // The message of an MCP error answered as a result ({"code":"-1","message":...} or {"status":"error",...}).
  // The Bridge's plan sync hook appends "[Convertigo plan sync] ..." to a tool result, for the agent only: it is never the
  // tool's error. Taken for one, it was reported as the message of failed calls (frictions b71cde44, fe4bc4a6).
  var PLAN_SYNC_MARK = "[Convertigo plan sync]";

  function withoutPlanSync(text) {
    var at = text.indexOf(PLAN_SYNC_MARK);
    return at < 0 ? text : trim(text.substring(0, at));
  }

  // The first level of a JSON object, read as far as the text goes (a preview may be cut): its scalar fields, the names of
  // its keys, and its object values, read the same way on demand (childLevel). What an answer says of itself, never a
  // value deeper in it.
  function objectLevel(value) {
    var out = { fields: {}, keys: [], objects: {}, starts: {}, source: "" };
    for (var name in value) {
      if (Object.prototype.hasOwnProperty.call(value, name)) {
        out.keys.push(name);
        if (value[name] === null || typeof value[name] !== "object") {
          out.fields[name] = value[name];
        } else if (!Array.isArray(value[name])) {
          out.objects[name] = value[name];
        }
      }
    }
    return out;
  }

  function firstLevel(text) {
    // trimmed at its start only: a cut answer keeps the end of the text it ends in
    var source = String(text == null ? "" : text).replace(/^\s+/, "");
    var out = { fields: {}, keys: [], objects: {}, starts: {}, source: source };
    if (source.charAt(0) !== "{") {
      return out;
    }
    try {
      var value = JSON.parse(source);
      return value && typeof value === "object" && !Array.isArray(value) ? objectLevel(value) : out;
    } catch (_ignoreCutAnswer) {}
    var depth = 0;
    var state = "";
    var key = "";
    for (var i = 0; i < source.length; i++) {
      var ch = source.charAt(i);
      if (ch === "\"") {
        var j = i + 1;
        var piece = "";
        while (j < source.length && source.charAt(j) !== "\"") {
          piece += source.charAt(j) === "\\" ? source.substr(j++, 2) : source.charAt(j);
          j++;
        }
        if (j >= source.length) {
          // a first-level text the cut ends in: what is there of it
          if (depth === 1 && state === "value") {
            var raw = piece.replace(/\\u?[0-9a-fA-F]{0,3}$|\\$/, "");
            try {
              out.cut = { key: key, text: JSON.parse("\"" + raw + "\"") };
            } catch (_ignoreCutEscape) {
              out.cut = { key: key, text: raw };
            }
          }
          break;
        }
        if (depth === 1 && state === "key") {
          key = piece;
          out.keys.push(key);
          state = "colon";
        } else if (depth === 1 && state === "value") {
          try {
            out.fields[key] = JSON.parse("\"" + piece + "\"");
          } catch (_ignoreEscape) {
            out.fields[key] = piece;
          }
          state = "next";
        }
        i = j;
      } else if (ch === "{" || ch === "[") {
        depth++;
        if (depth === 1) {
          state = "key";
        } else if (depth === 2 && state === "value") {
          if (ch === "{") {
            out.starts[key] = i;
          }
          state = "next";
        }
      } else if (ch === "}" || ch === "]") {
        depth--;
        if (depth <= 0) {
          break;
        }
      } else if (depth === 1 && ch === ",") {
        state = "key";
      } else if (depth === 1 && ch === ":" && state === "colon") {
        state = "value";
      } else if (depth === 1 && state === "value" && /[-0-9tfn]/.test(ch)) {
        var literal = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/.exec(source.substring(i));
        if (literal) {
          out.fields[key] = JSON.parse(literal[0]);
          i += literal[0].length - 1;
        }
        state = "next";
      }
    }
    return out;
  }

  // The object value of a first-level key, as a level of its own (null when there is none).
  function childLevel(level, name) {
    if (level.objects[name]) {
      return objectLevel(level.objects[name]);
    }
    return typeof level.starts[name] === "number" ? firstLevel(level.source.substring(level.starts[name])) : null;
  }

  // Whether one level of an answer says it failed, and the message it gives: "status":"error" or "failed", "code":"-1",
  // "isError":true, or an error it names ("error":"..." or a non-empty "error":{...}). The message is that error's, else
  // the level's own "message" (the MCP's filtered sentence, before the message of a step).
  function levelFailure(level) {
    var fields = level.fields;
    var error = childLevel(level, "error");
    var errorText = typeof fields.error === "string" ? trim(fields.error) : "";
    var failed = fields.status === "error" || fields.status === "failed" || String(fields.code) === "-1" || fields.isError === true ||
      errorText.length > 0 || (error !== null && error.keys.length > 0);
    if (!failed) {
      return null;
    }
    var message = errorText;
    if (!message.length && error && typeof error.fields.message === "string") {
      message = trim(error.fields.message);
    }
    if (!message.length && error && error.cut && error.cut.key === "message") {
      message = trim(error.cut.text).length ? String(error.cut.text) : "";
    }
    if (!message.length && typeof fields.message === "string") {
      message = trim(fields.message);
    }
    // a cut answer: what is there of the first-level text the cut ends in
    if (!message.length && level.cut && (level.cut.key === "message" || level.cut.key === "error")) {
      message = trim(level.cut.text).length ? String(level.cut.text) : "";
    }
    return { failed: true, wrapper: false, message: message };
  }

  // Whether the tool's answer says it failed: by the isError of the MCP result that carries it, or by the first level of
  // the answer, or of the "result" envelope a requestable's run answers in ({"result":{"requestable":...,"status":"error",
  // "error":{...}}}). A status deeper in the answer (a step of a batch, a tree, the customer's code the tool returns) is
  // not the tool's: read anywhere in the text, it made a successful tree-apply or batch-call an error (groups d8f81006,
  // f667d448).
  // A cut MCP result: its first text block, unescaped once, as far as it goes.
  function cutTextBlock(raw) {
    var block = /"text"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(raw);
    return block ? block[1].replace(/\\(u[0-9a-fA-F]{4}|["\\\/bfnrt])/g, function (all, code) {
      return code.length === 5 ? String.fromCharCode(parseInt(code.substring(1), 16)) : { "\"": "\"", "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }[code];
    }) : "";
  }

  function answerStatus(preview) {
    var raw = String(preview == null ? "" : preview);
    var outer = firstLevel(raw);
    var outerResult = childLevel(outer, "result");
    var wrapped = outer.keys.indexOf("content") !== -1 || (outerResult !== null && outerResult.keys.indexOf("content") !== -1);
    var answer = outer;
    var inner = raw;
    if (wrapped) {
      if (outer.fields.isError === true || (outerResult && outerResult.fields.isError === true)) {
        return { failed: true, wrapper: true, message: "" };
      }
      var whole = true;
      try {
        JSON.parse(raw);
      } catch (_ignoreCut) {
        whole = false;
      }
      inner = whole ? F.resultText(raw) : "";
      if (!whole) {
        inner = cutTextBlock(raw);
      }
      answer = firstLevel(withoutPlanSync(inner));
    }
    var status = levelFailure(answer);
    var level = answer;
    var envelope = childLevel(answer, "result");
    if (!status && envelope) {
      status = levelFailure(envelope);
      level = envelope;
    }
    if (status && level.keys.indexOf("requestable") !== -1) {
      status.run = runError(level);
    }
    // A partial batch is no failed call, unless a run of it answered an error (MCP fe85904: its message lists them, its
    // calls carry run_failed): the published version reported those, the engine errors of a batch stay visible.
    if (!status && answer.fields.status === "partial" && typeof answer.fields.message === "string"
      && (answer.fields.message.indexOf("Runs that answered an error:") !== -1 || /\\?"code\\?"\s*:\s*\\?"run_failed\\?"/.test(inner))) {
      status = { failed: true, wrapper: false, message: trim(answer.fields.message) };
    }
    return status || { failed: false, wrapper: false, message: "" };
  }

  // The error of a run of the customer's own requestable, as requestable-execute answers it ({"requestable":...,
  // "status":"error","error":{message, details, exception, attr: {type}, failure: {step, exception}}}). Every text of it
  // may be the project's own (a message it threw, an Error structure step, the values of its data in a database or
  // Rhino message): none of them is ever sent, only what runReport reads from them.
  function runError(level) {
    var error = childLevel(level, "error");
    if (!error) {
      return { read: false, texts: [] };
    }
    var failure = childLevel(error, "failure");
    var attr = childLevel(error, "attr");
    var field = function (from, name) {
      return from && typeof from.fields[name] === "string" ? from.fields[name] : null;
    };
    var run = {
      read: true,
      message: field(error, "message"),
      details: field(error, "details"),
      engineMessage: field(error, "engineMessage"),
      exception: field(error, "exception"),
      failureStep: field(failure, "step"),
      failureException: field(failure, "exception"),
      failureCause: field(failure, "cause"),
      errorType: field(attr, "type"),
      stacktrace: field(error, "stacktrace")
    };
    run.texts = [run.message, run.details, run.engineMessage, run.exception, run.failureStep, run.failureException, run.failureCause];
    return run;
  }

  // What a report says of the error of a customer's run: only items of a closed list, read from its texts by their exact
  // form, never a piece of them. The family (a script error the project threw, an error step of the project, a requestable
  // not found, an access refused, a timeout, a database error, a JavaScript engine error, a Java exception, else an
  // error), the JavaScript error type, the whole Java class, the SQLSTATE or the database's error code, the kind of the
  // step, and a known engine message without its values when it is recognized for sure. Nothing else.
  var THROWN_SCRIPT_ERROR = /A Javascript error has occured: /;
  var ENGINE_SCRIPT_ERROR = /A Javascript (?:runtime|evaluation) error has occured/;
  var JS_ERROR_TYPE = /(?:^|[\s:(])(TypeError|ReferenceError|SyntaxError|RangeError|InternalError|EvalError|URIError)(?=:|\s|$)/;
  // The families a run's error is said with.
  var RUN_FAMILIES = {
    thrown: "script error the project threw",
    errorStep: "error step of the project",
    notFound: "requestable not found",
    accessRefused: "access refused",
    timeout: "timeout",
    database: "database error",
    java: "Java exception",
    javascript: "JavaScript engine error",
    engine: "engine error",
    projectAnswered: "error the project answered",
    error: "error"
  };
  var JS_ERROR_TYPES = ["TypeError", "ReferenceError", "SyntaxError", "RangeError", "InternalError", "EvalError", "URIError"];
  // What looks like a Java class, package and all: lower-case package names, then a class ending in Exception or Error.
  // Its form says nothing of whose it is: only a class of KNOWN_JAVA_CLASSES is named.
  var JAVA_CLASS = /\b((?:[a-z][a-z0-9_]*\.){2,}[A-Z][A-Za-z0-9_$]*(?:Exception|Error))\b/g;
  // The engine's own wrappers, which say nothing of the cause; Rhino's say which family it is.
  var GENERIC_CLASSES = /^(?:com\.twinsoft\.convertigo\.engine\.(?:EngineException|ConvertigoException)|java\.lang\.(?:Exception|RuntimeException|Error)|org\.mozilla\.javascript\.[A-Za-z]+)$/;
  // The Java classes a report may name, a closed list by package: the exceptions and errors of the Java runtime (JRE 25),
  // of the engine and of the libraries and database drivers a Convertigo 8.5 engine ships (read in its jars on
  // 23/12/2026), and of the drivers it expects without shipping them (MySQL, SQL Server, Oracle, DB2: their published
  // names). Any other class is the project's or of a library it added: a report says so, never its name.
  var KNOWN_JAVA_CLASSES = {
    "com.fasterxml.jackson.core": "JacksonException JsonGenerationException JsonParseException " +
      "JsonProcessingException",
    "com.fasterxml.jackson.core.exc": "InputCoercionException StreamConstraintsException StreamReadException " +
      "StreamWriteException",
    "com.fasterxml.jackson.core.io": "JsonEOFException",
    "com.fasterxml.jackson.databind": "DatabindException JsonMappingException RuntimeJsonMappingException",
    "com.fasterxml.jackson.databind.exc": "IgnoredPropertyException InvalidDefinitionException " +
      "InvalidFormatException InvalidNullException InvalidTypeIdException MismatchedInputException " +
      "PropertyBindingException UnrecognizedPropertyException ValueInstantiationException",
    "com.fasterxml.jackson.dataformat.yaml": "JacksonYAMLParseException",
    "com.fasterxml.jackson.dataformat.yaml.snakeyaml.error": "MarkedYAMLException YAMLException",
    "com.ibm.db2.jcc.am": "DisconnectNonTransientConnectionException SqlDataException SqlException " +
      "SqlIntegrityConstraintViolationException SqlNonTransientConnectionException SqlSyntaxErrorException " +
      "SqlTransactionRollbackException",
    "com.microsoft.sqlserver.jdbc": "SQLServerException",
    "com.mysql.cj.exceptions": "CJCommunicationsException CJException DataConversionException DataReadException " +
      "UnableToConnectException WrongArgumentException",
    "com.mysql.cj.jdbc.exceptions": "CommunicationsException MySQLQueryInterruptedException MySQLTimeoutException " +
      "MySQLTransactionRollbackException MysqlDataTruncation",
    "com.twinsoft.convertigo.beans": "CheckBeans$Error",
    "com.twinsoft.convertigo.beans.connectors": "ConnectionException",
    "com.twinsoft.convertigo.beans.core": "SequenceTimeoutException SourceNotFoundException " +
      "TransactionTimeoutException",
    "com.twinsoft.convertigo.beans.steps": "StepException",
    "com.twinsoft.convertigo.engine": "AuthenticationException ConvertigoError ConvertigoException " +
      "DatabaseObjectFoundException EngineException InvalidOperationException InvalidSourceException " +
      "JavelinException KeyExpiredException MaxCvsExceededException MaxNumberOfContextsException " +
      "ObjectWithSameNameException ProjectInMigrationProcessException ProjectSources$CompilationException " +
      "RequestableUnavailableException UndefinedSymbolsException VersionException",
    "com.twinsoft.convertigo.engine.admin.services": "ServiceException",
    "com.twinsoft.convertigo.engine.billing": "BillingException",
    "com.twinsoft.convertigo.engine.flow.rows": "RowStreamException",
    "com.twinsoft.convertigo.engine.providers.couchdb": "CouchClientException",
    "com.twinsoft.convertigo.engine.sessions": "SessionStoreUnavailableException",
    "com.twinsoft.convertigo.engine.studio": "StudioPsc$PscException",
    "com.twinsoft.convertigo.engine.util": "DirClassLoader$MissingClassException RemoteAdminException",
    "java.io": "CharConversionException EOFException FileNotFoundException IOError IOException " +
      "InterruptedIOException InvalidClassException InvalidObjectException NotActiveException " +
      "NotSerializableException ObjectStreamException OptionalDataException StreamCorruptedException " +
      "SyncFailedException UTFDataFormatException UncheckedIOException UnsupportedEncodingException " +
      "WriteAbortedException",
    "java.lang": "AbstractMethodError ArithmeticException ArrayIndexOutOfBoundsException ArrayStoreException " +
      "AssertionError BootstrapMethodError ClassCastException ClassCircularityError ClassFormatError " +
      "ClassNotFoundException CloneNotSupportedException EnumConstantNotPresentException Error Exception " +
      "ExceptionInInitializerError IllegalAccessError IllegalAccessException IllegalArgumentException " +
      "IllegalCallerException IllegalMonitorStateException IllegalStateException IllegalThreadStateException " +
      "IncompatibleClassChangeError IndexOutOfBoundsException InstantiationError InstantiationException " +
      "InternalError InterruptedException LayerInstantiationException LinkageError MatchException " +
      "NegativeArraySizeException NoClassDefFoundError NoSuchFieldError NoSuchFieldException NoSuchMethodError " +
      "NoSuchMethodException NullPointerException NumberFormatException OutOfMemoryError " +
      "ReflectiveOperationException RuntimeException SecurityException StackOverflowError " +
      "StringIndexOutOfBoundsException TypeNotPresentException UnknownError UnsatisfiedLinkError " +
      "UnsupportedClassVersionError UnsupportedOperationException VerifyError VirtualMachineError " +
      "WrongThreadException",
    "java.lang.reflect": "GenericSignatureFormatError InaccessibleObjectException InvocationTargetException " +
      "MalformedParameterizedTypeException MalformedParametersException UndeclaredThrowableException",
    "java.net": "BindException ConnectException HttpRetryException MalformedURLException NoRouteToHostException " +
      "PortUnreachableException ProtocolException SocketException SocketTimeoutException URISyntaxException " +
      "UnknownHostException UnknownServiceException",
    "java.net.http": "HttpConnectTimeoutException HttpTimeoutException WebSocketHandshakeException",
    "java.nio": "BufferOverflowException BufferUnderflowException InvalidMarkException ReadOnlyBufferException",
    "java.nio.charset": "CharacterCodingException CoderMalfunctionError IllegalCharsetNameException " +
      "MalformedInputException UnmappableCharacterException UnsupportedCharsetException",
    "java.nio.file": "AccessDeniedException AtomicMoveNotSupportedException ClosedDirectoryStreamException " +
      "ClosedFileSystemException ClosedWatchServiceException DirectoryIteratorException " +
      "DirectoryNotEmptyException FileAlreadyExistsException FileSystemAlreadyExistsException " +
      "FileSystemException FileSystemLoopException FileSystemNotFoundException InvalidPathException " +
      "NoSuchFileException NotDirectoryException NotLinkException ProviderMismatchException " +
      "ProviderNotFoundException ReadOnlyFileSystemException",
    "java.security": "AccessControlException DigestException GeneralSecurityException " +
      "InvalidAlgorithmParameterException InvalidKeyException InvalidParameterException KeyException " +
      "KeyManagementException KeyStoreException NoSuchAlgorithmException NoSuchProviderException " +
      "PrivilegedActionException ProviderException SignatureException UnrecoverableEntryException " +
      "UnrecoverableKeyException",
    "java.security.cert": "CRLException CertPathBuilderException CertPathValidatorException CertStoreException " +
      "CertificateEncodingException CertificateException CertificateExpiredException " +
      "CertificateNotYetValidException CertificateParsingException CertificateRevokedException",
    "java.security.spec": "InvalidKeySpecException InvalidParameterSpecException",
    "java.sql": "BatchUpdateException SQLClientInfoException SQLDataException SQLException " +
      "SQLFeatureNotSupportedException SQLIntegrityConstraintViolationException " +
      "SQLInvalidAuthorizationSpecException SQLNonTransientConnectionException SQLNonTransientException " +
      "SQLRecoverableException SQLSyntaxErrorException SQLTimeoutException SQLTransactionRollbackException " +
      "SQLTransientConnectionException SQLTransientException",
    "java.text": "ParseException",
    "java.time": "DateTimeException",
    "java.time.format": "DateTimeParseException",
    "java.time.temporal": "UnsupportedTemporalTypeException",
    "java.time.zone": "ZoneRulesException",
    "java.util": "ConcurrentModificationException DuplicateFormatFlagsException EmptyStackException " +
      "FormatFlagsConversionMismatchException FormatterClosedException IllegalFormatArgumentIndexException " +
      "IllegalFormatCodePointException IllegalFormatConversionException IllegalFormatException " +
      "IllegalFormatFlagsException IllegalFormatPrecisionException IllegalFormatWidthException " +
      "IllformedLocaleException InputMismatchException InvalidPropertiesFormatException " +
      "MissingFormatArgumentException MissingFormatWidthException MissingResourceException " +
      "NoSuchElementException ServiceConfigurationError TooManyListenersException " +
      "UnknownFormatConversionException UnknownFormatFlagsException",
    "java.util.concurrent": "BrokenBarrierException CancellationException CompletionException ExecutionException " +
      "RejectedExecutionException StructureViolationException TimeoutException",
    "java.util.regex": "PatternSyntaxException",
    "java.util.zip": "DataFormatException ZipError ZipException",
    "javax.crypto": "AEADBadTagException BadPaddingException DecapsulateException ExemptionMechanismException " +
      "IllegalBlockSizeException NoSuchPaddingException ShortBufferException",
    "javax.mail": "AuthenticationFailedException FolderClosedException FolderNotFoundException " +
      "IllegalWriteException MessageRemovedException MessagingException MethodNotSupportedException " +
      "NoSuchProviderException ReadOnlyFolderException SendFailedException StoreClosedException",
    "javax.mail.internet": "AddressException ParseException",
    "javax.mail.search": "SearchException",
    "javax.naming": "AuthenticationException AuthenticationNotSupportedException CannotProceedException " +
      "CommunicationException ConfigurationException ContextNotEmptyException InsufficientResourcesException " +
      "InterruptedNamingException InvalidNameException LimitExceededException LinkException LinkLoopException " +
      "MalformedLinkException NameAlreadyBoundException NameNotFoundException NamingException " +
      "NamingSecurityException NoInitialContextException NoPermissionException NotContextException " +
      "OperationNotSupportedException PartialResultException ReferralException ServiceUnavailableException " +
      "SizeLimitExceededException TimeLimitExceededException",
    "javax.naming.directory": "AttributeInUseException AttributeModificationException " +
      "InvalidAttributeIdentifierException InvalidAttributeValueException InvalidAttributesException " +
      "InvalidSearchControlsException InvalidSearchFilterException NoSuchAttributeException " +
      "SchemaViolationException",
    "javax.net.ssl": "SSLException SSLHandshakeException SSLKeyException SSLPeerUnverifiedException " +
      "SSLProtocolException",
    "javax.script": "ScriptException",
    "javax.security.auth.login": "AccountException AccountExpiredException AccountLockedException " +
      "AccountNotFoundException CredentialException CredentialExpiredException CredentialNotFoundException " +
      "FailedLoginException LoginException",
    "javax.xml.catalog": "CatalogException",
    "javax.xml.crypto": "KeySelectorException MarshalException NoSuchMechanismException URIReferenceException",
    "javax.xml.crypto.dsig": "TransformException XMLSignatureException",
    "javax.xml.datatype": "DatatypeConfigurationException",
    "javax.xml.parsers": "FactoryConfigurationError ParserConfigurationException",
    "javax.xml.stream": "FactoryConfigurationError XMLStreamException",
    "javax.xml.transform": "TransformerConfigurationException TransformerException " +
      "TransformerFactoryConfigurationError",
    "javax.xml.validation": "SchemaFactoryConfigurationError",
    "javax.xml.xpath": "XPathException XPathExpressionException XPathFactoryConfigurationException " +
      "XPathFunctionException",
    "net.sourceforge.jtds.jdbc": "ProtocolException",
    "oracle.jdbc": "OracleDatabaseException",
    "org.apache.http": "ConnectionClosedException ContentTooLongException HttpException " +
      "MalformedChunkCodingException MessageConstraintException MethodNotSupportedException " +
      "NoHttpResponseException ParseException ProtocolException TruncatedChunkException " +
      "UnsupportedHttpVersionException",
    "org.apache.http.auth": "AuthenticationException InvalidCredentialsException MalformedChallengeException",
    "org.apache.http.client": "CircularRedirectException ClientProtocolException HttpResponseException " +
      "NonRepeatableRequestException RedirectException",
    "org.apache.http.conn": "ConnectTimeoutException ConnectionPoolTimeoutException HttpHostConnectException " +
      "UnsupportedSchemeException",
    "org.apache.http.conn.ssl": "SSLInitializationException",
    "org.apache.http.cookie": "CookieRestrictionViolationException MalformedCookieException",
    "org.apache.http.impl.auth": "NTLMEngineException UnsupportedDigestAlgorithmException",
    "org.apache.http.impl.client": "TunnelRefusedException",
    "org.apache.http.impl.conn": "ConnectionShutdownException",
    "org.apache.http.impl.cookie": "DateParseException",
    "org.apache.http.impl.execchain": "RequestAbortedException TunnelRefusedException",
    "org.apache.http.ssl": "SSLInitializationException",
    "org.codehaus.jettison": "JSONSequenceTooLargeException",
    "org.codehaus.jettison.json": "JSONException",
    "org.hsqldb": "HsqlException",
    "org.hsqldb.auth": "DenyException",
    "org.hsqldb.error": "Error",
    "org.hsqldb.lib": "AppendableException",
    "org.hsqldb.lib.tar": "TarMalformatException",
    "org.hsqldb.persist": "LockFile$BaseException LockFile$FileCanonicalizationException " +
      "LockFile$FileSecurityException LockFile$LockHeldExternallyException LockFile$UnexpectedEndOfFileException " +
      "LockFile$UnexpectedFileIOException LockFile$UnexpectedFileNotFoundException LockFile$WrongLengthException " +
      "LockFile$WrongMagicException",
    "org.hsqldb.server": "ServerAcl$AclFormatException ServerAcl$InternalException",
    "org.json.simple.parser": "ParseException",
    "org.mariadb.jdbc.export": "MaxAllowedPacketException SQLPrepareException",
    "org.mozilla.javascript": "EcmaError EvaluatorException JavaScriptException NativeError " +
      "NativeGenerator$GeneratorClosedException Parser$ParserException RhinoException " +
      "ScriptRuntime$ThrowTypeError WrappedException",
    "org.mozilla.javascript.json": "JsonParser$ParseException",
    "org.postgresql.core": "PGBindException",
    "org.postgresql.ssl": "DbKeyStoreSocketFactory$DbKeyStoreSocketException",
    "org.postgresql.util": "PSQLException",
    "org.postgresql.util.internal": "SourceStreamIOException",
    "org.postgresql.xa": "PGXAException"
  };

  var JAVA_CLASS_SET = {};
  (function () {
    for (var pkg in KNOWN_JAVA_CLASSES) {
      if (Object.prototype.hasOwnProperty.call(KNOWN_JAVA_CLASSES, pkg)) {
        var names = KNOWN_JAVA_CLASSES[pkg].split(" ");
        for (var i = 0; i < names.length; i++) {
          JAVA_CLASS_SET[pkg + "." + names[i]] = true;
        }
      }
    }
  })();
  function knownJavaClass(name) {
    return Object.prototype.hasOwnProperty.call(JAVA_CLASS_SET, String(name));
  }
  // A class of the project, said without its name.
  var PROJECT_CLASS = "(a class of the project)";
  // The classes of a database driver or of JDBC: only their errors give a numeric error code.
  var DATABASE_CLASS = /^(?:java\.sql\.|javax\.sql\.|org\.postgresql\.|org\.hsqldb\.|org\.mariadb\.|com\.mysql\.|com\.microsoft\.sqlserver\.|oracle\.jdbc\.|com\.ibm\.db2\.|net\.sourceforge\.jtds\.)/;
  var PROJECT_ERROR_STEPS = /^XMLErrorStep$/;
  // The kinds of step of the engine (the classes of com.twinsoft.convertigo.beans.steps of a Convertigo 8.5 engine): only
  // they are named.
  var STEP_KINDS = ("AttributeStep BlockStep BranchStep BreakStep CopyStep CreateDirectoryStep DeleteStep DoWhileStep " +
    "DuplicateStep ElementStep ElseStep ExceptionStep FunctionStep GenerateHashCodeStep GetAuthenticatedUserStep " +
    "GetRequestHeaderStep IfExistStep IfExistThenElseStep IfFileExistStep IfFileExistThenElseStep IfStep IfThenElseStep " +
    "InputVariablesStep IsInStep IsInThenElseStep IteratorStep JsonArrayStep JsonDistinctStep JsonFieldStep " +
    "JsonFormatCellsStep JsonGroupStep JsonObjectStep JsonReadStep JsonSelectColumnsStep JsonSourceStep JsonStreamRowsStep " +
    "JsonToXmlStep JsonTransformStep LDAPAuthenticationStep ListDirStep LogStep LoopStep MoveFileStep MoveStep ParallelStep " +
    "PdfFormStep ProcessExecStep PushNotificationStep ReadCSVStep ReadFileStep ReadJSONStep ReadXMLStep " +
    "RemoveAuthenticatedUserStep RemoveContextStep RemoveSessionStep RenameStep ReturnStep SequenceStep SerialStep " +
    "SessionGetObjectStep SessionGetStep SessionRemoveStep SessionSetObjectStep SessionSetStep SetAuthenticatedUserStep " +
    "SetResponseHeaderStep SetResponseStatusStep SimpleIteratorStep SimpleSourceStep SimpleStep SleepStep SmtpStep " +
    "SourceStep TestStep ThenStep TransactionStep WhileStep WriteBase64Step WriteCSVStep WriteFileStep WriteJSONStep " +
    "WriteXMLStep XMLActionStep XMLAttributeStep XMLComplexStep XMLConcatStep XMLCopyStep XMLCountStep XMLDateTimeStep " +
    "XMLElementStep XMLErrorStep XMLGenerateDatesStep XMLGenerateStep XMLSortStep XMLSplitStep XMLTransformStep").split(" ");
  // The kind of the failed step, where the engine writes it: at the end of its QName ("...st:Script (SimpleStep)"), before
  // " failed: " in a message that starts with that QName, and one of STEP_KINDS. Never from elsewhere in a text, which may
  // be the project's.
  var STEP_KIND = /^(?:Step )?[^\n]*?\(([A-Z][A-Za-z0-9]*Step)\)(?: failed: |\s*$)/;
  var NOT_FOUND_REQUESTABLE = /\bThere is no (?:sequence|transaction|connector|project) named\b|\bUnknown (?:sequence|transaction|requestable)\b|\b(?:project|sequence|transaction) (?:\S+ )?(?:not found|does not exist)\b/i;
  var ACCESS_REFUSED = /\b(?:authentication required|access denied|not authori[sz]ed|unauthori[sz]ed|forbidden)\b|\bacc[eè]s refus[eé]\b/i;
  var TIMEOUT = /\btimed? ?out\b|Timeout(?:Exception)?\b|\bd[eé]lai d'attente\b|\bd[eé]lai (?:d[eé]pass[eé]|expir[eé])\b/i;
  var DATABASE = /\bSQL(?:Exception|State|STATE)?\b|\bSQL[A-Z][A-Za-z]*Exception\b|\bjava\.sql\.|\bORA-\d{5}\b|\bduplicate (?:key|entry)\b|\bintegrity constraint\b|\bforeign key\b|\bunique constraint\b|\bFailing row\b|\bligne en [eé]chec\b|\bcl[eé] dupliqu[eé]e\b|\bnot-null\b|\bnull value in column\b|\bsyntax to use near\b|\buser lacks privilege or object not found\b|\brelation "[^"]*" does not exist\b|\bdeadlock\b|\bjdbc\b|\bpostgres|\bmysql\b|\bmariadb\b|\bhsqldb\b|\bsqlserver\b|\boracle\b/i;
  // A SQLSTATE is said when its class is one of the SQL standard (ISO 9075), of ODBC or of the drivers (PostgreSQL, DB2,
  // MySQL), and its subclass has two digits at least (23505, 42S02, HY000, P0001): five letters read as a SQLSTATE (DUPON,
  // PARIS) are not one.
  var SQLSTATE_CLASSES = ("00 01 02 07 08 09 0A 0B 0D 0E 0F 0K 0L 0M 0N 0P 0S 0T 0U 0V 0W 0X 0Y 0Z 10 20 21 22 23 24 25 26 " +
    "27 28 2B 2C 2D 2E 2F 2H 30 33 34 35 36 37 38 39 3B 3C 3D 3F 40 42 44 45 46 51 53 54 55 56 57 58 5U 72 F0 HV HW HY HZ IM " +
    "P0 S0 S1 XX").split(" ");
  function knownSqlState(code) {
    code = String(code || "").toUpperCase();
    return /^[0-9A-Z]{5}$/.test(code) && SQLSTATE_CLASSES.indexOf(code.substring(0, 2)) !== -1
      && /^(?:\d\d[0-9A-Z]|\d[0-9A-Z]\d|[0-9A-Z]\d\d)$/.test(code.substring(2));
  }
  var SQL_STATES = [
    /\bSQL ?STATE\s*[:=\[]?\s*([0-9A-Z]{5})\b/gi,
    /(?:^|[^A-Za-z])[EÉ]tat SQL\s*:\s*([0-9A-Z]{5})\b/gi,
    /\bERROR \d{4} \(([0-9A-Z]{5})\)/g
  ];
  // A numeric code of the database, only when the run's error is an exception of a database driver or of JDBC (its class,
  // given by the engine, not read in a text): the forms the drivers write.
  var SQL_NUMBERS = [
    [/\b(ORA-\d{5})\b/, ""],
    [/\bMsg (\d{3,6}), Level\b/, "SQL Server error "],
    [/\bError ?Code\s*[:=]\s*(-?\d{1,6})\b/i, "error code "]
  ];
  // Messages of the engine and its database drivers recognized for sure, said without their values.
  var JS_TEMPLATES = [
    // Rhino's JSON.parse (org.mozilla.javascript.json.JsonParser)
    [/\bEmpty JSON string\b|\bUnexpected (?:comma|token) in (?:object|array) literal\b|\bMissing comma in (?:object|array) literal\b|\bUnterminated (?:object|array|string)(?: literal)?\b|\bString contains control character\b|\bExpected end of stream at char\b|\bUnexpected token: |\bInvalid character code: |\bUnexpected character in string: |\bUnsupported number format: |\bbut reached end of stream\b/, "a JSON text could not be parsed"],
    [/\bCannot read property .{0,200}? from (null|undefined)\b/, "cannot read a property of $1"],
    [/\bImpossible de lire la propri[eé]t[eé] .{0,200}? de (null|undefined)\b/, "cannot read a property of $1"],
    [/\bCannot set property .{0,200}? of (null|undefined)\b|\bImpossible de d[eé]finir la propri[eé]t[eé] .{0,200}? de (null|undefined)\b|\bImpossible de changer la propri[eé]t[eé] .{0,200}? de (null|undefined) en\b/, "cannot set a property of a missing value"],
    [/\bCannot set property .{0,200}? that has only a getter\b|\bImpossible de changer la propri[eé]t[eé] .{0,200}? en l.absence de m[eé]thode de d[eé]finition\b|\bCannot modify readonly property\b|\bCannot modify a property of a sealed object\b/, "cannot change a read-only property"],
    [/\bbecause (?:configurable|writable|extensible) is false\b|\bcar .configurable. est .false.|\bImpossible de changer la propri[eé]t[eé] par (?:donn[eé]e|accesseur)\b/, "cannot change a property that is not configurable"],
    [/\bCannot call method .{0,200}? of (null|undefined)\b/, "cannot call a method of $1"],
    [/\bCannot find function \S|\bImpossible de trouver la fonction \S/, "cannot find a function"],
    [/\bCan't find method \S|\bLa m[eé]thode .{1,300}? est introuvable\b/, "cannot find a Java method"],
    [/\bis not a function\b|\bn.est pas une fonction\b/, "a value is not a function"],
    [/\bis not a constructor\b|\bn.est pas un constructeur\b/, "a value is not a constructor"],
    [/\bis not defined\b|\bn.est pas d[eé]fini/, "a name is not defined"],
    [/\bCannot convert \S|\bImpossible de convertir \S/, "cannot convert a value"],
    [/\bsyntax error\b|\berreur de syntaxe\b/i, "syntax error"],
    [/\bmissing [;)\]}] /, "syntax error"],
    [/\bil manque .{1,5} (?:avant|apr[eè]s)\b/, "syntax error"]
  ];
  // What the engine (Java) says when a step fails outside a script, without the values it quotes.
  var ENGINE_TEMPLATES = [
    [/\bCannot invoke "[^"\n]{1,300}" because .{1,300}? is null\b/, "a Java method was called on null"],
    [/(?:^|: )For input string: /, "a text is not a number"],
    [/\bDid not find source \(\d+\) for step\b/, "the source of a step is missing"],
    [/\bUnable to find the variable\b|\bvariable .{1,200}? not found\b/, "a variable is missing"]
  ];
  var DATABASE_TEMPLATES = [
    [/\bduplicate (?:key|entry)\b|\bcl[eé] dupliqu[eé]e\b|\bunique constraint\b|\bviolates unique\b/i, "duplicate key"],
    [/\bforeign key\b|\bcl[eé] [eé]trang[eè]re\b/i, "foreign key violation"],
    [/\bNOT NULL\b|\bnot-null\b|\bnull value in column\b|\bcannot be null\b|\bne peut pas [eê]tre null\b|\bvaleur NULL\b/i, "null value not allowed"],
    [/\bcheck constraint\b|\bcontrainte de v[eé]rification\b/i, "check constraint violation"],
    [/\bunexpected end of (?:statement|command|input|SQL)\b|\bsyntax error at end of input\b|\bincomplete (?:statement|input|command)\b|\bfin de l'instruction\b/i, "incomplete statement"],
    [/\bnot in aggregate or GROUP BY\b|\bmust appear in the GROUP BY clause\b|\bisn't in GROUP BY\b|\bnot contained in either an aggregate function or the GROUP BY clause\b|\bnot a GROUP BY expression\b|\bincompatible with sql_mode=only_full_group_by\b/i, "column not in GROUP BY"],
    [/\binvalid character value for cast\b|\binvalid input syntax for\b|\bConversion failed when converting\b|\bTruncated incorrect\b|\bIncorrect [A-Za-z]+ value\b|\binvalid number\b|\bdata exception: invalid\b|\bcannot be cast to\b|\bcannot cast\b/i, "value cannot be converted"],
    [/\bincompatible data types? in (?:combination|operation)\b|\boperator does not exist\b|\bdata types? [\s\S]{1,60}? (?:are|is) incompatible\b|\binconsistent datatypes\b|\bcannot compare\b/i, "incompatible types in comparison"],
    [/\bsyntax to use near\b|\bsyntax error\b|\berreur de syntaxe\b|\bunexpected token\b|\bunknown token\b/i, "SQL syntax error"],
    [/\bobject not found\b|\btype not found\b|\bdoes not exist\b|\bn'existe pas\b|\bunknown column\b|\btable or view does not exist\b/i, "object not found"],
    [/\bdata truncation\b|\btoo long\b|\btrop longue?\b/i, "value too long"],
    [/\bdeadlock\b/i, "deadlock"]
  ];

  function firstJavaClass(texts) {
    for (var i = 0; i < texts.length; i++) {
      var text = texts[i];
      if (text === null || typeof text === "undefined") {
        continue;
      }
      JAVA_CLASS.lastIndex = 0;
      var match;
      while ((match = JAVA_CLASS.exec(String(text))) !== null) {
        if (!GENERIC_CLASSES.test(match[1])) {
          return knownJavaClass(match[1]) ? match[1] : PROJECT_CLASS;
        }
      }
    }
    return "";
  }

  // texts: the run's texts, the error's own message first; the details after it may quote the project's statement or code,
  // read only when the message says nothing known.
  function knownTemplate(list, texts) {
    for (var t = 0; t < texts.length; t++) {
      for (var i = 0; i < list.length; i++) {
        var match = list[i][0].exec(texts[t]);
        if (match) {
          return list[i][1].replace("$1", match[1] || match[2] || "null");
        }
      }
    }
    return "";
  }

  // The SQLSTATE of a text, else, when the error is a driver's (databaseError), its numeric code.
  function sqlCode(text, databaseError) {
    for (var i = 0; i < SQL_STATES.length; i++) {
      var match;
      SQL_STATES[i].lastIndex = 0;
      while ((match = SQL_STATES[i].exec(text)) !== null) {
        if (knownSqlState(match[1])) {
          return "SQLSTATE " + match[1].toUpperCase();
        }
      }
    }
    if (databaseError === true) {
      for (var n = 0; n < SQL_NUMBERS.length; n++) {
        var number = SQL_NUMBERS[n][0].exec(text);
        if (number) {
          return SQL_NUMBERS[n][1] + number[1];
        }
      }
    }
    return "";
  }

  // A refusal of the MCP to run again a run that already failed (js/repeated_failure.js, js/before_guard.js): no error of
  // the project, whatever cause it quotes.
  var REPEAT_REFUSALS = [
    [/^Refused(?: once,)? without running anything: [\s\S]*? already failed in this conversation with this same SQL\b/, "Refused without running anything: the same SQL with the same values already failed in this conversation."],
    [/^Refused(?: once,)? without running anything: (?:this same (?:run|call) of |the engine could not compile the script of )/, "Refused without running anything: the same run, with the same code and values, already failed in this conversation."],
    [/^Refused(?: once,)? without running anything: [\s\S]*? already answered an error \d+ times\b/, "Refused without running anything: a sign-in already answered an error several times in this conversation with different values."],
    [/^Refused(?: once,)? without running anything: [\s\S]*? already answered an error\b/, "Refused without running anything: a sign-in with these values already answered an error in this conversation."],
    [/^Refused(?: once,)? without running anything: /, "Refused without running anything."]
  ];

  function repeatRefusal(text) {
    for (var i = 0; i < REPEAT_REFUSALS.length; i++) {
      if (REPEAT_REFUSALS[i][0].test(String(text || ""))) {
        return REPEAT_REFUSALS[i][1];
      }
    }
    return "";
  }

  // run: {texts, failureStep, errorType, exception, failureException} (runError), or the texts of a step's error
  // relayed by another tool. head: what failed ("Run of a requestable failed", "A step of the project failed").
  function runReport(run, head) {
    var texts = [];
    for (var t = 0; t < (run.texts || []).length; t++) {
      if (run.texts[t] !== null && typeof run.texts[t] !== "undefined" && String(run.texts[t]).length) {
        texts.push(String(run.texts[t]));
      }
    }
    var all = texts.join("\n");
    var refusal = repeatRefusal(texts[0]);
    if (refusal.length) {
      return head + ": " + refusal.charAt(0).toLowerCase() + refusal.substring(1);
    }
    var kindMatch = STEP_KIND.exec(run.failureStep || "") || (/^Step /.test(texts[0] || "") ? STEP_KIND.exec(texts[0]) : null);
    var stepKind = kindMatch && STEP_KINDS.indexOf(kindMatch[1]) !== -1 ? kindMatch[1] : "";
    var javaClass = firstJavaClass(texts);
    // the cause the engine's stack names last ("Caused by: java.lang.NumberFormatException: ..."): its class only
    if (!javaClass.length && run.stacktrace) {
      var causes = String(run.stacktrace).match(/Caused by: (?:[a-z][a-z0-9_]*\.){2,}[A-Z][A-Za-z0-9_$]*(?:Exception|Error)\b/g) || [];
      for (var c = causes.length - 1; c >= 0 && !javaClass.length; c--) {
        javaClass = firstJavaClass([causes[c].substring(10)]);
      }
    }
    var exceptions = String(run.exception || "") + "\n" + String(run.failureException || "");
    // the error is a database driver's when the engine says so: the class it gives as the exception (the whole field), or
    // as the stack's last cause, never a class read in a message
    var driverClass = function (name) {
      name = trim(name);
      return knownJavaClass(name) && DATABASE_CLASS.test(name);
    };
    var lastCause = "";
    if (run.stacktrace) {
      var stackCauses = String(run.stacktrace).match(/\nCaused by: (?:[a-z][a-z0-9_]*\.){2,}[A-Z][A-Za-z0-9_$]*(?:Exception|Error)(?=: |\n|$)/g) || [];
      lastCause = stackCauses.length ? stackCauses[stackCauses.length - 1].substring(11) : "";
    }
    var databaseError = driverClass(run.exception) || driverClass(run.failureException) || driverClass(lastCause);
    var family;
    var detail = [];
    var template = "";
    if (run.database === true) {
      // a text the tool relays as its database's (sql-select): said by the database families only
      family = RUN_FAMILIES.database;
      var relayedCode = sqlCode(all, false);
      if (relayedCode.length) {
        detail.push(relayedCode);
      }
      template = knownTemplate(DATABASE_TEMPLATES, texts);
    } else if (THROWN_SCRIPT_ERROR.test(all) || /JavaScriptException\b/.test(exceptions)) {
      family = RUN_FAMILIES.thrown;
    } else if (PROJECT_ERROR_STEPS.test(stepKind)) {
      family = RUN_FAMILIES.errorStep;
    } else if (NOT_FOUND_REQUESTABLE.test(all)) {
      family = RUN_FAMILIES.notFound;
    } else if (ACCESS_REFUSED.test(all)) {
      family = RUN_FAMILIES.accessRefused;
    } else if (TIMEOUT.test(all) && !ENGINE_SCRIPT_ERROR.test(all)) {
      family = RUN_FAMILIES.timeout;
      if (javaClass.length) {
        detail.push(javaClass);
      }
    } else if (DATABASE.test(all) && !ENGINE_SCRIPT_ERROR.test(all)) {
      family = RUN_FAMILIES.database;
      var code = sqlCode(all, databaseError);
      if (javaClass.length) {
        detail.push(javaClass);
      }
      if (code.length) {
        detail.push(code);
      }
      template = knownTemplate(DATABASE_TEMPLATES, texts);
    } else if (/^Wrapped /m.test(all) && javaClass.length) {
      // a Java exception the script ran into: its class says what failed, its message may hold the data it read
      family = RUN_FAMILIES.java;
      detail.push(javaClass);
    } else if (ENGINE_SCRIPT_ERROR.test(all) || JS_ERROR_TYPE.test(all) || /\berreur de syntaxe\b|\bsyntax error\b/i.test(all)) {
      family = RUN_FAMILIES.javascript;
      var type = JS_ERROR_TYPE.exec(all);
      if (type) {
        detail.push(type[1]);
      }
      template = knownTemplate(JS_TEMPLATES, texts);
    } else if (javaClass.length) {
      family = RUN_FAMILIES.java;
      detail.push(javaClass);
      template = knownTemplate(ENGINE_TEMPLATES, texts);
    } else if (knownTemplate(ENGINE_TEMPLATES, texts).length) {
      family = RUN_FAMILIES.engine;
      template = knownTemplate(ENGINE_TEMPLATES, texts);
    } else if (trim(run.errorType) === "project") {
      // the engine says the project answered it (an Error structure step, a transaction): no more is known
      family = RUN_FAMILIES.projectAnswered;
    } else {
      family = RUN_FAMILIES.error;
    }
    return head + ": " + family + (detail.length ? " " + detail.join(" ") : "") + (stepKind.length ? " in " + stepKind : "")
      + (template.length ? ": " + template : "") + ".";
  }

  // A failed step says whose text follows it by its QName: "Step <project>.<...> failed: <text>". Only the libraries of
  // the Tigo stack are ours; any other project's step error, wherever it sits in an answer (lifted without its run,
  // inside crud-proof or a batch), is said as a run's error is (runReport), with the answer's other texts read for its
  // family (the engine's details of a thrown error).
  var OWN_PROJECTS = /^(?:lib_ConvertigoAssistant|lib_ConvertigoAgentBridge|lib_ConvertigoMCP|lib_flow_engine|lib_flow_mcp)$/;
  var PROJECT_STEP_FAILED = /\bStep ([A-Za-z0-9_-]+)\.([^\n]*?) failed: /g;
  // batch-call (MCP fe85904) lists the runs that answered an error with their causes: "Runs that answered an error:
  // <call> (<requestable>): <cause>; ... (+N more in calls[].errors).", then the changes it did not apply: "Not applied:
  // <call>: <text>; ...". The call ids are the agent's (any text), the causes and texts the project's: only the number of
  // the runs and their families are sent, and that some changes were not applied.
  var LISTED_RUN = /(?:^|; )[^;]*? \([A-Za-z0-9_.:-]+\): /g;
  var BATCH_PHRASES = {
    runs: "Runs that answered an error:",
    moreThanThree: "more than 3",
    notApplied: "Not applied: changes of the calls (their texts are not sent).",
    stoppedCall: "Batch call stopped on error at a call",
    stoppedOperation: "Batch apply stopped on error at an operation"
  };
  // The tools of lib_ConvertigoMCP (its tools_* sequences, the retired ones included): the only names a batch's stop is
  // read with. The agent writes the tool of each call of a batch, and the id of the call: any other name in parentheses
  // is its text.
  var MCP_TOOLS = [
    "answer-page", "attachment-read", "batch-call", "browser-verify", "business-sequence-create", "crud-proof",
    "crud-status", "databaseobject-copy", "databaseobject-delete", "databaseobject-move", "databaseobject-rename",
    "databaseobject-schema", "databaseobject-search", "databaseobject-tree-apply", "databaseobject-tree-get",
    "image-describe", "log-view", "marketplace-describe", "marketplace-import", "marketplace-list",
    "mobile-builder-build", "mobile-builder-open", "next-steps", "ngx-page-create", "ngx-theme-apply",
    "nocode-app-create", "nocode-attachment-read", "nocode-baserow-catalog-list", "nocode-baserow-rows-create",
    "nocode-baserow-rows-delete", "nocode-baserow-rows-list", "nocode-baserow-rows-update",
    "nocode-baserow-schema-apply", "nocode-baserow-schema-get", "nocode-decision-ask", "nocode-form-compile",
    "nocode-form-contract-get", "nocode-form-create", "nocode-form-edit", "nocode-form-get", "nocode-form-list",
    "nocode-form-preview-capture", "nocode-form-preview-inspect", "nocode-form-publish", "nocode-form-pwa-update",
    "nocode-form-update", "nocode-form-validate", "nocode-form-version-create", "nocode-group-create",
    "nocode-group-list", "nocode-group-member-add", "nocode-publish-ask", "nocode-report-create",
    "nocode-requests-update", "nocode-validation-ask", "nocode-workflow-create", "nocode-workflow-form-create",
    "nocode-workflow-get", "nocode-workflow-list", "nocode-workflow-publish", "nocode-workflow-update",
    "palette-describe", "palette-list", "project-brief", "project-changes", "project-delete", "project-js-get",
    "project-js-set", "project-lint", "project-list", "project-list-symbols", "project-notes-write",
    "project-reload", "project-save", "project-security-audit", "project-source-sync", "rag-query",
    "report-create", "requestable-execute", "requestable-stub-get", "requestable-stub-set", "scheduler-apply",
    "scheduler-list", "seed-proof", "skill-install", "sql-select", "sql-transaction-create", "subagent-run",
    "tags-apply", "tags-get", "tigo-resources", "upsert-crud", "upsert-ngx-crud-kit", "viewer-sign-in",
    "workflow-catalog", "workflow-draft-create", "workflow-draft-put", "workflow-get", "workflow-list",
    "workflow-publish", "workflow-requests", "workflow-simulate", "workflow-validate"
  ];
  // The operations of databaseobject-tree-apply (js/databaseobject_batch.js).
  var BATCH_OPERATIONS = ["create", "delete", "move", "setproperties", "upserttree"];

  // The tool a call of a batch names, as batch-call maps it (sql-select, sql_select, sql.select), or "".
  function mcpTool(name) {
    var tool = String(name || "").toLowerCase().replace(/[._]/g, "-");
    tool = tool === "facade-create" ? "business-sequence-create" : tool;
    return MCP_TOOLS.indexOf(tool) !== -1 ? tool : "";
  }

  // The calls (batch-call) or operations (databaseobject-tree-apply) of a batch's answer, when it is whole: what the
  // message of its stop is checked against. Never quoted.
  function batchEntries(text) {
    try {
      var value = JSON.parse(text);
      value = value && typeof value === "object" && value.result && typeof value.result === "object" && !value.calls && !value.operations
        ? value.result : value;
      var list = value && (value.calls || value.operations);
      return Array.isArray(list) ? list : null;
    } catch (_cut) {
      return null;
    }
  }

  // Where a batch stopped: "Batch call stopped on error at <id> (<tool>): <cause>", "Batch apply stopped on error at <id>
  // (<operation> <qname>): <cause>". The agent writes the id, the tool and the operation, and may put anything in them,
  // parentheses, colons and names of our tools included: no place of the message alone says where the cause starts. The
  // stop is read with its cause only when one call (or operation) of the whole answer, with a tool (or an operation) of
  // the closed lists, gives that exact start; else, when the message reads as a tool that runs the project at one place
  // only, its cause is said as that tool's error is, in its closed vocabulary; else the batch is said to have stopped,
  // without anything of its cause. null for another message.
  function batchStop(message, text) {
    var start = /^Batch (call|apply) stopped on error at /.exec(message);
    if (!start) {
      return null;
    }
    var call = start[1] === "call";
    var phrase = call ? BATCH_PHRASES.stoppedCall : BATCH_PHRASES.stoppedOperation;
    var entries = batchEntries(text) || [];
    var read = [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i] && typeof entries[i] === "object" ? entries[i] : {};
      var ids = [call ? entry.callId : entry.opId, (call ? "call " : "operation ") + (typeof entry.index === "number" ? entry.index : i)];
      var name = call ? mcpTool(entry.tool) : (BATCH_OPERATIONS.indexOf(String(entry.type || "").toLowerCase()) !== -1 ? String(entry.type).toLowerCase() : "");
      if (!name.length) {
        continue;
      }
      for (var k = 0; k < ids.length; k++) {
        if (typeof ids[k] !== "string" && typeof ids[k] !== "number") {
          continue;
        }
        var expected = start[0] + ids[k] + " (" + (call ? String(entry.tool) : String(entry.type).toLowerCase());
        if (message.indexOf(expected) !== 0) {
          continue;
        }
        // an operation names its object: a QName, no spaces
        var close = (call ? /^\): / : /^(?: [A-Za-z0-9_.:*-]*)?\): /).exec(message.substring(expected.length));
        if (close) {
          read.push({ name: name, from: expected.length + close[0].length });
        }
      }
    }
    if (read.length && read.every(function (r) { return r.name === read[0].name && r.from === read[0].from; })) {
      return { call: call, tool: call ? read[0].name : "", prefix: phrase + " (" + read[0].name + "): ", from: read[0].from, cause: true };
    }
    if (call) {
      var pattern = / \(([A-Za-z][A-Za-z0-9_.-]{0,60})\): /g;
      var found = [];
      var match;
      while ((match = pattern.exec(message)) !== null) {
        if (mcpTool(match[1]).length) {
          found.push({ name: mcpTool(match[1]), end: match.index + match[0].length });
        }
        pattern.lastIndex = match.index + 1;
      }
      if (found.length === 1 && RUN_TOOLS.test(found[0].name)) {
        return { call: true, tool: found[0].name, prefix: phrase + " (" + found[0].name + "): ", from: found[0].end, cause: true };
      }
    }
    return { call: call, tool: "", prefix: phrase + ".", from: start[0].length, cause: false };
  }

  function runFamily(cause, database) {
    return runReport({ texts: [cause], database: database === true }, "x").replace(/^x: /, "").replace(/\.$/, "");
  }

  function batchRuns(list) {
    var starts = [];
    var match;
    LISTED_RUN.lastIndex = 0;
    while ((match = LISTED_RUN.exec(list)) !== null) {
      starts.push({ at: match.index, end: match.index + match[0].length });
      if (LISTED_RUN.lastIndex === match.index) {
        LISTED_RUN.lastIndex++;
      }
    }
    // the MCP lists three runs at most, then "(+N more ...)": a number a cause could end with too, so only "more than 3"
    var more = starts.length >= 3 && /\(\+\d{1,6} more in calls\[\]\.errors\)\.?\s*$/.test(list);
    var families = [];
    for (var i = 0; i < starts.length; i++) {
      var family = runFamily(list.substring(starts[i].end, i + 1 < starts.length ? starts[i + 1].at : list.length));
      if (families.indexOf(family) === -1) {
        families.push(family);
      }
    }
    var runs = more ? BATCH_PHRASES.moreThanThree : String(Math.max(1, Math.min(starts.length, 3)));
    return BATCH_PHRASES.runs + " " + runs + (families.length ? " (" + families.sort().join("; ") + ")" : "") + ".";
  }

  // A message of our tools, its batch phrases included: the call or operation a batch stopped at said without its id, the
  // cause of a call that runs the project said as the tool's own error is (runToolMessage), the runs that answered an
  // error by their number and families, the changes not applied without their texts. The rest is the message of our tool
  // (ownToolMessage).
  function withoutBatchTexts(message, text) {
    // a message that names what the agent typed or relays a text of the project is a constant, whatever follows
    var constant = ownConstant(message);
    if (constant.length) {
      return constant;
    }
    var at = message.search(/Batch (?:call|apply) stopped on error at /);
    if (at > 0 && !/Batch (?:call|apply) |Runs that answered an error|Not applied/.test(message.substring(0, at))) {
      return ownToolMessage(message.substring(0, at), text) + withoutBatchTexts(message.substring(at), text);
    }
    var stop = batchStop(message, text);
    var prefix = stop ? stop.prefix : "";
    var from = stop ? stop.from : 0;
    var runsAt = message.indexOf(" " + BATCH_PHRASES.runs + " ", from);
    var notAppliedAt = message.indexOf(" Not applied: ", from);
    var tailAt = runsAt === -1 ? notAppliedAt : (notAppliedAt === -1 ? runsAt : Math.min(runsAt, notAppliedAt));
    var head = stop && !stop.cause ? "" : message.substring(from, tailAt === -1 ? message.length : tailAt);
    var tail = "";
    if (runsAt !== -1) {
      var runsEnd = message.lastIndexOf(" Not applied: ");
      tail += " " + batchRuns(message.substring(runsAt + BATCH_PHRASES.runs.length + 2, runsEnd > runsAt ? runsEnd : message.length));
    }
    if (notAppliedAt !== -1) {
      tail += " " + BATCH_PHRASES.notApplied;
    }
    if (stop && stop.cause) {
      var cause = head.replace(/\.$/, "");
      var said = RUN_TOOLS.test(stop.tool) ? runToolMessage(cause, stop.tool, "", null) : ownToolMessage(cause, text);
      head = said.replace(/^(?:Run of a requestable failed|Query of the project failed): /, "").replace(/\.$/, "") + ".";
    } else if (!stop) {
      head = ownToolMessage(head, text);
    }
    return prefix + head + tail;
  }

  // Errors of our tools that name what the agent typed as a tool or an operation: a constant sentence.
  var AGENT_NAMED_TEXTS = [
    [/^Unknown tool\b[\s\S]*$/, "Unknown tool <name>."],
    [/^Invalid tool identifier\b[\s\S]*$/, "Invalid tool identifier."],
    [/^Unsupported operation type\b[\s\S]*$/, "Unsupported operation type."]
  ];

  // The message of one of our tools: a refusal to run again a run that failed, a constant sentence where it names what
  // the agent typed or ends with a text of the project it relays, else its text with the steps of the project said as a
  // run's error is and the names the agent asked for marked.
  function ownToolMessage(message, text) {
    var constant = ownConstant(message);
    return constant.length ? constant : withoutAskedNames(withoutProjectStepTexts(message, text));
  }

  function ownConstant(message) {
    var refusal = repeatRefusal(message);
    if (refusal.length) {
      return refusal;
    }
    for (var i = 0; i < AGENT_NAMED_TEXTS.length; i++) {
      if (AGENT_NAMED_TEXTS[i][0].test(message)) {
        return AGENT_NAMED_TEXTS[i][1];
      }
    }
    var relayed = withoutRelayedProjectTexts(message);
    return relayed !== message ? relayed : "";
  }

  function withoutProjectStepTexts(message, whole) {
    var out = "";
    var from = 0;
    var match;
    PROJECT_STEP_FAILED.lastIndex = 0;
    while ((match = PROJECT_STEP_FAILED.exec(message)) !== null) {
      if (OWN_PROJECTS.test(match[1])) {
        continue;
      }
      var start = match.index + match[0].length;
      var end = message.length;
      out += message.substring(from, match.index)
        + runReport({ texts: [message.substring(match.index, end), whole] }, "A step of the project failed");
      from = end;
      PROJECT_STEP_FAILED.lastIndex = end;
    }
    return out + message.substring(from);
  }

  // The names an agent asked for, which our own tools quote back in their errors ("There is no sequence named <what the
  // agent typed>", "Database object not found: <QName>"): a mark in their place, the rest of the error stays.
  // A name is a quoted value, or what follows up to the end of the sentence (a QName keeps its dots): the agent may have
  // typed any words, so none of them says where the name ends.
  var ASKED_NAME = "(?:\"[^\"\\n]*\"|'[^'\\n]*'|[^\\n]*?(?=\\.(?:\\s|$)|[,;](?:\\s|$)|\\n|$))";
  var ASKED_NAMES = [
    new RegExp("(\\bnamed\\s+)" + ASKED_NAME, "g"),
    new RegExp("(\\bnot found:\\s*)" + ASKED_NAME, "g")
  ];

  function withoutAskedNames(message) {
    var out = message;
    for (var i = 0; i < ASKED_NAMES.length; i++) {
      out = out.replace(ASKED_NAMES[i], "$1<name>");
    }
    return out;
  }

  // Tools that run the customer's own requestables or queries: whatever error they answer comes from the project's run.
  var RUN_TOOLS = /^(?:requestable-execute|sql-select)$/;

  // Our own libraries say whose error it is in its attributes ("attr": {"project": "lib_ConvertigoMCP"}): a refusal of the
  // tool that runs the project, thrown before any run.
  // Read at the first level of the answer (its error, or the error of its "result" envelope) only.
  function attributeProject(text) {
    var level = firstLevel(text);
    var levels = [level, childLevel(level, "result")];
    for (var i = 0; i < levels.length; i++) {
      var error = levels[i] ? childLevel(levels[i], "error") : null;
      var attr = error ? childLevel(error, "attr") : null;
      if (attr && typeof attr.fields.project === "string") {
        return attr.fields.project;
      }
    }
    return "";
  }
  var RUNTIME_CALL_FAILED = "The agent runtime could not complete the call.";

  // The refusals and errors of the tools that run the project, by their fixed phrases (MCP js/util.js, js/before_guard.js,
  // js/repeated_failure.js, js/tools_sql_select.js): each is said with a constant sentence, never with the names the agent
  // typed nor the texts of the project or of its database they quote. A cause of the project they relay is said as a
  // run's error is (runReport). A refusal not in this list is said with its tool's generic sentence.
  var OWN_RUN_REFUSALS = [
    [/^before\[\d+\] needs a requestable\b/, "A before item needs a requestable."],
    [/^before\[\d+\] [\s\S]*? (?:failed|answered an error): ([\s\S]*?)(?:\.? \S+ was not run\.[\s\S]*)?$/, "A requestable of before failed: $family. The requestable was not run."],
    [/^There is no project named /, "There is no project named <name>."],
    [/^There is no connector named /, "There is no connector named <name> in project <name>."],
    [/^There is no transaction named /, "There is no transaction named <name> in connector <name> of project <name>."],
    [/^There is no sequence named /, "There is no sequence named <name> in project <name>."],
    [/^Unable to resolve project /, "Unable to resolve the project."],
    [/^Project directory is not available /, "The project directory is not available."],
    [/^requestable is required$/, "requestable is required."],
    [/^requestable must be <project>\[\.<connector>\]\.<requestable>$/, "requestable must be <project>[.<connector>].<requestable>."],
    [/^requestable name is missing$/, "requestable name is missing."],
    [/^connector is required for transactions$/, "connector is required for transactions."],
    [/^Execution plan is missing$/, "Execution plan is missing."],
    [/^CallSequence step not found$/, "CallSequence step not found."],
    [/^CallTransaction step not found$/, "CallTransaction step not found."],
    [/ must be a JSON object\b/, "An argument of the call must be a JSON object."],
    [/^\S+ is required$/, "An argument of the call is required."],
    [/^\S+ empties or drops tables that hold rows: /, "Refused: the run empties or drops tables that hold rows."],
    [/^sql-select: project is required\b/, "sql-select: project is required."],
    [/^sql-select: sql is required\b/, "sql-select: sql is required."],
    [/^sql-select: one statement only\b/, "sql-select: one statement only."],
    [/^sql-select: a SELECT only\b/, "sql-select: a SELECT only."],
    [/^sql-select: "[A-Za-z]+" (?:makes a write or a lock|is not a read)\b/, "sql-select: a word of the statement makes a write or is not a read."],
    [/^sql-select: no \{variable\} here\b/, "sql-select: no {variable} in the SQL."],
    [/^sql-select: project [\s\S]*? is not loaded\b/, "sql-select: the project is not loaded."],
    [/^sql-select: connector is required: /, "sql-select: the project has several SQL connectors: connector is required."],
    [/^sql-select: connector [\s\S]*? is not an SQL connector of /, "sql-select: the connector is not an SQL connector of the project."],
    [/^sql-select: [\s\S]*? has no SQL connector\.?$/, "sql-select: the project has no SQL connector."],
    [/^sql-select: could not connect to the database of connector [\s\S]*?: its password is empty on this Studio\b/, "sql-select: could not connect to the database of the connector: its password is empty on this Studio."],
    [/^sql-select: could not connect to the database of connector [\s\S]*?: ([\s\S]*?)\. Calling sql-select again gives the same error\b[\s\S]*$/, "sql-select: could not connect to the database of the connector: $family.", true],
    [/^sql-select: the database refused the statement: ([\s\S]*?)(?: \(nothing was changed; the connection is read-only\)\.?)?$/, "Query of the project failed: $family.", true]
  ];
  var RUN_TOOL_REFUSED = {
    "requestable-execute": "requestable-execute refused the call before running it.",
    "sql-select": "sql-select refused the query before running it."
  };
  var RUN_HEADS = {
    "requestable-execute": "Run of a requestable failed",
    "sql-select": "Query of the project failed"
  };

  // The error of a tool that runs the project (RUN_TOOLS) that is no run's answer: a refusal of the MCP, a database error
  // it relays, else the text of a run lifted out of its envelope. own: the MCP threw it (its attributes say so).
  // Errors of our other tools that end with a text of the project they relay: their fixed part only.
  var RELAYED_PROJECT_TEXTS = [
    [/^signInAs [\s\S]*? failed \((failed|error|refused|timeout|no_viewer|unreachable)\): [\s\S]*$/, "signInAs failed ($1): the message of the sign-in is not sent."],
    [/^signInAs [\s\S]*? failed\b[\s\S]*$/, "signInAs failed: the message of the sign-in is not sent."],
    [/^visualiseur arrêté: dev\.ensure did not make the application ready\.[\s\S]*$/, "visualiseur arrêté: dev.ensure did not make the application ready."]
  ];

  function withoutRelayedProjectTexts(message) {
    for (var i = 0; i < RELAYED_PROJECT_TEXTS.length; i++) {
      var match = RELAYED_PROJECT_TEXTS[i][0].exec(message);
      if (match) {
        return RELAYED_PROJECT_TEXTS[i][1].replace("$1", match[1] || "");
      }
    }
    return message;
  }

  function runToolMessage(message, toolName, text, own) {
    var refusal = repeatRefusal(message);
    if (refusal.length) {
      return refusal;
    }
    for (var i = 0; i < OWN_RUN_REFUSALS.length; i++) {
      var match = OWN_RUN_REFUSALS[i][0].exec(message);
      if (match) {
        return OWN_RUN_REFUSALS[i][1].replace("$family", match[1] !== undefined ? runFamily(match[1], OWN_RUN_REFUSALS[i][2] === true) : "error");
      }
    }
    if (own === true) {
      return RUN_TOOL_REFUSED[toolName];
    }
    return runReport({ texts: [message, text] }, RUN_HEADS[toolName]);
  }

  // The vocabulary of what a report says of a run of the project, of the refusals of the tools that run it and of the
  // runs of a batch: its constant phrases, the Java classes, step kinds and JavaScript error types of the closed lists,
  // and the test of a SQLSTATE. Every word such a report holds is one of them (tests/assistant_feedback.test.cjs).
  F.reportVocabulary = function () {
    var phrases = [PROJECT_CLASS, "A step of the project failed", "in", "SQLSTATE", "ORA-", "SQL Server error", "error code"];
    var add = function (values) {
      for (var i = 0; i < values.length; i++) {
        phrases.push(String(values[i]).replace("$family", "").replace("$1", "null undefined"));
      }
    };
    var second = function (list) {
      return list.map(function (item) {
        return item[1];
      });
    };
    var values = function (object) {
      return Object.keys(object).map(function (key) {
        return object[key];
      });
    };
    add(values(RUN_FAMILIES));
    add(values(RUN_HEADS));
    add(values(RUN_TOOL_REFUSED));
    add(values(BATCH_PHRASES));
    add(second(REPEAT_REFUSALS));
    add(second(OWN_RUN_REFUSALS));
    add(second(JS_TEMPLATES));
    add(second(ENGINE_TEMPLATES));
    add(second(DATABASE_TEMPLATES));
    return {
      phrases: phrases,
      javaClasses: Object.keys(JAVA_CLASS_SET),
      stepKinds: STEP_KINDS.slice(),
      jsErrorTypes: JS_ERROR_TYPES.slice(),
      sqlState: knownSqlState,
      tools: MCP_TOOLS.slice()
    };
  };

  F.errorMessage = function (preview, failed, tool) {
    var text = withoutPlanSync(F.resultText(preview));
    if (failed === true && !text.length) {
      return "";
    }
    // A call the agent runtime could not complete (its code, not the tool's answer) says so in one generic sentence: it
    // carries no text of the project.
    var runtimeOnly = F.runtimeFailure(text);
    var byRuntime = runtimeOnly && !TOOL_ANSWER_CODES[runtimeOnly.code];
    // only the runtime's own envelope says so ({"type":"failure",...}): a code an answer holds is the tool's, or the project's
    var envelope = firstLevel(String(preview == null ? "" : preview));
    var runtimeEnvelope = envelope.fields.type === "failure" || firstLevel(text).fields.type === "failure";
    var status = failed === true ? { failed: true, wrapper: false, message: "" } : answerStatus(preview);
    if (!status.failed) {
      return "";
    }
    // The message the failing level gives, else the one the answer names; an MCP result marked isError whose text is no
    // JSON answer: that text is the error.
    var message = status.message || namedErrorMessage(text, failed === true || status.wrapper);
    if (!message.length && !status.run) {
      return "";
    }
    // The run of a customer's requestable: never its text, whatever its form; a tool that runs them, the same when its
    // answer has no run envelope (an error lifted to the first level, a cut answer).
    var toolName = F.convertigoTool(tool);
    if (status.run) {
      return runReport(status.run.read ? status.run : { texts: [message, text] }, RUN_HEADS[toolName] || RUN_HEADS["requestable-execute"]);
    }
    if (RUN_TOOLS.test(toolName)) {
      if (byRuntime && runtimeEnvelope) {
        // the call never reached its answer: the runtime's code says why, and no text of the call is sent
        return RUNTIME_CALL_FAILED + " [" + runtimeOnly.code + "]";
      }
      return runToolMessage(message, toolName, text, OWN_PROJECTS.test(attributeProject(text)));
    }
    message = withoutBatchTexts(message, text);
    // An agent runtime that could not complete the call says so in one generic sentence: its code names the cause. A call
    // the tool answered with an error (mcp_tool_error) says it in its own text.
    var runtime = message.length ? F.runtimeFailure(text) : null;
    return runtime && !TOOL_ANSWER_CODES[runtime.code] && message.indexOf(runtime.code) < 0 ? message + " [" + runtime.code + "]" : message;
  };

  // The error an answer names, read at its first level or in its "result" envelope only: an error or a message deeper in
  // the answer is a step of it (a call of a batch, a run kept in calls[].result, a tree), often the project's own, and is
  // never quoted. error before message: an earlier "message" can be a step of the answer (schema-apply listed "Table
  // already exists." before its error, friction 3615a606fb3f). A cut answer gives what is there of a first-level text the
  // cut ends in. A text that is no JSON answer is the error itself, when the call failed.
  function namedErrorMessage(text, failed) {
    var source = trim(text);
    if (source.charAt(0) !== "{" && source.charAt(0) !== "[") {
      // a failure text that goes on with the tool's answer ("Error: {...}"): its own words, then that answer's first level
      var json = /\{\s*"/.exec(source);
      if (failed === true && json) {
        var before = trim(source.substring(0, json.index));
        var inner = namedErrorMessage(source.substring(json.index), false);
        return trim(before + (before.length && inner.length ? " " : "") + inner);
      }
      return failed === true ? text : "";
    }
    var level = firstLevel(source);
    // an MCP result F.resultText could not read (a cut one): the error is in its first text block
    if (level.keys.indexOf("content") !== -1 && level.keys.indexOf("error") === -1 && level.keys.indexOf("message") === -1) {
      var block = cutTextBlock(source);
      return block.length && trim(block) !== source ? namedErrorMessage(block, failed) : "";
    }
    var levels = [level];
    var envelope = childLevel(level, "result");
    if (envelope) {
      levels.push(envelope);
    }
    var filled = function (value) {
      return typeof value === "string" && trim(value).length > 0;
    };
    for (var i = 0; i < levels.length; i++) {
      if (filled(levels[i].fields.error)) {
        return levels[i].fields.error;
      }
      var error = childLevel(levels[i], "error");
      if (error && filled(error.fields.message)) {
        return error.fields.message;
      }
      if (error && error.cut && error.cut.key === "message" && filled(error.cut.text)) {
        return error.cut.text;
      }
    }
    for (var m = 0; m < levels.length; m++) {
      if (filled(levels[m].fields.message)) {
        return levels[m].fields.message;
      }
      if (levels[m].cut && (levels[m].cut.key === "message" || levels[m].cut.key === "error") && filled(levels[m].cut.text)) {
        return levels[m].cut.text;
      }
    }
    return "";
  }

  // TigoAccess's submitFeedback: HTTPS, except a loopback test server (localhost, 127.0.0.1, *.localhost) in plain HTTP.
  F.endpoint = function (host) {
    host = trim(host) || "backend-apps.convertigo.net";
    if (!/^[A-Za-z0-9.-]+(?::\d+)?$/.test(host)) {
      throw new Error("Invalid TigoAccess host");
    }
    var loopback = /^(?:localhost|127\.0\.0\.1|[A-Za-z0-9-]+\.localhost)(?::\d+)?$/i.test(host);
    return (loopback ? "http://" : "https://") + host + "/convertigo/projects/TigoAccess/.json?__sequence=submitFeedback&__disableAutologin=true";
  };

  // The provider as the Assistant names it (claude, codex, vibe, convertigo), whatever name an agent gives.
  F.provider = function (value) {
    var provider = trim(value).toLowerCase();
    if (/^(anthropic|claude)([ _-]|$)/.test(provider) || provider === "claude-code") {
      return "claude";
    }
    if (/^(openai|codex)([ _-]|$)/.test(provider)) {
      return "codex";
    }
    if (/^(mistral|vibe)([ _-]|$)/.test(provider)) {
      return "vibe";
    }
    return cut(provider, 60);
  };

  // The capabilities a No Code agent says it lacks in texts of a turn (its answer, its comments), each with the clause
  // that says it first ({subject, clause}): the subjects of the frictions Tigo files for it, the known capabilities
  // first. Another lack of a tool is filed alone, under the no-code tool its clause names or "other". With lowCode, the
  // agent of a Studio: a browser it lacked is "lowcode-preview", any other lack "lowcode-other".
  F.missingCapabilityClauses = function (texts, lowCode) {
    if (lowCode === true) {
      var low = [];
      F.missingCapabilityClauses(texts).forEach(function (item) {
        var subject = MISSING_CAPABILITY + (item.subject === MISSING_CAPABILITY + "form-preview" ? "lowcode-preview" : "lowcode-other");
        if (!low.some(function (seen) { return seen.subject === subject; })) {
          low.push({ subject: subject, clause: item.clause });
        }
      });
      return low;
    }
    var found = [];
    var other = null;
    var has = function (subject) {
      return found.some(function (item) {
        return item.subject === subject;
      });
    };
    for (var t = 0; t < (texts || []).length; t++) {
      var originals = String(texts[t] == null ? "" : texts[t]).substring(0, 20000).split(CLAUSE_SPLIT);
      for (var c = 0; c < originals.length; c++) {
        var clause = folded(originals[c]);
        if (VISUAL_CHECK_NOT_DONE.test(clause) && NOT_DONE.test(clause)) {
          if (!has(MISSING_CAPABILITY + "form-preview")) {
            found.push({ subject: MISSING_CAPABILITY + "form-preview", clause: trim(originals[c]) });
          }
          continue;
        }
        if (!LACK.test(clause) || !AGENT_SUBJECT.test(clause) || BY_DESIGN.test(clause)) {
          continue;
        }
        var known = "";
        for (var o = 0; o < CAPABILITY_OBJECTS.length && !known.length; o++) {
          known = CAPABILITY_OBJECTS[o].pattern.test(clause) ? MISSING_CAPABILITY + CAPABILITY_OBJECTS[o].id : "";
        }
        if (known.length && !has(known)) {
          found.push({ subject: known, clause: trim(originals[c]) });
        } else if (!known.length && other === null && CAPABILITY_TOOL.test(clause)) {
          var tools = [];
          (clause.match(/\bnocode[-_][a-z_-]*[a-z]/g) || []).forEach(function (tool) {
            tool = tool.replace(/_/g, "-");
            if (NOCODE_TOOLS.test(tool) && tools.indexOf(tool) === -1) {
              tools.push(tool);
            }
          });
          other = { subject: MISSING_CAPABILITY + (tools.length === 1 ? tools[0] : "other"), clause: trim(originals[c]) };
        }
      }
    }
    return found.length ? found : (other !== null ? [other] : []);
  };

  F.missingCapabilities = function (texts, lowCode) {
    return F.missingCapabilityClauses(texts, lowCode).map(function (item) {
      return item.subject;
    });
  };

  // The excerpt a missing capability's report carries: the clause of the agent that told it, at most EXCERPT_MAX
  // characters, masked as an error template is (emails, URLs, keys, paths, the names of the projects and of the user's
  // forms, quoted values, identifiers, numbers) and further: every capitalized word but the first of the clause and the
  // product's own becomes <name>. An apostrophe inside a word is kept (typographic), so that French stays readable where
  // a template would take it for a quote. Masking an excerpt again changes nothing.
  F.capabilityExcerpt = function (clause, names, others) {
    var text = F.redact(trim(String(clause == null ? "" : clause).replace(/\s+/g, " ").replace(/\*\*|__/g, "")).replace(/^[-*\u2022>#\s]+/, ""),
      names, others, true);
    text = text.replace(/([A-Za-z\u00c0-\u017f])'(?=[A-Za-z\u00c0-\u017f])/g, "$1\u2019");
    var words = 0;
    text = text.replace(/<[a-z]+>|[A-Za-z\u00c0-\u017f][A-Za-z0-9_\u00c0-\u017f-]*/g, function (word) {
      var first = words++ === 0;
      if (first || word.charAt(0) === "<" || word.length < 2 || !/^[A-Z\u00c0-\u00d6\u00d8-\u00de]/.test(word) || PRODUCT_WORDS[word]
        || /^[A-Z0-9][A-Z0-9-]{1,7}$/.test(word)) {
        return word;
      }
      return "<name>";
    });
    return cut(F.template(text, names, others), EXCERPT_MAX);
  };

  // The finding of a missing capability's subject, always the product's own sentences; null for another subject.
  function missingCapabilityFinding(subject) {
    var text = trim(subject);
    var id = text.indexOf(MISSING_CAPABILITY) === 0 ? text.substring(MISSING_CAPABILITY.length) : "";
    var fixed = Object.prototype.hasOwnProperty.call(MISSING_CAPABILITIES, id) ? MISSING_CAPABILITIES[id]
      : (NOCODE_TOOLS.test(id) ? MISSING_CAPABILITIES.other : null);
    return fixed ? { area: "tool", subject: text, severity: "medium", summary: fixed.summary, suggestion: fixed.suggestion } : null;
  }
  F.missingCapabilityFinding = missingCapabilityFinding;

  // The pure helpers every bound feedback object shares.
  var SHARED = ["SCHEMA", "LIMITS", "redact", "usableName", "namesIn", "template", "convertigoTool", "mcpTool", "firstErrorLine",
    "mcpConnectFailures", "resultText", "errorMessage", "runtimeFailure", "failureSummary", "endpoint", "provider", "missingCapabilities",
    "missingCapabilityClauses", "missingCapabilityFinding", "capabilityExcerpt"];

  // The feedback API bound to one store: the Studio's (engine-wide), or one server user's.
  function bind(F, store) {
    for (var s = 0; s < SHARED.length; s++) {
      F[SHARED[s]] = C8O.assistantFeedback[SHARED[s]];
    }

    F.policy = function () {
      var value = trim(store().symbol("assistant.feedback.policy")).toLowerCase();
      return POLICIES[value] ? value : "user";
    };

    // The Studio once its Tigo key came from TigoAccess (the only key TigoAccess takes feedback with), or on a server a
    // signed-in user once Convertigo ops installed the server's feedback key. A Studio whose key was set by hand, or that
    // has none, keeps feedback off: its reports could never leave, every send answered not_connected and the outbox
    // dropped its oldest reports without a word (a Studio lost all its reports of three weeks, triage of 22/12).
    F.available = function () {
      if (store().studio() === true) {
        return trim(store().readKey()).length > 0;
      }
      return trim(store().userKey).length > 0 && trim(store().serverKey && store().serverKey()).length > 0;
    };

    // Why feedback is not available: not_connected for a Studio without a Tigo key from TigoAccess (the page says how to
    // get one), unavailable on a server.
    function unavailable() {
      return { status: "error", code: store().studio() === true ? "not_connected" : "unavailable" };
    }

    // What the outbox went through, kept with the settings so that the page can say it: the last failure of a send
    // (failure: {code, at}, cleared by a send that works), the reports dropped unsent since the last send that worked
    // (full outbox, or older masking rules: dropStaleReports), and those TigoAccess refused for good in the last send.
    function delivery() {
      var settings = store().readSettings() || {};
      return settings.delivery && typeof settings.delivery === "object" ? settings.delivery : {};
    }

    function noteDelivery(patch) {
      var next = {};
      var current = delivery();
      var key;
      for (key in current) {
        if (Object.prototype.hasOwnProperty.call(current, key)) {
          next[key] = current[key];
        }
      }
      for (key in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) {
          if (patch[key] == null) {
            delete next[key];
          } else {
            next[key] = patch[key];
          }
        }
      }
      mergeSettings({ delivery: next });
    }

    function failed(code, pending) {
      noteDelivery({ failure: { code: code, at: iso(store().now()) } });
      return { status: "error", code: code, pending: pending };
    }

    F.mode = function () {
      if (!F.available()) {
        return "off";
      }
      var policy = F.policy();
      if (policy !== "user") {
        return policy;
      }
      var settings = store().readSettings() || {};
      var mode = trim(settings.mode).toLowerCase();
      return MODES[mode] ? mode : "off";
    };

    F.setMode = function (mode) {
      mode = trim(mode).toLowerCase();
      if (!MODES[mode]) {
        return { status: "error", code: "unknown_mode" };
      }
      if (!F.available()) {
        return unavailable();
      }
      if (F.policy() !== "user") {
        return { status: "error", code: "locked_by_policy", mode: F.policy() };
      }
      var now = store().now();
      var settings = { mode: mode, updatedAt: now, decidedAt: now };
      var info = delivery();
      if (Object.keys(info).length) {
        settings.delivery = info;
      }
      store().writeSettings(settings);
      return { status: "ok", mode: mode };
    };

    // "Not now" on an offer: the invitation and the nudge come back in a week, the offer of "auto" in a month. Choosing a
    // mode starts afresh.
    F.later = function (topic) {
      var snooze = SNOOZES[trim(topic).toLowerCase() || "invite"];
      if (!snooze) {
        return { status: "error", code: "unknown_topic" };
      }
      if (!F.available()) {
        return unavailable();
      }
      if (F.policy() !== "user") {
        return { status: "error", code: "locked_by_policy", mode: F.policy() };
      }
      var settings = store().readSettings() || {};
      var until = store().now() + snooze.ms;
      var next = {};
      for (var key in settings) {
        if (Object.prototype.hasOwnProperty.call(settings, key)) {
          next[key] = settings[key];
        }
      }
      next.mode = MODES[trim(settings.mode)] ? trim(settings.mode) : "off";
      next.updatedAt = store().now();
      next[snooze.field] = until;
      store().writeSettings(next);
      return { status: "ok", snoozedUntil: until };
    };

    function offered(field) {
      if (!F.available() || F.policy() !== "user") {
        return null;
      }
      var settings = store().readSettings() || {};
      return Number(settings[field]) > store().now() ? null : settings;
    }

    // The page invites the user to share: a mode nobody chose, nothing imposed, no snooze running.
    F.invite = function () {
      var settings = offered("snoozedUntil");
      return !!settings && F.mode() === "off" && !Number(settings.decidedAt);
    };

    // After a turn with errors, a user who chose "off" is asked again to share them (with review).
    F.nudge = function () {
      var settings = offered("nudgeUntil");
      return !!settings && F.mode() === "off" && !!Number(settings.decidedAt);
    };

    // A user who reviews each send is offered to let the reports go on their own.
    F.offerAuto = function () {
      return !!offered("autoOfferUntil") && F.mode() === "ask";
    };

    // An administrator who imposes the automatic mode: each user is told once that Tigo's errors are shared.
    F.notice = function () {
      if (!F.available() || F.policy() !== "auto") {
        return false;
      }
      var settings = store().readSettings() || {};
      return !Number(settings.noticedAt);
    };

    F.seen = function () {
      if (!F.available()) {
        return unavailable();
      }
      mergeSettings({ noticedAt: store().now() });
      return { status: "ok" };
    };

    function mergeSettings(patch) {
      var settings = store().readSettings() || {};
      var next = {};
      for (var key in settings) {
        if (Object.prototype.hasOwnProperty.call(settings, key)) {
          next[key] = settings[key];
        }
      }
      for (var field in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, field)) {
          next[field] = patch[field];
        }
      }
      store().writeSettings(next);
    }

    function iso(ms) {
      return new Date(Number(ms)).toISOString();
    }

    function clean(report, names, others) {
      // The report as it is stored and sent: known fields only, masked and cut again.
      var finding = report.finding || {};
      var out = {
        schemaVersion: SCHEMA,
        reportId: trim(report.reportId),
        kind: trim(report.kind),
        fingerprint: trim(report.fingerprint),
        count: Math.max(1, Math.floor(Number(report.count) || 1)),
        firstAt: trim(report.firstAt),
        lastAt: trim(report.lastAt || report.firstAt),
        finding: {},
        stack: {}
      };
      // A missing capability says the product's sentences, and as template the short excerpt of the agent's clause that
      // told it, masked again as an excerpt.
      var fixed = out.kind === "agent_friction" ? missingCapabilityFinding(finding.subject) : null;
      var keys = ["area", "subject", "severity", "summary", "suggestion", "template"];
      for (var i = 0; i < keys.length; i++) {
        var own = !fixed || keys[i] === "template";
        var value = trim(own ? finding[keys[i]] : fixed[keys[i]]);
        if (value.length) {
          out.finding[keys[i]] = !own ? value : (fixed ? F.capabilityExcerpt(value, names, others)
            : cut(F.redact(value, names, others, keys[i] === "template"), LIMITS[keys[i]] || 60));
        }
      }
      var stack = report.stack || {};
      var stackKeys = ["assistant", "bridge", "mcp", "studio", "provider", "model"];
      for (var j = 0; j < stackKeys.length; j++) {
        var item = trim(stack[stackKeys[j]]);
        if (item.length) {
          out.stack[stackKeys[j]] = cut(item, 60);
        }
      }
      if (CHANNELS[trim(stack.channel)]) {
        out.stack.channel = trim(stack.channel);
      }
      if (SURFACES[trim(stack.surface)]) {
        out.stack.surface = trim(stack.surface);
      }
      if (report.turn && typeof report.turn === "object") {
        out.turn = {
          steps: Math.max(0, Math.floor(Number(report.turn.steps) || 0)),
          tools: (report.turn.tools || []).slice(0, 20).map(function (tool) {
            return {
              name: cut(F.redact(tool && tool.name, names, others), 80),
              calls: Math.max(0, Math.floor(Number(tool && tool.calls) || 0)),
              failures: Math.max(0, Math.floor(Number(tool && tool.failures) || 0))
            };
          })
        };
      }
      if (trim(report.comment).length) {
        out.comment = cut(F.redact(report.comment, names, others), LIMITS.comment);
      }
      return out;
    }
    F.clean = clean;

    // The names the user's no-code turns showed, kept with their reports so that they are masked again before sending.
    function customerNames() {
      var list = store().readNames ? store().readNames() : [];
      return Array.isArray(list) ? list : [];
    }

    // Remembers the names a no-code turn showed (form, pages, components, Baserow tables), for masking. Nothing is kept
    // where feedback is not available or turned off by the administrator.
    F.rememberNames = function (list) {
      if (!F.available() || F.policy() === "off" || !store().writeNames) {
        return 0;
      }
      var known = customerNames();
      var seen = {};
      for (var i = 0; i < known.length; i++) {
        seen[String(known[i]).toLowerCase()] = true;
      }
      var added = [];
      for (var j = 0; j < (list || []).length; j++) {
        var name = F.usableName(list[j]);
        if (name.length && !seen[name.toLowerCase()]) {
          seen[name.toLowerCase()] = true;
          added.push(name);
        }
      }
      if (added.length) {
        store().writeNames(added.concat(known).slice(0, MAX_NAMES));
      }
      return added.length;
    };

    // Where Tigo ran: the surface the caller names, else the Studio, or the No Code Studio on a server.
    function surfaceOf(value) {
      var surface = trim(value).toLowerCase();
      return SURFACES[surface] ? surface : (store().studio() === true ? "studio" : "nocode");
    }

    function fingerprintOf(kind, finding) {
      var subject = trim(finding.subject);
      // A missing capability is counted by its subject and the product's summary, whatever its excerpt says.
      var fixed = kind === "agent_friction" ? missingCapabilityFinding(subject) : null;
      var basis = fixed ? fixed.summary : (trim(finding.template) || trim(finding.summary));
      return store().sha256(kind + "|" + subject + "|" + basis);
    }

    // Adds a report to the outbox, or counts it on the waiting report with the same fingerprint.
    function dropStaleReports() {
      var pending = store().listPending();
      var dropped = 0;
      for (var i = 0; i < pending.length; i++) {
        var report = pending[i] || {};
        if (Number(report.masking) !== MASKING && trim(report.kind) !== "user_report") {
          store().removePending(report.reportId);
          dropped++;
        }
      }
      if (dropped) {
        noteDelivery({ dropped: (Number(delivery().dropped) || 0) + dropped });
      }
      return dropped;
    }
    F.dropStaleReports = dropStaleReports;

    F.add = function (kind, finding, extra) {
      extra = extra || {};
      if (!KINDS[kind]) {
        return null;
      }
      dropStaleReports();
      var names = store().projectNames();
      var others = customerNames();
      var now = store().now();
      var stack = store().stack(F.provider(extra.provider), extra.model);
      stack.surface = surfaceOf(extra.surface);
      var report = clean({
        reportId: store().uuid(),
        kind: kind,
        finding: finding || {},
        count: 1,
        firstAt: iso(now),
        lastAt: iso(now),
        stack: stack,
        turn: extra.turn,
        comment: extra.comment
      }, names, others);
      report.fingerprint = kind === "user_report" ? store().sha256(kind + "|" + report.reportId) : fingerprintOf(kind, report.finding);
      // kept with the stored report only: clean() leaves it out of what is sent
      report.masking = MASKING;
      var pending = store().listPending();
      for (var i = 0; i < pending.length; i++) {
        if (pending[i] && pending[i].fingerprint === report.fingerprint) {
          pending[i].count = Math.max(1, Number(pending[i].count) || 1) + 1;
          pending[i].lastAt = report.lastAt;
          store().savePending(pending[i]);
          return pending[i];
        }
      }
      // The outbox stays small: the oldest waiting reports give way, counted so that the page says they were lost.
      var max = store().studio() === true ? MAX_PENDING : MAX_PENDING_SERVER;
      var dropped = 0;
      for (var drop = 0; drop <= pending.length - max; drop++) {
        store().removePending(pending[drop].reportId);
        dropped++;
      }
      if (dropped) {
        noteDelivery({ dropped: (Number(delivery().dropped) || 0) + dropped });
      }
      store().savePending(report);
      return report;
    };

    // A failing tool of the agent: a Convertigo MCP tool that fails or answers an error, or a call to another MCP server
    // that failed (options.failed), such as Playwright's on a closed port of the Studio's browser. The latter is told by
    // the line of its error that says it, with the runtime code of a call the runtime could not complete.
    F.collectToolError = function (options) {
      options = options || {};
      if (F.mode() === "off") {
        return null;
      }
      var tool = F.convertigoTool(options.tool);
      var message = trim(options.message);
      if (!tool.length) {
        var other = options.failed === true ? F.mcpTool(options.tool) : null;
        if (!other) {
          return null;
        }
        tool = other.subject;
        message = F.firstErrorLine(message);
        var code = trim(options.failure && options.failure.code);
        if (message.length && Object.prototype.hasOwnProperty.call(RUNTIME_CODES, code) && !TOOL_ANSWER_CODES[code] && message.indexOf(code) < 0) {
          message += " [" + code + "]";
        }
      }
      if (!message.length) {
        return null;
      }
      var finding = { subject: tool, template: F.template(message, store().projectNames(), customerNames()) };
      // A runtime failure (Vibe's "The provided tool call failed") also says its code, its duration and what it means.
      var summary = F.failureSummary(options.failure, options.durationMs);
      if (summary.length) {
        finding.summary = summary;
      }
      return F.add("tool_error", finding, options);
    };

    F.collectRuntimeError = function (options) {
      options = options || {};
      if (F.mode() === "off") {
        return null;
      }
      var message = trim(options.message);
      if (!message.length) {
        return null;
      }
      var subject = trim(options.provider) || "agent";
      return F.add("runtime_error", { subject: subject, template: F.template(message, store().projectNames(), customerNames()) }, options);
    };

    // A warning of the Agent Bridge that tells the agent lost, or never had, the Convertigo MCP (a runtime_error), or that
    // the turn ended with changes it did not prove (an agent_friction), under the subject "bridge:<reason>", one count per
    // warning (BRIDGE_WARNINGS). The changes are only counted: their QNames are the customer's and never leave.
    F.collectBridgeWarning = function (options) {
      options = options || {};
      var reason = trim(options.reason);
      if (F.mode() === "off" || !BRIDGE_WARNINGS[reason]) {
        return null;
      }
      var finding = { subject: "bridge:" + reason };
      if (reason === "unverified_changes") {
        var items = Array.isArray(options.items) ? options.items : [];
        var count = Math.max(items.length, Math.floor(Number(options.count) || 0));
        var kinds = {};
        var order = [];
        for (var i = 0; i < items.length && i < 50; i++) {
          var kind = trim(items[i] && items[i].kind).toLowerCase();
          kind = kind === "backend" || kind === "ui" || kind === "file" ? kind : "other";
          if (!kinds[kind]) {
            kinds[kind] = 0;
            order.push(kind);
          }
          kinds[kind]++;
        }
        finding.template = "<count> change(s) not proven after their last change, nudged: " + (options.nudged === true ? "yes" : "no");
        finding.summary = count + " change(s) of the turn not proven after their last change"
          + (order.length ? " (" + order.map(function (k) { return kinds[k] + " " + k; }).join(", ") + (count > items.length ? ", of " + items.length + " listed" : "") + ")" : "")
          + "; the agent was " + (options.nudged === true ? "" : "not ") + "nudged to prove them.";
        // A turn that left changes unproven did run: the agent skipped a proof, the runtime did not fail (group 4adedf79).
        finding.area = "proof";
        finding.severity = "low";
        return F.add("agent_friction", finding, options);
      }
      // The enum values of a refusal of Vibe's core (invalid_state, reconfigure, running) and the code of a failed call
      // are words of the product: kept in the template and said again in the summary.
      var detail = options.detail && typeof options.detail === "object" ? options.detail : {};
      var keep = [];
      var fields = ["rejection", "code", "commandType", "state"];
      var said = [];
      for (var f = 0; f < fields.length; f++) {
        var value = trim(detail[fields[f]]);
        if (/^[a-z][a-z0-9_]{0,48}$/.test(value)) {
          keep.push(value);
          said.push(fields[f] + " " + value);
        }
      }
      var message = trim(options.message);
      finding.template = message.length ? F.template(message, store().projectNames(), customerNames(), keep) : reason;
      if (said.length) {
        finding.summary = "Bridge warning " + reason + ": " + said.join(", ") + ".";
      }
      return F.add("runtime_error", finding, options);
    };

    // A notice of Vibe that an MCP server failed to connect when its session started (the session then has no tool of that
    // server): a runtime_error "vibe:mcp_connect" per server, "MCP server '<server>' failed to connect: <error template>".
    // Convertigo, Playwright and the other known servers keep their names; another one is "<name>".
    F.collectMcpConnectFailures = function (options) {
      options = options || {};
      if (F.mode() === "off") {
        return [];
      }
      var failures = F.mcpConnectFailures(options.text);
      var reports = [];
      for (var i = 0; i < failures.length; i++) {
        var server = trim(failures[i].server);
        var known = server.toLowerCase().replace(/_/g, "-");
        var shown = known === "convertigo" || KNOWN_MCP_SERVERS[known] ? server : "<name>";
        var error = F.template(failures[i].error, store().projectNames(), customerNames());
        reports.push(F.add("runtime_error", { subject: "vibe:mcp_connect", template: "MCP server '" + shown + "' failed to connect: " + (error || "unknown") }, options));
      }
      return reports;
    };

    // A report the user writes with /signaler: always prepared (an explicit act), sent when the user says so, or at once
    // in automatic mode. An administrator's "off" policy forbids it.
    F.userReport = function (options) {
      options = options || {};
      if (!F.available()) {
        return unavailable();
      }
      if (F.policy() === "off") {
        return { status: "error", code: "locked_by_policy", mode: "off" };
      }
      var comment = trim(options.comment);
      if (!comment.length) {
        return { status: "error", code: "comment_required" };
      }
      var turn = options.turn || null;
      var report = F.add("user_report", { subject: "turn", summary: cut(comment, 120) }, {
        provider: options.provider,
        model: options.model,
        surface: options.surface,
        turn: turn,
        comment: comment
      });
      return { status: "ok", report: report };
    };

    // The tool errors of a finished turn, from its saved events: what a user who turns feedback on from the nudge of that
    // turn shares at once.
    F.collectTurn = function (events, provider, model, surface) {
      var count = 0;
      for (var n = 0; n < (events || []).length; n++) {
        var named = events[n] || {};
        if (named.type === "tool" && NAMING_TOOLS.test(F.convertigoTool(named.toolName || named.title))) {
          F.rememberNames(F.namesIn(F.resultText(named.detail)));
        }
      }
      for (var i = 0; i < (events || []).length; i++) {
        var event = events[i] || {};
        if (event.type !== "tool") {
          continue;
        }
        var failed = event.status === "failed" || event.status === "error";
        var message = F.errorMessage(event.detail, failed, event.toolName || event.title);
        var duration = Number(event.completedAt) > 0 && Number(event.at) > 0 ? Number(event.completedAt) - Number(event.at) : null;
        if (message.length && F.collectToolError({ tool: event.toolName || event.title, message: message, failure: F.runtimeFailure(event.detail),
          durationMs: duration, provider: provider, model: model, surface: surface, failed: failed })) {
          count++;
        }
      }
      return count;
    };

    // The tools of a finished turn, from its saved events: names, calls and failures only.
    F.turnSummary = function (events) {
      var tools = {};
      var order = [];
      var steps = 0;
      for (var i = 0; i < (events || []).length; i++) {
        var event = events[i] || {};
        if (event.type !== "tool") {
          if (event.type === "narrative") {
            steps++;
          }
          continue;
        }
        steps++;
        var name = F.convertigoTool(event.toolName || event.title) || trim(event.toolName || event.groupKey || "other").split(/[.:\s]/)[0] || "other";
        if (!tools[name]) {
          tools[name] = { name: name, calls: 0, failures: 0 };
          order.push(name);
        }
        tools[name].calls++;
        if (event.status === "failed" || event.status === "error" || F.errorMessage(event.detail, false).length) {
          tools[name].failures++;
        }
      }
      return { steps: steps, tools: order.map(function (name) { return tools[name]; }) };
    };

    // After a completed No Code turn: the capabilities the agent told the user it lacked, in its answer or its comments,
    // when it filed no friction itself in the turn. One report per capability, two at most.
    F.collectMissingCapabilities = function (options) {
      options = options || {};
      if (F.mode() === "off") {
        return [];
      }
      var events = options.events || [];
      var texts = [trim(options.answer)];
      for (var i = 0; i < events.length; i++) {
        var event = events[i] || {};
        var type = trim(event.type) || "narrative";
        if (type === "tool" && /report[-_]create/i.test(trim(event.toolName) + " " + trim(event.title))
          && event.status !== "failed" && event.status !== "error" && !F.errorMessage(event.detail, false).length) {
          return [];
        }
        if (type === "narrative") {
          texts.push(trim(event.text || event.title));
        }
      }
      var found = F.missingCapabilityClauses(texts, surfaceOf(options.surface) !== "nocode");
      var reports = [];
      for (var s = 0; s < found.length && s < 2; s++) {
        var finding = missingCapabilityFinding(found[s].subject);
        finding.template = F.capabilityExcerpt(found[s].clause, store().projectNames(), customerNames());
        reports.push(F.add("agent_friction", finding, options));
      }
      return reports;
    };

    // The MCP's report-create leaves raw agent frictions in incoming/: they get the same masking, fingerprint and count
    // as the others before they join the outbox. At the end of a turn the conversation's provider replaces the one the
    // agent named, and its model too unless it is the CLI's default and the agent named the model that answered.
    F.ingest = function (options) {
      options = options || {};
      dropStaleReports();
      var incoming = store().listIncoming();
      var added = 0;
      for (var i = 0; i < incoming.length; i++) {
        var item = incoming[i] || {};
        var finding = item.finding || {};
        if (trim(item.kind) === "agent_friction" && trim(finding.subject).length && trim(finding.summary).length) {
          F.add("agent_friction", {
            area: finding.area,
            subject: finding.subject,
            severity: finding.severity,
            summary: finding.summary,
            suggestion: finding.suggestion
          }, {
            provider: trim(options.provider) || item.provider,
            model: trim(options.model) && trim(options.model) !== "default" ? options.model : (trim(item.model) || options.model),
            surface: options.surface
          });
          added++;
        }
        store().removeIncoming(item.__file);
      }
      return added;
    };

    // The reports as they will be sent: masked again, and on a server with the user's pseudonym for Convertigo.
    F.pending = function () {
      F.ingest();
      var names = store().projectNames();
      var others = customerNames();
      var reporter = trim(store().reporter ? store().reporter() : "");
      return store().listPending().map(function (report) {
        var out = clean(report, names, others);
        if (/^[a-f0-9]{64}$/.test(reporter)) {
          out.reporter = reporter;
        }
        return out;
      });
    };

    F.clear = function () {
      var pending = store().listPending();
      for (var i = 0; i < pending.length; i++) {
        store().removePending(pending[i].reportId);
      }
      return { status: "ok", cleared: pending.length };
    };

    F.status = function () {
      dropStaleReports();
      var sent = store().readSent() || [];
      var available = F.available();
      var pending = available ? F.pending() : [];
      var info = delivery();
      var failure = info.failure && typeof info.failure === "object" && trim(info.failure.code).length
        ? { code: trim(info.failure.code), at: trim(info.failure.at) } : null;
      return {
        status: "ok",
        available: F.available(),
        mode: F.mode(),
        policy: F.policy(),
        locked: F.policy() !== "user",
        invite: F.invite(),
        nudge: F.nudge(),
        offerAuto: F.offerAuto(),
        notice: F.notice(),
        // Why feedback is off here: not_connected (a Studio without a Tigo key from TigoAccess) or unavailable.
        reason: available ? "" : unavailable().code,
        pending: pending,
        // The reports waiting, also those kept while feedback is not available.
        pendingCount: available ? pending.length : store().listPending().length,
        lastFailure: failure,
        dropped: Math.max(0, Math.floor(Number(info.dropped) || 0)),
        refused: Math.max(0, Math.floor(Number(info.refused) || 0)),
        refusedReason: trim(info.refusedReason),
        sent: sent.slice(-10),
        sentCount: sent.length
      };
    };

    function batchOf(reports) {
      var batch = [];
      var size = 2;
      for (var i = 0; i < reports.length && batch.length < MAX_BATCH; i++) {
        var length = JSON.stringify(reports[i]).length + 1;
        if (size + length > MAX_BATCH_BYTES) {
          break;
        }
        batch.push(reports[i]);
        size += length;
      }
      return batch;
    }

    F.send = function () {
      if (!F.available()) {
        return unavailable();
      }
      if (F.policy() === "off") {
        return { status: "error", code: "locked_by_policy", mode: "off" };
      }
      var pending = F.pending();
      if (!pending.length) {
        return { status: "ok", accepted: 0, rejected: [], pending: 0 };
      }
      var apiKey = store().readKey();
      if (!apiKey) {
        return failed("not_connected", pending.length);
      }
      var batch = batchOf(pending);
      var answer;
      try {
        answer = store().post({ apiKey: apiKey, reports: JSON.stringify(batch) });
      } catch (e) {
        return failed("service_unavailable", pending.length);
      } finally {
        apiKey = null;
      }
      var response = answer && (answer.response || answer);
      if (!response || response.status !== "ok") {
        return failed(/^[a-z_]{1,60}$/.test(trim(response && response.code)) ? trim(response.code) : "service_unavailable", pending.length);
      }
      var accepted = response.accepted || [];
      var sent = store().readSent() || [];
      for (var i = 0; i < batch.length; i++) {
        if (accepted.indexOf(batch[i].reportId) !== -1) {
          store().removePending(batch[i].reportId);
          sent.push({ reportId: batch[i].reportId, kind: batch[i].kind, subject: batch[i].finding.subject || "", count: batch[i].count, sentAt: iso(store().now()) });
        }
      }
      store().writeSent(sent.slice(-MAX_SENT));
      // TigoAccess names each report it refused with its reason (invalid_id, empty_finding, too_long...): a report it
      // checked and refused would be refused again, so it leaves the outbox instead of waiting at its head for ever.
      var rejected = Array.isArray(response.rejected) ? response.rejected : [];
      var refused = 0;
      var reason = "";
      for (var r = 0; r < rejected.length; r++) {
        var id = trim(rejected[r] && typeof rejected[r] === "object" ? rejected[r].id : rejected[r]);
        for (var b = 0; b < batch.length; b++) {
          if (id.length && batch[b].reportId === id && accepted.indexOf(id) === -1) {
            store().removePending(id);
            refused++;
            var why = trim(rejected[r] && rejected[r].reason);
            reason = /^[a-z_]{1,60}$/.test(why) ? why : (reason || "invalid_report");
          }
        }
      }
      var info = delivery();
      noteDelivery({
        failure: null,
        dropped: null,
        refused: refused || null,
        refusedReason: refused ? reason : null
      });
      return { status: "ok", accepted: accepted.length, rejected: rejected, refused: refused, dropped: Number(info.dropped) || 0,
        pending: store().listPending().length };
    };

    // After a turn: in automatic mode, what waits is sent; otherwise nothing happens.
    F.flush = function () {
      if (F.mode() === "off") {
        return { status: "ok", accepted: 0, skipped: true };
      }
      F.ingest();
      if (F.mode() !== "auto" || !store().listPending().length) {
        return { status: "ok", accepted: 0, skipped: true };
      }
      if (store().studio() !== true) {
        var settings = store().readSettings() || {};
        if (store().now() - (Number(settings.autoSentAt) || 0) < AUTO_GAP_SERVER_MS) {
          return { status: "ok", accepted: 0, skipped: true, waiting: true };
        }
        var sent = F.send();
        if (sent.status === "ok" || sent.code === "rate_limited") {
          mergeSettings({ autoSentAt: store().now() });
        }
        return sent;
      }
      return F.send();
    };

    // One entry for the AgentFeedback sequence.
    F.run = function (options) {
      options = options || {};
      var action = trim(options.action).toLowerCase() || "status";
      var result;
      if (action === "mode") {
        result = F.setMode(options.mode);
        if (result.status === "ok" && result.mode !== "off" && options.events) {
          result.collected = F.collectTurn(options.events, options.provider, options.model, options.surface);
        }
      } else if (action === "send") {
        result = F.send();
      } else if (action === "flush") {
        result = F.flush();
      } else if (action === "clear") {
        result = F.clear();
      } else if (action === "later") {
        result = F.later(options.topic);
      } else if (action === "seen") {
        result = F.seen();
      } else if (action === "report") {
        result = F.userReport(options);
        if (result.status === "ok" && F.mode() === "auto") {
          result.sent = F.send();
        }
      } else if (action !== "status") {
        return { status: "error", code: "unknown_action" };
      }
      var status = F.status();
      if (result) {
        status.result = result;
      }
      return status;
    };

    return F;
  }

  bind(F, function () {
    if (!F._store) {
      F._store = engineStore("");
    }
    return F._store;
  });

  // One user's feedback on a server: their consent, reports and names under agents/feedback/users/<userKey>. A new
  // object each time, so that a request never reads or writes another user's files.
  F.forUser = function (userKey) {
    var bound = null;
    return bind({ userKey: String(userKey || "") }, function () {
      if (!bound) {
        bound = typeof F._storeFor === "function" ? F._storeFor(String(userKey || "")) : engineStore(String(userKey || ""));
      }
      return bound;
    });
  };

  // The store of a Convertigo engine: files under <engine workspace>/agents/feedback (the Studio's), or
  // agents/feedback/users/<userKey> (one server user's), symbols, versions, the Tigo key (the Studio's, or the server's
  // feedback key) and the TigoAccess endpoint.
  function engineStore(userKey) {
    var Engine = Packages.com.twinsoft.convertigo.engine.Engine;
    var Files = java.nio.file.Files;
    var UTF8 = java.nio.charset.StandardCharsets.UTF_8;
    var workspace = C8O.tigoAgentsDirectory(String(Engine.USER_WORKSPACE_PATH), java.io.File).toPath().toAbsolutePath().normalize();
    var feedbackRoot = workspace.resolve("feedback");
    userKey = trim(userKey);
    if (userKey.length && (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,159}$/.test(userKey) || userKey.indexOf("..") !== -1)) {
      throw new Error("Invalid feedback user");
    }
    var root = userKey.length ? feedbackRoot.resolve("users").resolve(userKey) : feedbackRoot;
    // A Studio on the desktop, with one local user: the Eclipse Studio (Studio mode) or the Electron Studio
    // (Engine.isDesktopStudio, Convertigo 8.5; an older engine has no such method).
    function localStudio() {
      try {
        if (Engine.isStudioMode() === true) {
          return true;
        }
      } catch (_ignoreStudioMode) {}
      try {
        return Engine.isDesktopStudio() === true;
      } catch (_ignoreEngineWithoutDesktopStudio) {
        return false;
      }
    }
    var outbox = root.resolve("outbox");

    function safe(path) {
      for (var p = path; p != null && !p.equals(workspace); p = p.getParent()) {
        if (Files.isSymbolicLink(p)) {
          throw new Error("Unsafe feedback path");
        }
      }
      return path;
    }

    function read(path, fallback) {
      safe(path);
      if (!Files.isRegularFile(path) || Files.size(path) > 1024 * 1024) {
        return fallback;
      }
      try {
        return JSON.parse(String(new java.lang.String(Files.readAllBytes(path), UTF8)));
      } catch (_ignoreRead) {
        return fallback;
      }
    }

    function write(path, value) {
      safe(path);
      Files.createDirectories(path.getParent());
      var temp = path.resolveSibling(path.getFileName() + ".tmp");
      Files.write(temp, new java.lang.String(JSON.stringify(value, null, 2) + "\n").getBytes(UTF8));
      Files.move(temp, path, java.nio.file.StandardCopyOption.REPLACE_EXISTING, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
    }

    function idFile(reportId) {
      var id = trim(reportId);
      if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) {
        throw new Error("Invalid report id");
      }
      return outbox.resolve(id + ".json");
    }

    function version(name) {
      try {
        var project = Engine.theApp.databaseObjectsManager.getOriginalProjectByName(name);
        return project ? String(project.getVersion()) : "";
      } catch (_ignoreVersion) {
        return "";
      }
    }

    function text(path) {
      return String(new java.lang.String(Files.readAllBytes(path), UTF8));
    }

    // "dev" when the Assistant runs from a git clone on a branch (a developer's checkout, or a reference that follows a
    // branch); "release" for a CAR install or a clone checked out at a tag (detached HEAD).
    function channel() {
      try {
        var project = Engine.theApp.databaseObjectsManager.getOriginalProjectByName("lib_ConvertigoAssistant");
        var dir = project ? project.getDirFile().toPath() : null;
        var git = dir ? dir.resolve(".git") : null;
        if (!git || !Files.exists(git)) {
          return "release";
        }
        if (Files.isRegularFile(git)) {
          // A worktree: .git names the folder that holds its HEAD.
          var pointer = /^gitdir:\s*(.+)$/m.exec(text(git));
          if (!pointer) {
            return "dev";
          }
          git = dir.resolve(trim(pointer[1]));
        }
        var head = git.resolve("HEAD");
        return Files.isRegularFile(head) && /^ref:\s*refs\/heads\//.test(text(head)) ? "dev" : "release";
      } catch (_ignoreChannel) {
        return "release";
      }
    }

    // A file only its owner reads (0600 on POSIX), created once.
    function writePrivate(path, bytes) {
      safe(path);
      Files.createDirectories(path.getParent());
      try {
        Files.write(path, bytes, java.nio.file.StandardOpenOption.CREATE_NEW, java.nio.file.StandardOpenOption.WRITE);
      } catch (_ignoreExisting) {
        return;
      }
      try {
        Files.setPosixFilePermissions(path, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
      } catch (_ignoreNotPosix) {}
    }

    return {
      userKey: userKey,
      studio: function () {
        return localStudio();
      },
      symbol: function (name) {
        try {
          var value = Engine.theApp.databaseObjectsManager.symbolsGetValue(name);
          return value == null ? "" : String(value);
        } catch (_ignoreSymbol) {
          return "";
        }
      },
      now: function () {
        return Number(java.lang.System.currentTimeMillis());
      },
      uuid: function () {
        return String(java.util.UUID.randomUUID().toString());
      },
      sha256: function (text) {
        var digest = java.security.MessageDigest.getInstance("SHA-256").digest(new java.lang.String(String(text)).getBytes(UTF8));
        return String(Packages.com.twinsoft.convertigo.engine.util.HexUtils.toHexString(digest)).toLowerCase();
      },
      projectNames: function () {
        var out = [];
        try {
          var list = Engine.theApp.databaseObjectsManager.getAllProjectNamesList();
          for (var i = 0; i < list.size(); i++) {
            var name = String(list.get(i));
            if (!/^(lib_|mobilebuilder_tpl)/.test(name)) {
              out.push(name);
            }
          }
        } catch (_ignoreNames) {}
        return out;
      },
      stack: function (provider, model) {
        var studio = "";
        try {
          studio = String(Packages.com.twinsoft.convertigo.engine.ProductVersion.fullProductVersion);
        } catch (_ignoreStudio) {}
        return {
          assistant: version("lib_ConvertigoAssistant"),
          bridge: version("lib_ConvertigoAgentBridge"),
          mcp: version("lib_ConvertigoMCP"),
          studio: studio,
          provider: trim(provider),
          model: trim(model),
          channel: channel()
        };
      },
      readSettings: function () {
        return read(root.resolve("settings.json"), {});
      },
      writeSettings: function (value) {
        write(root.resolve("settings.json"), value);
      },
      listPending: function () {
        safe(outbox);
        if (!Files.isDirectory(outbox)) {
          return [];
        }
        var out = [];
        var stream = Files.list(outbox);
        try {
          var it = stream.iterator();
          while (it.hasNext()) {
            var path = it.next();
            if (/\.json$/.test(String(path.getFileName())) && !Files.isSymbolicLink(path)) {
              var report = read(path, null);
              if (report && report.reportId) {
                out.push(report);
              }
            }
          }
        } finally {
          stream.close();
        }
        out.sort(function (a, b) {
          return String(a.firstAt).localeCompare(String(b.firstAt));
        });
        return out;
      },
      savePending: function (report) {
        write(idFile(report.reportId), report);
      },
      removePending: function (reportId) {
        var path = idFile(reportId);
        safe(path);
        Files.deleteIfExists(path);
      },
      listIncoming: function () {
        var incoming = root.resolve("incoming");
        safe(incoming);
        if (!Files.isDirectory(incoming)) {
          return [];
        }
        var out = [];
        var stream = Files.list(incoming);
        try {
          var it = stream.iterator();
          while (it.hasNext() && out.length < 200) {
            var path = it.next();
            var name = String(path.getFileName());
            if (/^[A-Za-z0-9._-]+\.json$/.test(name) && !Files.isSymbolicLink(path)) {
              var item = read(path, {}) || {};
              item.__file = name;
              out.push(item);
            }
          }
        } finally {
          stream.close();
        }
        return out;
      },
      removeIncoming: function (name) {
        if (/^[A-Za-z0-9._-]+\.json$/.test(String(name || ""))) {
          var path = safe(root.resolve("incoming").resolve(String(name)));
          Files.deleteIfExists(path);
        }
      },
      readSent: function () {
        return read(root.resolve("sent.json"), []);
      },
      readNames: function () {
        return read(root.resolve("names.json"), []);
      },
      writeNames: function (value) {
        write(root.resolve("names.json"), value);
      },
      writeSent: function (value) {
        write(root.resolve("sent.json"), value);
      },
      // The server's feedback key (TigoAccess AdminFeedbackClient), installed by Convertigo ops: the TIGO_FEEDBACK_KEY
      // environment variable (a Kubernetes Secret), else <workspace>/agents/feedback/server-key. Never in the Studio.
      serverKey: function () {
        if (localStudio()) {
          return "";
        }
        var key = "";
        try {
          key = trim(java.lang.System.getenv("TIGO_FEEDBACK_KEY"));
        } catch (_ignoreEnv) {}
        if (!key.length) {
          var file = safe(feedbackRoot.resolve("server-key"));
          if (Files.isRegularFile(file) && !Files.isSymbolicLink(file) && Files.size(file) < 512) {
            key = trim(new java.lang.String(Files.readAllBytes(file), UTF8));
          }
        }
        return /^sk-[A-Za-z0-9_-]{32,128}$/.test(key) ? key : "";
      },
      // The user's pseudonym for Convertigo: an HMAC of their key with a secret that never leaves the server, so that
      // Convertigo counts the users behind a report without knowing who they are.
      reporter: function () {
        if (!userKey.length || localStudio()) {
          return "";
        }
        var saltPath = feedbackRoot.resolve("reporter-salt");
        safe(saltPath);
        if (!Files.isRegularFile(saltPath)) {
          var bytes = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 32);
          new java.security.SecureRandom().nextBytes(bytes);
          writePrivate(saltPath, new java.lang.String(Packages.com.twinsoft.convertigo.engine.util.HexUtils.toHexString(bytes)).getBytes(UTF8));
        }
        var salt = trim(new java.lang.String(Files.readAllBytes(saltPath), UTF8));
        if (salt.length < 32) {
          return "";
        }
        var mac = javax.crypto.Mac.getInstance("HmacSHA256");
        mac.init(new javax.crypto.spec.SecretKeySpec(new java.lang.String(salt).getBytes(UTF8), "HmacSHA256"));
        return String(Packages.com.twinsoft.convertigo.engine.util.HexUtils.toHexString(mac.doFinal(new java.lang.String(userKey).getBytes(UTF8)))).toLowerCase();
      },
      // The local Tigo key, only when its metadata proves it came from TigoAccess (as TigoAccessStatus checks); on a
      // server, its feedback key.
      readKey: function () {
        if (!localStudio()) {
          return this.serverKey();
        }
        var directory = workspace.resolve("convertigo");
        var keyPath = safe(directory.resolve("llm-api-key"));
        var metadataPath = safe(directory.resolve("tigo-access.json"));
        if (!Files.isRegularFile(keyPath) || Files.size(keyPath) >= 512) {
          return "";
        }
        var apiKey = trim(new java.lang.String(Files.readAllBytes(keyPath), UTF8));
        var metadata = read(metadataPath, null);
        if (!metadata || metadata.source !== "TigoAccess" || metadata.keyHash !== this.sha256(apiKey) || !/^sk-[A-Za-z0-9_-]{32,128}$/.test(apiKey)) {
          return "";
        }
        return apiKey;
      },
      post: function (fields) {
        var conn = new java.net.URL(F.endpoint(this.symbol("assistant.tigo.access.host"))).openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(30000);
        conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
        conn.setRequestProperty("Accept", "application/json");
        conn.setDoOutput(true);
        var body = [];
        for (var key in fields) {
          if (Object.prototype.hasOwnProperty.call(fields, key)) {
            body.push(java.net.URLEncoder.encode(key, "UTF-8") + "=" + java.net.URLEncoder.encode(String(fields[key]), "UTF-8"));
          }
        }
        var out = conn.getOutputStream();
        out.write(new java.lang.String(body.join("&")).getBytes(UTF8));
        out.close();
        var code = conn.getResponseCode();
        var stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        var text = stream ? String(new java.lang.String(stream.readAllBytes(), UTF8)) : "";
        if (code >= 400) {
          throw new Error("HTTP " + code);
        }
        return JSON.parse(text);
      }
    };
  }
})(C8O.assistantFeedback);
