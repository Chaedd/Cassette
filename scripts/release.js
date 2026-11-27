'use strict';

// Construit l'installeur et publie la release GitHub v<version> avec les fichiers
// dont la mise à jour intégrée a besoin (latest.yml + blockmap).
// Usage : npm run release [-- notes.md]   (nécessite gh connecté)

const { execSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const { version } = require('../package.json');
const tag = `v${version}`;
const notes = process.argv[2];

const exists = (() => {
  try {
    execFileSync('gh', ['release', 'view', tag], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (exists) {
  console.error(`✗ La release ${tag} existe déjà : augmente "version" dans package.json.`);
  process.exit(1);
}

fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
execSync('npm run dist', { cwd: root, stdio: 'inherit' });

const exe = `dist/Cassette-Setup-${version}.exe`;
const files = [exe, `${exe}.blockmap`, 'dist/latest.yml'];
for (const f of files) if (!fs.existsSync(path.join(root, f))) throw new Error(`Fichier manquant : ${f}`);

execFileSync(
  'gh',
  ['release', 'create', tag, ...files, '--target', 'main', '--title', `Cassette ${version}`, ...(notes ? ['--notes-file', notes] : ['--generate-notes'])],
  { cwd: root, stdio: 'inherit' },
);
console.log(`✓ Release ${tag} publiée`);
