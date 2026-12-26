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

if (typeof C8O === "undefined") {
  var C8O = {};
}

C8O.assistantAgentBridge = C8O.assistantAgentBridge || {};

(function () {
  function agentsDirectory(workspaceRoot) { return C8O.tigoAgentsDirectory(workspaceRoot, File); }
  var DEFAULT_BRIDGE_PROJECT = "lib_ConvertigoAgentBridge";
  var FALLBACK_MCP_PATH = "/api/mcp";
  var FALLBACK_FLOW_MCP_PATH = "/api/flow-mcp";
  var FLOW_MINIMUM_CONVERTIGO_VERSION = "8.5.0";
  var FLOW_REQUIRED_PROJECTS = ["lib_flow_engine", "lib_flow_mcp"];
  // Bootstrap-only compatibility map. AgentBridge owns the authoritative profile contract.
  var ASSISTANT_PROFILE_BOOTSTRAP = {
    generalist: {
      id: "generalist",
      label: "Convertigo Generalist",
      authoringPolicy: "legacy-only",
      aliases: ["generalist", "legacy"],
      mcpPath: FALLBACK_MCP_PATH,
      skillSlug: "convertigo-generalist"
    },
    nocode: {
      id: "nocode",
      label: "Convertigo NoCode",
      authoringPolicy: "nocode",
      aliases: ["nocode", "no-code", "c8oforms", "forms"],
      mcpPath: FALLBACK_MCP_PATH,
      skillSlug: "convertigo-nocode"
    },
    flow: {
      id: "flow",
      label: "Convertigo Flow",
      authoringPolicy: "flow-only",
      aliases: ["flow", "flowscript", "flow-svelte", "frontbuilder-svelte"],
      mcpPath: FALLBACK_FLOW_MCP_PATH,
      skillSlug: "convertigo-flow-mcp"
    }
  };
  var STATE_PREFIX = "lib_ConvertigoAssistant.agentConversation.";
  var BUFFER_KEY = "C8OAiAssistantBuffer";
  var DEFAULT_EVENT_WAIT_MS = 10000;
  var MAX_TRANSIENT_READ_ERRORS = 6;

  var File = Packages.java.io.File;
  var BufferedReader = Packages.java.io.BufferedReader;
  var InputStreamReader = Packages.java.io.InputStreamReader;
  var URL = Packages.java.net.URL;
  var URLEncoder = Packages.java.net.URLEncoder;
  var HashMap = Packages.java.util.HashMap;
  var UUID = Packages.java.util.UUID;
  var System = Packages.java.lang.System;
  var Thread = Packages.java.lang.Thread;
  var MessageDigest = Packages.java.security.MessageDigest;
  var InternalRequester = Packages.com.twinsoft.convertigo.engine.requesters.InternalRequester;
  var XMLUtils = Packages.com.twinsoft.convertigo.engine.util.XMLUtils;
  var JsonOutput = Packages.com.twinsoft.convertigo.engine.enums.JsonOutput;
  var Engine = Packages.com.twinsoft.convertigo.engine.Engine;
  var Files = Packages.java.nio.file.Files;
  var StandardOpenOption = Packages.java.nio.file.StandardOpenOption;
  var StandardCharsets = Packages.java.nio.charset.StandardCharsets;
  var NOCODE_MCP_TOKEN_HANDLE_PREFIX = "lib_ConvertigoAssistant.nocodeMcpToken.";
  var NOCODE_MCP_TOKEN_SESSION_PREFIX = "lib_ConvertigoAssistant.nocodeMcpTokenHandle.";
  var MANAGED_MCP_TOKEN_HANDLE_PREFIX = "lib_ConvertigoAssistant.managedMcpToken.";
  var MANAGED_MCP_TOKEN_SESSION_HANDLE = "lib_ConvertigoAssistant.managedMcpTokenHandle";
  var MANAGED_MCP_TOKEN_SESSION_EXPIRY = "lib_ConvertigoAssistant.managedMcpTokenExpiry";
  var MANAGED_MCP_TOKEN_TTL_SECONDS = 7200;
  var MANAGED_MCP_TOKEN_RENEW_SKEW_MS = 300000;
  // The managed token is leased (lib_ConvertigoMCP C8O.mcpAuth, MANAGED_LEASES_KEY): valid while a turn uses it, it ends
  // MANAGED_MCP_TOKEN_IDLE_SECONDS after the last activity. A fixed 2 h expiry cut a turn 2 h in (PCA eval 29/10). An
  // older lib_ConvertigoMCP ignores idleSeconds and still gives a token of MANAGED_MCP_TOKEN_TTL_SECONDS.
  var MANAGED_MCP_TOKEN_IDLE_SECONDS = 1800;
  var MANAGED_MCP_LEASES_KEY = "lib_ConvertigoMCP.managedTokenLeases";

  function now() {
    return System.currentTimeMillis();
  }

  // A Studio on the desktop, with one local user: the Eclipse Studio (Studio mode), or the Electron Studio, whose engine
  // is a desktop Studio without Studio mode (Engine.isDesktopStudio, Convertigo 8.5; an older engine has no such
  // method). Its owner, its Tigo key, its callers and its feedback follow this test; what needs Eclipse itself still
  // tests isStudioMode().
  function isLocalStudio() {
    try {
      if (Engine.isStudioMode()) {
        return true;
      }
    } catch (_ignoreStudioMode) {}
    try {
      return Engine.isDesktopStudio() === true;
    } catch (_ignoreEngineWithoutDesktopStudio) {
      return false;
    }
  }

  // Send timings, a diagnostic: what each step of sending a message, creating a conversation and reading the settings
  // takes, one JSON line per call in agents/assistant/send-timings.ndjson (over 512 KB the file becomes
  // send-timings.ndjson.1); each call to the Bridge is a step named after its sequence. A new No Code conversation waited
  // 8 to 11 s in the Assistant before the Bridge started Vibe (test-nocode).
  var SEND_TIMINGS_FILE = "send-timings.ndjson";
  var SEND_TIMINGS_MAX_BYTES = 524288;
  var activeSendTimer = null;

  function sendTimer(kind) {
    var timer = { kind: kind, at: Number(now()), fields: {}, marks: [], last: 0, workspaceRoot: "" };
    timer.mark = function (step) {
      var elapsed = Number(now()) - timer.at;
      timer.marks.push({ step: step, ms: elapsed - timer.last });
      timer.last = elapsed;
    };
    return timer;
  }

  // a step of the timed call, if any; the state names its conversation and where the line is written
  function sendMark(step, state) {
    if (activeSendTimer === null) {
      return;
    }
    try {
      if (state) {
        activeSendTimer.fields.threadid = String(state.threadid || "");
        activeSendTimer.fields.provider = String(state.provider || "");
        activeSendTimer.workspaceRoot = String(state.workspaceRoot || "");
      }
      activeSendTimer.mark(step);
    } catch (_ignoreSendMark) {}
  }

  // a call inside a timed one (sendMessage from its sequence) is part of it
  function timedCall(kind, run) {
    if (activeSendTimer !== null) {
      return run();
    }
    var timer = sendTimer(kind);
    activeSendTimer = timer;
    var outcome = "error";
    try {
      var result = run();
      outcome = result && trim(result.status) || (result && result.ok === false ? "failed" : "ok");
      return result;
    } finally {
      activeSendTimer = null;
      writeSendTimings(timer, outcome);
    }
  }

  function writeSendTimings(timer, outcome) {
    try {
      var root = trim(timer.workspaceRoot) || resolveWorkspaceRoot({});
      if (!root.length) {
        return;
      }
      var dir = new File(agentsDirectory(root), "assistant");
      ensureDir(dir);
      var file = new File(dir, SEND_TIMINGS_FILE);
      if (file.isFile() && file.length() > SEND_TIMINGS_MAX_BYTES) {
        var previous = new File(dir, SEND_TIMINGS_FILE + ".1");
        previous["delete"]();
        file.renameTo(previous);
      }
      var line = { at: new Date(timer.at).toISOString(), kind: timer.kind, totalMs: Number(now()) - timer.at, outcome: trim(outcome) };
      for (var key in timer.fields) {
        if (Object.prototype.hasOwnProperty.call(timer.fields, key)) {
          line[key] = timer.fields[key];
        }
      }
      line.steps = timer.marks;
      var bytes = new java.lang.String(JSON.stringify(line) + "\n").getBytes(StandardCharsets.UTF_8);
      Files.write(file.toPath(), bytes, StandardOpenOption.CREATE, StandardOpenOption.APPEND, StandardOpenOption.WRITE);
    } catch (_ignoreSendTimings) {}
  }

  function makeRunId(requestId) {
    return String(now()) + "-" + String(requestId || 0);
  }

  function trim(value) {
    if (value === null || typeof value === "undefined") {
      return "";
    }
    return String(value).replace(/^\s+|\s+$/g, "");
  }

  function requestParameter(name) {
    try {
      var request = context && context.httpServletRequest ? context.httpServletRequest : null;
      if (request !== null) {
        return trim(request.getParameter(String(name)));
      }
    } catch (_ignoreRequestParameter) {}
    return "";
  }

  function optionOrRequest(options, name) {
    options = options || {};
    var value = trim(options[name]);
    return value.length ? value : requestParameter(name);
  }

  // The edit profile of a Studio conversation, for the A/B of the surfaces an agent changes a project with: "" (the
  // default, the MCP edit tools), "yaml" (the project's YAML files, no MCP edit tool) or "html" (the generated NGX files,
  // imported back). The panel sets it with "/profil yaml|html|mcp"; the conversation keeps it in its record. The Bridge
  // applies it to a Vibe conversation (MCP header X-Convertigo-Edit-Profile, file tool permissions, AGENTS.md section),
  // and yaml to a Codex one (the c8o command); the way to change a project is in that section, which knows about c8o.
  var EDIT_PROFILES = { yaml: true, html: true };
  var EDIT_PROFILE_PROMPT_LINES = {
    yaml: "- Edit profile of this conversation: yaml. Change projects through their YAML files (c8oProject.yaml, _c8oProject/**, js/**) the way the edit profile section of your instructions says, with the `c8o` command when it has it; the MCP edit tools are not available.",
    html: "- Edit profile of this conversation: html. Visual changes of existing NGX pages and shared components are made in their generated files (mobile-builder-open lists them as ionicFiles), then imported with project-reload(fromIonic:true, ionicTarget); read convertigo://guides/html-roundtrip first. This replaces, for those files only, the rule against editing generated folders."
  };

  function normalizeEditProfile(value) {
    var profile = trim(value).toLowerCase();
    return EDIT_PROFILES[profile] === true ? profile : "";
  }

  // html exists on an engine of 8.5.0 or more whose NgxIonicRoundTripConverter has the static
  // importIntoLoadedProject(String, String), looked up by reflection (an 8.4 Studio patched in September has the class
  // without it), as lib_ConvertigoMCP js/edit_profile.js and the Bridge decide; elsewhere the panel does not offer it
  // and a conversation that asks for it runs as the default.
  var EDIT_PROFILE_HTML_MINIMUM_VERSION = "8.5.0";
  var htmlEditProfileCache = null;

  function htmlEditProfileAvailable() {
    if (htmlEditProfileCache !== null) {
      return htmlEditProfileCache;
    }
    var available = false;
    try {
      if (versionAtLeast(trim(Packages.com.twinsoft.convertigo.engine.Version.version), EDIT_PROFILE_HTML_MINIMUM_VERSION)) {
        var loader = java.lang.Thread.currentThread().getContextClassLoader();
        var name = "com.twinsoft.convertigo.engine.util.NgxIonicRoundTripConverter";
        var type = loader != null ? loader.loadClass(name) : java.lang.Class.forName(name);
        var methods = type.getMethods();
        for (var i = 0; i < methods.length && !available; i++) {
          var parameters = methods[i].getParameterTypes();
          available = String(methods[i].getName()) === "importIntoLoadedProject" && parameters.length === 2
            && String(parameters[0].getName()) === "java.lang.String" && String(parameters[1].getName()) === "java.lang.String"
            && java.lang.reflect.Modifier.isStatic(methods[i].getModifiers());
        }
      }
    } catch (_noRoundTrip) {
      available = false;
    }
    htmlEditProfileCache = available;
    return available;
  }

  // The profiles this engine offers besides the default: yaml, and html where the engine has the round-trip import.
  function availableEditProfiles() {
    return htmlEditProfileAvailable() ? ["yaml", "html"] : ["yaml"];
  }

  // The profile a conversation runs with: its own when this engine offers it, else "" (the default).
  function effectiveEditProfile(profile) {
    var value = normalizeEditProfile(profile);
    return value.length && availableEditProfiles().indexOf(value) >= 0 ? value : "";
  }

  // What the panel may offer ("/profil"): the profiles of this engine.
  C8O.assistantAgentBridge.editProfiles = function () {
    return { status: "ok", profiles: availableEditProfiles(), defaultProfile: "mcp" };
  };

  // A Studio conversation (never No Code) run by Vibe, or by Codex or Claude for the yaml profile (its home gets the c8o
  // command): the harnesses whose home the profile is written in.
  function editProfileApplies(state, options, profile) {
    var userId = trim((options && options.userId) || (state && state.userId)).toLowerCase();
    if (userId.length && userId !== "studio") {
      return false;
    }
    if (normalizeSkillProfile(state || {}) === "nocode") {
      return false;
    }
    var provider = trim(state && state.provider).toLowerCase();
    if (isVibeHarness(provider)) {
      return true;
    }
    var value = normalizeEditProfile(typeof profile === "undefined" ? state && state.editProfile : profile);
    // the Agent Bridge gives a Codex or Claude home the yaml profile only with the c8o command, which
    // -Dconvertigo.agent.legacyCli=false takes away: the conversation is then the default one
    var legacyCliOff = false;
    try {
      legacyCliOff = trim(System.getProperty("convertigo.agent.legacyCli")).toLowerCase() === "false";
    } catch (_ignoreLegacyCliSwitch) {}
    var harness = providerHarness(provider);
    // nor on a model of the Convertigo gateway for Claude Code: the key of the gateway would be in the environment of its
    // commands, which get no other token than the c8o one (the Agent Bridge)
    var model = trim((options && (options.model || options.agentModel)) || (state && state.model));
    if (harness === "claude" && model.indexOf("/") > 0 && !/^claude-/.test(model)) {
      return false;
    }
    return (harness === "codex" || harness === "claude") && !legacyCliOff && (value === "yaml" || value === "mcp" || !value.length);
  }

  function optionsWithRequestFallbacks(options) {
    options = options || {};
    var copy = {};
    for (var key in options) {
      if (Object.prototype.hasOwnProperty.call(options, key)) {
        copy[key] = options[key];
      }
    }
    [
      "provider", "agentProvider", "targetProject", "projectName", "projectId",
      "userId", "agentProfile", "skillProfile", "assistantContext",
      "assistantSurface", "editProfile", "codexHomeScope", "vibeHomeScope", "homeScope",
      "agentRevealMode", "convertigoRevealMode", "uiRevealMode", "revealMode",
      "language", "locale", "assistantLanguage", "currentUrl", "currentRoute", "currentPath", "currentFormId", "currentFormName", "currentFormRevision", "currentFormUrl",
      "nocodeCurrentUrl", "nocodeCurrentRoute", "nocodeCurrentFormId", "nocodeCurrentFormUrl",
      "formId", "formName", "formRevision", "pageId", "pageName", "applicationId", "currentPage", "currentApplicationId",
      "elementId", "elementName", "elementType", "parentElementId", "selectionKind",
      "contextTargetKind", "baserowWorkspaceId", "baserowWorkspaceName",
      "baserowDatabaseId", "baserowDatabaseName", "baserowTableId", "baserowTableName",
      "codexHome", "vibeHome", "agentHome", "mcpEndpoint", "workspaceRoot",
      "settingsTimeoutMs", "settingsCacheMaxAgeMs", "withConversations", "checkUpdates", "refreshUpdateCheck", "refreshModelCatalog", "updateCheckTimeoutMs",
      "updateCheckCacheMs", "runtimePresenceOnly", "updateRuntime", "forceRuntimeUpdate",
      "model", "reasoningEffort", "reasoningLevel", "serviceTier", "savePreferences",
      "nocodeMcpTokenHandle", "noCodeMcpTokenHandle",
      "mcpBearerTokenHandle", "browserDebugUrl", "browserDevToolsJsonUrl",
      "browserDevToolsWebSocketUrl", "playwrightCdpEndpoint",
      "playwrightMcpEndpoint", "viewerCdpEndpoint", "browserControlReady"
    ].forEach(function (name) {
      if (!trim(copy[name]).length) {
        var value = requestParameter(name);
        if (value.length) {
          copy[name] = value;
        }
      }
    });
    return copy;
  }

  function firstOptionValue(options, names) {
    options = options || {};
    for (var i = 0; i < names.length; i++) {
      var value = trim(options[names[i]]);
      if (value.length) {
        return value;
      }
    }
    return "";
  }

  function revealModeOption(options) {
    return firstOptionValue(options, ["agentRevealMode", "convertigoRevealMode", "uiRevealMode", "revealMode", "reveal"]);
  }

  function normalizeAssistantLanguage(value) {
    var text = trim(value).toLowerCase();
    if (!text.length) {
      return "";
    }
    text = text.replace("_", "-");
    if (text.indexOf("fr") === 0 || text.indexOf("french") === 0 || text.indexOf("français") === 0 || text.indexOf("francais") === 0) {
      return "fr";
    }
    if (text.indexOf("en") === 0 || text.indexOf("english") === 0 || text.indexOf("anglais") === 0) {
      return "en";
    }
    if (text.indexOf("es") === 0 || text.indexOf("spanish") === 0 || text.indexOf("espagnol") === 0) {
      return "es";
    }
    if (text.indexOf("it") === 0 || text.indexOf("italian") === 0 || text.indexOf("italien") === 0) {
      return "it";
    }
    return text.length <= 8 ? text : "";
  }

  function assistantLanguageName(value) {
    var langCode = normalizeAssistantLanguage(value);
    if (langCode === "fr") {
      return "French";
    }
    if (langCode === "en") {
      return "English";
    }
    if (langCode === "es") {
      return "Spanish";
    }
    if (langCode === "it") {
      return "Italian";
    }
    return langCode;
  }

  function noCodePromptContextBlock(options) {
    if (normalizeSkillProfile(options) !== "nocode") {
      return "";
    }
    var currentUrl = firstOptionValue(options, ["currentUrl", "nocodeCurrentUrl", "currentFormUrl", "nocodeCurrentFormUrl"]);
    var currentRoute = firstOptionValue(options, ["currentRoute", "nocodeCurrentRoute", "currentPath"]);
    var currentFormId = firstOptionValue(options, ["currentFormId", "nocodeCurrentFormId", "formId", "applicationId", "currentApplicationId"]);
    var currentFormName = firstOptionValue(options, ["currentFormName", "formName"]);
    var currentFormRevision = firstOptionValue(options, ["currentFormRevision", "formRevision"]);
    var currentPage = firstOptionValue(options, ["pageId", "currentPage"]);
    var currentPageName = firstOptionValue(options, ["pageName"]);
    var elementId = firstOptionValue(options, ["elementId"]);
    var elementName = firstOptionValue(options, ["elementName"]);
    var elementType = firstOptionValue(options, ["elementType"]);
    var parentElementId = firstOptionValue(options, ["parentElementId"]);
    var selectionKind = firstOptionValue(options, ["selectionKind"]);
    var contextTargetKind = firstOptionValue(options, ["contextTargetKind", "selectionKind"]);
    var baserowWorkspaceId = firstOptionValue(options, ["baserowWorkspaceId"]);
    var baserowWorkspaceName = firstOptionValue(options, ["baserowWorkspaceName"]);
    var baserowDatabaseId = firstOptionValue(options, ["baserowDatabaseId", "baserowBaseId"]);
    var baserowDatabaseName = firstOptionValue(options, ["baserowDatabaseName", "baserowBaseName"]);
    var baserowTableId = firstOptionValue(options, ["baserowTableId"]);
    var baserowTableName = firstOptionValue(options, ["baserowTableName"]);
    var language = assistantLanguageName(firstOptionValue(options, ["language", "locale", "assistantLanguage"]));
    var lines = [];
    lines.push("Runtime NoCode context supplied by the host application:");
    lines.push("- Surface: C8Oforms / No-Code Studio.");
    lines.push("- User interface language: " + (language.length ? language : "unknown") + ".");
    lines.push("- Current URL: " + (currentUrl.length ? currentUrl : "none"));
    lines.push("- Current route: " + (currentRoute.length ? currentRoute : "none"));
    lines.push("- Current form/application id: " + (currentFormId.length ? currentFormId : "none"));
    lines.push("- Current form name: " + (currentFormName.length ? currentFormName : "none"));
    lines.push("- Current form revision: " + (currentFormRevision.length ? currentFormRevision : "none"));
    lines.push("- Current page id/name: " + (currentPage.length ? currentPage : "none"));
    lines.push("- Current page display name: " + (currentPageName.length ? currentPageName : "none"));
    lines.push("- Selected element id: " + (elementId.length ? elementId : "none"));
    lines.push("- Selected element name: " + (elementName.length ? elementName : "none"));
    lines.push("- Selected element type: " + (elementType.length ? elementType : "none"));
    lines.push("- Selected element parent id: " + (parentElementId.length ? parentElementId : "none"));
    lines.push("- Selection kind: " + (selectionKind.length ? selectionKind : "none"));
    lines.push("- Explicit context target kind: " + (contextTargetKind.length ? contextTargetKind : "none"));
    lines.push("- Selected Baserow workspace id/name: " + (baserowWorkspaceId.length ? baserowWorkspaceId : "none") + " / " + (baserowWorkspaceName.length ? baserowWorkspaceName : "none"));
    lines.push("- Selected Baserow database id/name: " + (baserowDatabaseId.length ? baserowDatabaseId : "none") + " / " + (baserowDatabaseName.length ? baserowDatabaseName : "none"));
    lines.push("- Selected Baserow table id/name: " + (baserowTableId.length ? baserowTableId : "none") + " / " + (baserowTableName.length ? baserowTableName : "none"));
    var boundTables = Array.isArray(options.nocodeBoundTables) ? options.nocodeBoundTables : [];
    if (boundTables.length) {
      lines.push("- No Code database tables of the current application (its Baserow bindings): " + boundTables.map(function (t) {
        return (t.name || "table") + " (table id " + t.id + (t.base ? ", database " + t.base : "") + ")";
      }).join("; ") + ".");
    }
    var outline = Array.isArray(options.nocodeAppOutline) ? options.nocodeAppOutline : [];
    if (outline.length) {
      lines.push("- Outline of the current application as saved (nocode-form-get outline \"app\", read once per revision; its tables are the current application's tables):");
      for (var o = 0; o < outline.length; o++) {
        lines.push("  " + outline[o]);
      }
    }
    var projectLines = noCodeProjectContext(currentFormId, options);
    if (projectLines.length) {
      lines.push(projectLines);
    }
    if (language.length) {
      lines.push("- Reply to the user and write progress/details in " + language + ".");
    }
    lines.push(writeConfirmModule().promptLine(typeof options.writeConfirmOn === "boolean" ? options.writeConfirmOn : noCodeWriteConfirmOn(options)));
    lines.push("- If a current form/application id or URL is provided, use it as the default target for edits unless the user explicitly names another target.");
    if (outline.length) {
      lines.push("- The outline above maps the current application: which table and columns each screen shows, what each button writes. Start from it: before a change, read with `nocode-form-get` only the parts it touches (component, page or flow by the names of the outline, or find), never the whole form to learn what the outline says. Reading or writing its data (rows) needs no form read. The contract tool describes supported components, not this form's content.");
    } else {
      lines.push("- Read the latest saved form with `nocode-form-get` using its document id before auditing, proposing improvements, or editing it. Reading or writing its data (rows) needs no form read. The contract tool describes supported components, not this form's content.");
    }
    lines.push("- If a selected element id is provided, locate it in the form returned by `nocode-form-get`. Apply the smallest `nocode-form-edit` operation only when the user requests a change; suggestions and audits are read-only.");
    lines.push("- If a Baserow database or table is selected, or the tables of the current application are listed above, treat them as the exact default data target and use their ids: no catalog search. " +
      (outline.length ? "The outline gives their columns (the primary field marked *): no catalog read for them. Apply" : "Read the columns with `nocode-baserow-catalog-list` filtered by that tableId (includeColumns) only when you need them, then apply") +
      " a minimal `nocode-baserow-schema-apply` change; its answer lists the rows it wrote, which is the proof: no read afterwards.");
    lines.push("- The form revision and selected element context are a snapshot taken when this message was sent. Re-read with `nocode-form-get` and refuse or re-plan on a revision/identity mismatch instead of silently editing another element. Saved content may differ from unsaved editor changes.");
    lines.push("- Use only the managed no-code tools. If discovery fails, search for `nocode-form-get nocode_form_get` and the exact required no-code tool before reporting a blocker. Never fall back to requestable-execute, databaseobject/project tools, raw HTTP or shell, and never use an empty edit/update as a read.");
    return lines.join("\n");
  }

  function enrichNoCodePrompt(question, options) {
    var block = noCodePromptContextBlock(options);
    if (!block.length || String(question).indexOf("Runtime NoCode context supplied by the host application:") !== -1) {
      return question;
    }
    var marker = "\nUser message:\n";
    var text = String(question);
    var markerIndex = text.indexOf(marker);
    if (markerIndex >= 0) {
      return text.substring(0, markerIndex) + "\n\n" + block + text.substring(markerIndex);
    }
    return block + "\n\nUser message:\n" + text;
  }

  function boolValue(value, defaultValue) {
    if (value === null || typeof value === "undefined" || trim(value) === "") {
      return defaultValue === true;
    }
    if (value === true || value === false) {
      return value === true;
    }
    var text = trim(value).toLowerCase();
    return text === "true" || text === "1" || text === "yes" || text === "on";
  }

  function intValue(value, defaultValue, minValue, maxValue) {
    var parsed = parseInt(trim(value), 10);
    if (isNaN(parsed)) {
      parsed = defaultValue;
    }
    if (typeof minValue === "number" && parsed < minValue) {
      parsed = minValue;
    }
    if (typeof maxValue === "number" && parsed > maxValue) {
      parsed = maxValue;
    }
    return parsed;
  }

  function filePath(file) {
    return String(file.getCanonicalPath());
  }

  function childPath(parent, name) {
    return filePath(new File(parent, name));
  }

  function normalizeConvertigoBaseUrl(value) {
    var text = trim(value);
    if (!text.length) {
      return "";
    }
    text = text.replace(/\/+$/g, "");
    var convertigoIndex = text.toLowerCase().indexOf("/convertigo");
    if (convertigoIndex >= 0) {
      return text.substring(0, convertigoIndex + "/convertigo".length);
    }
    var marker = "/projects/";
    var projectIndex = text.indexOf(marker);
    if (projectIndex >= 0) {
      text = text.substring(0, projectIndex);
    }
    var jsonIndex = text.indexOf("/.json");
    if (jsonIndex >= 0) {
      text = text.substring(0, jsonIndex);
    }
    if (!/\/convertigo$/i.test(text)) {
      text += "/convertigo";
    }
    return text;
  }

  // Engine URL from the engine configuration only, never from request headers.
  function configuredConvertigoBaseUrl() {
    try {
      var EnginePropertiesManager = Packages.com.twinsoft.convertigo.engine.EnginePropertiesManager;
      var PropertyName = Packages.com.twinsoft.convertigo.engine.EnginePropertiesManager.PropertyName;
      var url = normalizeConvertigoBaseUrl(EnginePropertiesManager.getProperty(PropertyName.APPLICATION_SERVER_CONVERTIGO_URL));
      if (url.length) {
        return url;
      }
      return normalizeConvertigoBaseUrl(EnginePropertiesManager.getProperty(PropertyName.APPLICATION_SERVER_CONVERTIGO_ENDPOINT));
    } catch (_ignoreConvertigoUrlProperty) {
      return "";
    }
  }

  function engineConvertigoBaseUrl() {
    var configured = configuredConvertigoBaseUrl();
    if (configured.length) {
      return configured;
    }
    try {
      var request = context && context.httpServletRequest ? context.httpServletRequest : null;
      if (request !== null) {
        var port = request.getServerPort();
        var portPart = (port === 80 || port === 443) ? "" : ":" + port;
        var requestUrl = normalizeConvertigoBaseUrl(request.getScheme() + "://" + request.getServerName() + portPart + request.getContextPath());
        if (requestUrl.length) {
          return requestUrl;
        }
      }
    } catch (_ignoreRequestConvertigoUrl) {}
    try {
      return "http://localhost:" + (Packages.com.twinsoft.convertigo.engine.Engine.isStudioMode() ? "18080" : "28080") + "/convertigo";
    } catch (_ignoreStudioMode) {
      return "http://localhost:18080/convertigo";
    }
  }

  function defaultBridgeUrl(options) {
    // Studio supplies its bridge endpoint. No Code uses the deployed library.
    var project = normalizeSkillProfile(options) === "nocode" ? "lib_ConvertigoAgentBridge" : DEFAULT_BRIDGE_PROJECT;
    return bridgeEngineBaseUrl().replace(/\/+$/g, "") + "/projects/" + project + "/.json";
  }

  // On a server, the Bridge is a project of this same engine: it is reached on the engine's own HTTP port, never by the
  // public URL of the application (application_server.convertigo.url), which goes back through the load balancer to any
  // engine of a cluster, where the agent processes of this engine are unknown and the caller key is another one. Only a
  // plain HTTP connector is reached so (a TLS one would not match the certificate of 127.0.0.1): the URL as before else.
  function bridgeEngineBaseUrl() {
    if (!isLocalStudio()) {
      try {
        var request = context.httpServletRequest;
        var port = Number(request.getLocalPort());
        var tls = request.getAttribute("javax.servlet.request.ssl_session_id") !== null
          || request.getAttribute("javax.servlet.request.cipher_suite") !== null;
        if (port > 0 && !tls) {
          return "http://127.0.0.1:" + port + String(request.getContextPath() || "");
        }
      } catch (_noLocalBridgeUrl) {}
    }
    return engineConvertigoBaseUrl();
  }

  // The Bridge address a conversation record keeps: an address of its own only. The Bridge of an engine (its loopback
  // address, or the address of this engine, which records before 1.6.0-beta.66 kept) is worked out again by each call.
  function savedBridgeUrl(urlText) {
    var url = trim(urlText);
    if (!url.length || isOwnBridgeUrl(url)) {
      return "";
    }
    try {
      var target = new java.net.URI(url);
      var host = trim(target.getHost()).toLowerCase();
      if (["localhost", "127.0.0.1", "[::1]", "::1"].indexOf(host) >= 0 && /\/projects\/lib_ConvertigoAgentBridge\/\.json$/.test(trim(target.getPath()))) {
        return "";
      }
    } catch (_keepBridgeUrl) {}
    return url;
  }

  // With the Redis session store, the requests of a user's session can reach any engine of a cluster, and the agent
  // process a conversation starts lives in the engine that started it (the Bridge registry): the Tigo requests of the
  // session are pinned to this engine, which then serves them whichever engine the load balancer picks (Convertigo
  // ProjectInstanceForwardFilter). When this engine is gone, the pin is released and the next request runs elsewhere.
  var TIGO_INSTANCE_PIN = "tigo";
  var TIGO_PINNED_PROJECTS = ["lib_ConvertigoAssistant", "lib_ConvertigoAgentBridge"];
  var INSTANCE_RELEASED_ATTRIBUTE = "convertigo.instance.released";

  function pinTigoSessionHere(reason) {
    if (isLocalStudio()) {
      return false;
    }
    try {
      if (typeof context === "undefined" || !context || typeof context.pinInstance !== "function") {
        return false;
      }
      return context.pinInstance(TIGO_INSTANCE_PIN, TIGO_PINNED_PROJECTS.join(","), trim(reason) || "agent process", "release") === true;
    } catch (_noInstancePin) {
      return false;
    }
  }

  // The engine that ran the agents of this session, gone ("" otherwise): the engine released the Tigo pin of the session
  // because that engine was gone, on this request or an earlier one, and no agent started since (a new pin forgets it).
  function releasedTigoInstance() {
    try {
      var value = context.httpServletRequest.getAttribute(INSTANCE_RELEASED_ATTRIBUTE);
      if (value !== null && typeof value !== "undefined" && trim(value).length) {
        return trim(value);
      }
    } catch (_noReleasedRequest) {}
    try {
      if (typeof context.getReleasedInstance === "function") {
        var kept = context.getReleasedInstance(TIGO_INSTANCE_PIN);
        return kept === null || typeof kept === "undefined" ? "" : trim(kept);
      }
    } catch (_noReleasedInstance) {}
    return "";
  }


  // A cluster of engines sharing their sessions in Redis, with an engine that cannot pin a session to one of them: the
  // agent process of a conversation may run on another engine than the one that answers.
  function clusterWithoutInstancePins() {
    if (isLocalStudio()) {
      return false;
    }
    try {
      if (typeof context !== "undefined" && context && typeof context.pinInstance === "function") {
        return false;
      }
      return Packages.com.twinsoft.convertigo.engine.sessions.ConvertigoHttpSessionManager.isRedisMode() === true;
    } catch (_noSessionManager) {
      return false;
    }
  }

  function defaultMcpEndpoint(profileOptions) {
    return engineConvertigoBaseUrl().replace(/\/+$/g, "") + assistantProfileDescriptor(profileOptions || {}).mcpPath;
  }

  function callLocalSequence(project, sequence, variables) {
    var params = new HashMap();
    var projectArray = java.lang.reflect.Array.newInstance(java.lang.String, 1);
    projectArray[0] = project;
    params.put("__project", projectArray);
    params.put("__sequence", sequence);
    // a context of its own for each call: two calls in the same millisecond must not share (and wait on) one context
    params.put("__context", "agentToken_" + String(UUID.randomUUID()));
    variables = variables || {};
    for (var key in variables) {
      if (Object.prototype.hasOwnProperty.call(variables, key) && variables[key] !== null && typeof variables[key] !== "undefined") {
        params.put(key, variables[key]);
      }
    }
    params.put("__nolog", "true");
    var requester = new InternalRequester(params, context.httpServletRequest);
    var response = requester.processRequest();
    var json = JSON.parse(XMLUtils.XmlToJson(response.getDocumentElement(), true, true, JsonOutput.JsonRoot.docNode).toString());
    try {
      var ctx2 = requester.getContext();
      Engine.theApp.contextManager.remove(ctx2);
    } catch (_ignoreContextCleanup) {}
    return json;
  }

  // Refresh the selected access using the authenticated Studio PSC, never a key supplied by the UI.
  C8O.assistantAgentBridge.refreshTigoAccess = function () {
    var result = callLocalSequence("lib_ConvertigoAssistant", "TigoAccessBootstrap", {refresh: "true", __nolog: "true"});
    result = result && (result.document || result.doc || result);
    result = result && (result.document || result);
    var access = result && result.response;
    if (!access || access.status !== "ok") {
      return {status:"error", code:String(access && access.code || "service_unavailable"),
        error:String(access && access.error || "Tigo access is unavailable.")};
    }
    return access;
  };

  function unwrapSequenceResult(response) {
    if (response && response.document && response.document.result) {
      return response.document.result;
    }
    if (response && response.doc && response.doc.document && response.doc.document.result) {
      return response.doc.document.result;
    }
    if (response && response.result) {
      return response.result;
    }
    return response;
  }

  function normalizeCdpEndpoint(value) {
    var text = trim(value);
    if (text.match(/\/json\/?$/)) {
      text = text.replace(/\/json\/?$/, "");
    }
    return text;
  }

  function existingViewerCdpEndpoint(options) {
    options = options || {};
    return normalizeCdpEndpoint(
      options.playwrightCdpEndpoint ||
      options.viewerCdpEndpoint ||
      options.browserDebugUrl ||
      options.browserDevToolsWebSocketUrl ||
      options.browserDevToolsJsonUrl ||
      options.playwrightMcpEndpoint
    );
  }

  function firstResultValue(result, names) {
    if (!result) {
      return "";
    }
    for (var i = 0; i < names.length; i++) {
      var value = trim(result[names[i]]);
      if (value.length) {
        return value;
      }
    }
    return "";
  }

  function unwrapBuilderStateResponse(response) {
    var result = unwrapSequenceResult(response);
    if (result && result.document && result.document.result) {
      result = result.document.result;
    }
    if (result && result.result) {
      result = result.result;
    }
    return result || {};
  }

  function blankBrowserTargetUrl(value) {
    var text = trim(value).toLowerCase();
    return !text.length || text === "about:blank";
  }

  function builderControlTargetUrl(builder) {
    builder = builder || {};
    var target = builder.browserDevToolsTarget || {};
    var browser = builder.browser || {};
    return trim(target.url || builder.browserControlTargetUrl || browser.currentUrl || browser.locationHref);
  }

  function builderBrowserControlReady(builder) {
    builder = builder || {};
    if (!firstResultValue(builder, ["browserDebugUrl", "browserRemoteDebuggingUrl", "browserDevToolsJsonUrl", "browserDevToolsWebSocketUrl"]).length) {
      return false;
    }
    var targetUrl = builderControlTargetUrl(builder);
    if (blankBrowserTargetUrl(targetUrl)) {
      return false;
    }
    if (typeof builder.browserControlReady !== "undefined" && !boolValue(builder.browserControlReady, false)) {
      return false;
    }
    return true;
  }

  function clearViewerDebugOptions(options) {
    options.browserDebugUrl = "";
    options.browserDevToolsJsonUrl = "";
    options.browserDevToolsWebSocketUrl = "";
    options.playwrightCdpEndpoint = "";
    options.viewerCdpEndpoint = "";
    options.browserControlReady = "false";
  }

  function shouldOpenViewerBeforeAgentStart(options, state) {
    options = options || {};
    if (boolValue(options.skipViewerDebugOpen || options.skipMobileBuilderPreopen, false)) {
      return false;
    }
    if (boolValue(options.openViewerBeforeAgentStart || options.preopenMobileBuilder, false)) {
      return true;
    }
    var text = trim(options.userQuestion || options.prompt || (state && state.userQuestion) || "");
    if (!text.length) {
      return false;
    }
    var normalized = (" " + text.toLowerCase().replace(/[’']/g, " ") + " ");
    var directViewerActions = [
      " bouton ", " boutons ", " clique ", " cliquer ", " clic ", " appuie ", " appuis ",
      " appuyer ", " press ", " click ", " button "
    ];
    for (var i = 0; i < directViewerActions.length; i++) {
      if (normalized.indexOf(directViewerActions[i]) !== -1) {
        return true;
      }
    }
    var proofActions = [
      " teste ", " tester ", " test ", " vérifie ", " verifie ", " contrôle ", " controle ",
      " analyse ", " analyser ", " inspecte ", " inspecter ", " regarde ", " regarder "
    ];
    var viewerContexts = [
      " application ", " app ", " ui ", " ux ", " front ", " frontend ", " viewer ",
      " écran ", " ecran ", " page ", " affichage ", " visuel ", " visible ", " builder ",
      " ngx ", " mobile "
    ];
    var hasProofAction = false;
    for (var j = 0; j < proofActions.length; j++) {
      if (normalized.indexOf(proofActions[j]) !== -1) {
        hasProofAction = true;
        break;
      }
    }
    if (!hasProofAction) {
      return false;
    }
    for (var k = 0; k < viewerContexts.length; k++) {
      if (normalized.indexOf(viewerContexts[k]) !== -1) {
        return true;
      }
    }
    return false;
  }

  function applyViewerDebugOptionsFromBuilder(options, builder, force) {
    options = options || {};
    builder = builder || {};
    if (!builderBrowserControlReady(builder)) {
      if (force === true) {
        clearViewerDebugOptions(options);
      }
      return existingViewerCdpEndpoint(options);
    }
    var debugUrl = firstResultValue(builder, ["browserDebugUrl", "browserRemoteDebuggingUrl"]);
    var jsonUrl = firstResultValue(builder, ["browserDevToolsJsonUrl"]);
    var wsUrl = firstResultValue(builder, ["browserDevToolsWebSocketUrl"]);
    var cdp = normalizeCdpEndpoint(firstResultValue(builder, [
      "playwrightCdpEndpoint",
      "viewerCdpEndpoint",
      "browserDebugUrl",
      "browserDevToolsWebSocketUrl",
      "browserDevToolsJsonUrl"
    ]));
    if (debugUrl.length && (force === true || !trim(options.browserDebugUrl).length)) {
      options.browserDebugUrl = debugUrl;
    }
    if (jsonUrl.length && (force === true || !trim(options.browserDevToolsJsonUrl).length)) {
      options.browserDevToolsJsonUrl = jsonUrl;
    }
    if (wsUrl.length && (force === true || !trim(options.browserDevToolsWebSocketUrl).length)) {
      options.browserDevToolsWebSocketUrl = wsUrl;
    }
    if (cdp.length) {
      if (force === true || !trim(options.playwrightCdpEndpoint).length) {
        options.playwrightCdpEndpoint = cdp;
      }
      if (force === true || !trim(options.viewerCdpEndpoint).length) {
        options.viewerCdpEndpoint = cdp;
      }
    }
    options.browserControlReady = "true";
    return existingViewerCdpEndpoint(options);
  }

  function enrichViewerDebugOptions(options, state) {
    options = options || {};
    if (boolValue(options.skipViewerDebugProbe, false)) {
      return options;
    }
    if (normalizeSkillProfile(options) === "flow") {
      return options;
    }
    var project = trim(options.targetProject || options.projectName || options.projectId);
    if (!project.length && state) {
      project = trim(state.primaryProject || state.projectId);
    }
    if (!project.length) {
      return options;
    }
    try {
      var builder = unwrapBuilderStateResponse(callLocalSequence("lib_ConvertigoMCP", "tools_mobile_builder_open", {
        project: project,
        stateOnly: "true",
        wait: "false",
        timeoutSec: "0",
        logsLimit: "0"
      }));
      if (!applyViewerDebugOptionsFromBuilder(options, builder, true).length && shouldOpenViewerBeforeAgentStart(options, state)) {
        builder = unwrapBuilderStateResponse(callLocalSequence("lib_ConvertigoMCP", "tools_mobile_builder_open", {
          project: project,
          stateOnly: "false",
          wait: "false",
          timeoutSec: "0",
          logsLimit: "0",
          reveal: revealModeOption(options)
        }));
        if (!applyViewerDebugOptionsFromBuilder(options, builder, true).length) {
          try { Thread.sleep(350); } catch (_ignoreViewerDebugSleep) {}
          builder = unwrapBuilderStateResponse(callLocalSequence("lib_ConvertigoMCP", "tools_mobile_builder_open", {
            project: project,
            stateOnly: "true",
            wait: "false",
            timeoutSec: "0",
            logsLimit: "0"
          }));
          applyViewerDebugOptionsFromBuilder(options, builder, true);
        }
      }
    } catch (_ignoreViewerDebugProbe) {}
    return options;
  }

  function noCodeMcpUserId(options) {
    options = options || {};
    var userId = trim(options.userId || optionOrRequest(options, "userId"));
    return userId.length ? userId : "session";
  }

  function noCodeMcpTokenLabel(options) {
    return "Convertigo Agent Bridge - " + noCodeMcpUserId(options);
  }

  function noCodeMcpTokenFile(options, userKey) {
    var root = agentsDirectory(resolveWorkspaceRoot(options));
    var usersDir = new File(new File(new File(root, "nocode"), "users"), safePathPart(userKey));
    return new File(usersDir, "mcp-token.json");
  }

  function restrictSecretFile(file) {
    try {
      file.setReadable(false, false);
      file.setWritable(false, false);
      file.setExecutable(false, false);
      file.setReadable(true, true);
      file.setWritable(true, true);
    } catch (_ignoreSecretPermissions) {}
  }

  function decodeJwtPart(part) {
    var text = String(part || "");
    while (text.length % 4 !== 0) {
      text += "=";
    }
    var bytes = Packages.java.util.Base64.getUrlDecoder().decode(text);
    return String(new java.lang.String(bytes, StandardCharsets.UTF_8));
  }

  function validateNoCodeMcpToken(token) {
    try {
      var parts = String(token || "").split(".");
      if (parts.length !== 3) {
        return false;
      }
      var response = callLocalSequence("C8Oforms", "APIV2_McpTokenValidate", {
        headerJson: decodeJwtPart(parts[0]),
        payloadJson: decodeJwtPart(parts[1]),
        signingInput: parts[0] + "." + parts[1],
        signature: parts[2],
        __nolog: "true"
      });
      var result = unwrapSequenceResult(response) || {};
      if (result.result) {
        result = result.result;
      }
      return trim(result.status).toLowerCase() === "ok" || result.authenticated === true;
    } catch (_ignoreNoCodeTokenValidate) {
      return false;
    }
  }

  function readNoCodeMcpToken(options, userKey) {
    var file = noCodeMcpTokenFile(options, userKey);
    var record = readJsonFile(file);
    var token = record && record.token ? trim(record.token) : "";
    if (!token.length) {
      return "";
    }
    if (!validateNoCodeMcpToken(token)) {
      return "";
    }
    return token;
  }

  function writeNoCodeMcpToken(options, userKey, userId, token, tokenInfo) {
    var file = noCodeMcpTokenFile(options, userKey);
    writeJsonFile(file, {
      userId: userId,
      userKey: userKey,
      name: noCodeMcpTokenLabel(options),
      token: token,
      tokenInfo: tokenInfo || null,
      createdAt: now(),
      updatedAt: now(),
      source: "C8Oforms.APIV2_McpTokenCreate"
    });
    restrictSecretFile(file);
  }

  // A token is kept only once C8Oforms accepts it: C8Oforms could answer ok for a token it had not stored when another
  // write to the user's document came first, and the agent was then refused on its first MCP call.
  function createNoCodeMcpToken(options, userKey, userId) {
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        var label = noCodeMcpTokenLabel(options);
        // client tigo: C8Oforms creates it only for a user with the Tigo right, and refuses it once the right is withdrawn
        var response = callLocalSequence("C8Oforms", "APIV2_McpTokenCreate", {
          name: label,
          client: "tigo",
          __nolog: "true"
        });
        var result = unwrapSequenceResult(response) || {};
        var token = trim(result.token);
        if (!token.length) {
          // C8Oforms creates no Tigo token for a user without the Tigo right: say why the agent has no Convertigo tools
          if (trim(result.error && result.error.code) === "agent_not_allowed") {
            try { log.warn("(lib_ConvertigoAssistant) No Code MCP token not created: the Tigo right of this user is withdrawn"); } catch (_ignoreNoLog) {}
          }
          return "";
        }
        if (!validateNoCodeMcpToken(token)) {
          continue;
        }
        writeNoCodeMcpToken(options, userKey, userId, token, result.tokenInfo || null);
        return token;
      } catch (_ignoreNoCodeTokenCreate) {
        return "";
      }
    }
    return "";
  }

  // The requests a No Code page sends together (one resource catalog per host context message) all get here for a
  // user without a token yet: one at a time, the first creates it and the others read it from its file. Same lock as
  // bridgeCallerKey; the session's handle is checked before, so a user takes it once per session.
  function resolveNoCodeMcpToken(options, userKey, userId) {
    var resolve = function () {
      var token = readNoCodeMcpToken(options, userKey);
      return token.length ? token : createNoCodeMcpToken(options, userKey, userId);
    };
    var store = sharedStorage();
    if (store === null) {
      return resolve();
    }
    return String(new Packages.org.mozilla.javascript.Synchronizer(resolve, store)());
  }

  function sharedSecretGet(handle) {
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.get) {
        var value = storage.get(handle);
        return value === null || typeof value === "undefined" ? "" : trim(value);
      }
    } catch (_ignoreSecretGet) {}
    return "";
  }

  function sharedSecretSet(handle, value) {
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.set) {
        storage.set(handle, String(value));
        return true;
      }
    } catch (_ignoreSecretSet) {}
    return false;
  }

  function sharedSecretRemove(handle) {
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.remove) {
        storage.remove(handle);
      } else if (storage !== null && storage.set) {
        storage.set(handle, "");
      }
    } catch (_ignoreSecretRemove) {}
  }

  // Forgets a token C8Oforms refused (revoked in the settings, or never stored): the session's handle, and the user's
  // shared token when it is still that one (another session may have replaced it). The next resolution reads the file
  // again, which C8Oforms checks, or creates a token.
  function forgetNoCodeMcpToken(options, refusedToken) {
    var userKey = normalizeUserKey(noCodeMcpUserId(options));
    try {
      context.httpSession.removeAttribute(NOCODE_MCP_TOKEN_SESSION_PREFIX + userKey);
    } catch (_ignoreForgetTokenSession) {}
    var handle = NOCODE_MCP_TOKEN_HANDLE_PREFIX + userKey;
    if (sharedSecretGet(handle) === trim(refusedToken)) {
      sharedSecretRemove(handle);
    }
  }

  // verify: ask C8Oforms whether the session's token is still accepted before using it (an agent keeps the token it
  // starts with; the Bridge restarts a resident one when the token changes).
  function noCodeMcpTokenHandle(options, verify) {
    options = options || {};
    if (normalizeSkillProfile(options) !== "nocode") {
      return "";
    }
    var explicitHandle = trim(options.nocodeMcpTokenHandle || options.noCodeMcpTokenHandle || options.mcpBearerTokenHandle);
    if (explicitHandle.length && sharedSecretGet(explicitHandle).length) {
      return explicitHandle;
    }
    var userId = noCodeMcpUserId(options);
    var userKey = normalizeUserKey(userId);
    var handle = NOCODE_MCP_TOKEN_HANDLE_PREFIX + userKey;
    var sessionKey = NOCODE_MCP_TOKEN_SESSION_PREFIX + userKey;
    try {
      var existingHandle = context.httpSession.getAttribute(sessionKey);
      if (existingHandle !== null && typeof existingHandle !== "undefined") {
        existingHandle = String(existingHandle);
        var existingToken = trim(existingHandle).length ? sharedSecretGet(existingHandle) : "";
        if (existingToken.length) {
          if (verify !== true || validateNoCodeMcpToken(existingToken)) {
            return existingHandle;
          }
          forgetNoCodeMcpToken(options, existingToken);
        }
      }
    } catch (_ignoreExistingTokenHandle) {}
    var token = resolveNoCodeMcpToken(options, userKey, userId);
    if (!token.length) {
      return "";
    }
    if (!sharedSecretSet(handle, token)) {
      return "";
    }
    try {
      context.httpSession.setAttribute(sessionKey, handle);
    } catch (_ignoreTokenHandleSession) {}
    return handle;
  }

  function jwtExpiryMillis(token) {
    try {
      var parts = String(token || "").split(".");
      if (parts.length !== 3) {
        return 0;
      }
      var payload = JSON.parse(decodeJwtPart(parts[1]));
      return Number(payload.exp || 0) * 1000;
    } catch (_ignoreJwtExpiry) {
      return 0;
    }
  }

  // Still valid at untilMs: a leased token while its lease ends later (the MCP and the Agent Bridge slide it while a turn
  // uses it, a restart of the engine or a revocation removes it), a token of fixed lifetime while its expiry is later.
  function managedMcpTokenUsable(token, expiryMs, untilMs) {
    if (!trim(token).length) {
      return false;
    }
    var payload = null;
    try {
      payload = JSON.parse(decodeJwtPart(String(token).split(".")[1]));
    } catch (_ignoreManagedPayload) {}
    if (!payload || payload.lease !== "turn") {
      return expiryMs > untilMs;
    }
    try {
      var header = JSON.parse(decodeJwtPart(String(token).split(".")[0]));
      var store = sharedStorage();
      var leases = store !== null ? store.get(MANAGED_MCP_LEASES_KEY) : null;
      var lease = leases !== null && typeof leases !== "undefined" ? leases.get(String(header.kid)) : null;
      return lease !== null && typeof lease !== "undefined" && Number(JSON.parse(String(lease)).expiresAt) > untilMs;
    } catch (_ignoreManagedLease) {
      return false;
    }
  }

  function usesProtectedConvertigoMcp(options) {
    options = options || {};
    if (normalizeSkillProfile(options) === "nocode") {
      return false;
    }
    return true;
  }

  function managedMcpTokenHandle(options) {
    options = options || {};
    if (!usesProtectedConvertigoMcp(options)) {
      return "";
    }
    var explicitHandle = trim(options.mcpBearerTokenHandle);
    if (explicitHandle.length && sharedSecretGet(explicitHandle).length) {
      return explicitHandle;
    }
    var existingHandle = "";
    var existingExpiry = 0;
    try {
      existingHandle = trim(context.httpSession.getAttribute(MANAGED_MCP_TOKEN_SESSION_HANDLE));
      existingExpiry = Number(context.httpSession.getAttribute(MANAGED_MCP_TOKEN_SESSION_EXPIRY) || 0);
    } catch (_ignoreManagedSessionRead) {}
    if (existingHandle.length
        && managedMcpTokenUsable(sharedSecretGet(existingHandle), existingExpiry, now() + MANAGED_MCP_TOKEN_RENEW_SKEW_MS)) {
      return existingHandle;
    }
    var response = unwrapSequenceResult(callLocalSequence("lib_ConvertigoMCP", "McpManagedTokenCreate", {
      label: "Convertigo Assistant - " + (trim(options.userId) || "Studio"),
      ttlSeconds: String(MANAGED_MCP_TOKEN_TTL_SECONDS),
      idleSeconds: String(MANAGED_MCP_TOKEN_IDLE_SECONDS),
      __nolog: "true"
    })) || {};
    var token = trim(response.token);
    if (trim(response.status).toLowerCase() !== "ok" || !token.length) {
      var detail = response.error && response.error.message ? response.error.message : "WEB_ADMIN authentication is required";
      throw new Error("Unable to create the managed Convertigo MCP token: " + detail);
    }
    var handle = MANAGED_MCP_TOKEN_HANDLE_PREFIX + String(UUID.randomUUID());
    if (!sharedSecretSet(handle, token)) {
      throw new Error("Unable to store the managed Convertigo MCP token in server memory.");
    }
    if (existingHandle.length && existingHandle !== handle) {
      sharedSecretRemove(existingHandle);
    }
    var expiry = jwtExpiryMillis(token);
    try {
      context.httpSession.setAttribute(MANAGED_MCP_TOKEN_SESSION_HANDLE, handle);
      context.httpSession.setAttribute(MANAGED_MCP_TOKEN_SESSION_EXPIRY, java.lang.Long.valueOf(expiry));
    } catch (_ignoreManagedSessionWrite) {}
    return handle;
  }

  // The Agent Bridge cannot create a managed MCP token (McpManagedTokenCreate needs an authenticated administrator); the
  // event read of a conversation runs in its user's session, which can. A Vibe process keeps its token for its whole
  // life: if its lease ends during a turn, the agent can lose its Convertigo tools after an "MCP token expired" response.
  // the Bridge's state says mcpTokenRenewal "needed"; the handle of a live token goes with an agent_events read, and the
  // Bridge restarts Vibe with it within the turn. "" when this session cannot give one.
  function mcpTokenRenewalHandle(state) {
    try {
      return managedMcpTokenHandle(state);
    } catch (renewalError) {
      try {
        log.warn("(lib_ConvertigoAssistant) The managed MCP token could not be renewed for the Agent Bridge: " + String(renewalError));
      } catch (_ignoreRenewalLog) {}
      return "";
    }
  }

  // After an event read: a renewal the Bridge asks for goes at once, with a short read that waits for nothing (its events
  // stay for the next read: the cursor does not move). handed: the handle the read already carried.
  function handMcpTokenRenewal(state, bridgeState, handed) {
    var renewal = trim(bridgeState && bridgeState.mcpTokenRenewal);
    if (renewal === "needed" && !trim(handed).length) {
      var handle = mcpTokenRenewalHandle(state);
      if (handle.length) {
        try {
          var answer = bridgeCall(state, "agent_events", {
            handle: state.handle,
            cursor: String(state.cursor || 0),
            limit: "1",
            waitMs: "0",
            mcpBearerTokenHandle: handle
          }, 15000);
          renewal = trim(answer && answer.state && answer.state.mcpTokenRenewal);
        } catch (_ignoreRenewalRead) {}
      }
    }
    state.mcpTokenRenewal = renewal === "needed" ? "needed" : "";
  }

  function shouldAttachMcpTokenHandle(sequence) {
    return sequence === "agent_codex_setup" || sequence === "agent_codex_start"
      || sequence === "agent_vibe_setup" || sequence === "agent_vibe_start"
      || sequence === "agent_claude_setup" || sequence === "agent_claude_start";
  }

  function attachMcpTokenHandle(payload, options) {
    if (trim(payload.nocodeMcpTokenHandle || payload.noCodeMcpTokenHandle || payload.mcpBearerTokenHandle).length) {
      return;
    }
    if (normalizeSkillProfile(options) === "nocode") {
      var noCodeHandle = noCodeMcpTokenHandle(options, true);
      if (noCodeHandle.length) {
        payload.nocodeMcpTokenHandle = noCodeHandle;
      }
      return;
    }
    var managedHandle = managedMcpTokenHandle(options);
    if (managedHandle.length) {
      payload.mcpBearerTokenHandle = managedHandle;
    }
  }

  // Per-user gateway keys: the handle of the user's key goes with every call that starts, sets up, prompts or reads an
  // agent; a start or setup asks C8Oforms for the key when memory has none (a prewarm), the others use memory only.
  function attachGatewayKeyHandle(payload, options, sequence) {
    // the start of Claude Code running the Convertigo agent of a No Code session says so (the Bridge confines it)
    attachConvertigoAgent(payload, options, sequence);
    // only the handle of this session's own key, never one that came with the request
    delete payload.gatewayKeyHandle;
    // a prewarm (the panel opening) never waits for C8Oforms and TigoAccess (up to ~45 s): memory only
    var start = /^agent_[a-z]+_(setup|start)$/.test(sequence) && trim(payload.prewarm) !== "true";
    if (!start && !/^agent_[a-z]+_prompt$/.test(sequence) && sequence !== "agent_settings") {
      return;
    }
    if (!userGatewayKeysOn(options)) {
      return;
    }
    // asking C8Oforms enrols the user in the server's team: only for an agent on the gateway
    var key = userGatewayKeyHandle(options, start && usesConvertigoGateway(options));
    if (key.ok) {
      payload.gatewayKeyHandle = key.handle;
    }
  }

  function sequencePayload(response) {
    var value = unwrapSequenceResult(response);
    if (value === null || typeof value === "undefined") {
      value = response && response.document ? response.document : response;
    }
    var guard = 0;
    while (value && typeof value === "object" && value.result && typeof value.result === "object" && guard < 4) {
      value = value.result;
      guard++;
    }
    return value || {};
  }

  function catalogArray(value) {
    if (Object.prototype.toString.call(value) === "[object Array]") {
      return value;
    }
    if (value && Object.prototype.toString.call(value.item) === "[object Array]") {
      return value.item;
    }
    if (value && value.item !== null && typeof value.item !== "undefined") {
      return [value.item];
    }
    return [];
  }

  function findCatalogValue(root, names, depth) {
    if (!root || typeof root !== "object" || depth > 8) {
      return null;
    }
    for (var i = 0; i < names.length; i++) {
      var direct = root[names[i]];
      if (direct !== null && typeof direct !== "undefined") {
        return direct;
      }
    }
    for (var key in root) {
      if (!Object.prototype.hasOwnProperty.call(root, key)) {
        continue;
      }
      var child = root[key];
      if (!child || typeof child !== "object") {
        continue;
      }
      var found = findCatalogValue(child, names, depth + 1);
      if (found !== null && typeof found !== "undefined") {
        return found;
      }
    }
    return null;
  }

  function normalizeNoCodeFormSummary(row) {
    row = row || {};
    var value = row.value && typeof row.value === "object" ? row.value : {};
    var doc = row.doc && typeof row.doc === "object" ? row.doc : {};
    var source = Object.keys(doc).length ? doc : (Object.keys(value).length ? value : row);
    var id = trim(source._id || source.id || row.id || row.key);
    var name = trim(source.name || source.title || source.label || value.name || value.title || id);
    var type = trim(source.type || value.type || row.type).toLowerCase();
    if (!id.length || type === "folder" || type === "c8oforms_folder" || id.indexOf("folder_") === 0) {
      return null;
    }
    var summary = {
      id: id,
      name: name.length ? name : id,
      revision: trim(source._rev || source.rev || value._rev || value.rev),
      description: trim(source.description || value.description),
      folder: trim(source.folder || value.folder),
      updatedAt: source.updatedAt || source.lastUpdate || value.updatedAt || value.lastUpdate || null
    };
    // The list views of the No Code home give the publication of each draft (APIV2_getDocument does not).
    var publication = noCodeFormPublication(source);
    if (publication.status !== "unknown") {
      summary.publication = publication;
    }
    return summary;
  }

  // The publication of the open draft as the search view of the No Code home gives it (formsV2/search, the view of
  // nocode-form-list, which also finds a form in a folder): one search by name, the form matched by its id.
  var NOCODE_HOME_FILTERS = { hide_apps_i_created: false, hide_folders: false, show_all_apps: false, my_collaborations: false };

  function searchNoCodeFormPublication(formId, name) {
    formId = trim(formId);
    if (!formId.length) {
      return null;
    }
    var response = callLocalSequence("C8Oforms", "APIV2_ExecuteView", {
      target: "formsV2/search",
      acl: "true",
      dynamicParams: JSON.stringify({
        query: trim(name),
        tag: [],
        subTag: [],
        filters: NOCODE_HOME_FILTERS,
        pagination: { pageSize: 20, pageToken: null, withTotal: false }
      })
    });
    var docs = catalogArray(findCatalogValue(sequencePayload(response), ["docs"], 0));
    for (var i = 0; i < docs.length; i++) {
      var form = normalizeNoCodeFormSummary(docs[i]);
      if (form && form.id === formId) {
        return form.publication || null;
      }
    }
    return null;
  }

  // The publication of the selected form: from the document if it ever carries it, else from the list the catalog
  // already read, else from one search of the home (a form in a folder is not in the list of the root).
  function noCodeSelectedFormPublication(form, forms) {
    if (!form || !form.id) {
      return null;
    }
    if (form.publication && form.publication.status && form.publication.status !== "unknown") {
      return form.publication;
    }
    var list = forms || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === form.id && list[i].publication) {
        return list[i].publication;
      }
    }
    try {
      return searchNoCodeFormPublication(form.id, form.name);
    } catch (_ignoreSearch) {
      return null;
    }
  }

  function listNoCodeForms(options) {
    var response = callLocalSequence("C8Oforms", "APIV2_ExecuteView", {
      target: "formsV2/out_folder",
      acl: "true",
      dynamicParams: JSON.stringify({
        folder: "",
        filters: {},
        pagination: {
          pageSize: "infinite",
          pageToken: null
        }
      })
    });
    var payload = sequencePayload(response);
    var docsValue = findCatalogValue(payload, ["docs"], 0);
    var docs = catalogArray(docsValue);
    var forms = [];
    var ids = {};
    for (var i = 0; i < docs.length; i++) {
      var form = normalizeNoCodeFormSummary(docs[i]);
      if (!form || ids[form.id]) {
        continue;
      }
      ids[form.id] = true;
      forms.push(form);
    }
    forms.sort(function (left, right) {
      return String(left.name || left.id).toLowerCase().localeCompare(String(right.name || right.id).toLowerCase());
    });
    return forms;
  }

  function findNoCodeFormDocument(value, formId, depth) {
    if (!value || typeof value !== "object" || depth > 10) {
      return null;
    }
    var id = trim(value._id || value.id);
    if ((id.length && (!formId.length || id === formId)) &&
        (Object.prototype.toString.call(value.formulaire) === "[object Array]" ||
         Object.prototype.toString.call(value.flows) === "[object Array]" ||
         Object.prototype.toString.call(value.pages) === "[object Array]")) {
      return value;
    }
    for (var key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) {
        continue;
      }
      var child = value[key];
      if (!child || typeof child !== "object") {
        continue;
      }
      if (Object.prototype.toString.call(child) === "[object Array]") {
        for (var i = 0; i < child.length; i++) {
          var foundInArray = findNoCodeFormDocument(child[i], formId, depth + 1);
          if (foundInArray) {
            return foundInArray;
          }
        }
      } else {
        var found = findNoCodeFormDocument(child, formId, depth + 1);
        if (found) {
          return found;
        }
      }
    }
    return null;
  }

  function noCodePageMap(form) {
    var pages = catalogArray(form && form.pages);
    var map = {};
    for (var i = 0; i < pages.length; i++) {
      var page = pages[i] || {};
      var id = trim(page.pageTechName || page.id || page.name);
      if (!id.length) {
        continue;
      }
      map[id] = {
        id: id,
        name: trim(page.name || page.title || id)
      };
    }
    return map;
  }

  function flattenNoCodeFormElements(form) {
    var elements = [];
    var ids = {};
    var pageMap = noCodePageMap(form);
    var walk = function (value, parentId, depth) {
      if (!value || typeof value !== "object" || depth > 16) {
        return;
      }
      if (Object.prototype.toString.call(value) === "[object Array]") {
        for (var ai = 0; ai < value.length; ai++) {
          walk(value[ai], parentId, depth + 1);
        }
        return;
      }
      var id = trim(value.id || value._id);
      var type = trim(value.type || value.ctype);
      var config = value.config && typeof value.config === "object" ? value.config : {};
      var effectiveParent = trim(value.parentRef || value.parentId || parentId);
      if (id.length && !ids[id] && (type.length || Object.keys(config).length || effectiveParent.length)) {
        var pageId = trim(config.page || value.pageId || value.page);
        var page = pageMap[pageId] || { id: pageId, name: pageId };
        elements.push({
          id: id,
          name: trim(value.name || config.label || config.title || type || id),
          type: type,
          parentElementId: effectiveParent,
          pageId: page.id || "",
          pageName: page.name || ""
        });
        ids[id] = true;
        effectiveParent = id;
      }
      var childKeys = ["children", "items", "columns", "questions", "blocks", "formulaire", "flows"];
      for (var ci = 0; ci < childKeys.length; ci++) {
        var child = value[childKeys[ci]];
        if (child && typeof child === "object") {
          walk(child, effectiveParent, depth + 1);
        }
      }
    };
    walk(form && form.formulaire, "", 0);
    walk(form && form.flows, "", 0);
    return elements;
  }

  // The No Code database tables a form is bound to, from the forms_config of its Baserow sources and saves ("table_id",
  // the path workspace~>base~>table, and "table_id_int"): [{id, name, base}], each table once, at most 12.
  function noCodeFormBaserowTables(doc) {
    var tables = [];
    var seen = {};
    function add(config) {
      if (typeof config === "string") {
        try { config = JSON.parse(config); } catch (_ignoreBadConfig) { return; }
      }
      if (!config || typeof config !== "object") {
        return;
      }
      var id = trim(config.table_id_int);
      var path = trim(config.table_id);
      if (!/^\d+$/.test(id) && /^\d+$/.test(path)) {
        id = path;
        path = "";
      }
      if (!/^\d+$/.test(id) || seen[id] || tables.length >= 12) {
        return;
      }
      seen[id] = true;
      var parts = path.split("~>");
      tables.push({ id: id, name: parts.length >= 3 ? parts[2] : "", base: parts.length >= 3 ? parts[1] : "" });
    }
    function walk(value, depth) {
      if (!value || typeof value !== "object" || depth > 40) {
        return;
      }
      if (Array.isArray(value)) {
        for (var i = 0; i < value.length; i++) {
          walk(value[i], depth + 1);
        }
        return;
      }
      for (var key in value) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
          continue;
        }
        if (key === "forms_config") {
          add(value[key] && typeof value[key] === "object" && typeof value[key].str === "string" ? value[key].str : value[key]);
        } else {
          walk(value[key], depth + 1);
        }
      }
    }
    walk(doc, 0);
    return tables;
  }

  // The tables of the application the panel has open, for the turn context: read once per form revision (kept in the
  // conversation state), [] without an open application or when it cannot be read.
  function noCodeBoundTables(state, options) {
    var formId = firstOptionValue(options, ["currentFormId", "nocodeCurrentFormId", "formId", "applicationId", "currentApplicationId"]);
    if (!formId.length) {
      return [];
    }
    var revision = firstOptionValue(options, ["currentFormRevision", "formRevision"]);
    var kept = state.nocodeBoundTables;
    if (kept && kept.formId === formId && revision.length && kept.revision === revision && Array.isArray(kept.tables)) {
      return kept.tables;
    }
    try {
      var doc = findNoCodeFormDocument(sequencePayload(callLocalSequence("C8Oforms", "APIV2_getDocument", { id: formId })), formId, 0);
      var tables = doc ? noCodeFormBaserowTables(doc) : [];
      state.nocodeBoundTables = { formId: formId, revision: revision.length ? revision : trim(doc && doc._rev), tables: tables };
      return tables;
    } catch (_ignoreBoundTables) {
      return [];
    }
  }

  // The outline of the application the panel has open (lib_ConvertigoMCP nocode-form-get outline "app", an MCP that has it, and
  // later): its tables with their columns, primary field and rows, and for each page the data it shows, its inputs and
  // what each button does. Read once per form revision with the No Code token of the user and kept in the conversation
  // state; [] without an open application, a token, or an MCP that gives it (the bound tables are named then).
  // test-nocode 10/12: without it, the first turn after Flash read the same revision whole 6 times (about 100 s).
  var NOCODE_OUTLINE_MAX_CHARS = 7000;

  function noCodeOutlineLines(value) {
    var items = catalogArray(value);
    if (!items.length && typeof value === "string") {
      items = value.split("\n");
    }
    var out = [];
    var size = 0;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var line = trim(item && typeof item === "object" ? (item.text || item.value || item.str || "") : item);
      if (!line.length) {
        continue;
      }
      if (size + line.length > NOCODE_OUTLINE_MAX_CHARS) {
        out.push("(outline cut: read the other parts with nocode-form-get outline \"app\")");
        break;
      }
      out.push(line);
      size += line.length + 1;
    }
    return out;
  }

  function noCodeAppOutline(state, options) {
    var formId = firstOptionValue(options, ["currentFormId", "nocodeCurrentFormId", "formId", "applicationId", "currentApplicationId"]);
    if (!formId.length) {
      return [];
    }
    var revision = firstOptionValue(options, ["currentFormRevision", "formRevision"]);
    var kept = state.nocodeAppOutline;
    if (kept && kept.formId === formId && revision.length && kept.revision === revision && Array.isArray(kept.lines)) {
      return kept.lines;
    }
    try {
      var handle = noCodeMcpTokenHandle(options);
      var token = handle.length ? sharedSecretGet(handle) : "";
      if (!token.length) {
        return [];
      }
      var payload = sequencePayload(callLocalSequence("lib_ConvertigoMCP", "tools_nocode_form_get", {
        token: token,
        id: formId,
        outline: "app",
        __nolog: "true"
      }));
      var lines = noCodeOutlineLines(payload && payload.appOutline);
      if (!lines.length) {
        return [];
      }
      state.nocodeAppOutline = { formId: formId, revision: revision.length ? revision : trim(payload.rev), lines: lines };
      return lines;
    } catch (_ignoreOutline) {
      return [];
    }
  }

  function loadNoCodeFormDetails(formId) {
    formId = trim(formId);
    if (!formId.length) {
      return {
        form: null,
        pages: [],
        elements: []
      };
    }
    var response = callLocalSequence("C8Oforms", "APIV2_getDocument", {
      id: formId
    });
    var payload = sequencePayload(response);
    var doc = findNoCodeFormDocument(payload, formId, 0);
    if (!doc) {
      return {
        form: null,
        pages: [],
        elements: []
      };
    }
    var pages = [];
    var map = noCodePageMap(doc);
    for (var key in map) {
      if (Object.prototype.hasOwnProperty.call(map, key)) {
        pages.push(map[key]);
      }
    }
    var elements = flattenNoCodeFormElements(doc);
    var tables = noCodeFormBaserowTables(doc);
    return {
      form: {
        id: trim(doc._id || doc.id || formId),
        name: trim(doc.name || doc.title || formId),
        revision: trim(doc._rev || doc.rev),
        description: trim(doc.description),
        // What the panel's suggestions of the state of the application read: whether the draft was published (never,
        // published, changed since), and how many pages, fields and bound No Code tables it has.
        publication: noCodeFormPublication(doc),
        pageCount: pages.length,
        elementCount: elements.length,
        tableCount: tables.length,
        // its lists and whether a detail page opens their rows (the suggestion "add a detail page")
        lists: noCodeFormLists(doc, map)
      },
      pages: pages,
      elements: elements,
      tables: tables
    };
  }

  // The lists of a draft (its grids, with their page) and whether it has a detail page: a page, a flow or a button named
  // as one, as nocode-app-create and the users name them ("Détail de l'abonnement", "Voir le détail", "Details").
  var NOCODE_DETAIL_NAME = /d[\u00e9e]tail|\bdetails?\b|dettagli|detalle|\bfiche\b/i;
  function noCodeFormLists(doc, pageMap) {
    var items = catalogArray(doc && doc.formulaire);
    var lists = [];
    var detail = false;
    for (var i = 0; i < items.length; i++) {
      var item = items[i] || {};
      var type = trim(item.type || item.ctype).toLowerCase();
      var config = item.config && typeof item.config === "object" ? item.config : {};
      if (/^(grid|datagrid|data_grid|list)$/.test(type)) {
        var page = pageMap[trim(config.page)] || {};
        lists.push(trim(page.name || config.page || item.name));
      } else if (/button/.test(type) && NOCODE_DETAIL_NAME.test(trim(config.label || config.text || config.title || item.label || item.name))) {
        detail = true;
      }
    }
    for (var key in pageMap) {
      if (Object.prototype.hasOwnProperty.call(pageMap, key) && NOCODE_DETAIL_NAME.test(key + " " + trim(pageMap[key].name))) {
        detail = true;
      }
    }
    var flows = catalogArray(doc && doc.flows);
    for (var f = 0; f < flows.length; f++) {
      if (flows[f] && NOCODE_DETAIL_NAME.test(trim(flows[f].name))) {
        detail = true;
      }
    }
    return { count: lists.length, page: lists.length ? lists[0] : "", detail: detail };
  }

  // What the suggestions of the state of the open application read besides its document, once per catalog read (its
  // opening, another selection, the end of a turn that wrote), never per turn: the health of its draft as the editor of
  // C8Oforms checks it (APIV2_GetFormHealth, scope draft, kept by revision for the session) and the rows of its bound
  // tables (at most three, one row asked each, through the user's Baserow account). An older C8Oforms or a user without
  // Baserow leaves them out: the rules do without.
  function addNoCodeFormState(form, tables, options) {
    form.health = noCodeFormHealth(form.id);
    form.tables = noCodeTableRows(tables, options);
  }

  function noCodeFormHealth(formId) {
    try {
      var payload = sequencePayload(callLocalSequence("C8Oforms", "APIV2_GetFormHealth", { id: formId, scope: "draft" }));
      var worst = trim(findCatalogValue(payload, ["worst"], 0));
      if (!worst.length) {
        return null;
      }
      var counts = findCatalogValue(payload, ["counts"], 0) || {};
      return { worst: worst, problems: (Number(counts.blocking) || 0) + (Number(counts.error) || 0) };
    } catch (_noFormHealth) {
      return null;
    }
  }

  function noCodeTableRows(tables, options) {
    var out = [];
    if (!tables || !tables.length) {
      return out;
    }
    var handle = noCodeMcpTokenHandle(options);
    var token = handle.length ? sharedSecretGet(handle) : "";
    if (!token.length) {
      return out;
    }
    for (var i = 0; i < tables.length && i < 3; i++) {
      try {
        var payload = sequencePayload(callLocalSequence("lib_ConvertigoMCP", "tools_nocode_baserow_rows_list", {
          token: token,
          table: String(tables[i].id),
          size: "1",
          __nolog: "true"
        }));
        var total = findCatalogValue(payload, ["total"], 0);
        if (trim(findCatalogValue(payload, ["status"], 0)) === "ok" && total !== null && String(total).length && isFinite(Number(total))) {
          out.push({ id: tables[i].id, name: trim(tables[i].name), rows: Number(total) });
        }
      } catch (_noTableRows) {}
    }
    return out;
  }

  // A table a form is bound to by its id alone has no name in its forms_config (the applications Flash and
  // nocode-app-create make bind theirs so): it gets the name the user's Baserow catalog gives that id, read by the same
  // catalog call. test-nocode 11/12: the suggestion said "La table « 7143 » est vide" on an application Flash created.
  function nameNoCodeFormTables(tables, catalogTables) {
    if (!tables || !tables.length || !catalogTables || !catalogTables.length) {
      return;
    }
    var names = {};
    for (var i = 0; i < catalogTables.length; i++) {
      var entry = catalogTables[i] || {};
      var id = trim(entry.id != null ? entry.id : entry.tableId);
      var name = trim(entry.name || entry.tableName);
      if (id.length && name.length && !Object.prototype.hasOwnProperty.call(names, id)) {
        names[id] = name;
      }
    }
    for (var j = 0; j < tables.length; j++) {
      var table = tables[j];
      if (table && !trim(table.name).length && Object.prototype.hasOwnProperty.call(names, trim(table.id))) {
        table.name = names[trim(table.id)];
      }
    }
  }

  // The publication of a draft, as C8Oforms keeps it on the document: { status: never | published | changed, version }.
  function noCodeFormPublication(doc) {
    var publication = doc && doc.publication && typeof doc.publication === "object" ? doc.publication : null;
    var status = publication ? trim(publication.status) : "";
    return {
      status: status.length ? status : "unknown",
      version: publication && status !== "never" ? trim(publication.version) : ""
    };
  }

  function loadNoCodeBaserowCatalog(options) {
    var payload = {};
    for (var attempt = 0; attempt < 2; attempt++) {
      var handle = noCodeMcpTokenHandle(options);
      var token = handle.length ? sharedSecretGet(handle) : "";
      if (!token.length) {
        return {
          status: "auth_required",
          workspaces: [],
          bases: [],
          tables: []
        };
      }
      var response = callLocalSequence("lib_ConvertigoMCP", "tools_nocode_baserow_catalog_list", {
        token: token,
        includeColumns: "false",
        __nolog: "true"
      });
      payload = sequencePayload(response);
      // C8Oforms refused the token the session kept: forget it and ask once more with the token resolved again.
      if (trim(payload.status) !== "auth_required") {
        break;
      }
      forgetNoCodeMcpToken(options, token);
    }
    return {
      status: trim(payload.status || "ok") || "ok",
      workspaces: catalogArray(findCatalogValue(payload, ["workspaces"], 0)),
      bases: catalogArray(findCatalogValue(payload, ["bases", "applications", "databases"], 0)),
      tables: catalogArray(findCatalogValue(payload, ["tables"], 0)),
      error: payload.error || null
    };
  }

  function noCodeContextCatalogFromScope(scope) {
    var refused = bridgeCallerRefusal() || noCodeAgentRefusal();
    if (refused !== null) {
      refused.forms = [];
      refused.pages = [];
      refused.elements = [];
      refused.baserow = { status: "unavailable", workspaces: [], bases: [], tables: [] };
      refused.errors = [{ scope: "access", message: refused.error.message }];
      return refused;
    }
    var names = ["userId", "workspaceRoot", "agentProfile", "skillProfile", "formId"];
    var options = {};
    for (var i = 0; i < names.length; i++) {
      options[names[i]] = sequenceScopeValue(scope, names[i]);
    }
    // the forms and the token of the user of the session, never of a user the page names
    options = withCallerUserId(options);
    if (!trim(options.agentProfile).length) {
      options.agentProfile = "nocode";
    }
    if (!trim(options.skillProfile).length) {
      options.skillProfile = "nocode";
    }
    var forms = [];
    var details = {
      form: null,
      pages: [],
      elements: []
    };
    var baserow = {
      status: "unavailable",
      workspaces: [],
      bases: [],
      tables: []
    };
    var errors = [];
    try {
      forms = listNoCodeForms(options);
    } catch (formListError) {
      errors.push({
        scope: "forms",
        message: String(formListError)
      });
    }
    try {
      details = loadNoCodeFormDetails(options.formId);
      // the suggestions of the state of the application read it: once per opening or revision of the form, never per turn
      var publication = noCodeSelectedFormPublication(details.form, forms);
      if (details.form && publication) {
        details.form.publication = publication;
      }
      if (details.form) {
        addNoCodeFormState(details.form, details.tables || [], options);
      }
    } catch (formDetailsError) {
      errors.push({
        scope: "form",
        message: String(formDetailsError)
      });
    }
    try {
      baserow = loadNoCodeBaserowCatalog(options);
    } catch (baserowError) {
      baserow = {
        status: "failed",
        workspaces: [],
        bases: [],
        tables: []
      };
      errors.push({
        scope: "baserow",
        message: String(baserowError)
      });
    }
    if (details.form) {
      nameNoCodeFormTables(details.form.tables, baserow.tables);
    }
    return {
      ok: errors.length === 0 || forms.length > 0 || baserow.tables.length > 0,
      status: errors.length ? "partial" : "ready",
      requestedFormId: trim(options.formId),
      forms: forms,
      selectedForm: details.form,
      pages: details.pages,
      elements: details.elements,
      baserow: baserow,
      errors: errors
    };
  }

  // ---- Flash mode of the No Code panel: the first request of a conversation in one call of the form generator ----
  // With the Flash switch of the Tigo panel on, the first message of a new No Code conversation goes to AgentFlashForm
  // instead of an agent turn. It runs the generator of lib_ConvertigoMCP (nocode_form_generate) with the No Code token
  // of the user of the session, as the context catalog does, and the user's own gateway key where the server gives one
  // per user (the handle an agent turn gets; never the server key then). The generator answers running with a jobId past
  // the budget of one call: the panel calls again with the jobId. A created form or application starts a conversation:
  // its transcript keeps the request and what Flash did, and the first agent turn of the conversation gets a note of it.
  var FLASH_GENERATOR_PROJECT = "lib_ConvertigoMCP";
  var FLASH_GENERATOR_SEQUENCE = "nocode_form_generate";

  function flashNumber(value) {
    var n = Number(value);
    return isFinite(n) ? n : 0;
  }

  // The tables of the No Code database the user designated in the context selector, as the generator reads them.
  function flashBaseTables(token, baseId) {
    var payload = sequencePayload(callLocalSequence("lib_ConvertigoMCP", "tools_nocode_baserow_catalog_list", {
      token: token,
      includeColumns: "true",
      databaseId: trim(baseId),
      __nolog: "true"
    }));
    var tables = catalogArray(findCatalogValue(payload, ["tables"], 0));
    var out = [];
    for (var i = 0; i < tables.length && out.length < 12; i++) {
      var t = tables[i] || {};
      var columns = catalogArray(t.columns || t.fields);
      var cols = [];
      for (var j = 0; j < columns.length && cols.length < 40; j++) {
        var c = columns[j] || {};
        var choices = catalogArray(c.options || c.select_options || c.choices);
        var values = [];
        for (var k = 0; k < choices.length && values.length < 20; k++) {
          var o = choices[k];
          values.push(trim(o && typeof o === "object" ? (o.value || o.name || o.label) : o));
        }
        cols.push({ name: trim(c.name), type: trim(c.type), options: values });
      }
      out.push({ id: t.id, path: trim(t.path || t.name), columns: cols });
    }
    return out;
  }

  // What the panel shows of the generator's answer (never the reduced form, the spec or a key).
  // The tables of a data application Flash created: [{id, name, created, rows, columns}] (ids as text), at most 12; created
  // false for a table it reused, rows when the generator counted them (an MCP with the outline of an application).
  function flashTableList(value) {
    var list = Array.isArray(value) ? value : [];
    var out = [];
    for (var i = 0; i < list.length && out.length < 12; i++) {
      var t = list[i] || {};
      if (trim(t.id).length) {
        var table = { id: trim(t.id), name: trim(t.name), created: t.created !== false };
        if (t.rows !== null && typeof t.rows !== "undefined" && isFinite(Number(t.rows))) {
          table.rows = Number(t.rows);
        }
        if (Array.isArray(t.columns)) {
          table.columns = t.columns.slice(0, 40).map(function (c) { return trim(c); });
        }
        out.push(table);
      }
    }
    return out;
  }

  // The entities of the spec Flash wrote: [{name, fields ("Name:type*"), screens}], at most 4 of 40 fields each.
  function flashEntities(value) {
    var list = Array.isArray(value) ? value : [];
    var out = [];
    for (var i = 0; i < list.length && out.length < 4; i++) {
      var e = list[i] || {};
      out.push({
        name: trim(e.name),
        fields: (Array.isArray(e.fields) ? e.fields : []).slice(0, 40).map(function (f) { return trim(f); }),
        screens: (Array.isArray(e.screens) ? e.screens : []).slice(0, 6).map(function (x) { return trim(x); })
      });
    }
    return out;
  }

  // The model the generator wrote with (lib_ConvertigoMCP nocode_form_generate: the panel's model when Flash knows it,
  // else its default; Mistral Large 4 when the gateway refused or failed on the chosen one).
  function flashModelFallback(value) {
    if (!value || typeof value !== "object" || !trim(value.from).length) {
      return null;
    }
    return { from: trim(value.from), to: trim(value.to), reason: trim(value.reason).substring(0, 240) };
  }

  function flashAnswer(payload) {
    var status = trim(payload.status) || "error";
    var summary = payload.summary || {};
    var usage = payload.usage || {};
    var error = payload.error || null;
    return {
      ok: status === "created" || status === "running" || status === "declined",
      status: status,
      jobId: trim(payload.jobId),
      stage: trim(payload.stage),
      attempts: flashNumber(payload.attempts),
      elapsedMs: flashNumber(payload.elapsedMs),
      durationMs: flashNumber(payload.durationMs),
      route: trim(payload.route) || "form",
      formId: trim(payload.id),
      formName: trim(summary.name),
      pages: flashNumber(summary.pages),
      fields: flashNumber(summary.fields),
      sections: flashNumber(summary.sections),
      tables: flashNumber(summary.tables),
      base: trim(summary.base),
      baseId: trim(payload.base && payload.base.id),
      baseCreated: !!(payload.base && payload.base.created === true),
      baseInsteadOf: trim(payload.base && payload.base.insteadOf),
      baseNote: trim(payload.baseNote).substring(0, 600),
      tableList: flashTableList(payload.tables),
      entities: flashEntities(payload.entities),
      language: trim(summary.language),
      kind: trim(payload.kind),
      reason: trim(payload.reason),
      reasoning: trim(payload.reasoning),
      model: trim(payload.model || usage.model),
      modelLabel: trim(payload.modelLabel),
      modelFallback: flashModelFallback(payload.modelFallback),
      costUsd: flashNumber(usage.cost),
      requests: flashNumber(usage.requests),
      inputTokens: flashNumber(usage.inputTokens),
      cachedTokens: flashNumber(usage.cachedTokens),
      outputTokens: flashNumber(usage.outputTokens),
      keySource: trim(usage.keySource),
      error: error ? { code: trim(error.code), message: trim(error.message || error) } : null
    };
  }

  var FLASH_TEXTS = {
    fr: { form: "le formulaire", app: "l’application", created: "⚡ Flash a créé {what} « {name} » en {seconds} s{model} : {detail}. Il est ouvert dans l’éditeur.", createdApp: "⚡ Flash a créé {what} « {name} » en {seconds} s{model} : {detail}. Elle est ouverte dans l’éditeur.", model: " avec {model}",
      page1: "1 page", pages: "{n} pages", field1: "1 champ", fields: "{n} champs", table1: "1 table", tables: "{n} tables", base: " dans la base no-code « {base} »" },
    en: { form: "the form", app: "the application", created: "⚡ Flash created {what} \"{name}\" in {seconds} s{model}: {detail}. It is open in the editor.", model: " with {model}",
      page1: "1 page", pages: "{n} pages", field1: "1 field", fields: "{n} fields", table1: "1 table", tables: "{n} tables", base: " in the no-code database \"{base}\"" },
    es: { form: "el formulario", app: "la aplicación", created: "⚡ Flash creó {what} «{name}» en {seconds} s{model}: {detail}. Está abierto en el editor.", createdApp: "⚡ Flash creó {what} «{name}» en {seconds} s{model}: {detail}. Está abierta en el editor.", model: " con {model}",
      page1: "1 página", pages: "{n} páginas", field1: "1 campo", fields: "{n} campos", table1: "1 tabla", tables: "{n} tablas", base: " en la base de datos no-code «{base}»" },
    it: { form: "il modulo", app: "l’applicazione", created: "⚡ Flash ha creato {what} «{name}» in {seconds} s{model}: {detail}. È aperto nell’editor.", createdApp: "⚡ Flash ha creato {what} «{name}» in {seconds} s{model}: {detail}. È aperta nell’editor.", model: " con {model}",
      page1: "1 pagina", pages: "{n} pagine", field1: "1 campo", fields: "{n} campi", table1: "1 tabella", tables: "{n} tabelle", base: " nel database no-code «{base}»" }
  };

  function flashFill(text, values) {
    var out = String(text);
    for (var key in values) {
      if (Object.prototype.hasOwnProperty.call(values, key)) {
        out = out.split("{" + key + "}").join(String(values[key]));
      }
    }
    return out;
  }

  // What the summary of Flash says, for the panel to write it in its language when the conversation is reopened.
  function flashSummaryFacts(answer) {
    return { kind: "flash", route: answer.route === "app" ? "app" : "form", name: String(answer.formName || answer.formId || ""),
      seconds: Math.max(1, Math.round((Number(answer.durationMs) || 0) / 1000)), model: String(answer.modelLabel || answer.model || ""),
      pages: Number(answer.pages) || 0, fields: Number(answer.fields) || 0, tables: Number(answer.tables) || 0, base: String(answer.base || "") };
  }

  // The answer of the conversation's first turn, in the user's language: what Flash created.
  function flashSummaryText(answer, language) {
    var texts = FLASH_TEXTS[language] || FLASH_TEXTS.fr;
    var count = function (n, one, many) { return n === 1 ? texts[one] : flashFill(texts[many], { n: n }); };
    var isApp = answer.route === "app";
    var detail = count(answer.pages, "page1", "pages") + ", " + (isApp
      ? count(answer.tables, "table1", "tables") + (answer.base.length ? flashFill(texts.base, { base: answer.base }) : "")
      : count(answer.fields, "field1", "fields"));
    var model = answer.modelLabel || answer.model;
    // "application" is feminine in French, Spanish and Italian: its sentence agrees (createdApp)
    return flashFill((isApp && texts.createdApp) || texts.created, { what: texts[isApp ? "app" : "form"], name: answer.formName || answer.formId,
      seconds: Math.max(1, Math.round(answer.durationMs / 1000)), detail: detail, model: model ? flashFill(texts.model, { model: model }) : "" });
  }

  // Where the data of an application Flash created lives: its database, and each table as it is: new and empty, or reused
  // with the rows it already held (test-nocode 10/12: "new and empty tables" was said of a table an earlier application
  // of the same name had filled).
  function flashDataNote(answer) {
    if (answer.route !== "app" || !answer.tableList || !answer.tableList.length) {
      return "";
    }
    var tables = answer.tableList.map(function (t) {
      var state = t.created === false
        ? "reused, " + (typeof t.rows === "number" ? t.rows + " row" + (t.rows === 1 ? "" : "s") + " already in it" : "it may already hold rows")
        : "new" + (typeof t.rows === "number" && t.rows === 0 ? ", empty" : "");
      return t.name + " (table id " + t.id + ", " + state + (t.columns && t.columns.length ? "; columns " + t.columns.join(", ") : "") + ")";
    });
    var allNew = answer.tableList.every(function (t) { return t.created !== false && (typeof t.rows !== "number" || t.rows === 0); });
    return "Its data is in the no-code database \"" + answer.base + "\"" + (answer.baseId.length ? " (id " + answer.baseId + ")" : "") +
      (answer.baseInsteadOf && answer.baseInsteadOf.length ? ", a base of its own: " + (answer.baseNote || "\"" + answer.baseInsteadOf + "\" holds the tables of another application") : "") +
      ", in " + tables.join(", ") + "; use these ids for its data, with no catalog search" + (allNew ? " and no read of the empty tables before adding rows" : "") + ". ";
  }

  // The entities, fields and screens of the spec Flash wrote, in one line.
  function flashSpecNote(answer) {
    if (answer.route !== "app" || !answer.entities || !answer.entities.length) {
      return "";
    }
    return "Flash wrote it from this spec (fields as Name:type, * mandatory, the first text field is the primary field): " + answer.entities.map(function (e) {
      return e.name + " [" + e.fields.join(", ") + "]" + (e.screens.length ? " with screens " + e.screens.join(", ") : "");
    }).join("; ") + ". Flash writes no row. ";
  }

  // What the agent learns at the first turn of the conversation (once, see sendMessage).
  function flashAgentNote(answer, request) {
    var isApp = answer.route === "app";
    var model = answer.modelLabel || answer.model;
    return "[Context from the Tigo panel, not typed by the user: before this turn, the Flash mode of the panel created the No Code " +
      (isApp ? "data application" : "form") + " \"" + (answer.formName || answer.formId) + "\" (id " + answer.formId + ", " + answer.pages + " pages, " +
      (isApp ? answer.tables + " tables in the no-code database" + (answer.base.length ? " \"" + answer.base + "\"" : "") : answer.fields + " fields") +
      ") from the user's request \"" + request.replace(/\s+/g, " ").substring(0, 600) + "\"" + (model ? ", with " + model : "") + ". It is valid, saved and open in the editor. " +
      flashSpecNote(answer) + flashDataNote(answer) +
      "Its outline (tables, the data, inputs and buttons of each page) is in the turn context: start from it, read with nocode-form-get only the parts you need, " +
      "and change it with nocode-form-edit; never create it again.]";
  }

  // A created form or application starts a conversation of the user: its transcript keeps the request and Flash's
  // answer, the panel sends the next messages to it. "" when it could not be written (the panel then starts one as usual).
  function recordFlashConversation(options, request, answer) {
    try {
      var stateOptions = {
        userId: options.userId,
        workspaceRoot: options.workspaceRoot,
        provider: options.provider,
        model: options.model,
        reasoningEffort: options.reasoning,
        agentProfile: "nocode",
        skillProfile: "nocode",
        language: options.language,
        userQuestion: request
      };
      // The user's spare Vibe (prewarmNoCodeConversation) becomes the process of this conversation, as it does for a new
      // conversation's first message: Flash takes its id. test-nocode 11/12: the first turn after Flash started a process
      // of its own (18.8 s, and a user_limit stop of another conversation) beside a live spare, which only a message
      // without a conversation id could take, and Flash had made that id.
      var prewarmed = "";
      try {
        prewarmed = takePrewarmedConversation(stateOptions);
      } catch (_ignoreFlashPrewarm) {
        prewarmed = "";
      }
      if (prewarmed.length) {
        stateOptions.threadid = prewarmed;
      }
      var state = ensureState(createState(stateOptions));
      var language = normalizeAssistantLanguage(state.language) || "fr";
      var summary = flashSummaryText(answer, language);
      state.userQuestion = request;
      state.lastUserMessage = request;
      state.answer = summary;
      state.answerIsFinal = true;
      state.status = "completed";
      state.flashNote = flashAgentNote(answer, request);
      // what Flash ran: the model it wrote with (not always the panel's), its effort, its gateway usage; and what it
      // created (formId, formName, route), which stays the application of the conversation (flashConversationContext)
      state.flash = { model: answer.model, modelLabel: answer.modelLabel, requestedModel: trim(options.model), modelFallback: answer.modelFallback,
        reasoning: answer.reasoning, durationMs: answer.durationMs, requests: answer.requests, inputTokens: answer.inputTokens,
        cachedTokens: answer.cachedTokens, outputTokens: answer.outputTokens, costUsd: answer.costUsd, keySource: answer.keySource,
        formId: answer.formId, formName: answer.formName, route: answer.route === "app" ? "app" : "form" };
      // The conversation is about the application Flash created, from its creation: test-nocode 11/12, a Flash conversation
      // reopened after a reload, before any agent turn, had no application ("Contexte non enregistré", its input greyed)
      // and the conversations of its application did not list it.
      state.nocodeContext = flashConversationContext(state);
      state.updatedAt = now();
      appendTranscript(state, "user", request, "flash");
      // the facts too: a reopened conversation says them in the language of its panel, not the one of the creation
      appendTranscript(state, "assistant", summary, "flash", flashSummaryFacts(answer));
      // the request Flash answered is the first of the list of the application it made (no agent turn notes it); the
      // conversation is recorded whatever the list does
      try {
        noteNoCodeCreation(state, answer.formId, request);
      } catch (_listNotNoted) {}
      saveState(state);
      if (prewarmed.length) {
        claimFlashPrewarm(state, stateOptions);
      }
      return state.threadid;
    } catch (flashRecordError) {
      try { log.warn("(lib_ConvertigoAssistant) Flash conversation not recorded: " + String(flashRecordError)); } catch (_ignoreNoLog) {}
      return "";
    }
  }

  // The spare Flash took is this conversation's process from now on: a start without the prewarm mark, in the background,
  // tells the Bridge so (it answers already_running and applies the conversation's idle time instead of the prewarm's).
  // Left as a spare, the next spare the panel asks for would replace it (the Bridge keeps one per user). The next spare
  // starts with the conversation's first message, or when the panel asks for one (a new conversation, a reload).
  function claimFlashPrewarm(state, options) {
    try {
      var provider = normalizeProvider(state.provider);
      bridgeCall(state, providerSequence(provider, "start"), agentStartPayload(state, options, provider, false), 90000, true);
      sendMark("prewarm/flash");
    } catch (_ignoreFlashClaim) {}
  }

  function flashFormFromScope(scope) {
    var refused = bridgeCallerRefusal() || noCodeAgentRefusal();
    if (refused !== null) {
      return refused;
    }
    var names = ["userId", "workspaceRoot", "request", "jobId", "language", "baseId", "reasoning", "provider", "model"];
    var options = {};
    for (var i = 0; i < names.length; i++) {
      options[names[i]] = sequenceScopeValue(scope, names[i]);
    }
    // the user of the session, never a user the page names
    options = withCallerUserId(options);
    options.agentProfile = "nocode";
    options.skillProfile = "nocode";
    var request = trim(options.request);
    var jobId = trim(options.jobId);
    if (!request.length) {
      return { ok: false, status: "error", error: { code: "missing_request", message: "Describe the form to create." } };
    }
    // The gateway key: the user's own where the server gives one per user, as for an agent turn on the Convertigo gateway.
    var keyHandle = "";
    if (userGatewayKeysOn(options)) {
      var key = userGatewayKeyHandle({ userId: options.userId }, true, GATEWAY_KEY_TURN_MARGIN_MS);
      if (!key.ok) {
        return { ok: false, status: "error", error: { code: key.code, message: "Your Tigo key could not be obtained." } };
      }
      keyHandle = key.handle;
    }
    var payload = {};
    for (var attempt = 0; attempt < 2; attempt++) {
      var handle = noCodeMcpTokenHandle(options);
      var token = handle.length ? sharedSecretGet(handle) : "";
      if (!token.length) {
        return { ok: false, status: "auth_required", error: { code: "auth_required", message: "No No Code token for this account." } };
      }
      var vars = { token: token, userId: trim(options.userId), mode: "create", __nolog: "true" };
      if (keyHandle.length) {
        vars.gatewayKeyHandle = keyHandle;
      }
      if (jobId.length) {
        vars.jobId = jobId;
      } else {
        vars.request = request;
        if (trim(options.language).length) {
          vars.language = trim(options.language);
        }
        if (trim(options.reasoning).length) {
          vars.reasoning = trim(options.reasoning);
        }
        // the panel's model: the generator writes with it when it knows it, else with its default
        if (trim(options.model).length) {
          vars.model = trim(options.model);
        }
        if (trim(options.baseId).length) {
          try {
            var tables = flashBaseTables(token, options.baseId);
            if (tables.length) {
              vars.tables = JSON.stringify(tables);
            }
          } catch (_ignoreFlashTables) {}
        }
      }
      payload = sequencePayload(callLocalSequence(FLASH_GENERATOR_PROJECT, FLASH_GENERATOR_SEQUENCE, vars)) || {};
      // a token C8Oforms refused before anything was generated: forget it and start again with a new one
      if (jobId.length || trim(payload.error && payload.error.code) !== "auth_required" || trim(payload.attempts).length) {
        break;
      }
      forgetNoCodeMcpToken(options, token);
    }
    var answer = flashAnswer(payload);
    if (answer.status === "created" && answer.formId.length) {
      answer.threadid = recordFlashConversation(options, request, answer);
    }
    return answer;
  }

  function normalizeWorkspaceRootPath(value) {
    var text = trim(value);
    if (!text.length) {
      return "";
    }
    var root = new File(text);
    var studioWorkspace = new File(root, ".metadata/.plugins/com.twinsoft.convertigo.studio");
    if (studioWorkspace.isDirectory()) {
      return filePath(studioWorkspace);
    }
    return filePath(root);
  }

  function engineWorkspaceRoot() {
    try {
      var workspace = normalizeWorkspaceRootPath(Packages.com.twinsoft.convertigo.engine.Engine.USER_WORKSPACE_PATH);
      if (workspace.length) {
        return workspace;
      }
    } catch (_ignoreEngineWorkspace) {}
    try {
      var propertyWorkspace = normalizeWorkspaceRootPath(System.getProperty("convertigo.cems.user_workspace_path"));
      if (propertyWorkspace.length) {
        return propertyWorkspace;
      }
    } catch (_ignoreEngineWorkspaceProperty) {}
    return "";
  }

  function workspaceRootFromProjectDir(projectDir) {
    if (projectDir === null || typeof projectDir === "undefined") {
      return "";
    }
    var dir = projectDir && projectDir.getParentFile ? projectDir : new File(String(projectDir));
    var parent = dir.getParentFile();
    if (parent === null) {
      return "";
    }
    var studioWorkspace = new File(parent, ".metadata/.plugins/com.twinsoft.convertigo.studio");
    if (studioWorkspace.isDirectory()) {
      return filePath(studioWorkspace);
    }
    if (String(parent.getName()) === "projects" && parent.getParentFile() !== null) {
      return filePath(parent.getParentFile());
    }
    return "";
  }

  function projectWorkspaceRoot(projectName) {
    var name = trim(projectName);
    if (!name.length) {
      return "";
    }
    try {
      var project = Packages.com.twinsoft.convertigo.engine.Engine.theApp.databaseObjectsManager.getProjectByName(name);
      if (project && project.getDirFile) {
        var workspace = workspaceRootFromProjectDir(project.getDirFile());
        if (workspace.length) {
          return workspace;
        }
      }
    } catch (_ignoreTargetProjectDir) {}
    try {
      var project2 = Packages.com.twinsoft.convertigo.engine.Engine.theApp.databaseObjectsManager.getProjectByName(name);
      if (project2 && project2.getDirPath) {
        var workspace2 = workspaceRootFromProjectDir(project2.getDirPath());
        if (workspace2.length) {
          return workspace2;
        }
      }
    } catch (_ignoreTargetProjectPath) {}
    return "";
  }

  function defaultWorkspaceRoot(projectName) {
    var engineWorkspace = engineWorkspaceRoot();
    if (engineWorkspace.length) {
      return engineWorkspace;
    }
    var targetWorkspace = projectWorkspaceRoot(projectName);
    if (targetWorkspace.length) {
      return targetWorkspace;
    }
    try {
      if (context && context.project && context.project.getDirFile) {
        var contextWorkspace = workspaceRootFromProjectDir(context.project.getDirFile());
        if (contextWorkspace.length) {
          return contextWorkspace;
        }
      }
    } catch (_ignoreProjectDir) {}
    return filePath(new File(System.getProperty("user.home"), "convertigo"));
  }

  function workspaceProjectName(options) {
    options = options || {};
    return trim(options.targetProject || options.projectName || options.projectId || options.primaryProject);
  }

  function resolveWorkspaceRoot(options) {
    options = options || {};
    var explicit = trim(options.workspaceRoot);
    if (explicit.length) {
      return normalizeWorkspaceRootPath(explicit);
    }
    return defaultWorkspaceRoot(workspaceProjectName(options));
  }

  function readTextFile(file) {
    if (!file.exists()) {
      return "";
    }
    return String(new java.lang.String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
  }

  function ensureDir(dir) {
    if (dir.exists()) {
      if (!dir.isDirectory()) {
        throw new Error("Path is not a directory: " + filePath(dir));
      }
      return;
    }
    if (!dir.mkdirs()) {
      throw new Error("Unable to create directory: " + filePath(dir));
    }
  }

  function ensureParentDir(file) {
    var parent = file.getParentFile();
    if (parent !== null) {
      ensureDir(parent);
    }
  }

  function writeTextFile(file, content) {
    ensureParentDir(file);
    var bytes = new java.lang.String(String(content || "")).getBytes(StandardCharsets.UTF_8);
    Files.write(file.toPath(), bytes);
  }

  function appendTextFile(file, content) {
    ensureParentDir(file);
    var bytes = new java.lang.String(String(content || "")).getBytes(StandardCharsets.UTF_8);
    Files.write(file.toPath(), bytes, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
  }

  function readJsonFile(file) {
    try {
      var text = trim(readTextFile(file));
      return text.length ? JSON.parse(text) : null;
    } catch (_ignoreReadJson) {
      return null;
    }
  }

  function writeJsonFile(file, value) {
    writeTextFile(file, JSON.stringify(value || {}, null, 2));
  }

  function deleteRecursively(file) {
    if (!file.exists()) {
      return true;
    }
    if (file.isDirectory()) {
      var children = file.listFiles();
      if (children !== null) {
        for (var i = 0; i < children.length; i++) {
          deleteRecursively(children[i]);
        }
      }
    }
    return file["delete"]();
  }

  function readEnvFile(file) {
    var values = {};
    if (!file.exists()) {
      return values;
    }
    var lines = readTextFile(file).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = trim(lines[i]);
      if (!line.length || line.indexOf("#") === 0) {
        continue;
      }
      if (line.indexOf("export ") === 0) {
        line = trim(line.substring(7));
      }
      var eq = line.indexOf("=");
      if (eq <= 0) {
        continue;
      }
      var key = trim(line.substring(0, eq));
      var value = trim(line.substring(eq + 1));
      if ((value.indexOf('"') === 0 && value.lastIndexOf('"') === value.length - 1) ||
          (value.indexOf("'") === 0 && value.lastIndexOf("'") === value.length - 1)) {
        value = value.substring(1, value.length - 1);
      }
      if (key.length) {
        values[key] = value;
      }
    }
    return values;
  }

  function encodeForm(params) {
    var parts = [];
    for (var key in params) {
      if (Object.prototype.hasOwnProperty.call(params, key)) {
        var value = params[key];
        if (value === null || typeof value === "undefined") {
          continue;
        }
        parts.push(
          String(URLEncoder.encode(String(key), "UTF-8")) + "=" +
          String(URLEncoder.encode(String(value), "UTF-8"))
        );
      }
    }
    return parts.join("&");
  }

  function readStream(stream) {
    if (stream === null || typeof stream === "undefined") {
      return "";
    }
    var reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8));
    var sb = new java.lang.StringBuilder();
    var line;
    while ((line = reader.readLine()) !== null) {
      if (sb.length() > 0) {
        sb.append("\n");
      }
      sb.append(line);
    }
    reader.close();
    return String(sb.toString());
  }

  var BRIDGE_SESSION_COOKIE_ATTR = "convertigo.assistant.bridge.session.";

  function bridgeSessionSlot(params) {
    return params && trim(params.__sequence) === "agent_events" ? "events" : "commands";
  }

  function bridgeSessionCacheFile(params, slot) {
    try {
      params = params || {};
      var workspaceRoot = trim(params.workspaceRoot);
      if (!workspaceRoot.length) {
        workspaceRoot = normalizeWorkspaceRootPath(Engine.USER_WORKSPACE_PATH);
      }
      var identity = trim(params.handle || params.conversationId);
      if (!identity.length) {
        identity = trim(params.userId) + "|" + trim(params.projectId) + "|settings";
      }
      // Events are long-polled: each reader (browser session) keeps its own Bridge session. Shared, the reads of a second
      // viewer of a running conversation queued behind the waits of the first one (the run pilot) on the same Bridge
      // context, up to 30 s each, and the opened conversation seemed frozen until the next agent event.
      if (slot === "events") {
        identity += "|" + callerSessionId();
      }
      var dir = new File(agentsDirectory(workspaceRoot), "assistant-bridge-sessions");
      return new File(dir, hashShort(identity) + "-" + slot + ".cookie");
    } catch (_ignoreBridgeCachePath) {
      return null;
    }
  }

  function callerSessionId() {
    try {
      var session = context && context.httpSession;
      return session && session.getId ? String(session.getId()) : "";
    } catch (_ignoreCallerSession) {
      return "";
    }
  }

  function bridgeSessionCookie(params, slot) {
    try {
      var session = context && context.httpSession;
      var value = session && session.getAttribute ? session.getAttribute(BRIDGE_SESSION_COOKIE_ATTR + slot) : null;
      var cookie = value === null || typeof value === "undefined" ? "" : trim(value);
      if (cookie.length) {
        return cookie;
      }
    } catch (_ignoreBridgeSession) {
      // Nested routed sequences can use a detached session wrapper; use the workspace fallback below.
    }
    try {
      var file = bridgeSessionCacheFile(params, slot);
      var stored = file === null || !file.exists() ? "" : storedSessionCookie(readTextFile(file));
      return stored;
    } catch (_ignoreBridgeSessionCache) {
      return "";
    }
  }

  var COOKIE_ATTRIBUTE_NAMES = { "path": true, "domain": true, "expires": true, "max-age": true, "secure": true,
    "httponly": true, "samesite": true, "partitioned": true, "priority": true };

  // The name=value pairs of cookies. setCookie: Set-Cookie values (one string, a comma-folded string or a list), the first
  // pair of each cookie, the rest being its attributes; else a stored Cookie line ("route=1; JSESSIONID=2").
  function cookiePairs(values, setCookie) {
    var list = [];
    if (values !== null && typeof values !== "undefined") {
      if (typeof values === "string" || (typeof java !== "undefined" && values instanceof java.lang.String)) {
        list = [String(values)];
      } else {
        for (var i = 0; i < values.length; i++) {
          list.push(values[i] === null || typeof values[i] === "undefined" ? "" : String(values[i]));
        }
      }
    }
    var pairs = [];
    list.forEach(function (value) {
      // a comma ends a folded cookie only before the next name=, not inside "expires=Sat, 21-Nov-26 ..."
      var cookies = setCookie ? value.split(/,\s*(?=[^;,=\s]+=)/) : [value];
      cookies.forEach(function (cookie) {
        var parts = cookie.split(";");
        for (var j = 0; j < (setCookie ? Math.min(parts.length, 1) : parts.length); j++) {
          var part = trim(parts[j]);
          var eq = part.indexOf("=");
          var name = eq > 0 ? trim(part.substring(0, eq)) : "";
          if (name.length && (setCookie || !COOKIE_ATTRIBUTE_NAMES[name.toLowerCase()])) {
            pairs.push({ name: name, value: trim(part.substring(eq + 1)) });
          }
        }
      });
    });
    return pairs;
  }

  // The Cookie line of a Bridge session: the given pairs over the base ones, by name, or "" without a JSESSIONID.
  function sessionCookieLine(base, pairs) {
    var order = [];
    var byName = {};
    base.concat(pairs).forEach(function (pair) {
      var key = pair.name.toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(byName, key)) {
        order.push(key);
      }
      byName[key] = pair.name + "=" + pair.value;
    });
    if (!Object.prototype.hasOwnProperty.call(byName, "jsessionid")) {
      return "";
    }
    return order.map(function (key) { return byName[key]; }).join("; ");
  }

  // What a Bridge answer sets: JSESSIONID and the cookies of a gateway in front of the engine (route, affinity), all sent
  // back with the next call. test-nocode answers route, c8o_affinity, then JSESSIONID: reading the first Set-Cookie only
  // kept nothing, and every call of the Bridge, the events read every 20 s, opened a session of its own (110 at once).
  function responseSessionCookie(header) {
    return sessionCookieLine([], cookiePairs(header, true));
  }

  function storedSessionCookie(text) {
    return sessionCookieLine([], cookiePairs(text, false));
  }

  function rememberBridgeSessionCookie(params, slot, header) {
    var answered = cookiePairs(header, true);
    // an answer that sets only some of them (a new JSESSIONID) keeps the others (the gateway's route)
    var cookie = answered.length ? sessionCookieLine(cookiePairs(bridgeSessionCookie(params, slot), false), answered) : "";
    if (!cookie.length) {
      return "";
    }
    try {
      var session = context && context.httpSession;
      if (session && session.setAttribute) {
        session.setAttribute(BRIDGE_SESSION_COOKIE_ATTR + slot, cookie);
      }
    } catch (_ignoreBridgeSession) {
      // The workspace cache below also covers routed sequences with detached session wrappers.
    }
    try {
      var file = bridgeSessionCacheFile(params, slot);
      if (file !== null) {
        writeTextFile(file, cookie + "\n");
        file.setReadable(false, false);
        file.setWritable(false, false);
        file.setReadable(true, true);
        file.setWritable(true, true);
      }
    } catch (_ignoreBridgeSessionCache) {
      // Falling back to the outer session preserves authoring if the workspace is read-only.
    }
    return cookie;
  }

  // lib_ConvertigoAgentBridge (js/agent_bridge_access.js) refuses its sequences to anonymous callers and accepts the
  // Assistant of this engine by this key. Same server store entry and same lock as the Bridge; memory only.
  var BRIDGE_CALLER_KEY_ENTRY = "lib_ConvertigoAgentBridge.callerKey.v1";
  var BRIDGE_CALLER_KEY_HEADER = "X-Convertigo-Agent-Bridge-Key";
  var BRIDGE_JSON_PATH = "/projects/" + DEFAULT_BRIDGE_PROJECT + "/.json";

  function bridgeCallerKey() {
    var store = sharedStorage();
    if (store === null) {
      return "";
    }
    var readOrCreate = function () {
      var key = store.get(BRIDGE_CALLER_KEY_ENTRY);
      if (key === null || typeof key === "undefined" || !String(key).length) {
        var bytes = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 32);
        new Packages.java.security.SecureRandom().nextBytes(bytes);
        key = String(Packages.java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes));
        store.set(BRIDGE_CALLER_KEY_ENTRY, key);
      }
      return String(key);
    };
    return String(new Packages.org.mozilla.javascript.Synchronizer(readOrCreate, store)());
  }

  // The Assistant reaches the agents only for its own users: the WEB_ADMIN of a desktop Studio (Eclipse or Electron), or
  // on a server WEB_ADMIN or an authenticated user (same rule as tigo_resources.js and AgentQuota). Without it, the caller key would turn every
  // Public Assistant sequence into an anonymous relay to the Bridge.
  function requireBridgeCaller() {
    var studio = isLocalStudio();
    try {
      if (Engine.authenticatedSessionManager.hasRole(context.httpSession, Packages.com.twinsoft.convertigo.engine.AuthenticatedSessionManager.Role.WEB_ADMIN)) {
        return;
      }
    } catch (_ignoreAdminRole) {}
    if (!studio) {
      try {
        if (trim(context.getAuthenticatedUser()).length) {
          return;
        }
      } catch (_ignoreAuthenticatedUser) {}
    }
    // Wording read by the Tigo UI (isStudioSessionAuthFailure renews the Studio session) and by the run drivers.
    throw new Error("authentication_required: " + (studio ? "A WEB_ADMIN session is required" : "Authenticated Assistant session required"));
  }

  // Checked first by the entry points that reach the Bridge, before any conversation state is read or written:
  // a failed Bridge call is recorded in the conversation, so a refused caller must never get that far.
  function bridgeCallerRefusal() {
    try {
      requireBridgeCaller();
      return null;
    } catch (e) {
      return { ok: false, status: "failed", error: { code: "authentication_required", message: String(e && e.message ? e.message : e) } };
    }
  }

  // On a server the conversations belong to the authenticated user, never to the userId the page sends. C8Oforms
  // signs an OAuth user in as "provider:subject:email" and the page keys its conversations by the email; a local
  // account or "c8o:admin" keeps its whole name. Same rule as tigo_resources.js (conversationOwner). The Studio has
  // one user and keeps the page value; a WEB_ADMIN session without a user name may act for the user it names.
  function callerUserId(requested) {
    if (isLocalStudio()) {
      return trim(requested);
    }
    var user = "";
    try {
      user = trim(context.getAuthenticatedUser());
    } catch (_ignoreAuthenticatedUser) {}
    if (!user.length) {
      return trim(requested);
    }
    var parts = user.split(":");
    var last = parts[parts.length - 1];
    return parts.length > 2 && last.indexOf("@") > 0 ? last : user;
  }

  // Called by every entry point right after bridgeCallerRefusal, before options.userId locates any conversation.
  function withCallerUserId(options) {
    options = options || {};
    options.userId = callerUserId(options.userId);
    return options;
  }

  // Tigo in the No Code Studio is a right of each user: C8Oforms tigo_rights, granted by its administrators to the user
  // or to one of the user's groups. C8Oforms decides it for the user of the session (APIV2_AgentAccess), never for a
  // user the page names. Not concerned: the Studio, a WEB_ADMIN session, a server without C8Oforms, and a C8Oforms
  // older than the right (no APIV2_AgentAccess). Checked by the entry points that start, set up or prompt an agent,
  // right after bridgeCallerRefusal; closing, interrupting and reading a running turn stay possible.
  var AGENT_ACCESS_PROJECT = "C8Oforms";
  var AGENT_ACCESS_SEQUENCE = "APIV2_AgentAccess";
  var AGENT_ACCESS_REQUEST_ATTRIBUTE = "lib_ConvertigoAssistant.agentAccess";

  function agentAccessSequenceAvailable() {
    try {
      var project = Engine.theApp.databaseObjectsManager.getOriginalProjectByName(AGENT_ACCESS_PROJECT);
      return project != null && project.getSequenceByName(AGENT_ACCESS_SEQUENCE) != null;
    } catch (_ignoreNoAccessSequence) {
      return false;
    }
  }

  function truthyAccess(value) {
    return value === true || trim(value).toLowerCase() === "true";
  }

  // {managed, tigo, admin, answered}: once per HTTP request (an entry point and the steps it runs ask again).
  function agentAccessOfSession(withAdmin) {
    var request = null;
    try {
      request = context.httpServletRequest;
    } catch (_ignoreNoRequest) {}
    var key = AGENT_ACCESS_REQUEST_ATTRIBUTE + (withAdmin ? ".admin" : "");
    if (request != null) {
      try {
        // the answer with the administration holds the right too
        var cached = request.getAttribute(key);
        if (cached == null && !withAdmin) {
          cached = request.getAttribute(AGENT_ACCESS_REQUEST_ATTRIBUTE + ".admin");
        }
        if (cached != null) {
          return JSON.parse(String(cached));
        }
      } catch (_ignoreNoCachedAccess) {}
    }
    var access;
    if (!agentAccessSequenceAvailable()) {
      access = { managed: false, tigo: true, admin: false, answered: true };
    } else {
      try {
        var result = unwrapSequenceResult(callLocalSequence(AGENT_ACCESS_PROJECT, AGENT_ACCESS_SEQUENCE,
          withAdmin ? { withAdmin: "true" } : {})) || {};
        access = { managed: true, tigo: truthyAccess(result.tigo), admin: truthyAccess(result.admin),
          answered: trim(result.status) === "ok" };
      } catch (accessError) {
        access = { managed: true, tigo: false, admin: false, answered: false };
        try { log.warn("(lib_ConvertigoAssistant) Tigo right not checked: " + accessError); } catch (_ignoreNoLog) {}
      }
    }
    if (request != null) {
      try {
        request.setAttribute(key, JSON.stringify(access));
      } catch (_ignoreNoRequestAttribute) {}
    }
    return access;
  }

  function isWebAdminSession() {
    try {
      return Engine.authenticatedSessionManager.hasRole(context.httpSession, Packages.com.twinsoft.convertigo.engine.AuthenticatedSessionManager.Role.WEB_ADMIN) == true;
    } catch (_ignoreAdminRole) {
      return false;
    }
  }

  // null, or the answer of an entry point the user of the session may not reach without the Tigo right. withAdmin: the
  // entry point also needs to know whether the user administers the No Code Studio (one C8Oforms call for both).
  function noCodeAgentRefusal(withAdmin) {
    if (isLocalStudio() || isWebAdminSession()) {
      return null;
    }
    var user = "";
    try {
      user = trim(context.getAuthenticatedUser());
    } catch (_ignoreAuthenticatedUser) {}
    if (!user.length) {
      return null;
    }
    var access = agentAccessOfSession(withAdmin === true);
    if (access.tigo === true) {
      return null;
    }
    // Wording read by the Tigo UI: agent_not_allowed hides the composer, agent_access_unavailable can be retried. The
    // reason is what the panel says in its own language (panelRefusalReason, Page.yaml tigoRefusalText).
    if (access.answered === false) {
      return { ok: false, status: "failed", error: { code: "agent_access_unavailable", reason: "tigo_access_unavailable",
        message: "agent_access_unavailable: The Tigo right of this account could not be checked. Try again in a moment." } };
    }
    forgetUserGatewayKey({ userId: callerUserId("") });
    return { ok: false, status: "failed", error: { code: "agent_not_allowed", reason: "tigo_not_allowed",
      message: "agent_not_allowed: Tigo is not enabled for this account. An administrator of the No Code Studio can grant it." } };
  }

  // ---- No Code per-user gateway keys and the Tigo budget (tigo-nocode-contract.md sections 5, 6 and 8) ----
  // On a server whose C8Oforms issues one gateway key per user (piece A3), a No Code turn on the Convertigo gateway runs
  // on its user's key. The Assistant asks C8Oforms for it within the user's own request (never for a user the page
  // names), keeps it a few minutes in server memory behind an opaque handle and passes the handle to the Bridge, which
  // puts the key in the agent's environment. The key never reaches the page, a file or a log: the call runs under the
  // log4j MDC nolog, since the engine logs a requestable's answer. Any refusal ends the turn there: no server key, no
  // other model. The Studio keeps its TigoAccess key file.
  //   APIV2_TigoUserKey    {status: "ok", key, generation} | {status: "error", error: {code, message}, retryAfter?}
  //   APIV2_TigoUserQuota  {status: "ok", quota: {member, team, effective, key}} | the same error
  var USER_KEY_SEQUENCE = "APIV2_TigoUserKey";
  var USER_QUOTA_SEQUENCE = "APIV2_TigoUserQuota";
  // the server's registration with TigoAccess (piece A3): an unregistered server keeps its shared key (not_configured)
  var USER_KEY_SERVER_SYMBOL = "C8Oforms.tigo.server.id";
  var GATEWAY_KEY_HANDLE_PREFIX = "lib_ConvertigoAssistant.gatewayKey.";
  // A key serves new starts for GATEWAY_KEY_TTL_MS; a turn starts with at least GATEWAY_KEY_TURN_MARGIN_MS of it left (its
  // setup, start and prompt follow). A running process may go on with the key it holds (the Bridge accepts it by its
  // fingerprint) until GATEWAY_KEY_PURGE_MS after the end of its lifetime, when every key of a user gone is forgotten.
  var GATEWAY_KEY_TTL_MS = 10 * 60 * 1000;
  var GATEWAY_KEY_TURN_MARGIN_MS = 5 * 60 * 1000;
  var GATEWAY_KEY_PURGE_MS = 2 * 60 * 60 * 1000;
  var GATEWAY_KEY_INDEX = "lib_ConvertigoAssistant.gatewayKey.index";
  // TigoAccess makes a server key expire in LiteLLM (expiresAt, 120 min after its last get by default, each get pushing it
  // back): a key in memory never outlives its expiry minus this margin, and a running turn asks again for it every
  // GATEWAY_KEY_TTL_MS so that the same key stays alive however long the turn.
  var GATEWAY_KEY_EXPIRY_MARGIN_MS = 15 * 60 * 1000;
  var GATEWAY_KEY_PATTERN = /^sk-[A-Za-z0-9_-]{16,256}$/;
  var TIGO_BUDGET_SCOPES = ["member", "team", "key", "user", "unknown"];

  function c8oformsSequenceAvailable(name) {
    try {
      var project = Engine.theApp.databaseObjectsManager.getOriginalProjectByName(AGENT_ACCESS_PROJECT);
      return project != null && project.getSequenceByName(name) != null;
    } catch (_ignoreNoSequence) {
      return false;
    }
  }

  // true where the per-user path is the only one: a No Code session, on a server registered with TigoAccess whose
  // C8Oforms issues user keys (the Bridge keeps it on once seen)
  function userGatewayKeysOn(options) {
    if (Engine.isStudioMode() || normalizeSkillProfile(options || {}) !== "nocode" || !c8oformsSequenceAvailable(USER_KEY_SEQUENCE)) {
      return false;
    }
    try {
      var server = Engine.theApp.databaseObjectsManager.symbolsGetValue(USER_KEY_SERVER_SYMBOL);
      return server !== null && typeof server !== "undefined" && trim(String(server)).length > 0;
    } catch (_ignoreNoServerSymbol) {
      return false;
    }
  }

  // The agents on the Convertigo gateway: the convertigo agent (Vibe), Claude Code on a gateway model (provider/model).
  function usesConvertigoGateway(options) {
    options = options || {};
    var provider = normalizeProvider(options.provider || options.agentProvider);
    if (provider === "convertigo") {
      return true;
    }
    if (provider === "claude") {
      var model = trim(options.model || options.agentModel);
      return model.indexOf("/") > 0 && !/^claude-/.test(model);
    }
    return false;
  }

  // A random handle per key: it cannot be computed from a user id. The HTTP session of the authenticated user keeps it,
  // so a key in memory is only served to the session that obtained it, and only while its owner is that session's user.
  var GATEWAY_KEY_SESSION_ATTRIBUTE = "lib_ConvertigoAssistant.gatewayKeyHandle";

  function newGatewayKeyHandle() {
    return GATEWAY_KEY_HANDLE_PREFIX + String(UUID.randomUUID()).replace(/-/g, "");
  }

  // the handle of this session ("" without one); with a value, stores it ("" removes it)
  function sessionGatewayKeyHandle(value) {
    try {
      var session = context.httpSession;
      if (session == null) {
        return "";
      }
      if (typeof value === "string") {
        if (value.length) {
          session.setAttribute(GATEWAY_KEY_SESSION_ATTRIBUTE, value);
        } else {
          session.removeAttribute(GATEWAY_KEY_SESSION_ATTRIBUTE);
        }
        return value;
      }
      var stored = session.getAttribute(GATEWAY_KEY_SESSION_ATTRIBUTE);
      return stored == null ? "" : trim(String(stored));
    } catch (_ignoreNoSession) {
      return "";
    }
  }

  // An internal call whose answer holds a secret: the engine writes no log of its input, answer or HTTP traces in this
  // thread. Never made without that guard.
  function callLocalSequenceQuietly(project, sequence, variables) {
    var mdc = Packages.org.apache.log4j.MDC;
    var previous = mdc.get("nolog");
    mdc.put("nolog", true);
    try {
      return callLocalSequence(project, sequence, variables);
    } finally {
      // a request already silent (X-Convertigo-NoLog, __nolog) stays so
      try {
        if (previous === null || typeof previous === "undefined") {
          mdc.remove("nolog");
        } else {
          mdc.put("nolog", previous);
        }
      } catch (_ignoreMdcRestore) {}
    }
  }

  // The handles of the keys in memory and the end of their lifetime: a key is forgotten GATEWAY_KEY_PURGE_MS after it.
  function purgeUserGatewayKeys(keep, keepExpiresAt) {
    var index = {};
    try { index = JSON.parse(sharedSecretGet(GATEWAY_KEY_INDEX) || "{}") || {}; } catch (_ignoreBadIndex) { index = {}; }
    var limit = Number(now()) - GATEWAY_KEY_PURGE_MS;
    var kept = {};
    for (var handle in index) {
      if (Object.prototype.hasOwnProperty.call(index, handle) && handle !== keep) {
        if (Number(index[handle]) < limit) {
          sharedSecretRemove(handle);
        } else {
          kept[handle] = Number(index[handle]);
        }
      }
    }
    if (keep) {
      kept[keep] = keepExpiresAt;
    }
    sharedSecretSet(GATEWAY_KEY_INDEX, JSON.stringify(kept));
  }

  // {ok: true, handle} or {ok: false, code}: the user's key behind its handle, asked to C8Oforms when fetch is true and
  // the one in memory is missing or has less than minRemainingMs of its lifetime left.
  function userGatewayKeyHandle(options, fetch, minRemainingMs) {
    var userId = trim((options || {}).userId);
    if (!userId.length) {
      return { ok: false, code: "authentication_required" };
    }
    var handle = sessionGatewayKeyHandle();
    try {
      var cached = handle.length ? JSON.parse(sharedSecretGet(handle) || "null") : null;
      if (cached && cached.owner === userId && Number(cached.expiresAt) > Number(now()) + (Number(minRemainingMs) || 0)
          && GATEWAY_KEY_PATTERN.test(trim(cached.key))) {
        return { ok: true, handle: handle };
      }
    } catch (_ignoreCachedKey) {}
    if (fetch !== true) {
      return { ok: false, code: "gateway_credential_missing" };
    }
    var answer;
    try {
      // __nolog as well: the engine follows it for the answer it generates, whatever the thread
      answer = unwrapSequenceResult(callLocalSequenceQuietly(AGENT_ACCESS_PROJECT, USER_KEY_SEQUENCE, { __nolog: "true" })) || {};
    } catch (keyError) {
      try { log.warn("(lib_ConvertigoAssistant) Tigo user key not obtained: " + String(keyError).replace(/sk-[A-Za-z0-9_-]+/g, "sk-***")); } catch (_ignoreNoLog) {}
      return { ok: false, code: "service_unavailable" };
    }
    var key = trim(answer.key);
    if (trim(answer.status) !== "ok" || !GATEWAY_KEY_PATTERN.test(key)) {
      forgetUserGatewayKey();
      var code = trim(answer.error && answer.error.code) || trim(answer.code) || "service_unavailable";
      return { ok: false, code: /^[a-z_]{1,64}$/.test(code) ? code : "service_unavailable" };
    }
    var expiresAt = Number(now()) + GATEWAY_KEY_TTL_MS;
    var keyExpiresAt = Date.parse(trim(answer.expiresAt));
    if (isFinite(keyExpiresAt) && keyExpiresAt > 0) {
      expiresAt = Math.min(expiresAt, keyExpiresAt - GATEWAY_KEY_EXPIRY_MARGIN_MS);
    }
    // The same key keeps its handle: one copy of it in server memory however long the turn, and the handle the running
    // process got stays valid (condition 8 of the A4 security review). A new key gets a new handle.
    var fresh = "";
    try {
      var previous = handle.length ? JSON.parse(sharedSecretGet(handle) || "null") : null;
      if (previous && previous.owner === userId && trim(previous.key) === key) {
        fresh = handle;
      }
    } catch (_ignorePreviousKey) {}
    if (!fresh.length) {
      fresh = newGatewayKeyHandle();
    }
    sharedSecretSet(fresh, JSON.stringify({ key: key, owner: userId, generation: Number(answer.generation) || 0, expiresAt: expiresAt,
      keyExpiresAt: isFinite(keyExpiresAt) && keyExpiresAt > 0 ? keyExpiresAt : null }));
    sessionGatewayKeyHandle(fresh);
    // the previous key of this session stays for the process that holds it, then goes with the purge
    purgeUserGatewayKeys(fresh, expiresAt);
    return { ok: true, handle: fresh };
  }

  // While a turn of this session's user runs on the gateway, its key is asked again once its time in memory is over:
  // TigoAccess then pushes the key's expiry back (same key), so a long turn never meets it. Never for a viewer of
  // someone else's conversation, never for a session without a key, never a reason for the read to fail.
  function keepUserGatewayKeyAlive(state, options) {
    try {
      if (isTerminalStatus(state.status) || !userGatewayKeysOn(state) || !usesConvertigoGateway(state)
          || !trim(state.userId).length || trim(state.userId) !== trim((options || {}).userId) || !sessionGatewayKeyHandle().length) {
        return;
      }
      userGatewayKeyHandle({ userId: state.userId }, true);
    } catch (_ignoreKeepAlive) {}
  }

  // A key C8Oforms or the gateway refused (right removed, key revoked, rejected): this session asks again next time.
  function forgetUserGatewayKey() {
    var handle = sessionGatewayKeyHandle();
    if (handle.length) {
      sharedSecretRemove(handle);
      sessionGatewayKeyHandle("");
    }
  }

  // {ok: true, quota} (the contract's shape), {ok: false, code}, or null where C8Oforms has no quota for its users.
  function userTigoQuota(options) {
    if (!c8oformsSequenceAvailable(USER_QUOTA_SEQUENCE)) {
      return null;
    }
    try {
      var answer = unwrapSequenceResult(callLocalSequence(AGENT_ACCESS_PROJECT, USER_QUOTA_SEQUENCE, {})) || {};
      if (trim(answer.status) !== "ok" || !answer.quota || typeof answer.quota !== "object") {
        return { ok: false, code: trim(answer.error && answer.error.code) || "service_unavailable" };
      }
      return { ok: true, quota: answer.quota };
    } catch (_ignoreQuotaRead) {
      return { ok: false, code: "service_unavailable" };
    }
  }

  // An amount in USD, or null when unknown (null, empty, not a number): unknown is never zero.
  function usdValue(value) {
    if (value === null || typeof value === "undefined") {
      return null;
    }
    var text = trim(value);
    if (!text.length || text === "null") {
      return null;
    }
    var number = Number(text);
    return isFinite(number) ? number : null;
  }

  function tigoBudgetScope(value) {
    var scope = trim(value).toLowerCase();
    return TIGO_BUDGET_SCOPES.indexOf(scope) >= 0 ? scope : "unknown";
  }

  // A quota of a team in per-user mode (onboarding and trials, contract section 3): no envelope, so the answer says
  // team {unlimited: true} (with its spend, everyone's) and effective.scope member; each member has a one-off credit,
  // 0 until their activation.
  function perUserTigoQuota(quota) {
    var team = quota && quota.team;
    return !!team && typeof team === "object" && (team.unlimited === true || trim(team.unlimited) === "true");
  }

  // {balanceUsd, resetAt, scope, exhausted} of a quota: the contract's (No Code, effective) or TigoAccess's getQuota
  // (Studio: the active scope, the team and the member, the tightest decides). balanceUsd null: unknown or unlimited.
  // In per-user mode it also says perUser: true, and noCredit: true for a member who never had a credit (0, nothing
  // spent: enrolled before their activation), whose refusal is not a used-up credit.
  function effectiveTigoBalance(quota) {
    quota = quota || {};
    // TigoAccess's getQuota of a managed team's key carries the contract shape too: it decides
    if (quota.contract && typeof quota.contract === "object" && quota.contract.effective && typeof quota.contract.effective === "object") {
      return effectiveTigoBalance(quota.contract);
    }
    if (quota.effective && typeof quota.effective === "object") {
      var effective = quota.effective;
      var contractKeyState = trim(quota.key && quota.key.state).toLowerCase();
      // a revoked or blocked key is not a used-up budget: the key's refusal says what it is
      if (contractKeyState === "revoked" || contractKeyState === "blocked") {
        return { balanceUsd: null, resetAt: trim(effective.resetAt), scope: "unknown", exhausted: false };
      }
      if (effective.unlimited === true || trim(effective.unlimited) === "true") {
        return { balanceUsd: null, resetAt: trim(effective.resetAt), scope: tigoBudgetScope(effective.scope), exhausted: false };
      }
      var balance = usdValue(effective.balanceUsd);
      var result = { balanceUsd: balance, resetAt: trim(effective.resetAt), scope: tigoBudgetScope(effective.scope), exhausted: balance !== null && balance <= 0 };
      if (perUserTigoQuota(quota)) {
        var memberCredit = quota.member && typeof quota.member === "object" ? quota.member : {};
        var memberSpent = usdValue(memberCredit.spentUsd);
        result.perUser = true;
        result.noCredit = result.exhausted && usdValue(memberCredit.budgetUsd) === 0 && (memberSpent === null || memberSpent <= 0);
      }
      return result;
    }
    var activeTeam = trim(quota.activeScope) === "team";
    var team = activeTeam && quota.team && typeof quota.team === "object" ? quota.team : null;
    var member = team && team.member && typeof team.member === "object" ? team.member : null;
    var candidates = [];
    if (member && member.budgetReported !== false && trim(member.budgetReported) !== "false") {
      candidates.push({ balance: usdValue(member.balanceUsd), scope: "member" });
    }
    if (team) {
      candidates.push({ balance: usdValue(team.balanceUsd), scope: "team" });
    }
    candidates.push({ balance: usdValue(quota.balanceUsd), scope: activeTeam ? "team" : "key" });
    var tightest = null;
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i].balance !== null && (tightest === null || candidates[i].balance < tightest.balance)) {
        tightest = candidates[i];
      }
    }
    var resetAt = trim(member && member.budgetResetAt);
    var keyState = trim(quota.keyState).toLowerCase();
    // a revoked, blocked or expired key is not a used-up budget: the turn goes, the gateway's refusal says what it is
    if (keyState === "revoked" || keyState === "blocked" || keyState === "expired") {
      return { balanceUsd: null, resetAt: resetAt, scope: "unknown", exhausted: false };
    }
    if (keyState === "exhausted") {
      return { balanceUsd: 0, resetAt: resetAt, scope: tightest && tightest.balance <= 0 ? tightest.scope : (activeTeam ? "team" : "key"), exhausted: true };
    }
    return { balanceUsd: tightest ? tightest.balance : null, resetAt: resetAt, scope: tightest ? tightest.scope : "unknown",
      exhausted: tightest !== null && tightest.balance <= 0 };
  }

  function twoDigits(value) {
    return value < 10 ? "0" + value : String(value);
  }

  // A reset date (ISO, or epoch seconds or milliseconds) as the user reads it, "" when unknown.
  function formatResetDate(state, value) {
    var text = trim(value);
    if (!text.length) {
      return "";
    }
    var ms = /^\d+$/.test(text) ? Number(text) * (text.length <= 10 ? 1000 : 1) : Date.parse(text);
    if (!isFinite(ms) || ms <= 0) {
      return "";
    }
    var date = new Date(ms);
    var day = twoDigits(date.getUTCDate()), month = twoDigits(date.getUTCMonth() + 1), year = date.getUTCFullYear();
    return state && state.language === "fr" ? day + "/" + month + "/" + year : year + "-" + month + "-" + day;
  }

  // The answer of a turn the budget refused or stopped: its level and reset date when the quota said them. Never the
  // gateway's message, an amount of someone else or an id. `balance` (effectiveTigoBalance) tells a per-user credit: none
  // yet (no renewal date to give), or used up.
  function budgetExhaustedMessage(state, scope, resetAt, balance) {
    var t = lang(state);
    var text = scope === "team" ? t.budgetTeamExhausted : (scope === "key" ? t.budgetKeyExhausted : t.budgetExhausted);
    if (balance && balance.perUser === true) {
      text = balance.noCredit === true ? t.budgetNoCredit : t.budgetCreditUsed;
    }
    var date = balance && balance.noCredit === true ? "" : formatResetDate(state, resetAt);
    return text + (date.length ? " " + t.budgetRenews.replace("{date}", date) : "");
  }

  // The sentence for a code that refused the user's key (C8Oforms, TigoAccess) or the agent (Bridge).
  function userKeyRefusalMessage(state, code) {
    var t = lang(state);
    switch (code) {
      case "agent_not_allowed":
        return t.userKeyNotAllowed;
      case "email_missing":
      case "email_invalid":
        return t.userKeyEmailMissing;
      case "not_configured":
      case "unknown_server":
      case "bad_secret":
        return t.userKeyNotConfigured;
      case "key_revoked":
      case "member_blocked":
      case "server_removed":
        return t.userKeyRevoked;
      case "member_limit_reached":
        return t.userKeyTeamFull;
      case "agent_isolation_unavailable":
        return t.agentIsolationUnavailable;
      case "conversation_not_owned":
        return t.conversationNotOwned;
      default:
        return t.userKeyUnavailable;
    }
  }

  // What the panel may say of a refused turn, in its own language (fr, en, it, es: Page.yaml tigoRefusalText): a closed
  // list of reasons, never shown as such. "" for anything else, where the panel keeps its generic sentence.
  function panelRefusalReason(code) {
    var studioCode = trim(code).indexOf(STUDIO_TIGO_ACCESS_PREFIX) === 0 ? trim(code).substring(STUDIO_TIGO_ACCESS_PREFIX.length) : null;
    if (studioCode !== null) {
      return studioTigoAccessRefusal(studioCode).reason;
    }
    switch (trim(code)) {
      case "":
        return "";
      case "agent_not_allowed":
        return "tigo_not_allowed";
      case "agent_access_unavailable":
        return "tigo_access_unavailable";
      case "email_missing":
      case "email_invalid":
        return "email_missing";
      case "not_configured":
      case "unknown_server":
      case "bad_secret":
        return "server_not_registered";
      case "key_revoked":
      case "member_blocked":
      case "server_removed":
        return "tigo_revoked";
      case "member_limit_reached":
        return "team_full";
      case "agent_isolation_unavailable":
        return "agent_not_isolated";
      case "conversation_not_owned":
        return "conversation_not_owned";
      case "budget_exceeded":
        return "budget_exceeded";
      default:
        // gateway_credential_missing and every other refusal of the user's key (userKeyRefusalMessage)
        return "user_key_unavailable";
    }
  }

  function convertigoTurnRefusalResponse(state, code, message, details) {
    var error = { code: code, message: message, reason: panelRefusalReason(code) };
    for (var name in (details || {})) {
      if (Object.prototype.hasOwnProperty.call(details, name)) {
        error[name] = details[name];
      }
    }
    return { ok: false, status: "failed", threadid: trim(state && state.threadid), error: error };
  }

  // Before a Convertigo turn writes anything (Studio and No Code): the user's key where the server issues one, and an
  // effective balance above zero (contract section 6). An unknown balance lets the turn go: the gateway still enforces.
  // The Studio's TigoAccess refresh is kept in options.tigoAccessResult for the rest of the turn.
  function convertigoTurnRefusal(state, options) {
    if (!usesConvertigoGateway(state)) {
      return null;
    }
    var balance = null;
    if (userGatewayKeysOn(state)) {
      // the key of the user of the session, in a conversation of that user only
      var caller = trim(options.userId);
      if (!caller.length || (trim(state.userId).length && trim(state.userId) !== caller)) {
        return convertigoTurnRefusalResponse(state, "conversation_not_owned", userKeyRefusalMessage(state, "conversation_not_owned"));
      }
      var key = userGatewayKeyHandle({ userId: caller }, true, GATEWAY_KEY_TURN_MARGIN_MS);
      if (!key.ok) {
        return convertigoTurnRefusalResponse(state, key.code, userKeyRefusalMessage(state, key.code));
      }
      options.gatewayKeyHandle = key.handle;
      var read = userTigoQuota(state);
      balance = read && read.ok ? effectiveTigoBalance(read.quota) : null;
    } else if (normalizeSkillProfile(state) !== "nocode" && isLocalStudio() && normalizeProvider(state.provider) === "convertigo") {
      var access;
      try {
        access = C8O.assistantAgentBridge.refreshTigoAccess();
      } catch (refreshError) {
        // the turn stops on it as before (sendMessage), recorded as a failed turn
        access = { status: "error", code: "service_unavailable", error: String(refreshError) };
      }
      options.tigoAccessResult = access;
      balance = access && access.status === "ok" && access.quota ? effectiveTigoBalance(access.quota) : null;
    }
    if (balance !== null && balance.exhausted) {
      return convertigoTurnRefusalResponse(state, "budget_exceeded", budgetExhaustedMessage(state, balance.scope, balance.resetAt, balance),
        { scope: balance.scope, resetAt: balance.resetAt || null, retryable: false,
          credit: balance.perUser === true ? (balance.noCredit === true ? "none" : "used") : "" });
    }
    return null;
  }

  // {ok, balance}: the user's quota read again after the gateway stopped a turn (No Code: C8Oforms; Studio: TigoAccess).
  function readConvertigoBalance(state) {
    try {
      if (userGatewayKeysOn(state)) {
        var read = userTigoQuota(state);
        return read && read.ok ? { ok: true, balance: effectiveTigoBalance(read.quota) } : { ok: false };
      }
      if (isLocalStudio() && normalizeSkillProfile(state) !== "nocode") {
        var result = callLocalSequence("lib_ConvertigoAssistant", "TigoAccessStatus", {});
        result = result && (result.document || result.doc || result);
        result = result && (result.document || result);
        var access = result && result.response;
        return access && trim(access.status) === "ok" && access.quota ? { ok: true, balance: effectiveTigoBalance(access.quota) } : { ok: false };
      }
    } catch (_ignoreBalanceRead) {}
    return { ok: false };
  }

  function isBudgetError(data) {
    if (!data) {
      return false;
    }
    if (typeof data === "string") {
      return /(^|[^A-Za-z0-9_])budget_exceeded([^A-Za-z0-9_]|$)/.test(data);
    }
    return trim(data.code) === "budget_exceeded" || !!(data.budget && trim(data.budget.code) === "budget_exceeded");
  }

  // The answer of a turn the gateway stopped on a used-up budget, once per run: the quota is read again for the level
  // and the reset date; if that read fails, the generic sentence.
  function budgetErrorAnswer(state, data) {
    if (trim(state.budgetAnswer).length && trim(state.budgetAnswerRunid) === trim(state.runid)) {
      return state.budgetAnswer;
    }
    var read = readConvertigoBalance(state);
    var scope = read.ok && read.balance.exhausted ? read.balance.scope : tigoBudgetScope(data && (data.scope || (data.budget && data.budget.scope)));
    var answer = read.ok ? budgetExhaustedMessage(state, scope, read.balance.resetAt, read.balance.exhausted ? read.balance : null) : lang(state).budgetExhausted;
    state.budgetAnswer = answer;
    state.budgetAnswerRunid = trim(state.runid);
    state.errorCode = "budget_exceeded";
    return answer;
  }

  // The gateway refused the user's own key: HTTP 401, LiteLLM's "Expired Key", or Vibe's "Invalid API key" (it may drop
  // the status). Never a budget: that one is a 429 with its own code.
  function userGatewayKeyRejected(state, data) {
    if (!userGatewayKeysOn(state) || !usesConvertigoGateway(state) || isBudgetError(data)) {
      return false;
    }
    if (agentHttpErrorStatus(data, 0) === 401) {
      return true;
    }
    return /expired key|key expired|invalid api key|authentication error|\bhttp(?:\/[0-9.]+)?\s*[:=]?\s*401\b|\b401 unauthorized\b/i.test(trim(extractAgentErrorText(data, 0)));
  }

  // A rate limit on the gateway without the budget code (a runtime older than the Bridge's hook): the quota says
  // whether the budget is used up.
  function gatewayRateLimitIsBudget(state, data) {
    if (!usesConvertigoGateway(state)) {
      return false;
    }
    var text = trim(extractAgentErrorText(data, 0)).toLowerCase();
    if (!/rate limit|\b429\b|too many requests/.test(text)) {
      return false;
    }
    // one read per run: a failed turn reports its error in more than one event
    if (trim(state.rateLimitBudgetRunid).length && state.rateLimitBudgetRunid === trim(state.runid)) {
      return state.rateLimitBudget === true;
    }
    var read = readConvertigoBalance(state);
    state.rateLimitBudgetRunid = trim(state.runid);
    state.rateLimitBudget = read.ok && read.balance.exhausted === true;
    return state.rateLimitBudget;
  }

  // The code of a start or prompt the Bridge refused for the user's key, the isolation of agents or the budget, "" for
  // anything else.
  // A Studio turn of the Convertigo agent refreshes its TigoAccess key first (refreshTigoAccess); a refusal stops the send
  // with "TigoAccess (<code>): <message>". Its code says what the user can do: the service out of reach, an access
  // suspended by a team's administrator or revoked, a Studio without its PSC or signed out, a key not saved locally.
  var STUDIO_TIGO_ACCESS_PREFIX = "tigo_access:";
  var STUDIO_TIGO_ACCESS_ERROR = /(?:^|[^A-Za-z])TigoAccess \(([A-Za-z0-9_]{1,64})\)/;

  function studioTigoAccessCode(text) {
    var match = STUDIO_TIGO_ACCESS_ERROR.exec(String(text || ""));
    return match ? match[1].toLowerCase() : "";
  }

  // {reason, text}: the panel's reason (Page.yaml tigoRefusalText) and the key of this client's sentence.
  function studioTigoAccessRefusal(code) {
    switch (trim(code)) {
      case "service_unavailable":
        return { reason: "tigo_access_unreachable", text: "tigoAccessUnreachable" };
      case "member_blocked":
      case "key_revoked":
        return { reason: "tigo_account_blocked", text: "tigoAccountBlocked" };
      case "psc_required":
        return { reason: "studio_not_registered", text: "studioNotRegistered" };
      case "authentication_required":
        return { reason: "studio_signed_out", text: "studioSignedOut" };
      case "local_installation_failed":
        return { reason: "tigo_key_not_saved", text: "tigoKeyNotSaved" };
      case "user_budget_migration_required":
        return { reason: "tigo_migration_required", text: "tigoMigrationRequired" };
      case "budget_exceeded":
        return { reason: "budget_exceeded", text: "budgetExhausted" };
      default:
        return { reason: "tigo_access_refused", text: "tigoAccessRefused" };
    }
  }

  function bridgeRefusalCode(text) {
    text = String(text || "");
    var studioCode = studioTigoAccessCode(text);
    if (studioCode.length) {
      return STUDIO_TIGO_ACCESS_PREFIX + studioCode;
    }
    if (isBudgetError(text)) {
      return "budget_exceeded";
    }
    if (/(^|[^a-z_])gateway_credential_missing([^a-z_]|$)/.test(text)) {
      return "gateway_credential_missing";
    }
    if (/(^|[^a-z_])agent_isolation_unavailable([^a-z_]|$)/.test(text)) {
      return "agent_isolation_unavailable";
    }
    return "";
  }

  // The answer of a start or prompt the Bridge refused for the user's key, the isolation of agents or the budget, "" for
  // anything else.
  function bridgeRefusalAnswer(state, text) {
    text = String(text || "");
    var studioCode = studioTigoAccessCode(text);
    if (studioCode.length) {
      return lang(state)[studioTigoAccessRefusal(studioCode).text];
    }
    if (isBudgetError(text)) {
      return budgetErrorAnswer(state, { scope: (/"scope"\s*:\s*"([a-z]+)"/.exec(text) || [])[1] || "unknown" });
    }
    if (/(^|[^a-z_])gateway_credential_missing([^a-z_]|$)/.test(text)) {
      forgetUserGatewayKey(state);
      return userKeyRefusalMessage(state, "gateway_credential_missing");
    }
    if (/(^|[^a-z_])agent_isolation_unavailable([^a-z_]|$)/.test(text)) {
      return userKeyRefusalMessage(state, "agent_isolation_unavailable");
    }
    return "";
  }

  // The Tigo quota of a No Code server, chosen per server by the global symbol assistant.nocode.quota:
  // - auto (the default, and any other value): the user's own quota where the server's C8Oforms gives one
  //   (APIV2_TigoUserQuota, per-user keys), else none, as before;
  // - user: the user's own quota only; a C8Oforms without APIV2_TigoUserQuota answers user_quota_unavailable;
  // - server: the credit the users share, the one of the server's gateway key (agentbridge.gateway.apikey.secret, else the
  //   key file) as TigoAccess reports it (TigoServerQuota), shown to whom assistant.nocode.quota.visibility names: admins
  //   (the default: the administrators of the No Code Studio) or all.
  // Without a quota to show, the answer is serverManaged: the arc stays neutral and says that the server's administrator
  // manages the credit, and AgentQuota sends no portal link (the TigoAccess portal is the Studio's, a No Code user has no
  // account there). Null in the Studio (TigoAccessStatus). No key, email, name or id of TigoAccess or LiteLLM in it.
  var NOCODE_QUOTA_SYMBOL = "assistant.nocode.quota";
  var NOCODE_QUOTA_VISIBILITY_SYMBOL = "assistant.nocode.quota.visibility";
  var NOCODE_QUOTA_MODES = ["auto", "user", "server"];
  var SERVER_QUOTA_SEQUENCE = "TigoServerQuota";

  function noCodeQuotaMode() {
    var mode = serverSymbolValue(NOCODE_QUOTA_SYMBOL).toLowerCase();
    return NOCODE_QUOTA_MODES.indexOf(mode) >= 0 ? mode : "auto";
  }

  function noCodeQuotaVisibleToAll() {
    return serverSymbolValue(NOCODE_QUOTA_VISIBILITY_SYMBOL).toLowerCase() === "all";
  }

  function serverManagedQuota() {
    return { status: "ok", quota: { provider: "convertigo", source: "server", kind: "credit", available: false,
      serverManaged: true, windows: [], updatedAt: null } };
  }

  // The shared credit of the server's gateway key: its figures (budget, spent, balance, state), never the account, team,
  // email or key TigoAccess knows it by.
  function serverSharedTigoQuota() {
    if (!noCodeQuotaVisibleToAll() && !isNoCodeAdministrator()) {
      return serverManagedQuota();
    }
    var unavailable = { provider: "convertigo", source: "server", kind: "credit", available: false, serverShared: true,
      windows: [], updatedAt: null };
    var answer = null;
    try {
      var result = callLocalSequenceQuietly("lib_ConvertigoAssistant", SERVER_QUOTA_SEQUENCE, {});
      result = result && (result.document || result.doc || result);
      result = result && (result.document || result);
      answer = result && result.response;
    } catch (_ignoreServerQuota) {
      answer = null;
    }
    if (!answer || trim(answer.status) !== "ok" || !answer.quota || typeof answer.quota !== "object") {
      return { status: "error", code: trim(answer && answer.code) || "service_unavailable", quota: unavailable };
    }
    var q = answer.quota;
    var budget = usdValue(q.budgetUsd), spent = usdValue(q.spentUsd), balance = usdValue(q.balanceUsd);
    var keyState = trim(q.keyState).toLowerCase();
    var state = ["revoked", "blocked", "expired"].indexOf(keyState) >= 0 ? keyState
      : (balance !== null && balance <= 0 ? "exhausted" : "active");
    return {
      status: "ok",
      quota: {
        provider: "convertigo", source: "server", kind: "credit", available: true, serverShared: true, activeScope: "",
        personal: null, team: null, offerAmountUsd: null,
        budgetUsd: budget, spentUsd: spent, balanceUsd: balance,
        keyState: state, expiresAt: null, extensionMode: "manual", updatedAt: Number(now()), windows: []
      }
    };
  }

  // The arc of a member of a per-user team: their own credit (personal: credit, perUser: true), never the team, which has
  // no envelope to show or divide by and whose spend is everyone's. keyState no_credit: no credit yet (0 until the
  // activation), exhausted: the credit is used up; neither has a renewal.
  function perUserTigoQuotaView(quota) {
    var member = quota.member && typeof quota.member === "object" ? quota.member : {};
    var balance = effectiveTigoBalance(quota);
    var keyState = trim(quota.key && quota.key.state).toLowerCase();
    var state = keyState === "revoked" || keyState === "blocked" ? keyState
      : (balance.noCredit === true ? "no_credit" : (balance.exhausted ? "exhausted" : "active"));
    var budget = usdValue(member.budgetUsd), spent = usdValue(member.spentUsd);
    var left = balance.balanceUsd !== null ? balance.balanceUsd : usdValue(member.balanceUsd);
    // spend may cross the credit by the reservations of requests already admitted: nothing left, not a negative amount
    left = left === null ? null : Math.max(0, left);
    return {
      provider: "convertigo", source: "tigoaccess", kind: "credit", available: true, activeScope: "personal", perUser: true,
      personal: { budgetUsd: budget, spentUsd: spent, balanceUsd: left, keyState: state, budgetReported: budget !== null },
      team: null, offerAmountUsd: null,
      budgetUsd: budget, spentUsd: spent, balanceUsd: left,
      keyState: state, expiresAt: null, extensionMode: "manual", updatedAt: Number(now()), windows: []
    };
  }

  // The Studio's arc (AgentQuota) for a TigoAccess answer whose contract shape is per-user, else null.
  C8O.assistantAgentBridge.perUserTigoQuotaView = function (quota) {
    var contract = quota && quota.contract && typeof quota.contract === "object" ? quota.contract : quota;
    return contract && contract.effective && typeof contract.effective === "object" && perUserTigoQuota(contract)
      ? perUserTigoQuotaView(contract) : null;
  };

  C8O.assistantAgentBridge.noCodeTigoQuota = function (options) {
    if (Engine.isStudioMode()) {
      return null;
    }
    var mode = noCodeQuotaMode();
    if (mode === "server") {
      return serverSharedTigoQuota();
    }
    var unavailable = { provider: "convertigo", source: "tigoaccess", kind: "credit", available: false, windows: [], updatedAt: null };
    if (!c8oformsSequenceAvailable(USER_QUOTA_SEQUENCE)) {
      return mode === "user" ? { status: "error", code: "user_quota_unavailable", quota: unavailable } : serverManagedQuota();
    }
    var read = userTigoQuota(options || {});
    if (read === null || !read.ok) {
      return { status: "error", code: read ? trim(read.code) || "service_unavailable" : "service_unavailable", quota: unavailable };
    }
    var q = read.quota;
    if (perUserTigoQuota(q)) {
      return { status: "ok", quota: perUserTigoQuotaView(q) };
    }
    var member = q.member && typeof q.member === "object" ? q.member : {};
    var team = q.team && typeof q.team === "object" ? q.team : {};
    var balance = effectiveTigoBalance(q);
    var keyState = trim(q.key && q.key.state).toLowerCase();
    var state = keyState === "revoked" || keyState === "blocked" ? keyState : (balance.exhausted ? "exhausted" : "active");
    var memberReported = member.unlimited === true || usdValue(member.budgetUsd) !== null;
    // Never the envelope: TigoAccess counts the team balance against the envelope minus its safety margin (the
    // gateway's team budget), so the figure that adds up with spent and balance is allocatableUsd, else spent + balance.
    var teamSpent = usdValue(team.spentUsd), teamBalance = team.unlimited === true ? null : usdValue(team.balanceUsd);
    var teamAllocatable = usdValue(team.allocatableUsd);
    var teamBudget = team.unlimited === true ? null : teamAllocatable !== null ? teamAllocatable
      : teamSpent !== null && teamBalance !== null ? Math.round((teamSpent + teamBalance) * 1e6) / 1e6 : null;
    return {
      status: "ok",
      quota: {
        provider: "convertigo", source: "tigoaccess", kind: "credit", available: true, activeScope: "team",
        personal: null,
        team: {
          id: "", name: "",
          budgetUsd: teamBudget, spentUsd: teamSpent, balanceUsd: teamBalance, keyState: state,
          member: {
            spentUsd: usdValue(member.spentUsd), budgetUsd: member.unlimited === true ? null : usdValue(member.budgetUsd),
            balanceUsd: member.unlimited === true ? null : usdValue(member.balanceUsd),
            budgetResetAt: trim(member.resetAt || balance.resetAt) || null, budgetReported: memberReported
          }
        },
        offerAmountUsd: null,
        budgetUsd: teamBudget,
        spentUsd: teamSpent,
        balanceUsd: teamBalance,
        keyState: state, expiresAt: null, extensionMode: "manual", updatedAt: Number(now()), windows: []
      }
    };
  };

  // First step of the sequences of the former chat assistant (SendMessage, CreateConversation, ReadResponse,
  // UploadFiles, GetMessages, LRagQuery): on the server of a No Code Studio that knows the Tigo right, the same callers
  // as the agent, with the right. Elsewhere they stay as they were: the Studio, and the hosted Assistant
  // (assistant.convertigo.com), whose chat and LightRAG relay (every Studio's LRagQuery, the MCP rag-query tool) are
  // called without a session.
  C8O.assistantAgentBridge.requireAgentAccess = function () {
    if (isLocalStudio() || !agentAccessSequenceAvailable()) {
      return;
    }
    requireBridgeCaller();
    var refused = noCodeAgentRefusal();
    if (refused !== null) {
      throw new Error(refused.error.message);
    }
  };

  // The No Code Studio of a server: its administrators set Tigo for every user, from the Tigo page of the C8Oforms
  // administration (the settings screen of this panel in server mode). One place for these settings, the global
  // symbols, read here and by lib_ConvertigoAgentBridge:
  //   assistant.nocode.provider       convertigo, vibe, codex or claude (convertigo when not set)
  //   assistant.nocode.model          the model of that agent (the agent's default when not set)
  //   assistant.nocode.reasoning      its reasoning effort (the model's default when not set)
  //   assistant.nocode.write_confirm  on or off: "confirm before modifying" for a user who never chose (off)
  //   assistant.feedback.policy       user, off, ask or auto (js/agent_feedback.js)
  //   assistant.stack.channel         stable or preview (js/agent_stack_server.js)
  //   agents.tool_policy              the confinement of the agents: set by the operator, shown read only
  // A No Code user then keeps only their own preferences (Reveal, confirm before modifying, feedback when the policy
  // lets each user choose, prompts and skills), their effort, and on the Convertigo agent their model among the models
  // the server's gateway key sees (the administrators' model stays the default: noCodeUserModel).
  var NOCODE_SERVER_SYMBOLS = {
    provider: "assistant.nocode.provider",
    model: "assistant.nocode.model",
    reasoning: "assistant.nocode.reasoning",
    writeConfirm: "assistant.nocode.write_confirm",
    feedbackPolicy: "assistant.feedback.policy",
    stackChannel: "assistant.stack.channel"
  };
  var NOCODE_SERVER_PROVIDERS = ["convertigo", "vibe", "codex", "claude"];
  var NOCODE_SERVER_REASONING = ["", "minimal", "low", "medium", "high", "xhigh", "max"];
  var NOCODE_SERVER_CHOICES = {
    writeConfirm: ["off", "on"],
    feedbackPolicy: ["user", "off", "ask", "auto"],
    stackChannel: ["stable", "preview"]
  };

  function serverSymbolValue(name) {
    try {
      var value = Engine.theApp.databaseObjectsManager.symbolsGetValue(name);
      return value === null || typeof value === "undefined" ? "" : trim(String(value));
    } catch (_ignoreNoSymbol) {
      return "";
    }
  }

  // strict: "" for a value that is no choice (saving), else the default choice (reading a symbol set by hand)
  function noCodeServerChoice(key, value, strict) {
    var text = trim(value).toLowerCase();
    if (key === "provider") {
      text = text.length ? normalizeProvider(text) : "";
      return NOCODE_SERVER_PROVIDERS.indexOf(text) >= 0 ? text : (strict ? "" : NOCODE_SERVER_PROVIDERS[0]);
    }
    if (key === "model") {
      var model = trim(value);
      return /^[A-Za-z0-9._:\/@+-]{1,200}$/.test(model) ? model : "";
    }
    if (key === "reasoning") {
      return NOCODE_SERVER_REASONING.indexOf(text) >= 0 ? text : "";
    }
    var choices = NOCODE_SERVER_CHOICES[key] || [];
    return choices.indexOf(text) >= 0 ? text : (strict ? "" : choices[0]);
  }

  // The values the server applies (defaults for what is not set), and the symbols they come from.
  function readNoCodeServerSettings() {
    var values = {};
    var symbols = {};
    for (var key in NOCODE_SERVER_SYMBOLS) {
      if (Object.prototype.hasOwnProperty.call(NOCODE_SERVER_SYMBOLS, key)) {
        var raw = serverSymbolValue(NOCODE_SERVER_SYMBOLS[key]);
        values[key] = noCodeServerChoice(key, raw);
        symbols[key] = { name: NOCODE_SERVER_SYMBOLS[key], set: raw.length > 0 };
      }
    }
    var toolPolicy = "";
    var toolPolicySource = "default";
    try {
      toolPolicy = trim(java.lang.System.getProperty("convertigo.engine.agents.tool_policy"));
      if (toolPolicy.length) {
        toolPolicySource = "platform";
      }
    } catch (_ignoreNoProperty) {}
    if (!toolPolicy.length) {
      toolPolicy = serverSymbolValue("agents.tool_policy");
      toolPolicySource = toolPolicy.length ? "symbol" : "default";
    }
    values.toolPolicy = toolPolicy.toLowerCase() || "files";
    symbols.toolPolicy = { name: "agents.tool_policy", set: toolPolicySource !== "default", source: toolPolicySource, readOnly: true };
    return { values: values, symbols: symbols };
  }

  // null in the Studio, for the Studio's own profile, and on a server whose C8Oforms does not know the Tigo right yet
  // (nobody administers Tigo there: the users keep their own choice); otherwise what the No Code agent of this server runs.
  function noCodeServerSettings(options) {
    if (isLocalStudio() || assistantProfileDescriptor(options || {}).id !== "nocode" || !agentAccessSequenceAvailable()) {
      return null;
    }
    var read = readNoCodeServerSettings();
    var settings = read.values;
    settings.managed = true;
    settings.symbols = read.symbols;
    return settings;
  }

  // An administrator of the No Code Studio, a WEB_ADMIN session or the Studio: may set Tigo for the whole server.
  function isNoCodeAdministrator() {
    return isLocalStudio() || isWebAdminSession() || agentAccessOfSession(true).admin === true;
  }

  // Right after withCallerUserId: a No Code user's agent is the server's, whatever the page sends. The model is the one
  // the user chose among the server's (AgentServerSettings action model, noCodeUserModel) while the server runs that agent
  // and its gateway still offers that model, else the administrators'; the effort is the one the user chose for the model
  // they run on (action reasoning), else the server's default for that model.
  // The settings screen of an administrator of the No Code Studio is the server's (the Tigo page of the C8Oforms
  // administration opens it): it lists every agent and model, and the choice it saves is the server's.
  function withNoCodeServerSettings(options, forSettings) {
    options = options || {};
    var server = noCodeServerSettings(options);
    if (server === null) {
      // the Studio: its Convertigo agent on a Claude model of the gateway runs Claude Code too (not for the settings read)
      return forSettings === true ? options : convertigoClaudeRoute(options);
    }
    if (forSettings === true && isNoCodeAdministrator()) {
      options.noCodeServerAdministrator = true;
      if (truthyAccess(options.savePreferences)) {
        var saved = saveNoCodeServerSettings({ provider: options.provider || options.agentProvider,
          model: options.model || options.agentModel, reasoning: options.reasoningEffort || options.reasoningLevel || "" });
        options.noCodeServerSaved = saved;
      }
      // the administrator's own preference is not kept apart from the server's
      options.savePreferences = "false";
      return options;
    }
    var own = noCodeUserModel(options, server);
    var model = own !== null && own.offered ? own.model : server.model;
    options.provider = server.provider;
    options.agentProvider = server.provider;
    options.model = model;
    options.agentModel = model;
    delete options.reasoningLevel;
    delete options.modelReasoningEffort;
    options.serviceTier = "";
    delete options.speedTier;
    // the runtime of the server is its administrators' to update: an administrator of the No Code Studio updates it from
    // the runtime tab of the Tigo panel (the only one shown that tab), anyone else's request leaves it as it is
    if (!isNoCodeAdministrator()) {
      var runtimeFlags = ["updateRuntime", "forceRuntimeUpdate", "forceUpdate", "forceCodexInstall", "forceVibeInstall", "forceClaudeInstall"];
      for (var i = 0; i < runtimeFlags.length; i++) {
        options[runtimeFlags[i]] = "false";
      }
    }
    // the effort is the user's own for the model they run on (noCodeUserReasoning), else the server's default for it
    var reasoning = noCodeUserReasoning(options, server, model) || noCodeDefaultReasoning(server, own !== null && own.offered ? own : null);
    options.reasoningEffort = reasoning;
    // the agent of a No Code user is not theirs to save; not empty, so no request parameter fills it again
    options.savePreferences = "false";
    options.noCodeServerValues = { provider: server.provider, model: model, reasoning: reasoning };
    // a turn of the Convertigo agent on a Claude model of the gateway runs Claude Code (the settings read keeps the agent)
    return forSettings === true ? options : convertigoClaudeRoute(options);
  }

  // The default effort of the model a user runs on: the server's own default on the administrators' model; on a model the
  // user chose, the server's default when that model offers it, else the model's own default (as the Bridge offers it).
  function noCodeDefaultReasoning(server, own) {
    if (own === null) {
      return server.reasoning;
    }
    return server.reasoning.length && own.levels.indexOf(server.reasoning) >= 0 ? server.reasoning : own.defaultReasoning;
  }

  // Each No Code user sets their own reasoning effort for the model they run on; the administrators set the agent, the
  // model and the default effort. Kept for the user beside their MCP token,
  // agents/nocode/users/<userKey>/reasoning.json {provider, model, reasoning, at}. It applies while the user runs that
  // agent and that model (the level was checked against the model's levels when saved): once the administrators change
  // either, or the user moves to a model with other levels, the user is back on the default until they choose again.
  function noCodeUserReasoningFile(options) {
    var root = new File(resolveWorkspaceRoot(options), "agents");
    return new File(new File(new File(new File(root, "nocode"), "users"), safePathPart(normalizeUserKey(options.userId))), "reasoning.json");
  }

  // model: the model the user runs on (the server's when not given)
  function noCodeUserReasoning(options, server, model) {
    if (!server || !options || !trim(options.userId).length) {
      return "";
    }
    try {
      var record = readJsonFile(noCodeUserReasoningFile(options));
      if (!record || typeof record !== "object") {
        return "";
      }
      var reasoning = noCodeServerChoice("reasoning", trim(record.reasoning), true);
      return reasoning.length && normalizeProvider(record.provider) === normalizeProvider(server.provider)
        && trim(record.model) === trim(typeof model === "undefined" ? server.model : model) ? reasoning : "";
    } catch (_ignoreNoUserReasoning) {
      return "";
    }
  }

  // The model of each user. When the server's agent is the Convertigo one, a user with the Tigo right runs any model the
  // server's gateway key sees (the list of the administrators' picker: the Bridge's gateway catalog); the administrators'
  // model stays the default of whoever did not choose. Kept beside reasoning.json, agents/nocode/users/<userKey>/model.json
  // {provider, model, levels, defaultReasoning, at}: the levels and the default effort of that model when it was chosen.
  // It applies while the server runs that agent and its gateway still offers that model (noCodeGatewayModelAliases, at
  // every request): else the user runs on the administrators' model, and the file stays for when the model comes back.
  var NOCODE_USER_MODEL_PROVIDERS = ["convertigo"];

  function noCodeUserModelFile(options) {
    return new File(noCodeUserReasoningFile(options).getParentFile(), "model.json");
  }

  // Whether the users of this server choose their model: only on the Convertigo agent, whose models are the gateway's.
  function noCodeUserModelChoice(server) {
    return !!server && NOCODE_USER_MODEL_PROVIDERS.indexOf(normalizeProvider(server.provider)) >= 0;
  }

  // The name the Bridge gives a gateway model in its settings (its gatewayModelAlias): no upstream path, no vendor prefix,
  // mistral/zai-glm-5-3 is glm-5-3.
  function noCodeGatewayModelAlias(name) {
    var text = trim(name);
    var slash = text.lastIndexOf("/");
    if (slash >= 0) {
      text = text.substring(slash + 1);
    }
    return text.replace(/^zai-/i, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  }

  // The models the gateway offers the server's key, as the Bridge last read them (<agents>/convertigo/gateway-models.json,
  // written by its catalog reads: the same list as the settings), by the names of its settings. A file read, no gateway or
  // Bridge call, at every request. null when there is none or it cannot be read: no model is known to be offered then.
  function noCodeGatewayModelAliases(options) {
    try {
      var file = new File(new File(agentsDirectory(resolveWorkspaceRoot(options || {})), "convertigo"), "gateway-models.json");
      var cached = readJsonFile(file);
      var names = cached && typeof cached === "object" && cached.models && typeof cached.models.length === "number" ? cached.models : null;
      if (names === null) {
        return null;
      }
      var aliases = [];
      for (var i = 0; i < names.length; i++) {
        var alias = noCodeGatewayModelAlias(names[i]);
        if (alias.length && aliases.indexOf(alias) < 0) {
          aliases.push(alias);
        }
      }
      return aliases;
    } catch (_ignoreNoGatewayModels) {
      return null;
    }
  }

  function noCodeLevelList(value) {
    var levels = [];
    for (var i = 0; value && typeof value.length === "number" && i < value.length; i++) {
      var level = noCodeServerChoice("reasoning", trim(value[i] && (value[i].id != null ? value[i].id : value[i])), true);
      if (level.length && levels.indexOf(level) < 0) {
        levels.push(level);
      }
    }
    return levels;
  }

  // The model the user chose for the server's agent: {model, levels, defaultReasoning, offered}, offered when it applies
  // (the gateway still offers it); null when they chose none, or for another agent than the server's.
  function noCodeUserModel(options, server) {
    if (!noCodeUserModelChoice(server) || !options || !trim(options.userId).length) {
      return null;
    }
    try {
      var record = readJsonFile(noCodeUserModelFile(options));
      if (!record || typeof record !== "object" || normalizeProvider(record.provider) !== normalizeProvider(server.provider)) {
        return null;
      }
      var model = noCodeServerChoice("model", trim(record.model), true);
      if (!model.length) {
        return null;
      }
      var offered = noCodeGatewayModelAliases(options);
      return { model: model, levels: noCodeLevelList(record.levels),
        defaultReasoning: noCodeServerChoice("reasoning", trim(record.defaultReasoning), true),
        offered: offered !== null && offered.indexOf(model) >= 0 };
    } catch (_ignoreNoUserModel) {
      return null;
    }
  }

  // The models of the server's agent as the Bridge offers them (its cached catalog, no runtime check), each with its
  // levels: {defaultModel, models: [{id, label, levels, defaultReasoning}]}; null when the Bridge does not answer.
  function noCodeServerCatalog(options, server) {
    var read = {};
    for (var key in options) {
      if (Object.prototype.hasOwnProperty.call(options, key)) {
        read[key] = options[key];
      }
    }
    read.provider = server.provider;
    read.agentProvider = server.provider;
    read.model = server.model;
    read.reasoningEffort = "";
    read.agentProfile = "nocode";
    read.skillProfile = "nocode";
    read.runtimePresenceOnly = "true";
    read.checkUpdates = "false";
    read.refreshModelCatalog = "false";
    read.savePreferences = "false";
    // within the 30 s of AgentServerSettings: a read that only takes the cached catalog answers in a few seconds
    read.settingsTimeoutMs = "20000";
    var settings = agentSettingsForOptions(read, resolveWorkspaceRoot(read), normalizeUserKey(read.userId), "", server.provider);
    if (!settings || settings.ok === false) {
      return null;
    }
    var descriptor = providerSettings(settings, server.provider);
    if (!descriptor || normalizeProvider(descriptor.id) !== normalizeProvider(server.provider)) {
      return null;
    }
    var reasoning = descriptor.supports && descriptor.supports.reasoning === true;
    var source = descriptor.models || [];
    var models = [];
    for (var i = 0; i < source.length; i++) {
      var id = trim(source[i] && source[i].id);
      if (id.length) {
        models.push({ id: id, label: trim(source[i].label || source[i].name) || id, levels: reasoning ? noCodeLevelList(source[i].reasoningLevels) : [],
          defaultReasoning: trim(source[i].defaultReasoning).toLowerCase() });
      }
    }
    return { defaultModel: trim(descriptor.defaultModel), models: models };
  }

  // A model of the catalog by its id; an empty id is the agent's default model (its first one when it names none).
  function noCodeCatalogModel(catalog, model) {
    var models = catalog && catalog.models ? catalog.models : [];
    var wanted = trim(model) || trim(catalog && catalog.defaultModel);
    for (var i = 0; i < models.length; i++) {
      if (models[i].id === wanted) {
        return models[i];
      }
    }
    return !trim(model).length && !wanted.length && models.length ? models[0] : null;
  }

  // The levels of a model of the server's agent (the server's own model when none is given), as the Bridge offers them:
  // null when the Bridge does not answer or does not list that model (no levels of another model stand for it).
  function noCodeServerModelLevels(options, server, model) {
    var catalog = noCodeServerCatalog(options, server);
    var entry = catalog === null ? null : noCodeCatalogModel(catalog, typeof model === "undefined" ? server.model : model);
    return entry === null ? null : { model: entry.id, levels: entry.levels, defaultReasoning: entry.defaultReasoning };
  }

  // The model the user runs on now: theirs when it applies, else the administrators'.
  function noCodeRunModel(options, server) {
    var own = noCodeUserModel(options, server);
    return own !== null && own.offered ? own.model : server.model;
  }

  // A No Code user chooses their effort (an empty one goes back to the default). Only a level of the model they run on is
  // kept; the caller is the user of the session, checked as a save of the server settings is.
  function saveNoCodeUserReasoning(options, server, value) {
    var refused = noCodeServerSettingsWriteRefusal();
    if (refused !== null) { return refused; }
    var file = noCodeUserReasoningFile(options);
    var wanted = trim(value).toLowerCase();
    if (!wanted.length) {
      try {
        if (file.exists()) {
          file["delete"]();
        }
      } catch (deleteError) {
        return { ok: false, status: "failed", error: { code: "not_saved", message: "not_saved: " + deleteError } };
      }
      return { ok: true, reasoning: "" };
    }
    var reasoning = noCodeServerChoice("reasoning", wanted, true);
    if (!reasoning.length) {
      return { ok: false, status: "failed", error: { code: "invalid_value", message: "invalid_value: reasoning" } };
    }
    var model = noCodeRunModel(options, server);
    var offer = noCodeServerModelLevels(options, server, model);
    if (offer === null) {
      return { ok: false, status: "failed", error: { code: "levels_unavailable",
        message: "levels_unavailable: the efforts of the model could not be read. Try again." } };
    }
    if (offer.levels.indexOf(reasoning) < 0) {
      return { ok: false, status: "failed", error: { code: "invalid_value",
        message: "invalid_value: reasoning " + reasoning + " is not offered by " + (offer.model || "the model") + " (" + offer.levels.join(", ") + ")" } };
    }
    try {
      writeJsonFile(file, { provider: server.provider, model: model, reasoning: reasoning, at: Number(now()) });
    } catch (writeError) {
      return { ok: false, status: "failed", error: { code: "not_saved", message: "not_saved: " + writeError } };
    }
    return { ok: true, reasoning: reasoning, levels: offer.levels };
  }

  // A user's own effort follows them to another model only when both models offer the same levels: elsewhere a level
  // means another thing (GLM 5.3 takes low, high and max, Mistral Large 4 low, medium and high). Otherwise it stays with
  // its model (it applies again back there) and the new model runs on its default. Answers the user's effort on `next`.
  function carryNoCodeUserReasoning(options, server, catalog, previous, next) {
    var own = trim(previous) === trim(next) ? "" : noCodeUserReasoning(options, server, previous);
    if (!own.length) {
      return noCodeUserReasoning(options, server, next);
    }
    var from = noCodeCatalogModel(catalog, previous);
    var to = noCodeCatalogModel(catalog, next);
    if (from === null || to === null || from.levels.join(",") !== to.levels.join(",") || to.levels.indexOf(own) < 0) {
      return "";
    }
    try {
      writeJsonFile(noCodeUserReasoningFile(options), { provider: server.provider, model: trim(next), reasoning: own, at: Number(now()) });
      return own;
    } catch (_ignoreNotCarried) {
      return "";
    }
  }

  // A No Code user chooses their model among those of the server's agent (an empty one goes back to the administrators'
  // model): only on the Convertigo agent, and only a model the Bridge's catalog lists; the caller is the user of the
  // session, checked as a save of the server settings is.
  function saveNoCodeUserModel(options, server, value) {
    var refused = noCodeServerSettingsWriteRefusal();
    if (refused !== null) { return refused; }
    if (!noCodeUserModelChoice(server)) {
      return { ok: false, status: "failed", error: { code: "model_locked",
        message: "model_locked: the users choose their model when the agent of the server is the Convertigo one; the administrators of the No Code Studio chose " + server.provider + "." } };
    }
    var raw = trim(value);
    var wanted = raw.length ? noCodeServerChoice("model", raw, true) : "";
    if (raw.length && !wanted.length) {
      return { ok: false, status: "failed", error: { code: "invalid_value", message: "invalid_value: model" } };
    }
    var previous = noCodeRunModel(options, server);
    var catalog = noCodeServerCatalog(options, server);
    if (catalog === null) {
      return { ok: false, status: "failed", error: { code: "models_unavailable",
        message: "models_unavailable: the models of the server's agent could not be read. Try again." } };
    }
    var entry = null;
    for (var i = 0; wanted.length && i < catalog.models.length; i++) {
      if (catalog.models[i].id === wanted) {
        entry = catalog.models[i];
      }
    }
    if (wanted.length && entry === null) {
      var ids = [];
      for (var j = 0; j < catalog.models.length; j++) {
        ids.push(catalog.models[j].id);
      }
      return { ok: false, status: "failed", error: { code: "invalid_value",
        message: "invalid_value: model " + wanted + " is not offered by the server's agent (" + ids.join(", ") + ")" } };
    }
    var file = noCodeUserModelFile(options);
    try {
      if (entry === null) {
        if (file.exists()) {
          file["delete"]();
        }
      } else {
        writeJsonFile(file, { provider: server.provider, model: entry.id, levels: entry.levels, defaultReasoning: entry.defaultReasoning, at: Number(now()) });
      }
    } catch (writeError) {
      return { ok: false, status: "failed", error: { code: "not_saved", message: "not_saved: " + writeError } };
    }
    var next = entry !== null ? entry.id : server.model;
    var reasoning = carryNoCodeUserReasoning(options, server, catalog, previous, next);
    var running = entry !== null ? entry : noCodeCatalogModel(catalog, server.model);
    return { ok: true, model: entry !== null ? entry.id : "", reasoning: reasoning, levels: running !== null ? running.levels : [] };
  }

  // agentSettingsForOptions reads the request parameters again: the server's values stay.
  function keepNoCodeServerValues(options) {
    if (options && options.noCodeServerValues) {
      options.provider = options.noCodeServerValues.provider;
      options.agentProvider = options.noCodeServerValues.provider;
      options.model = options.noCodeServerValues.model;
      options.agentModel = options.noCodeServerValues.model;
      options.reasoningEffort = options.noCodeServerValues.reasoning;
      options.reasoningLevel = "";
      options.serviceTier = "";
    }
    if (options && (options.noCodeServerValues || options.noCodeServerAdministrator === true)) {
      options.savePreferences = "false";
    }
    return options;
  }

  // ---- The Convertigo agent on a Claude model of the gateway ----
  // A model of Anthropic the gateway offers the key (anthropic/claude-sonnet-5-5: its name without the upstream path starts
  // with claude-) runs with the Claude harness, never Vibe: Claude Code through the Bridge, on the gateway's /v1/messages,
  // with the same key (the Bridge's claudeGatewayModel; the user's own key where the server gives one). The gateway decides
  // which keys see such a model, key by key: nothing here opens or closes one, and a key without one changes nothing.
  // The Bridge's catalog names the gateway model of each alias; in a No Code session the Bridge confines Claude Code to the
  // engine's policy (claudeConvertigoToolPolicy, the convertigoAgent of its start).
  function isClaudeGatewayModelName(name) {
    var text = trim(name);
    return text.indexOf("/") > 0 && /^claude-/i.test(noCodeGatewayModelAlias(text));
  }

  // the gateway name of the Claude model the Bridge's catalog lists under this name or alias, else ""
  function convertigoClaudeGatewayModel(options, model) {
    var wanted = trim(model);
    if (!wanted.length || !/^claude-/i.test(noCodeGatewayModelAlias(wanted))) {
      return "";
    }
    try {
      var cached = readJsonFile(new File(new File(agentsDirectory(resolveWorkspaceRoot(options || {})), "convertigo"), "gateway-models.json"));
      var names = cached && typeof cached === "object" && cached.models && typeof cached.models.length === "number" ? cached.models : [];
      for (var i = 0; i < names.length; i++) {
        if (isClaudeGatewayModelName(names[i]) && (trim(names[i]) === wanted || noCodeGatewayModelAlias(names[i]) === noCodeGatewayModelAlias(wanted))) {
          return trim(names[i]);
        }
      }
    } catch (_ignoreNoGatewayModels) {}
    return "";
  }

  // Claude Code running the Convertigo agent of a No Code session (convertigoClaudeRoute): its start tells the Bridge, which
  // confines it to the engine's policy. Never taken from the request: computed here from the session and the model.
  function attachConvertigoAgent(payload, options, sequence) {
    delete payload.convertigoAgent;
    if (sequence === "agent_claude_start" && normalizeSkillProfile(options || {}) === "nocode"
        && isClaudeGatewayModelName(trim(payload.model) || trim(options && (options.model || options.agentModel)))) {
      payload.convertigoAgent = "true";
    }
  }

  // The Convertigo agent asked to run a Claude model of the gateway: the request goes on as Claude Code on that model.
  function convertigoClaudeRoute(options) {
    if (!options || normalizeProvider(options.provider || options.agentProvider) !== "convertigo") {
      return options;
    }
    var gatewayModel = convertigoClaudeGatewayModel(options, options.model || options.agentModel);
    if (!gatewayModel.length) {
      return options;
    }
    options.provider = "claude";
    options.agentProvider = "claude";
    options.model = gatewayModel;
    options.agentModel = gatewayModel;
    if (options.noCodeServerValues) {
      options.noCodeServerValues.agent = "convertigo";
      options.noCodeServerValues.provider = "claude";
      options.noCodeServerValues.model = gatewayModel;
    }
    return options;
  }

  // the conversation runs the Convertigo agent: Vibe, or Claude Code on a Claude model of the gateway
  function runsConvertigoAgent(provider, model) {
    var normalized = normalizeProvider(provider);
    return normalized === "convertigo" || (normalized === "claude" && isClaudeGatewayModelName(model));
  }

  // A conversation of another agent than the server's (its administrators changed it) is not continued.
  function noCodeAgentChanged(options, state) {
    if (!options || !options.noCodeServerValues || !state || !trim(state.provider).length
        || normalizeProvider(state.provider) === normalizeProvider(options.noCodeServerValues.provider)) {
      return null;
    }
    // the same Convertigo agent, on a model of the other harness (a Claude model, or back to Vibe's)
    if (normalizeProvider(options.noCodeServerValues.agent || options.noCodeServerValues.provider) === "convertigo"
        && runsConvertigoAgent(state.provider, state.model)) {
      return { ok: false, status: "failed", error: { code: "model_harness_changed",
        message: "model_harness_changed: The model you chose runs with another engine than this conversation. Start a new conversation to use it." },
        state: publicState(state) };
    }
    return { ok: false, status: "failed", error: { code: "agent_changed",
      message: "agent_changed: The administrators of the No Code Studio changed the agent of Tigo. Start a new conversation." },
      state: publicState(state) };
  }

  // The settings the Bridge answers for a No Code user: the server's agent, model and effort are the defaults; the
  // preference is the model and the effort the user runs on (their own saved choices of the Bridge are ignored).
  function applyNoCodeServerDefaults(options, settings) {
    var server = noCodeServerSettings(options);
    if (server === null || !settings || typeof settings !== "object") {
      return settings;
    }
    // the settings screen of an administrator is the server's (every answer says so, a conversation's settings too)
    server.administrator = (options && options.noCodeServerAdministrator === true) || isNoCodeAdministrator();
    if (options && options.noCodeServerSaved && options.noCodeServerSaved.ok === false) {
      server.saveError = options.noCodeServerSaved.error;
    }
    // the caller's own model (userModel, "" when they follow the administrators' model; one the gateway no longer offers
    // is userModelUnavailable and does not apply) and their own effort for the model they run on ("" when they follow the
    // default); the screen of an administrator shows the server's values, their composer their own
    var own = noCodeUserModel(options, server);
    var applies = own !== null && own.offered;
    server.userModelAllowed = noCodeUserModelChoice(server);
    server.userModel = applies ? own.model : "";
    server.userModelUnavailable = own !== null && !applies ? own.model : "";
    var model = applies ? own.model : server.model;
    server.userReasoning = noCodeUserReasoning(options, server, model);
    server.userReasoningAllowed = true;
    var defaults = { provider: server.provider, model: server.model, reasoning: server.reasoning };
    settings.defaults = defaults;
    settings.preferences = server.administrator === true
      ? { provider: server.provider, model: server.model, reasoning: server.reasoning, confirmed: true, source: "server" }
      : { provider: server.provider, model: model, reasoning: server.userReasoning || noCodeDefaultReasoning(server, applies ? own : null), confirmed: true, source: "server" };
    settings.serverSettings = server;
    return settings;
  }

  // Canonical HTTP origin; only the configured endpoint may carry a path.
  function noCodeSettingsOrigin(value, endpoint) {
    try {
      var uri = new java.net.URI(trim(value));
      var scheme = trim(uri.getScheme()).toLowerCase(), host = trim(uri.getHost()).toLowerCase();
      if ((scheme !== "http" && scheme !== "https") || !host.length || uri.getUserInfo() !== null
          || uri.getRawQuery() !== null || uri.getRawFragment() !== null) {
        return "";
      }
      var path = trim(uri.getRawPath());
      if (endpoint !== true && path.length && path !== "/") {
        return "";
      }
      var port = Number(uri.getPort());
      return scheme + "://" + host + ":" + (port < 0 ? (scheme === "https" ? 443 : 80) : port);
    } catch (_ignoreSettingsOrigin) {
      return "";
    }
  }

  // Server settings writes use POST and check every supplied Origin before considering a session token.
  // Checking the engine token ourselves is intentional: its generic checker can issue a token on first use.
  // A token is checked against the one the engine issued to this session. The c8o SDK of the panel sends whatever its
  // origin keeps in localStorage under x-xsrf-token, a key the engine's administration console writes too, and the
  // engine issues none to a No Code session (API calls and user services answer no token): a token left there by an
  // ended console session proves nothing either way, and the server's Origin decides, as for "Fetch". It refused every
  // save of a No Code administrator who had once opened the console in that browser (test-nocode, 16/11). A browser
  // request marked Sec-Fetch-Site: cross-site is refused whatever else it carries (convertigo/c8oprj-lib-convertigo-assistant#5).
  function noCodeServerSettingsWriteRefusal() {
    var denied = function (code) {
      return { ok: false, status: "failed", error: { code: code,
        message: "The server settings must be saved from this server's settings page using POST." } };
    };
    try {
      var req = context.httpServletRequest;
      if (req === null || String(req.getMethod()) !== "POST") {
        return denied("post_required");
      }
      // a browser says when another site sent the request: refused before anything else is considered
      if (trim(req.getHeader("Sec-Fetch-Site")).toLowerCase() === "cross-site") {
        return denied("request_origin_required");
      }
      var originHeader = req.getHeader("Origin");
      var hasOrigin = originHeader !== null && typeof originHeader !== "undefined";
      if (hasOrigin) {
        var origin = noCodeSettingsOrigin(originHeader, false);
        if (!origin.length) { return denied("request_origin_required"); }
        var direct = noCodeSettingsOrigin(String(req.getRequestURL()), true);
        var configured = noCodeSettingsOrigin(configuredConvertigoBaseUrl(), true);
        if (origin !== direct && (!configured.length || origin !== configured)) {
          return denied("request_origin_required");
        }
      }
      var supplied = trim(req.getHeader("X-Xsrf-Token"));
      if (!supplied.length) { supplied = trim(req.getParameter("__xsrfToken")); }
      if (supplied.length && supplied !== "Fetch") {
        var expected = trim(Packages.com.twinsoft.convertigo.engine.enums.SessionAttribute.xsrfToken.get(context.httpSession));
        if (expected.length) {
          return MessageDigest.isEqual(new java.lang.String(supplied).getBytes("UTF-8"),
            new java.lang.String(expected).getBytes("UTF-8")) ? null : denied("request_token_required");
        }
      }
      return hasOrigin ? null : denied("request_token_required");
    } catch (_ignoreSettingsRequest) {
      return denied("request_origin_required");
    }
  }

  // Writes the symbols of the given keys (a value left empty removes its symbol); the caller is an administrator.
  function saveNoCodeServerSettings(values) {
    var refused = noCodeServerSettingsWriteRefusal();
    if (refused !== null) { return refused; }
    if (!values || typeof values !== "object") {
      return { ok: false, status: "failed", error: { code: "invalid_value", message: "invalid_value: settings is not a JSON object" } };
    }
    // every value is checked before any symbol is written
    var planned = [];
    for (var key in NOCODE_SERVER_SYMBOLS) {
      if (!Object.prototype.hasOwnProperty.call(NOCODE_SERVER_SYMBOLS, key) || !Object.prototype.hasOwnProperty.call(values, key)) {
        continue;
      }
      var raw = trim(values[key]);
      var checked = raw.length ? noCodeServerChoice(key, raw, true) : "";
      if (raw.length && !checked.length) {
        return { ok: false, status: "failed", error: { code: "invalid_value", message: "invalid_value: " + key } };
      }
      planned.push({ name: NOCODE_SERVER_SYMBOLS[key], value: checked });
    }
    var written = [];
    for (var p = 0; p < planned.length; p++) {
      var name = planned[p].name;
      var value = planned[p].value;
      try {
        if (value.length) {
          if (serverSymbolValue(name) !== value) {
            Engine.theApp.databaseObjectsManager.symbolsEdit(name, name, value);
          }
        } else if (serverSymbolValue(name).length) {
          Engine.theApp.databaseObjectsManager.symbolsDelete(name);
        }
        written.push(name);
      } catch (symbolError) {
        return { ok: false, status: "failed", error: { code: "symbol_not_saved", message: "symbol_not_saved: " + name + ": " + symbolError } };
      }
    }
    try { log.info("(lib_ConvertigoAssistant) No Code agent settings saved: " + written.join(", ")); } catch (_ignoreNoLog) {}
    return { ok: true, written: written };
  }

  // A sequence variable is a Java string: only a plain object is taken as it is. null when it is no JSON object.
  function settingsObjectOf(value) {
    try {
      var values = Object.prototype.toString.call(value) === "[object Object]" ? value : JSON.parse(trim(value) || "{}");
      return values && typeof values === "object" ? values : null;
    } catch (_ignoreBadSettings) {
      return null;
    }
  }

  // The user of the session and the server's settings, for a save of their own choice (what: "effort" or "model"):
  // {caller, server, values}, or {refused}. A No Code user with the Tigo right, on a server whose C8Oforms administers
  // Tigo; an administrator sets their own choice here too (the server's values are saved with save).
  function noCodeCallerChoice(options, what) {
    if (isLocalStudio() || !agentAccessSequenceAvailable()) {
      return { refused: { ok: false, status: "failed", error: { code: "not_managed",
        message: "not_managed: the " + what + " of each user exists where the administrators of the No Code Studio set Tigo." } } };
    }
    var refused = noCodeAgentRefusal();
    if (refused !== null) {
      return { refused: refused };
    }
    var caller = withCallerUserId({ userId: "", agentProfile: "nocode", skillProfile: "nocode" });
    var server = trim(caller.userId).length ? noCodeServerSettings(caller) : null;
    if (server === null) {
      return { refused: { ok: false, status: "failed", error: { code: "authentication_required",
        message: "authentication_required: sign in to the No Code Studio to choose your " + what + "." } } };
    }
    var values = settingsObjectOf(options.settings);
    if (values === null) {
      return { refused: { ok: false, status: "failed", error: { code: "invalid_value", message: "invalid_value: settings is not a JSON object" } } };
    }
    return { caller: caller, server: server, values: values };
  }

  // AgentServerSettings action reasoning: the effort of the user of the session for the model they run on (settings
  // {reasoning}; empty goes back to the default).
  function saveCallerReasoning(options) {
    var choice = noCodeCallerChoice(options, "effort");
    if (choice.refused) {
      return choice.refused;
    }
    var server = choice.server;
    var saved = saveNoCodeUserReasoning(choice.caller, server, choice.values.reasoning);
    if (saved.ok === false) {
      return saved;
    }
    try { log.info("(lib_ConvertigoAssistant) No Code effort of a user saved: " + (saved.reasoning || "server default")); } catch (_ignoreNoLog) {}
    return { ok: true, status: "ok", userReasoning: saved.reasoning, levels: saved.levels || [],
      settings: { provider: server.provider, model: server.model, reasoning: server.reasoning } };
  }

  // AgentServerSettings action model: the model of the user of the session among those of the server's agent (settings
  // {model}; empty goes back to the administrators' model). Answers their effort on it (userReasoning: carried over from
  // the previous model only when both offer the same levels) and its levels.
  function saveCallerModel(options) {
    var choice = noCodeCallerChoice(options, "model");
    if (choice.refused) {
      return choice.refused;
    }
    var server = choice.server;
    var saved = saveNoCodeUserModel(choice.caller, server, choice.values.model);
    if (saved.ok === false) {
      return saved;
    }
    try { log.info("(lib_ConvertigoAssistant) No Code model of a user saved: " + (saved.model || "server default")); } catch (_ignoreNoLog) {}
    return { ok: true, status: "ok", userModel: saved.model, userReasoning: saved.reasoning, levels: saved.levels || [],
      settings: { provider: server.provider, model: server.model, reasoning: server.reasoning } };
  }

  // AgentServerSettings: read (any caller of the agent) or save (an administrator of the No Code Studio, a WEB_ADMIN
  // session, or the Studio) the server settings of the No Code agent; reasoning and model save the caller's own effort
  // and model.
  C8O.assistantAgentBridge.serverSettings = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = options || {};
    var action = trim(options.action).toLowerCase() || "get";
    if (action === "reasoning") {
      return saveCallerReasoning(options);
    }
    if (action === "model") {
      return saveCallerModel(options);
    }
    var administrator = isNoCodeAdministrator();
    if (action === "save") {
      if (!administrator) {
        return { ok: false, status: "failed", error: { code: "not_administrator",
          message: "not_administrator: only an administrator of the No Code Studio sets Tigo for the server." } };
      }
      var values = settingsObjectOf(options.settings);
      if (values === null) {
        return { ok: false, status: "failed", error: { code: "invalid_value", message: "invalid_value: settings is not a JSON object" } };
      }
      var saved = saveNoCodeServerSettings(values);
      if (saved.ok === false) {
        return saved;
      }
    }
    var read = readNoCodeServerSettings();
    return { ok: true, status: "ok", administrator: administrator, settings: read.values, symbols: read.symbols,
      choices: { provider: NOCODE_SERVER_PROVIDERS, reasoning: NOCODE_SERVER_REASONING, writeConfirm: NOCODE_SERVER_CHOICES.writeConfirm,
        feedbackPolicy: NOCODE_SERVER_CHOICES.feedbackPolicy, stackChannel: NOCODE_SERVER_CHOICES.stackChannel } };
  };

  // For the C8Oforms administration of Tigo: whether the user of the session administers this No Code Studio.
  C8O.assistantAgentBridge.agentAccess = function () {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    var access = agentAccessOfSession(true);
    if (isLocalStudio() || isWebAdminSession()) {
      access.tigo = true;
      access.admin = true;
    }
    return { ok: true, status: "ok", access: access };
  };

  // The key goes only to this engine's Bridge: at the configured engine URL, or on a loopback host at the port that
  // received the request. A bridgeBaseUrl sent by a caller, or a request Host header, never receives it.
  function isOwnBridgeUrl(urlText) {
    try {
      var target = new java.net.URI(trim(urlText));
      var configured = configuredConvertigoBaseUrl();
      if (configured.length && String(target.normalize()) === String(new java.net.URI(configured + BRIDGE_JSON_PATH).normalize())) {
        return true;
      }
      var scheme = trim(target.getScheme()).toLowerCase();
      var host = trim(target.getHost()).toLowerCase();
      var port = target.getPort() >= 0 ? target.getPort() : (scheme === "https" ? 443 : 80);
      if (["localhost", "127.0.0.1", "[::1]", "::1"].indexOf(host) < 0 || !/^https?$/.test(scheme)) {
        return false;
      }
      var request = context.httpServletRequest;
      return port === Number(request.getLocalPort()) && trim(target.getPath()) === trim(request.getContextPath()) + BRIDGE_JSON_PATH;
    } catch (_ignoreBridgeUrl) {
      return false;
    }
  }

  // everything the call needs (url, payload, caller key) is resolved in the request; the thread only posts
  function startBackgroundPost(urlText, params, timeoutMs, headers) {
    var thread = new java.lang.Thread(new java.lang.Runnable({
      run: function () {
        try {
          postForm(urlText, params, timeoutMs, headers);
        } catch (_ignoreBackgroundPost) {}
      }
    }), "c8o-assistant-background-call");
    thread.setDaemon(true);
    thread.start();
  }

  function postForm(urlText, params, timeoutMs, headers) {
    var url = new URL(urlText);
    var host = String(url.getHost()).toLowerCase();
    var loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    var engineClient = null;
    try { if (typeof Engine !== "undefined" && Engine.theApp) { engineClient = Engine.theApp.httpClient4; } } catch (_olderEngineHttpClient) {}
    if (!loopback && engineClient && typeof engineClient.execute === "function") {
      var post = new Packages.org.apache.http.client.methods.HttpPost(urlText);
      post.setConfig(Packages.org.apache.http.client.config.RequestConfig.custom()
        .setConnectTimeout(timeoutMs).setSocketTimeout(timeoutMs).setConnectionRequestTimeout(timeoutMs)
        .setCookieSpec(Packages.org.apache.http.client.config.CookieSpecs.IGNORE_COOKIES)
        .setRedirectsEnabled(false).build());
      post.setHeader("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
      post.setHeader("Accept", "application/json");
      for (var engineHeader in headers || {}) {
        if (Object.prototype.hasOwnProperty.call(headers, engineHeader)) { post.setHeader(engineHeader, headers[engineHeader]); }
      }
      var engineSlot = bridgeSessionSlot(params);
      var engineCookie = bridgeSessionCookie(params, engineSlot);
      if (engineCookie.length) { post.setHeader("Cookie", engineCookie); }
      post.setEntity(new Packages.org.apache.http.entity.StringEntity(encodeForm(params), StandardCharsets.UTF_8));
      var response = null;
      try {
        // The engine owns PAC routing/authentication; the caller owns this Bridge session's cookies.
        response = engineClient.execute(post);
        var status = Number(response.getStatusLine().getStatusCode());
        // every Set-Cookie: a gateway in front of the engine sets its own before JSESSIONID
        var setCookies = [];
        var engineHeaders = typeof response.getHeaders === "function" ? response.getHeaders("Set-Cookie") : [response.getFirstHeader("Set-Cookie")];
        for (var h = 0; engineHeaders !== null && h < engineHeaders.length; h++) {
          if (engineHeaders[h] !== null) { setCookies.push(String(engineHeaders[h].getValue())); }
        }
        rememberBridgeSessionCookie(params, engineSlot, setCookies);
        var entity = response.getEntity();
        var engineText = entity === null ? "" : readStream(entity.getContent());
        if (status >= 300) { throw new Error("HTTP " + status + " from agent bridge: " + engineText); }
        return trim(engineText).length ? JSON.parse(engineText) : {};
      } finally {
        try { if (response !== null) { response.close(); } } catch (_ignoreEngineResponseClose) {}
      }
    }
    var conn = loopback ? url.openConnection(Packages.java.net.Proxy.NO_PROXY) : url.openConnection();
    conn.setRequestMethod("POST");
    conn.setConnectTimeout(timeoutMs);
    conn.setReadTimeout(timeoutMs);
    conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
    conn.setRequestProperty("Accept", "application/json");
    for (var header in headers || {}) {
      if (Object.prototype.hasOwnProperty.call(headers, header)) {
        conn.setRequestProperty(header, headers[header]);
      }
    }
    var sessionSlot = bridgeSessionSlot(params);
    var sessionCookie = bridgeSessionCookie(params, sessionSlot);
    if (sessionCookie.length) {
      conn.setRequestProperty("Cookie", sessionCookie);
    }
    conn.setDoOutput(true);

    var body = encodeForm(params);
    var bytes = new java.lang.String(body).getBytes(StandardCharsets.UTF_8);
    var out = conn.getOutputStream();
    out.write(bytes);
    out.close();

    var code = conn.getResponseCode();
    rememberBridgeSessionCookie(params, sessionSlot, connectionSetCookies(conn));
    var text = readStream(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
    if (code >= 400) {
      throw new Error("HTTP " + code + " from agent bridge: " + text);
    }
    if (!trim(text).length) {
      return {};
    }
    return JSON.parse(text);
  }

  // every Set-Cookie value of a URLConnection answer (getHeaderField gives one of them only)
  function connectionSetCookies(conn) {
    var values = [];
    var fields = typeof conn.getHeaderFields === "function" ? conn.getHeaderFields() : null;
    if (fields !== null && fields && typeof fields.entrySet === "function") {
      var entries = fields.entrySet().iterator();
      while (entries.hasNext()) {
        var entry = entries.next();
        if (entry.getKey() !== null && String(entry.getKey()).toLowerCase() === "set-cookie") {
          var list = entry.getValue();
          for (var i = 0; i < list.size(); i++) { values.push(String(list.get(i))); }
        }
      }
      return values;
    }
    var single = conn.getHeaderField("Set-Cookie");
    return single === null || typeof single === "undefined" ? values : [String(single)];
  }

  // background: the request does not wait for the call (the prewarm of a conversation); its answer is dropped
  function bridgeCall(options, sequence, params, timeoutMs, background) {
    requireBridgeCaller();
    var payload = {
      __connector: "void",
      __sequence: sequence
    };
    for (var key in params) {
      if (Object.prototype.hasOwnProperty.call(params, key)) {
        payload[key] = params[key];
      }
    }
    if (!payload.workspaceRoot && options.workspaceRoot) {
      payload.workspaceRoot = options.workspaceRoot;
    }
    if (!payload.projectId && (options.primaryProject || options.projectId)) {
      payload.projectId = options.primaryProject || options.projectId;
    }
    if (!payload.userId && options.userId) {
      payload.userId = options.userId;
    }
    if (!payload.conversationId && (options.conversationId || options.threadid)) {
      payload.conversationId = options.conversationId || options.threadid;
    }
    if (shouldAttachMcpTokenHandle(sequence)) {
      attachMcpTokenHandle(payload, options);
    }
    attachGatewayKeyHandle(payload, options, sequence);
    // In the Studio, the engine gives every caller of a sequence one shared context unless its name starts with
    // "studio_", and serializes the requests on it: each read of a viewer waited behind the long-poll of the run pilot,
    // whatever its session. Each viewer gets a context of its own, stable for its HTTP session and the conversation:
    // a new context per read (removal was not honoured) filled the engine's 1500 contexts in an hour and every request
    // then failed with HTTP 500.
    if (sequence === "agent_events") {
      var eventsKey = String(params && (params.handle || params.threadid) || "") + "|" + callerSessionId();
      payload.__context = "studio_assistant_events_" + java.lang.Integer.toHexString(new java.lang.String(eventsKey).hashCode());
    }
    // The settings are only read: they get a context of their own too. On the shared one, a No Code panel's check of the
    // agent waited 29 s behind the starts of two panels and a prewarmed Vibe, and its 15-s limit opened the settings
    // (test-nocode, reloads of No Code Studio). A full read (update checks, a model catalog refresh: up to a minute) has
    // a context apart from the light ones: the engine serializes the requests of one context, and a Continue or a save
    // of the settings screen waited ~40 s behind the full check of the same screen (test-nocode, 16/11).
    if (sequence === "agent_settings") {
      var presenceRead = !!params && (params.runtimePresenceOnly === true || /^(true|1|yes|on)$/i.test(trim(params.runtimePresenceOnly)));
      var settingsContextKind = presenceRead ? "" : "full_";
      var settingsProvider = trim(params && params.provider).toLowerCase();
      var providerContext = ["convertigo", "codex", "vibe", "claude"].indexOf(settingsProvider) >= 0 ? settingsProvider + "_" : "";
      payload.__context = "studio_assistant_settings_" + settingsContextKind + providerContext + java.lang.Integer.toHexString(new java.lang.String(callerSessionId()).hashCode());
    }
    // A Stop never queues. On the shared context its interrupt waited behind the other calls of the panel, the start of
    // the next spare process above all (a background call of the turn that took the previous one): Stop clicked during a
    // tool call left the turn running 15 s, the time of that cold start (test-nocode, 11/12; 13.7 s on a bench with a
    // start slowed to 20 s, 0.2 s without one). The interrupt only signals the running turn of its handle, and a turn
    // not started yet is stopped by the cancellation mark the sending path reads after its start and its prompt. The
    // close that follows a turn that does not stop keeps the shared context: it must come after the start it undoes.
    if (sequence === "agent_interrupt") {
      var interruptKey = String(params && params.handle || "") + "|" + callerSessionId();
      payload.__context = "studio_assistant_interrupt_" + java.lang.Integer.toHexString(new java.lang.String(interruptKey).hashCode());
    }
    var bridgeUrl = trim(options.bridgeBaseUrl) || defaultBridgeUrl(options);
    // an agent process starts in this engine (a prewarm too): the user's Tigo requests come here from now on
    if (/^agent_[a-z]+_start$/.test(sequence) && isOwnBridgeUrl(bridgeUrl)) {
      pinTigoSessionHere(sequence);
    }
    var headers = { "X-Convertigo-No-Log": "true" };
    if (isOwnBridgeUrl(bridgeUrl)) {
      headers[BRIDGE_CALLER_KEY_HEADER] = bridgeCallerKey();
    }
    sendMark(sequence + "/payload");
    if (background === true) {
      startBackgroundPost(bridgeUrl, payload, timeoutMs || 70000, headers);
      return { ok: true, status: "background" };
    }
    var response = postForm(bridgeUrl, payload, timeoutMs || 70000, headers);
    sendMark(sequence);
    if (response && response.error && /agent_bridge_caller_refused/.test(String(response.error.details || response.error.message || ""))) {
      throw new Error("agent_bridge_caller_refused: the agent bridge at " + bridgeUrl + " refused the Assistant");
    }
    if (normalizeSkillProfile(options) === "nocode" && response && response.document && response.document.error) {
      throw new Error(trim(response.document.error.message) || "Agent bridge request failed");
    }
    return response && typeof response.result !== "undefined" ? response.result : response;
  }

  function bridgeStatus(value) {
    return trim(value && value.status).toLowerCase();
  }

  // A start or a prompt of a send is accepted only when the Agent Bridge answers ok: true (every answer of its start and
  // prompt sequences says ok). Anything else is a refusal like {ok: false}: the engine's error document of a sequence
  // that threw ({error: {...}} or {document: {error: {...}}}), no answer, an answer of another shape. It was taken as
  // accepted: the send answered "queued" with the turn's cursor at 0, and the panel read the session's events from its
  // start as the answer of the turn (common bench 11/12). ok: false is kept as it is (busy, a start required).
  function acceptedBridgeAnswer(result) {
    if (result && typeof result === "object" && (result.ok === true || result.ok === false)) {
      return result;
    }
    var error = result && typeof result === "object" ? (result.document && typeof result.document === "object" ? result.document.error : result.error) : null;
    var message = error && typeof error === "object" ? trim(error.message || error.details || error.code) : trim(error);
    return { ok: false, status: "failed", error: message.length ? message : "The agent bridge gave no answer the message could rely on." };
  }

  function codexPromptRequiresStart(result) {
    var status = bridgeStatus(result);
    if (status === "not_found" || status === "not_running" || status === "restart_required") {
      return true;
    }
    var error = trim(result && result.error).toLowerCase();
    return error.indexOf("unknown handle") >= 0 || error.indexOf("thread id is missing") >= 0;
  }

  function rememberCodexSessionFromResult(state, result) {
    if (!state || !result) {
      return;
    }
    if (result.state && (result.state.codexThreadId || result.state.sessionId)) {
      state.externalSessionId = String(result.state.codexThreadId || result.state.sessionId);
    } else if (result.codexThreadId) {
      state.externalSessionId = String(result.codexThreadId);
    } else if (result.state && result.state.sessionId) {
      state.externalSessionId = String(result.state.sessionId);
    } else if (result.sessionId) {
      state.externalSessionId = String(result.sessionId);
    }
    if (state.resourceContextEpoch === state.provider + ":" && state.externalSessionId) {
      state.resourceContextEpoch = state.provider + ":" + state.externalSessionId;
    }
    rememberSessionSandbox(state, result.state);
  }

  // What the conversation's agent may do, as its Bridge status says (Bridge 0.4.28 and later): kept with the
  // conversation for the page's sandbox badge. An older Bridge says nothing and the conversation keeps what it had.
  function publicSessionSandbox(value) {
    var policies = ["mcp-only", "files", "sandboxed-shell", "full"];
    if (!value || typeof value !== "object") {
      return null;
    }
    var policy = trim(value.policy);
    if (policies.indexOf(policy) < 0) {
      return null;
    }
    var scope = trim(value.scope) === "nocode" ? "nocode" : "studio";
    var source = trim(value.source);
    var configured = trim(value.configured);
    var abi = Math.floor(Number(value.landlockAbi));
    return {
      scope: scope,
      policy: scope === "studio" ? "full" : policy,
      source: scope === "studio" ? "studio" : (source === "harness" ? "harness" : "engine"),
      configured: scope !== "studio" && policies.indexOf(configured) >= 0 && configured !== policy ? configured : "",
      confined: scope !== "studio" && value.confined === true,
      landlockAbi: scope !== "studio" && abi > 0 && abi < 1000 ? abi : 0
    };
  }

  function rememberSessionSandbox(state, bridgeState) {
    var sandbox = publicSessionSandbox(bridgeState && bridgeState.sandbox);
    if (state && sandbox !== null) {
      state.sandbox = sandbox;
    }
  }

  function providerHomeScope(options, primaryName, secondaryName, defaultValue) {
    var value = trim(options[primaryName] || options.homeScope);
    if (!value.length && secondaryName) {
      value = trim(options[secondaryName]);
    }
    return value.length ? value : defaultValue;
  }

  function providerHomeScopeForRun(options, primaryName) {
    if (existingViewerCdpEndpoint(options).length) {
      return "conversation";
    }
    var value = trim(options[primaryName] || options.homeScope || options.scope);
    return value.length ? value : "user";
  }

  function codexHomeScopeForRun(options) {
    if (existingViewerCdpEndpoint(options).length) {
      return "conversation";
    }
    var value = trim(options.codexHomeScope || options.homeScope || options.scope);
    if (value.length) {
      return value;
    }
    return "user";
  }

  function codexHomeForRun(options, scope) {
    options = options || {};
    var normalizedScope = trim(scope).toLowerCase();
    if (existingViewerCdpEndpoint(options).length && normalizedScope === "conversation") {
      return "";
    }
    return sanitizeCodexHome(options.codexHome);
  }

  function codexViewerSessionNeedsFreshThread(options, state) {
    if (!state || !trim(state.externalSessionId).length) {
      return false;
    }
    if (!existingViewerCdpEndpoint(options).length) {
      return false;
    }
    if (normalizeProvider(state.provider) === "claude") {
      var claudeHome = trim(state.claudeHome);
      return claudeHome.length && !isConversationScopedClaudeHome(claudeHome);
    }
    var home = trim(state.codexHome || state.agentHome);
    return home.length && !isConversationScopedCodexHome(home);
  }

  function isConversationScopedClaudeHome(value) {
    var text = trim(value).replace(/\\/g, "/");
    return text.indexOf("/conversations/") >= 0 && /\/claude-home\/?$/.test(text);
  }

  function clearCodexExternalSession(state) {
    if (!state) {
      return;
    }
    state.externalSessionId = "";
    state.codexThreadId = "";
    state.sessionId = "";
  }

  function agentStartPayload(state, options, provider, installRequested) {
    options = options || {};
    provider = normalizeProvider(provider || (state && state.provider));
    var harness = providerHarness(provider);
    var env = {};
    if (harness === "codex") {
      var codexScope = codexHomeScopeForRun(options);
      return {
        handle: state.handle,
        cwd: state.cwd,
        codexHome: codexHomeForRun(options, codexScope),
        codexHomeScope: codexScope,
        conversationId: state.threadid || state.conversationId || "",
        projectId: state.primaryProject || state.projectId || "",
        userId: state.userId || state.userKey || "",
        agentProfile: state.agentProfile || state.skillProfile || options.agentProfile || options.skillProfile || "",
        skillProfile: state.skillProfile || options.skillProfile || options.agentProfile || "",
        assistantContext: state.assistantContext || options.assistantContext || "",
        assistantSurface: state.assistantSurface || options.assistantSurface || "",
        // the yaml profile gives the Codex home the c8o command (editProfileApplies)
        editProfile: editProfileApplies(state, options) ? effectiveEditProfile(state.editProfile) : "",
        codexPath: trim(options.codexPath || options.commandPath),
        install: installRequested ? "true" : "false",
        nodeVersion: trim(options.nodeVersion),
        nodeDir: trim(options.nodeDir || options.nodeInstallDir),
        npmPath: trim(options.npmPath),
        allowNodeDownload: typeof options.allowNodeDownload === "undefined" ? "" : options.allowNodeDownload,
        codexPackage: trim(options.codexPackage || options.packageName),
        codexVersion: trim(options.codexVersion || options.packageVersion),
        codexInstallMethod: trim(options.codexInstallMethod || options.installMethod),
        codexInstallTimeoutMs: trim(options.codexInstallTimeoutMs),
        forceCodexInstall: typeof options.forceCodexInstall === "undefined" ? "" : options.forceCodexInstall,
        mcpSkillsSourceDir: trim(options.mcpSkillsSourceDir || options.skillsSourceDir || options.convertigoMcpDir),
        skipSkillsInstall: typeof options.skipSkillsInstall === "undefined" ? "" : options.skipSkillsInstall,
        mcpEndpoint: state.mcpEndpoint,
        browserDebugUrl: trim(options.browserDebugUrl),
        browserDevToolsJsonUrl: trim(options.browserDevToolsJsonUrl),
        browserDevToolsWebSocketUrl: trim(options.browserDevToolsWebSocketUrl),
        playwrightCdpEndpoint: trim(options.playwrightCdpEndpoint || options.viewerCdpEndpoint),
        playwrightMcpEndpoint: trim(options.playwrightMcpEndpoint),
        viewerCdpEndpoint: trim(options.viewerCdpEndpoint),
        agentRevealMode: revealModeOption(options),
        env: JSON.stringify(env),
        codexThreadId: state.externalSessionId || "",
        model: state.model || "",
        reasoningEffort: state.reasoningEffort || "",
        serviceTier: state.serviceTier || ""
      };
    }
    if (harness === "claude") {
      var claudeScope = providerHomeScopeForRun(options, "claudeHomeScope");
      return {
        handle: state.handle,
        cwd: state.cwd,
        claudeHome: claudeScope === "conversation" ? "" : trim(options.claudeHome || state.claudeHome),
        claudeHomeScope: claudeScope,
        homeScope: claudeScope,
        conversationId: state.threadid || state.conversationId || "",
        projectId: state.primaryProject || state.projectId || "",
        userId: state.userId || state.userKey || "",
        agentProfile: state.agentProfile || state.skillProfile || options.agentProfile || options.skillProfile || "",
        skillProfile: state.skillProfile || options.skillProfile || options.agentProfile || "",
        assistantContext: state.assistantContext || options.assistantContext || "",
        assistantSurface: state.assistantSurface || options.assistantSurface || "",
        // the yaml profile gives the Claude home the c8o command (editProfileApplies)
        editProfile: editProfileApplies(state, options) ? effectiveEditProfile(state.editProfile) : "",
        claudePath: trim(options.claudePath || options.commandPath),
        install: installRequested ? "true" : "false",
        nodeVersion: trim(options.nodeVersion),
        nodeDir: trim(options.nodeDir || options.nodeInstallDir),
        npmPath: trim(options.npmPath),
        allowNodeDownload: typeof options.allowNodeDownload === "undefined" ? "" : options.allowNodeDownload,
        claudePackage: trim(options.claudePackage),
        claudeVersion: trim(options.claudeVersion),
        forceClaudeInstall: typeof options.forceClaudeInstall === "undefined" ? "" : options.forceClaudeInstall,
        mcpSkillsSourceDir: trim(options.mcpSkillsSourceDir || options.skillsSourceDir || options.convertigoMcpDir),
        skipSkillsInstall: typeof options.skipSkillsInstall === "undefined" ? "" : options.skipSkillsInstall,
        mcpEndpoint: state.mcpEndpoint,
        browserDebugUrl: trim(options.browserDebugUrl),
        browserDevToolsJsonUrl: trim(options.browserDevToolsJsonUrl),
        browserDevToolsWebSocketUrl: trim(options.browserDevToolsWebSocketUrl),
        playwrightCdpEndpoint: trim(options.playwrightCdpEndpoint || options.viewerCdpEndpoint),
        playwrightMcpEndpoint: trim(options.playwrightMcpEndpoint),
        viewerCdpEndpoint: trim(options.viewerCdpEndpoint),
        agentRevealMode: revealModeOption(options),
        env: JSON.stringify(env),
        sessionId: state.externalSessionId || "",
        claudeSessionId: state.externalSessionId || "",
        model: state.model || "",
        reasoningEffort: state.reasoningEffort || ""
      };
    }
    var vibeScope = providerHomeScopeForRun(options, "vibeHomeScope");
    return {
      handle: state.handle,
      cwd: state.cwd,
      vibeProfile: vibeProfileForProvider(provider),
      vibeHome: vibeScope === "conversation" ? "" : trim(options.vibeHome),
      vibeHomeScope: vibeScope,
      homeScope: vibeScope,
      conversationId: state.threadid || state.conversationId || "",
      projectId: state.primaryProject || state.projectId || "",
      userId: state.userId || state.userKey || "",
      agentProfile: state.agentProfile || state.skillProfile || options.agentProfile || options.skillProfile || "",
      skillProfile: state.skillProfile || options.skillProfile || options.agentProfile || "",
      assistantContext: state.assistantContext || options.assistantContext || "",
      assistantSurface: state.assistantSurface || options.assistantSurface || "",
      // the conversation's edit profile: its MCP header, file tool permissions and instructions (the Bridge, Vibe only)
      editProfile: effectiveEditProfile(state.editProfile),
      install: installRequested ? "true" : "false",
      mcpEndpoint: state.mcpEndpoint,
      model: state.model || "",
      reasoningEffort: state.reasoningEffort || "",
      // Lets the harness reload the conversation when its process had to be restarted.
      sessionId: state.externalSessionId || "",
      env: JSON.stringify(env),
      browserDebugUrl: trim(options.browserDebugUrl),
      browserDevToolsJsonUrl: trim(options.browserDevToolsJsonUrl),
      browserDevToolsWebSocketUrl: trim(options.browserDevToolsWebSocketUrl),
      playwrightCdpEndpoint: trim(options.playwrightCdpEndpoint || options.viewerCdpEndpoint),
      playwrightMcpEndpoint: trim(options.playwrightMcpEndpoint),
      viewerCdpEndpoint: trim(options.viewerCdpEndpoint),
      credentialsPolicy: trim(options.credentialsPolicy || options.envPolicy) || "vibe-home",
      agentRevealMode: revealModeOption(options),
      mcpCatalogKey: mcpCatalogKey(state),
      // the panel shows the agent's questions and, in the ask mode, its permission requests (question/request,
      // permission/request); an older Bridge ignores it
      panelInteractions: "questions,permissions",
      requestTimeoutMs: "60000"
    };
  }

  // A No Code conversation's Vibe took 11 s to start, process and session, before its first answer (test-nocode).
  // Opening the panel (not a panel that opens again the conversation of a reloaded No Code Studio, restoreConversation)
  // starts one in the background for the user's next conversation, whose first message takes it
  // (takePrewarmedConversation) and starts the next one. Nothing of that conversation is saved before its first message.
  // The Bridge keeps that spare process idle without its first message for agentbridge.vibe.prewarm_ttl_seconds (30 min
  // by default; it was 3 min), one per user, and restarts it on that message if the start asks for another
  // configuration. The record of the spare lives in the server store under its user and agent (the Bridge keeps one per
  // user too), so that a new HTTP session of the user still finds it: on test-nocode a C8Oforms session ends after 60 s
  // idle, and in a month 10 of the 25 new conversations that paid a 15-20 s start had a live prewarm nobody took. A
  // server without that store keeps it in the HTTP session, as before.
  var PREWARM_SESSION_KEY = "lib_ConvertigoAssistant.prewarmedConversation";
  var PREWARM_STORE_KEY = "lib_ConvertigoAssistant.prewarmedConversations.v1";
  // a panel opening again within this time reuses the record without a call to the Bridge
  var PREWARM_REUSE_MS = 150000;
  // the Bridge's prewarm time (its global symbol and default): a record older than this names a stopped process
  var PREWARM_TTL_SYMBOL = "agentbridge.vibe.prewarm_ttl_seconds";
  var PREWARM_TTL_SECONDS = 1800;

  function prewarmTtlMs() {
    var value = serverSymbolValue(PREWARM_TTL_SYMBOL);
    return (/^\d+$/.test(value) ? Math.min(86400, Math.max(60, Number(value))) : PREWARM_TTL_SECONDS) * 1000;
  }

  // the server-wide map of the spare records (user|agent -> JSON text), or null without a server store
  function prewarmStore() {
    try {
      var storage = sharedStorage();
      if (storage === null || !storage.get) {
        return null;
      }
      var store = storage.get(PREWARM_STORE_KEY);
      if (store === null || typeof store === "undefined" || typeof store.putIfAbsent !== "function") {
        store = new java.util.concurrent.ConcurrentHashMap();
        if (storage.set) {
          storage.set(PREWARM_STORE_KEY, store);
        } else {
          storage.put(PREWARM_STORE_KEY, store);
        }
      }
      return store;
    } catch (_ignorePrewarmStore) {
      return null;
    }
  }

  function prewarmStoreKey(userKey, provider) {
    return String(userKey) + "|" + String(provider);
  }

  function parsePrewarm(text) {
    try {
      return text === null || typeof text === "undefined" ? null : JSON.parse(String(text));
    } catch (_ignoreParsePrewarm) {
      return null;
    }
  }

  // {record, text} of the user's spare for this agent, or null
  function readPrewarm(userKey, provider) {
    var store = prewarmStore();
    var text = null;
    if (store !== null) {
      text = store.get(prewarmStoreKey(userKey, provider));
    } else {
      try {
        text = context && context.httpSession ? context.httpSession.getAttribute(PREWARM_SESSION_KEY) : null;
      } catch (_ignoreReadPrewarm) {
        text = null;
      }
    }
    var record = parsePrewarm(text);
    return record === null ? null : { record: record, text: String(text) };
  }

  // Records the spare. `previous` (the {record, text} read before) makes it a replacement of that exact record: when
  // another request took it meanwhile (its conversation started), nothing is written back, or a later new conversation
  // would take the id of a started one.
  function writePrewarm(record, previous) {
    var text = JSON.stringify(record);
    var store = prewarmStore();
    if (store !== null) {
      var key = prewarmStoreKey(record.userKey, record.provider);
      return previous ? store.replace(key, previous.text, text) === true : (store.put(key, text), true);
    }
    if (!context || !context.httpSession) {
      return false;
    }
    context.httpSession.setAttribute(PREWARM_SESSION_KEY, text);
    return true;
  }

  // removes and returns the user's spare record for this agent: one request only gets it
  function removePrewarm(userKey, provider) {
    var store = prewarmStore();
    if (store !== null) {
      return parsePrewarm(store.remove(prewarmStoreKey(userKey, provider)));
    }
    try {
      var text = context && context.httpSession ? context.httpSession.getAttribute(PREWARM_SESSION_KEY) : null;
      context.httpSession.removeAttribute(PREWARM_SESSION_KEY);
      return parsePrewarm(text);
    } catch (_ignoreTakePrewarm) {
      return null;
    }
  }

  function prewarmNoCodeConversation(options, provider) {
    try {
      provider = trim(provider);
      if (!provider.length || provider === "all" || normalizeSkillProfile(options) !== "nocode" || !isVibeHarness(provider)
          || !context || !context.httpSession) {
        return null;
      }
      provider = normalizeProvider(provider);
      var userKey = normalizeUserKey(options.userId);
      var current = readPrewarm(userKey, provider);
      var age = current === null ? -1 : now() - Number(current.record.at || 0);
      if (current !== null && age >= 0 && age < PREWARM_REUSE_MS) {
        return current.record;
      }
      // the spare the Bridge may still keep is asked for again, same conversation: while its process lives the Bridge
      // answers at once and keeps it from expiring, else it starts it again; never a second process for the user
      var again = current !== null && age >= 0 && age < prewarmTtlMs() && trim(current.record.threadid).length > 0;
      var prewarmOptions = {};
      for (var key in options) {
        if (Object.prototype.hasOwnProperty.call(options, key)) {
          prewarmOptions[key] = options[key];
        }
      }
      prewarmOptions.provider = provider;
      prewarmOptions.threadid = again ? trim(current.record.threadid) : "";
      var state = ensureState(createState(prewarmOptions));
      var record = { threadid: state.threadid, provider: provider, userKey: state.userKey, at: Number(now()) };
      if (!writePrewarm(record, again ? current : null)) {
        // taken by a conversation in the meantime: its first message refills the spare
        return null;
      }
      var payload = agentStartPayload(state, prewarmOptions, provider, false);
      payload.prewarm = "true";
      bridgeCall(state, providerSequence(provider, "start"), payload, 90000, true);
      sendMark(again ? "prewarm/again" : "prewarm");
      return record;
    } catch (_ignorePrewarm) {
      return null;
    }
  }

  // the prewarmed conversation a new No Code conversation's first message takes, or ""; offered once
  function takePrewarmedConversation(options) {
    var provider = trim(options.provider || options.agentProvider);
    if (normalizeThreadId(options.threadid).length || !provider.length || normalizeSkillProfile(options) !== "nocode") {
      return "";
    }
    provider = normalizeProvider(provider);
    var userKey = normalizeUserKey(options.userId);
    var record = removePrewarm(userKey, provider);
    if (record === null) {
      return "";
    }
    if (record.provider !== provider || record.userKey !== userKey || now() - Number(record.at || 0) > prewarmTtlMs()) {
      return "";
    }
    var threadid = trim(record.threadid);
    // never the id of a conversation that already started
    if (!threadid.length || readState(threadid) !== null) {
      return "";
    }
    return threadid;
  }

  function prewarmCodexAppServer(state, options) {
    // A resume restores history only. Starting in a detached prewarm thread can
    // race a library selection or start a user home without conversation MCPs.
    // The next authenticated send resolves resources and starts/resumes the
    // harness with the exact approved configuration before submitting a prompt.
    return false;
  }

  function normalizeThreadId(value) {
    var text = trim(value);
    if (!text.length || text === "null" || text === ":threadid") {
      return "";
    }
    return text;
  }

  function makeConversationId() {
    return "agent-" + String(UUID.randomUUID());
  }

  function safePathPart(value) {
    var text = String(value || "").replace(/[^A-Za-z0-9_.-]/g, "_");
    return text.length ? text : "_";
  }

  function hashShort(value) {
    var md = MessageDigest.getInstance("SHA-256");
    var bytes = md.digest(new java.lang.String(String(value || "")).getBytes(StandardCharsets.UTF_8));
    var out = "";
    for (var i = 0; i < bytes.length; i++) {
      var n = Number(bytes[i]);
      if (n < 0) {
        n += 256;
      }
      if (n < 16) {
        out += "0";
      }
      out += n.toString(16);
    }
    return out.substring(0, 16);
  }

  function userPathSlug(value) {
    var text = trim(value);
    if (!text.length || text.toLowerCase() === "studio") {
      return "studio";
    }
    var readable = safePathPart(text.toLowerCase()).replace(/_+/g, "_").replace(/^_+|_+$/g, "");
    if (!readable.length) {
      readable = "user";
    }
    if (readable.length > 80) {
      readable = readable.substring(0, 80).replace(/[_.-]+$/g, "");
    }
    return readable + "--" + hashShort(text);
  }

  function normalizeConversationId(value) {
    var text = normalizeThreadId(value);
    return text.length ? safePathPart(text) : "";
  }

  function normalizeUserKey(value) {
    return userPathSlug(value);
  }

  function normalizeProvider(value) {
    var provider = trim(value).toLowerCase();
    if (provider === "codex-cli" || provider === "openai-codex") {
      return "codex";
    }
    if (provider === "mistral-vibe" || provider === "vibe-acp") {
      return "vibe";
    }
    if (provider === "claude-code" || provider === "anthropic-claude" || provider === "anthropic" || provider === "claude-cli") {
      return "claude";
    }
    return provider.length ? safePathPart(provider) : "vibe";
  }

  // The "convertigo" mode is a logical provider (Convertigo LiteLLM gateway, per-user key,
  // no personal account). The CLI that drives it is its harness: Vibe today, possibly
  // another one later, so everything below goes through providerHarness().
  var CONVERTIGO_MODE_DEFAULT_HARNESS = "vibe";

  function providerHarness(provider, settingsProvider) {
    var normalized = normalizeProvider(provider);
    if (normalized === "convertigo") {
      var announced = normalizeProvider(settingsProvider && settingsProvider.harness);
      return announced === "codex" || announced === "claude" || announced === "vibe" ? announced : CONVERTIGO_MODE_DEFAULT_HARNESS;
    }
    return normalized === "codex" || normalized === "claude" ? normalized : "vibe";
  }

  function isConvertigoMode(provider) {
    return normalizeProvider(provider) === "convertigo";
  }

  function isVibeHarness(provider) {
    return providerHarness(provider) === "vibe";
  }

  function isClaudeHarness(provider) {
    return providerHarness(provider) === "claude";
  }

  function vibeProfileForProvider(provider) {
    return isConvertigoMode(provider) ? "convertigo" : "";
  }

  function isResidentProvider(provider) {
    var harness = providerHarness(provider);
    return harness === "codex" || harness === "claude";
  }

  function providerSequence(provider, action) {
    return "agent_" + providerHarness(provider) + "_" + action;
  }

  function normalizeProviderSelector(value) {
    var raw = trim(value).toLowerCase();
    if (!raw.length || raw === "all" || raw === "*" || raw === "any") {
      return "all";
    }
    return normalizeProvider(raw);
  }

  function numericVersionParts(value) {
    var match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(trim(value));
    if (match === null) {
      return null;
    }
    return [Number(match[1] || 0), Number(match[2] || 0), Number(match[3] || 0)];
  }

  function versionAtLeast(value, minimum) {
    var actual = numericVersionParts(value);
    var required = numericVersionParts(minimum);
    if (actual === null || required === null) {
      return false;
    }
    for (var i = 0; i < 3; i++) {
      if (actual[i] !== required[i]) {
        return actual[i] > required[i];
      }
    }
    return true;
  }

  function loadedProjectDirectory(projectName) {
    try {
      var manager = Engine.theApp.databaseObjectsManager;
      var project = manager.getOriginalProjectByName(String(projectName));
      if (project === null || typeof project === "undefined") {
        project = manager.getProjectByName(String(projectName));
      }
      var dir = project && project.getDirFile ? project.getDirFile() : null;
      return dir !== null && typeof dir !== "undefined" && dir.isDirectory() === true;
    } catch (_ignoreLoadedProjectDirectory) {
      return false;
    }
  }

  function flowCapabilityAvailable() {
    var engineVersion = "";
    try {
      engineVersion = trim(Packages.com.twinsoft.convertigo.engine.Version.version);
    } catch (_ignoreEngineProductVersion) {}
    if (!versionAtLeast(engineVersion, FLOW_MINIMUM_CONVERTIGO_VERSION)) {
      return false;
    }
    for (var i = 0; i < FLOW_REQUIRED_PROJECTS.length; i++) {
      if (!loadedProjectDirectory(FLOW_REQUIRED_PROJECTS[i])) {
        return false;
      }
    }
    return true;
  }

  function normalizeSkillProfile(options) {
    return assistantProfileDescriptor(options).id;
  }

  function assistantProfileDescriptor(options) {
    options = options || {};
    var userId = trim(options.userId);
    var studioUser = !userId.length || userId.toLowerCase() === "studio";
    if (!studioUser) {
      return ASSISTANT_PROFILE_BOOTSTRAP.nocode;
    }
    var authoritative = options.agentCapabilityProfile;
    var authoritativeId = authoritative && typeof authoritative === "object" ? trim(authoritative.id).toLowerCase() : "";
    if (authoritativeId === "nocode") {
      authoritativeId = "";
    }
    if (authoritativeId === "flow" && !flowCapabilityAvailable()) {
      authoritativeId = "";
    }
    if (authoritativeId.length && ASSISTANT_PROFILE_BOOTSTRAP[authoritativeId]) {
      var known = ASSISTANT_PROFILE_BOOTSTRAP[authoritativeId];
      return {
        id: authoritativeId,
        label: trim(authoritative.label) || known.label,
        authoringPolicy: trim(authoritative.authoringPolicy) || known.authoringPolicy,
        aliases: known.aliases,
        mcpPath: trim(authoritative.mcpPath) || known.mcpPath,
        skillSlug: trim(authoritative.skillSlug) || known.skillSlug
      };
    }
    var value = trim(options.agentProfile || options.skillProfile || options.assistantContext || options.profile).toLowerCase();
    for (var id in ASSISTANT_PROFILE_BOOTSTRAP) {
      if (!Object.prototype.hasOwnProperty.call(ASSISTANT_PROFILE_BOOTSTRAP, id)) {
        continue;
      }
      var descriptor = ASSISTANT_PROFILE_BOOTSTRAP[id];
      for (var i = 0; i < descriptor.aliases.length; i++) {
        if (value === descriptor.aliases[i] && id !== "nocode" && (id !== "flow" || flowCapabilityAvailable())) {
          return descriptor;
        }
      }
    }
    return ASSISTANT_PROFILE_BOOTSTRAP.generalist;
  }

  function hasExplicitSkillProfile(record) {
    record = record || {};
    return trim(record.skillProfile || record.agentProfile || record.assistantContext).length > 0;
  }

  function conversationSkillProfile(record) {
    record = record || {};
    if (hasExplicitSkillProfile(record)) {
      return normalizeSkillProfile(record);
    }
    return normalizeSkillProfile({
      userId: record.userId,
      primaryProject: record.primaryProject || record.projectId,
      projectName: record.primaryProject || record.projectId
    });
  }

  function conversationMatchesSkillProfile(record, profile) {
    var requested = trim(profile).toLowerCase();
    if (!requested.length || requested === "all" || requested === "any") {
      return true;
    }
    if (requested === "nocode" && !hasExplicitSkillProfile(record)) {
      return normalizeSkillProfile({
        userId: record && record.userId,
        primaryProject: record && (record.primaryProject || record.projectId),
        projectName: record && (record.primaryProject || record.projectId)
      }) === "nocode";
    }
    return conversationSkillProfile(record) === requested;
  }

  function providerSearchList(value) {
    var provider = normalizeProviderSelector(value);
    if (provider === "all") {
      return ["convertigo", "codex", "vibe", "claude"];
    }
    return [provider];
  }

  function providerLabel(value) {
    var provider = normalizeProvider(value);
    if (provider === "codex") {
      return "Codex";
    }
    if (provider === "vibe") {
      return "Vibe";
    }
    if (provider === "claude") {
      return "Claude";
    }
    if (provider === "convertigo") {
      return "Convertigo";
    }
    return provider;
  }

  function defaultModelForProvider(provider) {
    return "";
  }

  function normalizeModel(provider, value) {
    var model = trim(value);
    var lower = model.toLowerCase();
    if (!model.length || lower === "default" || lower === "auto") {
      return defaultModelForProvider(provider);
    }
    return model;
  }

  function providerSettings(settings, provider) {
    settings = settings || {};
    var providers = settings.providers || [];
    var wanted = normalizeProvider(provider || (settings.defaults && settings.defaults.provider) || "");
    for (var i = 0; i < providers.length; i++) {
      if (normalizeProvider(providers[i] && providers[i].id) === wanted) {
        return providers[i];
      }
    }
    for (var j = 0; j < providers.length; j++) {
      if (providers[j] && providers[j].ready === true) {
        return providers[j];
      }
    }
    return providers.length ? providers[0] : null;
  }

  function modelSettings(providerDescriptor, model) {
    var models = providerDescriptor && providerDescriptor.models ? providerDescriptor.models : [];
    var wanted = trim(model);
    for (var i = 0; wanted.length && i < models.length; i++) {
      if (trim(models[i] && models[i].id) === wanted) {
        return models[i];
      }
    }
    return models.length ? models[0] : null;
  }

  // A skill on for a new conversation can ask for its agent profile (Tigo library, skill.json "agentProfile"), as a
  // project does through its settings. It applies only when the request names no profile, and the conversation keeps
  // it: turning the skill off later does not change the profile of a conversation already started.
  function applySkillAgentProfile(options, requestedProfile, threadid, projectFilter) {
    var userId = trim(options.userId);
    if (requestedProfile.length || (userId.length && userId.toLowerCase() !== "studio") ||
      !C8O.tigoResources || typeof C8O.tigoResources.agentProfile !== "function") {
      return;
    }
    var profile = trim(C8O.tigoResources.agentProfile({ threadid: threadid, projectId: projectFilter, userId: userId }));
    if (profile !== "flow" || !flowCapabilityAvailable()) {
      return;
    }
    if (trim(options.mcpEndpoint) === defaultMcpEndpoint({ agentProfile: normalizeSkillProfile(options) })) {
      options.mcpEndpoint = "";
    }
    delete options.agentCapabilityProfile;
    options.agentProfile = profile;
    options.skillProfile = profile;
  }

  function applyAgentSettingsDefaults(options, settings, provider) {
    options = options || {};
    settings = settings || {};
    var descriptor = providerSettings(settings, provider);
    var capabilityProfile = (settings && settings.agentProfile) || (descriptor && descriptor.agentProfile) || null;
    if (capabilityProfile && typeof capabilityProfile === "object" && trim(capabilityProfile.id).length) {
      options.agentCapabilityProfile = capabilityProfile;
      options.agentProfile = trim(options.agentProfile) || trim(capabilityProfile.id);
      options.skillProfile = trim(options.skillProfile) || trim(capabilityProfile.id);
    }
    var resolvedProvider = descriptor && descriptor.id ? normalizeProvider(descriptor.id) : normalizeProvider(provider || (settings.defaults && settings.defaults.provider));
    // settings.defaults is the user's confirmed choice (else the first ready provider's default): for its provider it
    // comes before the provider's own default model, the gateway default for Convertigo.
    var savedDefaults = settings.defaults && normalizeProvider(settings.defaults.provider) === resolvedProvider ? settings.defaults : null;
    var savedModel = trim(savedDefaults && savedDefaults.model);
    var offeredSavedModel = savedModel.length ? modelSettings(descriptor, savedModel) : null;
    if (offeredSavedModel && trim(offeredSavedModel.id) !== savedModel) {
      savedModel = "";
    }
    var model = trim(options.model || options.agentModel);
    if (!model.length || model.toLowerCase() === "default" || model.toLowerCase() === "auto") {
      model = trim(savedModel || (descriptor && descriptor.defaultModel) || (settings.defaults && settings.defaults.model) || "");
      if (!model.length) {
        var firstModel = modelSettings(descriptor, "");
        model = trim(firstModel && firstModel.id);
      }
      if (!model.length) {
        model = defaultModelForProvider(resolvedProvider || provider);
      }
      if (model.length) {
        options.model = model;
      }
    }
    var selectedModel = modelSettings(descriptor, trim(options.model || options.agentModel || model));
    var reasoning = trim(options.reasoningEffort || options.reasoningLevel || options.modelReasoningEffort);
    if (!reasoning.length || reasoning.toLowerCase() === "default" || reasoning.toLowerCase() === "auto") {
      var savedReasoning = savedModel.length && savedModel === trim(selectedModel && selectedModel.id) ? trim(savedDefaults.reasoning) : "";
      reasoning = trim(savedReasoning || (selectedModel && selectedModel.defaultReasoning) || (settings.defaults && settings.defaults.reasoning) || "");
      if (reasoning.length) {
        options.reasoningEffort = reasoning;
      }
    }
    if (resolvedProvider.length && (!trim(options.provider).length || normalizeProviderSelector(options.provider) === "all")) {
      options.provider = resolvedProvider;
    }
    return {
      provider: resolvedProvider,
      model: trim(options.model || options.agentModel),
      reasoningEffort: trim(options.reasoningEffort || options.reasoningLevel || options.modelReasoningEffort)
    };
  }

  function normalizeReasoningEffort(value) {
    var effort = trim(value).toLowerCase();
    if (!effort.length || effort === "default" || effort === "auto") {
      return "";
    }
    if (effort === "very-high" || effort === "very_high" || effort === "extra-high" || effort === "extra_high") {
      return "xhigh";
    }
    return effort;
  }

  function agentsRoot(workspaceRoot, provider) {
    return new File(agentsDirectory(workspaceRoot), normalizeProvider(provider));
  }

  function userRoot(workspaceRoot, userKey, provider) {
    return new File(agentsRoot(workspaceRoot, provider), "users/" + safePathPart(userKey));
  }

  function conversationsRoot(workspaceRoot, userKey, provider) {
    return new File(userRoot(workspaceRoot, userKey, provider), "conversations");
  }

  function conversationDirectory(workspaceRoot, userKey, conversationId, provider) {
    return new File(conversationsRoot(workspaceRoot, userKey, provider), safePathPart(conversationId));
  }

  function homeLeafForProvider(provider) {
    var normalized = normalizeProvider(provider);
    if (normalized === "codex") {
      return "codex-home";
    }
    if (normalized === "claude") {
      return "claude-home";
    }
    return "vibe-home";
  }

  function conversationRecordFile(dir) {
    return new File(dir, "conversation.json");
  }

  function conversationTranscriptFile(dir) {
    return new File(dir, "transcript.ndjson");
  }

  function conversationSummaryFile(dir) {
    return new File(dir, "summary.md");
  }

  function hasArrayValue(values, value) {
    var text = trim(value);
    if (!text.length || !values || typeof values.length === "undefined") {
      return false;
    }
    for (var i = 0; i < values.length; i++) {
      if (trim(values[i]) === text) {
        return true;
      }
    }
    return false;
  }

  function addArrayValue(values, value) {
    var out = values && typeof values.length !== "undefined" ? values : [];
    var text = trim(value);
    if (text.length && !hasArrayValue(out, text)) {
      out.push(text);
    }
    return out;
  }

  function readConversationRecord(workspaceRoot, userKey, conversationId, provider) {
    var file = conversationRecordFileFor(workspaceRoot, userKey, conversationId, provider);
    return file ? readJsonFile(file) : null;
  }

  function conversationRecordFileFor(workspaceRoot, userKey, conversationId, provider) {
    var providers = providerSearchList(provider);
    for (var i = 0; i < providers.length; i++) {
      var file = conversationRecordFile(conversationDirectory(workspaceRoot, userKey, conversationId, providers[i]));
      var record = readJsonFile(file);
      if (record && record.deleted !== true) {
        return file;
      }
    }
    return null;
  }

  function conversationTitleFromText(value) {
    var text = trim(value);
    if (!text.length) {
      return "";
    }
    text = text
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/[#>*_\[\]]+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[-–—:\s]+|[-–—:\s]+$/g, "");
    if (isTechnicalConversationTitle(text)) {
      return "";
    }
    // Two lines of the conversation list (its 1040 px column) hold about 140 characters; narrower panels clamp the title
    // and show it whole on hover. Cut on a word, trailing punctuation dropped, with an ellipsis. A title already cut
    // (an older one ends with "...") is kept as it is.
    if (text.length > CONVERSATION_TITLE_MAX && !/(\.\.\.|…)$/.test(text)) {
      var cut = text.substring(0, CONVERSATION_TITLE_MAX);
      if (/\S/.test(text.charAt(CONVERSATION_TITLE_MAX))) {
        cut = cut.replace(/\s+\S*$/, "");
      }
      text = cut.replace(/[\s,;:.!?…-]+$/, "") + "…";
    }
    return text;
  }

  var CONVERSATION_TITLE_MAX = 140;

  function isTechnicalConversationTitle(value) {
    var text = trim(value).toLowerCase();
    if (!text.length) {
      return true;
    }
    return text === "auto" ||
      text === "default" ||
      text === "untitled" ||
      text === "new conversation" ||
      text === "conversation" ||
      text === "session";
  }

  function conversationTitleFromTranscriptFile(file) {
    try {
      if (!file || !file.exists()) {
        return "";
      }
      var lines = readTextFile(file).split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var line = trim(lines[i]);
        if (!line.length) {
          continue;
        }
        try {
          var item = JSON.parse(line);
          if (trim(item.role).toLowerCase() === "user") {
            var title = conversationTitleFromText(extractUserMessage(item.content));
            if (title.length) {
              return title;
            }
          }
        } catch (_ignoreTranscriptTitleLine) {}
      }
    } catch (_ignoreTranscriptTitle) {}
    return "";
  }

  function conversationHasUserPrompt(record) {
    if (!record || record.deleted === true) {
      return false;
    }
    if (conversationTitleFromText(record.lastUserMessage).length) {
      return true;
    }
    try {
      var dir = record.conversationDir ? new File(String(record.conversationDir)) : null;
      if (dir !== null && conversationTitleFromTranscriptFile(conversationTranscriptFile(dir)).length) {
        return true;
      }
    } catch (_ignorePromptCheck) {}
    return false;
  }

  function codexHomeForRecord(record) {
    var explicitHome = sanitizeCodexHome(record && record.codexHome);
    if (explicitHome.length) {
      return explicitHome;
    }
    var workspaceRoot = trim(record && record.workspaceRoot);
    if (!workspaceRoot.length) {
      return "";
    }
    return filePath(new File(new File(new File(new File(agentsDirectory(workspaceRoot), "codex"), "homes/users"), safePathPart(record.userKey || "studio")), "codex-home"));
  }

  function codexSessionIdFromFileName(name) {
    var match = String(name || "").match(/rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
    return match ? match[1] : "";
  }

  function codexSessionSummaryFromFile(file, conversationId) {
    var summary = {
      sessionId: "",
      title: "",
      conversationMatch: false
    };
    try {
      if (!file || !file.exists()) {
        return summary;
      }
      summary.sessionId = codexSessionIdFromFileName(file.getName());
      var text = readTextFile(file);
      var conversationMarker = trim(conversationId).length ? "Assistant conversation/thread id: " + trim(conversationId) : "";
      summary.conversationMatch = conversationMarker.length && text.indexOf(conversationMarker) !== -1;
      var lines = text.split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var line = trim(lines[i]);
        if (!line.length) {
          continue;
        }
        try {
          var item = JSON.parse(line);
          var type = trim(item.type);
          var payload = item.payload || {};
          if (type === "session_meta") {
            summary.sessionId = trim(payload.id || payload.session_id || payload.sessionId || summary.sessionId);
          }
          if (!summary.title.length) {
            var title = conversationTitleFromText(payload.title || payload.name || payload.summary);
            if (title.length) {
              summary.title = title;
            }
          }
          if (!summary.title.length && type === "event_msg" && trim(payload.type) === "user_message") {
            var message = String(payload.message || "");
            var marker = "\nUser message:\n";
            var markerIndex = message.lastIndexOf(marker);
            if (markerIndex !== -1) {
              message = message.substring(markerIndex + marker.length);
            }
            var title = conversationTitleFromText(message);
            if (title.length) {
              summary.title = title;
            }
          }
        } catch (_ignoreCodexSessionLine) {}
      }
    } catch (_ignoreCodexSessionTitle) {}
    return summary;
  }

  function codexSessionTitleFromFile(file) {
    return codexSessionSummaryFromFile(file, "").title;
  }

  function conversationRecoveryTitleForRecord(record) {
    var title = conversationTitleFromText(record && record.title);
    if (title.length) {
      return title;
    }
    try {
      var dir = record && record.conversationDir ? new File(String(record.conversationDir)) : null;
      if (dir !== null) {
        title = conversationTitleFromTranscriptFile(conversationTranscriptFile(dir));
        if (title.length) {
          return title;
        }
      }
    } catch (_ignoreConversationRecoveryTitle) {}
    return conversationTitleFromText(record && record.lastUserMessage);
  }

  function recoverCodexExternalSessionId(record, currentSessionId) {
    currentSessionId = trim(currentSessionId);
    if (normalizeProvider(record && record.provider) !== "codex") {
      return currentSessionId;
    }
    var targetTitle = conversationRecoveryTitleForRecord(record);
    var codexHome = codexHomeForRecord(record);
    if (!codexHome.length) {
      return currentSessionId;
    }
    try {
      var root = new File(codexHome, "sessions");
      if (!root.exists()) {
        return currentSessionId;
      }
      var conversationId = trim(record.conversationId || record.threadid);
      var createdAt = Number(record.createdAt || 0);
      var bestSessionId = "";
      var bestScore = 0;
      var bestDistance = 9007199254740991;
      var stack = [root];
      while (stack.length) {
        var current = stack.pop();
        var children = current && current.exists() ? current.listFiles() : null;
        if (children === null) {
          continue;
        }
        for (var i = 0; i < children.length; i++) {
          var child = children[i];
          if (child.isDirectory()) {
            stack.push(child);
            continue;
          }
          var name = String(child.getName() || "");
          if (name.indexOf("rollout-") !== 0 || name.lastIndexOf(".jsonl") !== name.length - 6) {
            continue;
          }
          var summary = codexSessionSummaryFromFile(child, conversationId);
          if (!summary.sessionId.length) {
            continue;
          }
          var titleMatches = targetTitle.length && summary.title === targetTitle;
          if (summary.sessionId === currentSessionId && titleMatches) {
            return currentSessionId;
          }
          var score = titleMatches && summary.conversationMatch ? 3 : titleMatches ? 2 : (!currentSessionId.length && summary.conversationMatch ? 1 : 0);
          if (score <= 0) {
            continue;
          }
          var distance = createdAt > 0 ? Math.abs(Number(child.lastModified()) - createdAt) : 0;
          if (score > bestScore || (score === bestScore && distance < bestDistance)) {
            bestScore = score;
            bestDistance = distance;
            bestSessionId = summary.sessionId;
          }
        }
      }
      if (bestScore >= 2 || (!currentSessionId.length && bestScore > 0)) {
        return bestSessionId;
      }
    } catch (_ignoreCodexSessionRecovery) {}
    return currentSessionId;
  }

  function codexSessionTitleForRecord(record) {
    if (normalizeProvider(record && record.provider) !== "codex") {
      return "";
    }
    var sessionId = trim(record.externalSessionId);
    if (!sessionId.length) {
      return "";
    }
    var codexHome = codexHomeForRecord(record);
    if (!codexHome.length) {
      return "";
    }
    try {
      var root = new File(codexHome, "sessions");
      if (!root.exists()) {
        return "";
      }
      var stack = [root];
      while (stack.length) {
        var current = stack.pop();
        var children = current && current.exists() ? current.listFiles() : null;
        if (children === null) {
          continue;
        }
        for (var i = 0; i < children.length; i++) {
          var child = children[i];
          if (child.isDirectory()) {
            stack.push(child);
          } else {
            var name = String(child.getName() || "");
            if (name.indexOf(sessionId) !== -1 && name.indexOf("rollout-") === 0 && name.lastIndexOf(".jsonl") === name.length - 6) {
              var title = codexSessionTitleFromFile(child);
              if (title.length) {
                return title;
              }
            }
          }
        }
      }
    } catch (_ignoreCodexSessionLookup) {}
    return "";
  }

  function conversationTitleForRecord(record) {
    var title = conversationTitleFromText(record && record.title);
    if (title.length) {
      return title;
    }
    try {
      var dir = record && record.conversationDir ? new File(String(record.conversationDir)) : null;
      if (dir !== null) {
        title = conversationTitleFromTranscriptFile(conversationTranscriptFile(dir));
        if (title.length) {
          return title;
        }
      }
    } catch (_ignoreRecordTranscriptTitle) {}
    title = conversationTitleFromText(record && record.lastUserMessage);
    if (title.length) {
      return title;
    }
    title = conversationTitleFromText(record && record.lastAnswerPreview);
    if (title.length) {
      return title;
    }
    title = codexSessionTitleForRecord(record || {});
    return title.length ? title : "Conversation";
  }

  // Persist only resource identity, never host URLs, credentials or form contents.
  function noCodeConversationContext(value) {
    if (!value || !trim(value.formId).length) { return null; }
    var result = {};
    var fields = ["formId", "formName", "formRevision", "pageId", "pageName", "elementId", "elementName", "elementType", "parentElementId", "selectionKind"];
    for (var i = 0; i < fields.length; i++) {
      result[fields[i]] = trim(value[fields[i]]);
    }
    return result;
  }

  // The application a conversation Flash started is about, when nothing else says it: the one Flash created, kept in
  // state.flash (formId, formName). A record written before Flash kept it (its nocodeContext stayed null until its first
  // agent turn) still holds the note for that turn, which names the application and its id: read from it, so an older
  // Flash conversation opens on its application again; when that application is gone, the panel says so as for any other.
  var FLASH_NOTE_CREATED = /created the No Code (?:data application|form) "(.*?)" \(id ([^\s,)]+), \d+ pages, /;
  function flashConversationContext(state) {
    var flash = state && state.flash && typeof state.flash === "object" ? state.flash : null;
    if (flash && trim(flash.formId).length) {
      return noCodeConversationContext({ formId: flash.formId, formName: flash.formName });
    }
    var note = FLASH_NOTE_CREATED.exec(String((state && state.flashNote) || ""));
    return note ? noCodeConversationContext({ formId: note[2], formName: note[1] }) : null;
  }

  function savedNoCodeContext(state) {
    if (normalizeSkillProfile(state || {}) !== "nocode") { return null; }
    return noCodeConversationContext(state.nocodeContext) || noCodeConversationContext(state.formMutation) || noCodeConversationContext(state.hostFormContext)
      || flashConversationContext(state);
  }

  function publicConversation(record) {
    record = record || {};
    var provider = normalizeProvider(record.provider);
    var normalizedProfile = conversationSkillProfile(record);
    var resourceContext = savedNoCodeContext(record);
    // Older records can still have structured context in this user's live session.
    if (!resourceContext && normalizeSkillProfile(record) === "nocode") {
      var live = readState(String(record.conversationId || record.threadid || ""));
      if (live && String(live.userKey || "") === String(record.userKey || "") && normalizeProvider(live.provider) === provider) {
        resourceContext = savedNoCodeContext(live);
      }
    }
    // One conversation (create, resume, rename, mark) with its preview and progress: masked, records written before the
    // masking too. The lists carry conversationSummary instead.
    var secrets = { secretValues: [] };
    var preview = maskSecretText(secrets, String(record.lastAnswerPreview || ""));
    var progress = maskSecretText(secrets, String(record.progress || ""));
    var phase = maskSecretText(secrets, String(record.phase || ""));
    var events = record.progressEvents || [];
    var known = secrets.secretValues.length;
    maskRecordedEvents(events, secrets);
    if (secrets.secretValues.length > known) {
      preview = maskKnownSecrets(preview, secrets.secretValues);
      progress = maskKnownSecrets(progress, secrets.secretValues);
      phase = maskKnownSecrets(phase, secrets.secretValues);
    }
    return {
      conversationId: String(record.conversationId || record.threadid || ""),
      title: conversationTitleForRecord(record || {}),
      provider: String(record.provider || "vibe"),
      userKey: String(record.userKey || "studio"),
      agentProfile: normalizedProfile,
      skillProfile: normalizedProfile,
      assistantContext: String(record.assistantContext || ""),
      assistantSurface: String(record.assistantSurface || ""),
      nocodeContext: resourceContext,
      status: String(record.status || ""),
      primaryProject: String(record.primaryProject || record.projectId || ""),
      projectNames: record.projectNames || [],
      createdAt: Number(record.createdAt || 0),
      updatedAt: Number(record.updatedAt || 0),
      lastCursor: Number(record.lastCursor || 0),
      lastRunId: String(record.lastRunId || ""),
      lastAnswerPreview: preview,
      progress: progress,
      progressEvents: events,
      phase: phase,
      model: String(record.model || ""),
      editProfile: normalizeEditProfile(record.editProfile),
      reasoningEffort: String(record.reasoningEffort || ""),
      serviceTier: String(record.serviceTier || ""),
      warnings: panelWarnings(secrets, record.warnings || []),
      vibeHome: isResidentProvider(provider) ? "" : String(record.vibeHome || ""),
      agentHome: isResidentProvider(provider) ? "" : String(record.agentHome || record.vibeHome || ""),
      codexHome: provider === "codex" ? sanitizeCodexHome(record.codexHome) : "",
      claudeHome: provider === "claude" ? String(record.claudeHome || "") : "",
      externalSessionId: String(record.externalSessionId || ""),
      pinned: record.pinned === true,
      archived: record.archived === true
    };
  }

  function conversationActivityScore(record) {
    if (!record || record.deleted === true) {
      return 0;
    }
    var status = trim(record.status).toLowerCase();
    if (status === "in_progress" || status === "running" || status === "starting" || status === "queued") {
      return 4;
    }
    if (trim(record.lastRunId).length || trim(record.lastAnswerPreview).length || trim(record.progress).length) {
      return 3;
    }
    if (status === "completed" || status === "failed" || status === "cancelled" || status === "closed") {
      return 2;
    }
    return 1;
  }

  function conversationRecords(workspaceRoot, userKey, projectFilter, includeDeleted, provider, skillProfile) {
    var records = [];
    var filter = trim(projectFilter);
    var effectiveSkillProfile = userKey === "studio" ? "all" : skillProfile;
    var providers = providerSearchList(provider);
    for (var p = 0; p < providers.length; p++) {
      var providerFilter = providers[p];
      var root = conversationsRoot(workspaceRoot, userKey, providerFilter);
      var children = root.exists() ? root.listFiles() : null;
      if (children === null) {
        continue;
      }
      for (var i = 0; i < children.length; i++) {
        var dir = children[i];
        if (!dir || !dir.isDirectory()) {
          continue;
        }
        var record = readJsonFile(conversationRecordFile(dir));
        if (!record || (record.deleted === true && includeDeleted !== true)) {
          continue;
        }
        if (normalizeProvider(record.provider || providerFilter) !== providerFilter) {
          continue;
        }
        if (filter.length) {
          var names = record.projectNames || [];
          if (trim(record.primaryProject || record.projectId) !== filter && !hasArrayValue(names, filter)) {
            continue;
          }
        }
        if (!conversationMatchesSkillProfile(record, effectiveSkillProfile)) {
          continue;
        }
        // a conversation without a prompt of the user is left out (reads write nothing: it is no longer marked deleted)
        if (!conversationHasUserPrompt(record)) {
          continue;
        }
        records.push(record);
      }
    }
    records.sort(compareConversationActivity);
    return records;
  }

  function compareConversationActivity(a, b) {
    var score = conversationActivityScore(b) - conversationActivityScore(a);
    if (score !== 0) {
      return score;
    }
    var updated = Number(b.updatedAt || 0) - Number(a.updatedAt || 0);
    if (updated !== 0) {
      return updated;
    }
    return Number(b.createdAt || 0) - Number(a.createdAt || 0);
  }

  // The lists of conversations: the panel's history, its home, the list beside a wide conversation, and the entry points
  // that hand a list back (create, resume, delete, rename, settings). Each conversation is a summary of what they show,
  // sort, search and filter on, and of what a resume sends back. The turn log (progressEvents, progress, phase), the
  // session details and every server path stay in the record: resumeConversation reads them when one conversation opens.
  // Listing writes nothing. A summary is kept in memory per record file, as long as the file keeps its date and size,
  // so a list reads only the records written since the previous one.
  var CONVERSATION_LIST_TEXT = 160;
  // v2: the entries of v1 were computed before a Flash conversation kept its application (no nocodeContext)
  var CONVERSATION_LIST_CACHE = "lib_ConvertigoAssistant.conversationList.v2";
  var CONVERSATION_LIST_CACHE_MAX = 20000;

  function conversationListText(value) {
    var text = trim(value);
    return text.length > CONVERSATION_LIST_TEXT ? text.substring(0, CONVERSATION_LIST_TEXT) : text;
  }

  // What a list shows of a conversation. The texts are masked as the full conversation's are, with the secrets that the
  // events of a record written before the masking hold, then cut short.
  function conversationSummary(record, resourceContext) {
    record = record || {};
    var secrets = { secretValues: [] };
    var preview = maskSecretText(secrets, String(record.lastAnswerPreview || ""));
    var question = maskSecretText(secrets, String(record.lastUserMessage || ""));
    var events = record.progressEvents || [];
    var known = secrets.secretValues.length;
    for (var i = 0; i < events.length; i++) {
      if (events[i] && events[i].secretsMasked !== true) {
        maskSecretFields(secrets, events[i], true);
      }
    }
    if (secrets.secretValues.length > known) {
      preview = maskKnownSecrets(preview, secrets.secretValues);
      question = maskKnownSecrets(question, secrets.secretValues);
    }
    return {
      conversationId: String(record.conversationId || record.threadid || ""),
      title: conversationTitleForRecord(record),
      provider: String(record.provider || "vibe"),
      skillProfile: conversationSkillProfile(record),
      nocodeContext: resourceContext || null,
      status: String(record.status || ""),
      primaryProject: String(record.primaryProject || record.projectId || ""),
      projectNames: record.projectNames || [],
      createdAt: Number(record.createdAt || 0),
      updatedAt: Number(record.updatedAt || 0),
      lastUserMessage: conversationListText(question),
      lastAnswerPreview: conversationListText(preview),
      model: String(record.model || ""),
      pinned: record.pinned === true,
      archived: record.archived === true
    };
  }

  // A record as the lists filter and sort it, with its summary. live: its No Code context comes from the user's live
  // session (a record older than the saved context), which the record's date does not follow: not kept in memory.
  function conversationListEntry(record, providerFilter) {
    var provider = normalizeProvider(record.provider || providerFilter);
    var resourceContext = savedNoCodeContext(record);
    var live = false;
    // Older records can still have structured context in this user's live session.
    if (!resourceContext && normalizeSkillProfile(record) === "nocode") {
      var state = readState(String(record.conversationId || record.threadid || ""));
      if (state && String(state.userKey || "") === String(record.userKey || "") && normalizeProvider(state.provider) === provider) {
        resourceContext = savedNoCodeContext(state);
        live = resourceContext !== null;
      }
    }
    var summary = conversationSummary(record, resourceContext);
    var projects = [summary.primaryProject].concat(summary.projectNames || []);
    if (resourceContext && resourceContext.formId) {
      projects.push(resourceContext.formId);
    }
    var search = [summary.title, summary.lastUserMessage, summary.lastAnswerPreview, projects.join(" "), providerLabel(provider), provider, summary.model,
      resourceContext ? [resourceContext.formName, resourceContext.pageName, resourceContext.elementName].join(" ") : ""].join(" ").toLowerCase();
    return {
      live: live,
      deleted: record.deleted === true,
      provider: provider,
      // the fields conversationMatchesSkillProfile reads
      profile: {
        skillProfile: record.skillProfile || "",
        agentProfile: record.agentProfile || "",
        assistantContext: record.assistantContext || "",
        userId: record.userId || "",
        primaryProject: record.primaryProject || "",
        projectId: record.projectId || ""
      },
      hasPrompt: record.deleted !== true && conversationHasUserPrompt(record),
      activity: conversationActivityScore(record),
      projects: projects,
      search: search,
      summary: summary
    };
  }

  function conversationListCache() {
    try {
      var storage = sharedStorage();
      if (storage === null || !storage.get) {
        return null;
      }
      var cache = storage.get(CONVERSATION_LIST_CACHE);
      if (cache === null || typeof cache === "undefined" || typeof cache.put !== "function") {
        cache = new java.util.concurrent.ConcurrentHashMap();
        if (storage.set) {
          storage.set(CONVERSATION_LIST_CACHE, cache);
        } else {
          storage.put(CONVERSATION_LIST_CACHE, cache);
        }
      }
      if (cache.size() > CONVERSATION_LIST_CACHE_MAX) {
        cache.clear();
      }
      return cache;
    } catch (_ignoreListCache) {
      return null;
    }
  }

  // Every conversation of the user under the providers asked, as list entries (deleted ones only with includeDeleted).
  function conversationListEntries(workspaceRoot, userKey, provider, includeDeleted) {
    var cache = conversationListCache();
    var entries = [];
    var providers = providerSearchList(provider);
    for (var p = 0; p < providers.length; p++) {
      var providerFilter = providers[p];
      var root = conversationsRoot(workspaceRoot, userKey, providerFilter);
      var children = root.exists() ? root.listFiles() : null;
      if (children === null) {
        continue;
      }
      for (var i = 0; i < children.length; i++) {
        var dir = children[i];
        if (!dir || !dir.isDirectory()) {
          continue;
        }
        var file = conversationRecordFile(dir);
        var modified = Number(file.lastModified());
        if (!modified) {
          continue;
        }
        var size = Number(file.length());
        var key = String(file.getAbsolutePath());
        var entry = null;
        if (cache !== null) {
          try {
            var cached = cache.get(key);
            if (cached !== null && typeof cached !== "undefined") {
              var held = JSON.parse(String(cached));
              if (held.m === modified && held.l === size) {
                entry = held.e;
              }
            }
          } catch (_ignoreCachedEntry) {
            entry = null;
          }
        }
        if (entry === null) {
          var record = readJsonFile(file);
          if (!record) {
            continue;
          }
          entry = conversationListEntry(record, providerFilter);
          if (cache !== null && entry.live !== true) {
            try {
              cache.put(key, JSON.stringify({ m: modified, l: size, e: entry }));
            } catch (_ignoreCachePut) {}
          }
        }
        if ((entry.deleted === true && includeDeleted !== true) || entry.provider !== providerFilter) {
          continue;
        }
        entries.push(entry);
      }
    }
    return entries;
  }

  // the order of conversationRecords, on list entries
  function compareEntryActivity(a, b) {
    var score = Number(b.activity || 0) - Number(a.activity || 0);
    if (score !== 0) {
      return score;
    }
    var updated = Number(b.summary.updatedAt || 0) - Number(a.summary.updatedAt || 0);
    if (updated !== 0) {
      return updated;
    }
    return Number(b.summary.createdAt || 0) - Number(a.summary.createdAt || 0);
  }

  function compareConversationRecent(a, b) {
    var pinned = (b.summary.pinned === true ? 1 : 0) - (a.summary.pinned === true ? 1 : 0);
    if (pinned !== 0) {
      return pinned;
    }
    var when = Number(b.summary.updatedAt || b.summary.createdAt || 0) - Number(a.summary.updatedAt || a.summary.createdAt || 0);
    if (when !== 0) {
      return when;
    }
    return a.summary.conversationId < b.summary.conversationId ? -1 : (a.summary.conversationId > b.summary.conversationId ? 1 : 0);
  }

  function nonNegativeInteger(value) {
    var number = Math.floor(Number(trim(value)));
    return isFinite(number) && number > 0 ? number : 0;
  }

  // The conversations of a list. criteria: project (the project, or the No Code application, it names), query (in the
  // title, the last messages, the projects, the agent, the model and the No Code context), archived ("true": only those,
  // "false": without them, "" all), conversationId (that conversation only), and limit/offset for a page. Without a
  // limit, every matching conversation, latest activity first (the order of the former list). With one, the order the
  // panel shows (pinned first, then latest change) and the page asked; total counts the matching conversations, totalAll
  // and archivedCount the user's conversations whatever the criteria.
  function listConversationSummaries(workspaceRoot, userKey, provider, skillProfile, includeDeleted, criteria) {
    criteria = criteria || {};
    var effectiveSkillProfile = userKey === "studio" ? "all" : skillProfile;
    var project = trim(criteria.project);
    var query = trim(criteria.query).toLowerCase();
    var archived = trim(criteria.archived).toLowerCase();
    var conversationId = normalizeConversationId(criteria.conversationId);
    var limit = nonNegativeInteger(criteria.limit);
    var offset = limit ? nonNegativeInteger(criteria.offset) : 0;
    var entries = conversationListEntries(workspaceRoot, userKey, provider, includeDeleted);
    var matches = [];
    var totalAll = 0;
    var archivedCount = 0;
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      // as the former list: never a conversation without a prompt of the user (a deleted one has none)
      if (entry.hasPrompt !== true) {
        continue;
      }
      if (!conversationMatchesSkillProfile(entry.profile, effectiveSkillProfile)) {
        continue;
      }
      totalAll++;
      if (entry.summary.archived === true) {
        archivedCount++;
      }
      if (conversationId.length && entry.summary.conversationId !== conversationId) {
        continue;
      }
      if (project.length && !hasArrayValue(entry.projects, project)) {
        continue;
      }
      if ((archived === "true" && entry.summary.archived !== true) || (archived === "false" && entry.summary.archived === true)) {
        continue;
      }
      if (query.length && String(entry.search || "").indexOf(query) === -1) {
        continue;
      }
      matches.push(entry);
    }
    matches.sort(limit ? compareConversationRecent : compareEntryActivity);
    var page = limit ? matches.slice(offset, offset + limit) : matches;
    var conversations = [];
    for (var j = 0; j < page.length; j++) {
      conversations.push(page[j].summary);
    }
    var end = offset + page.length;
    return {
      conversations: conversations,
      total: matches.length,
      totalAll: totalAll,
      archivedCount: archivedCount,
      offset: offset,
      limit: limit,
      hasMore: end < matches.length,
      nextOffset: end < matches.length ? end : -1
    };
  }

  function publicConversations(workspaceRoot, userKey, projectFilter, includeDeleted, provider, skillProfile) {
    return listConversationSummaries(workspaceRoot, userKey, provider, skillProfile, includeDeleted, { project: projectFilter }).conversations;
  }

  function latestConversationRecord(workspaceRoot, userKey, projectFilter, provider, skillProfile) {
    var records = conversationRecords(workspaceRoot, userKey, projectFilter, false, provider, skillProfile);
    for (var i = 0; i < records.length; i++) {
      if (conversationActivityScore(records[i]) > 1) {
        return records[i];
      }
    }
    return records.length ? records[0] : null;
  }

  function latestActiveConversationRecord(workspaceRoot, userKey, projectFilter, provider, skillProfile) {
    var records = conversationRecords(workspaceRoot, userKey, projectFilter, false, provider, skillProfile);
    for (var i = 0; i < records.length; i++) {
      var status = trim(records[i] && records[i].status).toLowerCase();
      if (status === "starting" || status === "queued" || status === "running" || status === "in_progress") {
        return records[i];
      }
    }
    return null;
  }

  function selectConversationRecordForRunId(records, runid) {
    var wantedRunId = trim(runid);
    if (!wantedRunId.length) {
      return null;
    }
    records = records || [];
    for (var i = 0; i < records.length; i++) {
      if (String(records[i] && records[i].lastRunId || "") === wantedRunId) {
        return records[i];
      }
    }
    return null;
  }

  function conversationRecordForRunId(workspaceRoot, userKey, runid, provider, skillProfile) {
    return selectConversationRecordForRunId(
      conversationRecords(workspaceRoot, userKey, "", false, provider, skillProfile),
      runid
    );
  }

  function writeConversationRecord(state) {
    if (!state || !state.conversationFile) {
      return;
    }
    var provider = normalizeProvider(state.provider);
    var previous = readJsonFile(new File(state.conversationFile)) || {};
    var lastUserMessage = trim(state.userQuestion || previous.lastUserMessage || "");
    var title = conversationTitleFromText(state.title) || conversationTitleFromText(lastUserMessage) || trim(previous.title);
    // What the panel can show of the record is masked like the panel's reads (the events already are).
    var answer = state.answerIsFinal === true || state.status === "completed" || state.status === "closed" ? answerForPanel(state, String(state.answer || "")) : "";
    maskStateSecrets(state, false);
    var record = {
      version: 1,
      conversationId: state.conversationId || state.threadid,
      threadid: state.threadid,
      provider: state.provider || "vibe",
      userKey: state.userKey || "studio",
      userId: state.userId || "",
      agentProfile: state.agentProfile || state.skillProfile || "",
      skillProfile: normalizeSkillProfile(state),
      assistantContext: state.assistantContext || "",
      assistantSurface: state.assistantSurface || "",
      editProfile: normalizeEditProfile(state.editProfile),
      nocodeContext: savedNoCodeContext(state),
      resourceSkillVersions: state.resourceSkillVersions || {},
      resourceCompactions: Number(state.resourceCompactions || 0),
      resourceContextEpoch: state.resourceContextEpoch || "",
      resourceMcpFingerprint: state.resourceMcpFingerprint || "",
      resourceConversationHome: state.resourceConversationHome === true,
      language: state.language || "",
      handle: state.handle || state.threadid,
      status: state.status || "created",
      title: title,
      lastUserMessage: lastUserMessage,
      flashNote: String(state.flashNote || ""),
      flash: state.flash && typeof state.flash === "object" ? state.flash : null,
      model: state.model || "",
      reasoningEffort: state.reasoningEffort || "",
      serviceTier: state.serviceTier || "",
      primaryProject: state.primaryProject || state.projectId || "",
      projectNames: state.projectNames || [],
      workspaceRoot: state.workspaceRoot || "",
      cwd: state.cwd || "",
      vibeHome: isResidentProvider(provider) ? "" : state.vibeHome || "",
      agentHome: isResidentProvider(provider) ? "" : state.agentHome || state.vibeHome || "",
      codexHome: provider === "codex" ? sanitizeCodexHome(state.codexHome) : "",
      claudeHome: provider === "claude" ? String(state.claudeHome || "") : "",
      conversationDir: state.conversationDir || "",
      externalSessionId: state.externalSessionId || "",
      createdAt: Number(state.createdAt || now()),
      updatedAt: Number(state.updatedAt || now()),
      lastCursor: Number(state.cursor || 0),
      lastRunId: String(state.runid || ""),
      lastAnswerPreview: answer.length > 500 ? answer.substring(0, 500) : answer,
      progress: maskSecretText(state, String(state.progressLog || "")),
      progressEvents: state.progressEvents || [],
      phase: maskSecretText(state, String(state.lastStatusText || "")),
      warnings: panelWarnings(state, state.warnings || []),
      plan: panelPlan(state, state.plan || null),
      usage: state.usage || null,
      commands: state.commands || [],
      deleted: state.status === "deleted" || state.deleted === true,
      // marks of the conversation list: pinned first, archived out of the list until shown (markConversation)
      pinned: state.pinned === true,
      archived: state.archived === true
    };
    writeJsonFile(new File(state.conversationFile), record);
  }

  // source: "flash" for what the Flash mode of the panel answered (the history marks that answer ⚡ Flash)
  function appendTranscript(state, role, content, source, facts) {
    var text = trim(content);
    if (!text.length || !state || !state.transcriptFile) {
      return;
    }
    // An answer keeps its credentials only for a user who asked for them; the user's message is kept as typed.
    if (role === "assistant" && !userAsksForCredentials(state.userQuestion || state.lastUserMessage)) {
      text = maskSecretText(state, text);
    }
    var entry = {
      time: now(),
      role: role,
      runid: state.runid || "",
      content: text
    };
    if (source === "flash") {
      entry.source = "flash";
    }
    // what the text says, for a reader that writes it in its own language (the summary of Flash)
    if (facts && typeof facts === "object") {
      entry.facts = facts;
    }
    appendTextFile(new File(state.transcriptFile), JSON.stringify(entry) + "\n");
    if (role === "assistant" && state.plan && state.plan.entries && state.plan.entries.length) {
      appendRunDetail(state, { kind: "plan", plan: panelPlan(state, state.plan) });
    }
  }

  function latestTranscriptContent(state, role, runid) {
    if (!state || !state.transcriptFile) {
      return "";
    }
    var file = new File(state.transcriptFile);
    if (!file.exists()) {
      return "";
    }
    var wantedRole = trim(role).toLowerCase();
    var wantedRunid = String(runid || "");
    var lines = readTextFile(file).split(/\r?\n/);
    for (var i = lines.length - 1; i >= 0; i--) {
      var line = trim(lines[i]);
      if (!line.length) {
        continue;
      }
      try {
        var item = JSON.parse(line);
        if (trim(item.role).toLowerCase() !== wantedRole) {
          continue;
        }
        if (wantedRunid.length && String(item.runid || "") !== wantedRunid) {
          continue;
        }
        return trim(item.content);
      } catch (_ignoreTranscriptContent) {}
    }
    return "";
  }

  function isTerminalStatus(status) {
    status = String(status || "");
    return status === "completed" || status === "failed" || status === "cancelled" || status === "closed" || status === "deleted" || status === "setup_required";
  }

  function refreshTerminalStateFromRecord(state) {
    if (!state || !state.conversationFile || !isTerminalStatus(state.status)) {
      return state;
    }
    var record = readJsonFile(new File(state.conversationFile));
    if (!record || record.deleted === true) {
      return state;
    }
    var recordUpdatedAt = Number(record.updatedAt || 0);
    var stateUpdatedAt = Number(state.updatedAt || 0);
    var recordIsNewer = recordUpdatedAt && (!stateUpdatedAt || recordUpdatedAt >= stateUpdatedAt);
    if (recordIsNewer) {
      state.status = String(record.status || state.status || "");
      state.model = String(record.model || state.model || "");
      state.reasoningEffort = String(record.reasoningEffort || state.reasoningEffort || "");
      state.serviceTier = String(record.serviceTier || state.serviceTier || "");
      state.cursor = Number(record.lastCursor || state.cursor || 0);
      state.runid = String(record.lastRunId || state.runid || "");
      if (Object.prototype.hasOwnProperty.call(record, "externalSessionId")) {
        state.externalSessionId = String(record.externalSessionId || "");
      } else {
        state.externalSessionId = String(state.externalSessionId || "");
      }
      state.progressLog = String(record.progress || "");
      state.progressEvents = record.progressEvents || [];
      state.plan = record.plan || state.plan || null;
      state.usage = record.usage || state.usage || null;
      state.commands = record.commands || state.commands || [];
      state.lastStatusText = String(record.phase || "");
      state.warnings = record.warnings || [];
      state.updatedAt = recordUpdatedAt;
    }
    var answer = latestTranscriptContent(state, "assistant", record.lastRunId || state.runid);
    if (answer.length) {
      state.answer = answer;
      state.answerIsFinal = true;
    } else if (recordIsNewer || !trim(state.answer).length) {
      state.answer = String(record.lastAnswerPreview || "");
      state.answerIsFinal = trim(state.answer).length > 0;
    }
    return state;
  }

  function transcriptTime(value) {
    var time = Number(value || 0);
    if (!time || isNaN(time)) {
      return "";
    }
    var date = new Date(time);
    var hh = ("0" + date.getHours()).slice(-2);
    var mm = ("0" + date.getMinutes()).slice(-2);
    return hh + ":" + mm;
  }

  function transcriptMessages(state, limit) {
    if (!state || !state.transcriptFile) {
      return [];
    }
    var file = new File(state.transcriptFile);
    if (!file.exists()) {
      return [];
    }
    var lines = readTextFile(file).split(/\r?\n/);
    var messages = [];
    var lastAnswer = "";
    // The user's message of the turn an answer ends (its credentials are kept when it asked for them), and the secrets
    // seen in the turns read so far.
    var question = "";
    var secrets = { secretValues: (state.secretValues || []).slice(0) };
    for (var i = 0; i < lines.length; i++) {
      var line = trim(lines[i]);
      if (!line.length) {
        continue;
      }
      try {
        var item = JSON.parse(line);
        var role = trim(item.role).toLowerCase();
        var content = trim(item.content);
        if (!content.length || (role !== "user" && role !== "assistant")) {
          continue;
        }
        // Two readers ending the same turn at once can both save its answer: show it, and its work log, once.
        var answerKey = role === "assistant" && item.runid ? String(item.runid) + "\n" + content : "";
        if (answerKey.length && answerKey === lastAnswer) {
          continue;
        }
        lastAnswer = answerKey;
        if (role === "assistant" && String(item.runid || "") === String(state.runid || "") && state.status === "completed" && answerLooksIncomplete(state, content)) {
          content = incompleteFinalAnswer(state);
        }
        var details = role === "assistant" && item.runid ? readRunDetails(state, item.runid) : null;
        if (role === "user") {
          question = content;
        } else {
          rememberSecretValues(secrets, details ? details.secrets : []);
          if (!userAsksForCredentials(question)) {
            content = maskSecretText(secrets, content);
          }
        }
        var message = {
          type: role,
          msg: content,
          author: role === "user" ? "You" : "Assistant",
          time: transcriptTime(item.time),
          // the instant itself: the panel shows it in the time zone where it runs (the engine's is UTC on a server)
          at: Number(item.time) || 0,
          id: item.runid || i
        };
        if (role === "assistant") {
          if (details && details.events.length) {
            message.runEvents = details.events;
            message.runPlan = details.plan;
          }
          // The changes the turn left unproven after their last change: the line under its answer.
          if (details && details.proof) {
            message.unverified = details.proof;
          }
          // The agent's offers at the end of the turn (next-steps): chips under the answer while it is the last one.
          if (details && details.nextSteps) {
            message.nextSteps = details.nextSteps;
          }
          message.tag1 = "History";
          message.tag2 = providerLabel(state.provider);
          message.tag3 = "Resume";
          // which path answered: the Flash mode of the panel (a record of beta.39 has no source: its summary without a run
          // starts with the bolt), else the agent
          if (item.source === "flash" || (!item.runid && content.indexOf("⚡ Flash ") === 0)) {
            message.answerSource = "flash";
          }
          // the facts of the text (Flash): the panel writes them in its language
          if (item.facts && typeof item.facts === "object") {
            message.facts = item.facts;
          }
          message.writing = false;
          message.status = "";
        }
        messages.push(message);
      } catch (_ignoreTranscriptLine) {}
    }
    var max = intValue(limit, 200, 1, 1000);
    if (messages.length > max) {
      return messages.slice(messages.length - max);
    }
    return messages;
  }

  function stateKey(threadid) {
    return STATE_PREFIX + threadid;
  }

  function cancelKey(threadid) {
    return stateKey(threadid) + ":cancel";
  }

  function markCancellationRequested(threadid) {
    var id = normalizeThreadId(threadid);
    if (!id.length) {
      return;
    }
    var value = String(now());
    try {
      context.httpSession.setAttribute(cancelKey(id), value);
    } catch (_ignoreSessionCancel) {}
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.set) {
        storage.set(cancelKey(id), value);
      }
    } catch (_ignoreServerCancel) {}
  }

  function clearCancellationRequested(threadid) {
    var id = normalizeThreadId(threadid);
    if (!id.length) {
      return;
    }
    try {
      context.httpSession.removeAttribute(cancelKey(id));
    } catch (_ignoreSessionCancelClear) {}
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.remove) {
        storage.remove(cancelKey(id));
      } else if (storage !== null && storage.set) {
        storage.set(cancelKey(id), "");
      }
    } catch (_ignoreServerCancelClear) {}
  }

  function cancellationRequested(threadid) {
    var id = normalizeThreadId(threadid);
    if (!id.length) {
      return false;
    }
    try {
      var raw = context.httpSession.getAttribute(cancelKey(id));
      if (raw !== null && typeof raw !== "undefined" && trim(raw).length) {
        return true;
      }
    } catch (_ignoreReadSessionCancel) {}
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.get) {
        var value = storage.get(cancelKey(id));
        return value !== null && typeof value !== "undefined" && trim(value).length > 0;
      }
    } catch (_ignoreReadServerCancel) {}
    return false;
  }

  function cancelledRunResponse(state) {
    state.status = "cancelled";
    state.error = "";
    state.answer = lang(state).closedEarly;
    state.answerIsFinal = true;
    appendProgress(state, lang(state).closedEarly);
    state.updatedAt = now();
    saveState(state);
    setStateBuffer(state);
    return {
      ok: false,
      id: state.runid || makeRunId("cancelled"),
      object: "agent.run",
      status: "cancelled",
      threadid: state.threadid,
      state: publicState(state),
      AIData: responseForState(state).AIData
    };
  }

  function readState(threadid) {
    var raw;
    try {
      raw = context.httpSession.getAttribute(stateKey(threadid));
      if (raw !== null && typeof raw !== "undefined") {
        if (typeof raw === "string") {
          return sanitizeProgressLog(JSON.parse(String(raw)));
        }
        return sanitizeProgressLog(JSON.parse(String(raw)));
      }
    } catch (_ignoreReadState) {}
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.get) {
        raw = storage.get(stateKey(threadid));
        if (raw !== null && typeof raw !== "undefined" && trim(raw).length) {
          return sanitizeProgressLog(JSON.parse(String(raw)));
        }
      }
    } catch (_ignoreReadServerState) {}
    return null;
  }

  function saveState(state) {
    var raw = JSON.stringify(state);
    context.httpSession.setAttribute(stateKey(state.threadid), raw);
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.set) {
        storage.set(stateKey(state.threadid), raw);
      }
    } catch (_ignoreSaveServerState) {}
    try {
      writeConversationRecord(state);
    } catch (_ignoreWriteConversationRecord) {}
  }

  function removeState(threadid) {
    var resourceState = readState(threadid);
    if (resourceState && resourceState.resourceHandle) {
      try { var resourceStore = sharedStorage(); if (resourceStore && resourceStore.remove) { resourceStore.remove(resourceState.resourceHandle); } } catch (_ignoreResourceCleanup) {}
    }
    try {
      context.httpSession.removeAttribute(stateKey(threadid));
    } catch (_ignoreRemoveState) {}
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.remove) {
        storage.remove(stateKey(threadid));
      } else if (storage !== null && storage.set) {
        storage.set(stateKey(threadid), "");
      }
    } catch (_ignoreRemoveServerState) {}
  }

  // Readers of one conversation (the page of each viewer, a run pilot) wait for its events side by side, then record
  // them one at a time, under a lock file of the conversation: two readers ending a turn together wrote its answer twice.
  function lockConversationRead(state) {
    var channel = null;
    try {
      if (!state || !state.conversationFile) {
        return null;
      }
      var dir = new File(String(state.conversationFile)).getParentFile();
      if (dir === null || !dir.exists()) {
        return null;
      }
      channel = new java.io.RandomAccessFile(new File(dir, "read.lock"), "rw").getChannel();
      var deadline = now() + 15000;
      while (true) {
        var lock = null;
        try {
          lock = channel.tryLock();
        } catch (_busyInThisEngine) {
          // Another reader of this engine holds it.
        }
        if (lock !== null) {
          return { channel: channel, lock: lock };
        }
        if (now() > deadline) {
          channel.close();
          return null;
        }
        Thread.sleep(20);
      }
    } catch (_ignoreReadLock) {
      try {
        if (channel !== null) {
          channel.close();
        }
      } catch (_ignoreReadLockClose) {}
      return null;
    }
  }

  // Another reader ended the turn while this one waited for events: answer with its state, and keep it in this session.
  function recordedByAnotherReader(state) {
    var status = String(state && state.status || "");
    if (status !== "completed" && status !== "failed" && status !== "cancelled" && status !== "closed" && status !== "deleted") {
      return false;
    }
    try {
      context.httpSession.setAttribute(stateKey(state.threadid), JSON.stringify(state));
    } catch (_ignoreSessionCopy) {}
    setStateBuffer(state);
    return true;
  }

  function unlockConversationRead(held) {
    if (!held) {
      return;
    }
    try {
      held.lock.release();
    } catch (_ignoreReadUnlock) {}
    try {
      held.channel.close();
    } catch (_ignoreReadUnlockClose) {}
  }

  // The lock of a send (send.lock beside the conversation, see sendMessage): taken at once or not at all. A lock held by
  // another request of this engine (OverlappingFileLockException) or another process answers CONVERSATION_SEND_BUSY; a
  // conversation without its folder yet, or a file that cannot be locked, sends without (null).
  var CONVERSATION_SEND_BUSY = "busy";

  function lockConversationSend(state) {
    var channel = null;
    try {
      if (!state || !state.conversationFile) {
        return null;
      }
      var dir = new File(String(state.conversationFile)).getParentFile();
      if (dir === null || !dir.exists()) {
        return null;
      }
      channel = new java.io.RandomAccessFile(new File(dir, "send.lock"), "rw").getChannel();
      var lock = null;
      try {
        lock = channel.tryLock();
      } catch (_heldInThisEngine) {
        // another send of this conversation runs in this engine
      }
      if (lock !== null) {
        return { channel: channel, lock: lock };
      }
      channel.close();
      return CONVERSATION_SEND_BUSY;
    } catch (_ignoreSendLock) {
      try {
        if (channel !== null) {
          channel.close();
        }
      } catch (_ignoreSendLockClose) {}
      return null;
    }
  }

  // The state another reader saved last: the copy of this HTTP session can be behind it.
  function latestSavedState(state) {
    try {
      var storage = sharedStorage();
      if (storage !== null && storage.get) {
        var raw = storage.get(stateKey(state.threadid));
        if (raw !== null && typeof raw !== "undefined" && trim(raw).length) {
          return ensureState(sanitizeProgressLog(JSON.parse(String(raw))));
        }
      }
    } catch (_ignoreLatestState) {}
    return state;
  }

  function sharedStorage() {
    if (typeof server !== "undefined" && server !== null) {
      return server;
    }
    try {
      if (context && context.server) {
        return context.server;
      }
    } catch (_ignoreContextServer) {}
    return null;
  }

  function setBuffer(content, status, details) {
    var text = String(content || "");
    var buffer = {
      size: text.length,
      content: text,
      status: status || ""
    };
    details = details || {};
    for (var key in details) {
      if (Object.prototype.hasOwnProperty.call(details, key)) {
        buffer[key] = details[key];
      }
    }
    context.httpSession.setAttribute(BUFFER_KEY, buffer);
  }

  function extractUserMessage(prompt) {
    var text = String(prompt || "");
    var marker = "\nUser message:";
    var index = text.lastIndexOf(marker);
    if (index !== -1) {
      return trim(text.substring(index + marker.length).replace(/^\r?\n/, ""));
    }
    return trim(text);
  }

  function detectLanguage(text) {
    var sample = (" " + String(text || "").toLowerCase() + " ");
    if (/[\u00e0\u00e2\u00e4\u00e7\u00e9\u00e8\u00ea\u00eb\u00ee\u00ef\u00f4\u00f6\u00f9\u00fb\u00fc\u00ff\u0153]/.test(sample)) {
      return "fr";
    }
    sample = sample.replace(/[’']/g, " ");
    var frenchHits = 0;
    var words = [" je ", " j ", " tu ", " il ", " elle ", " nous ", " vous ", " les ", " des ", " une ", " pour ", " avec ", " dans ", " sur ", " le ", " la ", " l ", " de ", " d ", " du ", " au ", " aux ", " mes ", " ton ", " ta ", " tes ", " peux ", " peut ", " faut ", " test ", " teste ", " projet ", " projets ", " liste ", " lister ", " affiche ", " afficher ", " montre ", " montrer ", " application ", " corrige ", " corriger ", " fonctionne ", " ajoute ", " ajouter ", " rajoute ", " rajouter ", " permet ", " ville ", " villes ", " colonne ", " colonnes ", " tri ", " fuseau ", " encore ", " fois ", " bouton ", " boutons ", " appuie ", " appuis ", " appuyer ", " clique ", " cliquer "];
    for (var i = 0; i < words.length; i++) {
      if (sample.indexOf(words[i]) !== -1) {
        frenchHits++;
      }
    }
    return frenchHits >= 2 ? "fr" : "en";
  }

  var TRANSLATIONS = {
    fr: {
      starting: "J'analyse la demande.",
      thinking: "J'analyse la demande.",
      reasoningStep: "R\u00e9flexion du mod\u00e8le.",
      projectList: "J'utilise le MCP Convertigo pour lister les projets.",
      inspect: "J'utilise le MCP Convertigo pour inspecter le projet.",
      apply: "J'utilise le MCP Convertigo pour appliquer une modification.",
      rename: "J'utilise le MCP Convertigo pour renommer un objet.",
      save: "J'utilise le MCP Convertigo pour sauvegarder le projet.",
      execute: "J'utilise le MCP Convertigo pour tester une séquence ou une transaction.",
      logs: "J'utilise le MCP Convertigo pour consulter les logs.",
      builder: "J'utilise le MCP Convertigo pour vérifier l'application.",
      palette: "J'utilise le MCP Convertigo pour lire la palette.",
      shell: "J'exécute une commande locale.",
      tool: "J'utilise le MCP Convertigo.",
      nextSteps: "Je pr\u00e9pare les prochaines \u00e9tapes.",
      mcpResult: "Résultat MCP : ",
      toolRetry: "Une tentative d'outil a \u00e9chou\u00e9, je cherche une autre piste.",
      closedAfterAnswer: "La r\u00e9ponse est termin\u00e9e.",
      closedEarly: "Le traitement s'est arr\u00eat\u00e9 avant d'avoir termin\u00e9.",
      compactDone: "Contexte compact\u00e9 : un r\u00e9sum\u00e9 remplace d\u00e9sormais l'historique de la conversation.",
      compactFailed: "Le contexte n'a pas \u00e9t\u00e9 compact\u00e9 : {error}",
      commandDone: "Commande /{name} ex\u00e9cut\u00e9e.",
      completedNoAnswer: "Le traitement est termin\u00e9, mais aucun r\u00e9sum\u00e9 final d\u00e9taill\u00e9 n'a \u00e9t\u00e9 transmis.",
      completedIncomplete: "Le traitement est termin\u00e9, mais la r\u00e9ponse finale est incompl\u00e8te.",
      lastObservedAction: "Derni\u00e8re action observ\u00e9e : ",
      observedSteps: "\u00c9tapes observ\u00e9es :",
      toolWarning: "Une tentative d'outil a \u00e9chou\u00e9 pendant le traitement.",
      bridgeReadError: "Je n'arrive pas \u00e0 lire le retour du traitement.",
      bridgeStateRecover: "Je v\u00e9rifie que le traitement est toujours en cours.",
      bridgeProcessLost: "La t\u00e2che a \u00e9t\u00e9 interrompue. Vous pouvez relancer une demande dans cette conversation.",
      bridgeInstanceGone: "Le serveur qui ex\u00e9cutait cette conversation s'est arr\u00eat\u00e9 : la t\u00e2che en cours est perdue. Renvoyez votre message pour reprendre la conversation.",
      bridgeOtherInstance: "La t\u00e2che tourne sans doute sur un autre serveur de ce Convertigo : les requ\u00eates sont r\u00e9parties entre plusieurs serveurs sans garder chaque utilisateur sur le m\u00eame. Demandez \u00e0 votre administrateur d'activer l'affinit\u00e9 de session sur le r\u00e9partiteur de charge, ou de passer \u00e0 une version de Convertigo qui garde chaque conversation sur son serveur.",
      turnRunning: "Tigo travaille encore sur votre message pr\u00e9c\u00e9dent dans cette conversation. Attendez la fin de ce tour, ou arr\u00eatez-le, puis renvoyez votre message.",
      codexAuthExpired: "L'authentification du profil local de l'agent a expiré ou est absente. Utilisez le bouton de connexion de la configuration de l'agent pour vous authentifier dans votre navigateur, puis renvoyez la demande.",
      gatewayModelDenied: "Accès au modèle {model} refusé par LiteLLM (HTTP 403). Vérifiez les modèles autorisés sur la clé et sur son utilisateur LiteLLM.",
      gatewayKeyRejected: "LiteLLM a refusé la clé d'API (HTTP 401). Vérifiez la clé configurée pour l'agent Convertigo.",
      gatewayAccessRejected: "LiteLLM a refusé l'accès au modèle {model}. Vérifiez la validité de la clé et les modèles autorisés sur la clé et sur son utilisateur LiteLLM.",
      gatewayUnreachable: "Tigo n'a pas pu joindre la passerelle de modèles Convertigo : la connexion a échoué à chaque nouvel essai. Vérifiez l'accès Internet de ce poste (ou son proxy), puis renvoyez votre message. Le travail déjà fait dans le projet est conservé.",
      budgetExhausted: "Votre budget Tigo est \u00e9puis\u00e9.",
      budgetTeamExhausted: "Le budget Tigo de votre \u00e9quipe est \u00e9puis\u00e9.",
      budgetKeyExhausted: "Le cr\u00e9dit Tigo de cette cl\u00e9 est \u00e9puis\u00e9.",
      budgetRenews: "Il sera renouvel\u00e9 le {date}.",
      budgetNoCredit: "Votre compte n'a pas encore de cr\u00e9dit Tigo.",
      budgetCreditUsed: "Votre cr\u00e9dit Tigo est \u00e9puis\u00e9.",
      userKeyUnavailable: "La cl\u00e9 Tigo de votre compte n'a pas pu \u00eatre obtenue. R\u00e9essayez dans un instant ; si cela se reproduit, pr\u00e9venez un administrateur du No Code Studio.",
      userKeyNotAllowed: "Tigo n'est pas activ\u00e9 pour votre compte. Un administrateur du No Code Studio peut vous en donner l'acc\u00e8s.",
      userKeyEmailMissing: "Tigo a besoin d'une adresse e-mail valide sur votre compte. Demandez-la \u00e0 un administrateur du No Code Studio.",
      userKeyNotConfigured: "Tigo n'est pas encore configur\u00e9 sur ce serveur. Un administrateur du No Code Studio doit le d\u00e9clarer aupr\u00e8s de Convertigo.",
      userKeyRevoked: "Tigo n'est plus disponible pour votre compte. Un administrateur du No Code Studio peut le r\u00e9tablir.",
      userKeyTeamFull: "L'\u00e9quipe Tigo de ce serveur est compl\u00e8te. Un administrateur du No Code Studio peut l'agrandir.",
      agentIsolationUnavailable: "Cet agent ne peut pas fonctionner sur ce serveur avec des cl\u00e9s Tigo par utilisateur : il n'y serait pas isol\u00e9 des agents des autres utilisateurs. Un administrateur peut choisir l'agent Convertigo.",
      conversationNotOwned: "Cette conversation appartient \u00e0 un autre compte. Commencez une nouvelle conversation.",
      tigoAccessUnreachable: "Le Studio n\u2019a pas pu joindre le service d\u2019acc\u00e8s Tigo de Convertigo. V\u00e9rifiez l\u2019acc\u00e8s \u00e0 Internet de cet ordinateur (ou son proxy), puis renvoyez votre message.",
      tigoAccountBlocked: "Votre acc\u00e8s Tigo a \u00e9t\u00e9 suspendu. Si vous faites partie d\u2019une \u00e9quipe Tigo, demandez \u00e0 son administrateur de le r\u00e9tablir ; sinon, contactez Convertigo.",
      studioNotRegistered: "Ce Studio n\u2019est pas enregistr\u00e9 : Tigo a besoin de sa configuration personnelle (PSC). Enregistrez le Studio, puis renvoyez votre message.",
      studioSignedOut: "Votre session du Studio a expir\u00e9. Reconnectez-vous au Studio, puis renvoyez votre message.",
      tigoKeyNotSaved: "La cl\u00e9 Tigo a \u00e9t\u00e9 obtenue, mais n\u2019a pas pu \u00eatre enregistr\u00e9e sur cet ordinateur. V\u00e9rifiez les droits du dossier des agents du Studio, puis renvoyez votre message.",
      tigoMigrationRequired: "Votre acc\u00e8s personnel doit \u00eatre migr\u00e9 par Convertigo avant d\u2019utiliser le budget de votre \u00e9quipe. Contactez Convertigo.",
      tigoAccessRefused: "L\u2019acc\u00e8s Tigo n\u2019a pas pu \u00eatre activ\u00e9 pour votre compte. V\u00e9rifiez votre compte dans R\u00e9glages, onglet Compte, ou r\u00e9essayez dans un instant.",
      userKeyExpired: "La cl\u00e9 Tigo de votre compte avait expir\u00e9. Renvoyez votre message : une cl\u00e9 renouvel\u00e9e sera utilis\u00e9e.",
      turnBusy: "Tigo terminait encore un tour pr\u00e9c\u00e9dent de cette conversation : votre message n'a pas \u00e9t\u00e9 envoy\u00e9. Renvoyez-le dans un instant.",
      startFailed: "Je n'ai pas pu d\u00e9marrer le traitement.",
      setupRequired: "L'environnement local n'est pas encore pr\u00eat.",
      setupCanInstall: "Vous pouvez lancer l'installation locale depuis le diagnostic de l'agent, puis renvoyer votre demande.",
      setupReady: "L'environnement local est pr\u00eat.",
      defaultSkillsApplied: "Skills appliqu\u00e9s par d\u00e9faut : ",
      skillsSkipped: "Skills non appliqu\u00e9s : ",
      skillUnavailable: "introuvable",
      skillNeedsMcp: "connexion MCP requise",
      agentPreparing: "Je pr\u00e9pare l'agent local. Si le harnais de l'agent n'est pas encore install\u00e9, l'installation peut prendre plusieurs minutes."
    },
    en: {
      starting: "I am analyzing the request.",
      thinking: "I am analyzing the request.",
      reasoningStep: "Model reasoning.",
      projectList: "I am using the Convertigo MCP to list projects.",
      inspect: "I am using the Convertigo MCP to inspect the project.",
      apply: "I am using the Convertigo MCP to apply a change.",
      rename: "I am using the Convertigo MCP to rename an object.",
      save: "I am using the Convertigo MCP to save the project.",
      execute: "I am using the Convertigo MCP to test a sequence or transaction.",
      logs: "I am using the Convertigo MCP to read logs.",
      builder: "I am using the Convertigo MCP to verify the app.",
      palette: "I am using the Convertigo MCP to read the palette.",
      shell: "I am running a local command.",
      tool: "I am using the Convertigo MCP.",
      nextSteps: "I am preparing the next steps.",
      mcpResult: "MCP result: ",
      toolRetry: "A tool attempt failed, I am trying another path.",
      closedAfterAnswer: "The response is complete.",
      closedEarly: "The task stopped before completion.",
      compactDone: "Context compacted: a summary now replaces the conversation history.",
      compactFailed: "The context was not compacted: {error}",
      commandDone: "Command /{name} done.",
      completedNoAnswer: "The task is complete, but no detailed final summary was sent.",
      completedIncomplete: "The task is complete, but the final answer is incomplete.",
      lastObservedAction: "Last observed action: ",
      observedSteps: "Observed steps:",
      toolWarning: "A tool attempt failed during processing.",
      bridgeReadError: "I cannot read the current response.",
      bridgeStateRecover: "I am checking that the task is still running.",
      bridgeProcessLost: "The task was interrupted. You can send a new request in this conversation.",
      bridgeInstanceGone: "The server that ran this conversation stopped: the running task is lost. Send your message again to resume the conversation.",
      bridgeOtherInstance: "The task probably runs on another server of this Convertigo: its requests are spread over several servers without keeping each user on the same one. Ask your administrator to turn on session affinity in the load balancer, or to move to a Convertigo release that keeps each conversation on its server.",
      turnRunning: "Tigo is still working on your previous message in this conversation. Wait for this turn to end, or stop it, then send your message again.",
      codexAuthExpired: "The local agent profile authentication has expired or is missing. Use the sign-in button of the agent configuration to authenticate in your browser, then send the request again.",
      gatewayModelDenied: "LiteLLM denied access to model {model} (HTTP 403). Check the models allowed for both the key and its LiteLLM user.",
      gatewayKeyRejected: "LiteLLM rejected the API key (HTTP 401). Check the key configured for the Convertigo agent.",
      gatewayAccessRejected: "LiteLLM refused access to model {model}. Check the key's validity and the models allowed for both the key and its LiteLLM user.",
      gatewayUnreachable: "Tigo could not reach the Convertigo model gateway: the connection failed on every retry. Check this computer's Internet access (or its proxy), then send your message again. The work already done in the project is kept.",
      budgetExhausted: "Your Tigo budget is used up.",
      budgetTeamExhausted: "Your team's Tigo budget is used up.",
      budgetKeyExhausted: "The Tigo credit of this key is used up.",
      budgetRenews: "It renews on {date}.",
      budgetNoCredit: "Your account has no Tigo credit yet.",
      budgetCreditUsed: "Your Tigo credit is used up.",
      userKeyUnavailable: "The Tigo key of your account could not be obtained. Try again in a moment; if it happens again, tell an administrator of the No Code Studio.",
      userKeyNotAllowed: "Tigo is not enabled for your account. An administrator of the No Code Studio can give you access.",
      userKeyEmailMissing: "Tigo needs a valid email address on your account. Ask an administrator of the No Code Studio.",
      userKeyNotConfigured: "Tigo is not set up on this server yet. An administrator of the No Code Studio has to register it with Convertigo.",
      userKeyRevoked: "Tigo is no longer available for your account. An administrator of the No Code Studio can restore it.",
      userKeyTeamFull: "The Tigo team of this server is full. An administrator of the No Code Studio can extend it.",
      agentIsolationUnavailable: "This agent cannot run on this server with per-user Tigo keys: it would not be isolated from the other users' agents. An administrator can choose the Convertigo agent.",
      conversationNotOwned: "This conversation belongs to another account. Start a new conversation.",
      tigoAccessUnreachable: "The Studio could not reach Convertigo\u2019s Tigo access service. Check this computer\u2019s Internet access (or its proxy), then send your message again.",
      tigoAccountBlocked: "Your Tigo access has been suspended. If you belong to a Tigo team, ask its administrator to restore it; otherwise, contact Convertigo.",
      studioNotRegistered: "This Studio is not registered: Tigo needs its Personal Studio Configuration (PSC). Register the Studio, then send your message again.",
      studioSignedOut: "Your Studio session has expired. Sign in to the Studio, then send your message again.",
      tigoKeyNotSaved: "The Tigo key was obtained but could not be saved on this computer. Check the permissions of the Studio\u2019s agents folder, then send your message again.",
      tigoMigrationRequired: "Your personal access has to be migrated by Convertigo before you can use your team\u2019s budget. Contact Convertigo.",
      tigoAccessRefused: "Tigo access could not be activated for your account. Check your account in Settings, Account tab, or try again in a moment.",
      userKeyExpired: "The Tigo key of your account had expired. Send your message again: a renewed key will be used.",
      turnBusy: "Tigo was still finishing a previous turn of this conversation, so your message was not sent. Send it again in a moment.",
      startFailed: "I could not start the task.",
      setupRequired: "The local environment is not ready yet.",
      setupCanInstall: "You can start the local installation from the agent diagnostic, then send your request again.",
      setupReady: "The local environment is ready.",
      defaultSkillsApplied: "Skills applied by default: ",
      skillsSkipped: "Skills not applied: ",
      skillUnavailable: "not found",
      skillNeedsMcp: "MCP connection required",
      agentPreparing: "I am preparing the local agent. If the agent harness is not installed yet, installation can take several minutes."
    }
  };

  function lang(state) {
    var code = state && state.language === "fr" ? "fr" : "en";
    return TRANSLATIONS[code];
  }

  function extractAgentErrorText(value, depth) {
    if (depth > 8 || value === null || typeof value === "undefined") {
      return "";
    }
    if (typeof value === "string") {
      var text = trim(value);
      if (!text.length) {
        return "";
      }
      if ((text.indexOf("{") === 0 && text.lastIndexOf("}") === text.length - 1) || (text.indexOf("[") === 0 && text.lastIndexOf("]") === text.length - 1)) {
        try {
          return extractAgentErrorText(JSON.parse(text), depth + 1) || text;
        } catch (_ignoreErrorJson) {}
      }
      return text;
    }
    if (typeof value === "object") {
      var message = extractAgentErrorText(value.message, depth + 1);
      if (message.length) {
        return message;
      }
      var nestedError = extractAgentErrorText(value.error, depth + 1);
      if (nestedError.length) {
        return nestedError;
      }
      var nestedDetails = extractAgentErrorText(value.details || value.detail || value.cause, depth + 1);
      if (nestedDetails.length) {
        return nestedDetails;
      }
      // Bridge envelopes: acp/response_error carries the JSON-RPC answer in `response`, a failed
      // call reports `acpError`. Without this the whole envelope was shown as the answer.
      var nestedEnvelope = extractAgentErrorText(value.response || value.acpError || value.result, depth + 1);
      if (nestedEnvelope.length) {
        return nestedEnvelope;
      }
      try {
        return trim(JSON.stringify(value));
      } catch (_ignoreErrorStringify) {}
    }
    return trim(value);
  }

  function condenseLlmBackendError(text) {
    // Vibe reports LLM failures as a multi-line dump (endpoint, body excerpt, payload summary).
    // Keep the provider's own sentence when there is one, otherwise the head of the report.
    var raw = String(text || "");
    if (raw.indexOf("LLM backend error") === -1 && raw.indexOf("API error from") === -1) {
      return raw;
    }
    var head = trim(raw.split(/\n\s*(?:request_id|endpoint|body_excerpt|payload_summary)\s*:/)[0]).replace(/\s*\n\s*/g, " ");
    var provider = /\\?"message\\?"\s*:\s*\\?"((?:[^"\\]|\\[^"])+?)\\?"\s*,\s*\\?"(?:type|param|code)/.exec(raw);
    var sentence = provider ? trim(provider[1].replace(/\\+'/g, "'").replace(/\\+"/g, '"')) : "";
    if (sentence.length && sentence.indexOf("litellm.") !== 0) {
      var status = /status:\s*([0-9]{3}[^\n]*)/.exec(raw);
      var model = /\(model:\s*([^)]+)\)/.exec(raw);
      return sentence + (model ? " [" + trim(model[1]) + (status ? ", " + trim(status[1]) : "") + "]" : "");
    }
    return head.length > 400 ? head.substring(0, 400) + "..." : head;
  }

  function agentHttpErrorStatus(value, depth) {
    if (depth > 8 || value === null || typeof value === "undefined") { return 0; }
    if (typeof value === "object") {
      var candidates = [value.httpStatus, value.http_status, value.status_code, value.statusCode, value.status, value.code];
      for (var i = 0; i < candidates.length; i++) {
        var code = Number(candidates[i]);
        if (code === 401 || code === 403) { return code; }
      }
      if (value.reason === "http_forbidden") { return 403; }
      if (value.reason === "http_unauthorized") { return 401; }
      var nested = [value.data, value.details, value.error, value.response, value.acpError, value.result, value.cause];
      for (var j = 0; j < nested.length; j++) {
        var status = agentHttpErrorStatus(nested[j], depth + 1);
        if (status) { return status; }
      }
    } else if (typeof value === "string") {
      var text = trim(value);
      if (text.charAt(0) === "{") {
        try { return agentHttpErrorStatus(JSON.parse(text), depth + 1); } catch (_ignoreHttpErrorJson) {}
      }
      var match = /(?:\bHTTP(?:\/[0-9.]+)?\s*[:=]?\s*|\bstatus(?:_code)?\s*[:=]\s*)(401|403)\b/i.exec(text);
      if (match) { return Number(match[1]); }
    }
    return 0;
  }

  function userFacingAgentError(state, data) {
    var raw = condenseLlmBackendError(extractAgentErrorText(data, 0));
    var lower = raw.toLowerCase();
    if (state && normalizeProvider(state.provider) === "convertigo") {
      var status = agentHttpErrorStatus(data, 0);
      var model = trim(state.model) || "?";
      if (status === 403 || (status !== 401 && lower.indexOf("not allowed to access model") !== -1)) {
        return lang(state).gatewayModelDenied.replace("{model}", model);
      }
      if (status === 401) { return lang(state).gatewayKeyRejected; }
      // Vibe may discard the HTTP status and keep only "Invalid API key", including
      // for a model permission denial. Do not claim a 401 or an invalid credential.
      if (lower.indexOf("invalid api key") !== -1) {
        return lang(state).gatewayAccessRejected.replace("{model}", model);
      }
      // Vibe retries a model call that cannot connect for about five minutes, then fails the turn with httpx's bare
      // "All connection attempts failed" (usage tests 29/10).
      if (/all connection attempts failed|connecterror|connection refused|nodename nor servname|name or service not known|failed to establish a new connection/.test(lower)) {
        return lang(state).gatewayUnreachable;
      }
    }
    if (lower.indexOf("refresh token") !== -1 || lower.indexOf("access token could not be refreshed") !== -1 || lower.indexOf("please log out and sign in again") !== -1) {
      return lang(state).codexAuthExpired;
    }
    if (raw.length) {
      return raw;
    }
    return lang(state).bridgeReadError;
  }

  function providerLoginAction(provider) {
    var normalized = normalizeProvider(provider);
    if (normalized === "claude") {
      return "claude_login";
    }
    if (normalized === "vibe") {
      return "vibe_login";
    }
    if (normalized === "convertigo") {
      return "convertigo_key";
    }
    return "codex_login";
  }

  function hasProviderLoginRequest(options) {
    options = options || {};
    // Convertigo request variables arrive as strings. Parse each flag before
    // combining them: the truthy string "false" must not hide loginStatus=true.
    var flags = ["login", "loginStatus", "codexLogin", "codexLoginStatus",
      "claudeLogin", "claudeLoginStatus", "vibeLogin", "vibeLoginStatus"];
    for (var i = 0; i < flags.length; i++) {
      if (boolValue(options[flags[i]], false)) {
        return true;
      }
    }
    return false;
  }

  function isCodexAuthenticationError(data) {
    var lower = extractAgentErrorText(data, 0).toLowerCase();
    return lower.indexOf("refresh token") !== -1 ||
      lower.indexOf("authentication_error") !== -1 ||
      lower.indexOf("invalid api key") !== -1 ||
      lower.indexOf("authentication is required") !== -1 ||
      lower.indexOf("mistral_api_key") !== -1 ||
      lower.indexOf("unauthenticated") !== -1 ||
      lower.indexOf("not logged in") !== -1 ||
      lower.indexOf("please run /login") !== -1 ||
      lower.indexOf("oauth token has expired") !== -1 ||
      lower.indexOf("access token could not be refreshed") !== -1 ||
      lower.indexOf("please log out and sign in again") !== -1 ||
      lower.indexOf("authentication is required before start") !== -1;
  }

  function progressLineLooksLikeAgentLifecycle(value) {
    var text = compactLine(String(value || "")).toLowerCase();
    return text === "je prepare l'agent local." ||
      text === "je pr\u00e9pare l'agent local." ||
      text === "i am preparing the local agent." ||
      text === "agent local pr\u00eat." ||
      text === "l'agent local est pr\u00eat." ||
      text === "the local agent is ready.";
  }

  function normalizeProgressLine(state, value) {
    if (progressLineLooksLikeAgentLifecycle(value)) {
      return lang(state).thinking;
    }
    var text = String(value || "");
    var compact = compactLine(text).toLowerCase();
    if (compact === "i am analyzing the request." || compact === "i am analyzing the request") {
      return lang(state).thinking;
    }
    if (compact === "i am using the convertigo mcp to verify the app." || compact === "i am using the convertigo mcp to verify the app") {
      return lang(state).builder;
    }
    if (compact === "i am using the convertigo mcp." || compact === "i am using the convertigo mcp") {
      return lang(state).tool;
    }
    return text;
  }

  function progressTextForTool(state, title) {
    var text = String(title || "").toLowerCase();
    var t = lang(state);
    // Vibe titles its own tools "bash: <command>", "read_file: <path>"...: a Convertigo MCP call is "mcp_Convertigo.<tool>".
    if (/^(bash|git_bash|powershell|read_file|write_file|edit|grep)(:|\s|$)/.test(text) ||
        text.indexOf("exec_command") !== -1 ||
        text.indexOf("commande shell") !== -1 ||
        text.indexOf("shell command") !== -1 ||
        text.indexOf("lecture de fichier") !== -1 ||
        text.indexOf("read file") !== -1 ||
        text.indexOf("recherche dans les fichiers") !== -1 ||
        text.indexOf("search files") !== -1 ||
        text.indexOf("liste de fichiers") !== -1 ||
        text.indexOf("list files") !== -1 ||
        text.indexOf("vérification devtools") !== -1 ||
        text.indexOf("devtools check") !== -1 ||
        text.indexOf("vérification environnement") !== -1 ||
        text.indexOf("environment check") !== -1 ||
        text.indexOf("commande powershell") !== -1 ||
        text.indexOf("powershell command") !== -1 ||
        text.indexOf("contrôle ui local") !== -1 ||
        text.indexOf("controle ui local") !== -1 ||
        text.indexOf("local ui control") !== -1) {
      return t.shell;
    }
    if (text.indexOf("project-list") !== -1) {
      return t.projectList;
    }
    if (text.indexOf("databaseobject-tree-get") !== -1 || text.indexOf("databaseobject-search") !== -1) {
      return t.inspect;
    }
    if (text.indexOf("databaseobject-tree-apply") !== -1) {
      return t.apply;
    }
    if (text.indexOf("databaseobject-rename") !== -1) {
      return t.rename;
    }
    if (text.indexOf("project-save") !== -1) {
      return t.save;
    }
    if (text.indexOf("requestable-execute") !== -1 || text.indexOf("crud-proof") !== -1) {
      return t.execute;
    }
    if (text.indexOf("log-view") !== -1) {
      return t.logs;
    }
    if (text.indexOf("mobile-builder-open") !== -1) {
      return t.builder;
    }
    if (text.indexOf("palette-list") !== -1 || text.indexOf("palette-describe") !== -1) {
      return t.palette;
    }
    if (isNextStepsTool(text)) {
      return t.nextSteps;
    }
    return t.tool;
  }

  function looksLikeShellCommand(value) {
    var text = trim(String(value || ""));
    if (!text.length) {
      return false;
    }
    if (text.charAt(text.length - 1) === ".") {
      text = trim(text.substring(0, text.length - 1));
    }
    var lower = text.toLowerCase();
    return lower.indexOf("/bin/") === 0 ||
      lower.indexOf("zsh -lc ") === 0 ||
      lower.indexOf("bash -lc ") === 0 ||
      lower.indexOf("sh -c ") === 0 ||
      lower.indexOf("powershell ") === 0 ||
      lower.indexOf("powershell.exe ") === 0 ||
      lower.indexOf("pwsh ") === 0 ||
      lower.indexOf("pwsh.exe ") === 0 ||
      lower.indexOf("\"c:\\program files\\powershell\\") === 0 ||
      lower.indexOf("sed ") === 0 ||
      lower.indexOf("rg ") === 0 ||
      lower.indexOf("grep ") === 0 ||
      lower.indexOf("curl ") === 0 ||
      lower.indexOf("node ") === 0 ||
      lower.indexOf("python ") === 0 ||
      lower.indexOf("python3 ") === 0 ||
      lower.indexOf("npm ") === 0 ||
      lower.indexOf("npx ") === 0 ||
      lower.indexOf("commande exécutée") === 0 ||
      lower.indexOf("command executed") === 0;
  }

  function shellCommandTitle(state, value) {
    var text = trim(String(value || "")).toLowerCase();
    var french = state && state.language === "fr";
    if (text.indexOf("uiautomation") !== -1 || text.indexOf("automationelement") !== -1) {
      return french ? "Contrôle UI local" : "Local UI control";
    }
    if (text.indexOf("powershell") !== -1 || text.indexOf("pwsh") !== -1) {
      return french ? "Commande PowerShell" : "PowerShell command";
    }
    if (text.indexOf("chrome-remote-interface") !== -1 || text.indexOf("devtools") !== -1 || text.indexOf("/json") !== -1) {
      return french ? "Vérification DevTools" : "DevTools check";
    }
    if (text.indexOf("python3 ") !== -1 || text.indexOf("require('") !== -1 || text.indexOf("require(\\\"") !== -1) {
      return french ? "Vérification environnement" : "Environment check";
    }
    if (text.indexOf("sed ") !== -1 || text.indexOf("sed -n ") !== -1) {
      return french ? "Lecture de fichier" : "Read file";
    }
    if (text.indexOf("rg ") !== -1 || text.indexOf("grep ") !== -1) {
      return french ? "Recherche dans les fichiers" : "Search files";
    }
    if (text.indexOf("ls ") !== -1 || text.indexOf("find ") !== -1) {
      return french ? "Liste de fichiers" : "List files";
    }
    return french ? "Commande shell" : "Shell command";
  }

  function managedSkillReadText(value) {
    var text = trim(String(value || "")).replace(/\s+/g, " ").toLowerCase();
    if (!text.length) {
      return false;
    }
    var readsManagedSkill = text.indexOf("skills/convertigo-generalist/skill.md") !== -1 ||
      text.indexOf("skills/convertigo-nocode/skill.md") !== -1 ||
      text.indexOf("skills/convertigo-studio/skill.md") !== -1 ||
      text.indexOf("skills/convertigo-flow-mcp/skill.md") !== -1 ||
      text.indexOf("skills/convertigo-flow-backend/skill.md") !== -1 ||
      text.indexOf("skills/convertigo-flow-frontend-svelte/skill.md") !== -1;
    return readsManagedSkill &&
      (text.indexOf("sed -n") !== -1 ||
        text.indexOf("cat ") !== -1 ||
        text.indexOf("/bin/zsh -lc") !== -1 ||
        text.indexOf("/bin/bash -lc") !== -1 ||
        text.indexOf("zsh -lc") !== -1 ||
        text.indexOf("bash -lc") !== -1 ||
        text.indexOf("get-content ") !== -1 ||
        text.indexOf("powershell") !== -1 ||
        text.indexOf("pwsh") !== -1);
  }

  function shellCommandFromValue(value) {
    if (value == null) {
      return "";
    }
    if (typeof value === "string") {
      var text = trim(value);
      if (!text.length) {
        return "";
      }
      if (looksLikeShellCommand(text)) {
        return text;
      }
      if ((text.charAt(0) === "{" && text.charAt(text.length - 1) === "}") ||
          (text.charAt(0) === "[" && text.charAt(text.length - 1) === "]")) {
        try {
          return shellCommandFromValue(JSON.parse(text));
        } catch (_ignoreShellJson) {}
      }
      return "";
    }
    if (typeof value !== "object") {
      return "";
    }
    var candidates = [
      value.cmd,
      value.command,
      value.shellCommand,
      value.script,
      value.input,
      value.title,
      value.name,
      value.arguments,
      value.detail,
      value.text
    ];
    if (Array.isArray && Array.isArray(value)) {
      candidates = value;
    }
    for (var i = 0; i < candidates.length; i++) {
      var command = shellCommandFromValue(candidates[i]);
      if (command.length) {
        return command;
      }
    }
    return "";
  }

  function toolShellCommandText(event, data, rawTitle) {
    data = data || {};
    var item = data.item || {};
    var candidates = [
      rawTitle,
      data.command,
      data.cmd,
      data.arguments,
      data.detail,
      data.title,
      data.name,
      event && event.title,
      item.command,
      item.cmd,
      item.arguments,
      item.title,
      item.name,
      item.content,
      item.result,
      item.output
    ];
    for (var i = 0; i < candidates.length; i++) {
      var command = shellCommandFromValue(candidates[i]);
      if (command.length) {
        return command;
      }
    }
    return "";
  }

  function cleanEventText(value) {
    return compactLine(value);
  }

  function eventKeyForText(kind, text) {
    return String(kind || "event") + ":" + trim(text).substring(0, 180);
  }

  function isOpaqueCallId(value) {
    return /^call_[A-Za-z0-9_-]+$/.test(trim(value));
  }

  function toolCallId(data) {
    return trim(data && (data.callId || data.toolCallId || data.tool_call_id || data.id));
  }

  function toolNameFromData(data) {
    data = data || {};
    var invocation = data.invocation || {};
    var item = data.item || {};
    var name = trim(data.toolName || data.tool || invocation.tool || invocation.name || item.tool || item.name || data.name);
    var server = trim(data.server || invocation.server || item.server);
    if (server.length && name.length && name.indexOf(server + ".") !== 0) {
      return server + "." + name;
    }
    if (name.length) {
      return name;
    }
    return trim(data.title);
  }

  function normalizedToolTitle(state, data, title) {
    title = trim(title);
    var shellCommand = toolShellCommandText(null, data, title);
    if (shellCommand.length) {
      return shellCommandTitle(state, shellCommand);
    }
    var callId = toolCallId(data);
    if (callId.length && state && state.toolCalls && state.toolCalls[callId] && state.toolCalls[callId].title) {
      if (!title.length || isOpaqueCallId(title)) {
        title = state.toolCalls[callId].title;
      }
    }
    var namedTool = toolNameFromData(data);
    if ((!title.length || isOpaqueCallId(title)) && namedTool.length && !isOpaqueCallId(namedTool)) {
      title = namedTool;
    }
    if (!title.length || isOpaqueCallId(title)) {
      title = normalizeProvider(state && state.provider) === "codex" ? "Outil Codex" : (normalizeProvider(state && state.provider) === "claude" ? "Outil Claude" : "Outil");
    }
    return title;
  }

  function rememberToolCall(state, data, title) {
    var callId = toolCallId(data);
    if (!state || !callId.length) {
      return;
    }
    if (!state.toolCalls) {
      state.toolCalls = {};
    }
    if (!state.toolCalls[callId]) {
      state.toolCalls[callId] = {};
    }
    if (title && !isOpaqueCallId(title)) {
      state.toolCalls[callId].title = title;
    }
    var toolName = toolNameFromData(data);
    if (toolName.length && !isOpaqueCallId(toolName)) {
      state.toolCalls[callId].toolName = toolName;
    }
    // its start gives the arguments, its end often only the status: a call that writes in No Code is known from the start
    if (namesNoCodeWriteTool(toolName) || namesNoCodeWriteTool(title) || namesNoCodeWriteTool(toolInputText(data))) {
      state.toolCalls[callId].nocodeWrite = true;
    }
  }

  function isSuccessfulToolStatus(status) {
    status = trim(status).toLowerCase();
    return status === "completed" || status === "complete" || status === "success" || status === "succeeded";
  }

  // nocode-app-create saves a whole application (Baserow tables and the form): its answer carries the saved form too.
  function isNoCodeFormMutationTool(value) {
    var normalized = trim(value).toLowerCase().replace(/[^a-z0-9]+/g, "_");
    return /(?:^|_)nocode_(?:form_(?:create|edit|update|get)|app_create)$/.test(normalized);
  }
  // A No Code tool that writes: a form or an app, its publication, its Baserow tables or rows, a workflow, a report.
  // Named as the tool, or in the code of a run_typescript call (Vibe 3.2 reaches the MCP tools only from there).
  var NOCODE_WRITE_TOOL = /(?:^|[^a-z0-9])nocode[_-](?:form[_-](?:create|edit|update|publish|version[_-]create|generate)|app[_-]create|baserow[_-](?:schema[_-]apply|rows[_-](?:create|update|upsert|delete|import))|workflow[_-](?:create|update|publish|form[_-]create)|report[_-]create)(?![a-z0-9_-])/i;
  function namesNoCodeWriteTool(value) {
    return value != null && NOCODE_WRITE_TOOL.test(String(value));
  }
  // The whole arguments of a call (toolInputPreview cuts them at 1,500 characters, a run_typescript code is longer).
  function toolInputText(data) {
    var candidates = [
      data && data.update && (data.update.rawInput || data.update.raw_input),
      data && (data.rawInput || data.raw_input),
      data && data.item && data.item.arguments,
      data && data.arguments,
      data && data.input
    ];
    var text = "";
    for (var i = 0; i < candidates.length; i++) {
      var value = candidates[i];
      if (value == null || value === "") { continue; }
      try { text += " " + (typeof value === "string" ? value : JSON.stringify(value)); } catch (_ignoreInputText) { text += " " + String(value); }
    }
    return text;
  }

  function noCodeFormToolResult(value, depth) {
    if (depth > 10 || value == null) { return null; }
    if (typeof value === "string") {
      try { return noCodeFormToolResult(JSON.parse(value), depth + 1); } catch (_notJson) { return null; }
    }
    if (typeof value !== "object" || value.isError === true || value.Err || value.error) { return null; }
    if (value.status === "ok" && (value.saved === true || value.fetched === true) && value.form && value.form._id) { return value; }
    // ACP runtimes (Vibe) carry the MCP tool result in rawOutput/content of the
    // raw session update instead of a bridge-normalized result field. Vibe also
    // renames structuredContent to structured in its MCPToolResult envelope
    // ({ok, server, tool, text, structured}), so both spellings are read here:
    // without structured, no no-code tool call under Vibe is ever detected as a
    // form mutation and the No Code Studio never focuses the form.
    var nested = Array.isArray(value) ? value : [value.Ok, value.structuredContent, value.structured, value.result, value.rawOutput, value.raw_output, value.content, value.output, value.text, value.update];
    for (var i = 0; i < nested.length; i++) {
      var found = noCodeFormToolResult(nested[i], depth + 1);
      if (found) { return found; }
    }
    return null;
  }

  // The agent's offers at the end of a turn ("Prochaines étapes", 10/12). The MCP tool next-steps (lib_ConvertigoMCP
  // js/next_steps.js) answers the 1 to 3 steps {label, prompt, kind, target} it kept; the page shows them as chips under
  // the answer of the turn (AIData.nextSteps, and the run's history for a reopened conversation). Read from the events of
  // the call, whatever the runtime:
  // - Vibe: the ACP update carries the whole arguments (rawInput) and the answer (rawOutput, content);
  // - Codex: the item of the call carries its arguments and its result;
  // - Claude Code: the answer only, as text cut at 1,800 characters (its arguments keep no array): the steps written whole
  //   before the cut are kept.
  // The answer the MCP cleaned comes first; the arguments, cleaned here by the same rules, stand in when none is read. A
  // failed call shows nothing, a later call of the turn replaces an earlier one, and a message drops them.
  var NEXT_STEPS_MAX = 3;
  var NEXT_STEP_LABEL_MAX = 60;
  var NEXT_STEP_PROMPT_MAX = 350;
  var NEXT_STEP_TARGET_MAX = 40;
  var NEXT_STEP_UI_TARGETS = ["share", "qr", "templates", "preview"];

  // next-steps as each runtime names it: mcp_Convertigo.next_steps, Convertigo_next-steps, mcp__convertigo__next-steps...
  function isNextStepsTool(value) {
    return /(?:^|_)next_steps$/.test(trim(value).toLowerCase().replace(/[^a-z0-9]+/g, "_"));
  }

  function nextStepText(value, multiline, max) {
    var source = String(value == null ? "" : value).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ");
    var text = multiline
      ? source.split("\n").map(function (line) { return line.replace(/\s+/g, " ").trim(); }).join("\n").replace(/\n{3,}/g, "\n\n").trim()
      : source.replace(/\s+/g, " ").trim();
    if (text.length <= max) {
      return text;
    }
    var head = text.substring(0, max - 1);
    var space = head.lastIndexOf(" ");
    if (space > max * 0.8) {
      head = head.substring(0, space);
    }
    return head.replace(/[\s.,;:!?-]+$/, "") + "…";
  }

  function nextStepKey(value) {
    return nextStepText(value, false, 400).toLowerCase().replace(/[’']/g, "'").replace(/[.!?…]+$/, "");
  }

  function nextStepField(item, keys) {
    for (var i = 0; i < keys.length; i++) {
      var value = item[keys[i]];
      if (value != null && trim(value).length) {
        return value;
      }
    }
    return "";
  }

  // The steps the page shows, by the rules of the MCP tool: three at most, a label of one line, no duplicate label or
  // target, a ui-action only for a screen of No Code Studio the panel knows.
  function normalizeNextSteps(value) {
    var list = value && typeof value === "object" && !Array.isArray(value) && value.steps != null ? value.steps : value;
    list = Array.isArray(list) ? list : (list && typeof list === "object" ? [list] : []);
    var steps = [];
    var labels = {};
    var targets = {};
    for (var i = 0; i < list.length && steps.length < NEXT_STEPS_MAX; i++) {
      var item = list[i];
      if (typeof item === "string") {
        item = { label: item, prompt: item };
      }
      if (!item || typeof item !== "object") {
        continue;
      }
      var label = nextStepText(nextStepField(item, ["label", "title", "text", "name"]), false, NEXT_STEP_LABEL_MAX);
      var prompt = nextStepText(nextStepField(item, ["prompt", "message", "request", "question", "body"]), true, NEXT_STEP_PROMPT_MAX);
      var kind = trim(nextStepField(item, ["kind", "type"])).toLowerCase().replace(/[\s_]+/g, "-");
      var target = nextStepText(nextStepField(item, ["target", "on", "screen", "subject"]), false, NEXT_STEP_TARGET_MAX);
      if (!label.length && !prompt.length) {
        continue;
      }
      label = label.length ? label : nextStepText(prompt, false, NEXT_STEP_LABEL_MAX);
      prompt = prompt.length ? prompt : label;
      kind = kind === "uiaction" || kind === "ui" || kind === "action" ? "ui-action" : kind;
      if (kind === "ui-action") {
        target = target.toLowerCase();
        if (NEXT_STEP_UI_TARGETS.indexOf(target) === -1) {
          continue;
        }
      } else {
        kind = "prompt";
      }
      var labelKey = nextStepKey(label);
      var targetKey = nextStepKey(target);
      if (labels[labelKey] || (targetKey.length && targets[targetKey])) {
        continue;
      }
      labels[labelKey] = true;
      if (targetKey.length) {
        targets[targetKey] = true;
      }
      var step = { label: label, prompt: prompt, kind: kind };
      if (target.length) {
        step.target = target;
      }
      steps.push(step);
    }
    return steps;
  }

  // The arguments of the call: Vibe's rawInput, the arguments of a Codex item (a JSON text or an object).
  function nextStepsArguments(data) {
    var candidates = [
      data && data.update && (data.update.rawInput || data.update.raw_input),
      data && (data.rawInput || data.raw_input),
      data && data.item && data.item.arguments,
      data && data.arguments,
      data && data.input
    ];
    for (var i = 0; i < candidates.length; i++) {
      var value = candidates[i];
      if (typeof value === "string") {
        try {
          value = JSON.parse(value);
        } catch (_notJsonArguments) {
          value = null;
        }
      }
      if (value && typeof value === "object" && (Array.isArray(value) || value.steps != null)) {
        return value;
      }
    }
    return null;
  }

  // The end of the JSON object that starts at start ('{'), or -1 when the text stops first.
  function jsonObjectEnd(text, start) {
    var depth = 0;
    var inString = false;
    for (var i = start; i < text.length; i++) {
      var c = text.charAt(i);
      if (inString) {
        if (c === "\\") {
          i++;
        } else if (c === "\"") {
          inString = false;
        }
      } else if (c === "\"") {
        inString = true;
      } else if (c === "{") {
        depth++;
      } else if (c === "}") {
        depth--;
        if (depth === 0) {
          return i;
        }
      }
    }
    return -1;
  }

  // An answer cut before its end (a Claude Code tool result is cut at 1,800 characters): the steps written whole.
  function nextStepsOfCutAnswer(text) {
    var at = text.indexOf("\"steps\"");
    var open = at < 0 ? -1 : text.indexOf("[", at);
    if (open < 0 || !/^\{\s*"status"\s*:\s*"ok"/.test(text)) {
      return null;
    }
    var steps = [];
    var i = open + 1;
    while (i < text.length) {
      while (i < text.length && text.charAt(i) !== "{" && text.charAt(i) !== "]") {
        i++;
      }
      if (i >= text.length || text.charAt(i) === "]") {
        break;
      }
      var end = jsonObjectEnd(text, i);
      if (end < 0) {
        break;
      }
      try {
        steps.push(JSON.parse(text.substring(i, end + 1)));
      } catch (_badStep) {
        break;
      }
      i = end + 1;
    }
    return steps.length ? { status: "ok", steps: steps } : null;
  }

  // The answer of next-steps in an event ({status: ok, steps} or {status: error, error: {code: no_steps}}), wherever the
  // runtime puts it, or null.
  function nextStepsAnswer(value, depth) {
    if (depth > 8 || value == null) {
      return null;
    }
    if (typeof value === "string") {
      var text = trim(value);
      if (text.charAt(0) !== "{" && text.charAt(0) !== "[") {
        return null;
      }
      try {
        return nextStepsAnswer(JSON.parse(text), depth + 1);
      } catch (_cutAnswer) {
        return nextStepsOfCutAnswer(text);
      }
    }
    if (typeof value !== "object") {
      return null;
    }
    if (!Array.isArray(value) && (value.status === "ok" || value.status === "error") &&
        (Array.isArray(value.steps) || (value.error && value.error.code === "no_steps"))) {
      return { status: value.status, steps: Array.isArray(value.steps) ? value.steps : [] };
    }
    var nested = Array.isArray(value) ? value : [value.structuredContent, value.structured_content, value.structured, value.result,
      value.Ok, value.rawOutput, value.raw_output, value.content, value.output, value.text];
    for (var i = 0; i < nested.length; i++) {
      var found = nextStepsAnswer(nested[i], depth + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }

  function rememberNextSteps(state, event, data, type, preview) {
    if (!state || !data || (type !== "tool/start" && type !== "tool/update")) {
      return;
    }
    var callId = toolCallId(data);
    var remembered = callId.length && state.toolCalls && state.toolCalls[callId] ? state.toolCalls[callId] : {};
    var names = [toolNameFromData(data), eventToolTitle(event, data), remembered.toolName, remembered.title];
    var matched = false;
    for (var i = 0; i < names.length && !matched; i++) {
      matched = isNextStepsTool(names[i]);
    }
    if (!matched) {
      return;
    }
    var status = trim(eventToolStatus(data)).toLowerCase();
    var pending = state.nextStepsPending && state.nextStepsPending.callId === callId ? state.nextStepsPending : null;
    if (!isSuccessfulToolStatus(status)) {
      if (/^(failed|error|cancelled|canceled|rejected)$/.test(status)) {
        state.nextStepsPending = null;
        return;
      }
      var given = nextStepsArguments(data);
      if (given) {
        state.nextStepsPending = { callId: callId, steps: normalizeNextSteps(given) };
      }
      return;
    }
    var answer = nextStepsAnswer(data.result, 0) || nextStepsAnswer(data.item && data.item.result, 0) ||
      nextStepsAnswer(data.update, 0) || nextStepsAnswer(data.detail, 0) || nextStepsAnswer(preview, 0);
    var steps = [];
    if (answer) {
      steps = answer.status === "ok" ? normalizeNextSteps(answer.steps) : [];
    } else {
      var args = nextStepsArguments(data);
      steps = args ? normalizeNextSteps(args) : (pending ? pending.steps : []);
    }
    state.nextStepsPending = null;
    if (!steps.length) {
      return;
    }
    state.nextSteps = { runid: String(state.runid || ""), steps: steps };
    appendRunDetail(state, { kind: "nextSteps", steps: steps });
  }

  // The steps of the run the state holds now, for the page: null for another run or none.
  function turnNextSteps(state) {
    var next = state && state.nextSteps;
    if (!next || String(next.runid || "") !== String(state.runid || "") || !next.steps || !next.steps.length) {
      return null;
    }
    return next.steps.slice(0);
  }

  // Tigo No Code in project-manager mode (js/nocode_project.js): the four project tools of the Convertigo MCP
  // (nocode-requests-update, nocode-decision-ask, nocode-validation-ask, nocode-publish-ask) and the publication
  // (nocode-form-publish), read from the events of the turn like next-steps, the answer first. Each successful call is
  // applied once to the list the user keeps for the open application, and the calls of the turn go to the page (the go
  // card shows the accounts that the list never keeps).
  function projectModule() {
    if (typeof C8O.nocodeProject === "undefined" || typeof C8O.nocodeProject.applyCall !== "function") {
      include("js/nocode_project.js");
    }
    return C8O.nocodeProject;
  }

  // The answer of a tool in an event ({status: ok, error or refused, ...}), wherever the runtime puts it, or null. An answer cut
  // at 1,800 characters (Claude Code) is read up to its "next", which the MCP writes last.
  function projectAnswer(value, depth) {
    if (depth > 8 || value == null) {
      return null;
    }
    if (typeof value === "string") {
      var text = trim(value);
      if (text.charAt(0) !== "{" && text.charAt(0) !== "[") {
        return null;
      }
      try {
        return projectAnswer(JSON.parse(text), depth + 1);
      } catch (_cutAnswer) {
        var next = text.lastIndexOf(",\"next\"");
        if (next > 0) {
          try {
            return projectAnswer(JSON.parse(text.substring(0, next) + "}"), depth + 1);
          } catch (_stillCut) {}
        }
        return null;
      }
    }
    if (typeof value !== "object") {
      return null;
    }
    if (!Array.isArray(value) && (value.status === "ok" || value.status === "error" || value.status === "refused")) {
      return value;
    }
    var nested = Array.isArray(value) ? value : [value.structuredContent, value.structured_content, value.structured, value.result,
      value.Ok, value.rawOutput, value.raw_output, value.content, value.output, value.text];
    for (var i = 0; i < nested.length; i++) {
      var found = projectAnswer(nested[i], depth + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }

  // the application the turn works on: the one open when the message was sent
  function projectFormId(state) {
    var sent = state && state.hostFormContext ? trim(state.hostFormContext.formId) : "";
    var saved = savedNoCodeContext(state);
    var id = sent.length ? sent : (saved ? trim(saved.formId) : "");
    return /^[0-9]{1,20}$/.test(id) ? id : "";
  }

  function rememberProjectCalls(state, event, data, type, preview) {
    if (!state || !data || (type !== "tool/start" && type !== "tool/update") || normalizeSkillProfile(state) !== "nocode" || isLocalStudio()) {
      return;
    }
    var callId = toolCallId(data);
    var remembered = callId.length && state.toolCalls && state.toolCalls[callId] ? state.toolCalls[callId] : {};
    var names = [toolNameFromData(data), eventToolTitle(event, data), remembered.toolName, remembered.title];
    var pm = projectModule();
    var tool = "";
    for (var i = 0; i < names.length && !tool.length; i++) {
      if (pm.toolKind(names[i]).length) {
        tool = trim(names[i]);
      }
    }
    if (!tool.length || !callId.length) {
      return;
    }
    var kind = pm.toolKind(tool);
    var succeeded = isSuccessfulToolStatus(trim(eventToolStatus(data)).toLowerCase());
    if (!succeeded && kind !== "published") {
      return;
    }
    var answer = projectAnswer(data.result, 0) || projectAnswer(data.item && data.item.result, 0) || projectAnswer(data.update, 0) ||
      projectAnswer(data.detail, 0) || projectAnswer(preview, 0);
    // A publication refused (the lock of the go: go_required, access_moved...) is read too: its go card must not stay at
    // "Go given", and the card it answers with is posted at once. The runtime marks such a call failed, its answer
    // carrying an error (Vibe, bench pmgo 11/12): only a refusal is read from a failed call.
    var refused = kind === "published" && answer ? pm.publishRefusal(answer) : null;
    if (!answer || (succeeded ? answer.status !== "ok" && !refused : !refused)) {
      return;
    }
    var runid = String(state.runid || "");
    var turn = state.projectCalls && state.projectCalls.runid === runid ? state.projectCalls : { runid: runid, calls: [] };
    for (var c = 0; c < turn.calls.length; c++) {
      if (turn.calls[c].callId === callId) {
        return;
      }
    }
    turn.calls = turn.calls.concat([{ kind: kind, callId: callId, answer: answer }]).slice(-8);
    state.projectCalls = turn;
    var formId = projectFormId(state);
    if (!formId.length) {
      // No application yet: a turn that creates one starts on the list of applications. Its calls wait in the turn for
      // the application it creates (noteNoCodeCreation), the first requests of its list (test-nocode 12/12).
      turn.pending = (Array.isArray(turn.pending) ? turn.pending : []).concat([{ tool: tool, callId: callId, answer: answer }]).slice(-8);
      return;
    }
    applyProjectCalls(state, formId, [{ tool: tool, callId: callId, answer: answer }]);
  }

  // The calls of this turn that waited for an application, then calls, applied in their order to the list of formId,
  // under its lock. Answers how many request notes were applied (-1 when the list could not be saved).
  function applyProjectCalls(state, formId, calls) {
    var runid = String(state.runid || "");
    var turn = state.projectCalls && String(state.projectCalls.runid || "") === runid ? state.projectCalls : null;
    var all = (turn && Array.isArray(turn.pending) ? turn.pending : []).concat(calls || []);
    if (turn) {
      turn.pending = [];
    }
    if (!all.length) {
      return 0;
    }
    var pm = projectModule();
    var noted = 0;
    try {
      var host = C8O.assistantAgentBridge.noCodeProjectHost();
      var dropPass = false;
      pm.engine(host).update(formId, function (project) {
        all.forEach(function (call) {
          var applied = pm.applyCall(project, { tool: call.tool, callId: call.callId, runId: runid, conversationId: trim(state.threadid), answer: call.answer });
          // a new go card takes away the pass of an earlier go (contract 3.7)
          if (applied && applied.applied && (applied.kind === "publish" || trim(applied.card).length)) {
            dropPass = true;
          }
          if (applied && applied.applied && applied.kind === "requests") {
            noted++;
          }
        });
      });
      if (dropPass) {
        host.dropPublishPass(formId);
      }
    } catch (listNotSaved) {
      try { log.warn("(lib_ConvertigoAssistant) the list of requests was not saved: " + listNotSaved); } catch (_noLog) {}
      return -1;
    }
    return noted;
  }

  // A turn (or Flash) created the application formId from the user's message: the requests the agent noted before it
  // existed join its list; without any, the panel notes the user's message as the first request, done. Once per
  // application (its list says it is settled), never in the Studio.
  function noteNoCodeCreation(state, formId, message, at) {
    var id = trim(formId);
    if (!state || !/^[0-9]{1,20}$/.test(id) || isLocalStudio() || normalizeSkillProfile(state) !== "nocode") {
      return;
    }
    var noted = applyProjectCalls(state, id, []);
    if (noted < 0) {
      return;
    }
    try {
      var pm = projectModule();
      pm.engine(C8O.assistantAgentBridge.noCodeProjectHost()).update(id, function (project) {
        var notedHere = noted > 0 || project.requests.some(function (r) { return r.conversationId === trim(state.threadid) && r.status !== "dropped"; });
        if (notedHere) {
          pm.settleCreation(project, "agent");
        } else {
          pm.noteCreation(project, { text: message, conversationId: trim(state.threadid), at: at });
        }
      });
    } catch (creationNotSaved) {
      try { log.warn("(lib_ConvertigoAssistant) the request that created the application was not saved: " + creationNotSaved); } catch (_noLog) {}
    }
  }

  // An application made before its list noted its creation (until 12/12): the message of this user that made it, read
  // once from their own No Code conversations, {text, conversationId, at}, or null when none says it for sure. Only two
  // proofs count: a Flash conversation whose record names the application, or a run with a completed nocode-form-create
  // or nocode-app-create call whose saved detail holds the id of the application; the message is then the user's message
  // of that run in the transcript. The earliest proof wins. Bounded: CREATION_SCAN_CONVERSATIONS conversations of the
  // application, CREATION_SCAN_RUNS runs of each, read from their oldest.
  var CREATION_SCAN_CONVERSATIONS = 200;
  var CREATION_SCAN_RUNS = 40;

  function transcriptEntries(dir) {
    var file = conversationTranscriptFile(dir);
    if (!file.isFile()) {
      return [];
    }
    var entries = [];
    readTextFile(file).split(/\r?\n/).forEach(function (text) {
      if (trim(text).length) {
        try { entries.push(JSON.parse(text)); } catch (_brokenLine) {}
      }
    });
    return entries;
  }

  function runCreatedForm(file, formId) {
    var lines = readTextFile(file).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      // the saved detail of a call writes the id as text, escaped or not
      if (lines[i].indexOf(formId) < 0) {
        continue;
      }
      try {
        var event = JSON.parse(lines[i]);
        if (event && event.type === "tool" && isSuccessfulToolStatus(event.status) &&
          (isNoCodeCreationTool(event.toolName) || isNoCodeCreationTool(event.title)) &&
          new RegExp("(^|[^0-9])" + formId + "([^0-9]|$)").test(String(event.detail || "") + " " + JSON.stringify(event.view || ""))) {
          return true;
        }
      } catch (_brokenEvent) {}
    }
    return false;
  }

  function noCodeCreationFromHistory(userKey, formId) {
    var id = trim(formId);
    if (!trim(userKey).length || !/^[0-9]{1,20}$/.test(id)) {
      return null;
    }
    var candidates = [];
    var providers = agentsDirectory(resolveWorkspaceRoot({})).listFiles();
    for (var p = 0; providers !== null && p < providers.length; p++) {
      var root = new File(new File(new File(providers[p], "users"), safePathPart(userKey)), "conversations");
      var dirs = root.isDirectory() ? root.listFiles() : null;
      for (var d = 0; dirs !== null && d < dirs.length; d++) {
        var record = dirs[d].isDirectory() ? readJsonFile(conversationRecordFile(dirs[d])) : null;
        if (!record || normalizeSkillProfile(record) !== "nocode") {
          continue;
        }
        var flash = record.flash && trim(record.flash.formId) === id;
        var context = savedNoCodeContext(record);
        if (flash || (context && trim(context.formId) === id)) {
          candidates.push({ dir: dirs[d], record: record, flash: flash });
        }
      }
    }
    candidates.sort(function (a, b) { return Number(a.record.createdAt || 0) - Number(b.record.createdAt || 0); });
    var best = null;
    candidates.slice(0, CREATION_SCAN_CONVERSATIONS).forEach(function (candidate) {
      var entries = transcriptEntries(candidate.dir);
      var userEntry = null;
      if (candidate.flash) {
        userEntry = entries.filter(function (e) { return e && e.role === "user" && e.source === "flash"; })[0] || null;
      } else {
        var runs = new File(candidate.dir, "runs").listFiles();
        var files = [];
        for (var r = 0; runs !== null && r < runs.length; r++) {
          if (/^[A-Za-z0-9._-]{1,120}\.ndjson$/.test(String(runs[r].getName()))) {
            files.push(runs[r]);
          }
        }
        // a run id starts with its time
        files.sort(function (a, b) { return parseInt(String(a.getName()), 10) - parseInt(String(b.getName()), 10); });
        for (var f = 0; f < files.length && f < CREATION_SCAN_RUNS && !userEntry; f++) {
          if (runCreatedForm(files[f], id)) {
            var runid = String(files[f].getName()).replace(/\.ndjson$/, "");
            userEntry = entries.filter(function (e) { return e && e.role === "user" && String(e.runid || "") === runid; })[0] || null;
          }
        }
      }
      if (userEntry && trim(userEntry.content).length && (!best || Number(userEntry.time || 0) < best.at)) {
        best = { text: trim(userEntry.content), at: Number(userEntry.time || 0) || undefined,
          conversationId: trim(candidate.record.conversationId || candidate.record.threadid || candidate.dir.getName()) };
      }
    });
    return best;
  }

  // The project calls of the run the state holds now, for the page: null for another run or none.
  function turnProjectCalls(state) {
    var turn = state && state.projectCalls;
    if (!turn || String(turn.runid || "") !== String(state.runid || "") || !turn.calls || !turn.calls.length) {
      return null;
    }
    return turn.calls.slice(0);
  }

  // This panel shows the cards of the project-manager mode: declared to the Convertigo MCP in the server store
  // (lib_ConvertigoAssistant.panelFeatures, which its four project tools read) under the user and the conversation, at
  // the opening of the No Code panel and at each message. An older panel never writes it: the tools then answer
  // panel_unsupported and the agent asks in its text. In memory only, replaced at each write.
  var PANEL_FEATURES_KEY = "lib_ConvertigoAssistant.panelFeatures";

  function declareNoCodeProjectMode(options, conversationId) {
    try {
      if (isLocalStudio() || normalizeSkillProfile(options) !== "nocode") {
        return;
      }
      var user = trim(callerUserId(""));
      var storage = sharedStorage();
      if (!user.length || storage === null || !storage.get) {
        return;
      }
      var store = storage.get(PANEL_FEATURES_KEY);
      if (store === null || typeof store === "undefined" || typeof store.put !== "function") {
        store = new java.util.concurrent.ConcurrentHashMap();
        if (storage.set) {
          storage.set(PANEL_FEATURES_KEY, store);
        } else {
          storage.put(PANEL_FEATURES_KEY, store);
        }
      }
      var value = JSON.stringify({ features: ["pm"], at: Number(java.lang.System.currentTimeMillis()) });
      store.put("user:" + normalizeUserKey(user), value);
      var id = trim(conversationId);
      if (/^[A-Za-z0-9._-]{1,128}$/.test(id)) {
        store.put("conversation:" + id, value);
      }
    } catch (_notDeclared) {}
  }

  // The lines of the list of requests of the user for the open application, its open cards and what this message
  // answers: 2,000 characters at most, never the text of an attachment, only its name. A click leaves its line in the
  // list with the id of its card. A send reads the lines once and keeps them on its options for each build of its
  // prompt (the outline is added after the first build: bench 11/12); they leave the list only once the Bridge accepted
  // that send (confirmNoCodeProjectLines), so a send that fails leaves them for the next one.
  function noCodeProjectContext(formId, options) {
    var id = trim(formId);
    if (isLocalStudio() || !/^[0-9]{1,20}$/.test(id)) {
      return "";
    }
    try {
      var pm = projectModule();
      var project = pm.engine(C8O.assistantAgentBridge.noCodeProjectHost()).read(id);
      if (options && !Array.isArray(options.projectMessageLines)) {
        var waiting = pm.pendingLines(project);
        options.projectMessageLines = waiting.lines;
        options.projectMessageCards = waiting.cards;
        options.projectFormId = id;
      }
      return pm.contextLines(project, options && Array.isArray(options.projectMessageLines) ? options.projectMessageLines : []) || "";
    } catch (_noList) {
      // The list cannot be read: the mode is still on, and its line says so.
      try {
        return trim(projectModule().MODE_LINE);
      } catch (_noModule) {
        return "";
      }
    }
  }

  // The Bridge accepted the send: the lines it carried leave the list.
  function confirmNoCodeProjectLines(options) {
    var cards = options && Array.isArray(options.projectMessageCards) ? options.projectMessageCards : [];
    if (!cards.length || !trim(options.projectFormId).length) {
      return;
    }
    try {
      var pm = projectModule();
      pm.engine(C8O.assistantAgentBridge.noCodeProjectHost()).update(trim(options.projectFormId), function (project) {
        pm.confirmDelivered(project, cards, options.projectMessageLines);
      });
      options.projectMessageCards = [];
    } catch (linesKept) {
      try { log.warn("(lib_ConvertigoAssistant) the lines of the list stay for the next message: " + linesKept); } catch (_noLog) {}
    }
  }

  // A turn that wrote in No Code (state.nocodeWrites, for its run only): at its end the panel reads the open app again,
  // its publication and its tables, for the suggestions of its state. It counts the writes the form detection below
  // misses: a run_typescript call, an answer without the form, a Baserow table, a publication.
  function markNoCodeTurnWrite(state, event, data, type) {
    if (!state || type !== "tool/update" || !isSuccessfulToolStatus(eventToolStatus(data))) {
      return;
    }
    var callId = toolCallId(data);
    var remembered = callId.length && state.toolCalls && state.toolCalls[callId] ? state.toolCalls[callId] : {};
    if (remembered.nocodeWrite !== true && !namesNoCodeWriteTool(toolNameFromData(data)) &&
      !namesNoCodeWriteTool(eventToolTitle(event, data)) && !namesNoCodeWriteTool(toolInputText(data))) {
      return;
    }
    var runid = String(state.runid || "");
    var previous = state.nocodeWrites && String(state.nocodeWrites.runid || "") === runid ? Number(state.nocodeWrites.count) || 0 : 0;
    state.nocodeWrites = { runid: runid, count: previous + 1, at: now() };
  }

  // The No Code writes of the run the state holds now, for the page: null for another run or none.
  function turnNoCodeWrites(state) {
    var writes = state && state.nocodeWrites;
    if (!writes || String(writes.runid || "") !== String(state.runid || "")) {
      return null;
    }
    return { count: writes.count, at: writes.at };
  }

  function markSuccessfulNoCodeFormMutation(state, event, data, type) {
    if (!state || type !== "tool/update" || !isSuccessfulToolStatus(eventToolStatus(data))) {
      return;
    }
    var rawTitle = eventToolTitle(event, data);
    var title = normalizedToolTitle(state, data, rawTitle);
    var toolName = toolNameFromData(data);
    var callId = toolCallId(data);
    var remembered = callId.length && state.toolCalls && state.toolCalls[callId] ? state.toolCalls[callId] : {};
    var candidates = [
      toolName,
      title,
      remembered.toolName,
      remembered.title
    ];
    var matchedTool = "";
    for (var i = 0; i < candidates.length; i++) {
      if (isNoCodeFormMutationTool(candidates[i])) {
        matchedTool = trim(candidates[i]);
        break;
      }
    }
    if (!matchedTool.length) {
      return;
    }
    var result = noCodeFormToolResult(data.result || (data.item && data.item.result), 0) || noCodeFormToolResult(data.update, 0);
    if (!result) { return; }
    var form = result.form;
    var formId = trim(form._id);
    var isRead = result.fetched === true && result.saved !== true;
    if (isRead && state.formMutation && state.formMutation.formId === formId && state.formMutation.changed === true) { return; }
    var hostContext = state.hostFormContext || {};
    if (trim(hostContext.formId) !== formId) { hostContext = {}; }
    state.formMutation = {
      success: true,
      changed: !isRead,
      formId: formId,
      formName: trim(form.name),
      formRevision: trim(form._rev),
      pageId: trim(hostContext.pageId),
      pageName: trim(hostContext.pageName),
      elementId: trim(hostContext.elementId),
      elementName: trim(hostContext.elementName),
      elementType: trim(hostContext.elementType),
      parentElementId: trim(hostContext.parentElementId),
      selectionKind: trim(hostContext.selectionKind),
      toolName: matchedTool,
      callId: callId,
      completedAt: now()
    };
    state.nocodeContext = noCodeConversationContext(state.formMutation);
    // the application made goes to the editor whatever its list does
    try {
      if (!isRead && isNoCodeCreationTool(matchedTool)) {
        noteNoCodeCreation(state, formId, state.userQuestion || state.lastUserMessage);
      }
    } catch (_listNotNoted) {}
  }

  // nocode-form-create and nocode-app-create make a new application: the request of the user that made it is the first
  // of its list (noteNoCodeCreation).
  function isNoCodeCreationTool(value) {
    return /(?:^|_)nocode_(?:form|app)_create$/.test(trim(value).toLowerCase().replace(/[^a-z0-9]+/g, "_"));
  }

  // Vibe plan (from the agent's todo tool), usage and slash commands are kept in the state, so
  // the page can show the task list, the context gauge and the "/" menu.
  function rememberAgentPlan(state, data) {
    // Codex's plan-mode "plan" item comes as plan/update with its text and no entries: it is not a task list, and it
    // emptied the panel's plan. Only an update that carries entries (possibly none) replaces the plan.
    if (!data || !data.update || data.update.entries == null) {
      return;
    }
    var update = data.update;
    var entries = update.entries || [];
    var plan = [];
    for (var i = 0; i < entries.length && plan.length < 50; i++) {
      var entry = entries[i] || {};
      var content = trim(entry.content || entry.title || entry.text);
      if (!content.length) {
        continue;
      }
      var status = trim(entry.status).toLowerCase();
      if (status !== "completed" && status !== "in_progress") {
        status = "pending";
      }
      plan.push({
        content: content.length > 300 ? content.substring(0, 300) + "…" : content,
        status: status,
        priority: trim(entry.priority)
      });
    }
    state.plan = { entries: plan, runid: String(state.runid || ""), updatedAt: now() };
  }

  // One row per model of the session from the Bridge journal totals: the agent's models (cost valued from the journal),
  // the vision models of image-describe and the sub-agents, one row per profile and model with their runs (cost charged
  // by the gateway). Agent models first, then vision, then sub-agents.
  function agentUsageModels(journal, number) {
    var models = journal && journal.models && typeof journal.models === "object" ? journal.models : null;
    if (!models) {
      return [];
    }
    var rows = [];
    for (var key in models) {
      if (!Object.prototype.hasOwnProperty.call(models, key) || !models[key] || rows.length >= 12) {
        continue;
      }
      var row = models[key];
      var kind = row.kind === "vision" || row.kind === "subagent" ? row.kind : "agent";
      rows.push({
        model: trim(row.model) || trim(key).replace(/^vision:/, "").replace(/^subagent:[^|]*\|/, "") || "?",
        kind: kind,
        profile: kind === "subagent" ? trim(row.profile) : "",
        runs: kind === "subagent" ? number(row.runs) : null,
        calls: kind === "agent" ? null : number(row.calls),
        requests: number(row.requests),
        inputTokens: number(row.inputTokens) || 0,
        cachedTokens: number(row.cachedTokens) || 0,
        outputTokens: number(row.outputTokens) || 0,
        costAmount: number(row.costAmount),
        costSource: row.costSource === "gateway" || row.costSource === "journal" ? row.costSource : ""
      });
    }
    var order = { agent: 0, vision: 1, subagent: 2 };
    rows.sort(function (x, y) { return order[x.kind] - order[y.kind]; });
    return rows;
  }

  function agentUsageMetrics(metrics, number) {
    var tools = [];
    var list = metrics.tools && metrics.tools.length ? metrics.tools : [];
    for (var i = 0; i < list.length && tools.length < 8; i++) {
      var tool = list[i] || {};
      if (trim(tool.name).length) {
        tools.push({ name: trim(tool.name), calls: number(tool.calls) || 0, failures: number(tool.failures) || 0, durationMs: number(tool.durationMs) || 0 });
      }
    }
    var pair = function (value) {
      return value && typeof value === "object" ? { count: number(value.count) || 0, durationMs: number(value.durationMs) || 0 } : null;
    };
    return {
      activeMs: number(metrics.activeMs),
      wallMs: number(metrics.wallMs),
      requests: number(metrics.requests),
      toolCalls: number(metrics.toolCalls),
      toolFailures: number(metrics.toolFailures),
      tools: tools,
      sleeps: pair(metrics.sleeps),
      builderWaits: pair(metrics.builderWaits),
      compactions: number(metrics.compactions),
      turnCount: number(metrics.turnCount)
    };
  }

  function rememberAgentUsage(state, data) {
    var update = (data && data.update) || {};
    var meta = update._meta || update.field_meta || {};
    var number = function (value) {
      if (value === null || typeof value === "undefined" || value === "") {
        return null;
      }
      var parsed = Number(value);
      return isNaN(parsed) ? null : parsed;
    };
    // Vibe's unified harness reports cachedTokens 0 even when its cache serves most of the input: the Bridge reads the
    // real totals from the Vibe journal. Without them the value is unknown (null), never 0.
    var journal = (data && data.journalUsage) || null;
    // A local command of Claude Code (/context, /cost, /compact) calls no model and reports a usage of zero, which is not
    // the context of the conversation: keep the last measure.
    if (state.usage && isClaudeHarness(state.provider) && !number(update.used) && !number(meta.promptTokens) && !number(meta.completionTokens)) {
      return;
    }
    var metaCached = number(meta.cachedTokens);
    // The model that answered, when the agent names it (Claude Code on its default model): kept across updates.
    var agentModel = trim(meta.model) || (state.usage && trim(state.usage.agentModel)) || "";
    var journalCached = journal ? number(journal.cachedTokens) : null;
    state.usage = {
      used: number(update.used),
      size: number(update.size),
      threshold: number(data && data.autoCompactThreshold),
      window: number(data && data.contextWindow),
      // Vibe's own cost ignores the cache; the Bridge values the journal totals at the model prices.
      costAmount: journal && number(journal.costAmount) !== null ? number(journal.costAmount) : (update.cost ? number(update.cost.amount) : null),
      costCurrency: journal && number(journal.costAmount) !== null ? String(journal.costCurrency || "USD") : (update.cost && update.cost.currency ? String(update.cost.currency) : ""),
      costSource: journal && number(journal.costAmount) !== null ? "journal" : (update.cost ? "vibe" : ""),
      steps: number(meta.steps),
      promptTokens: number(meta.promptTokens),
      completionTokens: number(meta.completionTokens),
      cachedTokens: journalCached !== null ? journalCached : (metaCached ? metaCached : null),
      inputTokens: journal ? number(journal.inputTokens) : null,
      cacheRate: journal ? number(journal.cacheRate) : null,
      requests: journal ? number(journal.requests) : null,
      outputTokens: journal ? number(journal.outputTokens) : null,
      model: String(state.model || ""),
      agentModel: agentModel,
      models: agentUsageModels(journal, number),
      // Session measures computed by the Bridge from the Vibe journal (active time, requests, tools, waits...).
      metrics: journal && journal.metrics && typeof journal.metrics === "object" ? agentUsageMetrics(journal.metrics, number) : null,
      sessionTokens: journal && journal.sessionTokens ? { inputTokens: number(journal.sessionTokens.inputTokens), cachedTokens: number(journal.sessionTokens.cachedTokens), outputTokens: number(journal.sessionTokens.outputTokens) } : null,
      totalTokens: number(meta.totalTokens),
      tokensPerSecond: number(meta.tokensPerSecond),
      lastTurnDuration: number(meta.lastTurnDuration),
      lastTurnTotalTokens: number(meta.lastTurnTotalTokens),
      updatedAt: now()
    };
  }

  function rememberAgentCommands(state, data) {
    var update = (data && data.update) || {};
    var list = update.availableCommands || update.available_commands || [];
    var commands = [];
    for (var i = 0; i < list.length && commands.length < 40; i++) {
      var command = list[i] || {};
      var name = trim(command.name).replace(/^\//, "");
      if (!/^[A-Za-z0-9_-]+$/.test(name)) {
        continue;
      }
      commands.push({
        name: name,
        description: trim(command.description),
        hint: trim(command.input && (command.input.hint || command.input.placeholder))
      });
    }
    state.commands = commands;
    if (commands.length) {
      try {
        var file = knownCommandsFile(state);
        if (file !== null) {
          writeJsonFile(file, { provider: state.provider || "", updatedAt: now(), commands: commands });
        }
      } catch (_ignoreKnownCommands) {}
    }
  }

  // Vibe announces its commands when its process starts: a conversation that reuses a running process, or has not had a
  // turn yet, has none. The last list announced is kept per user and provider (agents/<provider>/users/<user>/), and
  // offered to the "/" menu when a conversation has none.
  // Vibe and Claude Code announce their commands as their session starts, often just before the prompt is accepted: a
  // run reads its events from the prompt's cursor, so that announcement was skipped and the "/" menu only had the
  // Assistant's own commands. Once per agent process, while no command is known, its first events are read for it.
  function readEarlyAgentCommands(state) {
    if (!state || !trim(state.handle).length || (state.commands && state.commands.length) ||
        state.commandsScannedHandle === state.handle || !(isVibeHarness(state.provider) || isClaudeHarness(state.provider))) {
      return;
    }
    state.commandsScannedHandle = state.handle;
    try {
      var early = bridgeCall(state, "agent_events", { handle: state.handle, cursor: "0", limit: "60", waitMs: "0" }, 15000);
      var list = (early && early.events) || [];
      for (var i = list.length - 1; i >= 0; i--) {
        if (list[i] && list[i].type === "commands/update") {
          rememberAgentCommands(state, list[i].data || {});
          return;
        }
      }
    } catch (_ignoreEarlyCommands) {}
  }

  function knownCommandsFile(state) {
    try {
      if (!state || !state.conversationFile) {
        return null;
      }
      var userDir = new File(String(state.conversationFile)).getParentFile().getParentFile().getParentFile();
      return userDir !== null ? new File(userDir, "agent-commands.json") : null;
    } catch (_ignoreKnownCommandsFile) {
      return null;
    }
  }

  function agentCommandsFor(state) {
    if (state && state.commands && state.commands.length) {
      return state.commands;
    }
    try {
      var file = knownCommandsFile(state);
      var known = file !== null && file.exists() ? readJsonFile(file) : null;
      return known && known.commands && known.commands.length ? known.commands : [];
    } catch (_ignoreKnownCommandsRead) {
      return [];
    }
  }

  // "/compact keep the demo accounts": a slash command of the agent harness (Vibe, Claude Code), sent as typed.
  function agentSlashCommandName(state, text) {
    var match = /^\/([A-Za-z0-9_-]+)(\s|$)/.exec(trim(text));
    var claude = !!state && isClaudeHarness(state.provider);
    if (!match || !state || (!claude && !isVibeHarness(state.provider))) {
      return "";
    }
    var name = match[1].toLowerCase();
    // Before the first read of a conversation, its harness has not announced its commands yet: the last list announced
    // for this user and provider, else the commands each harness always has.
    var known = agentCommandsFor(state);
    if (!known.length) {
      known = claude ? [{ name: "compact" }, { name: "context" }, { name: "cost" }] : [{ name: "compact" }, { name: "help" }, { name: "reload" }];
    }
    for (var i = 0; i < known.length; i++) {
      if (String(known[i].name).toLowerCase() === name) {
        return name;
      }
    }
    return "";
  }

  // The arguments of a tool call (the question of image-describe, a screenshot file name...), for its row in the work
  // log. Inline images (base64 or data URLs) are left out; the text is bounded.
  function toolInputPreview(data) {
    var candidates = [
      data && data.update && (data.update.rawInput || data.update.raw_input),
      data && (data.rawInput || data.raw_input),
      data && data.item && data.item.arguments,
      data && data.arguments,
      data && data.input
    ];
    for (var i = 0; i < candidates.length; i++) {
      var value = candidates[i];
      if (value == null || value === "") {
        continue;
      }
      if (typeof value === "string") {
        try {
          value = JSON.parse(value);
        } catch (_notJsonInput) {}
      }
      var text = "";
      try {
        text = JSON.stringify(value, function (key, item) {
          return typeof item === "string" && (/^(base64|data|image|content)$/i.test(key) && item.length > 200 || /^data:[^;]+;base64,/.test(item)) ? "[…]" : item;
        });
      } catch (_ignoreInputStringify) {
        text = String(value);
      }
      text = trim(text);
      if (!text.length || text === "{}" || text === "null") {
        continue;
      }
      return text.length > 1500 ? text.substring(0, 1497) + "..." : text;
    }
    return "";
  }

  // Every progress event of a run is also appended to runs/<runid>.ndjson next to the conversation, since the live state
  // keeps only its last 80 events: a reopened conversation shows each past turn with its steps and tool calls, not only
  // its final answer. A line per update; the last line of a key wins when the file is read.
  var RUN_DETAIL_MAX_EVENTS = 2000;
  var RUN_DETAIL_MAX_DETAIL = 4000;
  // The model's reasoning kept per step: a block of up to 8,000 characters whole, a longer one as its start and end.
  var REASONING_KEEP_HEAD = 3000;
  var REASONING_KEEP_TAIL = 5000;
  // A longer block is also written whole beside the run's history (runs/<runid>.reasoning/<id>.txt, at most 400,000
  // characters), for the "show all" of the work log (AgentReasoningText). Written by pieces of 4,000 characters.
  var REASONING_FULL_MAX = 400000;
  var REASONING_FULL_FLUSH = 4000;
  // The live reasoning handed to the page: the last lines of the block streaming now, for the thinking bubble.
  var REASONING_LIVE_CHARS = 700;

  function runDetailsFile(state, runid) {
    var id = trim(runid || (state && state.runid));
    if (!state || !state.conversationFile || !/^[A-Za-z0-9._-]{1,120}$/.test(id) || id === "pending") {
      return null;
    }
    return new File(new File(new File(String(state.conversationFile)).getParentFile(), "runs"), id + ".ndjson");
  }

  function appendRunDetail(state, value) {
    try {
      var file = runDetailsFile(state, state && state.runid);
      if (file === null) {
        return;
      }
      var parent = file.getParentFile();
      if (parent !== null && !parent.exists()) {
        parent.mkdirs();
      }
      appendTextFile(file, JSON.stringify(value) + "\n");
    } catch (_ignoreRunDetail) {}
  }

  function runDetailEvent(event) {
    var detail = trim(event && event.detail);
    return {
      key: event.key,
      type: event.type,
      text: event.text || "",
      title: event.title || "",
      status: event.status || "",
      // A sub-agent detail is the JSON of its block (report, screenshots): kept whole, a cut one cannot be read back.
      detail: detail.length > RUN_DETAIL_MAX_DETAIL && event.type !== "subagent" ? detail.substring(0, RUN_DETAIL_MAX_DETAIL) + "\n…" : detail,
      input: event.input || "",
      callId: event.callId || "",
      toolName: event.toolName || "",
      groupKey: event.groupKey || "",
      at: event.at || 0,
      completedAt: event.completedAt || 0,
      reasoning: event.reasoning || undefined,
      // The structured view of a tool call, saved once the call is settled: a running command streams its output, and
      // each delta saved again would grow the run's history with copies.
      view: event.view && event.type === "tool" && /^(completed|failed|error)$/.test(event.status || "") ? event.view : undefined
    };
  }

  function readRunDetails(state, runid) {
    var file = runDetailsFile(state, runid);
    if (file === null || !file.exists()) {
      return null;
    }
    var lines = readTextFile(file).split(/\r?\n/);
    var order = [];
    var byKey = {};
    var plan = null;
    var proof = null;
    var nextSteps = null;
    for (var i = 0; i < lines.length; i++) {
      var line = trim(lines[i]);
      if (!line.length) {
        continue;
      }
      try {
        var item = JSON.parse(line);
        if (item && item.kind === "plan") {
          plan = item.plan || null;
        } else if (item && item.kind === "proof") {
          proof = item.proof ? unverifiedChangesOf(item.proof) : null;
        } else if (item && item.kind === "nextSteps") {
          // the agent's offers at the end of the turn (next-steps): the chips under its answer, the last call's
          nextSteps = normalizeNextSteps(item.steps);
        } else if (item && trim(item.key).length) {
          // An event masked after it was saved (maskStateSecrets) takes the place of its lines under its former key.
          var previous = trim(item.previousKey);
          delete item.previousKey;
          if (previous.length && previous !== item.key && byKey[previous]) {
            var place = order.indexOf(previous);
            delete byKey[previous];
            if (byKey[item.key]) {
              order.splice(place, 1);
            } else {
              order[place] = item.key;
            }
          } else if (!byKey[item.key]) {
            order.push(item.key);
          }
          byKey[item.key] = item;
        }
      } catch (_ignoreRunDetailLine) {}
    }
    var events = [];
    for (var k = Math.max(0, order.length - RUN_DETAIL_MAX_EVENTS); k < order.length; k++) {
      events.push(byKey[order[k]]);
    }
    // Runs recorded before the masking hold their secrets in clear: their own tool arguments name them. The secrets of
    // the live conversation, if any, are masked too.
    var holder = { secretValues: (state && state.secretValues || []).slice(0) };
    maskRecordedEvents(events, holder);
    return { events: events, plan: panelPlan(holder, plan), proof: proof, nextSteps: nextSteps && nextSteps.length ? nextSteps : null, secrets: holder.secretValues };
  }

  // Secret values in what the panel shows. CRM promo run (Mistral Large 4 through Vibe, 13/11): the demo
  // account's password showed in clear in about 720 frames, from the tool cards (requestable-execute variables, the step
  // variables of seed_demo, the tasks of browser-verify) and the narration that repeated it, long before the final
  // answer the user had asked it for. A value is secret when it is the value of a key, a variable or a column named like
  // a password, a secret, a token or a key; once seen, its other occurrences are masked too (the model writes
  // "demo@x.com / <password>" in its narration and in the tasks of its sub-agents). The progress events are masked as
  // they are recorded (state, conversation.json, runs/<runid>.ndjson); the texts that stream (answer, progress log, live
  // reasoning) when they are handed to the panel. The final answer keeps its credentials only when the user's message of
  // the turn asks for them; the user's own message is never masked.
  var SECRET_MASK = "\u2022\u2022\u2022\u2022\u2022\u2022";
  var SECRET_VALUES_MAX = 50;
  // The words a secret key ends with, searched first (a key is then read whole around them and checked).
  var SECRET_WORD_SOURCE = "pass(?:word|wd|wort|phrase|e)?|pwd|mdp|secret|token|api[_-]?key|access[_-]?key|private[_-]?key";
  // After a key: its closing quote, a separator (":", "=", "=>", markdown bold around them), then the value, quoted
  // (JSON, maybe escaped inside another JSON string; SQL; markdown code) or bare. An unclosed quote still takes the value
  // (an answer streaming).
  var SECRET_VALUE_TAIL = /^(\\*["'`])?[*_ \t]*(?:=>|[:=])[*_ \t]*(?:\\*"([^"\\\n]{1,200})|'([^'\n]{1,200})|`+([^`\n]{1,200})|([^\s"'`,;&<>()\[\]{}|\\*]{1,200}))/;
  var SECRET_NOT_VALUES = /^(true|false|null|nil|none|undefined|nan|yes|no|on|off|ok|string|str|text|varchar|char|number|int|integer|long|bool|boolean|object|array|any|void|date|required|optional|hidden|masked|redacted|empty|unknown|unset|set|value|values|password|passwd|pwd|pass|mdp|secret|token|key|hash|the|a|an|your|my|our|their|its|this|that|same|see|le|la|les|un|une|des|du|votre|vos|notre|mon|ma|son|sa|leur|ce|cette|not|pas|non|aucun|aucune|voir|tbd|todo|n\/a)$/;
  // The user's message of a turn asks for credentials: its final answer keeps them.
  var CREDENTIALS_REQUEST = /\b(identifiants?|credentials?|logins?|log[ -]in|mots? de passe|passwords?|passwd|mdp|comptes? (?:de )?d[e\u00e9]mo|demo (?:accounts?|users?|logins?)|comptes? de test|test (?:accounts?|users?))\b/i;
  // Before an "email / value" pair, what says it is a sign-in.
  var CREDENTIALS_CONTEXT = /sign|log|account|compte|credential|identifiant|connexion|connect|d[e\u00e9]mo|user|utilisateur|password|passe|admin|test|auth/i;

  // A key, variable or column named like a secret: password, userPassword, DB_PASS, pwd, mot_de_passe, motDePasse,
  // "mot de passe", client_secret, accessToken, X-Api-Key, password_hash. Not passwordLabel, passwordMinLength, tokens
  // (a count) or bypass; a boolean or a short number after a secret key is not masked either (showPassword: false).
  function secretKeyName(name) {
    var raw = String(name == null ? "" : name);
    if (!raw.length || raw.length > 64) {
      return false;
    }
    var parts = raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
    var words = [];
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].length) {
        words.push(parts[i]);
      }
    }
    if (!words.length) {
      return false;
    }
    var last = words[words.length - 1];
    var joined = words.join("");
    if (/^(password|passwd|passwort|passphrase|pwd|pass|mdp|secret|token)$/.test(last)) {
      return true;
    }
    if (/(password|passwd|pwd|motdepasse|motsdepasse|apikey|accesskey|secretkey|privatekey)$/.test(joined)) {
      return true;
    }
    return last === "hash" && words.length > 1 && /^(password|passwd|pwd|pass)$/.test(words[words.length - 2]);
  }

  // A value worth masking: not a type, a placeholder, a reference in code, a boolean, a path or an email.
  function secretValueMaskable(value) {
    var text = trim(value);
    if (text.length < 3 || text.length > 200 || text.indexOf("\u2022") !== -1) {
      return false;
    }
    if (SECRET_NOT_VALUES.test(text.toLowerCase()) || /^[*xX.#_-]+$/.test(text) || /^\d{1,3}$/.test(text)) {
      return false;
    }
    // ${password}, {{secret}}, <password>, [hidden], :pwd, ?, $1, %s, @pwd
    if (/^(\$\{.*\}|\{\{.*\}\}|\{[^{}]*\}|<[^<>]*>|\[[^\[\]]*\]|%[a-z]|\?+|:[A-Za-z_]\w*|\$\d+|@[A-Za-z_]\w*)$/.test(text)) {
      return false;
    }
    // this.password, form.value.pwd, userPassword, newPwd: code naming the secret, not the secret
    if (/^[a-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/.test(text) || (/^[a-z_$][A-Za-z_$]*$/.test(text) && /pass|pwd|secret|token/i.test(text))) {
      return false;
    }
    return !/^(\/|~\/|[A-Za-z]:\\)/.test(text) && !/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(text);
  }

  // A secret also masked wherever else it shows in the turn: long enough and not a plain word (masking "welcome" would
  // mask that word everywhere), nor the name of a project of the conversation.
  function secretValueSpreads(state, value) {
    var text = trim(value);
    if (!secretValueMaskable(text) || text.length < 6 || /\s/.test(text) || !/[^A-Za-z]/.test(text)) {
      return false;
    }
    var projects = [].concat(state && state.projectNames || [], state && state.primaryProject ? [state.primaryProject] : []);
    for (var i = 0; i < projects.length; i++) {
      if (trim(projects[i]).toLowerCase() === text.toLowerCase()) {
        return false;
      }
    }
    return true;
  }

  function rememberSecretValues(state, values) {
    if (!state || !values || !values.length) {
      return 0;
    }
    var known = state.secretValues && typeof state.secretValues.length !== "undefined" ? state.secretValues : [];
    var added = 0;
    for (var i = 0; i < values.length; i++) {
      var value = trim(values[i]);
      if (known.indexOf(value) === -1 && secretValueSpreads(state, value)) {
        known.push(value);
        added++;
      }
    }
    if (added) {
      // The longest first: a secret that contains another is masked whole.
      known.sort(function (x, y) { return y.length - x.length; });
      while (known.length > SECRET_VALUES_MAX) {
        known.pop();
      }
    }
    state.secretValues = known;
    return added;
  }

  function secretWordChar(c) {
    return /[A-Za-z0-9_]/.test(c || "");
  }

  // A known secret where it stands alone (not inside a longer word); "\n" written as an escape before it counts as a
  // break.
  function replaceSecretValue(text, value) {
    var at = text.indexOf(value);
    if (at === -1) {
      return text;
    }
    var openStart = secretWordChar(value.charAt(0));
    var openEnd = secretWordChar(value.charAt(value.length - 1));
    var out = "";
    var from = 0;
    while (at !== -1) {
      var end = at + value.length;
      var before = at > 0 ? text.charAt(at - 1) : "";
      var escapedBreak = at > 1 && text.charAt(at - 2) === "\\" && /[nrt]/.test(before);
      if ((!openStart || !secretWordChar(before) || escapedBreak) && (!openEnd || !secretWordChar(text.charAt(end)))) {
        out += text.substring(from, at) + SECRET_MASK;
        from = end;
        at = text.indexOf(value, end);
      } else {
        at = text.indexOf(value, at + 1);
      }
    }
    return out + text.substring(from);
  }

  // A known secret cut by the end of a text: held back at the end of a text still streaming ("stream", "live": the next
  // read shows it whole, then masked), masked before an ellipsis ("\u2026", "...") and at the start of a text cut before
  // it ("start", "live"). A mask is shown only for a part that tells more than the secret's leading letters: a QName
  // cut after "AcmeSho..." is the project's name, not the start of "AcmeShop-Demo1".
  function secretPartTells(part, value) {
    return /[^A-Za-z]/.test(part) || part.length >= value.length * 0.75;
  }

  function maskSecretEdges(text, values, edges) {
    for (var i = 0; i < values.length; i++) {
      var value = String(values[i] || "");
      if (value.length < 5) {
        continue;
      }
      var ellipsis = /(\u2026|\.\.\.)\s*$/.exec(text);
      var cut = ellipsis ? ellipsis.index : (edges === "stream" || edges === "live" ? text.length : -1);
      for (var n = Math.min(value.length - 1, cut); cut > 0 && n >= 4; n--) {
        var at = cut - n;
        var head = value.substring(0, n);
        if (text.substring(at, cut) === head && (at === 0 || !secretWordChar(text.charAt(at - 1)) || !secretWordChar(value.charAt(0)))) {
          if (!ellipsis) {
            text = text.substring(0, at);
          } else if (secretPartTells(head, value)) {
            text = text.substring(0, at) + SECRET_MASK + text.substring(cut);
          }
          break;
        }
      }
      if (edges !== "start" && edges !== "live") {
        continue;
      }
      var lead = /^\s*(?:\u2026|\.\.\.)?\s*/.exec(text)[0].length;
      for (var m = Math.min(value.length - 1, text.length - lead); m >= 4; m--) {
        var after = lead + m;
        var end = value.substring(value.length - m);
        if (text.substring(lead, after) === end && (!secretWordChar(text.charAt(after)) || !secretWordChar(value.charAt(value.length - 1)))) {
          if (secretPartTells(end, value)) {
            text = text.substring(0, lead) + SECRET_MASK + text.substring(after);
          }
          break;
        }
      }
    }
    return text;
  }

  function maskKnownSecrets(text, values, edges) {
    if (text === null || typeof text === "undefined") {
      return text;
    }
    text = String(text);
    if (!text.length || !values || !values.length) {
      return text;
    }
    for (var i = 0; i < values.length; i++) {
      var value = String(values[i] || "");
      if (value.length < 3) {
        continue;
      }
      // As written, escaped once or twice in JSON (a JSON string inside another), in lower case (a tool's group key).
      var forms = [value];
      var escaped = JSON.stringify(value).slice(1, -1);
      if (escaped !== value) {
        forms.push(escaped, JSON.stringify(escaped).slice(1, -1));
      }
      if (value.toLowerCase() !== value) {
        forms.push(value.toLowerCase());
      }
      for (var f = 0; f < forms.length; f++) {
        text = replaceSecretValue(text, forms[f]);
      }
    }
    return edges || /(\u2026|\.\.\.)\s*$/.test(text) ? maskSecretEdges(text, values, edges) : text;
  }

  function maskSecretSpans(text, spans) {
    if (!spans.length) {
      return text;
    }
    spans.sort(function (x, y) { return x[0] - y[0]; });
    var out = "";
    var from = 0;
    for (var i = 0; i < spans.length; i++) {
      if (spans[i][0] < from) {
        continue;
      }
      out += text.substring(from, spans[i][0]) + SECRET_MASK;
      from = spans[i][1];
    }
    return out + text.substring(from);
  }

  // password: X, "password":"X", \"pwd\":\"X\", PASSWORD=X, ?pwd=X&, **Mot de passe :** `X`, apiKey = 'X', --password X.
  function maskKeyedSecrets(text, found) {
    var words = new RegExp(SECRET_WORD_SOURCE, "gi");
    var spans = [];
    var from = 0;
    var m;
    while ((m = words.exec(text)) !== null) {
      var start = m.index;
      var end = words.lastIndex;
      if (start < from) {
        continue;
      }
      while (start > from && m.index - start < 40 && /[A-Za-z0-9_.-]/.test(text.charAt(start - 1))) {
        start--;
      }
      while (end < text.length && end - words.lastIndex < 24 && /[A-Za-z0-9_-]/.test(text.charAt(end))) {
        end++;
      }
      words.lastIndex = end;
      var key = text.substring(start, end);
      var phrase = /^passe$/i.test(key) ? /(mots?[ _-]de[ _-])$/i.exec(text.substring(Math.max(from, start - 8), start)) : null;
      if (!secretKeyName(phrase ? phrase[1] + key : key)) {
        continue;
      }
      var rest = text.substring(end, end + 260);
      var tail = SECRET_VALUE_TAIL.exec(rest) || (key.charAt(0) === "-" ? /^[ \t]+()()()([^\s"'`]{1,200})/.exec(rest) : null);
      if (!tail) {
        continue;
      }
      var raw = tail[2] || tail[3] || tail[4] || tail[5] || "";
      // A bare value ends a sentence before its final dot.
      var value = tail[5] ? raw.replace(/[.:]+$/, "") : raw;
      var valueStart = end + tail[0].length - raw.length;
      // --input-password: 12px, a CSS custom property set to a length.
      if (key.substring(0, 2) === "--" && /^["']?\s*:/.test(tail[0]) && /^-?(\d+|\d*\.\d+)(px|r?em|%|v[hw]|ch|pt)$/.test(value)) {
        continue;
      }
      // A token is long and not a word: "unexpected token: FOREIGN" is a parser's message.
      if (!secretValueMaskable(value) || (/token$/i.test(key) && (value.length < 8 || !/[^A-Za-z]/.test(value)))) {
        continue;
      }
      spans.push([valueStart, valueStart + value.length]);
      found.push(value);
      from = valueStart + value.length;
      words.lastIndex = Math.max(words.lastIndex, from);
    }
    return maskSecretSpans(text, spans);
  }

  // A variable or a field named like a secret, its value beside its name in the same JSON object:
  // {"name":"password","className":"variables.StepVariable","properties":{"value":"X"}}.
  function maskNamedSecretValues(text, found) {
    if (!/value|default/i.test(text)) {
      return text;
    }
    var names = /\\*"(?:name|key|variable|field|param|parameter|property)\\*"\s*:\s*\\*"([^"\\]{1,64})\\*"/g;
    var spans = [];
    var m;
    while ((m = names.exec(text)) !== null) {
      if (!secretKeyName(m[1])) {
        continue;
      }
      var scope = text.substring(names.lastIndex, Math.min(text.length, names.lastIndex + 600));
      var next = scope.search(/\\*"(?:name|variable|field|param|parameter|property)\\*"\s*:/);
      if (next !== -1) {
        scope = scope.substring(0, next);
      }
      var v = /\\*"(?:value|defaultValue|default|text)\\*"\s*:\s*\\*"([^"\\\n]{1,200})/.exec(scope);
      if (!v) {
        continue;
      }
      // Within the object of the name: no brace closes it before the value.
      var depth = 0;
      var inside = true;
      for (var i = 0; i < v.index && inside; i++) {
        var c = scope.charAt(i);
        if (c === "{" || c === "[") {
          depth++;
        } else if ((c === "}" || c === "]") && --depth < 0) {
          inside = false;
        }
      }
      if (inside && secretValueMaskable(v[1])) {
        var start = names.lastIndex + v.index + v[0].length - v[1].length;
        spans.push([start, start + v[1].length]);
        found.push(v[1]);
      }
    }
    return maskSecretSpans(text, spans);
  }

  // The values of a VALUES tuple from its "(": per value, the string literal it is (start and end of its text), or null
  // for any other expression. Null when the tuple does not close within 4,000 characters. "\n" written as an escape
  // (SQL inside a JSON string) is a space.
  function sqlTupleValues(text, at) {
    var values = [];
    var depth = 0;
    var literal = null;
    var other = false;
    var limit = Math.min(text.length, at + 4000);
    for (var i = at + 1; i < limit; i++) {
      var c = text.charAt(i);
      if (c === "'") {
        var j = i + 1;
        while (j < limit) {
          var d = text.charAt(j);
          if (d === "\\") {
            j += 2;
          } else if (d === "'" && text.charAt(j + 1) === "'") {
            j += 2;
          } else if (d === "'") {
            break;
          } else {
            j++;
          }
        }
        if (j >= limit) {
          return null;
        }
        if (depth === 0 && literal === null && !other) {
          literal = { start: i + 1, end: j, text: text.substring(i + 1, j) };
        } else {
          other = true;
        }
        i = j;
      } else if (c === "\\" && /[nrt]/.test(text.charAt(i + 1))) {
        i++;
      } else if (c === "(") {
        depth++;
        other = true;
      } else if (c === ")" && depth > 0) {
        depth--;
      } else if ((c === "," || c === ")") && depth === 0) {
        values.push(literal !== null && !other ? literal : null);
        literal = null;
        other = false;
        if (c === ")") {
          return { values: values, end: i + 1 };
        }
      } else if (!/\s/.test(c)) {
        other = true;
      }
    }
    return null;
  }

  // INSERT INTO users (email, password) VALUES ('demo@x.com', 'X'), (...): the string literals of the secret columns,
  // when every tuple has one value per column.
  function maskSqlInsertSecrets(text, found) {
    if (!/insert/i.test(text)) {
      return text;
    }
    // Spaces may be written as escapes ("\n" of a SQL inside a JSON string).
    var insert = /\binsert(?:\s|\\[nrt])+(?:or(?:\s|\\[nrt])+\w+(?:\s|\\[nrt])+)?into(?:\s|\\[nrt])+[^\s(]{1,128}?(?:\s|\\[nrt])*\(([^()]{1,2000})\)(?:\s|\\[nrt])*values(?:\s|\\[nrt])*/gi;
    var spans = [];
    var m;
    while ((m = insert.exec(text)) !== null) {
      var columns = m[1].split(",");
      var secret = [];
      var any = false;
      for (var c = 0; c < columns.length; c++) {
        secret.push(secretKeyName(columns[c].replace(/\\[nrt]/g, " ").replace(/[\\`"\[\]\s]/g, "")));
        any = any || secret[c];
      }
      if (!any) {
        continue;
      }
      var at = insert.lastIndex;
      for (var row = 0; row < 500 && text.charAt(at) === "("; row++) {
        var tuple = sqlTupleValues(text, at);
        if (!tuple) {
          break;
        }
        for (var k = 0; tuple.values.length === columns.length && k < columns.length; k++) {
          var literal = tuple.values[k];
          if (secret[k] && literal && secretValueMaskable(literal.text)) {
            spans.push([literal.start, literal.end]);
            found.push(literal.text);
          }
        }
        at = tuple.end;
        var next = /^(?:\s|\\[nrt])*,(?:\s|\\[nrt])*/.exec(text.substring(at, at + 40));
        if (!next) {
          break;
        }
        at += next[0].length;
      }
      insert.lastIndex = Math.max(insert.lastIndex, at);
    }
    return maskSecretSpans(text, spans);
  }

  // Secrets by their form: the password of a URL (scheme://user:secret@host), an Authorization value, a JWT, an
  // sk- key.
  function maskTokenSecrets(text, found) {
    if (text.indexOf("://") !== -1) {
      text = text.replace(/\b([a-z][a-z0-9+.-]{1,15}:\/\/[^\s:\/@"'`]{1,64}:)([^\s@\/"'`]{1,128})@/gi, function (all, head, secret) {
        if (!secretValueMaskable(secret)) {
          return all;
        }
        found.push(secret);
        return head + SECRET_MASK + "@";
      });
    }
    if (/bearer|basic/i.test(text)) {
      text = text.replace(/\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+\/=-]{12,})/gi, function (all, scheme, space, token) {
        return /[0-9+\/=._-]/.test(token) ? scheme + space + SECRET_MASK : all;
      });
    }
    if (text.indexOf("eyJ") !== -1) {
      text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, SECRET_MASK);
    }
    if (text.indexOf("sk-") !== -1) {
      text = text.replace(/\bsk-[A-Za-z0-9_-]{16,}/g, SECRET_MASK);
    }
    return text;
  }

  // "Sign in with demo@x.com / X", "Demo account `demo@x.com` / `X`": the value after an email and a slash, in a
  // sign-in context, when it looks like a password (letters with digits or signs, not a role like SALES).
  function maskCredentialPairs(text, found) {
    if (text.indexOf("@") === -1 || text.indexOf("/") === -1) {
      return text;
    }
    return text.replace(/([A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24})([*_`'"]{0,3}[ \t]*\/[ \t]*[*_`'"]{0,3})([^\s`*"'<>(),;|\\]{4,128})/g, function (all, email, between, value, at, whole) {
      var secret = value.replace(/[.:]+$/, "");
      var context = String(whole).substring(Math.max(0, at - 80), at) + email;
      if (!/[A-Za-z]/.test(secret) || !/[^A-Za-z]/.test(secret) || !secretValueMaskable(secret) || !CREDENTIALS_CONTEXT.test(context)) {
        return all;
      }
      found.push(secret);
      return email + between + SECRET_MASK + value.substring(secret.length);
    });
  }

  // The secrets a text shows by itself, masked; found gets each value (the caller keeps those worth following).
  function detectSecretValues(text, found) {
    if (!/pass|pwd|mdp|secret|token|key|insert|:\/\/|bearer|basic|eyJ|sk-|@/i.test(text)) {
      return text;
    }
    text = maskKeyedSecrets(text, found);
    text = maskNamedSecretValues(text, found);
    text = maskSqlInsertSecrets(text, found);
    text = maskTokenSecrets(text, found);
    return maskCredentialPairs(text, found);
  }

  // A text as the panel may show it: the secrets it shows by itself and those seen before in the turn, masked. The
  // secrets found are remembered in the state (never written to the conversation's files).
  function maskSecretText(state, text, edges) {
    if (text === null || typeof text === "undefined") {
      return text;
    }
    text = String(text);
    if (!text.length) {
      return text;
    }
    var found = [];
    text = detectSecretValues(text, found);
    rememberSecretValues(state, found);
    return maskKnownSecrets(text, state && state.secretValues, edges);
  }

  // The texts of a progress event (its card, its details, its arguments, its key) and of the reasoning it holds.
  // detect: look for secrets in it; otherwise only those already known are masked. True when it changed.
  function maskToolViewStrings(value, mask, depth) {
    var changed = false;
    if (!value || typeof value !== "object" || depth > 4) {
      return false;
    }
    for (var key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) {
        continue;
      }
      var item = value[key];
      if (typeof item === "string" && item.length) {
        var masked = mask(item);
        if (masked !== item) {
          value[key] = masked;
          changed = true;
        }
      } else if (item && typeof item === "object" && maskToolViewStrings(item, mask, depth + 1)) {
        changed = true;
      }
    }
    return changed;
  }

  function maskSecretFields(state, event, detect) {
    if (!event || typeof event !== "object") {
      return false;
    }
    var changed = false;
    var fields = ["key", "text", "title", "detail", "input", "toolName", "groupKey"];
    var mask = function (value, edges) {
      return detect ? maskSecretText(state, value, edges) : maskKnownSecrets(value, state && state.secretValues, edges);
    };
    for (var i = 0; i < fields.length; i++) {
      var value = event[fields[i]];
      if (typeof value === "string" && value.length) {
        var masked = mask(value);
        if (masked !== value) {
          event[fields[i]] = masked;
          changed = true;
        }
      }
    }
    // The structured view of a tool call (command, arguments, output, diffs) is masked like its preview.
    if (event.view && typeof event.view === "object" && maskToolViewStrings(event.view, mask, 0)) {
      changed = true;
    }
    var reasoning = event.reasoning;
    if (reasoning && typeof reasoning === "object") {
      var head = String(reasoning.head || "");
      var tail = String(reasoning.tail || "");
      if (!reasoning.omitted) {
        // Head and tail are one text: a secret can straddle them.
        var whole = mask(head + tail);
        if (whole !== head + tail) {
          reasoning.head = whole;
          reasoning.tail = "";
          changed = true;
        }
      } else {
        var maskedHead = mask(head, "stream");
        var maskedTail = mask(tail, "start");
        if (maskedHead !== head || maskedTail !== tail) {
          reasoning.head = maskedHead;
          reasoning.tail = maskedTail;
          changed = true;
        }
      }
    }
    return changed;
  }

  // The progress events of the state: those recorded before the masking are looked into once, then every event gets
  // the secrets known since. save: write the events that changed again to the run's history (the last line of a key
  // wins), for a secret seen after the narration that already showed it.
  function maskStateSecrets(state, save) {
    var events = state && state.progressEvents;
    if (!events || typeof events.length === "undefined") {
      return;
    }
    for (var i = 0; i < events.length; i++) {
      if (events[i] && events[i].secretsMasked !== true) {
        maskSecretFields(state, events[i], true);
        events[i].secretsMasked = true;
      }
    }
    if (!state.secretValues || !state.secretValues.length) {
      return;
    }
    for (var j = 0; j < events.length; j++) {
      var previousKey = events[j] ? events[j].key : "";
      if (maskSecretFields(state, events[j], false) && save) {
        // A key made of the event's text changes with it: the history then leaves out the lines of the key it had.
        var line = runDetailEvent(events[j]);
        if (line.key !== previousKey) {
          line.previousKey = previousKey;
        }
        appendRunDetail(state, line);
      }
    }
  }

  // Recorded events (a run's history, a conversation record): looked into, then masked with every secret found in any
  // of them. holder.secretValues gets those secrets.
  function maskRecordedEvents(events, holder) {
    if (!events || !events.length) {
      return;
    }
    for (var i = 0; i < events.length; i++) {
      if (events[i] && events[i].secretsMasked !== true) {
        maskSecretFields(holder, events[i], true);
      }
    }
    if (!holder.secretValues || !holder.secretValues.length) {
      return;
    }
    for (var j = 0; j < events.length; j++) {
      maskSecretFields(holder, events[j], false);
    }
  }

  // A sub-agent run as read from its folder (task, steps, thoughts, report), masked before its block is cut to size.
  function maskSecretsDeep(state, value, depth) {
    if (typeof value === "string") {
      return maskSecretText(state, value);
    }
    if (!value || typeof value !== "object" || (depth || 0) > 6) {
      return value;
    }
    for (var key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        value[key] = maskSecretsDeep(state, value[key], (depth || 0) + 1);
      }
    }
    return value;
  }

  function userAsksForCredentials(text) {
    return CREDENTIALS_REQUEST.test(String(text == null ? "" : text));
  }

  // The answer (or the notice) of the turn as the panel shows it: masked while the turn runs (it is the narration until
  // the turn ends), and at its end unless the user's message of the turn asked for credentials.
  function answerForPanel(state, text) {
    if (text === null || typeof text === "undefined" || !state) {
      return text;
    }
    text = String(text);
    if (!text.length || (state.status === "completed" && userAsksForCredentials(state.userQuestion || state.lastUserMessage))) {
      return text;
    }
    return maskSecretText(state, text, isTerminalStatus(state.status) ? "" : "stream");
  }

  // The progress of the turn as the panel shows it (progressWithoutAnswer, masked).
  function panelProgress(state) {
    var shown = progressWithoutAnswer(state);
    maskStateSecrets(state, false);
    return {
      log: maskSecretText(state, shown.log, isTerminalStatus(state.status) ? "" : "stream"),
      events: panelToolViews(shown.events),
      phase: maskSecretText(state, shown.phase)
    };
  }

  // Each read gives the panel the turn's last 80 events: past 300 KB of tool views, the oldest go without their output
  // and diffs (light), which the panel keeps from the reads that brought them.
  var PANEL_TOOL_VIEWS_MAX = 300000;
  var TOOL_VIEW_HEAVY_FIELDS = ["output", "stderr", "diffs", "patches", "answer", "sources", "args"];

  function panelToolViews(events) {
    var list = events || [];
    var sizes = [];
    var total = 0;
    for (var i = 0; i < list.length; i++) {
      var size = 0;
      if (list[i] && list[i].view) {
        try {
          size = JSON.stringify(list[i].view).length;
        } catch (_ignoreViewSize) {}
      }
      sizes.push(size);
      total += size;
    }
    if (total <= PANEL_TOOL_VIEWS_MAX) {
      return list;
    }
    var out = [];
    for (var j = 0; j < list.length; j++) {
      var event = list[j];
      if (total > PANEL_TOOL_VIEWS_MAX && event && event.view && sizes[j] > 2000) {
        var copy = {};
        for (var key in event) {
          if (Object.prototype.hasOwnProperty.call(event, key)) {
            copy[key] = event[key];
          }
        }
        var light = {};
        for (var field in event.view) {
          if (Object.prototype.hasOwnProperty.call(event.view, field) && TOOL_VIEW_HEAVY_FIELDS.indexOf(field) === -1) {
            light[field] = event.view[field];
          }
        }
        light.light = true;
        copy.view = light;
        total -= sizes[j];
        event = copy;
      }
      out.push(event);
    }
    return out;
  }

  function panelLiveReasoning(state) {
    var live = liveReasoning(state);
    if (live) {
      live.text = maskSecretText(state, live.text, "live");
    }
    return live;
  }

  function panelPlan(state, plan) {
    if (!plan || !plan.entries || !plan.entries.length) {
      return plan || null;
    }
    var copy = {};
    for (var key in plan) {
      if (Object.prototype.hasOwnProperty.call(plan, key)) {
        copy[key] = plan[key];
      }
    }
    copy.entries = [];
    for (var i = 0; i < plan.entries.length; i++) {
      var entry = plan.entries[i] || {};
      var masked = {};
      for (var field in entry) {
        if (Object.prototype.hasOwnProperty.call(entry, field)) {
          masked[field] = entry[field];
        }
      }
      masked.content = maskSecretText(state, entry.content);
      copy.entries.push(masked);
    }
    return copy;
  }

  function panelWarnings(state, warnings) {
    if (!warnings || !warnings.length) {
      return warnings || [];
    }
    var shown = [];
    for (var i = 0; i < warnings.length; i++) {
      var warning = warnings[i];
      if (warning && typeof warning === "object") {
        var copy = {};
        for (var key in warning) {
          if (Object.prototype.hasOwnProperty.call(warning, key)) {
            copy[key] = typeof warning[key] === "string" ? maskSecretText(state, warning[key]) : warning[key];
          }
        }
        shown.push(copy);
      } else {
        shown.push(typeof warning === "string" ? maskSecretText(state, warning) : warning);
      }
    }
    return shown;
  }

  // A progress item with its texts masked before it is recorded.
  function maskedProgressItem(state, item) {
    var copy = {};
    for (var key in item) {
      if (Object.prototype.hasOwnProperty.call(item, key)) {
        copy[key] = item[key];
      }
    }
    maskSecretFields(state, copy, true);
    return copy;
  }

  function pushProgressEvent(state, item) {
    if (!state) {
      return null;
    }
    if (!state.progressEvents || typeof state.progressEvents.length === "undefined") {
      state.progressEvents = [];
    }
    // Masked before anything is compared or recorded; a secret seen for the first time masks the turn's earlier events.
    var knownSecrets = state.secretValues && state.secretValues.length ? state.secretValues.length : 0;
    item = maskedProgressItem(state, item || {});
    var text = cleanEventText(normalizeProgressLine(state, item.text || item.title || ""));
    var title = trim(normalizeProgressLine(state, item.title || text));
    if (!text.length && !title.length) {
      return null;
    }
    var kind = trim(item.type || "narrative") || "narrative";
    var key = trim(item.key || eventKeyForText(kind, title || text));
    for (var i = 0; i < state.progressEvents.length; i++) {
      var existing = state.progressEvents[i];
      if (existing && existing.key === key) {
        var savedBefore = JSON.stringify(runDetailEvent(existing));
        if (isOpaqueCallId(title) && existing.title && !isOpaqueCallId(existing.title)) {
          title = existing.title;
        }
        existing.text = text || existing.text || "";
        existing.title = title || existing.title || "";
        existing.status = trim(item.status || existing.status || "");
        existing.detail = trim(item.detail || existing.detail || "");
        existing.input = trim(item.input || existing.input || "");
        existing.toolName = trim(item.toolName || existing.toolName || "");
        existing.groupKey = trim(item.groupKey || existing.groupKey || "");
        if (item.view && typeof item.view === "object") {
          existing.view = item.view;
        }
        existing.current = item.current === true;
        existing.updatedAt = now();
        if (item.reasoning && !existing.reasoning) {
          existing.reasoning = item.reasoning;
        }
        if (existing.status === "completed" || existing.status === "failed" || existing.status === "error") {
          existing.completedAt = existing.completedAt || now();
          existing.current = false;
        }
        existing.secretsMasked = true;
        maskSecretFields(state, existing, false);
        // Sub-agent runs are pushed again at every read: save an event again only when it changed (a run history of
        // 13.9 MB was mostly copies of the same sub-agent blocks).
        var saved = runDetailEvent(existing);
        if (JSON.stringify(saved) !== savedBefore) {
          appendRunDetail(state, saved);
        }
        if (state.secretValues && state.secretValues.length > knownSecrets) {
          maskStateSecrets(state, true);
        }
        return existing;
      }
    }
    state.progressEvents.push({
      key: key,
      type: kind,
      text: text,
      title: title,
      status: trim(item.status || ""),
      detail: trim(item.detail || ""),
      input: trim(item.input || ""),
      provider: trim(item.provider || state.provider || ""),
      callId: trim(item.callId || ""),
      toolName: trim(item.toolName || ""),
      groupKey: trim(item.groupKey || ""),
      view: item.view && typeof item.view === "object" ? item.view : undefined,
      current: item.current === true,
      secretsMasked: true,
      at: now(),
      updatedAt: now()
    });
    var pushed = state.progressEvents[state.progressEvents.length - 1];
    var reasoning = item.reasoning || (kind === "narrative" || kind === "tool" ? takeStepReasoning(state) : null);
    if (reasoning) {
      pushed.reasoning = reasoning;
      maskSecretFields(state, pushed, false);
    }
    appendRunDetail(state, runDetailEvent(pushed));
    while (state.progressEvents.length > 80) {
      state.progressEvents.shift();
    }
    if (state.secretValues && state.secretValues.length > knownSecrets) {
      maskStateSecrets(state, true);
    }
    return pushed;
  }

  function markProgressEventsIdle(state) {
    if (!state || !state.progressEvents) {
      return;
    }
    for (var i = 0; i < state.progressEvents.length; i++) {
      if (state.progressEvents[i]) {
        state.progressEvents[i].current = false;
      }
    }
  }

  // The model's reasoning (Vibe, Claude Code) is kept apart while it streams, for the live line of the status dock, then
  // attached to the step it led to: the next comment or tool call, or the final answer. Codex already shows its
  // reasoning summaries as comments.
  function reasoningCaptured(state) {
    return !!state && (isVibeHarness(state.provider) || isClaudeHarness(state.provider));
  }

  function appendReasoningChunk(state, text, separate) {
    text = String(text || "");
    if (!text.length) {
      return;
    }
    var pending = state.reasoningPending;
    if (!pending) {
      pending = state.reasoningPending = { head: "", tail: "", chars: 0, startedAt: now(), updatedAt: now() };
    }
    // Vibe streams deltas; Claude Code sends whole thinking blocks.
    if (separate && pending.chars) {
      text = "\n\n" + text;
    }
    keepFullReasoning(state, pending, text);
    pending.chars += text.length;
    pending.updatedAt = now();
    var room = REASONING_KEEP_HEAD - pending.head.length;
    if (room > 0) {
      pending.head += text.substring(0, room);
      text = text.substring(room);
    }
    if (text.length) {
      pending.tail += text;
      if (pending.tail.length > REASONING_KEEP_TAIL) {
        pending.tail = pending.tail.substring(pending.tail.length - REASONING_KEEP_TAIL);
      }
    }
  }

  function reasoningFullFile(state, runid, id) {
    var runs = runDetailsFile(state, runid);
    if (runs === null || !/^r[0-9]{1,6}$/.test(String(id || ""))) {
      return null;
    }
    return new File(new File(runs.getParentFile(), trim(runid) + ".reasoning"), id + ".txt");
  }

  function keepFullReasoning(state, pending, text) {
    // Called before the chunk is counted. Until a block passes the kept size its head and tail are the whole block: the
    // file starts with them, then takes every chunk. A block whose file cannot be written keeps only its head and tail.
    if (pending.full) {
      var room = REASONING_FULL_MAX - Number(pending.fullChars || 0);
      if (room > 0) {
        var piece = text.substring(0, room);
        pending.fullBuffer = String(pending.fullBuffer || "") + piece;
        pending.fullChars = Number(pending.fullChars || 0) + piece.length;
        if (pending.fullBuffer.length >= REASONING_FULL_FLUSH) {
          flushFullReasoning(state, pending);
        }
      }
      return;
    }
    if (pending.fullFailed || Number(pending.chars || 0) + text.length <= REASONING_KEEP_HEAD + REASONING_KEEP_TAIL) {
      return;
    }
    var runid = trim(state && state.runid);
    var seq = (Number(state && state.reasoningFullSeq) || 0) + 1;
    if (reasoningFullFile(state, runid, "r" + seq) === null) {
      pending.fullFailed = true;
      return;
    }
    state.reasoningFullSeq = seq;
    pending.full = { run: runid, f: "r" + seq };
    pending.fullBuffer = (String(pending.head || "") + String(pending.tail || "") + text).substring(0, REASONING_FULL_MAX);
    pending.fullChars = pending.fullBuffer.length;
    flushFullReasoning(state, pending);
  }

  function flushFullReasoning(state, pending, all) {
    if (!pending || !pending.full || !String(pending.fullBuffer || "").length) {
      return;
    }
    // Written masked. While the block streams, its last line (or words) waits for the next piece: a secret cut between
    // two pieces would be masked in neither. A cut never parts a key ("password:", "pwd=") or an email ("x@y.com /")
    // from the value after it.
    var text = String(pending.fullBuffer);
    var keep = "";
    if (all !== true) {
      var cut = text.lastIndexOf("\n");
      if (cut < text.length - 400) {
        cut = text.length;
        do {
          cut = text.lastIndexOf(" ", cut - 1);
        } while (cut > 0 && cut >= text.length - 400 && /[:=\/]$/.test(text.substring(Math.max(0, cut - 40), cut).replace(/[\s*_`"']+$/, "")));
      }
      if (cut > 0 && cut >= text.length - 400) {
        keep = text.substring(cut);
        text = text.substring(0, cut);
      }
    }
    try {
      appendTextFile(reasoningFullFile(state, pending.full.run, pending.full.f), maskSecretText(state, text));
      pending.fullBuffer = keep;
    } catch (_ignoreFullReasoning) {
      pending.full = null;
      pending.fullBuffer = "";
      pending.fullFailed = true;
    }
  }

  function reasoningText(reasoning) {
    return String(reasoning.head || "") + (reasoning.omitted ? "\n\n[\u2026]\n\n" : "") + String(reasoning.tail || "");
  }

  function finishedReasoning(pending) {
    // What a step keeps: its start, its end, how many characters were left out between them, and how long it took. A
    // block with its whole text in a file says where (full), so the work log can show it all.
    if (!pending || !pending.chars || !trim(pending.head + pending.tail).length) {
      return null;
    }
    var finished = {
      head: pending.head,
      tail: pending.tail,
      chars: pending.chars,
      omitted: Math.max(0, pending.chars - pending.head.length - pending.tail.length),
      ms: Math.max(0, Number(pending.updatedAt || 0) - Number(pending.startedAt || 0))
    };
    if (pending.full && finished.omitted > 0) {
      finished.full = [{ run: pending.full.run, f: pending.full.f }];
    }
    return finished;
  }

  function fullReasoningParts(reasoning) {
    // The parts of a merged block's whole text: the files of the long blocks, the text of the short ones. Null when a
    // long block has no file (its middle is lost).
    if (reasoning.full) {
      return reasoning.full;
    }
    return reasoning.omitted ? null : [{ t: String(reasoning.head || "") + String(reasoning.tail || "") }];
  }

  function mergeReasoning(first, second) {
    if (!first || !second) {
      return first || second || null;
    }
    var merged = { head: "", tail: "", chars: 0, startedAt: 0, updatedAt: 0 };
    appendReasoningChunk({ reasoningPending: merged }, reasoningText(first) + "\n\n" + reasoningText(second), false);
    var result = finishedReasoning(merged);
    result.chars = Number(first.chars || 0) + Number(second.chars || 0);
    result.omitted = Math.max(0, result.chars - result.head.length - result.tail.length);
    result.ms = Number(first.ms || 0) + Number(second.ms || 0);
    var firstParts = fullReasoningParts(first);
    var secondParts = fullReasoningParts(second);
    if (result.omitted > 0 && firstParts && secondParts && (first.full || second.full)) {
      result.full = firstParts.concat(secondParts);
    }
    return result;
  }

  function settleReasoning(state) {
    if (state && state.reasoningPending) {
      flushFullReasoning(state, state.reasoningPending, true);
    }
    var finished = finishedReasoning(state && state.reasoningPending);
    if (state) {
      state.reasoningPending = null;
    }
    if (finished && state) {
      maskSecretFields(state, { reasoning: finished }, true);
    }
    return finished;
  }

  function holdStepReasoning(state, reasoning) {
    if (reasoning) {
      state.stepReasoning = mergeReasoning(state.stepReasoning, reasoning);
    }
  }

  function takeStepReasoning(state) {
    var reasoning = state && state.stepReasoning ? state.stepReasoning : null;
    if (state) {
      state.stepReasoning = null;
    }
    return reasoning;
  }

  // Feedback to Convertigo (docs/tigo-feedback.md): with the user's consent, a failing Convertigo MCP tool and a failed
  // turn are counted in the feedback outbox by their error template. The module loads only once an error is seen. The
  // Studio has one outbox; on a server each user has theirs, found from the conversation's user.
  function feedbackModule(state) {
    if (typeof C8O.assistantFeedback === "undefined" || typeof C8O.assistantFeedback.forUser !== "function") {
      if (typeof include !== "function") {
        return null;
      }
      include("js/agent_feedback.js");
    }
    if (isLocalStudio()) {
      return C8O.assistantFeedback;
    }
    var userKey = trim(state && state.userKey);
    return userKey.length && userKey !== "studio" ? C8O.assistantFeedback.forUser(userKey) : null;
  }

  // The Convertigo MCP lists its report tool only while the user agrees to send feedback. A resident agent reads the
  // tool list once: the Bridge restarts it on the same session when this key changes (mcpCatalogKey).
  function feedbackCatalogKey(state) {
    try {
      var feedback = feedbackModule(state);
      return feedback ? (feedback.mode() === "off" ? "feedback:off" : "feedback:on") : "";
    } catch (_ignoreFeedbackCatalog) {
      return "";
    }
  }

  // The tools of the Convertigo MCP also change with its version: after a stack update on a server, a resident agent kept
  // the previous tool list and its schemas until its process ended. The key carries the installed MCP version, so the
  // Bridge restarts it on its session at the next turn.
  function mcpCatalogKey(state) {
    var key = feedbackCatalogKey(state);
    var version = "";
    try {
      var project = Engine.theApp.databaseObjectsManager.getOriginalProjectByName("lib_ConvertigoMCP");
      version = project ? trim(String(project.getVersion())) : "";
    } catch (_ignoreMcpVersion) {}
    return version.length ? (key.length ? key + "|" : "") + "mcp:" + version : key;
  }

  // The surface of a report: the No Code Studio for a no-code conversation, else the one the store knows.
  function feedbackSurface(state) {
    return normalizeSkillProfile(state || {}) === "nocode" ? "nocode" : "";
  }

  // The feedback user of the request on a server: the authenticated user only, never a name the page sends. "" in the
  // Studio, for an anonymous caller, or for a session without a user name.
  function feedbackUserKey() {
    if (isLocalStudio() || bridgeCallerRefusal() !== null) {
      return "";
    }
    var user = "";
    try {
      user = trim(context.getAuthenticatedUser());
    } catch (_ignoreAuthenticatedUser) {}
    return user.length ? normalizeUserKey(callerUserId("")) : "";
  }

  // The names a no-code tool result shows (form, pages, components, Baserow tables), kept for masking the user's
  // reports. The whole result is read, not the preview cut for the work log.
  function collectFeedbackNames(state, event, data) {
    try {
      var remembered = state.toolCalls && state.toolCalls[toolCallId(data)] || {};
      var titles = [eventToolTitle(event, data), trim(remembered.toolName), trim(remembered.title)];
      if (feedbackSurface(state) !== "nocode" || !/nocode/i.test(titles.join(" "))) {
        return;
      }
      var feedback = feedbackModule(state);
      var tool = "";
      for (var t = 0; feedback && t < titles.length && !tool.length; t++) {
        tool = feedback.convertigoTool(titles[t]);
      }
      if (!/^nocode-(?!form-contract-get$)/.test(tool)) {
        return;
      }
      var parts = [];
      var candidates = [data && data.update && (data.update.rawOutput || data.update.raw_output), data && data.update && data.update.content, data && data.result, data && data.output, data && data.detail];
      for (var i = 0; i < candidates.length; i++) {
        if (candidates[i] != null) {
          parts.push(typeof candidates[i] === "string" ? candidates[i] : JSON.stringify(candidates[i]));
        }
      }
      if (parts.length) {
        feedback.rememberNames(feedback.namesIn(feedback.resultText(parts.join("\n"))));
      }
    } catch (_ignoreFeedbackNames) {}
  }

  // The names of the no-code context the page sends with a message: the form, page, element and Baserow selection.
  function collectFeedbackContextNames(state, options) {
    try {
      if (feedbackSurface(state) !== "nocode") {
        return;
      }
      var names = [];
      var keys = ["currentFormName", "formName", "pageName", "elementName", "baserowWorkspaceName", "baserowDatabaseName", "baserowBaseName", "baserowTableName"];
      for (var i = 0; i < keys.length; i++) {
        var value = trim(optionOrRequest(options, keys[i]));
        if (value.length) {
          names.push(value);
        }
      }
      var feedback = names.length ? feedbackModule(state) : null;
      if (feedback) {
        feedback.rememberNames(names);
      }
    } catch (_ignoreFeedbackContextNames) {}
  }

  // A Convertigo MCP tool that fails or answers an error, or a call to another MCP server of the agent that failed
  // (Playwright on a closed port of the Studio's browser: 14 failed calls of a customer's turn were never counted).
  function collectFeedbackToolError(state, event, data, toolStatus) {
    try {
      var failed = toolStatus === "failed" || toolStatus === "error";
      // A result update often has no title: the call's start named the tool.
      var title = eventToolTitle(event, data);
      var remembered = state.toolCalls && state.toolCalls[toolCallId(data)] || {};
      if (!/convertigo/i.test(title)) {
        title = String(remembered.toolName || remembered.title || title);
      }
      // The answer of another server is not ours to read for an error: only its failed calls count.
      if (!failed && !/convertigo/i.test(title)) {
        return;
      }
      var feedback = feedbackModule(state);
      if (!feedback) {
        return;
      }
      // One rule decides whether the answer is an error: the feedback module's (a first-level status error or failed,
      // code -1, isError, a named error, or those of the result envelope of a requestable run). A filter here that knew
      // only "status":"error" dropped every failed databaseobject-tree-apply and batch-call ("status":"failed").
      var preview = eventToolResultPreview(data);
      var message = feedback.errorMessage(preview, failed, title);
      // A failure with no readable result: the message the Bridge passes with it.
      if (!message.length && failed) {
        // read by the same rules: the failure of a run of the project says the run's error
        message = feedback.errorMessage(trim(data && data.failure && data.failure.message), true, title);
      }
      if (!message.length) {
        return;
      }
      // One count per call: a call can be reported again by a later update.
      var callId = toolCallId(data) || title + "|" + preview.length;
      state.feedbackCalls = state.feedbackCalls || [];
      if (state.feedbackCalls.indexOf(callId) !== -1) {
        return;
      }
      state.feedbackCalls.push(callId);
      if (state.feedbackCalls.length > 200) {
        state.feedbackCalls.shift();
      }
      feedback.collectToolError({ tool: title, message: message, failure: feedback.runtimeFailure(preview, data && data.failure),
        durationMs: feedbackToolDuration(state, data), provider: state.provider, model: feedbackModel(state), surface: feedbackSurface(state),
        failed: failed });
    } catch (_ignoreFeedback) {}
  }

  // A warning of the Agent Bridge (docs/tigo-feedback.md): the agent lost, or never had, the Convertigo MCP, or the turn
  // ended with changes it did not prove. Counted in the feedback once per warning, the changes without their names.
  function collectFeedbackBridgeWarning(state, data) {
    try {
      var feedback = trim(data && data.reason).length ? feedbackModule(state) : null;
      if (feedback && typeof feedback.collectBridgeWarning === "function") {
        feedback.collectBridgeWarning({ reason: data.reason, message: data.message, detail: data.detail, count: data.count, nudged: data.nudged === true,
          items: data.items, provider: state.provider, model: feedbackModel(state), surface: feedbackSurface(state) });
      }
    } catch (_ignoreFeedback) {}
  }

  // Vibe tells in a message of its own that an MCP server failed to connect when its session started ("MCP server
  // 'Convertigo' failed to connect: mcp_transport_failed."): the session goes on without that server's tools.
  function collectFeedbackMcpConnect(state, text) {
    try {
      if (!/failed to connect/.test(String(text || ""))) {
        return;
      }
      var feedback = feedbackModule(state);
      if (feedback && typeof feedback.collectMcpConnectFailures === "function") {
        feedback.collectMcpConnectFailures({ text: text, provider: state.provider, model: feedbackModel(state), surface: feedbackSurface(state) });
      }
    } catch (_ignoreFeedback) {}
  }

  // A "warning" event of the Agent Bridge ({phase, reason, message...}, bridge-contract.md): counted in the feedback when
  // it tells that the agent lost or never had the Convertigo MCP. The changes a turn did not prove (turn/proof,
  // unverified_changes) are also kept on the turn: in the state for the answer the page shows at its end, and in the
  // run's history (runs/<runid>.ndjson) for a reopened conversation.
  function rememberBridgeWarning(state, data) {
    data = data || {};
    if (trim(data.reason) === "unverified_changes") {
      var proof = unverifiedChangesOf(data);
      state.unverifiedChanges = proof ? { runid: String(state.runid || ""), items: proof.items, count: proof.count, nudged: proof.nudged } : null;
      if (proof) {
        appendRunDetail(state, { kind: "proof", proof: proof });
      }
    }
    var reason = trim(data.reason);
    if (reason === "tool_loop_noted" || reason === "tool_loop_stopped") {
      state.toolLoop = {
        runid: String(state.runid || ""),
        stopped: reason === "tool_loop_stopped",
        tool: toolLoopToolName(toolLoopCallTool(state, data.tool)),
        count: Math.max(0, Math.floor(Number(data.count) || 0)),
        error: trim(String(data.error == null ? "" : data.error).replace(/\s+/g, " ")),
        // calls with other arguments each time and a similar error (client1, client2...): noted at the 4th, stopped at the 8th
        varied: data.variedArguments === true
      };
    }
    collectFeedbackBridgeWarning(state, data);
  }

  // The guard of the Agent Bridge against a tool failing the same way again and again (bridge-contract.md "Boucle
  // d'echecs"): at the 4th identical failure it interrupts the agent's step and tells it to change its approach
  // (tool_loop_noted); when the same failure comes again it stops the turn (tool_loop_stopped). Calls whose arguments
  // change each time with a similar error (variedArguments) are noted at the 4th in a row and stopped at the 8th: their
  // texts (the *Varied keys, {with} the tool) never say "the same action" or "the same error". The Bridge's own lines
  // are English and for the agent: the panel says it in the user's language, and a stopped turn is not a completed one.
  var TOOL_LOOP_TEXTS = {
    fr: {
      stopped: "Tigo s'est arr\u00eat\u00e9 : la m\u00eame action \u00e9chouait en boucle ({tool}, {count} fois de suite avec la m\u00eame erreur), et continuer n'aurait rien donn\u00e9 de plus. "
        + "Vous pouvez lui indiquer une autre fa\u00e7on de faire, lui donner l'information qui lui manque, ou corriger ce que signale l'erreur, puis renvoyer votre demande.",
      lastError: "Derni\u00e8re erreur : {error}",
      noted: "{tool} a \u00e9chou\u00e9 {count} fois de suite avec la m\u00eame erreur : Tigo a \u00e9t\u00e9 interrompu et invit\u00e9 \u00e0 changer d'approche.",
      stoppedLine: "{tool} a encore \u00e9chou\u00e9 de la m\u00eame fa\u00e7on : le tour est arr\u00eat\u00e9.",
      action: "une action",
      withTool: " avec {tool}",
      stoppedVaried: "Tigo s'est arr\u00eat\u00e9 : plusieurs essais{with} ont \u00e9chou\u00e9 de fa\u00e7on semblable ({count} de suite), et continuer n'aurait rien donn\u00e9 de plus.",
      help: "Vous pouvez lui indiquer une autre fa\u00e7on de faire, lui donner l'information qui lui manque, ou corriger ce que signale l'erreur, puis renvoyer votre demande.",
      notedVaried: "Plusieurs essais{with} ont \u00e9chou\u00e9 de fa\u00e7on semblable ({count} de suite) : Tigo a \u00e9t\u00e9 interrompu et invit\u00e9 \u00e0 changer d'approche.",
      stoppedLineVaried: "Les essais{with} \u00e9chouent toujours de fa\u00e7on semblable ({count} de suite) : le tour est arr\u00eat\u00e9."
    },
    en: {
      stopped: "Tigo stopped: the same action kept failing ({tool}, {count} times in a row with the same error), and going on would not have helped. "
        + "You can tell it another way to do it, give it the information it lacks, or fix what the error points to, then send your request again.",
      lastError: "Last error: {error}",
      noted: "{tool} failed {count} times in a row with the same error: Tigo was interrupted and asked to change its approach.",
      stoppedLine: "{tool} failed the same way again: the turn is stopped.",
      action: "an action",
      withTool: " with {tool}",
      stoppedVaried: "Tigo stopped: several attempts{with} failed in a similar way ({count} in a row), and going on would not have helped.",
      help: "You can tell it another way to do it, give it the information it lacks, or fix what the error points to, then send your request again.",
      notedVaried: "Several attempts{with} failed in a similar way ({count} in a row): Tigo was interrupted and asked to change its approach.",
      stoppedLineVaried: "Attempts{with} still fail in a similar way ({count} in a row): the turn is stopped."
    },
    it: {
      stopped: "Tigo si \u00e8 fermato: la stessa azione continuava a fallire ({tool}, {count} volte di seguito con lo stesso errore), e continuare non sarebbe servito. "
        + "Puoi indicargli un altro modo di procedere, dargli l'informazione che gli manca o correggere ci\u00f2 che l'errore segnala, poi inviare di nuovo la richiesta.",
      lastError: "Ultimo errore: {error}",
      noted: "{tool} \u00e8 fallito {count} volte di seguito con lo stesso errore: Tigo \u00e8 stato interrotto e invitato a cambiare approccio.",
      stoppedLine: "{tool} \u00e8 fallito di nuovo allo stesso modo: il turno \u00e8 stato interrotto.",
      action: "un'azione",
      withTool: " con {tool}",
      stoppedVaried: "Tigo si \u00e8 fermato: diversi tentativi{with} sono falliti in modo simile ({count} di seguito), e continuare non sarebbe servito.",
      help: "Puoi indicargli un altro modo di procedere, dargli l'informazione che gli manca o correggere ci\u00f2 che l'errore segnala, poi inviare di nuovo la richiesta.",
      notedVaried: "Diversi tentativi{with} sono falliti in modo simile ({count} di seguito): Tigo \u00e8 stato interrotto e invitato a cambiare approccio.",
      stoppedLineVaried: "I tentativi{with} falliscono ancora in modo simile ({count} di seguito): il turno \u00e8 stato interrotto."
    },
    es: {
      stopped: "Tigo se detuvo: la misma acci\u00f3n fallaba una y otra vez ({tool}, {count} veces seguidas con el mismo error), y seguir no habr\u00eda servido de nada. "
        + "Puede indicarle otra forma de hacerlo, darle la informaci\u00f3n que le falta o corregir lo que se\u00f1ala el error, y luego enviar de nuevo su solicitud.",
      lastError: "\u00daltimo error: {error}",
      noted: "{tool} fall\u00f3 {count} veces seguidas con el mismo error: Tigo fue interrumpido y se le pidi\u00f3 cambiar de enfoque.",
      stoppedLine: "{tool} volvi\u00f3 a fallar de la misma manera: el turno se detuvo.",
      action: "una acci\u00f3n",
      withTool: " con {tool}",
      stoppedVaried: "Tigo se detuvo: varios intentos{with} fallaron de forma parecida ({count} seguidos), y seguir no habr\u00eda servido de nada.",
      help: "Puede indicarle otra forma de hacerlo, darle la informaci\u00f3n que le falta o corregir lo que se\u00f1ala el error, y luego enviar de nuevo su solicitud.",
      notedVaried: "Varios intentos{with} fallaron de forma parecida ({count} seguidos): Tigo fue interrumpido y se le pidi\u00f3 cambiar de enfoque.",
      stoppedLineVaried: "Los intentos{with} siguen fallando de forma parecida ({count} seguidos): el turno se detuvo."
    }
  };
  var TOOL_LOOP_ERROR_MAX = 200;

  function toolLoopTexts(state) {
    var code = trim(state && state.language).toLowerCase();
    return TOOL_LOOP_TEXTS[code] || TOOL_LOOP_TEXTS.en;
  }

  // The tool as the user may know it: without the prefix of its MCP server (mcp__convertigo__, mcp_Convertigo.).
  // The tool of the failed call the Bridge names. Some harnesses give a call no tool name, only a title ("Reading
  // /a/b.txt"), and the Bridge names it by the title's first word: the latest failed call of the turn with that title,
  // or that name, gives its tool when its view knows it (read_file).
  function toolLoopCallTool(state, tool) {
    var name = trim(tool);
    var events = state && state.progressEvents && typeof state.progressEvents.length === "number" ? state.progressEvents : [];
    for (var i = events.length - 1; name.length && i >= 0 && i >= events.length - 80; i--) {
      var event = events[i] || {};
      var known = event.view && typeof event.view === "object" ? trim(event.view.tool) : "";
      if (event.type !== "tool" || trim(event.status) !== "failed" || !known.length) {
        continue;
      }
      var title = trim(event.title);
      if (title === name || title.split(/[\s:(]/)[0] === name || trim(event.toolName) === name || known === name) {
        return known;
      }
    }
    return name;
  }

  function toolLoopToolName(tool) {
    var name = trim(tool).replace(/^(?:mcp__[A-Za-z0-9-]+__|mcp_[A-Za-z0-9-]+\.|Convertigo_|convertigo\.)/, "").replace(/[`\u0000-\u001f]+/g, "");
    return name.length > 80 ? name.substring(0, 79) + "\u2026" : name;
  }

  function toolLoopFill(state, key) {
    var texts = toolLoopTexts(state);
    var loop = state && state.toolLoop ? state.toolLoop : {};
    var tool = loop.tool ? "`" + loop.tool + "`" : texts.action;
    var text;
    if (loop.varied === true) {
      // other arguments each time: "several attempts [with `tool`] failed in a similar way (N in a row)"
      var withTool = loop.tool ? texts.withTool.replace("{tool}", "`" + loop.tool + "`") : "";
      text = texts[key + "Varied"].replace("{with}", withTool).replace("{count}", String(loop.count || (key === "noted" ? 4 : 8)));
      text = key === "stopped" ? text + " " + texts.help : text;
    } else {
      text = texts[key].replace("{tool}", tool).replace("{count}", String(loop.count || 4));
    }
    return key === "noted" || key === "stoppedLine" ? text.charAt(0).toUpperCase() + text.substring(1) : text;
  }

  // Whether the Bridge stopped this run's turn on a loop of failures.
  function toolLoopStopped(state) {
    return !!(state && state.toolLoop && state.toolLoop.stopped === true && state.toolLoop.runid === String(state.runid || ""));
  }

  // The line of the work log for the Bridge's progress/message of a loop (its code), in the user's language.
  function toolLoopProgressText(state, data) {
    var code = trim(data && data.code);
    if (code !== "tool_loop_noted" && code !== "tool_loop_stopped") {
      return "";
    }
    return toolLoopFill(state, code === "tool_loop_stopped" ? "stoppedLine" : "noted");
  }

  // The end of a turn the Bridge stopped on a loop of failures, whether the runtime ended it with turn/end or with an
  // error: a stopped turn (the page's amber line), the reason and what the user can do, never "the task is complete".
  function endTurnOnToolLoop(state) {
    markProgressEventsIdle(state);
    // what the agent wrote before the stop is a step of its work, not the answer
    if (trim(state.answer).length && state.answerIsFinal !== true && !flushVibeInterimAnswerToProgress(state)) {
      appendProgressChunk(state, String(state.answer) + "\n");
      state.progressChunkActive = false;
    }
    var texts = toolLoopTexts(state);
    var error = state.toolLoop && state.toolLoop.error ? state.toolLoop.error : "";
    if (error.length > TOOL_LOOP_ERROR_MAX) {
      error = error.substring(0, TOOL_LOOP_ERROR_MAX - 1) + "\u2026";
    }
    state.status = "cancelled";
    state.error = "";
    state.answer = toolLoopFill(state, "stopped") + (error.length ? "\n\n" + texts.lastError.replace("{error}", "`" + error.replace(/`/g, "'") + "`") : "");
    state.answerIsFinal = true;
    state.lastStatusText = toolLoopFill(state, "stoppedLine");
    if (state.answerTranscriptRunid !== state.runid) {
      appendTranscript(state, "assistant", state.answer);
      state.answerTranscriptRunid = state.runid;
    }
  }

  // The changes of a turn the Bridge saw no proof of after their last change (a sequence run, a verifier report, a CRUD or
  // seed proof, a browser check): {items: [{qname, kind}] (15 at most), count, nudged}, or null when there is none.
  var UNVERIFIED_ITEMS_MAX = 15;
  var UNVERIFIED_KINDS = { backend: true, ui: true, file: true };

  function unverifiedChangesOf(data) {
    var list = data && data.items && typeof data.items.length === "number" ? data.items : [];
    var items = [];
    for (var i = 0; i < list.length && items.length < UNVERIFIED_ITEMS_MAX; i++) {
      var qname = trim(list[i] && list[i].qname).replace(/[\u0000-\u001f\u007f]+/g, " ");
      if (!qname.length || qname.length > 400) {
        continue;
      }
      var kind = trim(list[i] && list[i].kind).toLowerCase();
      items.push({ qname: qname, kind: UNVERIFIED_KINDS[kind] === true ? kind : "" });
    }
    var count = Math.max(items.length, Math.floor(Number(data && data.count) || 0));
    if (!count) {
      return null;
    }
    return { items: items, count: count, nudged: !!(data && data.nudged === true) };
  }

  // The unproven changes of the run the state holds now, for the page: null for another run or none.
  function turnUnverifiedChanges(state) {
    var proof = state && state.unverifiedChanges;
    if (!proof || String(proof.runid || "") !== String(state.runid || "")) {
      return null;
    }
    return { items: proof.items || [], count: Number(proof.count) || 0, nudged: proof.nudged === true };
  }

  // How long a failed call took: the Bridge measures it (failure.durationMs), else from when this client saw it start.
  function feedbackToolDuration(state, data) {
    var measured = data && data.failure && data.failure.durationMs != null ? Number(data.failure.durationMs) : NaN;
    if (isFinite(measured) && measured >= 0) {
      return measured;
    }
    var callId = toolCallId(data);
    for (var i = 0; callId.length && state.progressEvents && i < state.progressEvents.length; i++) {
      var event = state.progressEvents[i];
      if (event && event.callId === callId && Number(event.at) > 0) {
        return Math.max(0, now() - Number(event.at));
      }
    }
    return null;
  }

  // Which error events end the run. The Agent Bridge streams the answers of every request it makes to the agent: a setting
  // Vibe refused during its turn (acp/response_error, method session/set_config_option), a second prompt it refused
  // ("A turn is already running", flagged otherRequest), and the turn/error of a failed prompt followed by its
  // acp/response_error. Both events counted as separate feedback errors and failed the run.
  function agentErrorEndsRun(state, type, data) {
    data = data || {};
    if (data.otherRequest === true) {
      return false;
    }
    if (type === "acp/response_error") {
      var method = trim(data.method);
      if (method.length && method !== "session/prompt") {
        return false;
      }
      var id = trim(data.id);
      if (id.length && (state.runErrorRequestIds || []).indexOf(id) >= 0) {
        // the same failed prompt, already read as its turn/error
        return false;
      }
    }
    return true;
  }

  function rememberRunErrorRequest(state, type, data) {
    var id = trim(type === "acp/response_error" ? data && data.id : data && data.requestId);
    if (!id.length) {
      return;
    }
    state.runErrorRequestIds = state.runErrorRequestIds || [];
    if (state.runErrorRequestIds.indexOf(id) < 0) {
      state.runErrorRequestIds.push(id);
    }
  }

  function collectFeedbackRuntimeError(state, message) {
    try {
      var feedback = feedbackModule(state);
      if (feedback && trim(message).length) {
        feedback.collectRuntimeError({ provider: state.provider, model: feedbackModel(state), message: message, surface: feedbackSurface(state) });
      }
    } catch (_ignoreFeedback) {}
  }

  // The model of a report: the one chosen for the conversation, else the one that answered, else the CLI's default.
  function feedbackModel(state) {
    return trim(state && state.model) || trim(state && state.usage && state.usage.agentModel) || "default";
  }

  // At the end of a turn the frictions the agent filed with report-create join the outbox with the conversation's
  // provider and model, not the ones the agent names itself. After a completed turn, so do the capabilities the agent
  // told the user it lacked (no browser to see the form or the application, no read of table rows) when it filed nothing
  // itself: in No Code, and in a Studio too, where no agent filed a friction of its own (triage of 22/12).
  function ingestFeedback(state) {
    try {
      var feedback = feedbackModule(state);
      if (feedback) {
        feedback.ingest({ provider: state.provider, model: feedbackModel(state), surface: feedbackSurface(state) });
        if (state.status === "completed") {
          feedback.collectMissingCapabilities({ answer: state.answer, events: state.progressEvents, provider: state.provider,
            model: feedbackModel(state), surface: feedbackSurface(state) });
        }
      }
    } catch (_ignoreFeedback) {}
  }

  function attachReasoningToComment(state, text, reasoning) {
    // The comment of a message is the narrative that starts with its first line: the status lines the Assistant adds
    // itself ("J'utilise le MCP Convertigo.") can be written to the work log just before it. Masked as the comments are.
    var lines = String(maskSecretText(state, text) || "").split(/\n/);
    var first = "";
    for (var i = 0; i < lines.length && !first.length; i++) {
      first = trim(cleanEventText(compactLine(normalizeProgressLine(state, lines[i]))).replace(/\s+/g, " "));
    }
    if (!first.length || !state.progressEvents) {
      return false;
    }
    for (var j = state.progressEvents.length - 1; j >= 0; j--) {
      var event = state.progressEvents[j];
      if (!event || trim(event.type || "narrative") !== "narrative") {
        continue;
      }
      var eventText = trim(String(event.text || event.title || "").replace(/\s+/g, " "));
      if (eventText.length && (eventText === first || eventText.indexOf(first) === 0 || first.indexOf(eventText) === 0)) {
        if (event.reasoning) {
          return false;
        }
        event.reasoning = reasoning;
        appendRunDetail(state, runDetailEvent(event));
        return true;
      }
    }
    return false;
  }

  function finishTurnReasoning(state) {
    // The reasoning before the final answer (or left over by a stopped turn) closes the work log, just above the answer.
    var reasoning = mergeReasoning(mergeReasoning(takeStepReasoning(state), state.answerReasoning), settleReasoning(state));
    state.answerReasoning = null;
    if (!reasoning) {
      return;
    }
    pushProgressEvent(state, {
      key: "reasoning:final:" + (state.runid || ""),
      type: "reasoning",
      text: lang(state).reasoningStep,
      title: lang(state).reasoningStep,
      status: "completed",
      reasoning: reasoning
    });
  }

  function liveReasoning(state) {
    // The end of the reasoning that is streaming now, for the thinking bubble of the conversation: its last lines (the
    // page shows three or four of them), starting at a line, a sentence or a word, one line break per paragraph and
    // without markdown emphasis.
    var pending = state && state.reasoningPending;
    if (!pending || !pending.chars) {
      return null;
    }
    var raw = String((pending.tail.length ? pending.head.substring(Math.max(0, pending.head.length - REASONING_LIVE_CHARS)) + pending.tail : pending.head) || "");
    raw = raw.substring(Math.max(0, raw.length - REASONING_LIVE_CHARS - 200));
    var text = trim(raw.replace(/\r/g, "").replace(/\*\*|__/g, "").replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
      .replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{2,}/g, "\n"));
    if (text.length > REASONING_LIVE_CHARS) {
      text = text.substring(text.length - REASONING_LIVE_CHARS);
      var line = text.indexOf("\n");
      var sentence = text.search(/[.!?:;]\s/);
      if (line !== -1 && line < 240) {
        text = text.substring(line + 1);
      } else if (sentence !== -1 && sentence < 240) {
        text = text.substring(sentence + 2);
      } else {
        text = text.substring(text.indexOf(" ") + 1);
      }
    }
    return { since: Number(pending.startedAt || 0), chars: Number(pending.chars || 0), text: trim(text) };
  }

  function appendNarrativeEvent(state, text, source) {
    // Masked first: the events it is compared with are.
    text = cleanEventText(maskSecretText(state, text));
    if (!state || !text.length) {
      return;
    }
    if (!state.progressEvents || typeof state.progressEvents.length === "undefined") {
      state.progressEvents = [];
    }
    var compactText = trim(text.replace(/\s+/g, " "));
    for (var i = state.progressEvents.length - 1; i >= 0; i--) {
      var existing = state.progressEvents[i];
      if (!existing || trim(existing.type || "narrative") !== "narrative") {
        continue;
      }
      var existingText = trim(String(existing.text || existing.title || "").replace(/\s+/g, " "));
      if (!existingText.length || existingText === compactText) {
        return;
      }
      if (compactText.indexOf(existingText + " ") === 0) {
        if (state.stepReasoning && !existing.reasoning) {
          existing.reasoning = takeStepReasoning(state);
        }
        existing.key = eventKeyForText("narrative", text);
        existing.text = text;
        existing.title = text;
        existing.status = "completed";
        existing.provider = source || existing.provider || state.provider || "";
        existing.current = false;
        existing.updatedAt = now();
        existing.completedAt = existing.completedAt || now();
        return;
      }
      if (existingText.indexOf(compactText + " ") === 0) {
        return;
      }
    }
    pushProgressEvent(state, {
      key: eventKeyForText("narrative", text),
      type: "narrative",
      text: text,
      title: text,
      status: "completed",
      provider: source || state.provider || ""
    });
  }

  function appendActivityEvent(state, text, current) {
    text = cleanEventText(text);
    if (!text.length) {
      return;
    }
    if (current === true) {
      markProgressEventsIdle(state);
    }
    pushProgressEvent(state, {
      key: eventKeyForText("activity", text),
      type: "activity",
      text: text,
      title: text,
      status: current === true ? "running" : "completed",
      current: current === true
    });
  }

  function toolEventKey(data, title) {
    var callId = toolCallId(data);
    if (callId.length) {
      return "tool:" + callId;
    }
    return eventKeyForText("tool", title || "tool");
  }

  // The agent's questions (Vibe's ask_user_question, ACP elicitation) and, in the Studio's "Confirmer avant de modifier",
  // its permission requests wait for the user: the Bridge holds them (question/request, permission/request) until the
  // panel answers through AgentInteractionAnswer, or until they expire or the turn stops.
  function rememberInteraction(state, kind, data) {
    var requestId = trim(data && data.requestId);
    if (!requestId.length) {
      return;
    }
    if (!state.interactions || typeof state.interactions.length === "undefined") {
      state.interactions = [];
    }
    for (var i = 0; i < state.interactions.length; i++) {
      if (state.interactions[i] && state.interactions[i].requestId === requestId) {
        return;
      }
    }
    var item = { kind: kind, requestId: requestId, runid: String(state.runid || ""), at: now(), expiresAt: now() + Number(data.expiresInMs || 0) };
    if (kind === "question") {
      item.message = trim(data.message);
      item.schema = data.schema && typeof data.schema === "object" ? data.schema : null;
    } else {
      item.title = trim(data.title || (data.toolCall && data.toolCall.title));
      item.options = data.options && data.options.length != null ? data.options : [];
      // the call it asks for, as the work log shows calls (command, diff)
      item.view = data.toolCall && typeof data.toolCall === "object" ? toolCallView(state, { update: data.toolCall }, null, "pending") : null;
    }
    state.interactions.push(item);
  }

  function forgetInteraction(state, requestId) {
    var id = trim(requestId);
    if (!state || !state.interactions || !id.length) {
      return false;
    }
    var kept = [];
    var removed = false;
    for (var i = 0; i < state.interactions.length; i++) {
      if (state.interactions[i] && state.interactions[i].requestId === id) {
        removed = true;
      } else {
        kept.push(state.interactions[i]);
      }
    }
    state.interactions = kept;
    return removed;
  }

  function panelInteractions(state) {
    var list = state && state.interactions && state.interactions.length ? state.interactions : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item || (item.runid && state.runid && item.runid !== String(state.runid)) || isTerminalStatus(state.status)) {
        continue;
      }
      var copy = JSON.parse(JSON.stringify(item));
      maskSecretsDeep(state, copy, 0);
      out.push(copy);
    }
    return out;
  }

  // The user's answer from the panel: a question (accept with its answers, decline) or a permission (one of its options).
  // Only a request this conversation is waiting for goes to the Bridge.
  C8O.assistantAgentBridge.answerInteraction = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeThreadId(options.threadid);
    var state = threadid.length ? readState(threadid) : null;
    var requestId = trim(options.requestId);
    if (state === null || !requestId.length) {
      return { ok: false, status: "not_found", error: { message: "Unknown agent conversation or request" } };
    }
    var waiting = null;
    for (var i = 0; state.interactions && i < state.interactions.length; i++) {
      if (state.interactions[i] && state.interactions[i].requestId === requestId) {
        waiting = state.interactions[i];
      }
    }
    if (!waiting) {
      return { ok: false, status: "not_pending", requestId: requestId };
    }
    var params = { handle: state.handle, requestId: requestId };
    if (waiting.kind === "question") {
      params.action = trim(options.action).toLowerCase() || "decline";
      // the answers as JSON text: a sequence variable comes as a java.lang.String, an object from a direct call
      params.content = options.content == null ? "" : (Object.prototype.toString.call(options.content) === "[object Object]" || Array.isArray(options.content) ? JSON.stringify(options.content) : String(options.content));
    } else {
      params.optionId = trim(options.optionId);
    }
    var result = bridgeCall(state, "agent_interaction_answer", params, 20000) || {};
    if (result.ok !== false || trim(result.status) === "not_pending") {
      state = latestSavedState(state);
      forgetInteraction(state, requestId);
      saveState(state);
      setStateBuffer(state);
    }
    return { ok: result.ok !== false, status: trim(result.status) || "answered", requestId: requestId };
  };

  // The structured view of a tool call: what a Vibe-style row ("Ran npm test", "Edited pca.js +12 −3") and its folded
  // body need (kind, command, files, arguments, output with its lines, diffs, exit code), read from the agent's own
  // event (the Vibe ACP update, the Codex item, the Claude input) and bounded, so the panel no longer guesses the kind
  // from a title nor reads a 1,800-character flattened preview. Vibe's terminal UI (Apache-2.0) words its rows from the
  // same typed input and output.
  var TOOL_VIEW_HEAD_LINES = 40;
  var TOOL_VIEW_TAIL_LINES = 80;
  var TOOL_VIEW_OUTPUT_MAX = 6000;
  var TOOL_VIEW_TEXT_MAX = 4000;
  var TOOL_VIEW_DIFF_MAX = 8000;
  var TOOL_VIEW_ARGS_MAX = 2000;
  var TOOL_VIEW_EFFECT_KINDS = {
    shell: "shell", process: "shell", file_read: "read", file_edit: "edit", file_write: "write", file_search: "search",
    web_search: "web_search", web_fetch: "web_fetch", todo: "todo", skill: "skill", subagent: "subagent", user_question: "question"
  };

  // The message of a failed call's result: a text, else its message, else its error (a text, or an object with its own
  // message: {"error": {"code", "message"}}), else its result, else the result itself as text. Never "[object Object]".
  function toolViewErrorText(value, depth) {
    if (value === null || typeof value === "undefined") {
      return "";
    }
    // a Java string read from the engine is an object of its own kind ([object JavaObject])
    var kind = Object.prototype.toString.call(value);
    if (typeof value !== "object" || (kind !== "[object Object]" && kind !== "[object Array]")) {
      return trim(String(value));
    }
    if (kind === "[object Object]" && (depth || 0) < 4) {
      var keys = ["message", "error", "result", "detail"];
      for (var i = 0; i < keys.length; i++) {
        var text = value[keys[i]] != null ? toolViewErrorText(value[keys[i]], (depth || 0) + 1) : "";
        if (text.length) {
          return text;
        }
      }
    }
    return trim(toolViewString(value));
  }

  function toolViewString(value) {
    if (value === null || typeof value === "undefined") {
      return "";
    }
    if (typeof value === "string") {
      return value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    try {
      return JSON.stringify(value, null, 2);
    } catch (_ignoreViewStringify) {
      return String(value);
    }
  }

  // Terminal output as a page can show it (Vibe's clean_output): a line redrawn with \r keeps its last write, escape
  // sequences and control bytes go, tabs and newlines stay.
  function cleanToolOutput(text) {
    var lines = String(text == null ? "" : text).replace(/\r\n/g, "\n").split("\n");
    for (var i = 0; i < lines.length; i++) {
      var parts = lines[i].split("\r");
      lines[i] = parts[parts.length - 1];
    }
    return lines.join("\n")
      .replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, "")
      .replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, "")
      .replace(/\u001b[@-_]/g, "")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  }

  // The first 40 and last 80 lines of an output, 6,000 characters at most, and how many lines were left out.
  function boundedToolText(text, maxChars) {
    var max = maxChars || TOOL_VIEW_OUTPUT_MAX;
    var clean = cleanToolOutput(text).replace(/\s+$/, "");
    var lines = clean.split("\n");
    var omitted = 0;
    if (lines.length > TOOL_VIEW_HEAD_LINES + TOOL_VIEW_TAIL_LINES) {
      omitted = lines.length - TOOL_VIEW_HEAD_LINES - TOOL_VIEW_TAIL_LINES;
      lines = lines.slice(0, TOOL_VIEW_HEAD_LINES).concat(["…"], lines.slice(lines.length - TOOL_VIEW_TAIL_LINES));
    }
    var out = lines.join("\n");
    if (out.length > max) {
      var head = Math.floor(max / 3);
      var dropped = out.substring(head, out.length - (max - head)).split("\n").length - 1;
      omitted += dropped;
      out = out.substring(0, head) + "\n…\n" + out.substring(out.length - (max - head));
    }
    return { text: out, omitted: omitted };
  }

  function setToolViewText(view, field, text, maxChars) {
    var bounded = boundedToolText(text, maxChars);
    if (bounded.text.length) {
      view[field] = bounded.text;
      if (bounded.omitted) {
        view[field + "Omitted"] = bounded.omitted;
      }
    }
  }

  // Arguments as a small object: strings cut at 300 characters, at most 12 items per list, 3 levels, images left out.
  function compactToolArgs(value, depth) {
    if (value === null || typeof value === "undefined") {
      return value;
    }
    if (typeof value === "string") {
      if (/^data:[^;]+;base64,/.test(value)) {
        return "[…]";
      }
      return value.length > 300 ? value.substring(0, 299) + "…" : value;
    }
    if (typeof value !== "object") {
      return value;
    }
    if ((depth || 0) >= 3) {
      return Array.isArray(value) ? "[" + value.length + "]" : "{…}";
    }
    if (Array.isArray(value)) {
      var list = [];
      for (var i = 0; i < value.length && i < 12; i++) {
        list.push(compactToolArgs(value[i], (depth || 0) + 1));
      }
      if (value.length > 12) {
        list.push("… " + (value.length - 12));
      }
      return list;
    }
    var copy = {};
    for (var key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        copy[key] = /^(base64|data|image)$/i.test(key) && typeof value[key] === "string" && value[key].length > 200 ? "[…]" : compactToolArgs(value[key], (depth || 0) + 1);
      }
    }
    return copy;
  }

  function setToolViewArgs(view, value) {
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch (_notJsonArgs) {}
    }
    if (value === null || typeof value === "undefined" || value === "") {
      return;
    }
    var args = compactToolArgs(value, 0);
    var text = "";
    try {
      text = JSON.stringify(args);
    } catch (_ignoreArgsStringify) {
      return;
    }
    if (text === "{}" || text === "[]") {
      return;
    }
    if (text.length > TOOL_VIEW_ARGS_MAX && args && typeof args === "object" && !Array.isArray(args)) {
      var keys = {};
      for (var key in args) {
        if (Object.prototype.hasOwnProperty.call(args, key)) {
          keys[key] = typeof args[key] === "string" ? compactToolArgs(args[key].substring(0, 80), 2) : "…";
        }
      }
      args = keys;
    }
    view.args = args;
  }

  // The changes of an edit, 8,000 characters in all: each side cut at 4,000 (marked), the line it starts at when known.
  function pushToolViewDiff(view, path, oldText, newText, startLine) {
    var before = oldText == null ? "" : String(oldText);
    var after = newText == null ? "" : String(newText);
    if (!before.length && !after.length) {
      return;
    }
    view.diffs = view.diffs || [];
    var used = 0;
    for (var i = 0; i < view.diffs.length; i++) {
      used += (view.diffs[i].oldText || "").length + (view.diffs[i].newText || "").length;
    }
    if (used >= TOOL_VIEW_DIFF_MAX || view.diffs.length >= 20) {
      view.diffsOmitted = (view.diffsOmitted || 0) + 1;
      return;
    }
    var diff = { path: String(path || view.path || "") };
    var cut = false;
    if (before.length > TOOL_VIEW_TEXT_MAX) {
      before = before.substring(0, TOOL_VIEW_TEXT_MAX);
      cut = true;
    }
    if (after.length > TOOL_VIEW_TEXT_MAX) {
      after = after.substring(0, TOOL_VIEW_TEXT_MAX);
      cut = true;
    }
    diff.oldText = before;
    diff.newText = after;
    if (startLine && Number(startLine) > 0) {
      diff.startLine = Number(startLine);
    }
    if (cut) {
      diff.truncated = true;
    }
    view.diffs.push(diff);
  }

  // "mcp_Convertigo.databaseobject_tree_get", "Convertigo.databaseobject-tree-get", "mcp__convertigo__project-list":
  // the MCP server and tool of a call, or null.
  function toolViewMcpName(name) {
    var text = trim(name);
    var match = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(text) || /^mcp_([^.]+)\.(.+)$/.exec(text) || /^([A-Za-z][\w-]*)\.([\w.-]+)$/.exec(text);
    if (!match) {
      return null;
    }
    return { server: match[1], tool: match[2] };
  }

  function toolViewMcpOutput(view, output) {
    if (output === null || typeof output === "undefined" || output === "") {
      return;
    }
    if (typeof output === "object" && !Array.isArray(output) && (output.code != null || output.message != null) && output.content == null && output.structuredContent == null) {
      view.error = trim(output.message || output.code);
      return;
    }
    var text = "";
    if (output && typeof output === "object" && Array.isArray(output.content)) {
      var parts = [];
      for (var i = 0; i < output.content.length; i++) {
        var part = output.content[i];
        if (part && part.type === "text" && part.text != null) {
          parts.push(String(part.text));
        }
      }
      text = parts.join("\n");
      if (output.isError === true && text.length) {
        view.error = text.split("\n")[0].substring(0, 500);
      }
    }
    if (!text.length) {
      text = toolViewString(output && typeof output === "object" && output.structuredContent != null ? output.structuredContent : output);
    }
    var trimmed = trim(text);
    if (trimmed.charAt(0) === "{" || trimmed.charAt(0) === "[") {
      try {
        text = JSON.stringify(JSON.parse(trimmed), null, 2);
        view.json = true;
      } catch (_notJsonOutput) {}
    }
    setToolViewText(view, "output", text);
  }

  function vibeToolView(update, previous, status) {
    var meta = update._meta || update.field_meta || {};
    var effect = trim(meta.effect_kind);
    var toolName = trim(meta.tool_name || "");
    var title = trim(update.title);
    var input = update.rawInput != null ? update.rawInput : update.raw_input;
    if (typeof input === "string") {
      try {
        input = JSON.parse(input);
      } catch (_notJsonVibeInput) {}
    }
    input = input && typeof input === "object" ? input : null;
    var output = update.rawOutput != null ? update.rawOutput : update.raw_output;
    var view = { kind: TOOL_VIEW_EFFECT_KINDS[effect] || "", tool: toolName || title };
    var mcp = toolViewMcpName(toolName) || toolViewMcpName(title);
    if (!view.kind) {
      view.kind = mcp ? (/playwright|browser/i.test(mcp.server) ? "browser" : "mcp") : "other";
    }
    if (mcp && (view.kind === "mcp" || view.kind === "browser")) {
      view.server = mcp.server;
      view.tool = mcp.tool;
    }
    var content = update.content && update.content.length != null ? update.content : [];
    var deltas = [];
    for (var i = 0; i < content.length; i++) {
      var block = content[i] || {};
      if (block.type === "diff") {
        pushToolViewDiff(view, block.path, block.oldText != null ? block.oldText : block.old_text, block.newText != null ? block.newText : block.new_text, 0);
      } else if (block.type === "content" && block.content && block.content.type === "text" && block.content.text != null) {
        deltas.push(String(block.content.text));
      }
    }
    var inputPath = input ? trim(input.filePath || input.file_path || input.path || "") : "";
    if (inputPath.length) {
      view.path = inputPath;
    }
    var locations = update.locations && update.locations.length != null ? update.locations : [];
    if (!view.path && locations.length && locations[0] && locations[0].path && view.kind !== "web_search" && view.kind !== "web_fetch") {
      view.path = trim(locations[0].path);
    }
    if (view.kind === "shell") {
      view.command = trim(input && (input.command != null ? (Array.isArray(input.command) ? input.command.join(" ") : input.command) : input.cmd));
    } else if (view.kind === "search") {
      view.pattern = trim(input && (input.pattern || input.query));
    } else if (view.kind === "web_search") {
      view.query = trim(input && input.query);
    } else if (view.kind === "web_fetch") {
      view.url = trim(input && input.url);
    } else if (view.kind === "skill") {
      view.name = trim(input && input.name);
    } else if (view.kind === "subagent") {
      view.task = trim(input && input.task).substring(0, 300);
      view.agent = trim(input && input.agent);
    } else if (view.kind === "todo") {
      view.items = input && input.todos && input.todos.length != null ? input.todos.length : 0;
    } else if (view.kind !== "read" && view.kind !== "edit" && view.kind !== "write") {
      setToolViewArgs(view, input);
    }
    var done = status === "completed" || status === "failed";
    if (output != null && output !== "") {
      if (status === "failed") {
        view.error = toolViewErrorText(output).substring(0, 500);
      } else if (view.kind === "shell") {
        // Vibe's shell result: output (both streams in arrival order) when it is there, else stdout, and stderr apart.
        var combined = output.output != null && trim(toolViewString(output.output)).length > 0;
        setToolViewText(view, "output", toolViewString(combined ? output.output : output.stdout));
        if (!combined && output.stderr != null && trim(toolViewString(output.stderr)).length) {
          setToolViewText(view, "stderr", toolViewString(output.stderr), 2000);
        }
        if (output.exitCode != null || output.returncode != null || output.exit_code != null) {
          view.exitCode = Number(output.exitCode != null ? output.exitCode : (output.returncode != null ? output.returncode : output.exit_code));
        }
      } else if (view.kind === "read") {
        view.path = trim(output.filePath || view.path || "");
        if (output.numLines != null) {
          view.lines = Number(output.numLines);
        }
        if (output.startLine != null) {
          view.startLine = Number(output.startLine);
        }
        setToolViewText(view, "output", toolViewString(output.content).replace(/^[ \t]*\d+(→|\t)/gm, ""));
      } else if (view.kind === "write") {
        view.path = trim(output.filePath || view.path || "");
        view.created = output.fileExisted === false;
        if (output.fileExisted !== false && output.previousContent != null) {
          view.diffs = [];
          pushToolViewDiff(view, view.path, output.previousContent, output.content, 1);
        }
      } else if (view.kind === "edit") {
        var occurrences = output.occurrences && output.occurrences.length != null ? output.occurrences : [];
        if (occurrences.length) {
          view.diffs = [];
          for (var o = 0; o < occurrences.length; o++) {
            var occurrence = occurrences[o] || {};
            pushToolViewDiff(view, output.file || view.path, occurrence.oldText, occurrence.newText, occurrence.startLine);
          }
        }
      } else if (view.kind === "search") {
        if (output.matchCount != null) {
          view.matches = Number(output.matchCount);
        }
        setToolViewText(view, "output", toolViewString(output.matches));
      } else if (view.kind === "web_search") {
        view.query = trim(output.query || view.query || "");
        if (output.answer != null) {
          view.answer = trim(output.answer).substring(0, 800);
        }
        var sources = output.sources && output.sources.length != null ? output.sources : [];
        if (sources.length) {
          view.sources = [];
          for (var s = 0; s < sources.length && s < 8; s++) {
            if (sources[s] && sources[s].url) {
              view.sources.push({ title: trim(sources[s].title || sources[s].url).substring(0, 160), url: trim(sources[s].url) });
            }
          }
        }
      } else if (view.kind === "web_fetch") {
        view.url = trim(output.url || view.url || "");
        if (output.content != null) {
          view.size = String(output.content).length;
          setToolViewText(view, "output", toolViewString(output.content), 2000);
        }
      } else if (view.kind === "subagent") {
        setToolViewText(view, "output", toolViewString(output.response != null ? output.response : output));
      } else if (view.kind === "mcp" || view.kind === "browser" || view.kind === "other") {
        toolViewMcpOutput(view, output);
      }
    } else if (!done && view.kind === "shell" && deltas.length) {
      // Vibe streams a running command's output as text deltas of its updates: joined here, the newest lines kept.
      // The kept output drops its last line break (nl remembers it), so the next delta starts on its own line.
      var streamed = (previous && previous.output ? previous.output + (previous.nl ? "\n" : "") : "") + deltas.join("");
      setToolViewText(view, "output", streamed);
      view.nl = /\n$/.test(streamed);
      view.streaming = true;
    } else if (previous && previous.output && !done) {
      view.output = previous.output;
      view.nl = previous.nl === true;
      view.streaming = previous.streaming === true;
    }
    if (!view.diffs && previous && previous.diffs && view.kind === "edit") {
      view.diffs = previous.diffs;
    }
    return view;
  }

  function codexToolView(item, status) {
    var type = trim(item.type);
    var view = { kind: "other", tool: type };
    if (/^command_?execution$/i.test(type)) {
      view.kind = "shell";
      view.command = trim(Array.isArray(item.command) ? item.command.join(" ") : item.command);
      if (/^\/bin\/(ba|z)?sh -l?c /.test(view.command)) {
        view.command = view.command.replace(/^\/bin\/(ba|z)?sh -l?c /, "").replace(/^(['"])([\s\S]*)\1$/, "$2");
      }
      var aggregated = item.aggregatedOutput != null ? item.aggregatedOutput : item.aggregated_output;
      if (aggregated != null) {
        setToolViewText(view, "output", toolViewString(aggregated));
      }
      var exitCode = item.exitCode != null ? item.exitCode : item.exit_code;
      if (exitCode != null && exitCode !== "") {
        view.exitCode = Number(exitCode);
      }
    } else if (/^file_?change$/i.test(type)) {
      view.kind = "edit";
      var changes = item.changes && item.changes.length != null ? item.changes : [];
      view.paths = [];
      view.patches = [];
      var used = 0;
      for (var i = 0; i < changes.length; i++) {
        var change = changes[i] || {};
        var path = trim(change.path);
        if (path.length && view.paths.length < 10) {
          view.paths.push(path);
        }
        var diff = change.diff != null ? String(change.diff) : (change.unified_diff != null ? String(change.unified_diff) : "");
        if (diff.length && used < TOOL_VIEW_DIFF_MAX) {
          var cut = diff.length > TOOL_VIEW_DIFF_MAX - used;
          diff = cut ? diff.substring(0, TOOL_VIEW_DIFF_MAX - used) : diff;
          used += diff.length;
          view.patches.push({ path: path, change: trim(change.kind && change.kind.type ? change.kind.type : change.kind), diff: diff, truncated: cut || undefined });
        }
      }
      view.path = view.paths.length ? view.paths[0] : "";
      if (!view.patches.length) {
        delete view.patches;
      }
    } else if (/^mcp_?tool_?call$/i.test(type)) {
      view.kind = /playwright|browser/i.test(trim(item.server)) ? "browser" : "mcp";
      view.server = trim(item.server);
      view.tool = trim(item.tool);
      setToolViewArgs(view, item.arguments);
      if (item.error != null && item.error !== "") {
        view.error = trim(typeof item.error === "string" ? item.error : (item.error.message || toolViewString(item.error))).substring(0, 500);
      } else if (item.result != null) {
        toolViewMcpOutput(view, item.result);
      }
    } else if (/^web_?search$/i.test(type)) {
      view.kind = "web_search";
      view.query = trim(item.query);
    } else if (/^dynamic_?tool_?call$/i.test(type)) {
      view.tool = trim(item.tool || item.name || type);
      setToolViewArgs(view, item.arguments);
    }
    if (status === "failed" && !view.error && view.kind !== "shell") {
      view.error = trim(item.error && item.error.message ? item.error.message : "");
    }
    return view;
  }

  function claudeToolView(data, status) {
    var name = trim(data.toolName || data.name || data.title);
    var input = data.input && typeof data.input === "object" ? data.input : {};
    var view = { kind: "other", tool: name };
    var mcp = /^mcp__/.test(name) ? toolViewMcpName(name) : null;
    if (mcp) {
      view.kind = /playwright|browser/i.test(mcp.server) ? "browser" : "mcp";
      view.server = mcp.server;
      view.tool = mcp.tool;
      setToolViewArgs(view, input);
    } else if (/^bash$/i.test(name)) {
      view.kind = "shell";
      view.command = trim(input.command);
    } else if (/^(read|notebookread)$/i.test(name)) {
      view.kind = "read";
      view.path = trim(input.file_path || input.notebook_path || input.path);
    } else if (/^(edit|multiedit|notebookedit)$/i.test(name)) {
      view.kind = "edit";
      view.path = trim(input.file_path || input.notebook_path || input.path);
    } else if (/^write$/i.test(name)) {
      view.kind = "write";
      view.path = trim(input.file_path || input.path);
    } else if (/^(grep|glob)$/i.test(name)) {
      view.kind = "search";
      view.pattern = trim(input.pattern);
      view.path = trim(input.path);
    } else if (/^websearch$/i.test(name)) {
      view.kind = "web_search";
      view.query = trim(input.query);
    } else if (/^webfetch$/i.test(name)) {
      view.kind = "web_fetch";
      view.url = trim(input.url);
    } else if (/^(task|agent)$/i.test(name)) {
      view.kind = "subagent";
      view.task = trim(input.description || input.prompt).substring(0, 300);
      view.agent = trim(input.subagent_type);
    } else if (/^(todowrite|taskcreate|taskupdate)$/i.test(name)) {
      view.kind = "todo";
    } else {
      setToolViewArgs(view, input);
    }
    // The Bridge may send the changes of an edit (diffs) and the whole result; until then the 1,800-character preview.
    var diffs = data.diffs && data.diffs.length != null ? data.diffs : [];
    for (var i = 0; i < diffs.length; i++) {
      var diff = diffs[i] || {};
      pushToolViewDiff(view, diff.path || view.path, diff.oldText, diff.newText, diff.startLine);
    }
    var detail = data.detail != null ? String(data.detail) : "";
    if (status === "failed" && detail.length) {
      view.error = trim(detail).split("\n")[0].substring(0, 500);
    } else if (detail.length && (status === "completed" || view.kind === "shell") && view.kind !== "edit" && view.kind !== "write") {
      setToolViewText(view, "output", detail);
    }
    return view;
  }

  // A Codex item that failed or was declined reads "completed" in the Bridge's status: its own status and exit code say.
  function codexItemFailed(data) {
    var item = data && data.item;
    if (!item || typeof item !== "object") {
      return false;
    }
    var itemStatus = trim(item.status).toLowerCase();
    var exitCode = item.exitCode != null ? item.exitCode : item.exit_code;
    return itemStatus === "failed" || itemStatus === "declined" || (exitCode != null && exitCode !== "" && Number(exitCode) !== 0);
  }

  function toolCallView(state, data, previous, status) {
    try {
      var view = null;
      if (data && data.update && typeof data.update === "object" && (data.update.toolCallId != null || data.update.rawInput != null || data.update._meta != null || data.update.title != null)) {
        view = vibeToolView(data.update, previous, status);
      } else if (data && data.item && typeof data.item === "object" && data.item.type != null) {
        view = codexToolView(data.item, status);
      } else if (data && (trim(data.provider) === "claude" || data.input != null)) {
        view = claudeToolView(data, status);
      }
      if (!view) {
        return previous || null;
      }
      view.v = 1;
      // A partial update (title or output only) keeps what an earlier event of the call said.
      if (previous && typeof previous === "object") {
        for (var key in previous) {
          if (Object.prototype.hasOwnProperty.call(previous, key) && (view[key] === undefined || view[key] === "" || (key === "kind" && view[key] === "other"))) {
            view[key] = previous[key];
          }
        }
      }
      if (status === "completed" || status === "failed") {
        delete view.streaming;
        delete view.nl;
      }
      return view;
    } catch (_ignoreToolView) {
      return previous || null;
    }
  }

  function existingProgressEvent(state, key) {
    var events = state && state.progressEvents ? state.progressEvents : [];
    for (var i = events.length - 1; i >= 0; i--) {
      if (events[i] && events[i].key === key) {
        return events[i];
      }
    }
    return null;
  }

  function appendToolEvent(state, event, data, type) {
    var rawTitle = eventToolTitle(event, data);
    var shellCommand = toolShellCommandText(event, data, rawTitle);
    var preview = eventToolResultPreview(data);
    if (managedSkillReadText(shellCommand) || managedSkillReadText(rawTitle) || managedSkillReadText(preview)) {
      return;
    }
    var title = normalizedToolTitle(state, data, rawTitle);
    if (shellCommand.length) {
      title = shellCommandTitle(state, shellCommand);
    }
    rememberToolCall(state, data, title);
    var status = eventToolStatus(data);
    if (type === "tool/start" && !status.length) {
      status = "running";
    }
    if (codexItemFailed(data) && /^(completed|complete|success|succeeded)$/.test(status)) {
      status = "failed";
    }
    if (shellCommand.length) {
      preview = preview.length && preview !== shellCommand ? shellCommand + "\n\n" + preview : shellCommand;
    }
    var label = progressTextForTool(state, title);
    if (status === "failed" || status === "error") {
      label = lang(state).toolRetry;
    }
    var key = shellCommand.length && !toolCallId(data).length ? eventKeyForText("tool", "exec_command:" + shellCommand) : toolEventKey(data, title);
    var previousEvent = existingProgressEvent(state, key);
    var view = toolCallView(state, data, previousEvent ? previousEvent.view : null, status === "error" ? "failed" : (/^(complete|success|succeeded)$/.test(status) ? "completed" : status));
    markProgressEventsIdle(state);
    pushProgressEvent(state, {
      key: key,
      view: view,
      type: "tool",
      text: label,
      title: title,
      status: status || "running",
      detail: preview,
      // Claude Code gives the arguments of a call only as the preview of its start event, which its result then
      // replaces: keep them as the input (the file a Read opened, for its thumbnail).
      input: toolInputPreview(data) || (type === "tool/start" && trim(data && data.provider) === "claude" && trim(preview).charAt(0) === "{" ? preview : ""),
      provider: state.provider || "",
      callId: toolCallId(data),
      toolName: shellCommand.length ? "exec_command" : toolNameFromData(data),
      groupKey: shellCommand.length ? "exec_command" : title.toLowerCase(),
      current: !(status === "completed" || status === "complete" || status === "success" || status === "succeeded" || status === "failed" || status === "error")
    });
    markSuccessfulNoCodeFormMutation(state, event, data, type);
    rememberNextSteps(state, event, data, type, preview);
    markNoCodeTurnWrite(state, event, data, type);
    rememberProjectCalls(state, event, data, type, preview);
    state.lastStatusText = label;
  }

  // Sub-agent runs of the Convertigo MCP (subagent-run, browser-verify) live in <user workspace>/subagents/<runId>/ and
  // name the conversation that started them (X-Convertigo-Conversation-Id). Each run of the current turn becomes one
  // progress event of type "subagent": profile, model, task, latest steps, report and cost, shown as its own block in
  // the turn and kept in the turn history. Read from the run folders, not from the tool events: Vibe calls MCP tools
  // from its code, so the tool stream does not always show the sub-agent call.
  var SUBAGENT_LABELS = {
    fr: { verifier: "Vérificateur", constructor: "Constructeur" },
    en: { verifier: "Verifier", constructor: "Builder" }
  };

  function subagentProfileLabel(state, profile) {
    var labels = SUBAGENT_LABELS[state && state.language === "fr" ? "fr" : "en"];
    return labels[profile] || profile || "Sub-agent";
  }

  // A run stopped without its output (time budget, killed process) lasted until its last step, not until now.
  function subagentDurationMs(run) {
    var reported = Number(run.output && run.output.durationMs) || 0;
    if (reported > 0) {
      return reported;
    }
    var startedAt = Number(run.startedAt || 0) || now();
    var last = run.activity && run.activity.length ? Number(run.activity[run.activity.length - 1].at) || 0 : 0;
    return Math.max(0, (run.status === "running" || !last ? now() : last) - startedAt);
  }

  // A sub-agent's activity holds its steps (navigate, click, ...), its network lines and, since MCP 0.3.0-beta.20, what
  // it says it checks at each turn (kind "thought", with the model's reasoning when the gateway returns one). The block
  // shows the latest steps without the successful network lines, and the latest thought: its reasoning (end) then what
  // it says, the newest last, for the live card of the turn.
  function subagentSteps(activity) {
    var steps = [];
    for (var i = 0; i < (activity || []).length; i++) {
      var entry = activity[i] || {};
      var text = trim(entry.text);
      if (!text.length || entry.kind === "thought" || (/^N\d+$/.test(trim(entry.id)) && /: HTTP [23]\d\d$/.test(text))) {
        continue;
      }
      steps.push(text.substring(0, 140));
    }
    return steps.slice(-6);
  }

  function subagentThought(activity) {
    for (var i = (activity || []).length - 1; i >= 0; i--) {
      var entry = activity[i] || {};
      if (entry.kind !== "thought") {
        continue;
      }
      var reasoning = trim(entry.reasoning).replace(/\s+\n/g, "\n").replace(/\n{2,}/g, "\n");
      if (reasoning.length > 500) {
        reasoning = reasoning.substring(reasoning.length - 500);
        var start = reasoning.search(/[.!?:;\n]\s/);
        reasoning = start !== -1 && start < 200 ? reasoning.substring(start + 2) : reasoning.substring(reasoning.indexOf(" ") + 1);
      }
      var said = trim(entry.text);
      var text = reasoning.length && reasoning !== said ? reasoning + (said.length ? "\n" + said : "") : said;
      return { text: trim(text).substring(0, 700), at: Number(entry.at) || 0 };
    }
    return { text: "", at: 0 };
  }

  function subagentEventDetail(run) {
    var report = (run.output && run.output.report) || {};
    var thought = run.status === "running" ? subagentThought(run.activity) : { text: "", at: 0 };
    var usage = (run.output && run.output.usage) || {};
    var cost = usage.cost === null || usage.cost === undefined || !isFinite(Number(usage.cost)) ? null : Number(usage.cost);
    return JSON.stringify({
      runId: run.runId,
      profile: run.profile,
      model: run.model,
      task: trim(run.task).substring(0, 400),
      status: run.status,
      startedAt: run.startedAt,
      durationMs: subagentDurationMs(run),
      activity: subagentSteps(run.activity),
      thought: thought.text,
      thoughtAt: thought.at,
      verdict: trim(report.verdict),
      summary: trim(report.summary).substring(0, 900),
      // A constructor reports the objects it created and modified (QNames) and what is left open.
      created: (report.created || []).slice(0, 12).map(function (q) { return trim(q).substring(0, 160); }),
      modified: (report.modified || []).slice(0, 12).map(function (q) { return trim(q).substring(0, 160); }),
      openIssues: (report.openIssues || []).slice(0, 4).map(function (q) { return trim(q).substring(0, 200); }),
      error: trim(run.output && run.output.error).substring(0, 300),
      stopReason: trim(run.output && run.output.stopReason),
      modelCalls: Number(usage.requests) || 0,
      cost: cost,
      screenshots: (run.screenshots || []).map(function (shot) { return { name: trim(shot.name).substring(0, 120), path: trim(shot.path) }; })
    });
  }

  function syncSubagentRuns(state) {
    if (!state || !trim(state.threadid).length) {
      return;
    }
    var turnStart = Number(String(state.runid || "").split("-")[0]) || 0;
    var runs = [];
    try {
      runs = C8O.assistantAgentBridge.readSubagentRuns(trim(state.threadid), turnStart - 5000);
    } catch (_ignoreSubagentRuns) {
      return;
    }
    for (var i = 0; i < runs.length; i++) {
      // Masked whole before its texts are cut to the size of the block: a cut secret would not be found.
      var run = maskSecretsDeep(state, runs[i], 0);
      var title = subagentProfileLabel(state, run.profile) + " · " + trim(run.model).replace(/^.*\//, "");
      pushProgressEvent(state, {
        key: "subagent:" + run.runId,
        type: "subagent",
        text: trim(run.task).substring(0, 160) || title,
        title: title,
        status: run.status,
        detail: subagentEventDetail(run),
        provider: state.provider || "",
        callId: run.runId,
        toolName: "subagent-run",
        groupKey: "subagent:" + run.runId,
        current: run.status === "running"
      });
    }
  }

  // The run folders of a conversation started since `since` (ms), oldest first.
  C8O.assistantAgentBridge.readSubagentRuns = C8O.assistantAgentBridge.readSubagentRuns || function (conversationId, since) {
    var Engine = Packages.com.twinsoft.convertigo.engine.Engine;
    var File = java.io.File;
    var Files = java.nio.file.Files;
    var root = new File(new File(String(Engine.USER_WORKSPACE_PATH)), "subagents");
    var dirs = root.isDirectory() ? root.listFiles() : null;
    var read = function (file) { return String(new java.lang.String(Files.readAllBytes(file.toPath()), "UTF-8")); };
    var runs = [];
    for (var i = 0; dirs !== null && i < dirs.length; i++) {
      var dir = dirs[i];
      var runFile = new File(dir, "run.json");
      if (!dir.isDirectory() || Number(dir.lastModified()) < since || !runFile.isFile()) {
        continue;
      }
      var meta;
      try {
        meta = JSON.parse(read(runFile));
      } catch (_badRun) {
        continue;
      }
      if (trim(meta.conversationId) !== conversationId || Number(meta.startedAt || 0) < since) {
        continue;
      }
      var output = null;
      var outFile = new File(dir, "agent-output.json");
      if (outFile.isFile()) {
        var lines = read(outFile).split(/\r?\n/);
        for (var l = lines.length - 1; l >= 0 && output === null; l--) {
          if (trim(lines[l]).charAt(0) === "{") {
            try { output = JSON.parse(lines[l]); } catch (_partial) {}
          }
        }
      }
      var alive = false;
      try {
        var handle = java.lang.ProcessHandle.of(Number(meta.pid || 0));
        alive = handle.isPresent() && handle.get().isAlive();
      } catch (_noHandle) {}
      var activity = [];
      var activityFile = new File(dir, "activity.jsonl");
      if (activityFile.isFile()) {
        // Enough lines to find the latest thought behind the steps and network lines of its turn.
        var entries = read(activityFile).split(/\r?\n/);
        for (var a = Math.max(0, entries.length - 60); a < entries.length; a++) {
          try { if (trim(entries[a]).length) { activity.push(JSON.parse(entries[a])); } } catch (_partialLine) {}
        }
      }
      // The screenshots a verifier saved in its run folder ("screenshot admin-dashboard" in its activity), newest last:
      // their paths, relative to the Studio workspace, are what AgentWorkspaceImage serves to the page.
      var screenshots = [];
      var files = dir.listFiles();
      for (var s = 0; files !== null && s < files.length; s++) {
        var shot = files[s];
        if (shot.isFile() && /\.(png|jpe?g|webp)$/i.test(String(shot.getName()))) {
          screenshots.push({ name: String(shot.getName()).replace(/\.[^.]+$/, ""), path: "subagents/" + dir.getName() + "/" + shot.getName(), at: Number(shot.lastModified()) });
        }
      }
      screenshots.sort(function (x, y) { return x.at - y.at; });
      runs.push({
        runId: String(dir.getName()),
        profile: trim(meta.profile),
        model: trim(meta.model),
        task: trim(meta.task),
        startedAt: Number(meta.startedAt || 0),
        status: output !== null ? (output.ok === true ? "completed" : "failed") : (alive ? "running" : "failed"),
        output: output,
        activity: activity,
        screenshots: screenshots.slice(-24)
      });
    }
    runs.sort(function (x, y) { return x.startedAt - y.startedAt; });
    return runs;
  };

  function compactLine(value) {
    var text = trim(String(value || "").replace(/\s+/g, " "));
    if (!text.length) {
      return "";
    }
    if (!/[.!?]$/.test(text)) {
      text += ".";
    }
    return text;
  }

  function appendProgressLine(state, text) {
    var rawText = normalizeProgressLine(state, text);
    if (progressLineLooksLikeFinalAnswer(rawText)) {
      appendAnswerChunk(state, trim(rawText));
      state.answerIsFinal = true;
      return "";
    }
    text = compactLine(rawText);
    if (!text.length) {
      return "";
    }
    if (!state.progressLog) {
      state.progressLog = "";
    }
    state.progressChunkActive = false;
    if (state.lastProgressLine === text) {
      return text;
    }
    var existing = "\n" + state.progressLog + "\n";
    if (existing.indexOf("\n" + text + "\n") !== -1) {
      return text;
    }
    state.progressLog += (state.progressLog.length ? "\n" : "") + text;
    state.lastProgressLine = text;
    state.lastStatusText = text;
    return text;
  }

  function appendProgress(state, text) {
    var rawText = normalizeProgressLine(state, text);
    if (managedSkillReadText(rawText)) {
      return;
    }
    var shellCommand = shellCommandFromValue(rawText);
    if (shellCommand.length || looksLikeShellCommand(rawText)) {
      var commandText = shellCommand.length ? shellCommand : trim(String(rawText || ""));
      var title = shellCommandTitle(state, commandText);
      markProgressEventsIdle(state);
      pushProgressEvent(state, {
        key: eventKeyForText("tool", "exec_command:" + commandText),
        type: "tool",
        text: progressTextForTool(state, title),
        title: title,
        status: "completed",
        detail: commandText,
        provider: state.provider || "",
        toolName: "exec_command",
        groupKey: "exec_command",
        current: false
      });
      return;
    }
    text = appendProgressLine(state, rawText);
    if (!text.length) {
      return;
    }
    appendNarrativeEvent(state, text, "progress");
  }

  function appendProgressChunk(state, text) {
    text = String(text || "").replace(/\r\n?/g, "\n");
    if (!trim(text).length) {
      return;
    }
    text = text.replace(/\n[ \t]*\n+/g, "\n");
    var previousLog = String(state.progressLog || "");
    if (!state.progressLog) {
      state.progressLog = "";
    }
    if (state.progressLog.length && /[\n\r]$/.test(state.progressLog) && /^\n+/.test(text)) {
      text = text.replace(/^\n+/, "");
    }
    if (state.progressLog.length && state.progressChunkActive !== true && !/[\n\r]$/.test(state.progressLog)) {
      state.progressLog += "\n";
    }
    state.progressLog += text;
    state.progressLog = state.progressLog.replace(/\n[ \t]*\n+/g, "\n");
    state.progressChunkActive = true;
    var lines = state.progressLog.split(/\n/);
    for (var i = lines.length - 1; i >= 0; i--) {
      var line = trim(lines[i]);
      if (line.length) {
        state.lastStatusText = line;
        break;
      }
    }
    var touchedText = state.progressLog.substring(Math.max(0, previousLog.length));
    if (previousLog.length && !/[\n\r]$/.test(previousLog)) {
      var lastBreak = previousLog.lastIndexOf("\n");
      touchedText = state.progressLog.substring(lastBreak + 1);
    }
    var eventLines = (touchedText.length ? touchedText : text).split(/\n/);
    for (var j = 0; j < eventLines.length; j++) {
      var candidate = compactLine(normalizeProgressLine(state, eventLines[j]));
      if (!candidate.length || progressLineLooksLikeFinalAnswer(candidate)) {
        continue;
      }
      var isLast = j === eventLines.length - 1;
      var complete = /[.!?]$/.test(candidate) || !isLast || /[\n\r]$/.test(text);
      if (complete) {
        appendNarrativeEvent(state, candidate, "progress");
      }
    }
  }

  function comparableAnswerText(value) {
    return trim(String(value || "")
      .replace(/\r\n?/g, "\n")
      .replace(/\s+/g, " ")
      .replace(/\s*-\s*/g, " - "));
  }

  function appendAnswerChunk(state, text) {
    text = String(text || "");
    if (!trim(text).length) {
      return;
    }
    var current = String(state.answer || "");
    if (!trim(current).length) {
      state.answer = text;
      return;
    }
    if (isVibeHarness(state && state.provider)) {
      // ACP agent_message_chunk content is a delta. Treating short, repeated
      // fragments as cumulative snapshots drops valid text such as list rows.
      state.answer += text;
      return;
    }
    var currentComparable = comparableAnswerText(current);
    var nextComparable = comparableAnswerText(text);
    if (nextComparable === currentComparable) {
      if (text.length > current.length) {
        state.answer = text;
      }
      return;
    }
    if (nextComparable.indexOf(currentComparable) !== -1) {
      state.answer = text;
      return;
    }
    if (currentComparable.indexOf(nextComparable) !== -1) {
      return;
    }
    state.answer += text;
  }

  function flushVibeInterimAnswerToProgress(state) {
    if (!state || !isVibeHarness(state.provider)) {
      return false;
    }
    var interim = String(state.answer || "");
    if (!trim(interim).length) {
      return false;
    }
    state.answer = "";
    state.answerIsFinal = false;
    var reasoning = state.answerReasoning;
    state.answerReasoning = null;
    appendProgressChunk(state, interim + (/\n$/.test(interim) ? "" : "\n"));
    state.progressChunkActive = false;
    if (reasoning && !attachReasoningToComment(state, interim, reasoning)) {
      holdStepReasoning(state, reasoning);
    }
    return true;
  }

  function displayContent(state) {
    var progress = String(state.progressLog || "");
    var answer = String(state.answer || "");
    if (answer.length) {
      if (state && (state.status === "completed" || state.status === "failed" || state.status === "cancelled" || state.status === "closed")) {
        return answer;
      }
      return progress.length ? progress + "\n\n" + answer : answer;
    }
    return progress.length ? progress : String(state.lastStatusText || "");
  }

  function answerLooksIncomplete(state, value) {
    var text = trim(String(value || "").replace(/\s+/g, " "));
    if (!text.length) {
      return true;
    }
    if (genericCompletedFallback(text)) {
      return true;
    }
    if (text.indexOf("<tool_error>") !== -1 || text.indexOf("\"JsonResponse\"") !== -1) {
      return true;
    }
    return false;
  }

  function incompleteFinalAnswer(state) {
    var t = lang(state);
    var text = t.completedIncomplete;
    var phase = compactLine(state && state.lastStatusText);
    if (phase.length) {
      text += "\n\n" + t.lastObservedAction + phase;
    }
    if (state && state.warnings && state.warnings.length) {
      text += "\n\n" + t.toolWarning;
    }
    return text;
  }

  function progressLines(state) {
    var raw = String(state && state.progressLog || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    var lines = [];
    for (var i = 0; i < raw.length; i++) {
      var line = compactLine(raw[i]);
      if (line.length && lines.indexOf(line) === -1) {
        lines.push(line);
      }
    }
    return lines;
  }

  function genericCompletedFallback(value) {
    var text = trim(String(value || "").toLowerCase().replace(/\s+/g, " "));
    return text === "i have finished the task." ||
      text === "i have finished the task" ||
      text === "j'ai termin\u00e9 le traitement." ||
      text === "j'ai termin\u00e9 le traitement" ||
      text === "j\u2019ai termin\u00e9 le traitement." ||
      text === "j\u2019ai termin\u00e9 le traitement";
  }

  function progressLineLooksLikeFinalAnswer(value) {
    var text = trim(String(value || "").replace(/\s+/g, " "));
    if (!text.length || genericCompletedFallback(text)) {
      return false;
    }
    var lower = text.toLowerCase();
    if (lower.indexOf("je vais ") === 0 || lower.indexOf("i will ") === 0 || lower.indexOf("i am ") === 0 || lower.indexOf("j'analyse ") === 0 || lower.indexOf("j'utilise ") === 0) {
      return false;
    }
    if (lower.indexOf("validation") !== -1 || lower.indexOf("c'est fait") === 0 || lower.indexOf("c\u2019est fait") === 0) {
      return true;
    }
    if (lower.indexOf("j'ai ajout") === 0 || lower.indexOf("j\u2019ai ajout") === 0 || lower.indexOf("j'ai corrig") === 0 || lower.indexOf("j\u2019ai corrig") === 0 || lower.indexOf("i added ") === 0 || lower.indexOf("i fixed ") === 0 || lower.indexOf("i updated ") === 0) {
      return true;
    }
    if (lower.indexOf("projets ouverts") === 0 || lower.indexOf("open projects") === 0 || lower.indexOf("aucune modification effectu") !== -1 || lower.indexOf("no change") !== -1) {
      return true;
    }
    var bulletCount = (String(value || "").match(/\n\s*[-*]\s+/g) || []).length;
    if (bulletCount >= 2 && text.length >= 80) {
      return true;
    }
    return text.length >= 180 && (text.indexOf("- ") !== -1 || text.indexOf(";") !== -1);
  }

  function finalAnswerFromProgress(state) {
    var lines = progressLines(state);
    for (var i = lines.length - 1; i >= 0; i--) {
      if (progressLineLooksLikeFinalAnswer(lines[i])) {
        return lines[i];
      }
    }
    return "";
  }

  function sanitizeProgressLog(state) {
    if (!state) {
      return state;
    }
    sanitizeProgressEvents(state);
    var rawLines = String(state.progressLog || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    var lines = [];
    var finalCandidate = "";
    for (var i = 0; i < rawLines.length; i++) {
      var line = compactLine(normalizeProgressLine(state, rawLines[i]));
      if (!line.length) {
        continue;
      }
      if (progressLineLooksLikeFinalAnswer(line)) {
        if (!finalCandidate.length) {
          finalCandidate = trim(rawLines[i]) || line;
        }
        continue;
      }
      if (lines.indexOf(line) === -1) {
        lines.push(line);
      }
    }
    if (finalCandidate.length && !trim(state.answer).length) {
      state.answer = finalCandidate;
      state.answerIsFinal = true;
    }
    state.progressLog = lines.join("\n");
    if (state.lastStatusText && progressLineLooksLikeFinalAnswer(state.lastStatusText)) {
      state.lastStatusText = lines.length ? lines[lines.length - 1] : "";
    }
    state.lastProgressLine = lines.length ? lines[lines.length - 1] : "";
    return state;
  }

  function sanitizeProgressEvents(state) {
    if (!state || !state.progressEvents || typeof state.progressEvents.length === "undefined") {
      return;
    }
    var cleanedReversed = [];
    var seen = {};
    var seenActivityText = {};
    for (var i = state.progressEvents.length - 1; i >= 0; i--) {
      var item = state.progressEvents[i];
      if (!item) {
        continue;
      }
      var rawText = item.text || item.title || "";
      var rawTitle = item.title || rawText;
      var normalizedText = cleanEventText(normalizeProgressLine(state, rawText));
      var normalizedTitle = trim(normalizeProgressLine(state, rawTitle || normalizedText));
      if (!normalizedText.length && !normalizedTitle.length) {
        continue;
      }
      item.text = normalizedText || normalizedTitle;
      item.title = normalizedTitle || item.text;
      var itemType = trim(item.type || "narrative") || "narrative";
      var activityTextKey = trim(String(item.text || item.title || "").replace(/\s+/g, " ")).toLowerCase();
      if (itemType !== "tool" && activityTextKey.length) {
        if (seenActivityText[activityTextKey]) {
          continue;
        }
        seenActivityText[activityTextKey] = true;
      }
      if (progressLineLooksLikeAgentLifecycle(rawText) || progressLineLooksLikeAgentLifecycle(rawTitle)) {
        item.key = eventKeyForText(itemType, item.title || item.text);
      }
      var key = trim(item.key || eventKeyForText(itemType, item.title || item.text));
      if (seen[key]) {
        continue;
      }
      item.key = key;
      seen[key] = true;
      cleanedReversed.push(item);
    }
    state.progressEvents = cleanedReversed.reverse();
  }

  function appendObservedSteps(state, text) {
    var lines = progressLines(state);
    if (!lines.length) {
      return text;
    }
    if (lines.length > 6) {
      lines = lines.slice(lines.length - 6);
    }
    var t = lang(state);
    return text + "\n\n" + t.observedSteps + "\n" + lines.map(function (line) {
      return "- " + line;
    }).join("\n");
  }

  function completedFallbackAnswer(state) {
    if (state && trim(state.slashCommand).length) {
      // A harness command such as /compact ends without an agent message: say what it did. Vibe resets
      // its context count after a compaction and only reports it again on the next turn.
      var commandTexts = lang(state);
      if (state.slashCommand === "compact" && trim(state.compactError).length) {
        // Claude Code refused to compact ("Not enough messages to compact."): the context is unchanged.
        return commandTexts.compactFailed.replace("{error}", trim(state.compactError));
      }
      if (state.slashCommand === "compact" && state.usage) {
        state.usage.used = 0;
      }
      return state.slashCommand === "compact" ? commandTexts.compactDone : commandTexts.commandDone.replace("{name}", state.slashCommand);
    }
    var finalFromProgress = finalAnswerFromProgress(state);
    if (finalFromProgress.length) {
      return finalFromProgress;
    }
    var t = lang(state);
    var text = appendObservedSteps(state, t.completedNoAnswer);
    if (state && state.warnings && state.warnings.length) {
      text += "\n\n" + t.toolWarning;
    }
    return text;
  }

  function setStateBuffer(state) {
    var progressShown = panelProgress(state);
    setBuffer(answerForPanel(state, displayContent(state)), state.status, {
      runid: state.runid || "",
      threadid: state.threadid || "",
      phase: progressShown.phase,
      progress: progressShown.log,
      progressEvents: progressShown.events,
      warnings: panelWarnings(state, state.warnings || [])
    });
  }

  function eventToolTitle(event, data) {
    var namedTool = toolNameFromData(data);
    if (namedTool.length && !isOpaqueCallId(namedTool)) {
      return namedTool;
    }
    if (data && data.title != null) {
      return String(data.title);
    }
    if (data && data.name != null) {
      return String(data.name);
    }
    if (event && event.title != null) {
      return String(event.title);
    }
    return "";
  }

  function eventToolStatus(data) {
    if (!data) {
      return "";
    }
    if (data.status != null) {
      return String(data.status).toLowerCase();
    }
    if (data.update && data.update.status != null) {
      return String(data.update.status).toLowerCase();
    }
    if (data.result && data.result.status != null) {
      return String(data.result.status).toLowerCase();
    }
    return "";
  }

  function eventToolResultPreview(data) {
    if (!data) {
      return "";
    }
    var candidates = [
      data.detail,
      data.preview,
      data.summary,
      data.text,
      data.output,
      data.arguments,
      data.result && data.result.preview,
      data.result && data.result.summary,
      data.result && data.result.text,
      data.result && data.result.output,
      data.result,
      data.item && data.item.output,
      data.item && data.item.result,
      data.item && data.item.content,
      data.item && data.item.arguments,
      data.update && (data.update.rawOutput || data.update.raw_output),
      data.update && data.update.content
    ];
    for (var i = 0; i < candidates.length; i++) {
      var value = candidates[i];
      if (value == null) {
        continue;
      }
      var text = "";
      if (typeof value === "string") {
        text = value;
      } else {
        try {
          text = JSON.stringify(value);
        } catch (_ignoreStringify) {
          text = String(value);
        }
      }
      text = trim(text.replace(/\s+/g, " "));
      if (!text.length || text === "{}" || text === "[]") {
        continue;
      }
      if (text.length > 1800) {
        text = text.substring(0, 1797) + "...";
      }
      return text;
    }
    return "";
  }

  function validProjectName(value) {
    var name = trim(value);
    if (!name.length || name.length > 160 || name.indexOf("://") !== -1 || /[\/\\\s]/.test(name)) {
      return "";
    }
    return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name) ? name : "";
  }

  function projectNameFromToolValue(value, depth) {
    if (value == null || depth > 6) {
      return "";
    }
    if (typeof value === "string") {
      var text = trim(value);
      var searchableText = text;
      for (var unescapeIndex = 0; unescapeIndex < 3; unescapeIndex++) {
        searchableText = searchableText.replace(/\\(["'])/g, "$1");
      }
      var embeddedProject = searchableText.match(/["'](?:importedProjectName|targetProject|projectName|project)["']\s*:\s*["']([^"']+)["']/);
      if (embeddedProject) {
        var embeddedProjectName = validProjectName(embeddedProject[1]);
        if (embeddedProjectName.length && embeddedProjectName !== "lib_ConvertigoMCP") {
          return embeddedProjectName;
        }
      }
      if ((text.charAt(0) === "{" && text.charAt(text.length - 1) === "}") ||
          (text.charAt(0) === "[" && text.charAt(text.length - 1) === "]")) {
        try {
          return projectNameFromToolValue(JSON.parse(text), depth + 1);
        } catch (_ignoreProjectJson) {}
      }
      return "";
    }
    if (typeof value.length !== "undefined" && typeof value !== "function" && !value.nodeType) {
      for (var arrayIndex = 0; arrayIndex < value.length; arrayIndex++) {
        var arrayProject = projectNameFromToolValue(value[arrayIndex], depth + 1);
        if (arrayProject.length) {
          return arrayProject;
        }
      }
      return "";
    }
    if (typeof value !== "object") {
      return "";
    }

    var directNames = [
      value.importedProjectName,
      value.targetProject,
      value.projectName,
      value.project
    ];
    for (var nameIndex = 0; nameIndex < directNames.length; nameIndex++) {
      var directProject = validProjectName(directNames[nameIndex]);
      if (directProject.length && directProject !== "lib_ConvertigoMCP") {
        return directProject;
      }
    }
    var qname = trim(value.targetQName || value.rootQName || value.qname || value.target);
    if (qname.length) {
      var qnameProject = validProjectName(qname.split(".")[0]);
      if (qnameProject.length && qnameProject !== "lib_ConvertigoMCP") {
        return qnameProject;
      }
    }

    var nestedValues = [
      value.update,
      value.rawInput,
      value.rawOutput,
      value.input,
      value.params,
      value.structuredContent,
      value.result,
      value.output,
      value.content,
      value.item,
      value.arguments,
      value.detail,
      value.text
    ];
    for (var nestedIndex = 0; nestedIndex < nestedValues.length; nestedIndex++) {
      var nestedProject = projectNameFromToolValue(nestedValues[nestedIndex], depth + 1);
      if (nestedProject.length) {
        return nestedProject;
      }
    }
    return "";
  }

  function rememberProjectFromToolEvent(state, data) {
    if (!state || !data) {
      return "";
    }
    var toolName = toolNameFromData(data).toLowerCase();
    if (!/(marketplace-import|mobile-builder-open|databaseobject-tree-apply|project-save|upsert-|crud-)/.test(toolName)) {
      return "";
    }
    var project = projectNameFromToolValue(data, 0);
    if (!project.length) {
      return "";
    }
    state.projectNames = addArrayValue(state.projectNames || [], project);
    if (!trim(state.primaryProject || state.projectId).length) {
      state.primaryProject = project;
      state.projectId = project;
    }
    return project;
  }

  function eventText(data) {
    if (!data) {
      return "";
    }
    if (data.text != null) {
      return String(data.text);
    }
    if (data.delta != null) {
      return String(data.delta);
    }
    if (data.content != null) {
      return String(data.content);
    }
    return "";
  }

  function codexAnswerChunkIsProgress(state, data) {
    if (!isResidentProvider(state && state.provider) || !data) {
      return false;
    }
    var text = eventText(data);
    var phase = String(data.phase || "").toLowerCase();
    if (phase === "final_answer") {
      return false;
    }
    if (progressLineLooksLikeFinalAnswer(text)) {
      return false;
    }
    if (phase === "commentary") {
      return true;
    }
    if (data.item && String(data.item.type || "").toLowerCase() === "agent_message") {
      var itemPhase = String(data.item.phase || (data.item.metadata && data.item.metadata.phase) || "").toLowerCase();
      return itemPhase !== "final_answer";
    }
    return false;
  }

  function sameCanonicalPath(left, right) {
    try {
      return filePath(new File(left)) === filePath(new File(right));
    } catch (_ignoreSamePath) {
      return trim(left) === trim(right);
    }
  }

  function replacePathPrefix(value, oldPrefix, newPrefix) {
    var text = trim(value);
    var oldText = trim(oldPrefix);
    if (!text.length || !oldText.length) {
      return text;
    }
    if (text === oldText) {
      return newPrefix;
    }
    if (text.indexOf(oldText + File.separator) === 0) {
      return newPrefix + text.substring(oldText.length);
    }
    if (text.indexOf(oldText + "/") === 0) {
      return newPrefix + text.substring(oldText.length);
    }
    return text;
  }

  function isConversationScopedCodexHome(value) {
    var text = trim(value).replace(/\\/g, "/");
    return text.indexOf("/conversations/") >= 0 && /\/codex-home\/?$/.test(text);
  }

  function sanitizeCodexHome(value) {
    var text = trim(value);
    return isConversationScopedCodexHome(text) ? "" : text;
  }

  function rebaseStateWorkspace(state, workspaceRoot) {
    var previousWorkspace = trim(state.workspaceRoot);
    var previousConversationDir = trim(state.conversationDir);
    state.workspaceRoot = workspaceRoot;
    if (!trim(state.cwd).length || (previousWorkspace.length && sameCanonicalPath(state.cwd, previousWorkspace))) {
      state.cwd = workspaceRoot;
    } else if (previousWorkspace.length) {
      state.cwd = replacePathPrefix(state.cwd, previousWorkspace, workspaceRoot);
    }
    var dir = conversationDirectory(state.workspaceRoot, state.userKey, state.conversationId || state.threadid, state.provider);
    state.conversationDir = filePath(dir);
    state.conversationFile = filePath(conversationRecordFile(dir));
    state.transcriptFile = filePath(conversationTranscriptFile(dir));
    state.summaryFile = filePath(conversationSummaryFile(dir));
    if (normalizeProvider(state.provider) === "codex") {
      var legacyConversationHome = isConversationScopedCodexHome(state.codexHome) ||
        isConversationScopedCodexHome(state.agentHome) ||
        isConversationScopedCodexHome(state.vibeHome);
      state.vibeHome = "";
      state.agentHome = "";
      state.codexHome = sanitizeCodexHome(state.codexHome);
      if (legacyConversationHome) {
        state.externalSessionId = "";
      }
      return;
    }
    if (!trim(state.vibeHome).length || (previousConversationDir.length && state.vibeHome.indexOf(previousConversationDir) === 0)) {
      state.vibeHome = childPath(dir, homeLeafForProvider(state.provider));
    } else if (previousWorkspace.length) {
      state.vibeHome = replacePathPrefix(state.vibeHome, previousWorkspace, workspaceRoot);
    }
    state.agentHome = state.vibeHome;
  }

  function ensureState(state) {
    if (!state) {
      return state;
    }
    state.provider = normalizeProvider(state.provider);
    if (!state.primaryProject) {
      state.primaryProject = state.projectId || "";
    }
    if (!state.conversationId) {
      state.conversationId = state.threadid;
    }
    if (!state.userKey) {
      state.userKey = normalizeUserKey(state.userId);
    }
    var projectWorkspace = defaultWorkspaceRoot(state.primaryProject || state.projectId);
    if (!state.workspaceRoot) {
      state.workspaceRoot = projectWorkspace;
    } else if (projectWorkspace.length && !sameCanonicalPath(state.workspaceRoot, projectWorkspace) && projectWorkspaceRoot(state.primaryProject || state.projectId).length) {
      rebaseStateWorkspace(state, projectWorkspace);
    }
    if (!state.conversationDir) {
      var dir = conversationDirectory(state.workspaceRoot, state.userKey, state.conversationId || state.threadid, state.provider);
      state.conversationDir = filePath(dir);
      state.conversationFile = filePath(conversationRecordFile(dir));
      state.transcriptFile = filePath(conversationTranscriptFile(dir));
      state.summaryFile = filePath(conversationSummaryFile(dir));
    }
    if (normalizeProvider(state.provider) === "codex") {
      var legacyCodexConversationHome = isConversationScopedCodexHome(state.codexHome) ||
        isConversationScopedCodexHome(state.agentHome) ||
        isConversationScopedCodexHome(state.vibeHome);
      state.codexHome = sanitizeCodexHome(state.codexHome);
      state.agentHome = "";
      state.vibeHome = "";
      if (legacyCodexConversationHome) {
        state.externalSessionId = "";
      } else if (!trim(state.externalSessionId).length) {
        state.externalSessionId = recoverCodexExternalSessionId(state, state.externalSessionId);
      }
    } else {
      if (!state.vibeHome) {
        state.vibeHome = childPath(new File(state.conversationDir), homeLeafForProvider(state.provider));
      }
      state.agentHome = state.agentHome || state.vibeHome;
    }
    if (!state.projectNames || typeof state.projectNames.length === "undefined") {
      state.projectNames = [];
    }
    if (!trim(state.primaryProject || state.projectId).length && state.progressEvents && state.progressEvents.length) {
      for (var projectEventIndex = 0; projectEventIndex < state.progressEvents.length; projectEventIndex++) {
        var projectEvent = state.progressEvents[projectEventIndex] || {};
        rememberProjectFromToolEvent(state, {
          toolName: projectEvent.toolName || projectEvent.title || "",
          detail: projectEvent.detail || ""
        });
        if (trim(state.primaryProject || state.projectId).length) {
          break;
        }
      }
    }
    state.projectNames = addArrayValue(state.projectNames, state.primaryProject || state.projectId);
    if (typeof state.answer === "undefined" || state.answer === null) {
      state.answer = "";
    }
    if (typeof state.answerIsFinal === "undefined" || state.answerIsFinal === null) {
      state.answerIsFinal = false;
    }
    if (typeof state.error === "undefined" || state.error === null) {
      state.error = "";
    }
    if (typeof state.progressLog === "undefined" || state.progressLog === null) {
      state.progressLog = "";
    }
    if (!state.progressEvents || typeof state.progressEvents.length === "undefined") {
      state.progressEvents = [];
    }
    if (typeof state.lastProgressLine === "undefined" || state.lastProgressLine === null) {
      state.lastProgressLine = "";
    }
    if (typeof state.lastStatusText === "undefined" || state.lastStatusText === null) {
      state.lastStatusText = "";
    }
    if (!state.warnings || typeof state.warnings.length === "undefined") {
      state.warnings = [];
    }
    if (!state.language) {
      state.language = detectLanguage(state.userQuestion || state.answer || "");
    }
    if (typeof state.model === "undefined" || state.model === null) {
      state.model = normalizeModel(state.provider, "");
    }
    if (typeof state.reasoningEffort === "undefined" || state.reasoningEffort === null) {
      state.reasoningEffort = "";
    }
    if (typeof state.serviceTier === "undefined" || state.serviceTier === null) {
      state.serviceTier = "";
    }
    state.skillProfile = normalizeSkillProfile(state);
    state.agentProfile = state.skillProfile;
    if (typeof state.assistantContext === "undefined" || state.assistantContext === null) {
      state.assistantContext = "";
    }
    if (typeof state.assistantSurface === "undefined" || state.assistantSurface === null) {
      state.assistantSurface = "";
    }
    state.editProfile = normalizeEditProfile(state.editProfile);
    if (!state.hostFormContext || typeof state.hostFormContext !== "object") {
      state.hostFormContext = {};
    }
    if (typeof state.formMutation === "undefined") {
      state.formMutation = null;
    }
    return sanitizeProgressLog(refreshTerminalStateFromRecord(state));
  }

  function recoverState(options, threadid) {
    options = options || {};
    options.threadid = threadid;
    var state = createState(options);
    if (state.status === "cancelled") {
      // A turn stopped by the user stays stopped: when the stop had to close the agent, its record is all that is left,
      // and reading it back as running ended it as a lost agent process after several "still running" reads.
      state.answer = trim(state.answer).length ? state.answer : lang(state).closedEarly;
      state.answerIsFinal = true;
    } else if (state.status !== "completed" && state.status !== "closed") {
      state.status = "in_progress";
      appendProgress(state, lang(state).thinking);
    }
    state.updatedAt = now();
    saveState(state);
    return sanitizeProgressLog(state);
  }

  function createState(options) {
    var workspaceRoot = resolveWorkspaceRoot(options);
    var userKey = normalizeUserKey(options.userId);
    var threadid = normalizeConversationId(options.threadid) || makeConversationId();
    var provider = trim(options.provider).length ? normalizeProvider(options.provider) : "all";
    var record = readConversationRecord(workspaceRoot, userKey, threadid, provider);
    if (record && record.provider) {
      provider = normalizeProvider(record.provider);
    }
    if (provider === "all") {
      provider = "vibe";
    }
    if (record && trim(record.workspaceRoot).length) {
      workspaceRoot = trim(record.workspaceRoot);
    }
    var conversationDir = conversationDirectory(workspaceRoot, userKey, threadid, provider);
    var primaryProject = trim(options.targetProject || options.projectName || options.projectId);
    if (!primaryProject.length && record) {
      primaryProject = trim(record.primaryProject || record.projectId);
    }
    var projectNames = record && record.projectNames ? record.projectNames : [];
    projectNames = addArrayValue(projectNames, primaryProject);
    var legacyRecordCodexHome = normalizeProvider(provider) === "codex" && (
      isConversationScopedCodexHome(options.codexHome) ||
      (record && (
        isConversationScopedCodexHome(record.codexHome) ||
        isConversationScopedCodexHome(record.agentHome) ||
        isConversationScopedCodexHome(record.vibeHome)
      ))
    );
    var codexHome = normalizeProvider(provider) === "codex" ? sanitizeCodexHome(options.codexHome || (record && record.codexHome)) : "";
    var claudeHome = normalizeProvider(provider) === "claude" ? trim(options.claudeHome || (record && record.claudeHome)) : "";
    var vibeHome = isResidentProvider(provider) ? "" : trim(options.vibeHome || options.agentHome || options.codexHome);
    if (!isResidentProvider(provider) && !vibeHome.length) {
      vibeHome = record && trim(record.agentHome || record.vibeHome).length ? trim(record.agentHome || record.vibeHome) : childPath(conversationDir, homeLeafForProvider(provider));
    }
    var model = normalizeModel(provider, options.model || options.agentModel || (record && record.model));
    var reasoningEffort = normalizeReasoningEffort(options.reasoningEffort || options.reasoningLevel || options.modelReasoningEffort || (record && record.reasoningEffort));
    var serviceTier = trim(options.serviceTier || options.speedTier || (record && record.serviceTier));
    var externalSessionId = legacyRecordCodexHome ? "" : record && trim(record.externalSessionId);
    if (!legacyRecordCodexHome && normalizeProvider(provider) === "codex" && record) {
      externalSessionId = recoverCodexExternalSessionId(record, externalSessionId);
    }
    var skillProfile = normalizeSkillProfile({
      userId: options.userId || (record && record.userId),
      agentProfile: options.agentProfile || (record && record.agentProfile),
      skillProfile: options.skillProfile || (record && record.skillProfile),
      assistantContext: options.assistantContext || (record && record.assistantContext),
      projectName: primaryProject
    });
    return {
      conversationId: threadid,
      threadid: threadid,
      handle: record && trim(record.handle).length ? trim(record.handle) : threadid,
      provider: provider,
      agentProfile: skillProfile,
      skillProfile: skillProfile,
      nocodeContext: record ? savedNoCodeContext(record) : null,
      assistantContext: trim(options.assistantContext || (record && record.assistantContext)),
      assistantSurface: trim(options.assistantSurface || (record && record.assistantSurface)),
      // the edit profile of the conversation ("/profil" in the panel), kept in its record; applied by sendMessage
      editProfile: normalizeEditProfile(record && record.editProfile),
      model: model,
      reasoningEffort: reasoningEffort,
      serviceTier: serviceTier,
      // empty for the Bridge of the engine, which each engine works out for itself (bridgeCall): a cluster engine that
      // serves the conversation later must not call the address of the engine that wrote it
      bridgeBaseUrl: trim(options.bridgeBaseUrl) || savedBridgeUrl(record && record.bridgeBaseUrl),
      mcpEndpoint: trim(options.mcpEndpoint) || (record && trim(record.mcpEndpoint)) || defaultMcpEndpoint({ agentProfile: skillProfile }),
      workspaceRoot: workspaceRoot,
      cwd: trim(options.cwd) || (record && trim(record.cwd)) || workspaceRoot,
      userKey: userKey,
      codexHome: codexHome,
      claudeHome: claudeHome,
      vibeHome: vibeHome,
      agentHome: isResidentProvider(provider) ? "" : vibeHome,
      conversationDir: filePath(conversationDir),
      conversationFile: filePath(conversationRecordFile(conversationDir)),
      transcriptFile: filePath(conversationTranscriptFile(conversationDir)),
      summaryFile: filePath(conversationSummaryFile(conversationDir)),
      projectId: primaryProject,
      primaryProject: primaryProject,
      projectNames: projectNames,
      userId: trim(options.userId),
      title: record ? conversationTitleFromText(record.title) : "",
      externalSessionId: externalSessionId,
      resourceSkillVersions: record && record.resourceSkillVersions || {},
      resourceCompactions: Number(record && record.resourceCompactions || 0),
      resourceContextEpoch: record && record.resourceContextEpoch || "",
      resourceMcpFingerprint: record && record.resourceMcpFingerprint || "",
      resourceConversationHome: record && record.resourceConversationHome === true,
      language: normalizeAssistantLanguage(options.language || options.locale || options.assistantLanguage || (record && record.language)) || detectLanguage(options.userQuestion || options.Question || ""),
      userQuestion: trim(options.userQuestion || extractUserMessage(options.Question || "")),
      // The user's message of the turn a recreated state ended: whether its answer keeps the credentials it gives.
      lastUserMessage: record ? String(record.lastUserMessage || "") : "",
      // what the Flash mode of the panel created, for the first agent turn of the conversation (sendMessage)
      flashNote: record ? String(record.flashNote || "") : "",
      flash: record && record.flash && typeof record.flash === "object" ? record.flash : null,
      status: record && trim(record.status).length ? trim(record.status) : "created",
      cursor: record && record.lastCursor ? Number(record.lastCursor) : 0,
      runid: record && record.lastRunId ? String(record.lastRunId) : "",
      answer: record && trim(record.status) === "completed" ? String(record.lastAnswerPreview || "") : "",
      answerIsFinal: record && trim(record.status) === "completed" && trim(record.lastAnswerPreview).length > 0,
      progressLog: record && record.progress ? String(record.progress) : "",
      progressEvents: record && record.progressEvents ? record.progressEvents : [],
      plan: record && record.plan ? record.plan : null,
      usage: record && record.usage ? record.usage : null,
      commands: record && record.commands ? record.commands : [],
      lastProgressLine: "",
      lastStatusText: record && record.phase ? String(record.phase) : "",
      warnings: record && record.warnings ? record.warnings : [],
      readErrors: 0,
      error: "",
      codexPrewarmStartedAt: record && record.codexPrewarmStartedAt ? Number(record.codexPrewarmStartedAt) : 0,
      codexPrewarmStatus: record && record.codexPrewarmStatus ? String(record.codexPrewarmStatus) : "",
      // the marks of the conversation list (markConversation): the record is written again from this state
      pinned: !!record && record.pinned === true,
      archived: !!record && record.archived === true,
      createdAt: record && record.createdAt ? Number(record.createdAt) : now(),
      updatedAt: now()
    };
  }

  function publicState(state) {
    var progressShown = panelProgress(state);
    return {
      threadid: state.threadid,
      handle: state.handle,
      provider: state.provider,
      agentProfile: normalizeSkillProfile(state),
      skillProfile: normalizeSkillProfile(state),
      assistantContext: state.assistantContext || "",
      assistantSurface: state.assistantSurface || "",
      editProfile: normalizeEditProfile(state.editProfile),
      language: state.language || "",
      model: state.model || "",
      reasoningEffort: state.reasoningEffort || "",
      serviceTier: state.serviceTier || "",
      status: state.status,
      runid: state.runid,
      cursor: state.cursor,
      conversationId: state.conversationId || state.threadid,
      userKey: state.userKey || "studio",
      workspaceRoot: state.workspaceRoot || "",
      vibeHome: isResidentProvider(state.provider) ? "" : state.vibeHome,
      agentHome: isResidentProvider(state.provider) ? "" : state.agentHome || state.vibeHome || "",
      codexHome: normalizeProvider(state.provider) === "codex" ? sanitizeCodexHome(state.codexHome) : "",
      claudeHome: normalizeProvider(state.provider) === "claude" ? String(state.claudeHome || "") : "",
      conversationDir: state.conversationDir || "",
      externalSessionId: state.externalSessionId || "",
      projectId: state.projectId,
      primaryProject: state.primaryProject || state.projectId || "",
      projectNames: state.projectNames || [],
      progress: progressShown.log,
      progressEvents: progressShown.events,
      reasoningLive: panelLiveReasoning(state),
      phase: progressShown.phase,
      warnings: panelWarnings(state, state.warnings || []),
      plan: panelPlan(state, state.plan || null),
      usage: state.usage || null,
      commands: agentCommandsFor(state),
      formMutation: state.formMutation || null,
      nocodeWrites: turnNoCodeWrites(state),
      nocodeContext: savedNoCodeContext(state),
      sandbox: publicSessionSandbox(state.sandbox),
      setupRequired: state.setupRequired === true,
      setup: state.setupReport || null,
      codexPrewarmStartedAt: state.codexPrewarmStartedAt || 0,
      codexPrewarmStatus: state.codexPrewarmStatus || "",
      // the messages waiting for the end of the turn (AgentQueueMessage), shown under it by every view of the conversation
      queuedMessages: typeof publicQueuedMessages === "function" ? publicQueuedMessages(state) : [],
      createdAt: state.createdAt,
      updatedAt: state.updatedAt
    };
  }

  function responseMessages(state) {
    if (!trim(state.answer).length) {
      return [];
    }
    return [{
      type: "assistant",
      id: state.runid || -1,
      msg: answerForPanel(state, state.answer)
    }];
  }

  function conversationAIData(state, historyLimit) {
    var progressShown = panelProgress(state);
    return {
      threadid: state.threadid,
      status: state.status || "",
      runid: state.runid || "",
      progress: progressShown.log,
      progressEvents: progressShown.events,
      phase: progressShown.phase,
      warnings: panelWarnings(state, state.warnings || []),
      state: publicState(state),
      messages: transcriptMessages(state, historyLimit)
    };
  }

  // A turn that ends on a notice (a stop, a lost agent process, an agent closed early) gives it as its answer; the same
  // text was also a line of its progress, so the panel showed it twice in a row under "still running" (13/11). An ended
  // turn's progress leaves out what its answer says.
  function progressWithoutAnswer(state) {
    var log = String(state.progressLog || "");
    var events = state.progressEvents || [];
    var finalText = compactLine(state.answer || state.error || "");
    var phase = String(state.lastStatusText || "");
    if (!isTerminalStatus(state.status) || !finalText.length) {
      return { log: log, events: events, phase: phase };
    }
    var sameAsAnswer = function (text) {
      return compactLine(text) === finalText;
    };
    return {
      phase: sameAsAnswer(phase) ? "" : phase,
      log: log.split("\n").filter(function (line) { return !sameAsAnswer(line); }).join("\n"),
      events: events.filter(function (e) {
        return !(e && trim(e.type || "narrative") === "narrative" && sameAsAnswer(e.text || e.title || ""));
      })
    };
  }

  function responseForState(state) {
    var progressShown = panelProgress(state);
    return {
      id: state.runid || state.threadid,
      object: "agent.run",
      status: state.status,
      provider: state.provider,
      model: state.model || "",
      reasoningEffort: state.reasoningEffort || "",
      serviceTier: state.serviceTier || "",
      threadid: state.threadid,
      AIData: {
        type: "agent",
        threadid: state.threadid,
        explanation: answerForPanel(state, state.answer || state.error || ""),
        progress: progressShown.log,
        progressEvents: progressShown.events,
        reasoningLive: panelLiveReasoning(state),
        formMutation: state.formMutation || null,
        nocodeWrites: turnNoCodeWrites(state),
        setupRequired: state.setupRequired === true,
        setup: state.setupReport || null,
        warnings: panelWarnings(state, state.warnings || []),
        // The changes of this turn left unproven after their last change (Bridge turn/proof): the line under the answer.
        unverified: turnUnverifiedChanges(state),
        messages: responseMessages(state),
        // The agent's offers at the end of the turn (MCP next-steps): the chips under the answer.
        nextSteps: turnNextSteps(state),
        // The calls of the project-manager tools of this turn (No Code): the cards under the answer.
        projectCalls: turnProjectCalls(state),
        // the agent's questions and permission requests waiting for the user (answered through AgentInteractionAnswer)
        interactions: typeof panelInteractions === "function" ? panelInteractions(state) : []
      },
      state: publicState(state)
    };
  }

  // The agent process ended before its turn did (killed, crashed, closed): the text the turn showed so far is the agent's
  // narration, not an answer. The panel ended such a turn as completed on "...then I read the capabilities" (Portage,
  // 14/11, vibe-acp killed between two tool calls). The turn ends as interrupted, its text kept in its progress.
  function endTurnOnLostAgent(state, bridgeState) {
    finishTurnReasoning(state);
    if (typeof flushVibeInterimAnswerToProgress === "function") {
      flushVibeInterimAnswerToProgress(state);
    }
    state.status = "failed";
    state.error = bridgeProcessLostMessage(state, bridgeState);
    state.answer = state.error;
    state.answerIsFinal = true;
    state.lastStatusText = "";
    if (state.answerTranscriptRunid !== state.runid) {
      appendTranscript(state, "assistant", state.answer);
      state.answerTranscriptRunid = state.runid;
    }
    collectFeedbackRuntimeError(state, "agent process ended before its turn");
  }

  function bridgeProcessLostMessage(state, bridgeState) {
    var message = releasedTigoInstance().length ? lang(state).bridgeInstanceGone
      : (clusterWithoutInstancePins() ? lang(state).bridgeOtherInstance : lang(state).bridgeProcessLost);
    var detail = trim(bridgeState && bridgeState.lastError);
    if (detail.length) {
      message += "\n\nDiagnostic: " + detail;
    }
    return message;
  }

  function recoverableBridgeError(error) {
    var message = String(error || "").toLowerCase();
    return message.indexOf("timed out") !== -1 ||
      message.indexOf("timeout") !== -1 ||
      message.indexOf("read timed") !== -1 ||
      message.indexOf("connect timed") !== -1 ||
      message.indexOf("sockettimeoutexception") !== -1;
  }

  function keepRunAliveAfterBridgeReadFailure(state, progressText) {
    state.readErrors = Number(state.readErrors || 0) + 1;
    appendProgress(state, progressText || lang(state).bridgeStateRecover);
    if (state.readErrors <= MAX_TRANSIENT_READ_ERRORS && !trim(state.answer).length) {
      state.status = "in_progress";
      state.error = "";
      return true;
    }
    return false;
  }

  // The Bridge keeps the entry of an agent process that exited (killed, crashed): its reads answer at once, with no event.
  function bridgeProcessGone(bridgeState) {
    bridgeState = bridgeState || {};
    var status = trim(bridgeState.status).toLowerCase();
    return bridgeState.alive !== true && (status === "exited" || status === "closed" || status === "error");
  }

  // The end of a turn stopped by the user. The interrupt waits for the agent while the page keeps reading the turn: the
  // latest saved state is the base (the copy read before the wait lost what the reads recorded meanwhile, the end of the
  // turn included), recorded under the lock of the readers, and a turn still running ends as cancelled with the stop
  // notice, as its turn/end would have ended it.
  function recordTurnStopped(state) {
    var held = lockConversationRead(state);
    try {
      state = latestSavedState(state);
      if (!isTerminalStatus(state.status)) {
        markProgressEventsIdle(state);
        state.status = "cancelled";
        state.error = "";
        state.answer = lang(state).closedEarly;
        state.answerIsFinal = true;
        if (state.answerTranscriptRunid !== state.runid) {
          appendTranscript(state, "assistant", state.answer);
          state.answerTranscriptRunid = state.runid;
        }
      }
      state.updatedAt = now();
      saveState(state);
      return state;
    } finally {
      unlockConversationRead(held);
    }
  }

  function shouldInstallForRun(options, provider) {
    if (trim(options.install).length) {
      return boolValue(options.install, false);
    }
    if (normalizeProvider(provider) === "codex" && trim(options.installCodex).length) {
      return boolValue(options.installCodex, false);
    }
    if (isVibeHarness(provider) && trim(options.installVibe).length) {
      return boolValue(options.installVibe, false);
    }
    if (normalizeProvider(provider) === "claude" && trim(options.installClaude).length) {
      return boolValue(options.installClaude, false);
    }
    return false;
  }

  function shouldShowAgentPreparingProgress(state, options, provider, installRequested) {
    if (installRequested !== true) {
      return false;
    }
    if (trim(state.externalSessionId || state.codexThreadId || state.sessionId).length) {
      return false;
    }
    if (boolValue(options.forceCodexInstall || options.forceVibeInstall || options.forceClaudeInstall || options.forceInstall || options.forceAgentInstall, false)) {
      return true;
    }
    return state.setupRequired === true || !trim(state.setupReport && state.setupReport.status).length;
  }

  function agentSetupPayload(state, options, installOverride) {
    options = options || {};
    var provider = normalizeProvider(state.provider);
    var harness = providerHarness(provider);
    var install = typeof installOverride === "undefined" ? boolValue(options.install || options.installCodex || options.installVibe || options.installClaude, false) : installOverride === true;
    if (harness === "claude") {
      var claudeSetupScope = providerHomeScopeForRun(options, "claudeHomeScope");
      return {
        claudeHome: claudeSetupScope === "conversation" ? "" : trim(options.claudeHome || state.claudeHome),
        claudeHomeScope: claudeSetupScope,
        homeScope: claudeSetupScope,
        conversationId: state.threadid || state.conversationId || "",
        projectId: state.primaryProject || state.projectId || "",
        userId: state.userId || state.userKey || "",
        agentProfile: state.agentProfile || state.skillProfile || options.agentProfile || options.skillProfile || "",
        skillProfile: state.skillProfile || options.skillProfile || options.agentProfile || "",
        assistantContext: state.assistantContext || options.assistantContext || "",
        assistantSurface: state.assistantSurface || options.assistantSurface || "",
        // as the start: a setup that writes the conversation's home keeps its c8o command
        editProfile: editProfileApplies(state, options) ? effectiveEditProfile(state.editProfile) : "",
        claudePath: trim(options.claudePath || options.commandPath),
        install: install ? "true" : "false",
        login: typeof options.login === "undefined" ? (typeof options.claudeLogin === "undefined" ? "" : options.claudeLogin) : options.login,
        loginStatus: typeof options.loginStatus === "undefined" ? (typeof options.claudeLoginStatus === "undefined" ? "" : options.claudeLoginStatus) : options.loginStatus,
        forceLogin: typeof options.forceLogin === "undefined" ? "" : options.forceLogin,
        nodeVersion: trim(options.nodeVersion),
        nodeDir: trim(options.nodeDir || options.nodeInstallDir),
        npmPath: trim(options.npmPath),
        allowNodeDownload: typeof options.allowNodeDownload === "undefined" ? "" : options.allowNodeDownload,
        claudePackage: trim(options.claudePackage),
        claudeVersion: trim(options.claudeVersion),
        forceClaudeInstall: typeof options.forceClaudeInstall === "undefined" ? "" : options.forceClaudeInstall,
        mcpSkillsSourceDir: trim(options.mcpSkillsSourceDir || options.skillsSourceDir || options.convertigoMcpDir),
        skipSkillsInstall: typeof options.skipSkillsInstall === "undefined" ? "" : options.skipSkillsInstall,
        mcpEndpoint: state.mcpEndpoint,
        browserDebugUrl: trim(options.browserDebugUrl),
        browserDevToolsJsonUrl: trim(options.browserDevToolsJsonUrl),
        browserDevToolsWebSocketUrl: trim(options.browserDevToolsWebSocketUrl),
        playwrightCdpEndpoint: trim(options.playwrightCdpEndpoint || options.viewerCdpEndpoint),
        playwrightMcpEndpoint: trim(options.playwrightMcpEndpoint),
        viewerCdpEndpoint: trim(options.viewerCdpEndpoint),
        agentRevealMode: revealModeOption(options),
        model: state.model || "",
        reasoningEffort: state.reasoningEffort || ""
      };
    }
    if (harness === "codex") {
      var codexScope = codexHomeScopeForRun(options);
      return {
        codexHome: codexHomeForRun(options, codexScope),
        codexHomeScope: codexScope,
        conversationId: state.threadid || state.conversationId || "",
        projectId: state.primaryProject || state.projectId || "",
        userId: state.userId || state.userKey || "",
        agentProfile: state.agentProfile || state.skillProfile || options.agentProfile || options.skillProfile || "",
        skillProfile: state.skillProfile || options.skillProfile || options.agentProfile || "",
        assistantContext: state.assistantContext || options.assistantContext || "",
        assistantSurface: state.assistantSurface || options.assistantSurface || "",
        // as the start: a setup that writes the conversation's home keeps its c8o command
        editProfile: editProfileApplies(state, options) ? effectiveEditProfile(state.editProfile) : "",
        codexPath: trim(options.codexPath || options.commandPath),
        install: install ? "true" : "false",
        codexLogin: typeof options.codexLogin === "undefined" ? (typeof options.login === "undefined" ? "" : options.login) : options.codexLogin,
        codexLoginStatus: typeof options.codexLoginStatus === "undefined" ? (typeof options.loginStatus === "undefined" ? "" : options.loginStatus) : options.codexLoginStatus,
        forceLogin: typeof options.forceLogin === "undefined" ? "" : options.forceLogin,
        nodeVersion: trim(options.nodeVersion),
        nodeDir: trim(options.nodeDir || options.nodeInstallDir),
        npmPath: trim(options.npmPath),
        allowNodeDownload: typeof options.allowNodeDownload === "undefined" ? "" : options.allowNodeDownload,
        codexPackage: trim(options.codexPackage || options.packageName),
        codexVersion: trim(options.codexVersion || options.packageVersion),
        codexInstallMethod: trim(options.codexInstallMethod || options.installMethod),
        codexInstallTimeoutMs: trim(options.codexInstallTimeoutMs),
        forceCodexInstall: typeof options.forceCodexInstall === "undefined" ? "" : options.forceCodexInstall,
        mcpSkillsSourceDir: trim(options.mcpSkillsSourceDir || options.skillsSourceDir || options.convertigoMcpDir),
        skipSkillsInstall: typeof options.skipSkillsInstall === "undefined" ? "" : options.skipSkillsInstall,
        mcpEndpoint: state.mcpEndpoint,
        browserDebugUrl: trim(options.browserDebugUrl),
        browserDevToolsJsonUrl: trim(options.browserDevToolsJsonUrl),
        browserDevToolsWebSocketUrl: trim(options.browserDevToolsWebSocketUrl),
        playwrightCdpEndpoint: trim(options.playwrightCdpEndpoint || options.viewerCdpEndpoint),
        playwrightMcpEndpoint: trim(options.playwrightMcpEndpoint),
        viewerCdpEndpoint: trim(options.viewerCdpEndpoint),
        agentRevealMode: revealModeOption(options),
        model: state.model || "",
        reasoningEffort: state.reasoningEffort || "",
        serviceTier: state.serviceTier || ""
      };
    }
    var vibeScope = providerHomeScopeForRun(options, "vibeHomeScope");
    return {
      vibeProfile: vibeProfileForProvider(provider),
      install: install ? "true" : "false",
      configure: "true",
      login: typeof options.login === "undefined" ? (typeof options.vibeLogin === "undefined" ? "" : options.vibeLogin) : options.login,
      loginStatus: typeof options.loginStatus === "undefined" ? (typeof options.vibeLoginStatus === "undefined" ? "" : options.vibeLoginStatus) : options.loginStatus,
      forceLogin: typeof options.forceLogin === "undefined" ? "" : options.forceLogin,
      browserDebugUrl: trim(options.browserDebugUrl),
      browserDevToolsJsonUrl: trim(options.browserDevToolsJsonUrl),
      browserDevToolsWebSocketUrl: trim(options.browserDevToolsWebSocketUrl),
      playwrightCdpEndpoint: trim(options.playwrightCdpEndpoint || options.viewerCdpEndpoint),
      playwrightMcpEndpoint: trim(options.playwrightMcpEndpoint),
      viewerCdpEndpoint: trim(options.viewerCdpEndpoint),
      vibeHome: vibeScope === "conversation" ? "" : trim(options.vibeHome),
      vibeHomeScope: vibeScope,
      homeScope: vibeScope,
      conversationId: state.threadid || state.conversationId || "",
      projectId: state.primaryProject || state.projectId || "",
      userId: state.userId || state.userKey || "",
      agentProfile: state.agentProfile || state.skillProfile || options.agentProfile || options.skillProfile || "",
      skillProfile: state.skillProfile || options.skillProfile || options.agentProfile || "",
      assistantContext: state.assistantContext || options.assistantContext || "",
      assistantSurface: state.assistantSurface || options.assistantSurface || "",
      // The conversation's edit profile, as agentStartPayload: once its project's viewer runs, this setup writes the
      // conversation's home again before each message, and without the profile a yaml conversation loses its c8o
      // under the running Vibe.
      editProfile: effectiveEditProfile(state.editProfile),
      mcpEndpoint: state.mcpEndpoint,
      model: state.model || "",
      mcpSkillsSourceDir: trim(options.mcpSkillsSourceDir || options.skillsSourceDir || options.convertigoMcpDir),
      skipSkillsInstall: typeof options.skipSkillsInstall === "undefined" ? "" : options.skipSkillsInstall,
      forceVibeInstall: typeof options.forceVibeInstall === "undefined" ? "" : options.forceVibeInstall,
      forcePythonInstall: typeof options.forcePythonInstall === "undefined" ? "" : options.forcePythonInstall,
      allowPythonDownload: typeof options.allowPythonDownload === "undefined" ? "" : options.allowPythonDownload,
      pythonPath: trim(options.pythonPath),
      pythonInstallDir: trim(options.pythonInstallDir),
      pythonArchiveUrl: trim(options.pythonArchiveUrl),
      pythonArchiveSha256: trim(options.pythonArchiveSha256),
      pythonAssetUrlPrefix: trim(options.pythonAssetUrlPrefix || options.pythonMirrorBaseUrl),
      pythonVersion: trim(options.pythonVersion),
      pythonBuildTag: trim(options.pythonBuildTag),
      pythonPlatform: trim(options.pythonPlatform),
      pythonArchiveFlavor: trim(options.pythonArchiveFlavor),
      agentRevealMode: revealModeOption(options)
    };
  }

  // Before a message, the setup only checks that the agent is installed (Bridge 0.4.28 and later; its start checks it
  // again): the full check ran vibe-acp --version twice, 7 to 10 s on every message, warm ones too (test-nocode).
  function callAgentSetup(state, options, installOverride, presenceOnly) {
    var provider = normalizeProvider(state.provider);
    var setupSequence = providerSequence(provider, "setup");
    var payload = agentSetupPayload(state, options, installOverride);
    if (presenceOnly === true) {
      payload.startupPresenceOnly = "true";
    }
    var setup = bridgeCall(state, setupSequence, payload, 900000);
    return {
      provider: provider,
      sequence: setupSequence,
      result: setup
    };
  }

  function stateForExplicitProviderSetup(state, options) {
    var requested = trim(options && (options.provider || options.agentProvider));
    if (!requested.length || normalizeProvider(requested) === normalizeProvider(state.provider)) {
      return {
        state: state,
        isolated: false
      };
    }
    var setupState = {};
    for (var key in state) {
      if (Object.prototype.hasOwnProperty.call(state, key)) {
        setupState[key] = state[key];
      }
    }
    setupState.provider = normalizeProvider(requested);
    setupState.model = normalizeModel(setupState.provider, options.model || options.agentModel || "");
    setupState.reasoningEffort = normalizeReasoningEffort(options.reasoningEffort || options.reasoningLevel || "");
    setupState.serviceTier = trim(options.serviceTier || options.speedTier);
    setupState.threadid = "";
    setupState.conversationId = "";
    setupState.handle = "";
    setupState.externalSessionId = "";
    setupState.codexThreadId = "";
    setupState.sessionId = "";
    return {
      state: setupState,
      isolated: true
    };
  }

  function runtimeSetupRequested(options) {
    options = options || {};
    return boolValue(options.updateRuntime, false) ||
      boolValue(options.forceRuntimeUpdate, false) ||
      boolValue(options.forceUpdate, false) ||
      boolValue(options.forceCodexInstall, false) ||
      boolValue(options.forceVibeInstall, false) ||
      boolValue(options.forceClaudeInstall, false);
  }

  function stateForRuntimeSetup(providerSetup, options) {
    if (!runtimeSetupRequested(options)) {
      return providerSetup;
    }
    var source = providerSetup.state || {};
    var setupState = {};
    for (var key in source) {
      if (Object.prototype.hasOwnProperty.call(source, key)) {
        setupState[key] = source[key];
      }
    }
    setupState.threadid = "";
    setupState.conversationId = "";
    setupState.handle = "";
    setupState.externalSessionId = "";
    setupState.codexThreadId = "";
    setupState.sessionId = "";
    setupState.primaryProject = "";
    setupState.projectId = "";
    setupState.projectNames = [];
    return {
      state: setupState,
      isolated: true
    };
  }

  function agentSettingsForOptions(options, workspaceRoot, userKey, projectFilter, provider) {
    options = keepNoCodeServerValues(optionsWithRequestFallbacks(options));
    var providerSelector = normalizeProviderSelector(provider || options.provider || options.agentProvider);
    var providerFilter = providerSelector === "all" ? "" : providerSelector;
    var explicitProject = trim(projectFilter || options.targetProject || options.projectName || options.projectId);
    var agentProfile = trim(options.agentProfile || options.skillProfile || options.assistantContext);
    var skillProfile = agentProfile.length ? normalizeSkillProfile(options) : "";
    var mcpEndpoint = trim(options.mcpEndpoint);
    if (!mcpEndpoint.length && skillProfile.length) {
      mcpEndpoint = defaultMcpEndpoint({ agentProfile: skillProfile });
    }
    var payload = {
      provider: providerFilter,
      workspaceRoot: workspaceRoot || resolveWorkspaceRoot(options),
      projectId: explicitProject,
      userId: trim(options.userId) || userKey || "studio",
      conversationId: normalizeConversationId(options.threadid || options.conversationId),
      agentProfile: skillProfile || agentProfile,
      skillProfile: skillProfile,
      assistantContext: trim(options.assistantContext),
      assistantSurface: trim(options.assistantSurface),
      mcpEndpoint: mcpEndpoint,
      codexHome: codexHomeForRun(options, codexHomeScopeForRun(options)),
      codexHomeScope: codexHomeScopeForRun(options),
      codexPath: trim(options.codexPath || options.commandPath),
      vibeHome: trim(options.vibeHome || options.agentHome),
      vibeHomeScope: providerHomeScopeForRun(options, "vibeHomeScope"),
      vibeProfile: vibeProfileForProvider(providerFilter),
      model: trim(options.model),
      reasoningEffort: trim(options.reasoningEffort || options.reasoningLevel),
      serviceTier: trim(options.serviceTier),
      savePreferences: typeof options.savePreferences === "undefined" ? "" : options.savePreferences,
      settingsTimeoutMs: trim(options.settingsTimeoutMs),
      // how old the cached provider settings may be before a full read rediscovers them (a settings Vibe start, ~45 s)
      settingsCacheMaxAgeMs: trim(options.settingsCacheMaxAgeMs),
      checkUpdates: typeof options.checkUpdates === "undefined" ? "" : options.checkUpdates,
      refreshUpdateCheck: typeof options.refreshUpdateCheck === "undefined" ? "" : options.refreshUpdateCheck,
      // A read that says it is full (runtimePresenceOnly false) refreshes the catalog unless it chose otherwise. A panel
      // start or a conversation creation says neither: it keeps the Bridge's caches (a refresh starts a Vibe process,
      // probes every gateway model's efforts and starts the wrapper metadata process).
      refreshModelCatalog: trim(options.refreshModelCatalog).length ? options.refreshModelCatalog
        : (trim(options.runtimePresenceOnly).length ? !boolValue(options.runtimePresenceOnly, false) : ""),
      updateCheckTimeoutMs: trim(options.updateCheckTimeoutMs),
      updateCheckCacheMs: trim(options.updateCheckCacheMs),
      runtimePresenceOnly: typeof options.runtimePresenceOnly === "undefined" ? "" : options.runtimePresenceOnly
    };
    try {
      var settingsTimeout = providerFilter.length && trim(payload.settingsTimeoutMs).length
        ? intValue(payload.settingsTimeoutMs, 25000, 1000, 60000) + 5000 : 120000;
      var settings = bridgeCall(options, "agent_settings", payload, settingsTimeout);
      settings.ok = settings.ok !== false;
      // every reader of the settings (the settings screen, a new conversation, the answer of a setup) sees the refusal
      attachTigoAccessRefusal(settings);
      return applyNoCodeServerDefaults(options, settings);
    } catch (e) {
      return {
        ok: false,
        status: "error",
        error: String(e),
        defaults: {
          provider: "",
          model: "",
          reasoning: ""
        },
        providers: [],
        timestamp: now()
      };
    }
  }

  // The start of a No Code panel reads the settings as its own check does (presence only: what is installed and the
  // cached model catalog). The full read probed Codex, Node and Playwright at every opening, 10 s on test-nocode, and
  // the check waited behind it. It stays for the settings the user opens, and for a catalog not cached yet.
  function panelStartSettings(options, workspaceRoot, userKey, projectFilter, provider) {
    if (normalizeSkillProfile(options) !== "nocode" || trim(options.runtimePresenceOnly).length) {
      return agentSettingsForOptions(options, workspaceRoot, userKey, projectFilter, provider);
    }
    var presenceOptions = {};
    for (var key in options) {
      if (Object.prototype.hasOwnProperty.call(options, key)) {
        presenceOptions[key] = options[key];
      }
    }
    presenceOptions.runtimePresenceOnly = true;
    presenceOptions.checkUpdates = false;
    var settings = agentSettingsForOptions(presenceOptions, workspaceRoot, userKey, projectFilter, provider);
    var providers = settings && settings.providers ? settings.providers : [];
    for (var i = 0; i < providers.length; i++) {
      if (providers[i] && providers[i].status === "configuration_required") {
        return agentSettingsForOptions(options, workspaceRoot, userKey, projectFilter, provider);
      }
    }
    return settings;
  }

  function setupRequiredAnswer(state, setup) {
    var t = lang(state);
    var provider = providerLabel(state.provider);
    var lines = [];
    if (setup && setup.status === "authentication_required") {
      if (normalizeProvider(state.provider) === "codex") {
        lines.push(state.language === "fr" ? "Codex est installé, mais aucune authentification utilisable n'a été trouvée." : "Codex is installed, but no usable authentication was found.");
        lines.push(state.language === "fr" ? "Utilisez le bouton « Se connecter à Codex » pour vous authentifier dans votre navigateur (ou lancez `codex login`), puis revenez dans cette configuration." : "Use the \"Sign in to Codex\" button to authenticate in your browser (or run `codex login`), then return to this configuration.");
      } else if (normalizeProvider(state.provider) === "claude") {
        lines.push(state.language === "fr" ? "Claude Code est installé, mais aucune authentification utilisable n'a été trouvée." : "Claude Code is installed, but no usable authentication was found.");
        lines.push(state.language === "fr" ? "Utilisez le bouton « Se connecter à Claude » pour vous authentifier dans votre navigateur (ou lancez `claude auth login`), puis revenez dans cette configuration." : "Use the \"Sign in to Claude\" button to authenticate in your browser (or run `claude auth login`), then return to this configuration.");
      } else if (isConvertigoMode(state.provider)) {
        lines.push(state.language === "fr" ? "Le mode Convertigo est installé, mais aucune clé d'agent Convertigo n'a été trouvée pour cet utilisateur." : "The Convertigo mode is installed, but no Convertigo agent key was found for this user.");
        if (normalizeSkillProfile(state) === "nocode") {
          lines.push(state.language === "fr" ? "Demandez à l'administrateur de configurer la clé d'agent Convertigo du serveur, puis réessayez. Une réinstallation du runtime n'est pas nécessaire." : "Ask the administrator to configure the server's Convertigo agent key, then retry. Reinstalling the runtime is not necessary.");
        } else {
          lines.push(state.language === "fr" ? "La clé sera fournie automatiquement lors de l'activation ; en attendant, déposez-la dans le fichier `convertigo/llm-api-key` du répertoire agents configuré (par défaut, `agents` du workspace Studio)." : "The key will be provisioned automatically during activation; meanwhile, drop it in `convertigo/llm-api-key` under the configured agents directory (by default, `agents` in the Studio workspace).");
        }
      } else {
        lines.push(state.language === "fr" ? "Vibe est installé, mais aucune clé Mistral n'a été trouvée." : "Vibe is installed, but no Mistral key was found.");
        lines.push(state.language === "fr" ? "Utilisez le bouton « Se connecter à Mistral » pour vous authentifier dans votre navigateur (ou ajoutez `MISTRAL_API_KEY` dans `~/.vibe/.env`), puis revenez dans cette configuration." : "Use the \"Sign in to Mistral\" button to authenticate in your browser (or add `MISTRAL_API_KEY` to `~/.vibe/.env`), then return to this configuration.");
      }
      return lines.join("\n");
    }
    lines.push(t.setupRequired);
    if (setup && setup.messages && setup.messages.length) {
      lines.push("");
      lines.push(state.language === "fr" ? "Diagnostic :" : "Diagnostic:");
      for (var i = 0; i < setup.messages.length && i < 4; i++) {
        lines.push("- " + String(setup.messages[i]));
      }
    }
    lines.push("");
    lines.push((state.language === "fr" ? "Agent : " : "Agent: ") + provider);
    lines.push(t.setupCanInstall);
    return lines.join("\n");
  }

  function setupReadyAnswer(state, setup) {
    var t = lang(state);
    var provider = providerLabel(state.provider);
    var lines = [(state.language === "fr" ? "Agent : " : "Agent: ") + provider, t.setupReady];
    var detail = setup && setup.setup ? setup.setup : {};
    var installation = setup && setup.installation ? setup.installation : {};
    if (installation && installation.attempted === true) {
      if (installation.installed === true) {
        lines.push(state.language === "fr" ? "Installation locale terminée." : "Local installation completed.");
      } else if (installation.reused === true) {
        lines.push(state.language === "fr" ? "Runtime local existant reutilise." : "Existing local runtime reused.");
      }
    }
    if (detail.codex && detail.codex.path) {
      lines.push("Codex: " + detail.codex.path);
    }
    if (detail.vibe && detail.vibe.path) {
      lines.push("Vibe: " + detail.vibe.path);
    }
    if (detail.codexHome) {
      lines.push("CODEX_HOME: " + detail.codexHome);
    } else if (setup && setup.skills && setup.skills.resolvedCodexHome) {
      lines.push("CODEX_HOME: " + setup.skills.resolvedCodexHome);
    }
    if (detail.vibeHome) {
      lines.push("VIBE_HOME: " + detail.vibeHome);
    }
    if (detail.installDir) {
      lines.push((state.language === "fr" ? "Répertoire agent: " : "Agent directory: ") + detail.installDir);
    }
    if (setup && setup.skills && setup.skills.message) {
      lines.push(setup.skills.message);
    }
    if (setup && setup.messages && setup.messages.length) {
      for (var i = 0; i < setup.messages.length && i < 4; i++) {
        var message = String(setup.messages[i] || "");
        if (message.length && lines.indexOf(message) === -1) {
          lines.push(message);
        }
      }
    }
    return lines.join("\n");
  }

  function publicCommandDiagnostic(command) {
    if (!command) {
      return null;
    }
    return {
      found: command.found === true,
      path: String(command.path || ""),
      version: String(command.version || ""),
      error: String(command.error || "")
    };
  }

  function publicInstallationDiagnostic(installation) {
    if (!installation) {
      return null;
    }
    return {
      attempted: installation.attempted === true,
      installed: installation.installed === true || installation.installedNode === true,
      reused: installation.reused === true,
      method: String(installation.method || ""),
      package: String(installation.package || ""),
      stepsCount: installation.steps && installation.steps.length ? installation.steps.length : 0,
      python: installation.python ? {
        attempted: installation.python.attempted === true,
        installed: installation.python.installed === true,
        reused: installation.python.reused === true,
        python: publicCommandDiagnostic(installation.python.python)
      } : null,
      codex: publicCommandDiagnostic(installation.codex)
    };
  }

  function publicSetupReport(report) {
    if (!report) {
      return null;
    }
    var setup = report.setup || {};
    var out = {
      ok: report.ok === true,
      status: String(report.status || ""),
      phase: String(report.phase || ""),
      error: String(report.error || ""),
      authentication: report.authentication ? {
        configured: report.authentication.configured === true,
        status: String(report.authentication.status || ""),
        method: String(report.authentication.method || ""),
        action: String(report.authentication.action || "")
      } : null,
      messages: report.messages || [],
      installation: publicInstallationDiagnostic(report.installation),
      skills: report.skills || null,
      setup: {
        workspaceRoot: String(setup.workspaceRoot || ""),
        installDir: String(setup.installDir || ""),
        venvDir: String(setup.venvDir || ""),
        vibeHome: String(setup.vibeHome || ""),
        codexHome: String(setup.codexHome || ""),
        mcpEndpoint: String(setup.mcpEndpoint || ""),
        model: String(setup.model || ""),
        home: setup.home || null,
        config: setup.config ? {
          selected: setup.config.selected || null
        } : null,
        mcp: setup.mcp ? {
          checked: setup.mcp.checked === true,
          ok: setup.mcp.ok === true,
          hasConvertigo: setup.mcp.hasConvertigo === true,
          error: String(setup.mcp.error || "")
        } : null,
        python: publicCommandDiagnostic(setup.python),
        uv: publicCommandDiagnostic(setup.uv),
        vibe: publicCommandDiagnostic(setup.vibe),
        vibeAcp: publicCommandDiagnostic(setup.vibeAcp),
        codex: publicCommandDiagnostic(setup.codex)
      },
      timestamp: report.timestamp || now()
    };
    return out;
  }

  C8O.assistantAgentBridge.createConversation = function (options) {
    var refused = bridgeCallerRefusal() || noCodeAgentRefusal(true);
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    options = withNoCodeServerSettings(options);
    return timedCall("conversation", function () {
      return createConversationSteps(options);
    });
  };

  function createConversationSteps(options) {
    declareNoCodeProjectMode(options, normalizeThreadId(options.threadid));
    var workspaceRoot = resolveWorkspaceRoot(options);
    var userKey = normalizeUserKey(options.userId);
    var provider = trim(options.provider).length ? normalizeProvider(options.provider) : "all";
    var skillProfile = normalizeSkillProfile(options);
    var requestedProfile = trim(options.agentProfile || options.skillProfile || options.assistantContext);
    var projectFilter = trim(options.targetProject || options.projectName || options.projectId);
    var includeSettings = boolValue(options.includeSettings, true);
    var requestedThreadId = normalizeThreadId(options.threadid);
    var resumedLatest = false;
    var hasQuestion = trim(options.Question || options.question || options.userQuestion).length > 0;
    var shouldResumeLatest = boolValue(options.resumeLatest, false);
    if (!requestedThreadId.length && !boolValue(options.forceNew, false) && shouldResumeLatest) {
      var latest = latestConversationRecord(workspaceRoot, userKey, projectFilter, provider, skillProfile);
      if (latest !== null) {
        requestedThreadId = normalizeConversationId(latest.conversationId || latest.threadid);
        options.threadid = requestedThreadId;
        resumedLatest = requestedThreadId.length > 0;
      }
    }
    if (!requestedThreadId.length && !hasQuestion) {
      setBuffer("", "");
      var previewSettings = includeSettings ? panelStartSettings(options, workspaceRoot, userKey, projectFilter, provider) : null;
      sendMark("settings", { workspaceRoot: workspaceRoot, provider: provider });
      var previewDefaults = applyAgentSettingsDefaults(options, previewSettings, provider);
      if (previewSettings !== null && !boolValue(options.restoreConversation, false)) {
        prewarmNoCodeConversation(options, previewDefaults.provider);
      }
      var resolvedProvider = provider === "all" ? "" : (previewDefaults.provider || provider);
      return {
        ok: true,
        id: "",
        object: "agent.conversation",
        provider: resolvedProvider,
        model: previewDefaults.model || "",
        status: provider === "all" ? "agent_selection_required" : "new_conversation_ready",
        setupRequired: false,
        requiresAgentSelection: provider === "all",
        resumed: false,
        state: null,
        conversation: null,
        conversations: publicConversations(workspaceRoot, userKey, "", false, "all", skillProfile),
        settings: previewSettings,
        AIData: {
          type: "agent",
          threadid: "",
          explanation: "",
          progress: "",
          setupRequired: false,
          setup: null,
          warnings: [],
          messages: []
        }
      };
    }
    if (!requestedThreadId.length && provider === "all") {
      setBuffer("", "");
      var emptySettings = includeSettings ? panelStartSettings(options, workspaceRoot, userKey, projectFilter, provider) : null;
      var emptyDefaults = applyAgentSettingsDefaults(options, emptySettings, provider);
      if (emptySettings !== null && !boolValue(options.restoreConversation, false)) {
        prewarmNoCodeConversation(options, emptyDefaults.provider);
      }
      return {
        ok: true,
        id: "",
        object: "agent.conversation",
        provider: "",
        model: "",
        status: "agent_selection_required",
        setupRequired: false,
        requiresAgentSelection: true,
        resumed: false,
        state: null,
        conversation: null,
        conversations: publicConversations(workspaceRoot, userKey, "", false, "all", skillProfile),
        settings: emptySettings,
        AIData: {
          type: "agent",
          threadid: "",
          explanation: "",
          progress: "",
          setupRequired: false,
          setup: null,
          warnings: [],
          messages: []
        }
      };
    }
    var creationSettings = includeSettings ? agentSettingsForOptions(options, workspaceRoot, userKey, projectFilter, provider) : null;
    sendMark("settings");
    var creationDefaults = applyAgentSettingsDefaults(options, creationSettings, provider);
    if (creationDefaults.provider.length) {
      provider = creationDefaults.provider;
    }
    var state = readState(requestedThreadId);
    if (state === null) {
      applySkillAgentProfile(options, requestedProfile, requestedThreadId, projectFilter);
      state = createState(options);
    }
    state = ensureState(state);
    if (!trim(state.model).length && creationDefaults.model.length) {
      state.model = creationDefaults.model;
    }
    if (!trim(state.reasoningEffort).length && creationDefaults.reasoningEffort.length) {
      state.reasoningEffort = normalizeReasoningEffort(creationDefaults.reasoningEffort);
    }
    state.updatedAt = now();
    saveState(state);
    sendMark("state", state);
    if (!isTerminalStatus(state.status) && trim(state.runid).length && C8O.assistantAgentBridge.readResponse) {
      try {
        C8O.assistantAgentBridge.readResponse({
          threadid: state.threadid,
          runid: state.runid,
          limit: 100,
          waitMs: 0
        });
        state = readState(state.threadid) || state;
        state = ensureState(state);
      } catch (_ignoreCreateConversationRead) {}
    } else {
      setBuffer("", "");
    }
    var prewarming = false;
    if (!hasQuestion && (resumedLatest || requestedThreadId.length > 0)) {
      prewarming = prewarmCodexAppServer(state, options);
    }
    sendMark("read");
    return {
      ok: true,
      id: state.threadid,
      object: "agent.conversation",
      provider: state.provider,
      model: state.model || "",
      status: state.status,
      resumed: resumedLatest || requestedThreadId.length > 0,
      prewarming: prewarming,
      state: publicState(state),
      conversation: publicConversation(readJsonFile(new File(state.conversationFile)) || {}),
      conversations: publicConversations(state.workspaceRoot, state.userKey, "", false, "all", normalizeSkillProfile(state)),
      settings: includeSettings ? (creationSettings || agentSettingsForOptions(options, state.workspaceRoot, state.userKey, state.primaryProject || state.projectId, state.provider)) : null,
      AIData: conversationAIData(state, options.historyLimit)
    };
  }

  // Resolve only trusted identity/ownership here. The private native sequence may
  // read account metadata before the first conversation; never create one.
  C8O.assistantAgentBridge.quota = function(options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var provider = normalizeProvider(options.provider);
    var empty = {status:"ok",quota:{provider:provider,source:"wrapper",available:false,kind:"limits",windows:[],updatedAt:null}};
    var id = normalizeThreadId(options.threadid);
    if (!id.length) { empty.accountAllowed = true;return empty; }
    var state = id.length ? readState(id) : null;
    if (!state || String(state.userKey) !== normalizeUserKey(options.userId) || normalizeProvider(state.provider) !== provider) { return empty; }
    // This server-only handle is consumed by a Private SequenceStep after the facade's session guard.
    return {status:"ok",quota:empty.quota,handle:trim(state.handle),accountAllowed:true};
  };

  C8O.assistantAgentBridge.settings = function (options) {
    var refused = bridgeCallerRefusal() || noCodeAgentRefusal(true);
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(optionsWithRequestFallbacks(options));
    options = withNoCodeServerSettings(options, true);
    return timedCall("settings", function () {
      return settingsSteps(options);
    });
  };

  // The last refusal of TigoAccess for the Convertigo agent of a desktop Studio: TigoAccessBootstrap keeps its code in
  // <agents>/convertigo/tigo-access-refusal.json (no credential) and removes it once a key is in place. The settings
  // show its reason and what to do instead of a bare "Needs setup".
  function attachTigoAccessRefusal(settings) {
    if (!settings || !settings.providers || !settings.providers.length || !isLocalStudio()) {
      return;
    }
    var refusal = null;
    try {
      var file = new File(new File(agentsDirectory(String(Engine.USER_WORKSPACE_PATH)), "convertigo"), "tigo-access-refusal.json");
      if (file.isFile() && file.length() < 4096) {
        var data = JSON.parse(String(new java.lang.String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8)));
        var code = trim(data && data.code).replace(/[^A-Za-z0-9_]/g, "").substring(0, 64);
        if (code.length) {
          refusal = { code: code, at: trim(data.at) };
        }
      }
    } catch (_ignoreNoRefusal) {}
    if (refusal === null) {
      return;
    }
    for (var i = 0; i < settings.providers.length; i++) {
      var entry = settings.providers[i];
      if (entry && trim(entry.id) === "convertigo") {
        entry.accessRefusal = refusal;
      }
    }
  }

  function settingsSteps(options) {
    var workspaceRoot = resolveWorkspaceRoot(options);
    var userKey = normalizeUserKey(options.userId);
    var provider = trim(options.provider).length ? normalizeProviderSelector(options.provider) : "all";
    var projectFilter = trim(options.targetProject || options.projectName || options.projectId);
    var settings = agentSettingsForOptions(options, workspaceRoot, userKey, projectFilter, provider);
    sendMark("settings", { workspaceRoot: workspaceRoot, provider: provider });
    // the settings screen and its saves read only the settings: listing a No Code user's conversations took 5 s of each
    // of their calls (test-nocode, 16/11)
    var conversations = trim(options.withConversations).toLowerCase() === "false" ? []
      : publicConversations(workspaceRoot, userKey, "", false, "all", normalizeSkillProfile(options));
    sendMark("conversations");
    return {
      ok: settings.ok !== false,
      status: settings.status || (settings.ok === false ? "error" : "ready"),
      provider: provider,
      userKey: userKey,
      workspaceRoot: workspaceRoot,
      settings: settings,
      preferences: settings.preferences || null,
      defaults: settings.defaults || {
        provider: "",
        model: "",
        reasoning: ""
      },
      providers: settings.providers || [],
      conversations: conversations,
      timestamp: now()
    };
  }

  C8O.assistantAgentBridge.setupAgent = function (options) {
    var refused = bridgeCallerRefusal() || noCodeAgentRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(optionsWithRequestFallbacks(options || {}));
    options = withNoCodeServerSettings(options);
    var threadid = normalizeThreadId(options.threadid);
    var state = threadid.length ? readState(threadid) : null;
    var agentChanged = noCodeAgentChanged(options, state);
    if (agentChanged !== null) {
      return agentChanged;
    }
    if (state === null && !threadid.length && !trim(options.provider || options.agentProvider).length) {
      return {
        ok: true,
        id: "",
        object: "agent.setup",
        status: "agent_selection_required",
        provider: "",
        model: "",
        installRequested: false,
        setupRequired: false,
        requiresAgentSelection: true,
        canInstall: false,
        setup: null,
        state: null,
        message: ""
      };
    }
    if (state === null) {
      state = createState(options);
    }
    state = ensureState(state);
    var updateRequested = runtimeSetupRequested(options);
    var providerSetup = stateForRuntimeSetup(stateForExplicitProviderSetup(state, options), options);
    state = providerSetup.state;
    var loginProvider = normalizeProvider(state.provider);
    var loginRequested = isResidentProvider(loginProvider) && hasProviderLoginRequest(options);
    if (loginRequested) {
      var loginInfo = callAgentSetup(state, options, false);
      var login = loginInfo.result || {};
      state.setupRequired = login.authenticated !== true;
      state.setupReport = {
        ok: login.authenticated === true,
        status: login.status || "login_required",
        authentication: {
          configured: login.authenticated === true,
          status: login.authenticated === true ? "configured" : "missing",
          action: login.authenticated === true ? "" : providerLoginAction(loginProvider)
        }
      };
      state.updatedAt = now();
      if (!providerSetup.isolated) {
        saveState(state);
        setStateBuffer(state);
      }
      return {
        ok: login.ok !== false,
        id: state.threadid,
        object: "agent.login",
        status: login.status || (login.authenticated === true ? "authenticated" : "login_required"),
        provider: loginProvider,
        setupRequired: login.authenticated !== true,
        login: login,
        state: publicState(state),
        message: login.message || login.error || ""
      };
    }
    if (updateRequested) {
      if (normalizeProvider(state.provider) === "codex") {
        options.forceCodexInstall = true;
      } else if (normalizeProvider(state.provider) === "claude") {
        options.forceClaudeInstall = true;
      } else {
        options.forceVibeInstall = true;
      }
    }
    if (trim(state.threadid).length) {
      clearCancellationRequested(state.threadid);
    }
    if (trim(options.model || options.agentModel).length) {
      state.model = normalizeModel(state.provider, options.model || options.agentModel);
    } else if (!trim(state.model).length) {
      state.model = normalizeModel(state.provider, "");
    }
    if (trim(options.reasoningEffort || options.reasoningLevel || options.modelReasoningEffort).length) {
      state.reasoningEffort = normalizeReasoningEffort(options.reasoningEffort || options.reasoningLevel || options.modelReasoningEffort);
    }
    if (trim(options.serviceTier || options.speedTier).length) {
      state.serviceTier = trim(options.serviceTier || options.speedTier);
    }
    state.language = detectLanguage(options.userQuestion || options.Question || "");
    if (!updateRequested) {
      enrichViewerDebugOptions(options, state);
    }
    var install = boolValue(options.diagnosticOnly, false) ? false : true;
    var setupInfo = callAgentSetup(state, options, install);
    var setup = setupInfo.result || {};
    var publicSetup = publicSetupReport(setup);
    state.setupReport = publicSetup;
    state.setupRequired = setup.ok !== true;
    state.lastStatusText = setup.ok === true ? lang(state).setupReady : lang(state).setupRequired;
    state.updatedAt = now();
    if (!providerSetup.isolated) {
      saveState(state);
      setStateBuffer(state);
    }
    var setupConversationId = setup.ok === true ? "" : state.threadid;
    var refreshedSettings = null;
    if (setup.ok === true) {
      options.checkUpdates = true;
      options.refreshUpdateCheck = true;
      refreshedSettings = agentSettingsForOptions(
        options,
        state.workspaceRoot,
        state.userKey,
        state.primaryProject || state.projectId,
        state.provider
      );
    }
    return {
      ok: setup.ok === true,
      id: setupConversationId,
      object: "agent.setup",
      status: setup.status || (setup.ok === true ? "ready" : "missing"),
      provider: state.provider,
      model: state.model || "",
      reasoningEffort: state.reasoningEffort || "",
      serviceTier: state.serviceTier || "",
      installRequested: install,
      setupRequired: setup.ok !== true,
      canInstall: true,
      setup: publicSetup,
      settings: refreshedSettings,
      state: publicState(state),
      message: setup.ok === true ? setupReadyAnswer(state, setup) : setupRequiredAnswer(state, setup)
    };
  };

  function sequenceScopeValue(scope, name) {
    try {
      if (scope && typeof scope[name] !== "undefined") {
        return scope[name];
      }
    } catch (_ignoreSequenceScopeValue) {}
    return requestParameter(name);
  }

  function sequenceArrayValue(value) {
    return value && Object.prototype.toString.call(value) === "[object Array]";
  }

  function parseSequenceFiles(value) {
    var text = trim(value);
    if (!text.length) {
      return [];
    }
    try {
      var parsed = JSON.parse(text);
      if (sequenceArrayValue(parsed)) {
        return parsed;
      }
      if (parsed && sequenceArrayValue(parsed.files)) {
        return parsed.files;
      }
      if (parsed) {
        return [parsed];
      }
    } catch (_ignoreParseSequenceFiles) {}
    return [{ raw: text }];
  }

  function sequenceFileValue(file, names) {
    if (!file) {
      return "";
    }
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      if (file[name] !== null && typeof file[name] !== "undefined") {
        var value = trim(file[name]);
        if (value.length) {
          return value;
        }
      }
    }
    return "";
  }

  function isImageAttachment(file) {
    var path = sequenceFileValue(file, ["path", "filepath", "filePath", "localPath", "absolutePath"]);
    var type = sequenceFileValue(file, ["type", "mime", "mimeType", "content_type", "contentType"]).toLowerCase();
    var name = sequenceFileValue(file, ["filename", "name", "file_name"]).toLowerCase();
    return type.indexOf("image/") === 0 || /\.(png|jpe?g|gif|webp)$/.test(name) || /\.(png|jpe?g|gif|webp)$/.test(path.toLowerCase());
  }

  function attachedImagePaths(value) {
    var files = parseSequenceFiles(value);
    var paths = [];
    for (var i = 0; i < files.length; i++) {
      var file = files[i] || {};
      var path = sequenceFileValue(file, ["path", "filepath", "filePath", "localPath", "absolutePath"]);
      if (path.length && isImageAttachment(file) && paths.indexOf(path) === -1) {
        paths.push(path);
      }
    }
    return paths;
  }

  // A file the user attaches that is not an image reaches the agent by its name, and the MCP reads it: its sheets and
  // rows, or its text (lib_ConvertigoMCP js/attachment_read.js). Only the images go to the Agent Bridge, and a No Code
  // agent cannot open the attachments folder (its tool policy and Landlock, lib_ConvertigoAgentBridge agentSandbox):
  // test-nocode 16/11, an attached xlsx answered "permission denied" to the agent's shell and file tools. Its line gives
  // the tool and no path. An MCP older than the tool keeps the former line. Checked at each prompt: an MCP installed
  // after this project is seen at once.
  var ATTACHMENT_READ_TOOLS = {
    nocode: { sequence: "tools_nocode_attachment_read", tool: "nocode-attachment-read" },
    studio: { sequence: "tools_attachment_read", tool: "attachment-read" }
  };
  var attachmentReadProbe = function (sequenceName) {
    try {
      var project = Engine.theApp.databaseObjectsManager.getOriginalProjectByName("lib_ConvertigoMCP");
      return project != null && project.getSequenceByName(sequenceName) != null;
    } catch (_ignoreNoMcp) {
      return false;
    }
  };

  function attachmentReadTool(noCode) {
    var entry = ATTACHMENT_READ_TOOLS[noCode ? "nocode" : "studio"];
    return attachmentReadProbe(entry.sequence) === true ? entry.tool : "";
  }

  // readTool: the MCP tool that reads a file that is not an image ("" without it); noCode: the agent cannot open the path
  function sequenceAttachmentLine(file, index, readTool, noCode) {
    var label = sequenceFileValue(file, ["filename", "name", "file_name", "id", "object"]);
    var path = sequenceFileValue(file, ["path", "filepath", "filePath", "localPath", "absolutePath", "file"]);
    var type = sequenceFileValue(file, ["type", "mime", "mimeType", "content_type", "contentType"]);
    var id = sequenceFileValue(file, ["id", "file_id", "fileId"]);
    var size = sequenceFileValue(file, ["bytes", "size", "length"]);
    var raw = sequenceFileValue(file, ["raw"]);
    var readable = trim(readTool).length > 0 && label.length > 0 && !isImageAttachment(file);
    var parts = [];
    parts.push("attachment " + (index + 1));
    if (label.length) parts.push("name=" + label);
    if (path.length && !(readable && noCode)) parts.push("path=" + path);
    if (type.length) parts.push("type=" + type);
    if (id.length) parts.push("id=" + id);
    if (size.length) parts.push("size=" + size);
    if (raw.length) parts.push("raw=" + raw);
    if (readable) parts.push("read it with `" + readTool + "` {\"name\": " + JSON.stringify(label) + "}");
    return parts.join("; ");
  }

  function simpleViewerFollowupText(value) {
    var text = trim(String(value || ""));
    if (!text.length || text.length > 160) {
      return false;
    }
    var normalized = (" " + text.toLowerCase().replace(/[’']/g, " ") + " ");
    var actionHits = [
      " encore ", " fois ", " clique ", " cliquer ", " clic ", " appuie ", " appuis ",
      " appuyer ", " bouton ", " boutons ", " reteste ", " re-teste ", " refais ",
      " recommence ", " continue "
    ];
    var hasAction = false;
    for (var i = 0; i < actionHits.length; i++) {
      if (normalized.indexOf(actionHits[i]) !== -1) {
        hasAction = true;
        break;
      }
    }
    if (!hasAction) {
      return false;
    }
    var mutationHits = [
      " modifie ", " modifier ", " corrige ", " corriger ", " change ", " changer ",
      " ajoute ", " ajouter ", " supprime ", " supprimer ", " crée ", " creer ",
      " créer ", " patch ", " yaml ", " code ", " composant ", " sequence ", " séquence "
    ];
    for (var j = 0; j < mutationHits.length; j++) {
      if (normalized.indexOf(mutationHits[j]) !== -1) {
        return false;
      }
    }
    return true;
  }

  function shouldUseSimpleViewerFollowup(rawQuestion, options) {
    return trim(options && options.threadid).length > 0 &&
      trim(options && (options.targetProject || options.projectName || options.projectId)).length > 0 &&
      existingViewerCdpEndpoint(options).length > 0 &&
      boolValue(options && options.browserControlReady, true) &&
      simpleViewerFollowupText(rawQuestion);
  }

  function buildSequencePrompt(rawQuestion, options) {
    options = options || {};
    var targetProject = trim(options.targetProject);
    if (!targetProject.length) {
      targetProject = trim(options.projectName);
    }
    var capabilityProfile = assistantProfileDescriptor(options);
    var userId = trim(options.userId);
    var isStudioSurface = !userId.length || userId.toLowerCase() === "studio";
    var isNoCodeSurface = !isStudioSurface;
    var hasFlowCapability = isStudioSurface && flowCapabilityAvailable();
    var routingHint = capabilityProfile.id;
    var selectedThread = trim(options.threadid);
    var uploadedFiles = parseSequenceFiles(options.AIFiles);
    var promptParts = [];
    promptParts.push(isNoCodeSurface ? "You are an AI agent integrated in Convertigo NoCode Studio (C8Oforms)." : "You are an AI coding agent integrated in Convertigo Studio.");
    promptParts.push(isNoCodeSurface
      ? "Your job is to help the user inspect, explain, and improve forms, no-code applications, pages, fields, roles, publication, permissions, and data sources through Convertigo tools."
      : (hasFlowCapability
        ? "Your job is to inspect, edit, test, and validate Convertigo projects with the Legacy or Flow capability pack that owns the target model."
        : "Your job is to inspect, edit, test, and validate Convertigo projects with the standard Convertigo capability pack."));
    promptParts.push("Reply to the user in the same language as their message. The system and operational instructions are in English, but the user-facing answer must follow the user's language.");
    promptParts.push("While working, provide short user-facing progress updates when the agent interface supports streamed updates. Keep them factual, one or two sentences, in the user's language, and do not reveal hidden chain-of-thought; summarize what you are doing, what you found, or what you will try next.");
    promptParts.push("");
    promptParts.push(isNoCodeSurface ? "Convertigo NoCode context:" : "Convertigo Studio context:");
    promptParts.push("- Surface profile: " + (isNoCodeSurface ? "nocode" : "studio"));
    if (!isNoCodeSurface) {
      promptParts.push("- Routing hint: " + routingHint + " (a hint only; explicit user intent and the selected project's model take precedence).");
    }
    promptParts.push("- Authoring policy: " + (isNoCodeSurface ? capabilityProfile.authoringPolicy : (hasFlowCapability ? "route-by-target-model" : "legacy-only")));
    promptParts.push("- Selected project: " + (targetProject.length ? targetProject : "none"));
    if (isNoCodeSurface) {
      promptParts.push("- Project selection is optional in this surface. Do not require an Eclipse/Studio selected project before inspecting or explaining C8Oforms/no-code resources.");
    }
    promptParts.push("- Assistant conversation/thread id: " + (selectedThread.length ? selectedThread : "none"));
    // The change mode of the Studio ("Confirmer avant de modifier", "Lecture seule"): the MCP enforces it, the line says it.
    if (!isNoCodeSurface) {
      try {
        promptParts.push(writeConfirmModule().studioPromptLine(studioWriteConfirmMode(options)));
      } catch (_ignoreChangeMode) {}
    }
    // The edit profile of the conversation (A/B of the editing surfaces): the MCP and the agent's home enforce it.
    var promptEditProfile = isNoCodeSurface ? "" : normalizeEditProfile(options.editProfile);
    if (promptEditProfile.length) {
      promptParts.push(EDIT_PROFILE_PROMPT_LINES[promptEditProfile]);
    }
    var normalizedProvider = trim(options.provider).toLowerCase();
    var isVibeProvider = isVibeHarness(normalizedProvider);
    var promptMcpEndpoint = trim(options.mcpEndpoint);
    promptParts.push("- MCP endpoint: " + (promptMcpEndpoint.length ? promptMcpEndpoint : "managed by Agent Bridge"));
    var codexPlaywrightLine = "- Managed JxBrowser proof routes are `tools.mcp__playwright__browser_tabs`, `tools.mcp__playwright__browser_find`, and `tools.mcp__playwright__browser_evaluate`. Call them directly and do not enumerate Playwright metadata.";
    if (normalizedProvider === "codex" && !isNoCodeSurface && promptEditProfile === "yaml") {
      // the yaml profile: the c8o command and the edit profile section of the agent's home replace the Convertigo MCP
      // routes (its edit tools are not offered); the Playwright proof routes stay
      promptParts.push(codexPlaywrightLine);
    }
    if (normalizedProvider === "codex" && !isNoCodeSurface && promptEditProfile !== "yaml") {
      promptParts.push("- Codex callable routes for the standard Convertigo path are already known: `tools.mcp__convertigo__project_list`, `tools.mcp__convertigo__marketplace_import`, `tools.mcp__convertigo__mobile_builder_open`, `tools.mcp__convertigo__upsert_crud`, `tools.mcp__convertigo__crud_proof`, `tools.mcp__convertigo__ngx_page_create`, `tools.mcp__convertigo__databaseobject_tree_get`, `tools.mcp__convertigo__databaseobject_tree_apply`, `tools.mcp__convertigo__palette_list`, `tools.mcp__convertigo__palette_describe`, and `tools.mcp__convertigo__batch_call`. Call these directly through `exec`; do not query `ALL_TOOLS` to locate or inspect them.");
      promptParts.push("- For a new standard NGX application, the canonical bootstrap call is `tools.mcp__convertigo__marketplace_import({project:\"template_ngxBuilderIonic\", importedProjectName:\"<targetProject>\"})`. Use the derived target name exactly once, then continue against that imported project.");
      promptParts.push("- Treat the callable MCP schemas and named recipes as authoritative. Do not run shell, PowerShell, `rg`, or workspace searches to rediscover MCP tool names, signatures, or examples; after an argument error, correct the call from its schema or the named recipe.");
      promptParts.push("- Never recursively search a drive root, user profile, workspace root, or generated frontend tree for builder/browser diagnostics. Use `mobile_builder_open`, `log_view`, and the managed Playwright target.");
      promptParts.push("- For a new UI project, launch `mobile_builder_open({project:\"<targetProject>\",wait:false})` once immediately after import; do not call it with `stateOnly:true` before launch. If the launch reports Node download, npm install, or a cold Angular build, finish useful mutations and use one `stateOnly:true,wait:true,timeoutSec:180` readiness call instead of repeated 30-second polls.");
      promptParts.push(codexPlaywrightLine);
      promptParts.push("- Named Convertigo resources are read directly with `read_mcp_resource({server:\"convertigo\",uri:...})`; do not enumerate resource catalogs first.");
    }
    if (normalizedProvider === "claude" && !isNoCodeSurface) {
      // the yaml profile: the c8o command and the edit profile section of CLAUDE.md replace the Convertigo MCP routes (the
      // server refuses its edit tools); the Playwright proof routes stay
      if (promptEditProfile !== "yaml") {
        promptParts.push("- Convertigo MCP tools are exposed as `mcp__convertigo__<tool-name>` (for example `mcp__convertigo__project-list`, `mcp__convertigo__mobile-builder-open`, `mcp__convertigo__databaseobject-tree-apply`, `mcp__convertigo__batch-call`). Use them directly; do not search the filesystem for tool definitions.");
      }
      promptParts.push("- Managed JxBrowser proof routes are `mcp__playwright__browser_tabs`, `mcp__playwright__browser_snapshot`, `mcp__playwright__browser_click`, and `mcp__playwright__browser_evaluate`, attached to the Studio viewer over CDP. Use them only after `mobile-builder-open` reports `browserDebugPortMatched:true` and `browserControlReady:true`, and never open another browser, tab, or page.");
    }
    var viewerControlReady = boolValue(options.browserControlReady, true);
    var viewerCdpEndpoint = viewerControlReady ? existingViewerCdpEndpoint(options) : "";
    var establishedAgentFollowup = boolValue(options.establishedAgentFollowup, false);
    if (targetProject.length && viewerCdpEndpoint.length) {
      promptParts.push("- Latest Studio viewer CDP endpoint for this turn: " + viewerCdpEndpoint);
      promptParts.push("- Ignore older Studio viewer CDP endpoints from previous conversation history; they are stale after a builder/view restart.");
      promptParts.push("- Browser proof must use the managed Playwright MCP/browser-control tools attached to that Studio JxBrowser endpoint and the selected capability pack's viewer readiness contract. If the browser remains blank or attached elsewhere after readiness, report the managed configuration problem; do not open a separate browser, tab, page, Node script, or raw CDP workaround.");
    }
    var simpleViewerFollowup = shouldUseSimpleViewerFollowup(rawQuestion, options);
    if (simpleViewerFollowup) {
      promptParts.push("");
      promptParts.push("Fast path for this turn:");
      promptParts.push("- This is a simple follow-up action on an already selected project and an already attached Studio viewer. Do not bootstrap the full Convertigo guidance again.");
      promptParts.push("- Do not use or reread unchanged managed skills, do not call `resources/list`, `prompts/list`, `convertigo.read_mcp_resource`, `project-list`, or broad tree inspection before acting. Exception: if the Agent Bridge preflight reports a changed skill bundle, fully read the exact listed `SKILL.md` files before acting.");
      promptParts.push("- Do not run shell, PowerShell, UIAutomation, Node scripts, raw CDP, external browsers, or new tabs.");
      promptParts.push("- First call `playwright.browser_tabs({action:\"list\"})` and confirm the single page is on the selected project viewer URL. If it is already on the viewer, perform the requested click/check directly with Playwright.");
      promptParts.push("- If the current browser target is stale or blank, use the selected capability pack's readiness operation and start the viewer asynchronously only when needed, then retry Playwright after readiness.");
    } else if (establishedAgentFollowup) {
      promptParts.push("");
      promptParts.push("Continuation rules for this turn:");
      promptParts.push("- This agent conversation already completed its Convertigo bootstrap for the current MCP endpoint. Reuse the skill and guidance already present in the conversation context.");
      promptParts.push("- Do not reread an unchanged managed `SKILL.md`, `convertigo://capabilities`, `convertigo://guides/start`, or any guide already read in this conversation. If the Agent Bridge preflight reports a changed skill bundle, its exact re-read list takes precedence. Do not repeat catalog discovery.");
      promptParts.push("- Read only the smallest new specialized recipe if this request introduces a genuinely new route not covered by the conversation, or repeat bootstrap only if the MCP reports a guidance-version mismatch, the endpoint changed, or the Agent Bridge reports a changed skill bundle.");
      promptParts.push("- Reuse object classes, property shapes, target QNames, and tool contracts that already succeeded in this conversation or are present in a targeted tree read. Do not reconfirm them through `palette-list`, `palette-describe`, or `ALL_TOOLS` metadata.");
      promptParts.push("- For `databaseobject-tree-get`, use `childrenDepth` for recursive descendants; `depth` is only a compatibility alias. Request the needed subtree once instead of walking one QName level per call.");
      promptParts.push("- `databaseobject-tree-apply` always takes the target QName in `target`, never in `qname`. With `at:\"inside\"`, the submitted `tree` is the one child to create and must include its own `className` and `name`; never send a children-only wrapper. Put sibling creations in separate optimized `batch-call` entries.");
      promptParts.push("- For unfamiliar NGX objects, call `palette-list` with the exact intended parent QName as `target`, then pass the returned logical `className` unchanged to `palette-describe`. Do not list from the project root and guess a `#logicalId`.");
      promptParts.push("- For common NGX primitives, treat `UIStyle#UIStyle.styleContent`, `UIAttribute#UIAttribute.attrName/attrValue`, `UIDynamicElement#TextItem`, `UIText#UIText.textValue`, `UIPageEvent#UIPageEvent.viewEvent`, and `UICustomAction#UICustomAction.actionValue` as known contracts. Use one targeted palette lookup only when the requested object or property is genuinely unfamiliar.");
      promptParts.push("- Group independent mutations for one intent in one `batch-call` using `{calls:[{tool:\"databaseobject-tree-apply\",arguments:{...}}],onError:\"stop\",optimizeMutations:true}`. It performs one final refresh, save, and mobile-builder notification; do not separately save after a successful optimized mutation batch.");
      promptParts.push("- When this turn changes NGX pages, components, styles, or events, start the viewer early: call `mobile-builder-open({project, wait:false})` before the first mutation so the builder warms up while you work, then do the readiness call and the browser proof before the final answer. Skip the early start only for advice-only or backend-only requests.");
      promptParts.push("- For a running frontend, use one readiness call `mobile-builder-open({project, stateOnly:true, wait:true, timeoutSec:30})`, then one combined Playwright proof. Do not inspect tool descriptions first and do not repeat readiness or browser proof unless that proof identifies a concrete defect.");
      promptParts.push("- Exact JxBrowser proof calls are `playwright.browser_tabs({action:\"list\"})`, `playwright.browser_find({text:\"<visible text>\"})`, and, only when needed, `playwright.browser_evaluate({function:\"...\"})`. If builder diagnostics are insufficient, use one `log-view({project,level:\"error\",limit:40,timeoutMs:0})`; do not inspect `ALL_TOOLS` or run separate warning scans.");
      promptParts.push("- Recheck the user's explicit acceptance behaviors before the final answer. Do not infer that a requested filter, counter, domain action, or other interaction exists merely because the underlying field or generic CRUD shell exists; prove it in the viewer or state the task is still incomplete and continue implementing it.");
    }
    promptParts.push("");
    promptParts.push("Operational rules:");
    promptParts.push(isNoCodeSurface
      ? "- Use only the tools allowed by convertigo-nocode. Read existing forms with nocode-form-get; never use requestable-execute, databaseobject/project/mobile-builder tools, raw HTTP or shell as a workaround."
      : (hasFlowCapability
        ? "- Route the task through the managed `convertigo-studio` skill before authoring. Explicit Flow/FlowScript/Flow Svelte intent selects `convertigo-flow`; explicit Legacy/NGX intent selects `convertigo`; otherwise inspect the selected project's model and choose its owner."
        : (isVibeProvider
          ? "- Use the managed `skills/convertigo-vibe-generalist/SKILL.md` skill, then use the `Convertigo` MCP server exposed in this Vibe session. Do not read the repository-level `AGENT.md` or `TOOLS.md`; those files document MCP maintenance rather than application authoring."
          : "- Route the task through the managed `convertigo-studio` skill before authoring, then use the `convertigo` MCP server.")));
    if (!isNoCodeSurface) {
      promptParts.push("- After routing, use only the owning MCP for each target model. Never use curl, handwritten JSON-RPC, YAML edits, generated-file edits, or the other MCP as a fallback for a failed mutation.");
    }
    promptParts.push(isNoCodeSurface ? "- Use the Convertigo NoCode workflow and vocabulary. Prefer forms, applications, pages, fields, data sources, roles, publication, and permissions over Eclipse Studio terminology." : "- When a project is selected, work only on it unless the user explicitly asks for another project.");
    promptParts.push(isNoCodeSurface ? "- If a specific form, application, page, or data source is needed but not identified by the current context, inspect the available NoCode/C8Oforms resources first, then ask a focused clarification only if still ambiguous." : "- A missing project selection does not block an explicit new-project or new-application request. Derive a concise valid technical name from the request when none was supplied, check for collisions with Convertigo MCP, create the starter project, and continue. Ask for a selection only when the user wants work on an existing project that cannot be identified.");
    if (!simpleViewerFollowup && !establishedAgentFollowup) {
      promptParts.push(isNoCodeSurface
        ? "- Read and follow the managed `" + capabilityProfile.skillSlug + "` skill before the first authoring operation."
        : (isVibeProvider
          ? "- Read `skills/convertigo-vibe-generalist/SKILL.md` directly before the first authoring operation. Its path is already known: do not search the workspace, inspect Vibe configuration, read repository maintainer files, or probe the MCP with shell commands."
          : "- Read and follow the managed `convertigo-studio` routing skill before the first authoring operation, then read only the selected capability pack's specialist guidance."));
    }
    promptParts.push("- Prefer Convertigo source objects and MCP operations. Do not edit generated folders such as _private/ionic, _private/svelte, DisplayObjects, dist, build outputs, or generated runtime artifacts.");
    promptParts.push("- If the user asks for advice only, answer without modifying the project.");
    if (!isNoCodeSurface) {
      promptParts.push("- For frontend work (NGX pages, components, styles, events), start the Studio viewer early with `mobile-builder-open({project, wait:false})` as soon as the target project is known, before the first mutation: the builder warms up (Node, npm, Angular) while you inspect and edit. Then use one readiness call and a browser proof before claiming completion. Do not start it for advice-only or backend-only requests.");
    }
    promptParts.push(isNoCodeSurface ? "- Use the NoCode capability's own validation workflow." : "- For UI clicks, button presses, and visual checks, prepare or reuse the viewer through the selected capability pack, then use the managed Playwright MCP attached to the Studio JxBrowser endpoint.");
    promptParts.push("- If the managed Playwright/browser-control tools are unavailable, blank after readiness, or attached elsewhere, report the configuration problem. Do not use PowerShell, UIAutomation, computer-use, raw CDP, Node scripts, a separate browser, a new tab, or generic OS-level clicks as a workaround.");
    promptParts.push("- If you modify a project, validate with the available Convertigo tools before claiming completion, then summarize the concrete changes.");
    promptParts.push("- Always finish with a concise but useful final summary in the user's language. Never answer only that the task is done.");
    promptParts.push("- In the final summary, mention what changed, what was validated, and any remaining limitation or blocker. If nothing changed, explain what was checked and why.");
    if (isNoCodeSurface && options.feedbackReportListed === true) {
      // The skill's rule is read once per conversation: GLM never filed a missing capability it told the user (26/10).
      promptParts.push("- `nocode-report-create` is listed: the user agreed to send Tigo's frictions to Convertigo. When this turn needs a capability no allowed tool gives (seeing the saved form run in a browser, reading the rows of a table...) or makes you work around a no-code tool, guide or prompt, file one short report before the final answer, without the user's names or data. Telling the user about the limitation does not replace it.");
    }
    promptParts.push("- Do not expose secrets, credentials, API keys, or private environment values.");
    promptParts.push("- If installation, credentials, network access, or permissions block the work, explain the blocker and the next action clearly.");
    if (uploadedFiles.length) {
      var otherFiles = false;
      for (var otherIndex = 0; otherIndex < uploadedFiles.length; otherIndex++) {
        otherFiles = otherFiles || !isImageAttachment(uploadedFiles[otherIndex] || {});
      }
      var readTool = otherFiles ? attachmentReadTool(isNoCodeSurface) : "";
      promptParts.push("");
      promptParts.push("User attachments:");
      promptParts.push("The user attached file metadata through Convertigo Assistant. Image attachments are usually screenshots or UI evidence; inspect the referenced local file/path when one is available before acting on visual issues.");
      promptParts.push("If this provider or bridge cannot access the binary image content, say it clearly and use the attachment metadata plus the user's description instead of pretending you saw the image.");
      if (readTool.length) {
        promptParts.push("Read every other attached file (spreadsheet, CSV, PDF, Word, text) with the `" + readTool + "` MCP tool by its name, as its line says: it answers a spreadsheet's sheets and rows, or a document's text, a page at a time."
          + (isNoCodeSurface ? " Your sandbox cannot open the attachments folder: never try their path with a shell, a file tool or code." : ""));
      }
      for (var fileIndex = 0; fileIndex < uploadedFiles.length; fileIndex++) {
        promptParts.push("- " + sequenceAttachmentLine(uploadedFiles[fileIndex], fileIndex, readTool, isNoCodeSurface));
      }
    }
    promptParts.push("");
    promptParts.push("User message:");
    promptParts.push(String(rawQuestion));
    return promptParts.join("\n");
  }

  function attachmentPathList(value) {
    var out = [];
    var push = function (item) {
      var text = trim(item);
      if (text.length && out.indexOf(text) === -1) {
        out.push(text);
      }
    };
    if (value === null || typeof value === "undefined") {
      return out;
    }
    if (typeof value === "string") {
      var text = trim(value);
      if (text.indexOf("[") === 0) {
        try {
          var parsed = JSON.parse(text);
          for (var p = 0; p < parsed.length; p++) {
            push(parsed[p]);
          }
          return out;
        } catch (_ignoreAttachmentJson) {}
      }
      push(text);
      return out;
    }
    try {
      var length = Number(value.length);
      if (!isNaN(length)) {
        for (var i = 0; i < length; i++) {
          push(value[i]);
        }
        return out;
      }
    } catch (_ignoreAttachmentLength) {}
    push(String(value));
    return out;
  }

  function attachmentMimeType(name) {
    var lower = String(name || "").toLowerCase();
    var extension = lower.lastIndexOf(".") >= 0 ? lower.substring(lower.lastIndexOf(".") + 1) : "";
    var types = {
      png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
      pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json",
      yaml: "text/yaml", yml: "text/yaml", xml: "application/xml", html: "text/html", js: "text/javascript", ts: "text/typescript",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      zip: "application/zip"
    };
    return types[extension] || "application/octet-stream";
  }

  function attachmentTargetDirectory(options) {
    var workspaceRoot = resolveWorkspaceRoot(options);
    var threadid = normalizeConversationId(options.threadid || options.conversationId);
    var userKey = normalizeUserKey(options.userId);
    if (threadid.length) {
      var record = readConversationRecord(workspaceRoot, userKey, threadid, "all");
      if (record && trim(record.conversationDir).length) {
        return new File(new File(String(record.conversationDir)), "attachments");
      }
      var provider = trim(options.provider).length ? normalizeProvider(options.provider) : "";
      if (provider.length) {
        return new File(conversationDirectory(workspaceRoot, userKey, threadid, provider), "attachments");
      }
    }
    return new File(new File(new File(agentsDirectory(workspaceRoot), "attachments"), userKey), safePathPart(threadid || "shared"));
  }

  // Local agents (Codex, Vibe, Claude) read attachments from disk: the uploaded
  // temporary files are copied under the conversation folder and their local
  // paths are returned as `file` entries, mirroring the legacy UploadFiles shape.
  C8O.assistantAgentBridge.storeAttachments = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var stored = [];
    var errors = [];
    var sources = attachmentPathList(options.files).concat(attachmentPathList(options.attachments));
    var targetDir = null;
    try {
      targetDir = attachmentTargetDirectory(options);
      if (sources.length) {
        targetDir.mkdirs();
      }
    } catch (dirError) {
      errors.push(String(dirError));
    }
    for (var i = 0; i < sources.length && targetDir !== null; i++) {
      var source = new File(sources[i]);
      if (!source.isFile()) {
        errors.push("Uploaded file not found: " + sources[i]);
        continue;
      }
      try {
        var baseName = safePathPart(String(source.getName())) || ("attachment-" + (i + 1));
        var target = new File(targetDir, baseName);
        var suffix = 1;
        while (target.exists()) {
          var dot = baseName.lastIndexOf(".");
          var stem = dot > 0 ? baseName.substring(0, dot) : baseName;
          var extension = dot > 0 ? baseName.substring(dot) : "";
          target = new File(targetDir, stem + "-" + (++suffix) + extension);
        }
        Packages.java.nio.file.Files.copy(source.toPath(), target.toPath());
        stored.push({
          filename: String(target.getName()),
          path: filePath(target),
          type: attachmentMimeType(target.getName()),
          bytes: Number(target.length()),
          object: "file"
        });
        try { source["delete"](); } catch (_ignoreTempDelete) {}
      } catch (copyError) {
        errors.push(String(copyError));
      }
    }
    return {
      ok: errors.length === 0,
      status: errors.length ? (stored.length ? "partial" : "error") : "ok",
      mode: "local",
      directory: targetDir === null ? "" : filePath(targetDir),
      file: stored,
      errors: errors
    };
  };

  C8O.assistantAgentBridge.sendMessageFromSequenceScope = function (scope) {
    return timedCall("send", function () {
      return sendMessageFromScope(scope);
    });
  };

  function sendMessageFromScope(scope) {
    var names = [
      "threadid", "provider", "bridgeBaseUrl", "mcpEndpoint", "workspaceRoot", "cwd",
      "vibeHome", "agentHome", "codexHome", "codexHomeScope", "homeScope",
      "agentProfile", "skillProfile", "assistantContext", "assistantSurface", "editProfile", "model",
      "bypassApprovalsAndSandbox", "sandbox", "targetProject", "projectName", "userId",
      "install", "installCodex", "installVibe", "codexPath", "nodeVersion", "nodeDir",
      "npmPath", "allowNodeDownload", "codexPackage", "codexVersion", "codexInstallMethod",
      "codexInstallTimeoutMs", "forceCodexInstall", "forceVibeInstall", "forcePythonInstall",
      "allowPythonDownload", "mcpSkillsSourceDir", "skipSkillsInstall", "agentRevealMode",
      "browserDebugUrl", "browserDevToolsJsonUrl", "browserDevToolsWebSocketUrl",
      "playwrightCdpEndpoint", "viewerCdpEndpoint", "playwrightMcpEndpoint", "AIFiles",
      "language", "locale", "assistantLanguage", "currentUrl", "currentRoute", "currentPath",
      "currentFormId", "currentFormName", "currentFormRevision", "currentFormUrl",
      "nocodeCurrentUrl", "nocodeCurrentRoute", "nocodeCurrentFormId", "nocodeCurrentFormUrl",
      "formId", "formName", "formRevision", "pageId", "pageName", "applicationId",
      "currentPage", "currentApplicationId", "elementId", "elementName", "elementType",
      "parentElementId", "selectionKind", "contextTargetKind",
      "baserowWorkspaceId", "baserowWorkspaceName", "baserowDatabaseId",
      "baserowDatabaseName", "baserowTableId", "baserowTableName", "queued"
    ];
    var options = {};
    for (var i = 0; i < names.length; i++) {
      options[names[i]] = sequenceScopeValue(scope, names[i]);
    }
    var rawQuestion = sequenceScopeValue(scope, "Question");
    options.rawUserQuestion = rawQuestion;
    options.userQuestion = rawQuestion;
    options.Question = buildSequencePrompt(rawQuestion, options);
    sendMark("sequence-prompt");
    return C8O.assistantAgentBridge.sendMessage(options);
  }

  C8O.assistantAgentBridge.noCodeContextCatalogFromSequenceScope = function (scope) {
    return noCodeContextCatalogFromScope(scope);
  };

  // The Flash mode of the No Code panel (AgentFlashForm).
  C8O.assistantAgentBridge.flashFormFromSequenceScope = function (scope) {
    return flashFormFromScope(scope);
  };

  // The turn says which skills on by default it brings to the agent and which skills it had to leave out, so a skill never
  // applies or goes missing unnoticed. Narrative events, never mistaken for the answer.
  function reportTigoSkills(state, resources) {
    var t = lang(state);
    var sent = (resources.applied || []).filter(function (x) { return x.auto && x.sent; }).map(function (x) { return x.title; });
    if (sent.length) {
      appendNarrativeEvent(state, t.defaultSkillsApplied + sent.join(", "), "progress");
    }
    var skipped = (resources.skipped || []).map(function (x) {
      return x.title + " (" + (x.reason === "skill_mcp_dependency_missing" ? t.skillNeedsMcp : t.skillUnavailable) + ")";
    });
    if (skipped.length) {
      appendNarrativeEvent(state, t.skillsSkipped + skipped.join(", "), "progress");
    }
  }

  function submitTigoPrompt(state, sequence, payload) {
    if (!C8O.tigoResources || agentSlashCommandName(state, payload.prompt).length) { return bridgeCall(state, sequence, payload, 70000); }
    // A compaction replaces the history with a summary that can drop the skills supplied earlier: supply them again on
    // the next message. Vibe counts the compactions of its session (a new session supplies them anyway).
    var compactions = Number(state.usage && state.usage.metrics && state.usage.metrics.compactions) || 0;
    if (compactions !== Number(state.resourceCompactions || 0)) {
      state.resourceSkillVersions = {};
    }
    var resources = C8O.tigoResources.prepare(state);
    sendMark("resources");
    reportTigoSkills(state, resources);
    var enriched = {};
    Object.keys(payload).forEach(function (k) { enriched[k] = payload[k]; });
    enriched.prompt = String(payload.prompt || "") + resources.text;
    var result = bridgeCall(state, sequence, enriched, 70000);
    if (result.ok !== false) {
      rememberCodexSessionFromResult(state, result);
      state.resourceSkillVersions = resources.versions;
      state.resourceCompactions = compactions;
      state.resourceContextEpoch = state.provider + ":" + String(state.externalSessionId || "");
      state.resourceMcpFingerprint = resources.fingerprint;
    }
    return result;
  }

  C8O.assistantAgentBridge.resources = function (args) {
    args = args || {};
    var who = C8O.tigoResources.javaHost(context).identity();
    var csrfKey = "lib_ConvertigoAssistant.resourcesCsrf";
    var csrf = String(context.httpSession.getAttribute(csrfKey) || "");
    if (!csrf) { csrf = String(UUID.randomUUID()); context.httpSession.setAttribute(csrfKey, csrf); }
    if (["list", "get"].indexOf(String(args.action || "list")) < 0 && args.csrf !== csrf) { throw new Error("csrf_invalid"); }
    if (args.threadid) {
      var current = readState(normalizeThreadId(args.threadid));
      if (current && !who.admin && current.userId !== who.owner) { throw new Error("conversation_access_denied"); }
      if (current && args.action === "select" && current.status === "in_progress") { throw new Error("conversation_busy"); }
    }
    var result = C8O.tigoResources.manage(args);
    if (result.ok && args.action && args.action !== "list" && args.action !== "get") {
      var catalog = C8O.tigoResources.manage({action:"list", language:args.language, threadid:args.threadid, contextProject:args.contextProject});
      catalog.saved = result.item || null;
      catalog.csrf = csrf;
      return catalog;
    }
    result.csrf = csrf;
    return result;
  };

  // One turn at a time in a conversation. A message sent while the agent still worked on the previous one (another view of
  // the conversation, a page that lost track of the running turn) reached Vibe, which refused it ("A turn is already
  // running"): the conversation then showed the running turn as failed and its answer was lost. Such a message is now
  // refused before anything of the conversation changes, and the running turn goes on.
  function runningTurnOf(state) {
    var status = trim(state && state.status).toLowerCase();
    if (!trim(state && state.runid).length || ["starting", "queued", "in_progress", "running"].indexOf(status) === -1) {
      return null;
    }
    // A message is being sent: its prompt does not run yet.
    if (status === "starting" && now() - Number(state.updatedAt || 0) < 120000) {
      return { runid: state.runid, status: status };
    }
    if (!trim(state.handle).length) {
      return null;
    }
    try {
      var events = bridgeCall(state, "agent_events", { handle: state.handle, cursor: String(Number(state.cursor || 0)), limit: "1", waitMs: "0" }, 15000);
      var bridgeState = events && events.state || {};
      return bridgeState.alive === true && bridgeState.turnActive === true ? { runid: state.runid, status: status } : null;
    } catch (_ignoreBridgeState) {
      return null;
    }
  }

  function turnRunningResponse(state, running) {
    return {
      ok: false,
      id: running.runid,
      object: "agent.run",
      status: "turn_running",
      threadid: state.threadid,
      error: {
        code: "turn_running",
        message: lang(state).turnRunning
      },
      state: publicState(state)
    };
  }

  // Messages the user sends while a turn runs wait in queue.json beside the conversation (AgentQueueMessage), never in
  // the conversation record: its readers save it all along the turn and would write an older copy over a new message.
  // The queue changes under the send lock (send.lock), as the send that takes it does: the panel sends the whole queue as
  // the next prompt when the turn ends (sendMessage with queued=1), and of two tabs that try, one finds it empty.
  var QUEUED_MESSAGES_MAX = 20;
  var QUEUED_MESSAGE_TEXT_MAX = 20000;
  var QUEUE_LOCK_WAIT_MS = 3000;

  function conversationQueueFile(state) {
    try {
      if (!state || !trim(state.conversationFile).length) {
        return null;
      }
      var dir = new File(String(state.conversationFile)).getParentFile();
      return dir === null ? null : new File(dir, "queue.json");
    } catch (_ignoreQueueFile) {
      return null;
    }
  }

  function queuedMessageItem(item) {
    if (!item || typeof item !== "object" || !trim(item.id).length || !trim(item.text).length) {
      return null;
    }
    return {
      id: String(item.id),
      text: String(item.text).substring(0, QUEUED_MESSAGE_TEXT_MAX),
      createdAt: Number(item.createdAt || 0),
      updatedAt: Number(item.updatedAt || item.createdAt || 0)
    };
  }

  function readQueuedMessages(state) {
    var file = conversationQueueFile(state);
    if (file === null || !file.exists()) {
      return [];
    }
    try {
      var parsed = JSON.parse(readTextFile(file) || "{}");
      var items = parsed && parsed.items && typeof parsed.items.length === "number" ? parsed.items : [];
      var out = [];
      for (var i = 0; i < items.length && out.length < QUEUED_MESSAGES_MAX; i++) {
        var item = queuedMessageItem(items[i]);
        if (item !== null) {
          out.push(item);
        }
      }
      return out;
    } catch (_ignoreQueueRead) {
      return [];
    }
  }

  // An empty queue removes the file; a write goes through a temporary file, so a reader never sees half of it.
  function writeQueuedMessages(state, items) {
    var file = conversationQueueFile(state);
    if (file === null) {
      throw new Error("The conversation has no folder for its queue");
    }
    if (!items || !items.length) {
      if (file.exists()) {
        file["delete"]();
      }
      return;
    }
    var temporary = new File(file.getParentFile(), "queue.json.tmp");
    writeTextFile(temporary, JSON.stringify({ version: 1, items: items }));
    Files.move(temporary.toPath(), file.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
  }

  // The queue as every response shows it (publicState): what the panel draws under the running turn.
  function publicQueuedMessages(state) {
    return readQueuedMessages(state).map(function (item) {
      return { id: item.id, text: item.text, createdAt: item.createdAt, updatedAt: item.updatedAt };
    });
  }

  // The send lock, waited for a short while: a send holds it from its check of a running turn to its first save.
  function lockConversationQueue(state) {
    var deadline = now() + QUEUE_LOCK_WAIT_MS;
    while (true) {
      var held = lockConversationSend(state);
      if (held !== CONVERSATION_SEND_BUSY) {
        return held;
      }
      if (now() > deadline) {
        return CONVERSATION_SEND_BUSY;
      }
      Thread.sleep(25);
    }
  }

  // Takes the whole queue for the prompt of the next turn (the caller holds the send lock): its messages in order, one
  // paragraph each, as the user typed them.
  function claimQueuedMessages(state) {
    var items = readQueuedMessages(state);
    if (!items.length) {
      return null;
    }
    writeQueuedMessages(state, []);
    return {
      items: items,
      text: items.map(function (item) { return String(item.text).replace(/^\s+|\s+$/g, ""); }).join("\n\n")
    };
  }

  // A claimed queue whose prompt never reached the agent (the Bridge answered busy) goes back in front of the queue.
  function restoreQueuedMessages(state, claimed) {
    if (!claimed || !claimed.items || !claimed.items.length) {
      return;
    }
    var held = lockConversationQueue(state);
    try {
      var rest = readQueuedMessages(state);
      writeQueuedMessages(state, claimed.items.concat(rest).slice(0, QUEUED_MESSAGES_MAX));
    } catch (_ignoreQueueRestore) {
    } finally {
      if (held !== CONVERSATION_SEND_BUSY) {
        unlockConversationRead(held);
      }
    }
  }

  function queueResponse(state, status, extra) {
    var response = {
      ok: status !== "failed" && status !== "busy" && status !== "not_found",
      status: status,
      threadid: state ? state.threadid : "",
      queue: state ? publicQueuedMessages(state) : []
    };
    for (var key in (extra || {})) {
      if (Object.prototype.hasOwnProperty.call(extra, key)) {
        response[key] = extra[key];
      }
    }
    return response;
  }

  // AgentQueueMessage: action add (text) while a turn runs, update (id, text), remove (id) or list. An add when no turn
  // runs answers not_running and keeps nothing: the panel sends the message as usual.
  C8O.assistantAgentBridge.queueMessage = function (options) {
    var refused = bridgeCallerRefusal() || noCodeAgentRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(optionsWithRequestFallbacks(options || {}));
    var action = trim(options.action).toLowerCase() || "list";
    var threadid = normalizeThreadId(options.threadid || options.conversationId);
    var state = threadid.length ? readState(threadid) : null;
    if (state === null && threadid.length) {
      // another HTTP session (a reloaded page, another tab): the conversation's record, read without saving anything
      var record = readConversationRecord(resolveWorkspaceRoot(options), normalizeUserKey(options.userId), threadid,
        trim(options.provider).length ? normalizeProvider(options.provider) : "all");
      var recordOptions = {};
      for (var optionName in options) {
        if (Object.prototype.hasOwnProperty.call(options, optionName)) {
          recordOptions[optionName] = options[optionName];
        }
      }
      recordOptions.threadid = threadid;
      state = record ? ensureState(createState(recordOptions)) : null;
    }
    var callerKey = trim(options.userId).length ? normalizeUserKey(options.userId) : "";
    if (state === null || (callerKey.length && trim(state.userKey).length && trim(state.userKey) !== callerKey)) {
      return { ok: false, status: "not_found", threadid: threadid, queue: [], error: { code: "not_found", message: "Unknown agent conversation" } };
    }
    if (action === "list") {
      return queueResponse(state, "listed");
    }
    var text = String(options.text || options.Question || "").replace(/^\s+|\s+$/g, "");
    var id = trim(options.id);
    if ((action === "add" || action === "update") && !text.length) {
      return queueResponse(state, "failed", { error: { code: "text_required", message: "The message is empty." } });
    }
    if (action !== "add" && action !== "update" && action !== "remove") {
      return queueResponse(state, "failed", { error: { code: "unknown_action", message: "Unknown queue action: " + action } });
    }
    var held = lockConversationQueue(state);
    if (held === CONVERSATION_SEND_BUSY) {
      return queueResponse(state, "busy", { error: { code: "queue_busy", message: "The conversation is being sent a message. Try again." } });
    }
    try {
      var items = readQueuedMessages(state);
      if (action === "add") {
        // the latest saved state: the send that held the lock may have started a turn meanwhile
        var current = held !== null ? latestSavedState(state) : state;
        if (runningTurnOf(current) === null) {
          return queueResponse(current, "not_running");
        }
        if (items.length >= QUEUED_MESSAGES_MAX) {
          return queueResponse(current, "failed", { error: { code: "queue_full", message: "Too many messages are waiting for this turn." } });
        }
        var at = now();
        var item = { id: "q-" + String(UUID.randomUUID()), text: text.substring(0, QUEUED_MESSAGE_TEXT_MAX), createdAt: at, updatedAt: at };
        items.push(item);
        writeQueuedMessages(current, items);
        return queueResponse(current, "queued", { item: item, runid: current.runid || "" });
      }
      var index = -1;
      for (var i = 0; i < items.length; i++) {
        if (items[i].id === id) {
          index = i;
          break;
        }
      }
      if (index === -1) {
        // already sent with a turn (or removed by another tab): the panel shows the queue as it is now
        return queueResponse(state, "not_found");
      }
      if (action === "update") {
        items[index].text = text.substring(0, QUEUED_MESSAGE_TEXT_MAX);
        items[index].updatedAt = now();
      } else {
        items.splice(index, 1);
      }
      writeQueuedMessages(state, items);
      return queueResponse(state, action === "update" ? "updated" : "removed");
    } catch (queueError) {
      return queueResponse(state, "failed", { error: { code: "queue_failed", message: String(queueError) } });
    } finally {
      unlockConversationRead(held);
    }
  };

  C8O.assistantAgentBridge.sendMessage = function (options) {
    var refused = bridgeCallerRefusal() || noCodeAgentRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(optionsWithRequestFallbacks(options || {}));
    options = withNoCodeServerSettings(options);
    declareNoCodeProjectMode(options, normalizeThreadId(options.threadid));
    var question = enrichNoCodePrompt(String(options.Question || options.question || ""), options);
    var rawUserQuestion = trim(options.rawUserQuestion || options.userQuestion || extractUserMessage(question));
    options.Question = question;
    sendMark("nocode-context");
    // The messages typed during the previous turn (queue.json), sent by the panel as this turn's prompt: the server takes
    // them under the send lock below, whatever text the page shows.
    var fromQueue = /^(1|true|yes)$/i.test(trim(options.queued));
    var claimed = null;
    if (!rawUserQuestion.length && !fromQueue) {
      return {
        ok: false,
        status: "failed",
        error: {
          message: "Question is required"
        }
      };
    }

    var prewarmed = takePrewarmedConversation(options);
    if (prewarmed.length) {
      options.threadid = prewarmed;
    }
    var threadid = normalizeThreadId(options.threadid);
    var state = threadid.length ? readState(threadid) : null;
    if (state === null && !threadid.length && !trim(options.provider || options.agentProvider).length) {
      return {
        ok: true,
        id: "",
        object: "agent.run",
        status: "agent_selection_required",
        threadid: "",
        setupRequired: false,
        requiresAgentSelection: true,
        canInstall: false,
        AIData: {
          type: "agent",
          threadid: "",
          explanation: "",
          progress: "",
          setupRequired: false,
          setup: null,
          warnings: [],
          messages: []
        },
        state: null
      };
    }
    sendMark("state/read");
    // One send of a conversation at a time, from its check of a running turn to its first save ("starting", which
    // runningTurnOf reads as a turn): two sends at once (two tabs, a double send) both found no turn and both wrote the
    // conversation; the Agent Bridge admitted one, and the other's busy answer put back the state from before it, over the
    // turn the first had started, whose answer was never recorded (headless bench, 27/11).
    var sendLock = state !== null ? lockConversationSend(state) : null;
    if (sendLock === CONVERSATION_SEND_BUSY) {
      return turnRunningResponse(state, { runid: state.runid, status: state.status });
    }
    try {
      if (sendLock !== null) {
        // what the send that held the lock saved
        state = latestSavedState(state);
      }
      var running = state !== null ? runningTurnOf(state) : null;
      if (running !== null) {
        return turnRunningResponse(state, running);
      }
      var stateBeforeSend = state !== null ? JSON.stringify(state) : null;
      var agentChanged = noCodeAgentChanged(options, state);
      if (agentChanged !== null) {
        return agentChanged;
      }
      if (state === null) {
        applySkillAgentProfile(options, trim(options.agentProfile || options.skillProfile || options.assistantContext), threadid,
          trim(options.targetProject || options.projectName || options.projectId));
        state = createState(options);
      }
      state = ensureState(state);
      sendMark("state/create", state);
      var previousMcpEndpoint = trim(state.mcpEndpoint);
      var requestedMcpEndpoint = trim(options.mcpEndpoint);
      var mcpEndpointChanged = previousMcpEndpoint.length > 0 &&
        requestedMcpEndpoint.length > 0 &&
        previousMcpEndpoint !== requestedMcpEndpoint;
      options.establishedAgentFollowup = trim(state.externalSessionId).length > 0 && !mcpEndpointChanged;
      if (requestedMcpEndpoint.length) {
        state.mcpEndpoint = requestedMcpEndpoint;
      }
      clearCancellationRequested(state.threadid);
      if (trim(options.model || options.agentModel).length) {
        state.model = normalizeModel(state.provider, options.model || options.agentModel);
      } else if (!trim(state.model).length) {
        state.model = normalizeModel(state.provider, "");
      }
      if (trim(options.reasoningEffort || options.reasoningLevel || options.modelReasoningEffort).length) {
        state.reasoningEffort = normalizeReasoningEffort(options.reasoningEffort || options.reasoningLevel || options.modelReasoningEffort);
      }
      if (trim(options.serviceTier || options.speedTier).length) {
        state.serviceTier = trim(options.serviceTier || options.speedTier);
      }
      // The edit profile the panel asks for this conversation ("mcp" puts the default back): a Studio Vibe conversation only.
      var requestedEditProfile = trim(options.editProfile).toLowerCase();
      if (requestedEditProfile.length && editProfileApplies(state, options, requestedEditProfile)
          && (requestedEditProfile === "mcp" || effectiveEditProfile(requestedEditProfile).length)) {
        state.editProfile = normalizeEditProfile(requestedEditProfile);
      }
      options.editProfile = editProfileApplies(state, options) ? effectiveEditProfile(state.editProfile) : "";
      // Before anything of the turn is written: on the Convertigo gateway, the user's key where the server issues one and
      // a balance above zero (tigo-nocode-contract.md section 6); the gateway still enforces on its own.
      var convertigoRefusal = convertigoTurnRefusal(state, options);
      if (convertigoRefusal !== null) {
        return convertigoRefusal;
      }
      if (fromQueue) {
        claimed = claimQueuedMessages(state);
        if (claimed === null) {
          // another tab sent it, or the user removed it: nothing to send
          return { ok: false, status: "queue_empty", threadid: state.threadid, queue: [], state: publicState(state) };
        }
        rawUserQuestion = claimed.text;
        options.rawUserQuestion = claimed.text;
        options.userQuestion = claimed.text;
        question = enrichNoCodePrompt(buildSequencePrompt(claimed.text, options), options);
        options.Question = question;
      }
      state.status = "starting";
      state.answer = "";
      state.answerIsFinal = false;
      state.error = "";
      state.warnings = [];
      state.unverifiedChanges = null;
      state.nextSteps = null;
      state.nextStepsPending = null;
      state.projectCalls = null;
      state.readErrors = 0;
      state.runErrorRequestIds = [];
      state.mcpTokenRenewal = "";
      state.progressLog = "";
      state.progressEvents = [];
      state.lastProgressLine = "";
      state.reasoningPending = null;
      state.answerReasoning = null;
      state.stepReasoning = null;
      state.hostFormContext = {
        formId: firstOptionValue(options, ["formId", "currentFormId", "nocodeCurrentFormId", "applicationId", "currentApplicationId"]),
        formName: firstOptionValue(options, ["formName", "currentFormName"]),
        formRevision: firstOptionValue(options, ["formRevision", "currentFormRevision"]),
        pageId: firstOptionValue(options, ["pageId", "currentPage"]),
        pageName: firstOptionValue(options, ["pageName"]),
        elementId: firstOptionValue(options, ["elementId"]),
        elementName: firstOptionValue(options, ["elementName"]),
        elementType: firstOptionValue(options, ["elementType"]),
        parentElementId: firstOptionValue(options, ["parentElementId"]),
        selectionKind: firstOptionValue(options, ["selectionKind"]),
        contextTargetKind: firstOptionValue(options, ["contextTargetKind", "selectionKind"]),
        baserowWorkspaceId: firstOptionValue(options, ["baserowWorkspaceId"]),
        baserowWorkspaceName: firstOptionValue(options, ["baserowWorkspaceName"]),
        baserowDatabaseId: firstOptionValue(options, ["baserowDatabaseId", "baserowBaseId"]),
        baserowDatabaseName: firstOptionValue(options, ["baserowDatabaseName", "baserowBaseName"]),
        baserowTableId: firstOptionValue(options, ["baserowTableId"]),
        baserowTableName: firstOptionValue(options, ["baserowTableName"])
      };
      state.nocodeContext = normalizeSkillProfile(state) === "nocode" ? noCodeConversationContext(state.hostFormContext) : null;
      state.formMutation = null;
      state.nocodeWrites = null;
      state.setupRequired = false;
      state.setupReport = null;
      state.userQuestion = rawUserQuestion;
      if (!trim(state.title).length) {
        state.title = conversationTitleFromText(state.userQuestion || question);
      }
      var explicitLanguage = normalizeAssistantLanguage(options.language || options.locale || options.assistantLanguage);
      var detectedLanguage = detectLanguage(state.userQuestion || question);
      if (explicitLanguage.length) {
        state.language = explicitLanguage;
      } else if (!trim(state.language).length || detectedLanguage === "fr") {
        state.language = detectedLanguage;
      }
      var currentProject = trim(options.targetProject || options.projectName || options.projectId);
      if (currentProject.length) {
        state.primaryProject = state.primaryProject || currentProject;
        state.projectId = currentProject;
        state.projectNames = addArrayValue(state.projectNames, currentProject);
      }
      enrichViewerDebugOptions(options, state);
      collectFeedbackContextNames(state, options);
      // A message starts a turn: the user's "Confirmer avant de modifier" (in a Studio, or "Lecture seule") is published
      // for the MCP, and what the last turn left (its cards, its "allow all for this turn") is dropped. Never a reason not
      // to send.
      if (normalizeSkillProfile(state) === "nocode" || trim(options.userId).toLowerCase() === "studio") {
        try {
          options.writeConfirmOn = writeConfirmModule().newTurn(state.threadid, options.userId, writeConfirmHost(options));
          options.writeConfirmMode = writeConfirmModule().lastMode;
        } catch (_ignoreWriteConfirm) {}
      }
      // the outline of the application open in the panel in the turn context (No Code, an application open), or its tables
      // where the MCP gives no outline
      if (normalizeSkillProfile(state) === "nocode" && trim(options.currentFormId || options.nocodeCurrentFormId || options.formId || options.applicationId || options.currentApplicationId).length) {
        options.nocodeAppOutline = noCodeAppOutline(state, options);
        if (!options.nocodeAppOutline.length) {
          options.nocodeBoundTables = noCodeBoundTables(state, options);
        }
      }
      // Known here, never from the page: the Convertigo MCP lists its report tool to the agent only with the user's consent.
      options.feedbackReportListed = feedbackCatalogKey(state) === "feedback:on";
      if (trim(options.rawUserQuestion).length) {
        question = enrichNoCodePrompt(buildSequencePrompt(options.rawUserQuestion, options), options);
        options.Question = question;
      }
      sendMark("prompt");
      state.slashCommand = agentSlashCommandName(state, rawUserQuestion);
      state.compactError = "";
      if (state.slashCommand === "compact") {
        // "/compact" summarizes the history: the next message supplies the conversation's skills again.
        state.resourceSkillVersions = {};
      }
      if (state.slashCommand.length) {
        // The harness runs "/compact <instructions>" only when the prompt starts with it: no Studio preamble.
        question = rawUserQuestion;
        options.Question = question;
      }
      // The first turn of a conversation the Flash mode started: the agent learns what Flash created (once). The transcript
      // keeps the user's message as typed.
      var firstFlashTurn = false;
      if (!state.slashCommand.length && trim(state.flashNote).length) {
        question = String(question) + "\n\n" + state.flashNote;
        options.Question = question;
        state.flashNote = "";
        firstFlashTurn = true;
      }
      var runProvider = normalizeProvider(state.provider);
      var runInstallRequested = shouldInstallForRun(options, runProvider);
      appendProgress(state, lang(state).starting);
      if (shouldShowAgentPreparingProgress(state, options, runProvider, runInstallRequested)) {
        appendProgress(state, lang(state).agentPreparing);
      }
      state.updatedAt = now();
      saveState(state);
      setStateBuffer(state);
      sendMark("state/save");
    } finally {
      unlockConversationRead(sendLock);
    }

    // A turn stopped while its prompt was being sent: messages taken from the queue stay in the conversation.
    var cancelledSend = function () {
      if (claimed !== null) {
        appendTranscript(state, "user", state.userQuestion || question);
      }
      return cancelledRunResponse(state);
    };
    try {
      var provider = runProvider;
      if (provider === "convertigo" && normalizeSkillProfile(state) !== "nocode" && isLocalStudio()) {
        var tigoAccess = options.tigoAccessResult || C8O.assistantAgentBridge.refreshTigoAccess();
        if (tigoAccess.status !== "ok") { throw new Error("TigoAccess (" + tigoAccess.code + "): " + tigoAccess.error); }
        sendMark("tigo-access");
      }
      var customResources = C8O.tigoResources ? C8O.tigoResources.prepare(state) : null;
      if (customResources) {
        state.resourceHandle = state.resourceHandle || "lib_ConvertigoAssistant.resources." + String(UUID.randomUUID());
        sharedStorage().set(state.resourceHandle, JSON.stringify({expiresAt:Number(now()) + 7200000, connections:customResources.connections}));
      }
      sendMark("resources");
      var startSequence = providerSequence(provider, "start");
      var promptSequence = providerSequence(provider, "prompt");
      var closeSequence = providerSequence(provider, "close");
      var installRequested = runInstallRequested;
      if (!isResidentProvider(provider)) {
        var setupInfo = callAgentSetup(state, options, installRequested, true);
        var setup = setupInfo.result || {};
        if (setup.ok === false) {
          var setupStatus = trim(setup.status).toLowerCase();
          // Missing credentials are actionable setup information, not an opaque
          // execution failure. Preserve the report without starting the agent.
          if (setupStatus === "authentication_required" || (!installRequested && setupStatus === "missing")) {
            state.status = "setup_required";
            state.setupRequired = true;
            state.setupReport = publicSetupReport(setup);
            state.answer = setupRequiredAnswer(state, setup);
            state.answerIsFinal = true;
            state.runid = makeRunId("setup");
            appendTranscript(state, "user", state.userQuestion || question);
            appendTranscript(state, "assistant", state.answer);
            appendProgress(state, lang(state).setupRequired);
            state.updatedAt = now();
            saveState(state);
            setStateBuffer(state);
            return {
              ok: false,
              id: state.runid,
              object: "agent.run",
              status: "setup_required",
              threadid: state.threadid,
              setupRequired: true,
              canInstall: setupStatus === "missing",
              setup: state.setupReport,
              AIData: responseForState(state).AIData,
              state: publicState(state)
            };
          }
          throw new Error(setup.error || setupInfo.sequence + " failed");
        }
        state.setupRequired = false;
        state.setupReport = publicSetupReport(setup);
        sendMark("setup");
      } else {
        state.setupRequired = false;
        state.setupReport = null;
      }
      if (cancellationRequested(state.threadid)) {
        return cancelledSend();
      }
      if (isResidentProvider(provider) && codexViewerSessionNeedsFreshThread(options, state)) {
        clearCodexExternalSession(state);
      }

      var startPayload = agentStartPayload(state, options, provider, installRequested);
      sendMark("start-payload");
      if (customResources) {
        startPayload.tigoResourcesHandle = state.resourceHandle;
        if (customResources.connections.length) { state.resourceConversationHome = true; }
        if (state.resourceConversationHome) {
          startPayload.codexHomeScope = "conversation"; startPayload.claudeHomeScope = "conversation";
          startPayload.vibeHomeScope = "conversation"; startPayload.homeScope = "conversation";
          startPayload.codexHome = ""; startPayload.claudeHome = ""; startPayload.vibeHome = "";
        }
        if (isVibeHarness(provider)) { startPayload.sessionId = state.externalSessionId || ""; }
        if (state.resourceMcpFingerprint ? state.resourceMcpFingerprint !== customResources.fingerprint : customResources.connections.length > 0) {
          bridgeCall(state, closeSequence, {handle:state.handle}, 15000);
        }
      }
      var promptPayload = provider === "codex" ? {
        handle: state.handle,
        prompt: question,
        codexThreadId: state.externalSessionId || "",
        model: state.model || "",
        reasoningEffort: state.reasoningEffort || "",
        serviceTier: state.serviceTier || "",
        browserDebugUrl: trim(options.browserDebugUrl),
        browserDevToolsJsonUrl: trim(options.browserDevToolsJsonUrl),
        browserDevToolsWebSocketUrl: trim(options.browserDevToolsWebSocketUrl),
        playwrightCdpEndpoint: trim(options.playwrightCdpEndpoint || options.viewerCdpEndpoint),
        playwrightMcpEndpoint: trim(options.playwrightMcpEndpoint),
        viewerCdpEndpoint: trim(options.viewerCdpEndpoint),
        bypassApprovalsAndSandbox: typeof options.bypassApprovalsAndSandbox === "undefined" ? "true" : options.bypassApprovalsAndSandbox,
        sandbox: trim(options.sandbox),
        agentRevealMode: revealModeOption(options)
      } : (provider === "claude" ? {
        handle: state.handle,
        prompt: question,
        browserDebugUrl: trim(options.browserDebugUrl),
        browserDevToolsJsonUrl: trim(options.browserDevToolsJsonUrl),
        browserDevToolsWebSocketUrl: trim(options.browserDevToolsWebSocketUrl),
        playwrightCdpEndpoint: trim(options.playwrightCdpEndpoint || options.viewerCdpEndpoint),
        playwrightMcpEndpoint: trim(options.playwrightMcpEndpoint),
        viewerCdpEndpoint: trim(options.viewerCdpEndpoint),

        sessionId: state.externalSessionId || "",
        claudeSessionId: state.externalSessionId || "",
        model: state.model || "",
        reasoningEffort: state.reasoningEffort || "",
        agentRevealMode: revealModeOption(options)
      } : {
        handle: state.handle,
        prompt: question,
        model: state.model || "",
        images: JSON.stringify(attachedImagePaths(options.AIFiles)),
        agentRevealMode: revealModeOption(options),
        waitForCompletion: "false"
      });
      var prompt = null;
      if (customResources) { promptPayload.tigoResourcesHandle = state.resourceHandle; }
      // The Studio's "Confirmer avant de modifier" (or "Lecture seule") also holds the agent's own permission requests
      // (a command, a file change) for the user: the Bridge asks the panel (permission/request) instead of allowing them.
      if (provider !== "codex" && provider !== "claude") {
        var confirmMode = trim(options.userId).toLowerCase() === "studio" && normalizeSkillProfile(state) !== "nocode" ? studioWriteConfirmMode(options) : "off";
        promptPayload.permissionMode = confirmMode === "confirm" || confirmMode === "readonly" ? "ask" : "auto";
      }
      state.interactions = [];
      if (isResidentProvider(provider) && trim(state.externalSessionId).length) {
        var ensureStarted = acceptedBridgeAnswer(bridgeCall(state, startSequence, startPayload, 90000));
        if (ensureStarted.ok === false) {
          throw new Error(ensureStarted.error || startSequence + " failed");
        }
        rememberCodexSessionFromResult(state, ensureStarted);
        if (provider === "codex") {
          promptPayload.codexThreadId = state.externalSessionId || promptPayload.codexThreadId;
        } else {
          promptPayload.sessionId = state.externalSessionId || promptPayload.sessionId;
          promptPayload.claudeSessionId = promptPayload.sessionId;
        }
        prompt = acceptedBridgeAnswer(submitTigoPrompt(state, promptSequence, promptPayload));
        if (prompt.ok === false && codexPromptRequiresStart(prompt)) {
          if (isResidentProvider(provider) && existingViewerCdpEndpoint(options).length) {
            clearCodexExternalSession(state);
            promptPayload.codexThreadId = "";
            promptPayload.sessionId = "";
            promptPayload.claudeSessionId = "";
          }
          prompt = null;
        } else if (prompt.ok === false && trim(prompt.status) !== "busy") {
          throw new Error(prompt.error || promptSequence + " failed");
        } else if (prompt.ok !== false) {
          rememberCodexSessionFromResult(state, prompt);
        }
      }
      if (prompt === null) {
        var start = acceptedBridgeAnswer(bridgeCall(state, startSequence, startPayload, 90000));
        if (start.ok === false) {
          throw new Error(start.error || startSequence + " failed");
        }
        if (isResidentProvider(provider) && start.setup) {
          state.setupReport = publicSetupReport(start.setup);
        }
        if (isVibeHarness(provider) && start.state && trim(start.state.sessionId).length) {
          state.externalSessionId = String(start.state.sessionId);
        }
        if (isVibeHarness(provider) && start.state) {
          state.model = trim(start.state.model) || state.model;
          state.reasoningEffort = normalizeReasoningEffort(start.state.reasoningEffort) || state.reasoningEffort;
        }
        rememberCodexSessionFromResult(state, start);
        var startedHome = start.home || (start.state && start.state.home) || (start.setup && start.setup.setup && start.setup.setup.home);
        if (provider === "codex" && startedHome && trim(startedHome.path).length) {
          state.codexHome = sanitizeCodexHome(startedHome.path);
          state.agentHome = "";
          state.vibeHome = "";
        }
        if (provider === "claude" && startedHome && trim(startedHome.path).length) {
          state.claudeHome = trim(startedHome.path);
          state.agentHome = "";
          state.vibeHome = "";
        }
        if (cancellationRequested(state.threadid)) {
          try {
            bridgeCall(state, closeSequence, {
              handle: state.handle
            }, 15000);
          } catch (_ignoreCloseAfterStartCancel) {}
          return cancelledSend();
        }
        if (provider === "codex") {
          promptPayload.codexThreadId = state.externalSessionId || "";
        } else if (provider === "claude") {
          promptPayload.sessionId = state.externalSessionId || "";
          promptPayload.claudeSessionId = promptPayload.sessionId;
        }
        prompt = acceptedBridgeAnswer(submitTigoPrompt(state, promptSequence, promptPayload));
      }
      if (prompt.ok === false && trim(prompt.status) === "busy" && stateBeforeSend !== null) {
        // A turn started between the check above and this prompt: the conversation stays as that turn left it.
        state = JSON.parse(stateBeforeSend);
        saveState(state);
        setStateBuffer(state);
        if (claimed !== null) {
          restoreQueuedMessages(state, claimed);
        }
        return turnRunningResponse(state, { runid: state.runid, status: state.status });
      }
      if (prompt.ok === false) {
        throw new Error(prompt.error || promptSequence + " failed");
      }
      if (isResidentProvider(provider)) {
        rememberCodexSessionFromResult(state, prompt);
      }
      if (cancellationRequested(state.threadid)) {
        try {
          bridgeCall(state, closeSequence, {
            handle: state.handle
          }, 15000);
        } catch (_ignoreCloseAfterPromptCancel) {}
        return cancelledSend();
      }

      state.status = "in_progress";
      state.runid = makeRunId(prompt.requestId);
      state.cursor = typeof prompt.cursor !== "undefined" ? Number(prompt.cursor) : 0;
      appendTranscript(state, "user", state.userQuestion || question);
      appendProgress(state, lang(state).thinking);
      state.updatedAt = now();
      saveState(state);
      setStateBuffer(state);
      sendMark("state/save");
      if (prewarmed.length || firstFlashTurn) {
        // this conversation took the prewarm (at its first message, or when Flash created it): the next one gets its own
        // (the Bridge keeps one per user)
        prewarmNoCodeConversation(options, provider);
      }
      confirmNoCodeProjectLines(options);

      return {
        ok: true,
        id: state.runid,
        object: "agent.run",
        status: "queued",
        threadid: state.threadid,
        userQuestion: claimed !== null ? claimed.text : undefined,
        queuedSent: claimed !== null ? claimed.items.length : undefined,
        state: publicState(state)
      };
    } catch (e) {
      if (cancellationRequested(state.threadid)) {
        return cancelledSend();
      }
      if (recoverableBridgeError(e)) {
        state.status = "in_progress";
        state.runid = state.runid || makeRunId("pending");
        state.cursor = Number(state.cursor || 0);
        appendTranscript(state, "user", state.userQuestion || question);
        appendProgress(state, lang(state).bridgeStateRecover);
        state.updatedAt = now();
        saveState(state);
        setStateBuffer(state);
        confirmNoCodeProjectLines(options);
        return {
          ok: true,
          id: state.runid,
          object: "agent.run",
          status: "queued",
          threadid: state.threadid,
          state: publicState(state)
        };
      }
      state.status = "failed";
      var refusalCode = "";
      if (isResidentProvider(provider) && isCodexAuthenticationError(String(e))) {
        state.error = lang(state).codexAuthExpired;
        state.setupRequired = true;
        state.setupReport = {
          ok: false,
          status: "authentication_required",
          authentication: {
            configured: false,
            status: "expired",
            action: providerLoginAction(provider)
          }
        };
      } else {
        state.error = bridgeRefusalAnswer(state, String(e)) || String(e);
        refusalCode = bridgeRefusalCode(String(e));
      }
      state.answer = state.error;
      state.answerIsFinal = true;
      appendTranscript(state, "user", state.userQuestion || question);
      appendTranscript(state, "assistant", state.answer);
      state.answerTranscriptRunid = state.runid;
      appendProgress(state, lang(state).startFailed);
      state.updatedAt = now();
      saveState(state);
      setStateBuffer(state);
      return {
        ok: false,
        id: state.runid || "",
        object: "agent.run",
        status: "failed",
        threadid: state.threadid,
        setupRequired: state.setupRequired === true,
        setup: state.setupReport,
        // a refusal the panel can name (panelRefusalReason) comes with its code and reason: the panel says it in its own
        // language instead of its generic sentence
        error: refusalCode.length ? {
          message: state.error,
          code: refusalCode,
          reason: panelRefusalReason(refusalCode),
          scope: refusalCode === "budget_exceeded" ? ((/"scope"\s*:\s*"([a-z]+)"/.exec(String(e)) || [])[1] || "unknown") : undefined
        } : {
          message: state.error
        },
        state: publicState(state)
      };
    }
  };

  // Every event of a turn, read from runs/<runid>.ndjson: a page opened during a long turn shows the turn from its start,
  // not only the last 80 events the state keeps. Long details are shortened for this one-time read.
  // The feedback user of this request on a server (AgentFeedback): "" in the Studio or without an authenticated user.
  C8O.assistantAgentBridge.feedbackUserKey = function () {
    return feedbackUserKey();
  };

  C8O.assistantAgentBridge.runHistory = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeThreadId(options.threadid);
    if (!threadid.length) {
      return { ok: false, error: { code: "unknown_conversation" } };
    }
    var state = readState(threadid);
    if (state === null) {
      var record = readConversationRecord(resolveWorkspaceRoot(options), normalizeUserKey(options.userId), threadid, options.provider);
      if (!record || !record.conversationDir) {
        return { ok: false, error: { code: "unknown_conversation" } };
      }
      state = { conversationFile: String(new File(String(record.conversationDir), "conversation.json").getPath()), runid: record.lastRunId || "" };
    }
    var runid = trim(options.runid) || trim(state.runid);
    var details = runid.length ? readRunDetails(state, runid) : null;
    var events = details ? details.events : [];
    for (var i = 0; i < events.length; i++) {
      if (events[i] && events[i].type !== "subagent" && events[i].detail && events[i].detail.length > 2000) {
        events[i].detail = events[i].detail.substring(0, 2000) + "\n…";
      }
    }
    return { ok: true, threadid: threadid, runid: runid, events: events, plan: details ? details.plan : null };
  };

  // "Show all" of a long reasoning in the work log (AgentReasoningText): the whole blocks written beside a run's history
  // (keepFullReasoning), read from the caller's own conversation folder only. parts: JSON [{run, f}], at most 50.
  C8O.assistantAgentBridge.reasoningText = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeThreadId(options.threadid);
    if (!threadid.length) {
      return { ok: false, error: { code: "unknown_conversation" } };
    }
    var record = readConversationRecord(resolveWorkspaceRoot(options), normalizeUserKey(options.userId), threadid, options.provider);
    if (!record || !record.conversationDir) {
      return { ok: false, error: { code: "unknown_conversation" } };
    }
    var parts = [];
    try {
      parts = JSON.parse(String(options.parts || "[]"));
    } catch (_ignoreParts) {}
    var runs = new File(new File(String(record.conversationDir)), "runs");
    var texts = {};
    // The blocks are written masked with the secrets known while they streamed; those written before the masking are
    // masked here with the secrets their runs' events name (from the same folder, never another session's state).
    var secrets = { secretValues: [] };
    var runsRead = {};
    var recordState = { conversationFile: filePath(new File(new File(String(record.conversationDir)), "conversation.json")) };
    for (var i = 0; parts && i < parts.length && i < 50; i++) {
      var run = trim(parts[i] && parts[i].run);
      var id = trim(parts[i] && parts[i].f);
      if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}$/.test(run) || run === "pending" || !/^r[0-9]{1,6}$/.test(id)) {
        continue;
      }
      var file = new File(new File(runs, run + ".reasoning"), id + ".txt");
      if (file.exists()) {
        if (!runsRead[run]) {
          runsRead[run] = true;
          var details = readRunDetails(recordState, run);
          rememberSecretValues(secrets, details ? details.secrets : []);
        }
        texts[run + "/" + id] = maskSecretText(secrets, readTextFile(file));
      }
    }
    return { ok: true, threadid: threadid, texts: texts };
  };

  // A read of the turn also hands the panel what the MCP asks of its page (js/agent_host_requests.js): the captures of
  // the No Code preview nocode-form-preview-capture waits for.
  C8O.assistantAgentBridge.readResponse = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var response = readResponseOf(options);
    try {
      var threadid = response && response.ok !== false ? normalizeThreadId(response.threadid) : "";
      var requests = threadid.length ? hostRequestsModule().take(threadid, options.userId, hostRequestsHost()) : [];
      if (requests.length) {
        response.hostRequests = requests;
      }
    } catch (_noHostRequests) {}
    return response;
  };

  // The page's answer to a request of the MCP (AgentHostRequestResult): the PNG of a preview capture goes in the
  // conversation's attachments, where image-describe and the panel's thumbnail read it.
  C8O.assistantAgentBridge.hostRequestResult = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeThreadId(options.threadid);
    var host = hostRequestsHost();
    host.write = function (name, bytes) {
      var directory = attachmentTargetDirectory({ threadid: threadid, userId: options.userId });
      directory.mkdirs();
      var target = new File(directory, name);
      Files.write(target.toPath(), bytes);
      return filePath(target);
    };
    return hostRequestsModule().result({
      conversationId: threadid,
      userId: options.userId,
      requestId: options.requestId,
      status: options.status,
      image: options.image,
      reason: options.reason,
      report: options.report
    }, host);
  };

  function hostRequestsModule() {
    if (typeof C8O.assistantHostRequests === "undefined" || typeof C8O.assistantHostRequests.take !== "function") {
      include("js/agent_host_requests.js");
    }
    return C8O.assistantHostRequests;
  }

  function hostRequestsHost() {
    return {
      server: function () {
        return context.server;
      },
      now: function () {
        return Number(java.lang.System.currentTimeMillis());
      },
      decodeBase64: function (text) {
        return java.util.Base64.getDecoder().decode(String(text));
      }
    };
  }

  // "Confirmer avant de modifier" of a No Code user or of the Studio (js/agent_write_confirm.js), through
  // AgentWriteConfirm: status, set (mode: off, confirm or, in a Studio, readonly; or enabled), answer (threadid,
  // requestId, decision: allow, allow_turn or refuse) and turn_end (threadid). Always for the authenticated user, never
  // the one the page names; the Studio's choice ("studio", one per engine) for a WEB_ADMIN session only.
  C8O.assistantAgentBridge.writeConfirm = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    if (!trim(options.userId).length) {
      return { status: "error", error: { code: "unavailable", message: "No user to keep the choice for." } };
    }
    var studio = writeConfirmStudioUser(options.userId);
    if (studio && !isLocalStudio() && !callerIsWebAdmin()) {
      return { status: "error", error: { code: "authentication_required", message: "The Studio's choice is changed from a WEB_ADMIN session only." } };
    }
    var module = writeConfirmModule();
    var host = writeConfirmHost(options);
    var action = trim(options.action).toLowerCase() || "status";
    if (action === "set") {
      var mode = trim(options.mode).length ? module.modeOf(trim(options.mode)) : (boolValue(options.enabled, false) ? "confirm" : "off");
      if (mode === "readonly" && !studio) {
        return { status: "error", error: { code: "invalid_mode", message: "Read-only mode exists in the Studio only." } };
      }
      return module.choose(options.userId, mode, host);
    }
    if (action === "answer") {
      return module.answer({ conversationId: normalizeThreadId(options.threadid), userId: options.userId, requestId: options.requestId, decision: options.decision }, host);
    }
    if (action === "turn_end") {
      return module.endTurn(normalizeThreadId(options.threadid), options.userId, host);
    }
    var current = module.mode(host);
    module.publish(options.userId, current, host);
    return { status: "ok", on: current !== "off", mode: current, studio: studio };
  };

  // The Studio panel names its user "studio" (getAgentContextUserId); a No Code user is never named so.
  function writeConfirmStudioUser(userId) {
    return trim(userId).toLowerCase() === "studio";
  }

  function callerIsWebAdmin() {
    try {
      return Engine.authenticatedSessionManager.hasRole(context.httpSession, Packages.com.twinsoft.convertigo.engine.AuthenticatedSessionManager.Role.WEB_ADMIN) === true;
    } catch (_ignoreAdminRole) {
      return false;
    }
  }

  function writeConfirmModule() {
    if (typeof C8O.assistantWriteConfirm === "undefined" || typeof C8O.assistantWriteConfirm.newTurn !== "function") {
      include("js/agent_write_confirm.js");
    }
    return C8O.assistantWriteConfirm;
  }

  // The user's choice lives beside their No Code MCP token: agents/nocode/users/<userKey>/write-confirm.json; the
  // Studio's in agents/assistant/write-confirm.json.
  function writeConfirmHost(options) {
    var root = new File(resolveWorkspaceRoot(options), "agents");
    var studio = writeConfirmStudioUser(options.userId);
    var file = studio ? new File(new File(root, "assistant"), "write-confirm.json")
      : new File(new File(new File(new File(root, "nocode"), "users"), safePathPart(normalizeUserKey(options.userId))), "write-confirm.json");
    var host = hostRequestsHost();
    host.newMap = function () {
      return new java.util.concurrent.ConcurrentHashMap();
    };
    host.readChoice = function () {
      return readJsonFile(file);
    };
    // a No Code user who never chose: the server's default (assistant.nocode.write_confirm); the Studio: off
    host.defaultOn = function () {
      if (studio) {
        return false;
      }
      var server = noCodeServerSettings(options);
      return server !== null && server.writeConfirm === "on";
    };
    host.writeChoice = function (record) {
      writeJsonFile(file, record);
    };
    return host;
  }

  // The Studio's choice for the prompt: the one the message published (newTurn), else the one kept.
  function studioWriteConfirmMode(options) {
    if (options && typeof options.writeConfirmMode === "string" && options.writeConfirmMode.length) {
      return options.writeConfirmMode;
    }
    try {
      return writeConfirmModule().mode(writeConfirmHost({ userId: "studio", workspaceRoot: options && options.workspaceRoot }));
    } catch (_ignoreChoice) {
      return "off";
    }
  }

  function noCodeWriteConfirmOn(options) {
    try {
      return trim(options && options.userId).length > 0 && writeConfirmModule().isOn(writeConfirmHost(options));
    } catch (_ignoreChoice) {
      return false;
    }
  }

  function readResponseOf(options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeThreadId(options.threadid);
    if (!threadid.length && trim(options.runid).length) {
      var runRecord = conversationRecordForRunId(
        resolveWorkspaceRoot(options),
        normalizeUserKey(options.userId),
        options.runid,
        trim(options.provider).length ? normalizeProvider(options.provider) : "all",
        normalizeSkillProfile(options)
      );
      if (runRecord !== null) {
        threadid = normalizeConversationId(runRecord.conversationId || runRecord.threadid);
        options.threadid = threadid;
      }
    }
    var state = threadid.length ? readState(threadid) : null;
    if (state === null) {
      if (!threadid.length) {
        return {
          ok: false,
          status: "failed",
          error: {
            message: "Unknown agent conversation"
          }
        };
      }
      state = recoverState(options, threadid);
    }
    state = ensureState(state);
    if (!isTerminalStatus(state.status) && isResidentProvider(state.provider) && trim(state.answer).length && state.answerIsFinal !== true) {
      state.answer = "";
    }
    keepUserGatewayKeyAlive(state, options);
    if (state.status === "completed" || state.status === "failed" || state.status === "cancelled" || state.status === "closed" || state.status === "deleted") {
      if (state.status === "completed") {
        if (!trim(state.answer).length) {
          state.answer = completedFallbackAnswer(state);
          state.answerIsFinal = true;
          saveState(state);
        } else if (answerLooksIncomplete(state, state.answer)) {
          state.answer = finalAnswerFromProgress(state) || incompleteFinalAnswer(state);
          state.answerIsFinal = true;
          saveState(state);
        }
      }
      setStateBuffer(state);
      return responseForState(state);
    }

    var readLock = null;
    try {
      var eventsParams = {
        handle: state.handle,
        cursor: String(state.cursor || 0),
        limit: String(intValue(options.limit, 100, 1, 500)),
        waitMs: String(intValue(options.waitMs, DEFAULT_EVENT_WAIT_MS, 0, 30000))
      };
      // a renewal the Bridge asked for in an earlier read and that did not reach it yet
      var renewalHandle = state.mcpTokenRenewal === "needed" ? mcpTokenRenewalHandle(state) : "";
      if (renewalHandle.length) {
        eventsParams.mcpBearerTokenHandle = renewalHandle;
      }
      var events = bridgeCall(state, "agent_events", eventsParams, 45000);
      // The wait above is shared; recording is not: from the latest saved state, skip what another reader recorded.
      readLock = lockConversationRead(state);
      state = latestSavedState(state);
      if (recordedByAnotherReader(state)) {
        return responseForState(state);
      }
      var recordedCursor = Number(state.cursor || 0);
      if (events && events.ok === false) {
        var bridgeStatus = trim(events.status).toLowerCase();
        if (bridgeStatus === "not_found") {
          if (trim(state.answer).length) {
            state.status = "completed";
            state.answerIsFinal = true;
          } else if (!releasedTigoInstance().length && keepRunAliveAfterBridgeReadFailure(state, lang(state).bridgeStateRecover)) {
            state.updatedAt = now();
            saveState(state);
            setStateBuffer(state);
            return responseForState(state);
          } else {
            state.status = "failed";
            state.error = bridgeProcessLostMessage(state, events && events.state);
            state.answer = state.error;
            state.answerIsFinal = true;
            appendProgress(state, state.error);
          }
          state.updatedAt = now();
          saveState(state);
          setStateBuffer(state);
          return responseForState(state);
        }
        throw new Error(events.error || ("agent_events " + (bridgeStatus || "failed")));
      }
      // Only a read that finds the agent process alive, or brings events, clears the failed reads: an exited process
      // answers every read at once with no event, and clearing them there kept its turn "in progress" for ever.
      if (!bridgeProcessGone(events.state) || (events.events && events.events.length)) {
        state.readErrors = 0;
      }
      var wasTerminal = isTerminalStatus(state.status);
      var list = [];
      var fetched = events.events || [];
      for (var f = 0; f < fetched.length; f++) {
        if (!fetched[f] || typeof fetched[f].index === "undefined" || Number(fetched[f].index) >= recordedCursor) {
          list.push(fetched[f]);
        }
      }
      for (var i = 0; i < list.length; i++) {
        var event = list[i] || {};
        var type = String(event.type || "");
        var data = event.data || {};
        if (type === "session/update") {
          if (data.threadId || data.sessionId) {
            rememberCodexSessionFromResult(state, {sessionId: data.threadId || data.sessionId});
          }
        } else if (type === "plan/update") {
          rememberAgentPlan(state, data);
        } else if (type === "question/request" || type === "permission/request") {
          rememberInteraction(state, type === "question/request" ? "question" : "permission", data);
        } else if ((type === "question/resolved" || type === "question/expired" || type === "permission/selected" || type === "permission/expired" || type === "permission/cancelled") && data && data.requestId) {
          forgetInteraction(state, data.requestId);
        } else if (type === "claude/event" && data.params && data.params.subtype === "status" && data.params.compact_result) {
          state.compactError = data.params.compact_result === "failed" ? trim(data.params.compact_error) || "failed" : "";
        } else if (type === "usage/update") {
          rememberAgentUsage(state, data);
        } else if (type === "commands/update") {
          rememberAgentCommands(state, data);
        } else if (type === "progress/message" || type === "status/message") {
          collectFeedbackMcpConnect(state, eventText(data));
          appendProgress(state, toolLoopProgressText(state, data) || eventText(data));
        } else if (type === "progress/chunk") {
          appendProgressChunk(state, eventText(data));
        } else if (type === "warning") {
          rememberBridgeWarning(state, data);
        } else if (type === "answer/chunk") {
          // Vibe's notice of an MCP server that failed to connect comes as a message of its own.
          collectFeedbackMcpConnect(state, eventText(data));
          if (state.slashCommand === "compact" && isClaudeHarness(state.provider)) {
            // Claude Code ends /compact with the text of the previous result: the answer is the compaction notice.
          } else if (codexAnswerChunkIsProgress(state, data)) {
            var commentReasoning = reasoningCaptured(state) ? settleReasoning(state) : null;
            appendProgressChunk(state, eventText(data));
            if (commentReasoning && !attachReasoningToComment(state, eventText(data), commentReasoning)) {
              holdStepReasoning(state, commentReasoning);
            }
          } else {
            // ACP: each agent message has its own messageId. When a new message starts, the
            // previous one was narration (the model kept working after it): move it to the
            // progress log so the final answer only holds the last message.
            var chunkMessageId = String(data.update && (data.update.messageId || data.update.message_id) || "");
            if (isVibeHarness(state.provider) && chunkMessageId.length) {
              if (String(state.vibeAnswerMessageId || "").length && state.vibeAnswerMessageId !== chunkMessageId) {
                flushVibeInterimAnswerToProgress(state);
              }
              state.vibeAnswerMessageId = chunkMessageId;
            }
            // The reasoning before this message belongs to it: to its comment if it is flushed to the work log, else to
            // the final answer.
            state.answerReasoning = mergeReasoning(state.answerReasoning, settleReasoning(state));
            markProgressEventsIdle(state);
            appendAnswerChunk(state, eventText(data));
            state.answerIsFinal = true;
          }
        } else if (type === "reasoning/chunk") {
          if (reasoningCaptured(state)) {
            appendReasoningChunk(state, eventText(data), data.provider === "claude");
          }
          if (!state.answer.length) {
            appendActivityEvent(state, lang(state).thinking, true);
            appendProgressLine(state, lang(state).thinking);
          }
        } else if (type === "tool/start" || type === "tool/update") {
          flushVibeInterimAnswerToProgress(state);
          if (type === "tool/start") {
            // A tool call right after the reasoning (no comment between them) takes it.
            holdStepReasoning(state, state.answerReasoning);
            state.answerReasoning = null;
            holdStepReasoning(state, settleReasoning(state));
          }
          var toolStatus = eventToolStatus(data);
          rememberProjectFromToolEvent(state, data);
          appendToolEvent(state, event, data, type);
          if (type === "tool/update") {
            collectFeedbackToolError(state, event, data, toolStatus);
            collectFeedbackNames(state, event, data);
          }
          if (toolStatus === "failed" || toolStatus === "error") {
            appendProgressLine(state, lang(state).toolRetry);
            state.warnings.push({
              type: type,
              title: eventToolTitle(event, data),
              status: toolStatus
            });
          } else if (type === "tool/start") {
            appendProgressLine(state, progressTextForTool(state, eventToolTitle(event, data)));
          } else if (toolStatus === "completed" || toolStatus === "complete" || toolStatus === "success" || toolStatus === "succeeded") {
            state.lastStatusText = progressTextForTool(state, eventToolTitle(event, data));
          }
        } else if (type === "turn/end") {
          markProgressEventsIdle(state);
          finishTurnReasoning(state);
          if (state.status !== "failed" && state.status !== "cancelled" && cancellationRequested(state.threadid)) {
            // A turn ended by the Stop button is not a completed task.
            state.status = "cancelled";
            state.error = "";
            state.answer = lang(state).closedEarly;
            state.answerIsFinal = true;
            if (state.answerTranscriptRunid !== state.runid) {
              appendTranscript(state, "assistant", state.answer);
              state.answerTranscriptRunid = state.runid;
            }
          } else if (state.status !== "failed" && state.status !== "cancelled" && toolLoopStopped(state)) {
            endTurnOnToolLoop(state);
          } else if (state.status !== "failed" && state.status !== "cancelled") {
            state.status = "completed";
            state.error = "";
            if (!trim(state.answer).length) {
              state.answer = completedFallbackAnswer(state);
              state.answerIsFinal = true;
            } else if (answerLooksIncomplete(state, state.answer)) {
              state.answer = finalAnswerFromProgress(state) || incompleteFinalAnswer(state);
              state.answerIsFinal = true;
            }
            if (state.answerTranscriptRunid !== state.runid) {
              appendTranscript(state, "assistant", state.answer);
              state.answerTranscriptRunid = state.runid;
            }
          }
        } else if ((type === "turn/error" || type === "acp/response_error" || type === "error") && !agentErrorEndsRun(state, type, data)) {
          // the error of another request than this run's prompt (a setting, a second prompt): the run goes on
        } else if ((type === "turn/error" || type === "acp/response_error" || type === "error") && toolLoopStopped(state)) {
          // the runtime's error for the turn the Bridge interrupted on a loop of failures: no defect of the runtime
          if (state.status !== "cancelled" && state.status !== "failed") {
            finishTurnReasoning(state);
            endTurnOnToolLoop(state);
          }
        } else if (type === "turn/error" || type === "acp/response_error" || type === "error") {
          finishTurnReasoning(state);
          rememberRunErrorRequest(state, type, data);
          var turnBusy = type === "turn/error" && data.busy === true;
          if (!turnBusy) {
            // a busy turn is Vibe still finishing a previous one: no defect to report
            collectFeedbackRuntimeError(state, extractAgentErrorText(data, 0) || type);
          }
          state.status = "failed";
          // a used-up budget ends the turn with its level and reset date, read again (contract section 6)
          if (turnBusy) {
            state.error = lang(state).turnBusy;
          } else if (isBudgetError(data) || gatewayRateLimitIsBudget(state, data)) {
            state.error = budgetErrorAnswer(state, data);
          } else if (userGatewayKeyRejected(state, data)) {
            // an expired key (TigoAccess makes them expire) or a revoked one: the next message asks C8Oforms again
            forgetUserGatewayKey(state);
            state.error = lang(state).userKeyExpired;
          } else {
            state.error = userFacingAgentError(state, data);
          }
          if (isResidentProvider(state.provider) && isCodexAuthenticationError(data)) {
            state.setupRequired = true;
            state.setupReport = {
              ok: false,
              status: "authentication_required",
              authentication: {
                configured: false,
                status: "expired",
                action: providerLoginAction(state.provider)
              }
            };
          }
          state.answer = state.error;
          state.answerIsFinal = true;
          state.lastStatusText = state.error;
          if (state.answerTranscriptRunid !== state.runid) {
            appendTranscript(state, "assistant", state.answer);
            state.answerTranscriptRunid = state.runid;
          }
        } else if (type === "system/closed" && !isTerminalStatus(state.status)) {
          // Closed before this run's turn/end, which every managed protocol sends at the end of a turn: an interruption,
          // whatever text the turn showed.
          endTurnOnLostAgent(state, events.state);
        }
      }
      state.cursor = typeof events.nextCursor !== "undefined" ? Math.max(Number(events.nextCursor), recordedCursor) : state.cursor;
      readEarlyAgentCommands(state);
      syncSubagentRuns(state);
      handMcpTokenRenewal(state, events.state, renewalHandle);
      var bridgeState = events.state || {};
      if (state.status !== "completed" && state.status !== "failed" && state.status !== "cancelled" && !list.length && bridgeProcessGone(bridgeState)) {
        // No turn/end was read for this run (it would have ended it): the process died during the turn.
        if (keepRunAliveAfterBridgeReadFailure(state, lang(state).bridgeStateRecover)) {
          state.status = "in_progress";
        } else {
          endTurnOnLostAgent(state, bridgeState);
        }
      }
      // The turn can end without this client reading its turn/end (page reloaded during the run,
      // events dropped from the bridge buffer...): a live harness reporting no active turn and no
      // new event on two consecutive reads means the run is over.
      if (state.status === "in_progress" && !list.length && bridgeState.alive === true && bridgeState.turnActive === false) {
        state.idleReads = Number(state.idleReads || 0) + 1;
      } else {
        state.idleReads = 0;
      }
      if (state.idleReads >= 2) {
        state.idleReads = 0;
        markProgressEventsIdle(state);
        state.error = "";
        if (cancellationRequested(state.threadid)) {
          state.status = "cancelled";
          state.answer = lang(state).closedEarly;
        } else if (toolLoopStopped(state)) {
          endTurnOnToolLoop(state);
        } else {
          state.status = "completed";
          if (!trim(state.answer).length) {
            state.answer = completedFallbackAnswer(state);
          }
        }
        state.answerIsFinal = true;
        if (state.answerTranscriptRunid !== state.runid) {
          appendTranscript(state, "assistant", state.answer);
          state.answerTranscriptRunid = state.runid;
        }
      }
      // Whichever way the turn ended (its turn/end, the agent process gone after its answer, two idle reads).
      if (!wasTerminal && isTerminalStatus(state.status)) {
        ingestFeedback(state);
      }
      if (state.status !== "completed" && state.status !== "failed" && state.status !== "cancelled") {
        state.status = "in_progress";
      }
      state.updatedAt = now();
      saveState(state);
      setStateBuffer(state);
      return responseForState(state);
    } catch (e) {
      if (readLock === null) {
        readLock = lockConversationRead(state);
        state = latestSavedState(state);
        if (recordedByAnotherReader(state)) {
          return responseForState(state);
        }
      }
      state.error = String(e);
      if (keepRunAliveAfterBridgeReadFailure(state, lang(state).bridgeReadError)) {
        state.status = "in_progress";
      } else if (trim(state.answer).length) {
        state.status = "completed";
      } else {
        state.status = "failed";
      }
      state.updatedAt = now();
      saveState(state);
      setStateBuffer(state);
      return responseForState(state);
    } finally {
      unlockConversationRead(readLock);
    }
  };

  C8O.assistantAgentBridge.listConversations = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var workspaceRoot = resolveWorkspaceRoot(options);
    var userKey = normalizeUserKey(options.userId);
    var provider = trim(options.provider).length ? normalizeProvider(options.provider) : "all";
    var includeDeleted = boolValue(options.includeDeleted, false);
    // Summaries only, no server path. Without a limit every conversation, as older panels ask; with one, a page and its
    // counts (listConversationSummaries).
    var list = listConversationSummaries(workspaceRoot, userKey, provider, normalizeSkillProfile(options), includeDeleted, {
      project: trim(options.targetProject || options.projectName || options.projectId),
      query: options.query,
      archived: options.archived,
      conversationId: options.conversationId,
      limit: options.limit,
      offset: options.offset
    });
    return {
      ok: true,
      provider: provider,
      userKey: userKey,
      conversations: list.conversations,
      total: list.total,
      totalAll: list.totalAll,
      archivedCount: list.archivedCount,
      offset: list.offset,
      limit: list.limit,
      hasMore: list.hasMore,
      nextOffset: list.nextOffset
    };
  };

  C8O.assistantAgentBridge.resumeConversation = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeConversationId(options.threadid || options.conversationId);
    if (!threadid.length) {
      return {
        ok: false,
        status: "not_found",
        error: {
          message: "conversationId is required"
        }
      };
    }
    var state = readState(threadid);
    if (state === null) {
      var workspaceRoot = resolveWorkspaceRoot(options);
      var userKey = normalizeUserKey(options.userId);
      var record = readConversationRecord(workspaceRoot, userKey, threadid, options.provider);
      if (!record) {
        return {
          ok: false,
          status: "not_found",
          threadid: threadid,
          error: {
            message: "Conversation not found"
          }
        };
      }
      state = createState(options);
    }
    state = ensureState(state);
    state.status = state.status === "deleted" ? "deleted" : (state.status || "created");
    state.updatedAt = now();
    saveState(state);
    var prewarming = prewarmCodexAppServer(state, options);
    return {
      ok: state.status !== "deleted",
      id: state.threadid,
      object: "agent.conversation",
      provider: state.provider,
      model: state.model || "",
      reasoningEffort: state.reasoningEffort || "",
      serviceTier: state.serviceTier || "",
      status: state.status,
      prewarming: prewarming,
      threadid: state.threadid,
      state: publicState(state),
      conversation: publicConversation(readJsonFile(new File(state.conversationFile)) || {}),
      conversations: publicConversations(state.workspaceRoot, state.userKey, "", false, "all", normalizeSkillProfile(state)),
      AIData: conversationAIData(state, options.historyLimit)
    };
  };

  C8O.assistantAgentBridge.deleteConversation = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeConversationId(options.threadid || options.conversationId);
    if (!threadid.length) {
      return {
        ok: false,
        status: "not_found",
        error: {
          message: "conversationId is required"
        }
      };
    }
    var state = readState(threadid);
    if (state === null) {
      state = createState(options);
    }
    state = ensureState(state);
    var oldStatus = state.status;
    var oldUpdatedAt = state.updatedAt;
    var conversationsBeforeDelete = publicConversations(state.workspaceRoot, state.userKey, "", false, "all", normalizeSkillProfile(state));
    markCancellationRequested(threadid);
    var bridge = {};
    var cleanup = {};
    try {
      bridge = bridgeCall(state, providerSequence(state.provider, "close"), {
        handle: state.handle
      }, 15000);
    } catch (e) {
      bridge = {
        ok: false,
        error: String(e)
      };
    }
    var dir = new File(state.conversationDir);
    var wasListed = false;
    for (var beforeIndex = 0; beforeIndex < conversationsBeforeDelete.length; beforeIndex++) {
      if (conversationsBeforeDelete[beforeIndex].conversationId === threadid) {
        wasListed = true;
        break;
      }
    }
    var dirExistsBeforeDelete = dir.exists();
    var deleted = dirExistsBeforeDelete ? deleteRecursively(dir) : false;
    var remainingConversations = conversationsBeforeDelete;
    if (deleted) {
      state.status = "deleted";
      state.updatedAt = now();
      removeState(threadid);
      remainingConversations = publicConversations(state.workspaceRoot, state.userKey, "", false, "all", normalizeSkillProfile(state));
      var stillListed = false;
      for (var afterIndex = 0; afterIndex < remainingConversations.length; afterIndex++) {
        if (remainingConversations[afterIndex].conversationId === threadid) {
          stillListed = true;
          break;
        }
      }
      if (stillListed) {
        deleted = false;
        remainingConversations = conversationsBeforeDelete;
        state.status = oldStatus;
        state.updatedAt = oldUpdatedAt || now();
        try {
          saveState(state);
        } catch (_ignoreDeleteFailureRestore) {}
      } else {
        try {
          cleanup = bridgeCall(state, "agent_cleanup_storage", {
            workspaceRoot: state.workspaceRoot,
            userId: state.userId || "",
            userKey: state.userKey || "",
            conversationId: state.conversationId || state.threadid || threadid,
            threadid: state.threadid || threadid,
            handle: state.handle || threadid,
            externalSessionId: state.externalSessionId || "",
            force: "true"
          }, 30000);
        } catch (cleanupError) {
          cleanup = {
            ok: false,
            status: "cleanup_failed",
            error: String(cleanupError)
          };
        }
        setBuffer("", "");
      }
    } else {
      if (!wasListed && !dir.exists()) {
        remainingConversations = publicConversations(state.workspaceRoot, state.userKey, "", false, "all", normalizeSkillProfile(state));
      }
      state.status = oldStatus;
      state.updatedAt = oldUpdatedAt || now();
      try {
        saveState(state);
      } catch (_ignoreDeleteFailureState) {}
    }
    return {
      ok: deleted,
      status: deleted ? "deleted" : "delete_failed",
      threadid: threadid,
      conversationDir: filePath(dir),
      conversations: remainingConversations,
      bridge: bridge,
      cleanup: cleanup,
      error: deleted ? undefined : {
        message: "Conversation directory could not be deleted"
      }
    };
  };

  C8O.assistantAgentBridge.renameConversation = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeConversationId(options.threadid || options.conversationId);
    var title = conversationTitleFromText(options.title || options.name || "");
    if (!threadid.length) {
      return {
        ok: false,
        status: "not_found",
        error: {
          message: "conversationId is required"
        }
      };
    }
    if (!title.length) {
      return {
        ok: false,
        status: "invalid_title",
        threadid: threadid,
        error: {
          message: "title is required"
        }
      };
    }
    var workspaceRoot = resolveWorkspaceRoot(options);
    var userKey = normalizeUserKey(options.userId);
    var provider = trim(options.provider).length ? normalizeProvider(options.provider) : "all";
    var state = readState(threadid);
    var recordFile = conversationRecordFileFor(workspaceRoot, userKey, threadid, provider);
    var record = recordFile ? readJsonFile(recordFile) : null;
    if (state !== null) {
      state = ensureState(state);
      state.title = title;
      state.updatedAt = now();
      saveState(state);
      writeConversationRecord(state);
      recordFile = conversationRecordFileFor(state.workspaceRoot, state.userKey, threadid, state.provider);
      record = recordFile ? readJsonFile(recordFile) : null;
    } else if (record && record.deleted !== true) {
      record.title = title;
      record.updatedAt = now();
      writeJsonFile(recordFile, record);
    } else {
      return {
        ok: false,
        status: "not_found",
        threadid: threadid,
        error: {
          message: "Conversation not found"
        }
      };
    }
    var listWorkspaceRoot = state ? state.workspaceRoot : workspaceRoot;
    var listUserKey = state ? state.userKey : userKey;
    var listSkillProfile = state ? normalizeSkillProfile(state) : normalizeSkillProfile(options);
    return {
      ok: true,
      status: "renamed",
      threadid: threadid,
      title: title,
      conversation: publicConversation(record || readJsonFile(recordFile) || {}),
      conversations: publicConversations(listWorkspaceRoot, listUserKey, "", false, "all", listSkillProfile)
    };
  };

  C8O.assistantAgentBridge.markConversation = function (options) {
    // Pins or archives a conversation of the list (pinned: first; archived: out of the list until shown). A mark left
    // empty keeps its value; the live state carries it, so the next record written from the state keeps it too.
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeConversationId(options.threadid || options.conversationId);
    if (!threadid.length) {
      return {
        ok: false,
        status: "not_found",
        error: {
          message: "conversationId is required"
        }
      };
    }
    var flag = function (value) {
      var text = trim(value).toLowerCase();
      return text === "true" || text === "1" || text === "yes" ? true : (text === "false" || text === "0" || text === "no" ? false : null);
    };
    var pinned = flag(options.pinned);
    var archived = flag(options.archived);
    var workspaceRoot = resolveWorkspaceRoot(options);
    var userKey = normalizeUserKey(options.userId);
    var provider = trim(options.provider).length ? normalizeProvider(options.provider) : "all";
    var state = readState(threadid);
    var recordFile = conversationRecordFileFor(workspaceRoot, userKey, threadid, provider);
    var record = recordFile ? readJsonFile(recordFile) : null;
    if (state !== null) {
      state = ensureState(state);
      if (pinned !== null) {
        state.pinned = pinned;
      }
      if (archived !== null) {
        state.archived = archived;
      }
      saveState(state);
      writeConversationRecord(state);
      recordFile = conversationRecordFileFor(state.workspaceRoot, state.userKey, threadid, state.provider);
      record = recordFile ? readJsonFile(recordFile) : null;
    } else if (record && record.deleted !== true) {
      if (pinned !== null) {
        record.pinned = pinned;
      }
      if (archived !== null) {
        record.archived = archived;
      }
      writeJsonFile(recordFile, record);
    } else {
      return {
        ok: false,
        status: "not_found",
        threadid: threadid,
        error: {
          message: "Conversation not found"
        }
      };
    }
    return {
      ok: true,
      status: "marked",
      threadid: threadid,
      pinned: !!(record && record.pinned === true),
      archived: !!(record && record.archived === true),
      conversation: publicConversation(record || readJsonFile(recordFile) || {})
    };
  };

  C8O.assistantAgentBridge.closeConversation = function (options) {
    var refused = bridgeCallerRefusal();
    if (refused !== null) {
      return refused;
    }
    options = withCallerUserId(options);
    var threadid = normalizeThreadId(options.threadid);
    if (!threadid.length) {
      var workspaceRoot = resolveWorkspaceRoot(options);
      var userKey = normalizeUserKey(options.userId);
      var projectFilter = trim(options.targetProject || options.projectName || options.projectId);
      var providerFilter = trim(options.provider || options.agentProvider);
      var skillProfile = normalizeSkillProfile(options);
      var latest = latestActiveConversationRecord(workspaceRoot, userKey, projectFilter, providerFilter, skillProfile);
      if (!latest && projectFilter.length) {
        // The running turn can belong to a conversation of another project, or of none: an agent that creates its project
        // during the turn leaves a conversation the Studio's current project does not match. A turn of the user runs: stop it.
        latest = latestActiveConversationRecord(workspaceRoot, userKey, "", providerFilter, skillProfile);
      }
      if (latest) {
        threadid = normalizeConversationId(latest.conversationId || latest.threadid);
        options.threadid = threadid;
        if (!trim(options.provider || options.agentProvider).length && latest.provider) {
          options.provider = latest.provider;
        }
      }
    }
    var state = threadid.length ? readState(threadid) : null;
    if (state === null) {
      if (threadid.length) {
        var workspaceRoot = resolveWorkspaceRoot(options);
        var userKey = normalizeUserKey(options.userId);
        var record = readConversationRecord(workspaceRoot, userKey, threadid, options.provider);
        if (!record) {
          return {
            ok: true,
            status: "not_found",
            threadid: threadid
          };
        }
        options.threadid = threadid;
        if (!trim(options.provider || options.agentProvider).length && record.provider) {
          options.provider = record.provider;
        }
        state = createState(options);
      } else {
        return {
          ok: true,
          status: "not_found",
          threadid: threadid
        };
      }
    }
    state = ensureState(state);
    markCancellationRequested(threadid);
    // Stop the turn, not the agent: the process keeps the conversation context, which some
    // harnesses (Vibe) cannot reload. Killing it is the fallback when the turn does not stop.
    var interrupted = null;
    if (options.forceClose !== true && trim(state.handle).length) {
      try {
        interrupted = bridgeCall(state, "agent_interrupt", {
          handle: state.handle,
          waitMs: 8000
        }, 20000);
      } catch (_ignoreInterruptFailure) {
        interrupted = null;
      }
    }
    if (interrupted && interrupted.ok === true) {
      state = recordTurnStopped(state);
      setBuffer("", "");
      return {
        ok: true,
        status: "interrupted",
        threadid: threadid,
        contextKept: true,
        conversation: publicConversation(readJsonFile(new File(state.conversationFile)) || {}),
        bridge: interrupted
      };
    }
    var bridge = {};
    try {
      bridge = bridgeCall(state, providerSequence(state.provider, "close"), {
        handle: state.handle
      }, 15000);
    } catch (e) {
      bridge = {
        ok: false,
        error: String(e)
      };
    }
    // The turn did not stop (a Vibe program of tool calls can outlive session/cancel) or the agent was already gone: the
    // process is closed, and the turn ends here as stopped (the reads find it so, not as a lost agent process).
    state = recordTurnStopped(state);
    removeState(threadid);
    setBuffer("", "");
    return {
      ok: bridge.ok !== false,
      status: bridge.status || "closed",
      threadid: threadid,
      conversation: publicConversation(readJsonFile(new File(state.conversationFile)) || {}),
      bridge: bridge
    };
  };

  // Tigo No Code in project-manager mode (js/nocode_project.js, sequences AgentProjectState and AgentProjectAction): the
  // checks of the conversations and of the settings writes, and the user's No Code folder, for its list of requests.
  // No Code only; the user is the one of the session, never a name the page sends.
  C8O.assistantAgentBridge.noCodeProjectHost = function () {
    var userKey = function () {
      var userId = trim(callerUserId(""));
      return userId.length ? normalizeUserKey(userId) : "";
    };
    return {
      callerRefusal: function () {
        if (isLocalStudio()) {
          return { ok: false, status: "failed", error: { code: "nocode_only",
            message: "nocode_only: The list of requests belongs to the No Code Studio." } };
        }
        var refusal = bridgeCallerRefusal() || noCodeAgentRefusal(false);
        if (refusal) {
          return refusal;
        }
        return userKey().length ? null : { ok: false, status: "failed", error: { code: "authentication_required",
          message: "authentication_required: Authenticated Assistant session required" } };
      },
      writeRefusal: function () {
        var refusal = noCodeServerSettingsWriteRefusal();
        return refusal ? { ok: false, status: "failed", error: { code: refusal.error.code,
          message: refusal.error.code + ": The list of requests is changed from the Tigo panel of this server, using POST." } } : null;
      },
      userDirectory: function () {
        var key = userKey();
        return key.length ? new File(new File(new File(agentsDirectory(resolveWorkspaceRoot({})), "nocode"), "users"), safePathPart(key)) : null;
      },
      // a capture lives in its conversation's folder and goes with it
      attachmentAvailable: function (attachment) {
        var key = userKey();
        var conversationId = trim(attachment && attachment.conversationId);
        if (!key.length || !conversationId.length) {
          return false;
        }
        var providers = agentsDirectory(resolveWorkspaceRoot({})).listFiles();
        for (var i = 0; providers !== null && i < providers.length; i++) {
          var dir = new File(new File(new File(new File(providers[i], "users"), safePathPart(key)), "conversations"), safePathPart(conversationId));
          if (dir.isDirectory()) {
            return true;
          }
        }
        return false;
      },
      userKey: userKey,
      // the message that created an application made before its list noted it (noCodeCreationFromHistory), or null
      creationSource: function (formId) {
        var key = userKey();
        return key.length ? noCodeCreationFromHistory(key, formId) : null;
      },
      // the pass of the go (contract 3.7): one per user and application, a JSON text in the server store the MCP reads
      writePublishPass: function (pass) {
        var key = userKey();
        if (!key.length || !pass || String(pass.user) !== key || !/^[0-9]{1,20}$/.test(String(pass.formId))) {
          throw new Error("go_not_saved: no pass for this user");
        }
        var store = publishPassStore(true);
        if (store === null) {
          throw new Error("go_not_saved: no server store");
        }
        store.put(key + "|" + String(pass.formId), JSON.stringify(pass));
      },
      dropPublishPass: function (formId) {
        var key = userKey();
        var store = publishPassStore(false);
        if (key.length && store !== null && /^[0-9]{1,20}$/.test(String(formId))) {
          store.remove(key + "|" + String(formId));
        }
      },
      now: function () {
        return Date.now();
      }
    };
  };

  // The server store of the passes of the go, shared with the Convertigo MCP (lib_ConvertigoMCP.publishPasses), made
  // by the first go: in memory only.
  function publishPassStore(create) {
    var storage = sharedStorage();
    if (storage === null || !storage.get) {
      return null;
    }
    var name = projectModule().PUBLISH_PASSES_KEY;
    var store = storage.get(name);
    if ((store === null || typeof store === "undefined" || typeof store.put !== "function") && create) {
      store = new java.util.concurrent.ConcurrentHashMap();
      if (storage.set) {
        storage.set(name, store);
      } else {
        storage.put(name, store);
      }
    }
    return store === null || typeof store === "undefined" || typeof store.put !== "function" ? null : store;
  }
}());
