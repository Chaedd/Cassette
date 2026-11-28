'use strict';

// Prépare le projet Appwrite pour Cassette (à relancer sans risque) :
//   - base « cassette » + table « clips » (historique)
//   - stockage « exports » limité à 20 Mo par fichier
//   - fonction « purge » lancée chaque nuit (5 extraits max par compte, 30 jours max)
// Usage (PowerShell) :
//   $env:CASSETTE_APPWRITE_ENDPOINT = "https://fra.cloud.appwrite.io/v1"
//   $env:CASSETTE_APPWRITE_PROJECT  = "<ID du projet>"
//   $env:APPWRITE_API_KEY           = "<clé API>"
//   npm run setup:appwrite
// La clé API ne sert qu'ici : elle ne va jamais dans l'app.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sdk = require('node-appwrite');
const { InputFile } = require('node-appwrite/file');
const config = require('../src/appwrite-config');

const key = process.env.APPWRITE_API_KEY;
if (!config.endpoint || !config.projectId || !key) {
  console.error('✗ Définis CASSETTE_APPWRITE_ENDPOINT, CASSETTE_APPWRITE_PROJECT et APPWRITE_API_KEY (voir docs/APPWRITE.md).');
  process.exit(1);
}

const client = new sdk.Client().setEndpoint(config.endpoint).setProject(config.projectId).setKey(key);
const db = new sdk.TablesDB(client);
const storage = new sdk.Storage(client);
const functions = new sdk.Functions(client);
const { databaseId, tableId, bucketId } = config;

// Crée un élément s'il n'existe pas. On vérifie d'abord avec `get` : sur le plan gratuit,
// Appwrite refuse une création au-delà du quota AVANT de signaler que l'élément existe déjà.
async function ensure(label, fn, get) {
  if (get) {
    try {
      await get();
      console.log(`✓ ${label} existe déjà`);
      return false;
    } catch (e) {
      if (e.code !== 404) throw new Error(`${label} : ${e.message}`);
    }
  }
  try {
    await fn();
    console.log(`✓ ${label} créé`);
    return true;
  } catch (e) {
    if (e.code === 409) {
      console.log(`✓ ${label} existe déjà`);
      return false;
    }
    throw new Error(`${label} : ${e.message}`);
  }
}

const FORMATS = ['mp3', 'wav', 'mp4', 'gif', 'original']; // formats d'export
const EXTENSIONS = ['mp3', 'wav', 'mp4', 'gif', 'webm', 'mkv']; // fichiers acceptés dans le stockage

const COLUMNS = [
  { key: 'source_url', type: 'varchar', size: 2048, required: true },
  { key: 'video_id', type: 'varchar', size: 64, required: false },
  { key: 'title', type: 'varchar', size: 512, required: true },
  { key: 'uploader', type: 'varchar', size: 256, required: false },
  { key: 'start_s', type: 'double', required: true },
  { key: 'end_s', type: 'double', required: true },
  { key: 'format', type: 'enum', elements: FORMATS, required: true },
  { key: 'file_id', type: 'varchar', size: 64, required: false },
  { key: 'file_name', type: 'varchar', size: 256, required: false },
  { key: 'file_size', type: 'integer', required: false },
];

function createColumn(c) {
  const base = { databaseId, tableId, key: c.key, required: c.required };
  if (c.type === 'varchar') return db.createVarcharColumn({ ...base, size: c.size });
  if (c.type === 'double') return db.createFloatColumn(base);
  if (c.type === 'integer') return db.createIntegerColumn(base);
  if (c.type === 'enum') return db.createEnumColumn({ ...base, elements: c.elements });
  throw new Error(`type inconnu ${c.type}`);
}

function packFunction() {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cassette-fn-')), 'purge.tar.gz');
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-czf', out, '-C', path.join(__dirname, '..', 'functions', 'purge'), '.']);
  return out;
}

(async () => {
  // Historique
  await ensure(`Base « ${databaseId} »`, () => db.create({ databaseId, name: 'Cassette' }), () => db.get({ databaseId }));
  const created = await ensure(`Table « ${tableId} »`, () =>
    db.createTable({
      databaseId,
      tableId,
      name: 'Extraits',
      // Tout utilisateur connecté peut créer des lignes ; chaque ligne n'est
      // ensuite lisible et supprimable que par son auteur (permissions par ligne).
      permissions: [sdk.Permission.create(sdk.Role.users())],
      rowSecurity: true,
      columns: COLUMNS,
    }),
    () => db.getTable({ databaseId, tableId }),
  );
  if (!created) {
    // Table existante : on n'ajoute que les colonnes manquantes
    const table = await db.getTable({ databaseId, tableId });
    const have = new Set((table.columns || []).map((c) => c.key));
    for (const c of COLUMNS) if (!have.has(c.key)) await ensure(`  colonne « ${c.key} »`, () => createColumn(c));
  }
  if (!created) {
    // Formats acceptés (ajout du GIF, etc.) : met à jour la liste existante
    await db.updateEnumColumn({ databaseId, tableId, key: 'format', elements: FORMATS, required: true, xdefault: null });
    console.log(`✓ Formats acceptés : ${FORMATS.join(', ')}`);
  }

  // Fichiers : 20 Mo max, chaque fichier n'est visible que par son auteur
  await ensure(`Stockage « ${bucketId} »`, () =>
    storage.createBucket({
      bucketId,
      name: 'Exports',
      permissions: [sdk.Permission.create(sdk.Role.users())],
      fileSecurity: true,
      maximumFileSize: config.maxFileBytes,
      allowedFileExtensions: EXTENSIONS,
      encryption: true,
      antivirus: false,
    }),
    () => storage.getBucket({ bucketId }),
  );
  await storage.updateBucket({
    bucketId, name: 'Exports', permissions: [sdk.Permission.create(sdk.Role.users())], fileSecurity: true,
    maximumFileSize: config.maxFileBytes, allowedFileExtensions: EXTENSIONS, encryption: true, antivirus: false,
  });
  console.log(`✓ Limite de ${config.maxFileBytes / 1024 / 1024} Mo par fichier appliquée`);

  // Purge : à chaque nouvel extrait / fichier (événements) et chaque nuit (planification).
  // Personne ne peut l'exécuter à la main via l'API (execute vide).
  const fileEvent = `buckets.${bucketId}.files.*.create`;
  const rowEvents = [
    `tablesdb.${databaseId}.tables.${tableId}.rows.*.create`, // nom des événements TablesDB
    `databases.${databaseId}.tables.${tableId}.rows.*.create`, // ancien nom, selon la version du serveur
  ];
  const fnBase = {
    functionId: 'purge',
    name: 'Purge Cassette',
    runtime: sdk.Runtime.Node22,
    execute: [],
    schedule: '0 3 * * *', // chaque nuit à 3 h (UTC)
    timeout: 300,
    entrypoint: 'src/main.js',
    scopes: ['rows.read', 'rows.write', 'files.read', 'files.write'],
  };
  // Le plan gratuit peut refuser la planification (cron) : la purge reste alors déclenchée
  // à chaque nouvel extrait ou fichier, ce qui suffit à appliquer les règles.
  let saved = false;
  let withSchedule = true;
  for (let i = 0; i < rowEvents.length && !saved; ) {
    const fn = { ...fnBase, events: [rowEvents[i], fileEvent], schedule: withSchedule ? fnBase.schedule : '' };
    try {
      if (!(await ensure('Fonction « purge »', () => functions.create(fn), () => functions.get({ functionId: 'purge' })))) await functions.update(fn);
      console.log(`✓ Purge déclenchée par : ${fn.events.join(', ')}${withSchedule ? ' + chaque nuit' : ''}`);
      if (!withSchedule) console.log('  (pas de passage nocturne : ton plan Appwrite n\'autorise pas la planification)');
      saved = true;
    } catch (e) {
      if (withSchedule && /cron|schedule/i.test(e.message)) withSchedule = false; // on réessaie sans planification
      else if (/event/i.test(e.message)) i++; // nom d'événement refusé : forme suivante
      else throw e;
    }
  }
  if (!saved) throw new Error('Le serveur refuse les événements de la purge (voir docs/APPWRITE.md).');
  const archive = packFunction();
  const dep = await functions.createDeployment({ functionId: 'purge', code: InputFile.fromPath(archive, 'purge.tar.gz'), activate: true, entrypoint: 'src/main.js' });
  console.log(`✓ Code de la purge envoyé (déploiement ${dep.$id}, activation automatique après le build)`);

  console.log('\nC\'est prêt. Mets l\'endpoint et l\'ID du projet dans src/appwrite-config.js.');
})().catch((e) => {
  console.error(`✗ ${e.message}`);
  process.exit(1);
});
