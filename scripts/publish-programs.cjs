// Attaches every platform's program to this version's GitHub release before npm publishes the plugin
// that pins them (runtime/program.txt). A rerun keeps what is attached: an asset with other bytes fails
// the release instead of replacing what an installed plugin may already have downloaded.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { PLATFORMS, archivesFor } = require('@dev-mainsequence/devtools/program/build.cjs');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..'), repository = 'mainsequence-sdk/mainsequence-codex-plugin', tag = `v${pkg.version}`;
const gh = (args, quiet) => {
  const result = spawnSync('gh', args, { cwd: root, encoding: 'utf8', stdio: quiet ? 'pipe' : ['ignore', 'pipe', 'inherit'] });
  return { ok: result.status === 0, stdout: result.stdout || '' };
};
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const names = PLATFORMS.flatMap(platform => archivesFor(platform).map(ext => `mainsequence-codex-v${pkg.version}-${platform}.${ext}`));
const pinned = fs.readFileSync(path.join(root, 'runtime/program.txt'), 'utf8').split('\n');
for (const name of names) {
  const file = path.join(root, 'programs', name);
  if (!fs.existsSync(file)) throw new Error(`A release publishes every platform's program; ${name} is missing.`);
  if (!pinned.includes(`sha256 ${/-v[^-]+-(.+)$/.exec(name)[1]} ${sha(file)}`)) throw new Error(`runtime/program.txt does not pin ${name} as built.`);
}
if (!gh(['release', 'view', tag, '--repo', repository, '--json', 'tagName'], true).ok) {
  const created = gh(['release', 'create', tag, '--repo', repository, '--verify-tag', '--title', `MainSequence for Codex ${pkg.version}`,
    '--notes', `MainSequence for Codex ${pkg.version}, published to npm as ${pkg.name}@${pkg.version}.`]);
  if (!created.ok) throw new Error(`Could not create the ${tag} release.`);
}
const release = JSON.parse(gh(['release', 'view', tag, '--repo', repository, '--json', 'assets,isDraft'], true).stdout);
if (release.isDraft) throw new Error(`The ${tag} release is a draft; its programs must be downloadable before npm publishes the plugin.`);
const download = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-codex-release-'));
try {
  for (const name of names) {
    const file = path.join(root, 'programs', name);
    if (release.assets.some(asset => asset.name === name)) {
      if (!gh(['release', 'download', tag, '--repo', repository, '--pattern', name, '--dir', download], true).ok) throw new Error(`Could not read ${name} from the ${tag} release.`);
      if (sha(path.join(download, name)) !== sha(file)) throw new Error(`The ${tag} release already has a different ${name}; publish a new version instead.`);
      continue;
    }
    if (!gh(['release', 'upload', tag, file, '--repo', repository]).ok) throw new Error(`Could not upload ${name}.`);
  }
  // What a plugin downloads is what it pins.
  for (const name of names) {
    fs.rmSync(path.join(download, name), { force: true });
    if (!gh(['release', 'download', tag, '--repo', repository, '--pattern', name, '--dir', download], true).ok || sha(path.join(download, name)) !== sha(path.join(root, 'programs', name)))
      throw new Error(`${name} on the ${tag} release does not match the program the plugin pins.`);
  }
} finally { fs.rmSync(download, { recursive: true, force: true }); }
console.log(`The ${tag} release has every platform's program the plugin pins.`);
