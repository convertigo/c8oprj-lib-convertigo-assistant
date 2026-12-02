// Called only at the start of Tigo requestables that do not exchange credentials.
try {
  var tigoLogSymbol = Packages.com.twinsoft.convertigo.engine.Engine.theApp.databaseObjectsManager
    .symbolsGetValue("agentbridge.mcp.nolog");
  if (/^(false|0|off|no)$/i.test(String(tigoLogSymbol).trim())) {
    Packages.org.apache.log4j.MDC.remove("nolog");
  }
} catch (_ignoreTigoLogSymbol) {}
