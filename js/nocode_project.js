/*
 * Tigo No Code in project-manager mode, stage 1 (10/12/2026): the requests a user makes on one application, the
 * decisions Tigo asks, the changes it asks them to validate, and the go before a publication. The Assistant keeps them
 * for that user and that application, outside the application's document:
 * agents/nocode/users/<userKey>/apps/<formId>/project.json. Every co-author has their own file: each one sees their own
 * requests, and no right is added.
 *
 * Only the engine writes the file: when it reads the events of a turn (applyCall, once per call id) and when the user
 * clicks a card (click, through the sequence AgentProjectAction). The journal is a dated reading of the same file. The
 * file never keeps the accounts that gain or lose access: only their numbers. The go card reads the accounts again from
 * the answer of the tool.
 *
 * The MCP half is lib_ConvertigoMCP's four shared No Code tools: nocode-requests-update, nocode-decision-ask,
 * nocode-validation-ask and nocode-publish-ask. nocode-form-publish does the publication itself.
 *
 * Pure functions come first (tests/nocode-project.test.cjs), then the engine side (engine(host)), whose host comes from
 * js/agent_bridge_client.js (C8O.assistantAgentBridge.noCodeProjectHost): the caller checks, the same-site check of the
 * settings writes, and the user's No Code folder.
 */
if (typeof C8O === "undefined") {
  var C8O = {};
}

C8O.nocodeProject = C8O.nocodeProject || {};

(function (api) {
  api.VERSION = 1;
  // C8Oforms application ids are numbers (the viewer accepts nothing else for a draft): checked before any path is built.
  var FORM_ID = /^[0-9]{1,20}$/;
  // made by the MCP: a letter, then base 36 (r7k2p in the contract; 4 to 8 characters accepted)
  var IDS = { request: /^r[0-9a-z]{4,8}$/, decision: /^d[0-9a-z]{4,8}$/, validation: /^v[0-9a-z]{4,8}$/, publish: /^p[0-9a-z]{4,8}$/ };
  var REQUEST_STATUSES = ["not_started", "in_progress", "done", "dropped"];
  var MAX = {
    title: 70, page: 40, note: 100, attachment: 60, question: 140, why: 140, topic: 40, label: 80, detail: 110,
    short: 30, summary: 140, check: 100, note2: 140, ownAnswer: 2000, line: 300
  };
  api.LIMITS = {
    requests: 300,          // beyond, the oldest published requests are only counted (archivedDone)
    publishedDoneKept: 100, // done and online requests kept one by one
    answered: 200,          // answered decisions, validations, publications kept for the journal
    journal: 200,
    applied: 300,           // ids of the calls already applied
    pending: 10,
    fileBytes: 1024 * 1024, // read at most
    writeBytes: 256 * 1024, // written at most: the oldest answered entries go first (fitToSize)
    context: 2000
  };
  // The lock of the go (contract 3.7, the user's decision of 11/12: nothing is published before the click): the click on
  // Publish vN writes in the server store, under PUBLISH_PASSES_KEY, the pass goPass makes, {user, formId, rev, goId,
  // at, accessKey?}, the user being the one of the panel's session (host.writePublishPass), before its message leaves.
  // The MCP consumes it once, for the same user, application and revision, within GO_PASS_TTL_MS. Not now and a new go
  // card take it away (host.dropPublishPass). The list file never keeps it.
  api.PUBLISH_PASSES_KEY = "lib_ConvertigoMCP.publishPasses";
  api.GO_PASS_TTL_MS = 10 * 60 * 1000;

  function str(value) {
    return value == null ? "" : String(value);
  }

  function trim(value) {
    return str(value).replace(/^\s+|\s+$/g, "");
  }

  // One line, no control character, cut at a word with "\u2026" (the same cleaning as the MCP's).
  function line(value, max) {
    var text = trim(str(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " "));
    if (!max || text.length <= max) {
      return text;
    }
    var cut = text.substring(0, max - 1);
    var space = cut.lastIndexOf(" ");
    if (space > max / 2) {
      cut = cut.substring(0, space);
    }
    return trim(cut) + "\u2026";
  }

  function nowIso(now) {
    return new Date(typeof now === "number" ? now : Date.now()).toISOString();
  }

  function asNumber(value) {
    var n = Number(value);
    return isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }

  function isArray(value) {
    return Object.prototype.toString.call(value) === "[object Array]";
  }

  function asObject(value) {
    if (value && typeof value === "object" && !isArray(value)) {
      return value;
    }
    if (typeof value === "string" && trim(value).charAt(0) === "{") {
      try {
        var parsed = JSON.parse(value);
        return parsed && typeof parsed === "object" && !isArray(parsed) ? parsed : null;
      } catch (_notJson) {
        return null;
      }
    }
    return null;
  }

  function asList(value) {
    if (isArray(value)) {
      return value;
    }
    if (typeof value === "string" && trim(value).charAt(0) === "[") {
      try {
        var parsed = JSON.parse(value);
        return isArray(parsed) ? parsed : [];
      } catch (_notJson) {
        return [];
      }
    }
    return [];
  }

  api.validFormId = function (formId) {
    return typeof formId !== "undefined" && formId !== null && FORM_ID.test(str(formId));
  };

  function validId(kind, id) {
    return IDS[kind].test(str(id));
  }
  api.validId = validId;

  function findById(list, id) {
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) {
        return list[i];
      }
    }
    return null;
  }

  api.empty = function (formId, now) {
    return {
      v: api.VERSION, formId: str(formId), updatedAt: nowIso(now), online: null, archivedDone: 0,
      requests: [], decisions: [], validations: [], publishes: [], pending: [], applied: []
    };
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Reading a file: whatever it holds, the project comes back in the current shape. Unknown fields and broken entries
  // are dropped; a file of another application, or of a newer version, gives an empty project (and is not rewritten
  // by read: see engine).

  function cleanRequest(r) {
    if (!r || !validId("request", r.id)) {
      return null;
    }
    var status = REQUEST_STATUSES.indexOf(str(r.status)) >= 0 ? str(r.status) : "not_started";
    var title = line(r.title, MAX.title);
    if (!title.length) {
      return null;
    }
    var out = { id: r.id, title: title, status: status };
    var page = line(r.page, MAX.page);
    if (page.length) { out.page = page; }
    var note = line(r.note, MAX.note);
    if (note.length) { out.note = note; }
    if (validId("request", r.after) && r.after !== r.id) { out.after = r.after; }
    var attachment = asObject(r.attachment);
    if (attachment && line(attachment.name, MAX.attachment).length) {
      out.attachment = { name: line(attachment.name, MAX.attachment) };
      if (trim(attachment.conversationId).length) { out.attachment.conversationId = line(attachment.conversationId, 120); }
    }
    ["conversationId", "createdAt", "updatedAt", "doneAt", "publishedIn"].forEach(function (key) {
      if (trim(r[key]).length) { out[key] = line(r[key], 120); }
    });
    return out;
  }

  function cleanOptions(list) {
    var options = [];
    var recommended = false;
    asList(list).forEach(function (o) {
      o = asObject(o);
      if (!o || options.length >= 4) {
        return;
      }
      var label = line(o.label, MAX.label);
      if (!label.length) {
        return;
      }
      var option = { label: label };
      var detail = line(o.detail, MAX.detail);
      if (detail.length) { option.detail = detail; }
      var shortLabel = line(o.short, MAX.short);
      if (shortLabel.length) { option.short = shortLabel; }
      if ((o.recommended === true || o.recommended === "true") && !recommended) {
        option.recommended = true;
        recommended = true;
      }
      options.push(option);
    });
    // the recommended option first, as the MCP answers it
    options.sort(function (a, b) {
      return (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0);
    });
    return options;
  }

  function cleanDecision(d) {
    if (!d || !validId("decision", d.id)) {
      return null;
    }
    var question = line(d.question, MAX.question);
    var options = cleanOptions(d.options);
    if (!question.length || options.length < 2) {
      return null;
    }
    var state = ["open", "put_off", "decided", "replaced"].indexOf(str(d.state)) >= 0 ? str(d.state) : "open";
    var out = { id: d.id, question: question, options: options, state: state };
    var why = line(d.why, MAX.why);
    if (why.length) { out.why = why; }
    var topic = line(d.topic, MAX.topic);
    if (topic.length) { out.topic = topic; }
    if (validId("request", d.requestId)) { out.requestId = d.requestId; }
    var answer = asObject(d.answer);
    if (answer) {
      var option = asNumber(answer.option);
      out.answer = option >= 1 && option <= options.length
        ? { option: option, label: options[option - 1].label, short: options[option - 1].short || "" }
        : { own: true, text: line(answer.text, MAX.ownAnswer) };
    }
    var changes = [];
    asList(d.changes).forEach(function (c) {
      c = asObject(c);
      if (c && trim(c.at).length) {
        changes.push({ from: line(c.from, MAX.label), to: line(c.to, MAX.label), at: line(c.at, 40) });
      }
    });
    if (changes.length) { out.changes = changes.slice(-20); }
    ["runId", "conversationId", "askedAt", "answeredAt", "decidedAt"].forEach(function (key) {
      if (trim(d[key]).length) { out[key] = line(d[key], 120); }
    });
    return out;
  }

  function cleanValidation(v) {
    if (!v || !validId("validation", v.id) || !validId("request", v.requestId)) {
      return null;
    }
    var state = ["open", "validated", "retouch", "replaced"].indexOf(str(v.state)) >= 0 ? str(v.state) : "open";
    var out = { id: v.id, requestId: v.requestId, state: state };
    var page = asObject(v.page);
    if (page && line(page.name, MAX.page).length) {
      out.page = { name: line(page.name, MAX.page) };
      if (/^[A-Za-z0-9_-]{1,80}$/.test(str(page.techName))) { out.page.techName = str(page.techName); }
    }
    var title = line(v.title, MAX.title);
    if (title.length) { out.title = title; }
    var summary = line(v.summary, MAX.summary);
    if (summary.length) { out.summary = summary; }
    if (trim(v.beforeVersion).length) { out.beforeVersion = line(v.beforeVersion, 20); }
    else if (v.neverPublished === true || v.neverPublished === "true") { out.neverPublished = true; }
    ["runId", "conversationId", "askedAt", "answeredAt"].forEach(function (key) {
      if (trim(v[key]).length) { out[key] = line(v[key], 120); }
    });
    return out;
  }

  function cleanAccess(a) {
    a = asObject(a);
    if (!a) {
      return null;
    }
    var status = str(a.status) === "computed" ? "computed" : "unavailable";
    var out = { status: status };
    if (status === "unavailable") {
      out.reason = ["unsupported", "unauthorized", "preview_failed"].indexOf(str(a.reason)) >= 0 ? str(a.reason) : "preview_failed";
      // true only: false proves nothing and is never shown
      if (a.settingsChanged === true || a.settingsChanged === "true") { out.settingsChanged = true; }
      return out;
    }
    if (/^[A-Za-z0-9._:-]{1,128}$/.test(str(a.key))) { out.key = str(a.key); }
    // numbers only: the accounts themselves are never kept (they stay in the answer of the tool, in the turn)
    out.losingCount = asNumber(a.losingCount != null ? a.losingCount : asList(a.losing).length);
    out.gainingCount = asNumber(a.gainingCount != null ? a.gainingCount : asList(a.gaining).length);
    var reach = asObject(a.reach);
    if (reach) {
      out.reach = { users: asNumber(reach.users), groups: asNumber(reach.groups), anyone: reach.anyone === true || reach.anyone === "true" };
    }
    if (a.firstPublication === true || a.firstPublication === "true") { out.firstPublication = true; }
    return out;
  }

  // Why a publication after a go did not leave: {code, reason}. code is the MCP's (go_required, access_moved,
  // conflict, ...); reason, for go_required, says which: no_pass (no go at all), draft_changed, expired.
  var GO_REASONS = ["no_pass", "draft_changed", "expired"];
  function cleanRefusal(r) {
    r = asObject(r);
    var code = r ? line(r.code, 40).replace(/[^a-z0-9_]/gi, "") : "";
    if (!code.length) {
      return null;
    }
    var out = { code: code };
    if (code === "go_required") {
      out.reason = GO_REASONS.indexOf(str(r.reason)) >= 0 ? str(r.reason) : "no_pass";
    } else if (code === "conflict") {
      out.reason = "draft_changed";
    }
    return out;
  }
  api.cleanRefusal = cleanRefusal;

  // A publication answered without publishing (published false, status refused or error, with its error), after a go
  // or in its place: the refusal, else null. A publication still running is not one.
  function publishRefusal(answer) {
    if (!answer || str(answer.status) === "ok" || str(answer.status) === "running" || answer.published === true) {
      return null;
    }
    var error = asObject(answer.error);
    // other_revision: the agent published another revision than the click's while the draft did not move; the pass
    // still holds (the MCP keeps it and gives the revision to publish), so the go given stands
    if (!error || (str(error.code) === "go_required" && str(error.reason) === "other_revision")) {
      return null;
    }
    return cleanRefusal({ code: error.code || "failed", reason: error.reason });
  }
  api.publishRefusal = publishRefusal;

  function cleanPublish(p) {
    if (!p || !validId("publish", p.id)) {
      return null;
    }
    var state = ["asked", "go", "not_now", "published", "replaced", "refused"].indexOf(str(p.state)) >= 0 ? str(p.state) : "asked";
    var out = { id: p.id, state: state };
    // refused: the go was given and nothing left (refusal); a card the MCP posted with its refusal says why (notice)
    ["refusal", "notice"].forEach(function (key) {
      var r = cleanRefusal(p[key]);
      if (r) { out[key] = r; }
    });
    if (trim(p.rev).length) { out.rev = line(p.rev, 80); }
    if (trim(p.version).length) { out.version = line(p.version, 20); }
    var current = asObject(p.current);
    if (current && trim(current.version).length) {
      out.current = { version: line(current.version, 20), access: str(current.access) === "anonymous" ? "anonymous" : "authenticated" };
    }
    var access = cleanAccess(p.access);
    if (access) { out.access = access; }
    var validation = asObject(p.validation);
    if (validation) { out.validation = { errorCount: asNumber(validation.errorCount), warningCount: asNumber(validation.warningCount) }; }
    var checks = asList(p.checks).map(function (c) { return line(c, MAX.check); }).filter(function (c) { return c.length; }).slice(0, 3);
    if (checks.length) { out.checks = checks; }
    var note = line(p.note, MAX.note2);
    if (note.length) { out.note = note; }
    var sharing = asObject(p.sharing);
    if (sharing) { out.sharing = { losingCount: asNumber(sharing.losingCount), gainingCount: asNumber(sharing.gainingCount) }; }
    ["publishedVersion", "runId", "conversationId", "askedAt", "answeredAt", "publishedAt", "refusedAt"].forEach(function (key) {
      if (trim(p[key]).length) { out[key] = line(p[key], 120); }
    });
    return out;
  }

  api.normalize = function (raw, formId, now) {
    var project = api.empty(formId, now);
    var source = asObject(raw);
    if (!source || Number(source.v) !== api.VERSION || str(source.formId) !== str(formId)) {
      return project;
    }
    project.updatedAt = trim(source.updatedAt).length ? line(source.updatedAt, 40) : project.updatedAt;
    var online = asObject(source.online);
    if (online && trim(online.version).length) {
      project.online = { version: line(online.version, 20) };
      if (trim(online.at).length) { project.online.at = line(online.at, 40); }
    }
    project.archivedDone = asNumber(source.archivedDone);
    if (validId("request", source.creation) || CREATION_MARKS.indexOf(str(source.creation)) >= 0) {
      project.creation = str(source.creation);
    }
    var seen = {};
    var keep = function (clean, list) {
      return function (entry) {
        var c = clean(entry);
        if (c && !seen[c.id]) {
          seen[c.id] = true;
          list.push(c);
        }
      };
    };
    asList(source.requests).forEach(keep(cleanRequest, project.requests));
    asList(source.decisions).forEach(keep(cleanDecision, project.decisions));
    asList(source.validations).forEach(keep(cleanValidation, project.validations));
    asList(source.publishes).forEach(keep(cleanPublish, project.publishes));
    asList(source.pending).forEach(function (p) {
      p = asObject(p);
      if (p && line(p.line, MAX.line).length) {
        var entry = { card: line(p.card, 20), line: line(p.line, MAX.line), at: line(p.at, 40) };
        var message = line(p.message, MAX.ownAnswer);
        if (message.length) { entry.message = message; }
        project.pending.push(entry);
      }
    });
    project.pending = project.pending.slice(-api.LIMITS.pending);
    project.applied = asList(source.applied).map(function (a) { return line(a, 160); }).filter(function (a) { return a.length; })
      .slice(-api.LIMITS.applied);
    return project;
  };

  // The bounds of a file: the oldest answered entries go first, open ones always stay.
  function trimProject(project) {
    // in their order: the oldest answered entries beyond the limit are dropped
    var answered = function (list, openStates) {
      var done = list.filter(function (e) { return openStates.indexOf(e.state) < 0; });
      var excess = done.length - api.LIMITS.answered;
      if (excess <= 0) {
        return list;
      }
      var dropped = done.slice(0, excess);
      return list.filter(function (e) { return dropped.indexOf(e) < 0; });
    };
    project.decisions = answered(project.decisions, ["open", "put_off"]);
    project.validations = answered(project.validations, ["open"]);
    project.publishes = answered(project.publishes, ["asked", "go"]);
    var online = project.requests.filter(function (r) { return r.status === "done" && r.publishedIn; });
    var excess = online.length - api.LIMITS.publishedDoneKept;
    if (project.requests.length > api.LIMITS.requests && excess <= 0) {
      excess = project.requests.length - api.LIMITS.requests;
    }
    if (excess > 0) {
      var dropped = {};
      online.slice(0, excess).forEach(function (r) { dropped[r.id] = true; });
      project.requests = project.requests.filter(function (r) { return !dropped[r.id]; });
      project.archivedDone += Object.keys(dropped).length;
    }
    project.pending = project.pending.slice(-api.LIMITS.pending);
    project.applied = project.applied.slice(-api.LIMITS.applied);
    return project;
  }

  // The size of a written file (UTF-8 bytes of its compact JSON) stays under maxBytes: the oldest answered decision,
  // validation or publication goes first, then the oldest request already online (counted in archivedDone). Open cards
  // and requests not yet online always stay.
  function utf8Length(text) {
    var n = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      n += c < 0x80 ? 1 : c < 0x800 ? 2 : (c >= 0xd800 && c <= 0xdbff) ? (i++, 4) : 3;
    }
    return n;
  }
  api.sizeOf = function (project) {
    return utf8Length(JSON.stringify(project));
  };

  api.fitToSize = function (project, maxBytes) {
    var max = maxBytes || api.LIMITS.writeBytes;
    var answeredStates = { decisions: ["open", "put_off"], validations: ["open"], publishes: ["asked", "go"] };
    var guard = 0;
    while (api.sizeOf(project) > max && guard++ < 2000) {
      var oldest = null;
      ["decisions", "validations", "publishes"].forEach(function (key) {
        for (var i = 0; i < project[key].length; i++) {
          var e = project[key][i];
          if (answeredStates[key].indexOf(e.state) < 0) {
            var at = str(e.answeredAt || e.publishedAt || e.askedAt);
            if (!oldest || at < oldest.at) { oldest = { key: key, index: i, at: at }; }
            break;
          }
        }
      });
      if (oldest) {
        project[oldest.key].splice(oldest.index, 1);
        continue;
      }
      var online = -1;
      for (var r = 0; r < project.requests.length; r++) {
        if (project.requests[r].status === "done" && project.requests[r].publishedIn) { online = r; break; }
      }
      if (online < 0) {
        break;
      }
      project.requests.splice(online, 1);
      project.archivedDone++;
    }
    return project;
  };

  // ---------------------------------------------------------------------------------------------------------------
  // The calls of a turn. call: {tool, callId, runId, conversationId, answer} where answer is what the MCP answered
  // (the cleaned result, an object or its JSON text). A call already applied, a failed call or a tool of another kind
  // changes nothing.

  var TOOLS = {
    nocode_requests_update: "requests",
    nocode_decision_ask: "decision",
    nocode_validation_ask: "validation",
    nocode_publish_ask: "publish",
    nocode_form_publish: "published"
  };

  // as each runtime names a tool: mcp_Convertigo.nocode-requests-update, Convertigo_nocode-decision-ask,
  // mcp__convertigo__nocode-publish-ask...
  api.toolKind = function (name) {
    var key = trim(name).toLowerCase().replace(/[^a-z0-9]+/g, "_");
    for (var tool in TOOLS) {
      if (Object.prototype.hasOwnProperty.call(TOOLS, tool) && (key === tool || key.slice(-(tool.length + 1)) === "_" + tool)) {
        return TOOLS[tool];
      }
    }
    return "";
  };

  function markApplied(project, callId) {
    project.applied.push(callId);
  }

  function upsertRequests(project, answer, call, at) {
    var changed = 0;
    asList(answer.requests).forEach(function (raw) {
      raw = asObject(raw);
      if (!raw || !validId("request", raw.id)) {
        return;
      }
      var existing = findById(project.requests, raw.id);
      var cleaned = cleanRequest({
        id: raw.id, title: raw.title != null ? raw.title : existing && existing.title,
        status: raw.status != null ? raw.status : existing && existing.status,
        page: raw.page != null ? raw.page : existing && existing.page,
        note: raw.note != null ? raw.note : existing && existing.note,
        after: raw.after != null ? raw.after : existing && existing.after,
        attachment: raw.attachment != null ? { name: raw.attachment, conversationId: call.conversationId }
          : existing && existing.attachment
      });
      if (!cleaned) {
        return;
      }
      if (existing) {
        cleaned.createdAt = existing.createdAt;
        cleaned.conversationId = existing.conversationId;
        cleaned.doneAt = existing.doneAt;
        cleaned.publishedIn = existing.publishedIn;
        project.requests[project.requests.indexOf(existing)] = cleaned;
      } else {
        // a list holds 300 requests at most: a new one beyond is not kept (the agent still has it in its turn)
        if (project.requests.length >= api.LIMITS.requests) {
          return;
        }
        cleaned.createdAt = at;
        if (trim(call.conversationId).length) { cleaned.conversationId = line(call.conversationId, 120); }
        project.requests.push(cleaned);
      }
      cleaned.updatedAt = at;
      if (cleaned.status === "done" && !cleaned.doneAt) {
        cleaned.doneAt = at;
      } else if (cleaned.status !== "done") {
        delete cleaned.doneAt;
        delete cleaned.publishedIn;
      }
      changed++;
    });
    return changed;
  }

  // An open card of the same run is replaced: the panel keeps the last one (one decision per turn).
  function replaceOpen(list, runId, openStates, sameTarget) {
    list.forEach(function (e) {
      if (openStates.indexOf(e.state) >= 0 && ((trim(runId).length && e.runId === runId) || (sameTarget && sameTarget(e)))) {
        e.state = "replaced";
      }
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The request that created the application (test-nocode 12/12: the list began with the second request). The agent
  // notes the requests of the open application, and none is open while it is being made: a turn that creates it starts
  // on the list of applications (its calls wait for the application, see the Bridge client), and Flash creates it with
  // no agent turn. So the panel notes that request itself, once per application, in the user's words, done.
  // project.creation says it was settled: the id of that request, "agent" (the agent noted the requests of the
  // creation), or "none" (looked for in the history of an application made before 12/12, and not found).
  var CREATION_MARKS = ["agent", "none"];
  api.CREATION_MARKS = CREATION_MARKS.slice(0);

  // a request id of the MCP's shape (r and five base-36 characters), made from the text and free in the list
  function newRequestId(project, seed) {
    var text = str(seed);
    for (var attempt = 0; attempt < 50; attempt++) {
      var hash = 5381 + attempt * 7919;
      for (var i = 0; i < text.length; i++) {
        hash = ((hash * 33) ^ text.charCodeAt(i)) % 60466176; // 36^5
      }
      var id = "r" + ("00000" + Math.abs(hash).toString(36)).slice(-5);
      if (!findById(project.requests, id)) {
        return id;
      }
    }
    return "";
  }

  // input: {text, conversationId, at (ISO or ms), publishedIn}. The request goes first: it came first.
  api.noteCreation = function (project, input, now) {
    input = input || {};
    if (project.creation) {
      return { added: false, reason: "settled" };
    }
    var title = line(input.text, MAX.title);
    if (!title.length) {
      return { added: false, reason: "no_text" };
    }
    var id = newRequestId(project, project.formId + "|" + str(input.conversationId) + "|" + title);
    if (!id.length) {
      return { added: false, reason: "no_id" };
    }
    var at = typeof input.at === "number" && isFinite(input.at) ? nowIso(input.at)
      : (trim(input.at).length && isFinite(Date.parse(str(input.at))) ? line(input.at, 40) : nowIso(now));
    var request = { id: id, title: title, status: "done", createdAt: at, updatedAt: at, doneAt: at };
    if (trim(input.conversationId).length) { request.conversationId = line(input.conversationId, 120); }
    if (trim(input.publishedIn).length) { request.publishedIn = line(input.publishedIn, 20); }
    if (project.requests.length >= api.LIMITS.requests) {
      return { added: false, reason: "full" };
    }
    project.requests.unshift(request);
    project.creation = id;
    project.updatedAt = nowIso(now);
    return { added: true, id: id };
  };

  // the first version that went online, as the list knows it ("" when it knows none): the version of the oldest request
  // online, else the version online
  api.firstPublished = function (project) {
    var first = "";
    project.requests.forEach(function (r) {
      if (r.publishedIn && r.publishedIn !== "?" && (!first.length || Number(r.publishedIn) < Number(first))) {
        first = r.publishedIn;
      }
    });
    return first.length ? first : (project.online && project.online.version ? str(project.online.version) : "");
  };

  // the creation settled without a request of the panel: "agent" or "none"
  api.settleCreation = function (project, mark) {
    if (project.creation || CREATION_MARKS.indexOf(str(mark)) < 0) {
      return false;
    }
    project.creation = str(mark);
    return true;
  };

  api.applyCall = function (project, call, now) {
    var at = nowIso(now);
    var kind = api.toolKind(call && call.tool);
    var callId = line(call && call.callId, 160);
    if (!kind || !callId.length) {
      return { applied: false, reason: "not_a_project_tool" };
    }
    if (project.applied.indexOf(callId) >= 0) {
      return { applied: false, reason: "already_applied" };
    }
    var answer = asObject(call.answer);
    markApplied(project, callId);
    var refusal = kind === "published" ? publishRefusal(answer) : null;
    if (!answer || (str(answer.status) !== "ok" && !refusal)) {
      trimProject(project);
      return { applied: false, reason: "failed_call" };
    }
    var runId = line(call.runId, 120);
    var conversationId = line(call.conversationId, 120);
    if (kind === "requests") {
      upsertRequests(project, answer, call, at);
    } else if (kind === "decision") {
      var decision = cleanDecision({
        id: answer.id, question: answer.question, why: answer.why, topic: answer.topic, requestId: answer.requestId,
        options: answer.options, state: "open", runId: runId, conversationId: conversationId, askedAt: at
      });
      if (!decision || findById(project.decisions, decision.id)) {
        trimProject(project);
        return { applied: false, reason: "invalid_answer" };
      }
      replaceOpen(project.decisions, runId, ["open"]);
      project.decisions.push(decision);
    } else if (kind === "validation") {
      var page = asObject(answer.page) || {};
      var before = asObject(answer.before);
      var validation = cleanValidation({
        id: answer.id, requestId: answer.requestId, title: answer.title, summary: answer.summary,
        page: { name: page.name, techName: page.pageTechName || page.techName },
        beforeVersion: before ? before.version : "", neverPublished: !before && answer.neverPublished === true,
        state: "open", runId: runId, conversationId: conversationId, askedAt: at
      });
      if (!validation || findById(project.validations, validation.id)) {
        trimProject(project);
        return { applied: false, reason: "invalid_answer" };
      }
      replaceOpen(project.validations, runId, ["open"], function (e) { return e.requestId === validation.requestId; });
      project.validations.push(validation);
      var request = findById(project.requests, validation.requestId);
      if (request && request.status === "not_started") {
        request.status = "in_progress";
        request.updatedAt = at;
      }
    } else if (kind === "publish") {
      var publish = cleanPublish({
        id: answer.id, rev: answer.rev, version: answer.version, current: answer.current, access: answer.access,
        validation: answer.validation, checks: answer.checks, note: answer.note, state: "asked",
        runId: runId, conversationId: conversationId, askedAt: at
      });
      if (!publish || findById(project.publishes, publish.id)) {
        trimProject(project);
        return { applied: false, reason: "invalid_answer" };
      }
      // one go at a time: an earlier card still open is replaced
      replaceOpen(project.publishes, "", ["asked", "go"], function () { return true; });
      project.publishes.push(publish);
      if (publish.current) {
        project.online = { version: publish.current.version, at: project.online && project.online.version === publish.current.version ? project.online.at : undefined };
        if (!project.online.at) { delete project.online.at; }
      }
    } else if (kind === "published" && refusal) {
      // Nothing left: the go given becomes "nothing left" with the reason, never a card left at "Go given"; the up to
      // date card the MCP answers with its refusal (the answer of nocode-publish-ask) is posted at once, with the reason.
      for (var g = project.publishes.length - 1; g >= 0; g--) {
        if (project.publishes[g].state === "go") {
          project.publishes[g].state = "refused";
          project.publishes[g].refusal = refusal;
          project.publishes[g].refusedAt = at;
          break;
        }
      }
      var card = asObject(answer.card);
      var fresh = card && str(card.status) === "ok" ? cleanPublish({
        id: card.id, rev: card.rev, version: card.version, current: card.current, access: card.access,
        validation: card.validation, checks: card.checks, note: card.note, state: "asked", notice: refusal,
        runId: runId, conversationId: conversationId, askedAt: at
      }) : null;
      if (fresh && !findById(project.publishes, fresh.id)) {
        replaceOpen(project.publishes, "", ["asked", "go"], function () { return true; });
        project.publishes.push(fresh);
      }
      project.updatedAt = at;
      trimProject(project);
      return { applied: true, kind: kind, refused: refusal.code, card: fresh ? fresh.id : "" };
    } else if (kind === "published") {
      if (answer.published === false) {
        trimProject(project);
        return { applied: false, reason: "not_published" };
      }
      var version = line(answer.version, 20);
      var latest = null;
      for (var i = project.publishes.length - 1; i >= 0; i--) {
        if (project.publishes[i].state === "go" || project.publishes[i].state === "asked") {
          latest = project.publishes[i];
          break;
        }
      }
      if (latest) {
        latest.state = "published";
        latest.publishedAt = at;
        if (version.length) { latest.publishedVersion = version; }
        var sharing = asObject(answer.sharing);
        if (sharing) {
          latest.sharing = { losingCount: asList(sharing.losing).length, gainingCount: asList(sharing.gaining).length };
        }
      }
      var publishedAs = version.length ? version : latest && latest.version ? latest.version : "";
      if (publishedAs.length) {
        project.online = { version: publishedAs, at: at };
      }
      project.requests.forEach(function (r) {
        if (r.status === "done" && !r.publishedIn) {
          r.publishedIn = publishedAs || "?";
        }
      });
    }
    project.updatedAt = at;
    trimProject(project);
    return { applied: true, kind: kind };
  };

  // ---------------------------------------------------------------------------------------------------------------
  // The user's clicks. Each one answers {ok, message, line, error}: message is what the panel sends as the user's
  // message ("" for none), line the context line of that message (or kept for the next turn in pending).

  function refused(code, message) {
    return { ok: false, error: { code: code, message: code + ": " + message } };
  }

  function quote(text) {
    return "\"" + str(text).replace(/"/g, "'") + "\"";
  }

  function requestOf(project, id) {
    return id ? findById(project.requests, id) : null;
  }

  // the record of the lock of the go (contract 3.7): what the user saw when clicking, for the MCP to check
  function goPass(publish, formId, user, now) {
    var record = { user: str(user), formId: str(formId), rev: str(publish && publish.rev), goId: str(publish && publish.id),
      at: typeof now === "number" ? now : Date.now() };
    if (publish && publish.access && publish.access.status === "computed" && publish.access.key) {
      record.accessKey = publish.access.key;
    }
    return record;
  }
  api.goPass = goPass;

  // The line of a click waits in the list, with the id of its card and the message it sends, until a send carrying it
  // is accepted (confirmDelivered): a send that fails leaves it for the next one, and a card has one line at most, so
  // it never goes twice. Put off and not now leave theirs the same way, without a message.
  function keepLine(project, card, text, message, at) {
    project.pending = project.pending.filter(function (p) { return p.card !== card; });
    var entry = { card: card, line: text, at: at };
    if (message) { entry.message = message; }
    project.pending.push(entry);
  }

  api.click = function (project, input, now) {
    var answer = clickAnswer(project, input, now);
    if (answer.ok && answer.card) {
      if (answer.line) {
        keepLine(project, answer.card, answer.line, answer.message, nowIso(now));
      }
      trimProject(project);
      if (!answer.message) {
        // put off, not now: no message carries the line now, it waits for the next one
        answer.line = "";
      }
    }
    delete answer.card;
    return answer;
  };

  // The values of a sequence arrive in Rhino as Java strings (objects): every field of a click or a read becomes a
  // JavaScript string before it is compared (an id compared as an object never matched: unknown_card, bench 11/12).
  var INPUT_FIELDS = ["formId", "action", "decisionId", "validationId", "publishId", "option", "text"];
  function plainInput(value) {
    var source = asObject(value) || {};
    var out = {};
    INPUT_FIELDS.forEach(function (key) {
      if (source[key] != null) { out[key] = str(source[key]); }
    });
    return out;
  }
  api.plainInput = plainInput;

  function clickAnswer(project, input, now) {
    var at = nowIso(now);
    input = plainInput(input);
    var action = str(input.action);
    var text = line(input.text, MAX.ownAnswer);
    if (["decide", "decide_own", "put_off", "change"].indexOf(action) >= 0) {
      var d = validId("decision", input.decisionId) ? findById(project.decisions, input.decisionId) : null;
      if (!d) {
        return refused("unknown_card", "This decision is not in the list of this application.");
      }
      if (action === "change" ? d.state !== "decided" : (d.state !== "open" && d.state !== "put_off")) {
        return refused("stale_card", "This decision was already answered or replaced.");
      }
      if (action === "put_off") {
        d.state = "put_off";
        d.answeredAt = at;
        project.updatedAt = at;
        return { ok: true, message: "", card: d.id, line: "Decision " + d.id + " put off by the user: do not ask it again unless the user brings it back." };
      }
      if (action === "decide_own") {
        if (!text.length) {
          return refused("empty_answer", "Write the answer before sending it.");
        }
        d.state = "decided";
        d.answer = { own: true, text: text };
        d.answeredAt = at;
        d.decidedAt = d.decidedAt || at;
        project.updatedAt = at;
        trimProject(project);
        return { ok: true, card: d.id, message: text, line: "This message answers decision " + d.id + " in the user's own words." };
      }
      var option = asNumber(input.option);
      if (option < 1 || option > d.options.length) {
        return refused("unknown_option", "Choose one of the options of the card.");
      }
      var chosen = d.options[option - 1];
      var previous = d.answer ? (d.answer.own ? d.answer.text : d.answer.label) : "";
      d.answer = { option: option, label: chosen.label, short: chosen.short || "" };
      d.state = "decided";
      d.answeredAt = at;
      d.decidedAt = d.decidedAt || at;
      project.updatedAt = at;
      if (action === "change") {
        d.changes = (d.changes || []).concat([{ from: line(previous, MAX.label), to: chosen.label, at: at }]).slice(-20);
        trimProject(project);
        return { ok: true, card: d.id, message: chosen.label,
          line: "This message changes decision " + d.id + ": from " + quote(previous) + " to " + quote(chosen.label) + "." };
      }
      trimProject(project);
      return { ok: true, card: d.id, message: chosen.label,
        line: "This message answers decision " + d.id + ": option " + option + " " + quote(chosen.label) + (chosen.recommended ? " (recommended)." : ".") };
    }
    if (action === "validate" || action === "retouch") {
      var v = validId("validation", input.validationId) ? findById(project.validations, input.validationId) : null;
      if (!v) {
        return refused("unknown_card", "This change is not in the list of this application.");
      }
      if (v.state !== "open") {
        return refused("stale_card", "This change was already validated, sent back or replaced.");
      }
      var request = requestOf(project, v.requestId);
      if (action === "retouch") {
        if (!text.length) {
          return refused("empty_answer", "Say what to change before sending it.");
        }
        v.state = "retouch";
        v.answeredAt = at;
        if (request) { request.status = "in_progress"; request.updatedAt = at; delete request.doneAt; }
        project.updatedAt = at;
        trimProject(project);
        return { ok: true, card: v.id, message: text, line: "This message asks a retouch for " + v.id + " (request " + v.requestId + ")." };
      }
      v.state = "validated";
      v.answeredAt = at;
      if (request) { request.status = "done"; request.updatedAt = at; request.doneAt = request.doneAt || at; }
      project.updatedAt = at;
      trimProject(project);
      return { ok: true, card: v.id, message: text, line: "This message validates " + v.id + " (request " + v.requestId + "): it is done." };
    }
    if (action === "go" || action === "not_now") {
      var p = validId("publish", input.publishId) ? findById(project.publishes, input.publishId) : null;
      if (!p) {
        return refused("unknown_card", "This publication is not in the list of this application.");
      }
      if (p.state !== "asked") {
        return refused("stale_card", "This publication was already answered or replaced.");
      }
      p.answeredAt = at;
      project.updatedAt = at;
      if (action === "not_now") {
        p.state = "not_now";
        return { ok: true, message: "", card: p.id, line: "The user said \"not now\" to " + p.id + ": do not publish." };
      }
      p.state = "go";
      var key = p.access && p.access.status === "computed" && p.access.key ? ", accessKey " + p.access.key : "";
      trimProject(project);
      return { ok: true, card: p.id, message: text,
        line: "This message gives the go " + p.id + ": publish revision " + (p.rev || "?") + " of application " + project.formId + " now (nocode-form-publish confirm:true" + key + ")." };
    }
    return refused("unknown_action", "Unknown action.");
  }

  // The lines waiting for the next send, and the cards they answer: read by each build of a send, never removed there.
  api.pendingLines = function (project) {
    return { lines: project.pending.map(function (p) { return p.line; }), cards: project.pending.map(function (p) { return p.card; }) };
  };

  // A send carrying these cards was accepted by the Bridge: their lines leave the list (a newer line of the same card,
  // written meanwhile, stays only if it differs).
  api.confirmDelivered = function (project, cards, lines) {
    var sent = {};
    (cards || []).forEach(function (card, i) { sent[str(card)] = lines ? str(lines[i]) : null; });
    var before = project.pending.length;
    project.pending = project.pending.filter(function (p) {
      return !Object.prototype.hasOwnProperty.call(sent, p.card) || (sent[p.card] !== null && sent[p.card] !== p.line);
    });
    return before - project.pending.length;
  };

  // ---------------------------------------------------------------------------------------------------------------
  // What the panel shows: the list grouped as on the S1 boards, the open cards, the publication, the journal.

  function openDecisionOf(project, requestId) {
    for (var i = project.decisions.length - 1; i >= 0; i--) {
      var d = project.decisions[i];
      if (d.requestId === requestId && (d.state === "open" || d.state === "put_off")) {
        return d;
      }
    }
    return null;
  }

  function openValidationOf(project, requestId) {
    for (var i = project.validations.length - 1; i >= 0; i--) {
      if (project.validations[i].requestId === requestId && project.validations[i].state === "open") {
        return project.validations[i];
      }
    }
    return null;
  }

  api.requestStatus = function (project, r) {
    if (r.status === "dropped") {
      return "dropped";
    }
    if (openDecisionOf(project, r.id)) {
      return "to_decide";
    }
    if (openValidationOf(project, r.id)) {
      return "to_validate";
    }
    return r.status;
  };

  api.view = function (project, options) {
    options = options || {};
    var groups = { waiting: [], inProgress: [], notStarted: [], done: [] };
    var onlineCount = 0;
    project.requests.forEach(function (r) {
      var status = api.requestStatus(project, r);
      if (status === "dropped") {
        return;
      }
      if (status === "done" && r.publishedIn) {
        onlineCount++;
        return;
      }
      var item = { id: r.id, title: r.title, status: status };
      if (r.page) { item.page = r.page; }
      if (r.note) { item.note = r.note; }
      if (r.after) {
        item.after = r.after;
        var after = findById(project.requests, r.after);
        if (after) { item.afterTitle = after.title; }
      }
      if (r.attachment) {
        item.attachment = { name: r.attachment.name };
        if (options.attachmentAvailable) {
          item.attachment.available = options.attachmentAvailable(r.attachment) === true;
        }
      }
      var d = status === "to_decide" ? openDecisionOf(project, r.id) : null;
      if (d) { item.decisionId = d.id; item.question = d.question; if (d.state === "put_off") { item.putOff = true; } }
      var v = status === "to_validate" ? openValidationOf(project, r.id) : null;
      if (v) { item.validationId = v.id; }
      (status === "to_decide" || status === "to_validate" ? groups.waiting
        : status === "in_progress" ? groups.inProgress
        : status === "done" ? groups.done : groups.notStarted).push(item);
    });
    var open = {
      decisions: project.decisions.filter(function (d) { return d.state === "open" || d.state === "put_off"; }),
      validations: project.validations.filter(function (v) { return v.state === "open"; }),
      publish: null
    };
    for (var i = project.publishes.length - 1; i >= 0; i--) {
      if (project.publishes[i].state === "asked") {
        open.publish = project.publishes[i];
        break;
      }
    }
    // decisions on no request wait too
    open.decisions.forEach(function (d) {
      if (!d.requestId || !findById(project.requests, d.requestId)) {
        groups.waiting.push({ id: d.id, title: d.topic || d.question, status: "to_decide", decisionId: d.id, question: d.question,
          putOff: d.state === "put_off" ? true : undefined });
      }
    });
    // the decisions answered last, with their options, for Changer
    var decided = project.decisions.filter(function (d) { return d.state === "decided"; }).slice(-10);
    // the cards answered, each folded in one line under the answer of the turn that asked it (runId): Decided, put off,
    // Validated, Changes asked, Go given, Published, not now; redrawn from the list, so they survive a reload
    var folded = [];
    project.decisions.forEach(function (d) {
      if (d.runId && (d.state === "decided" || d.state === "put_off")) {
        folded.push({ kind: d.state === "decided" ? "decided" : "put_off", id: d.id, runId: d.runId, at: d.answeredAt || d.askedAt,
          title: d.topic || d.question,
          answer: d.state === "decided" && d.answer ? (d.answer.own ? d.answer.text : (d.answer.short || d.answer.label)) : "" });
      }
    });
    project.validations.forEach(function (v) {
      if (v.runId && (v.state === "validated" || v.state === "retouch")) {
        var request = findById(project.requests, v.requestId);
        folded.push({ kind: v.state, id: v.id, runId: v.runId, at: v.answeredAt || v.askedAt, title: v.title || (request ? request.title : "") });
      }
    });
    project.publishes.forEach(function (p, index) {
      if (p.runId && (p.state === "go" || p.state === "published" || p.state === "not_now")) {
        folded.push({ kind: p.state, id: p.id, runId: p.runId, at: p.publishedAt || p.answeredAt || p.askedAt,
          version: p.state === "published" ? (p.publishedVersion || p.version || "") : (p.version || "") });
      } else if (p.runId && p.state === "refused") {
        // the go given, then nothing left: why, unless a newer card (which says it) is open
        var newer = project.publishes.slice(index + 1).some(function (n) { return n.state === "asked"; });
        folded.push({ kind: "refused", id: p.id, runId: p.runId, at: p.refusedAt || p.answeredAt || p.askedAt,
          version: p.version || "", refusal: p.refusal, newer: newer });
      }
    });
    folded = folded.slice(-40);
    // the answers of cards whose message did not reach the agent yet (a send that failed): the panel says so and sends
    // them again
    var undelivered = project.pending.filter(function (p) { return !!p.message; }).map(function (p) {
      return { card: p.card, message: p.message, at: p.at };
    });
    return {
      formId: project.formId,
      updatedAt: project.updatedAt,
      decided: decided,
      undelivered: undelivered,
      folded: folded,
      counts: {
        waiting: groups.waiting.length + (open.publish ? 1 : 0),
        inProgress: groups.inProgress.length,
        notStarted: groups.notStarted.length,
        done: groups.done.length,
        online: onlineCount + project.archivedDone
      },
      groups: groups,
      online: project.online,
      open: open,
      journal: api.journal(project),
      empty: project.requests.length === 0 && project.decisions.length === 0 && project.publishes.length === 0
    };
  };

  // Newest first. A decision gives its first answer then each change; the newest entry of a decision is "current" (the
  // panel offers Changer there).
  api.journal = function (project) {
    var entries = [];
    var titleOf = function (requestId) {
      var r = requestId ? findById(project.requests, requestId) : null;
      return r ? r.title : "";
    };
    project.decisions.forEach(function (d) {
      if (d.state === "decided" && d.answer) {
        var history = d.changes || [];
        var label = function (text) {
          for (var i = 0; i < d.options.length; i++) {
            if (d.options[i].label === text) { return d.options[i]; }
          }
          return null;
        };
        var first = history.length ? history[0].from : (d.answer.own ? d.answer.text : d.answer.label);
        var push = function (kind, at, answer, extra) {
          var option = label(answer);
          var entry = { kind: kind, at: at, id: d.id, question: d.question, topic: d.topic || "", answer: (option && option.short) || answer,
            recommended: !!(option && option.recommended), request: titleOf(d.requestId) };
          for (var key in extra) { if (Object.prototype.hasOwnProperty.call(extra, key)) { entry[key] = extra[key]; } }
          entries.push(entry);
        };
        push("decided", d.decidedAt || d.answeredAt, first, { own: !history.length && d.answer.own === true, current: !history.length });
        history.forEach(function (c, i) {
          push("changed", c.at, c.to, { from: c.from, current: i === history.length - 1 });
        });
      } else if (d.state === "put_off") {
        entries.push({ kind: "put_off", at: d.answeredAt, id: d.id, question: d.question, topic: d.topic || "", request: titleOf(d.requestId) });
      }
    });
    project.validations.forEach(function (v) {
      if (v.state === "validated" || v.state === "retouch") {
        entries.push({ kind: v.state, at: v.answeredAt, id: v.id, title: v.title || titleOf(v.requestId), page: v.page ? v.page.name : undefined });
      }
    });
    project.publishes.forEach(function (p) {
      if (p.state === "published") {
        entries.push({ kind: "published", at: p.publishedAt, id: p.id, version: p.publishedVersion || p.version,
          losingCount: p.sharing ? p.sharing.losingCount : undefined, gainingCount: p.sharing ? p.sharing.gainingCount : undefined });
      } else if (p.state === "not_now") {
        entries.push({ kind: "not_now", at: p.answeredAt, id: p.id, version: p.version });
      }
    });
    entries = entries.filter(function (e) { return trim(e.at).length; });
    entries.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
    return entries.slice(0, api.LIMITS.journal);
  };

  // ---------------------------------------------------------------------------------------------------------------
  // The lines the Assistant adds to the "Runtime NoCode context" of a turn (contract section 5), 2,000 characters at
  // most: beyond, the done requests are only counted, then the oldest decided lines go.

  // The line that opens each turn of the project mode, even with no request yet: without it a first turn said nothing of
  // the mode, and in the real-model trial of 11/12 neither model read the drawer nor noted a request. It names the first
  // gesture, so the drawer is read before anything is built.
  api.MODE_LINE = "- Project mode: on. Note each new request with nocode-requests-update before you build; " +
    "ask the user only with a decision card (drawer project-mode.md).";

  api.contextLines = function (project, messageLines) {
    var view = api.view(project);
    var head = "- Requests of this application (yours, kept by the panel; change them with nocode-requests-update by id):";
    var requestLines = [];
    var describe = function (item) {
      var state = item.status === "to_decide" ? "to decide (" + item.decisionId + ")"
        : item.status === "to_validate" ? "to validate (" + item.validationId + ")"
        : item.status.replace("_", " ");
      return "  - " + item.id + " \u00b7 " + state + (item.after ? " \u00b7 after " + item.after : "") + " \u00b7 " + quote(item.title) +
        (item.page ? " \u00b7 page " + item.page : "") + (item.attachment ? " \u00b7 from attachment " + quote(item.attachment.name) : "");
    };
    view.groups.waiting.filter(function (i) { return i.id.charAt(0) === "r"; }).forEach(function (i) { requestLines.push(describe(i)); });
    view.groups.inProgress.forEach(function (i) { requestLines.push(describe(i)); });
    view.groups.notStarted.forEach(function (i) { requestLines.push(describe(i)); });
    var done = view.groups.done.map(function (i) { return i.id + " " + quote(i.title); });
    var lines = [api.MODE_LINE];
    if (requestLines.length || done.length) {
      lines.push(head);
      requestLines.forEach(function (l) { lines.push(l); });
      if (done.length) { lines.push("  - done, not online yet: " + done.join("; ")); }
    }
    if (project.online) {
      lines.push("- Online: version " + project.online.version + (project.online.at ? " since " + project.online.at.substring(0, 10) : "") + ".");
    }
    view.open.decisions.forEach(function (d) {
      lines.push("- Open decision: " + d.id + " " + quote(d.question) + (d.state === "put_off" ? " (put off by the user)" : ""));
    });
    var decided = project.decisions.filter(function (d) { return d.state === "decided" && d.answer; }).slice(-5).map(function (d) {
      return "- Decided: " + d.id + " " + quote(d.question) + " \u2192 " + quote(d.answer.own ? d.answer.text : d.answer.label) +
        (d.answeredAt ? " (" + d.answeredAt.substring(0, 10) + ")" : "");
    });
    decided.forEach(function (l) { lines.push(l); });
    if (view.open.publish) {
      lines.push("- Go asked: " + view.open.publish.id + " for version " + (view.open.publish.version || "?") + ", not answered yet.");
    }
    (messageLines || []).forEach(function (l) {
      if (line(l, MAX.line).length) { lines.push("- " + line(l, MAX.line)); }
    });
    var text = lines.join("\n");
    var max = api.LIMITS.context;
    if (text.length > max && done.length) {
      lines = lines.map(function (l) { return l.indexOf("  - done, not online yet: ") === 0 ? "  - done, not online yet: " + done.length + " requests" : l; });
      text = lines.join("\n");
    }
    while (text.length > max && decided.length) {
      var gone = decided.shift();
      lines.splice(lines.indexOf(gone), 1);
      text = lines.join("\n");
    }
    // The line of the mode and the one after it (the head of the list) always stay.
    while (text.length > max && lines.length > 2) {
      var last = lines.length - 1 - (messageLines || []).length;
      lines.splice(last > 2 ? last : 2, 1);
      text = lines.join("\n");
    }
    return text;
  };

  // ---------------------------------------------------------------------------------------------------------------
  // No sweep at stage 1 (decision of 11/12): a file stays until the user clears it or the account is removed. The
  // decision table is kept for the day C8Oforms answers, with the rights of the user, whether an application is gone for
  // good: only an unambiguous "gone" would delete. verdicts: {formId: "gone" | "present" | "unknown"}; anything else, a
  // missing verdict, an error, keeps the file. Nothing calls it.

  api.SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;

  api.sweepPlan = function (formIds, verdicts) {
    var remove = [];
    (formIds || []).forEach(function (formId) {
      if (api.validFormId(formId) && verdicts && Object.prototype.hasOwnProperty.call(verdicts, formId) && verdicts[formId] === "gone") {
        remove.push(formId);
      }
    });
    return remove;
  };

  api.sweepDue = function (lastAt, now) {
    var last = Date.parse(str(lastAt));
    var current = typeof now === "number" ? now : Date.now();
    return !isFinite(last) || current - last >= api.SWEEP_EVERY_MS || last > current;
  };

  // ---------------------------------------------------------------------------------------------------------------
  // The engine side. host (js/agent_bridge_client.js noCodeProjectHost):
  //   callerRefusal() -> null or {ok:false, error}  (an authenticated No Code user with the Tigo right)
  //   writeRefusal() -> null or {ok:false, error}   (POST from this server's page: same checks as the settings writes)
  //   userDirectory() -> java.io.File of agents/nocode/users/<userKey>, from the session's user, or null
  //   attachmentAvailable(attachment) -> boolean (its conversation still has it)
  //   userKey() -> the folder key of the session's user (normalizeUserKey(callerUserId("")))
  //   writePublishPass(pass) -> writes the go's pass of this user and application in the server store (throws if it cannot)
  //   dropPublishPass(formId) -> takes away the pass of this user and application, if any
  //   now() -> ms

  api.engine = function (host) {
    var File = Packages.java.io.File;
    var Files = Packages.java.nio.file.Files;
    var StandardCopyOption = Packages.java.nio.file.StandardCopyOption;
    var StandardCharsets = Packages.java.nio.charset.StandardCharsets;
    var now = function () { return host.now ? host.now() : Date.now(); };

    var appsDirectory = function () {
      var user = host.userDirectory();
      return user === null ? null : new File(user, "apps");
    };

    var appDirectory = function (formId) {
      if (!api.validFormId(formId)) {
        throw new Error("invalid_form_id");
      }
      var apps = appsDirectory();
      if (apps === null) {
        throw new Error("no_user");
      }
      var dir = new File(apps, str(formId));
      // the folder must stay inside apps/: checked on the canonical paths too
      if (String(dir.getCanonicalFile().getParentFile().getPath()) !== String(apps.getCanonicalFile().getPath())) {
        throw new Error("invalid_form_id");
      }
      return dir;
    };

    var readText = function (file) {
      if (!file.isFile()) {
        return "";
      }
      if (file.length() > api.LIMITS.fileBytes) {
        throw new Error("file_too_large");
      }
      return String(new Packages.java.lang.String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
    };

    // the file written next to its place, then moved over it in one step
    var writeAtomic = function (file, text) {
      var dir = file.getParentFile();
      if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) {
        throw new Error("cannot_create_directory");
      }
      var tmp = File.createTempFile("project-", ".tmp", dir);
      try {
        Files.write(tmp.toPath(), new Packages.java.lang.String(text).getBytes(StandardCharsets.UTF_8));
        try {
          Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (_noAtomicMove) {
          Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING);
        }
      } finally {
        if (tmp.exists()) { tmp["delete"](); }
      }
    };

    // one writer at a time per application file, across the requests of this engine and other processes
    var withLock = function (dir, fn) {
      if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) {
        throw new Error("cannot_create_directory");
      }
      var channel = new Packages.java.io.RandomAccessFile(new File(dir, "project.lock"), "rw").getChannel();
      var lock = null;
      try {
        var deadline = now() + 5000;
        while (lock === null) {
          try {
            lock = channel.tryLock();
          } catch (_overlapping) {
            lock = null;
          }
          if (lock === null) {
            if (now() > deadline) {
              throw new Error("busy");
            }
            Packages.java.lang.Thread.sleep(25);
          }
        }
        return fn();
      } finally {
        try { if (lock !== null) { lock.release(); } } catch (_ignoreRelease) {}
        try { channel.close(); } catch (_ignoreClose) {}
      }
    };

    var load = function (formId) {
      var file = new File(appDirectory(formId), "project.json");
      var text = readText(file);
      var raw = null;
      if (text.length) {
        try { raw = JSON.parse(text); } catch (_brokenFile) { raw = null; }
      }
      return api.normalize(raw, formId, now());
    };

    var engineApi = {};

    engineApi.read = function (formId) {
      return load(formId);
    };

    // fn(project) changes it and answers what to return; nothing changed, nothing written
    engineApi.update = function (formId, fn) {
      var dir = appDirectory(formId);
      return withLock(dir, function () {
        var project = load(formId);
        var before = JSON.stringify(project);
        var answer = fn(project);
        var after = JSON.stringify(project);
        if (after !== before) {
          api.fitToSize(project);
          writeAtomic(new File(dir, "project.json"), JSON.stringify(project));
        }
        return answer;
      });
    };

    // the file and its folder; true when the folder is gone
    engineApi.remove = function (formId) {
      var dir = appDirectory(formId);
      if (!dir.isDirectory()) {
        return false;
      }
      withLock(dir, function () {
        var children = dir.listFiles();
        for (var i = 0; children !== null && i < children.length; i++) {
          if (String(children[i].getName()) !== "project.lock") {
            children[i]["delete"]();
          }
        }
        return true;
      });
      new File(dir, "project.lock")["delete"]();
      dir["delete"]();
      return !dir.exists();
    };

    engineApi.listFormIds = function () {
      var apps = appsDirectory();
      var ids = [];
      var children = apps === null ? null : apps.listFiles();
      for (var i = 0; children !== null && i < children.length; i++) {
        var name = String(children[i].getName());
        if (children[i].isDirectory() && api.validFormId(name)) {
          ids.push(name);
        }
      }
      return ids;
    };

    return engineApi;
  };

  // ---------------------------------------------------------------------------------------------------------------
  // The two entry points (sequences AgentProjectState and AgentProjectAction).

  function failure(e) {
    var code = str(e && e.message ? e.message : e).split(":")[0];
    var known = { invalid_form_id: "The application id is not valid.", no_user: "No No Code user in this session.",
      busy: "The list of this application is being saved: try again.", file_too_large: "The list of this application is too large to read." };
    return refused(known[code] ? code : "failed", known[code] || "The list of this application could not be read or saved.");
  }

  function viewOf(engineApi, host, project) {
    return api.view(project, {
      attachmentAvailable: typeof host.attachmentAvailable === "function" ? function (a) {
        try { return host.attachmentAvailable(a); } catch (_unknown) { return false; }
      } : null
    });
  }

  // An application whose list has not settled its creation (made before 12/12): the message that made it, read once from
  // the user's history (host.creationSource), goes first in its list, done; online already when the list knows a version
  // that came after it. Nothing found settles it too ("none"): the history is read once per application. A history that
  // cannot be read settles nothing.
  function settleCreationFromHistory(engineApi, host, formId) {
    var source;
    try {
      source = host.creationSource(formId);
    } catch (_noHistory) {
      return null;
    }
    return engineApi.update(formId, function (project) {
      if (!project.creation) {
        if (source && trim(source.text).length) {
          api.noteCreation(project, { text: source.text, conversationId: source.conversationId, at: source.at,
            publishedIn: api.firstPublished(project) }, host.now ? host.now() : Date.now());
        } else {
          api.settleCreation(project, "none");
        }
      }
      return project;
    });
  }

  // options: {formId}
  api.handleState = function (host, options) {
    var refusal = host.callerRefusal();
    if (refusal) {
      return refusal;
    }
    options = plainInput(options);
    try {
      var engineApi = api.engine(host);
      if (!api.validFormId(options.formId)) {
        return refused("invalid_form_id", "The application id is not valid.");
      }
      var formId = str(options.formId);
      var project = engineApi.read(formId);
      if (!project.creation && typeof host.creationSource === "function") {
        project = settleCreationFromHistory(engineApi, host, formId) || project;
      }
      return { ok: true, status: "ok", project: viewOf(engineApi, host, project) };
    } catch (e) {
      return failure(e);
    }
  };

  // options: {formId, action, decisionId, validationId, publishId, option, text}; action "clear" deletes the file.
  api.handleAction = function (host, options) {
    var refusal = host.callerRefusal() || host.writeRefusal();
    if (refusal) {
      return refusal;
    }
    options = plainInput(options);
    if (!api.validFormId(options.formId)) {
      return refused("invalid_form_id", "The application id is not valid.");
    }
    try {
      var engineApi = api.engine(host);
      var formId = str(options.formId);
      if (str(options.action) === "clear") {
        engineApi.remove(formId);
        return { ok: true, status: "ok", cleared: true, project: viewOf(engineApi, host, api.empty(formId, host.now ? host.now() : Date.now())) };
      }
      // The go writes its pass before its message leaves, Not now takes it away (contract 3.7): in the same step as the
      // card, so a pass that could not be written leaves the card as it was; a pass written for a list that could not be
      // saved is taken away again.
      var passWritten = false;
      var result;
      try {
        result = engineApi.update(formId, function (project) {
          var nowMs = host.now ? host.now() : Date.now();
          var action = str(options.action);
          var answer = api.click(project, options, nowMs);
          if (answer.ok && action === "go") {
            var clicked = findById(project.publishes, str(options.publishId));
            host.writePublishPass(goPass(clicked, formId, host.userKey(), nowMs));
            passWritten = true;
          } else if (answer.ok && action === "not_now") {
            host.dropPublishPass(formId);
          }
          answer.project = viewOf(engineApi, host, project);
          return answer;
        });
      } catch (notSaved) {
        if (passWritten) {
          try { host.dropPublishPass(formId); } catch (_passStays) {}
        }
        throw notSaved;
      }
      if (!result.ok) {
        return { ok: false, status: "failed", error: result.error, project: result.project };
      }
      return { ok: true, status: "ok", message: result.message, line: result.line, project: result.project };
    } catch (e) {
      return failure(e);
    }
  };
})(C8O.nocodeProject);
