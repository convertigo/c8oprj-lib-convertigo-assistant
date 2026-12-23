'use strict';

// The errors lib_ConvertigoMCP itself writes, made by its own code rather than copied into the tests: a copy kept the
// former wording of the refusal to run a failed run again after the MCP changed it, and hid that the reports no longer
// knew it. The MCP is a checkout of c8oprj-lib-c8o-mcp: CONVERTIGO_MCP_DIR, else the one beside this repository. null
// when none has these scripts (the tests that need it are skipped).
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function candidates() {
  const out = [];
  if (process.env.CONVERTIGO_MCP_DIR) {
    out.push(path.resolve(process.env.CONVERTIGO_MCP_DIR));
  }
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: __dirname, encoding: 'utf8' }).trim();
    out.push(path.resolve(common, '..', '..', 'c8oprj-lib-c8o-mcp'));
  } catch (_noGit) {}
  out.push(path.resolve(__dirname, '..', '..', '..', 'c8oprj-lib-c8o-mcp'));
  return out;
}

const SCRIPTS = ['js/util.js', 'js/before_guard.js', 'js/tools_sql_select.js', 'js/retired_tools.js'];

function mcpDir() {
  for (const dir of candidates()) {
    if (SCRIPTS.every(file => fs.existsSync(path.join(dir, file)))
      && /guardRepeatedRun/.test(fs.readFileSync(path.join(dir, 'js/util.js'), 'utf8'))) {
      return dir;
    }
  }
  return null;
}

const list = items => ({ size: () => items.length, get: i => items[i] });

function load(dir) {
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
  const run = (source, globals, name) => {
    const context = vm.createContext(Object.assign({ console, JSON, Date, Math, include() {} }, globals));
    vm.runInContext(source, context, { filename: name });
    return context;
  };

  // js/util.js: the refusals of a script run and of a transaction run that failed the same way before
  const util = run(read('js/util.js'), { context: {} }, 'util.js');
  const R = util.C8O.requestable;
  const guard = (name, cause, count) => {
    R._repeatedFailure = () => ({
      scriptKeys: () => ['key'], scriptRefusal: () => ({ count: count || 2, cause }),
      runDigest: () => 'digest', refusal: () => ({ count: count || 2, cause })
    });
    R._writeMark = () => '';
    R._sequenceSource = () => '';
    R._transactionSource = () => ({ sql: 'select * from t', fingerprint: 'f' });
    util.C8O.sqlDialect = { errorHints: () => [] };
    try {
      R[name]({ requestable: 'Mairie.crm', variables: { id: 1 } }, 'Mairie', 'crm');
    } catch (error) {
      return error.message;
    }
    throw new Error(name + ' did not refuse');
  };

  // js/before_guard.js: a sign-in that answered an error, run again
  const sha = value => crypto.createHash('sha256').update(String(value)).digest('hex');
  const beforeGuard = run(read('js/before_guard.js'), {}, 'before_guard.js').C8O.beforeGuard;
  beforeGuard.host = Object.assign({}, beforeGuard.host, { digest: sha, newMap: () => { const m = new Map(); m.put = m.set; m.remove = m.delete; m.keySet = () => ({ toArray: () => [...m.keys()] }); return m; } });
  const before = (direct, tries) => {
    const values = new Map();
    const store = { get: key => (values.has(key) ? values.get(key) : null), set: (key, value) => values.set(key, value) };
    const now = 1000;
    for (let i = 0; i < (tries || 1); i++) {
      beforeGuard.remember(store, 'scope', 'Mairie.login', { user: tries ? 'u' + i : 'u' }, now);
    }
    const asked = tries ? { user: 'other' } : { user: 'u' };
    const refused = beforeGuard.check(store, 'scope', [{ requestable: 'Mairie.login', variables: asked }], now, direct);
    if (!refused) {
      throw new Error('before_guard did not refuse');
    }
    return refused.message;
  };

  // js/tools_sql_select.js: the database's error, and a connection it refused
  const connector = password => ({
    getClass: () => ({ getName: () => 'com.twinsoft.convertigo.beans.connectors.SqlConnector' }),
    getName: () => 'Toulouse',
    getRealJdbcUserPassword: () => password,
    getTransactionsList: () => list([{ getName: () => 'listDupont' }])
  });
  const sqlSelect = (dbError, connectError, password) => {
    const project = { getConnectorsList: () => list([connector(password)]) };
    const engine = { theApp: { databaseObjectsManager: { getOriginalProjectByName: () => project } } };
    const context = run(read('js/tools_sql_select.js'), { Packages: { com: { twinsoft: { convertigo: { engine: { Engine: engine } } } } } }, 'tools_sql_select.js');
    const S = context.C8O.sqlSelect;
    S.connect = () => {
      if (connectError) {
        throw new Error(connectError);
      }
      return { close() {} };
    };
    S.query = () => {
      throw new Error(dbError);
    };
    try {
      S.run({ project: 'Mairie', sql: 'select * from clients' });
    } catch (error) {
      return error.message;
    }
    throw new Error('sql-select did not fail');
  };

  const sequences = fs.readdirSync(path.join(dir, '_c8oProject', 'sequences'))
    .filter(name => /^tools_.*\.yaml$/.test(name))
    .map(name => name.replace(/^tools_/, '').replace(/\.yaml$/, '').replace(/_/g, '-'));
  const retired = Object.keys(run(read('js/retired_tools.js'), {}, 'retired_tools.js').C8O.retiredTools)
    .map(name => name.replace(/^tools_/, '').replace(/_/g, '-'));

  return {
    dir,
    scriptRefusal: cause => guard('guardScriptRun', cause),
    sqlRefusal: cause => guard('guardRepeatedRun', cause),
    signInRefusal: () => before(true),
    beforeRefusal: () => before(false),
    beforeTriesRefusal: () => before(false, 3),
    sqlSelectError: dbError => sqlSelect(dbError),
    sqlConnectError: (cause, password) => sqlSelect('', cause, password),
    tools: sequences.concat(retired)
  };
}

module.exports = function mcpPhrases() {
  const dir = mcpDir();
  return dir ? load(dir) : null;
};
