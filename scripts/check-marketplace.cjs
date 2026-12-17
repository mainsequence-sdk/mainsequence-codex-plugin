// The Codex repository owns its public marketplace; shared devtools owns no catalog. Its one plugin
// installs from npm or from the plugin's Git release tag (scripts/lib/git-source.cjs).
const path = require('node:path');
const { checkMarketplace } = require('./lib/git-source.cjs');
const root = path.resolve(__dirname, '..');
const plugin = checkMarketplace(require(path.join(root, '.agents/plugins/marketplace.json')), require(path.join(root, 'package.json')));
const from = plugin.source.source === 'npm' ? `${plugin.source.package}@${plugin.source.version}` : `${plugin.source.url} ${plugin.source.ref} (${plugin.source.sha})`;
console.log(`Codex marketplace: ${plugin.name}@mainsequence ${plugin.source.version} from ${from}.`);
