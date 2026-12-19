/*
 * Requests the Convertigo MCP leaves for the page that hosts the Tigo panel: nocode-form-preview-capture of
 * lib_ConvertigoMCP (js/nocode_preview_capture.js) asks the open No Code Studio page for an image of a form's preview,
 * and a write held while the user has "Confirmer avant de modifier" on (js/nocode_write_confirm.js there in No Code,
 * js/studio_write_confirm.js in a Studio: scope "studio", its projects) waits for the user's answer on a card of the
 * panel ("write-confirm", answered through js/agent_write_confirm.js).
 *
 * The MCP keeps them in context.server under lib_ConvertigoAssistant.hostRequests: a map of the Tigo conversations,
 * each one a map of its requests, one JSON string per request. readResponse hands the panel the pending requests of its
 * conversation and user, marked taken; the page's answer comes back through AgentHostRequestResult, which writes the
 * PNG in the conversation's attachments and marks the request done, or failed with the page's reason. Every change is
 * a compare-and-set on the JSON string: the MCP may expire the request meanwhile.
 * nocode-form-preview-inspect (js/nocode_preview_inspect.js there) leaves "preview-inspect" requests: the panel itself
 * opens the viewer of the form out of sight in the user's tab, reads it (texts, controls, layout, errors, failed calls,
 * a few steps) and its report comes back as JSON through the same AgentHostRequestResult.
 */
if (typeof C8O === "undefined") {
  var C8O = {};
}

C8O.assistantHostRequests = C8O.assistantHostRequests || {};

(function (api) {
  var STORE_KEY = "lib_ConvertigoAssistant.hostRequests";
  var MAX_PNG_BYTES = 5 * 1024 * 1024;
  // what the page answers instead of an image (the reasons nocode-form-preview-capture explains to the agent)
  // sharing_unavailable: the user allowed the preview and the browser could not share its tab (the panel tells it from a refusal)
  var REASONS = { sharing_off: true, declined: true, sharing_unavailable: true, unsupported: true, unsupported_browser: true, render_timeout: true, capture_failed: true, unknown_page: true };
  // what the panel answers instead of the report of an inspection (nocode-form-preview-inspect explains them to the agent)
  var INSPECT_REASONS = { unsupported: true, hidden_tab: true, inspect_failed: true, unknown_page: true };
  // the report of an inspection, as the panel sends it (the MCP cuts it again for the agent)
  var MAX_REPORT_CHARS = 262144;

  function str(value) {
    return value == null ? "" : String(value).replace(/^\s+|\s+$/g, "");
  }

  function sameUser(a, b) {
    var user = str(a).toLowerCase();
    return user.length > 0 && user === str(b).toLowerCase();
  }

  function requestsOf(host, conversationId) {
    var conversations = host.server().get(STORE_KEY);
    return conversations == null || !str(conversationId).length ? null : conversations.get(str(conversationId));
  }

  function readRequest(map, id) {
    var json = map.get(id);
    if (json == null) {
      return null;
    }
    try {
      return JSON.parse(String(json));
    } catch (_unreadable) {
      return null;
    }
  }

  function update(map, id, before, changes) {
    var next = JSON.parse(JSON.stringify(before));
    for (var key in changes) {
      if (Object.prototype.hasOwnProperty.call(changes, key)) {
        next[key] = changes[key];
      }
    }
    return map.replace(id, JSON.stringify(before), JSON.stringify(next)) ? next : null;
  }

  // The pending requests of the conversation for its user, marked taken: what the panel passes to its page. A change
  // waiting for the user's confirmation (js/agent_write_confirm.js) comes back while it waits, so a panel opened again
  // shows its card again; the panel shows each request once.
  api.take = function (conversationId, userId, host) {
    var taken = [];
    var map = requestsOf(host, conversationId);
    if (map == null) {
      return taken;
    }
    var keys = map.keySet().toArray();
    for (var i = 0; i < keys.length; i++) {
      var id = String(keys[i]);
      var request = readRequest(map, id);
      var now = host.now();
      if (!request || !sameUser(request.user, userId) || now > Number(request.expiresAt || 0)) {
        continue;
      }
      if (request.kind === "write-confirm" && (request.status === "pending" || request.status === "taken")) {
        var held = request.status === "pending" ? update(map, id, request, { status: "taken", takenAt: now }) : request;
        if (held) {
          taken.push({ requestId: held.id, kind: held.kind, tool: held.tool, formId: held.formId, formName: held.formName, items: held.items || [], expiresAt: held.expiresAt,
            scope: held.scope || "nocode", project: held.project || "", projects: held.projects || [] });
        }
        continue;
      }
      if (request.status !== "pending") {
        continue;
      }
      var next = update(map, id, request, { status: "taken", takenAt: now });
      if (next) {
        var item = { requestId: next.id, kind: next.kind, formId: next.formId, formName: next.formName, page: next.page, device: next.device };
        if (next.kind === "preview-inspect") {
          item.steps = Array.isArray(next.steps) ? next.steps : [];
          // the elements to read in detail after the steps (refs or names, 3 at most) and how many boxes around them
          if (next.detail && Array.isArray(next.detail.targets) && next.detail.targets.length) {
            item.detail = { targets: next.detail.targets.slice(0, 3).map(String), parents: Math.min(Math.max(Number(next.detail.parents) || 0, 0), 5) };
          }
        }
        taken.push(item);
      }
    }
    return taken;
  };

  function byteAt(bytes, index) {
    return Number(bytes[index]) & 0xff;
  }

  // the size written in the PNG header (IHDR), never the one the page states
  api.pngSize = function (bytes) {
    var signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (!bytes || Number(bytes.length) < 24) {
      return null;
    }
    for (var i = 0; i < signature.length; i++) {
      if (byteAt(bytes, i) !== signature[i]) {
        return null;
      }
    }
    var read = function (at) {
      return ((byteAt(bytes, at) * 256 + byteAt(bytes, at + 1)) * 256 + byteAt(bytes, at + 2)) * 256 + byteAt(bytes, at + 3);
    };
    return { width: read(16), height: read(20) };
  };

  function namePart(value, fallback) {
    var text = str(value).replace(/[^A-Za-z0-9_-]/g, "_").replace(/_+/g, "_").substring(0, 64);
    return text.length ? text : fallback;
  }

  // The answer of the panel to a preview-inspect request: done with its report (a JSON object), waiting_visible while
  // the user's tab is in the background (a hidden tab draws nothing: the MCP keeps waiting and says why), or failed.
  function inspectResult(map, id, request, params) {
    var status = str(params.status);
    var changed = null;
    if (status === "waiting_visible") {
      changed = update(map, id, request, { note: "hidden_tab" });
      return changed ? { ok: true, status: "waiting" } : { ok: false, status: "error", error: { code: "changed" } };
    }
    if (status !== "done") {
      var reason = INSPECT_REASONS[str(params.reason)] === true ? str(params.reason) : "inspect_failed";
      changed = update(map, id, request, { status: "failed", error: { reason: reason } });
      return changed ? { ok: true, status: "failed", reason: reason } : { ok: false, status: "error", error: { code: "changed" } };
    }
    var text = params.report == null ? "" : String(params.report);
    var report = null;
    try {
      report = text.length && text.length <= MAX_REPORT_CHARS ? JSON.parse(text) : null;
    } catch (_notJson) {
      report = null;
    }
    if (!report || typeof report !== "object" || Array.isArray(report)) {
      update(map, id, request, { status: "failed", error: { reason: "inspect_failed" } });
      return { ok: false, status: "error", error: { code: "invalid_report", message: "The report must be a JSON object of " + MAX_REPORT_CHARS + " characters at most." } };
    }
    changed = update(map, id, request, { status: "done", result: { report: report } });
    return changed ? { ok: true, status: "done" } : { ok: false, status: "error", error: { code: "changed" } };
  }

  // params: conversationId, userId (the caller), requestId, status (done, waiting_sharing or failed), image (a PNG data
  // URL or its base64), reason, report (the JSON report of a preview-inspect request). host: server(), now(),
  // decodeBase64(text) -> bytes, write(name, bytes) -> absolute path.
  api.result = function (params, host) {
    params = params || {};
    var id = str(params.requestId);
    var map = id.length ? requestsOf(host, params.conversationId) : null;
    var request = map == null ? null : readRequest(map, id);
    if (!request || !sameUser(request.user, params.userId)) {
      return { ok: false, status: "error", error: { code: "unknown_request", message: "No capture request " + id + " in this conversation." } };
    }
    if (request.status !== "taken") {
      return { ok: false, status: "error", error: { code: "not_waiting", message: "The capture request is " + request.status + "." } };
    }
    if (request.kind === "preview-inspect") {
      return inspectResult(map, id, request, params);
    }
    var image = str(params.image).replace(/^data:image\/png;base64,/, "");
    var status = str(params.status) || (image.length ? "done" : "failed");
    var changed = null;
    if (status === "waiting_sharing") {
      // The user is asked to allow the preview: the MCP keeps waiting 60 s from takenAt, then answers sharing_off.
      changed = update(map, id, request, { note: "sharing_off" });
      return changed ? { ok: true, status: "waiting" } : { ok: false, status: "error", error: { code: "changed" } };
    }
    if (status !== "done") {
      var reason = REASONS[str(params.reason)] === true ? str(params.reason) : "capture_failed";
      changed = update(map, id, request, { status: "failed", error: { reason: reason } });
      return changed ? { ok: true, status: "failed", reason: reason } : { ok: false, status: "error", error: { code: "changed" } };
    }
    var bytes = null;
    try {
      bytes = image.length && image.length <= Math.ceil(MAX_PNG_BYTES / 3) * 4 ? host.decodeBase64(image) : null;
    } catch (_notBase64) {
      bytes = null;
    }
    var size = bytes && Number(bytes.length) <= MAX_PNG_BYTES ? api.pngSize(bytes) : null;
    if (!size || size.width < 1 || size.height < 1) {
      update(map, id, request, { status: "failed", error: { reason: "capture_failed" } });
      return { ok: false, status: "error", error: { code: "invalid_image", message: "The capture must be a PNG image of 5 MB at most." } };
    }
    var name = "preview-" + namePart(request.formId, "form") + "-" + namePart(request.page, "1") + "-" + namePart(request.device, "desktop") + "-" + host.now() + ".png";
    var path = host.write(name, bytes);
    changed = update(map, id, request, { status: "done", result: { path: path, absolutePath: path, width: size.width, height: size.height } });
    return changed ? { ok: true, status: "done", path: path, width: size.width, height: size.height } : { ok: false, status: "error", error: { code: "changed" } };
  };
})(C8O.assistantHostRequests);
