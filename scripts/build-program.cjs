// Builds this plugin's program for the machine it runs on: the release runs it on every platform's
// own runner (.github/workflows/release.yml). See devtools' docs/plugin-programs.md.
const path = require('node:path');
const { buildProgram } = require('@dev-mainsequence/devtools/program/build.cjs');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..');
buildProgram({ name: 'mainsequence-codex', version: pkg.version, entry: path.join(root, 'build/program.js'), outDir: path.join(root, 'programs'),
  esbuild: require('esbuild'), postject: require.resolve('postject/dist/cli.js') })
  .then(built => console.log(`Built ${built.name} ${built.version} for ${built.platform}: ${Object.entries(built.archives).map(([archive, hash]) => `${archive} ${hash}`).join(', ')}`),
    error => { console.error(error.message); process.exit(1); });
