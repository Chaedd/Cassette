'use strict';

// Fonction Appwrite « purge » : applique les règles de Cassette côté serveur.
// Déclenchée à chaque nouvel extrait ou nouveau fichier (événements), et chaque nuit (planification).
//
//   - un extrait ou un fichier doit être privé à un seul compte : read("user:X") et, au plus,
//     update/delete pour ce même compte. Sinon il est supprimé (empêche d'injecter des entrées
//     visibles par tous, par exemple avec la permission « any », en appelant l'API directement)
//   - 5 extraits maximum par compte (les plus anciens sont supprimés)
//   - tout extrait de plus de 30 jours est supprimé
//   - fichiers : ceux d'un extrait gardé sont conservés ; un fichier « en cours d'envoi » (pas encore
//     d'extrait) a 1 h de grâce, limité à 2 par compte ; tout le reste est supprimé
//
// Aucune dépendance : appels REST avec la clé dynamique fournie par Appwrite à la fonction.

const MAX_ITEMS = Number(process.env.MAX_ITEMS || 5);
const MAX_AGE_DAYS = Number(process.env.MAX_AGE_DAYS || 30);
const MAX_PENDING_FILES = Number(process.env.MAX_PENDING_FILES || 2);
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
    if (res.status === 204 || (method === 'DELETE' && res.status === 404)) return null; // déjà supprimé
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${apiPath} : ${data?.message || res.status}`);
    return data;
  };
}

// Parcourt toutes les pages d'une liste (lignes ou fichiers), du plus récent au plus ancien
async function listAll(api, apiPath, key) {
  const all = [];
  let cursor = null;
  for (;;) {
    const queries = [q('orderDesc', '$createdAt'), q('limit', undefined, [100])];
    if (cursor) queries.push(q('cursorAfter', undefined, [cursor]));
    const page = await api('GET', apiPath, queries);
    const items = page?.[key] || [];
    all.push(...items);
    if (items.length < 100) return all;
    cursor = items[items.length - 1].$id;
  }
}

// Propriétaire unique d'un élément, ou null s'il est partagé, public ou mal formé
function soleOwner(item) {
  const perms = item?.$permissions;
  if (!Array.isArray(perms) || !perms.length) return null;
  let owner = null;
  for (const p of perms) {
    const m = /^(read|update|delete)\("user:([^"]+)"\)$/.exec(p);
    if (!m) return null; // any, users, guests, team:…, label:…
    if (owner && owner !== m[2]) return null; // plusieurs comptes
    owner = m[2];
  }
  return perms.includes(`read("user:${owner}")`) ? owner : null;
}

async function purge({ endpoint, project, key, now = Date.now(), log = console.log }) {
  const api = makeApi(endpoint, project, key);
  const rowsPath = `/tablesdb/${DB}/tables/${TABLE}/rows`;
  const filesPath = `/storage/buckets/${BUCKET}/files`;
  const cutoff = now - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  const stats = { rows: 0, deletedRows: 0, files: 0, deletedFiles: 0, rejected: 0, users: 0 };

  // 1. Extraits
  const rows = await listAll(api, rowsPath, 'rows');
  stats.rows = rows.length;
  const perUser = new Map();
  const keptFiles = new Map(); // fileId -> comptes dont un extrait gardé pointe vers ce fichier
  for (const row of rows) {
    const owner = soleOwner(row);
    const rank = owner ? perUser.get(owner) || 0 : 0;
    const keep = owner && rank < MAX_ITEMS && Date.parse(row.$createdAt) >= cutoff;
    if (!keep) {
      if (!owner) stats.rejected++;
      await api('DELETE', `${rowsPath}/${row.$id}`);
      stats.deletedRows++;
    } else {
      perUser.set(owner, rank + 1);
      if (row.file_id) keptFiles.set(row.file_id, (keptFiles.get(row.file_id) || new Set()).add(owner));
    }
  }
  stats.users = perUser.size;

  // 2. Fichiers
  const files = await listAll(api, filesPath, 'files');
  stats.files = files.length;
  const pendingPerUser = new Map();
  for (const f of files) {
    const owner = soleOwner(f);
    let keep = false;
    if (owner && keptFiles.get(f.$id)?.has(owner)) keep = true; // fichier d'un extrait gardé de son propriétaire
    else if (owner && now - Date.parse(f.$createdAt) < ORPHAN_GRACE_MS) {
      const n = pendingPerUser.get(owner) || 0; // envoi en cours : 2 au plus par compte
      if (n < MAX_PENDING_FILES) {
        pendingPerUser.set(owner, n + 1);
        keep = true;
      }
    }
    if (!keep) {
      if (!owner) stats.rejected++;
      await api('DELETE', `${filesPath}/${f.$id}`);
      stats.deletedFiles++;
    }
  }

  log(`Purge Cassette : ${JSON.stringify(stats)}`);
  return stats;
}

module.exports = async ({ req, res, log, error }) => {
  try {
    const summary = await purge({
      endpoint: process.env.APPWRITE_FUNCTION_API_ENDPOINT,
      project: process.env.APPWRITE_FUNCTION_PROJECT_ID,
      key: req.headers['x-appwrite-key'],
      log,
    });
    return res.json({ ok: true, trigger: req.headers['x-appwrite-trigger'] || 'manuel', ...summary });
  } catch (e) {
    error(e.message);
    return res.json({ ok: false, error: e.message }, 500);
  }
};

module.exports.purge = purge; // pour les tests
module.exports.soleOwner = soleOwner;
