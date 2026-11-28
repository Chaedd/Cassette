'use strict';

// Fonction Appwrite planifiée (chaque nuit) : applique les règles de conservation de
// Cassette côté serveur, y compris pour les comptes qui n'ouvrent plus l'app.
//   - 5 extraits maximum par compte (les plus anciens sont supprimés)
//   - tout extrait de plus de 30 jours est supprimé
//   - les fichiers orphelins (sans extrait associé) sont supprimés
// Aucune dépendance : appels REST avec la clé dynamique fournie par Appwrite.

const MAX_ITEMS = Number(process.env.MAX_ITEMS || 5);
const MAX_AGE_DAYS = Number(process.env.MAX_AGE_DAYS || 30);
const DB = 'cassette';
const TABLE = 'clips';
const BUCKET = 'exports';
const ORPHAN_GRACE_MS = 60 * 60 * 1000; // laisse 1 h à un envoi en cours

const q = (method, attribute, values) => JSON.stringify({ method, attribute, values });

function makeApi(endpoint, project, key) {
  return async (method, apiPath, queries = []) => {
    const url = new URL(endpoint.replace(/\/+$/, '') + apiPath);
    queries.forEach((v, i) => url.searchParams.append(`queries[${i}]`, v));
    const res = await fetch(url, { method, headers: { 'X-Appwrite-Project': project, 'X-Appwrite-Key': key, accept: 'application/json' } });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${apiPath} : ${data?.message || res.status}`);
    return data;
  };
}

// Parcourt toutes les pages d'une liste (lignes ou fichiers)
async function listAll(api, apiPath, key, extra = []) {
  const all = [];
  let cursor = null;
  for (;;) {
    const queries = [...extra, q('limit', undefined, [100])];
    if (cursor) queries.push(q('cursorAfter', undefined, [cursor]));
    const page = await api('GET', apiPath, queries);
    const items = page?.[key] || [];
    all.push(...items);
    if (items.length < 100) return all;
    cursor = items[items.length - 1].$id;
  }
}

const ownerOf = (row) => {
  for (const p of row.$permissions || []) {
    const m = /^read\("user:([^"]+)"\)$/.exec(p);
    if (m) return m[1];
  }
  return null;
};

async function purge({ endpoint, project, key, now = Date.now(), log = console.log }) {
  const api = makeApi(endpoint, project, key);
  const rowsPath = `/tablesdb/${DB}/tables/${TABLE}/rows`;
  const filesPath = `/storage/buckets/${BUCKET}/files`;
  const cutoff = now - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

  // 1. Extraits : trop vieux, ou au-delà des 5 plus récents du compte
  const rows = await listAll(api, rowsPath, 'rows', [q('orderDesc', '$createdAt')]);
  const perUser = new Map();
  const keptFiles = new Set();
  let deletedRows = 0;
  for (const row of rows) {
    const owner = ownerOf(row) || 'inconnu';
    const rank = perUser.get(owner) || 0;
    const tooOld = Date.parse(row.$createdAt) < cutoff;
    if (tooOld || rank >= MAX_ITEMS) {
      await api('DELETE', `${rowsPath}/${row.$id}`);
      deletedRows++;
    } else {
      perUser.set(owner, rank + 1);
      if (row.file_id) keptFiles.add(row.file_id);
    }
  }

  // 2. Fichiers qui ne correspondent plus à un extrait gardé
  const files = await listAll(api, filesPath, 'files');
  let deletedFiles = 0;
  for (const f of files) {
    if (keptFiles.has(f.$id)) continue;
    if (now - Date.parse(f.$createdAt) < ORPHAN_GRACE_MS) continue;
    await api('DELETE', `${filesPath}/${f.$id}`);
    deletedFiles++;
  }

  const summary = { rows: rows.length, deletedRows, files: files.length, deletedFiles, users: perUser.size };
  log(`Purge Cassette : ${JSON.stringify(summary)}`);
  return summary;
}

module.exports = async ({ req, res, log, error }) => {
  try {
    const summary = await purge({
      endpoint: process.env.APPWRITE_FUNCTION_API_ENDPOINT,
      project: process.env.APPWRITE_FUNCTION_PROJECT_ID,
      key: req.headers['x-appwrite-key'],
      log,
    });
    return res.json({ ok: true, ...summary });
  } catch (e) {
    error(e.message);
    return res.json({ ok: false, error: e.message }, 500);
  }
};

module.exports.purge = purge; // pour les tests
