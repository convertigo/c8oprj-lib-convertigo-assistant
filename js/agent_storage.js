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
// Shared gateway key contract (lib_ConvertigoAgentBridge configuredGatewayApiKey). Resolved only on the engine.
if (typeof C8O.tigoServerGatewayKey !== "function") {
  // The Convertigo gateway key of the server, for its own calls (never a user's key): the ciphered global symbol
  // agentbridge.gateway.apikey.secret when set (a value that cannot be a key gives none, never an older key), else the
  // first line of <agents>/convertigo/llm-api-key, else the CONVERTIGO_LLM_API_KEY environment variable. With
  // options.symbolOnly, the symbol's key alone. The key is never logged, put in an error or returned to a caller.
  C8O.tigoServerGatewayKey = function (workspaceRoot, options) {
    var trimmed = function (value) { return value == null ? "" : String(value).replace(/^\s+|\s+$/g, ""); };
    var symbol = "";
    try {
      symbol = trimmed(Packages.com.twinsoft.convertigo.engine.Engine.theApp.databaseObjectsManager.symbolsGetValue("agentbridge.gateway.apikey.secret"));
    } catch (_noKeySymbol) {}
    if (symbol.length) { return /^[A-Za-z0-9._~+\/=:-]{8,512}$/.test(symbol) ? symbol : ""; }
    if (options && options.symbolOnly) { return ""; }
    try {
      var F = Packages.java.io.File;
      var keyFile = new F(new F(C8O.tigoAgentsDirectory(workspaceRoot, F), "convertigo"), "llm-api-key");
      if (keyFile.isFile()) {
        var first = trimmed(String(new Packages.java.lang.String(Packages.java.nio.file.Files.readAllBytes(keyFile.toPath()), "UTF-8")).split(/\r?\n/)[0]);
        if (first.length && first.indexOf("#") !== 0) { return first; }
      }
    } catch (_noKeyFile) {}
    return trimmed(Packages.java.lang.System.getenv("CONVERTIGO_LLM_API_KEY"));
  };
}
// End shared gateway key contract.
