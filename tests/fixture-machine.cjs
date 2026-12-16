// A machine for the built plugin's own processes, preloaded with `node --require` by
// tests/client-id.test.cjs. The credential store is a JSON file and the browser approves the
// sign-in at once, so a whole browser sign-in runs without the person's Keychain or Secret
// Service. Without FIXTURE_STORE the file only exports fileStore, for the test itself.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const cp = require('node:child_process');

/** A devtools credential store kept in one JSON file. */
function fileStore(file) {
  const entries = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const key = (service, account) => `${service}\n${account}`;
  const save = value => fs.writeFileSync(file, JSON.stringify(value));
  return {
    name: 'fixture store',
    read: (service, account) => entries()[key(service, account)] ?? null,
    write(service, account, secret) { save({ ...entries(), [key(service, account)]: secret }); },
    remove(service, account) {
      const value = entries(), had = key(service, account) in value;
      delete value[key(service, account)]; save(value); return had;
    }
  };
}
module.exports = { fileStore };

if (process.env.FIXTURE_STORE) {
  const { spawn, spawnSync } = cp;
  // The real stores are never reached, even if devtools reached them another way.
  cp.spawnSync = (program, ...rest) => {
    if (/(^|[\\/])(security|secret-tool)$/.test(String(program))) throw new Error('The fixture machine never runs a real credential store.');
    return spawnSync(program, ...rest);
  };
  const machineSession = require(path.join(path.dirname(process.argv[1]), 'vendor/devtools/shared/machineSession.js'));
  machineSession.openCredentialStore = () => fileStore(process.env.FIXTURE_STORE);
  // The browser: record the authorize URL, then return to the sign-in's callback as an approved sign-in.
  cp.spawn = (program, args, options) => {
    if (!['/usr/bin/open', 'xdg-open', 'rundll32.exe'].includes(program)) return spawn(program, args, options);
    const url = new URL(args.at(-1));
    fs.appendFileSync(process.env.FIXTURE_BROWSER, url.href + '\n');
    const callback = new URL(url.searchParams.get('redirect_uri'));
    callback.searchParams.set('code', 'fixture-code');
    callback.searchParams.set('state', url.searchParams.get('state'));
    http.get(callback, response => response.resume()).on('error', () => {});
    return spawn(process.execPath, ['-e', ''], options);
  };
}
