// Publishes the plugin Codex installs with Git alone: the commit release:check verified
// (artifacts/git-source.json, scripts/verify-git-source.cjs), tagged plugin/v<version> on GitHub, from the
// commit v<version> tags. The marketplace names that commit afterwards. A rerun keeps a published tag: one
// naming another commit fails the release instead of moving what installed plugins came from.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const lib = require('./lib/git-source.cjs');
const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const tag = lib.tagFor(pkg.version), release = `v${pkg.version}`;

/** The commit a tag on GitHub names (an annotated tag's target), or undefined. */
function remoteTag(name) {
  const lines = lib.git(['ls-remote', '--tags', 'origin', `refs/tags/${name}`, `refs/tags/${name}^{}`], { cwd: root }).split('\n').filter(Boolean).map(line => line.split('\t'));
  const find = ref => lines.find(([, listed]) => listed === ref)?.[0];
  return find(`refs/tags/${name}^{}`) ?? find(`refs/tags/${name}`);
}

function main() {
  const verified = JSON.parse(fs.readFileSync(path.join(root, 'artifacts', 'git-source.json'), 'utf8'));
  if (verified.version !== pkg.version) throw new Error(`artifacts/git-source.json verified ${verified.version}, not ${pkg.version}; run npm run release:check.`);
  if (!fs.existsSync(path.join(root, 'codex', 'runtime', 'program.txt'))) throw new Error('A release publishes the plugin with every platform\'s program pinned in runtime/program.txt.');
  const source = lib.sourceCommit(root);
  const tagged = remoteTag(release);
  if (tagged !== source.commit) throw new Error(`Publish from the commit ${release} tags on GitHub (${tagged ?? 'no such tag'}), not ${source.commit}.`);
  const { commit } = lib.commitPlugin({ gitDir: lib.git(['rev-parse', '--absolute-git-dir'], { cwd: root }), pluginDir: path.join(root, 'codex'), version: pkg.version, source });
  if (commit !== verified.commit) throw new Error(`The plugin here is commit ${commit}, not ${verified.commit}, the one release:check verified.`);
  const published = remoteTag(tag);
  if (published && published !== commit) throw new Error(`${tag} on GitHub is ${published}, not ${commit}; publish a new version instead.`);
  if (!published) lib.git(['push', 'origin', `${commit}:refs/tags/${tag}`], { cwd: root });
  if (remoteTag(tag) !== commit) throw new Error(`${tag} on GitHub does not name ${commit}.`);
  const entry = JSON.stringify(lib.marketplaceSource(pkg.version, commit), null, 2);
  console.log(`${tag} names ${commit} on GitHub${published ? ' already' : ''}. The marketplace's source for ${pkg.version}:\n${entry}`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### Git source\n\n\`${tag}\` names \`${commit}\`, built from \`${source.commit}\`. The marketplace's source for ${pkg.version}:\n\n\`\`\`json\n${entry}\n\`\`\`\n`);
}

try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
