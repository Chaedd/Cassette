'use strict';

// Compte (Discord / Google via Appwrite) et historique des extraits.
// Connexion : le navigateur par défaut ouvre l'OAuth Appwrite, qui renvoie un jeton
// à usage unique sur un petit serveur local (http://localhost:53682/callback).
// Ce jeton est échangé contre une session, gardée chiffrée sur le disque.

const { app, shell, safeStorage } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./appwrite-config');

const CALLBACK_PORT = 53682;
const CALLBACK = `http://localhost:${CALLBACK_PORT}/callback`;
const PROVIDERS = ['discord', 'google'];
const SCOPES = { discord: ['identify', 'email'] };

let onChange = () => {};
let pending = null; // connexion en cours : { servers, timer, reject }
let store = {}; // { cookies, user: { id, name, provider } }

/* ---------- Stockage chiffré (safeStorage = DPAPI sous Windows) ---------- */

const storeFile = () => path.join(app.getPath('userData'), 'session.bin');

// Fonctions asynchrones de safeStorage (les versions synchrones sont dépréciées).
// Une session chiffrée par l'ancienne version se relit sans problème.
let ready = Promise.resolve(); // chargement de la session au démarrage
let writing = Promise.resolve(); // écritures enchaînées, jamais en parallèle

async function loadStore() {
  let buf;
  try {
    buf = await fs.promises.readFile(storeFile());
  } catch {
    store = {};
    return;
  }
  try {
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(buf);
      store = JSON.parse(result);
      if (shouldReEncrypt) saveStore(); // clé renouvelée par le système : on rechiffre
      return;
    }
  } catch {
    /* fichier en clair (chiffrement indisponible à l'écriture) : lecture ci-dessous */
  }
  try {
    store = JSON.parse(buf.toString('utf8'));
  } catch {
    store = {};
  }
}

function saveStore() {
  const txt = JSON.stringify(store);
  writing = writing
    .then(async () => {
      const data = (await safeStorage.isAsyncEncryptionAvailable()) ? await safeStorage.encryptStringAsync(txt) : Buffer.from(txt);
      await fs.promises.mkdir(path.dirname(storeFile()), { recursive: true });
      await fs.promises.writeFile(storeFile(), data);
    })
    .catch(() => {
      /* session non gardée : il faudra se reconnecter au prochain lancement */
    });
  return writing;
}

function clearSession() {
  const had = !!store.user;
  store = {};
  writing = writing.then(() => fs.promises.rm(storeFile(), { force: true })).catch(() => {});
  if (had) onChange(describe());
}

/* ---------- API REST Appwrite ---------- */

const configured = () => !!(config.endpoint && config.projectId);

// Même format que le SDK : tableaux aplatis en clé[0], clé[1]…
function flatten(data, prefix = '') {
  let out = {};
  for (const [k, v] of Object.entries(data)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) out = { ...out, ...flatten(v, key) };
    else out[key] = v;
  }
  return out;
}

// Les cookies de session reviennent soit dans X-Fallback-Cookies, soit en Set-Cookie
function captureCookies(res) {
  let jar = null;
  const fallback = res.headers.get('x-fallback-cookies');
  if (fallback) {
    try {
      jar = JSON.parse(fallback);
    } catch {
      /* ignoré */
    }
  }
  if (!jar) {
    for (const c of res.headers.getSetCookie?.() || []) {
      const m = /^(a_session_[^=]+)=([^;]*)/.exec(c);
      if (m && m[2]) (jar ||= {})[m[1]] = m[2];
    }
  }
  if (jar && Object.keys(jar).length) store.cookies = JSON.stringify(jar);
}

// body : objet (JSON) ou FormData (envoi de fichier). raw : renvoie la réponse brute (téléchargement).
async function request(method, apiPath, { body, query, headers: extra, raw = false } = {}) {
  const url = new URL(config.endpoint.replace(/\/+$/, '') + apiPath);
  for (const [k, v] of Object.entries(flatten(query || {}))) url.searchParams.append(k, v);
  const headers = { 'X-Appwrite-Project': config.projectId, accept: 'application/json', ...extra };
  if (store.cookies) headers['X-Fallback-Cookies'] = store.cookies;
  const isForm = body instanceof FormData;
  if (body && !isForm) headers['content-type'] = 'application/json';

  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
  } catch {
    throw new Error('Serveur injoignable (connexion internet ?).');
  }
  captureCookies(res);
  if (raw && res.ok) return res;
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && store.user) {
      clearSession();
      throw new Error('Session expirée, reconnecte-toi.');
    }
    throw new Error(data?.message || `Erreur Appwrite (${res.status})`);
  }
  return data;
}

/* ---------- État ---------- */

function describe() {
  if (!configured()) return { configured: false, user: null };
  const u = store.user;
  return { configured: true, user: u ? { name: u.name, avatar: '', provider: u.provider } : null };
}

function init(cb) {
  onChange = cb;
  if (!configured()) return;
  ready = loadStore().then(() => {
    // Vérifie en arrière-plan que la session est toujours valide, puis applique les règles de conservation
    if (store.user) request('GET', '/account').then(() => enforceRetention()).catch(() => {});
  });
}

async function state() {
  await ready;
  return describe();
}

async function requireUser() {
  if (!configured()) throw new Error('Synchronisation non configurée.');
  await ready;
  if (!store.user) throw new Error('Connecte-toi pour retrouver ton historique.');
}

/* ---------- Connexion ---------- */

function cancelLogin(reason) {
  if (!pending) return;
  const p = pending;
  pending = null;
  clearTimeout(p.timer);
  p.servers.forEach((s) => s.close());
  if (reason) p.reject(reason);
}

function callbackPage(ok, msg) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Cassette</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#ebe1d4;font:15px/1.5 'Cascadia Mono',Consolas,monospace;color:#5b2a3c">
<div style="width:min(420px,90vw);background:#f6efe4;border:2px solid #5b2a3c;border-radius:10px;box-shadow:5px 5px 0 #5b2a3c;overflow:hidden">
<div style="background:${ok ? '#9fd8a8' : '#e5683c'};border-bottom:2px solid #5b2a3c;padding:6px 12px;font-weight:700">${ok ? 'Connexion.exe' : 'Oups.exe'}</div>
<div style="padding:22px 20px"><p style="margin:0 0 6px;font-size:20px;font-weight:700">${ok ? 'C\'est bon !' : 'Connexion impossible'}</p>
<p style="margin:0">${ok ? 'Tu peux fermer cet onglet et revenir sur Cassette.' : esc(msg)}</p></div></div></body></html>`;
}

async function finishLogin(userId, secret, provider) {
  store = {};
  await request('POST', '/account/sessions/token', { body: { userId, secret } });
  if (!store.cookies) throw new Error('Session non reçue du serveur.');
  const account = await request('GET', '/account');
  store.user = { id: account.$id, name: account.name || account.email || 'Mon compte', provider };
  await saveStore();
  onChange(describe());
}

async function login(provider) {
  if (!configured()) throw new Error('Synchronisation non configurée.');
  if (!PROVIDERS.includes(provider)) throw new Error('Fournisseur inconnu.');
  cancelLogin(Object.assign(new Error('Annulé'), { canceled: true }));

  const done = new Promise((resolve, reject) => {
    const handler = async (req, res) => {
      const u = new URL(req.url, CALLBACK);
      if (u.pathname !== '/callback') {
        res.writeHead(404).end();
        return;
      }
      const userId = u.searchParams.get('userId');
      const secret = u.searchParams.get('secret');
      let error = null;
      if (userId && secret) {
        try {
          await finishLogin(userId, secret, provider);
        } catch (e) {
          error = e.message;
        }
      } else {
        error = u.searchParams.get('error') ? `Refusé par ${provider === 'discord' ? 'Discord' : 'Google'}.` : 'Connexion annulée.';
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(callbackPage(!error, error));
      cancelLogin();
      if (error) reject(new Error(error));
      else resolve();
    };
    // « localhost » peut viser IPv4 ou IPv6 selon le navigateur : on écoute les deux.
    const servers = [];
    let failed = 0;
    for (const host of ['127.0.0.1', '::1']) {
      const s = http.createServer(handler);
      s.on('error', (e) => {
        if (++failed === 2 || (host === '127.0.0.1' && e.code === 'EADDRINUSE')) {
          cancelLogin();
          reject(e.code === 'EADDRINUSE' ? new Error(`Le port ${CALLBACK_PORT} est déjà utilisé par une autre application.`) : e);
        }
      });
      s.listen(CALLBACK_PORT, host);
      servers.push(s);
    }
    const timer = setTimeout(() => cancelLogin(new Error('Connexion expirée, réessaie.')), 5 * 60 * 1000);
    pending = { servers, timer, reject };
  });
  done.catch(() => {}); // évite un rejet non géré si l'ouverture échoue avant l'attente

  const url = new URL(`${config.endpoint.replace(/\/+$/, '')}/account/tokens/oauth2/${provider}`);
  const params = { project: config.projectId, success: CALLBACK, failure: `${CALLBACK}?error=1`, ...(SCOPES[provider] ? { scopes: SCOPES[provider] } : {}) };
  for (const [k, v] of Object.entries(flatten(params))) url.searchParams.append(k, v);
  await shell.openExternal(url.toString());
  await done;
  return describe();
}

async function logout() {
  cancelLogin(Object.assign(new Error('Annulé'), { canceled: true }));
  await ready;
  if (store.user) await request('DELETE', '/account/sessions/current').catch(() => {});
  clearSession();
  await writing;
  return describe();
}


/* ---------- Historique + fichiers ---------- */

const rowsPath = () => `/tablesdb/${config.databaseId}/tables/${config.tableId}/rows`;
const filesPath = () => `/storage/buckets/${config.bucketId}/files`;
const CHUNK = 5 * 1024 * 1024; // Appwrite reçoit les gros fichiers par morceaux de 5 Mo
const DAY = 24 * 60 * 60 * 1000;
const q = (method, attribute, values) => JSON.stringify({ method, attribute, values });
const ownerPerms = () => {
  const me = `user:${store.user.id}`;
  return [`read("${me}")`, `delete("${me}")`];
};
const newId = () => require('node:crypto').randomBytes(10).toString('hex');

// Envoi d'un fichier (≤ 20 Mo) en morceaux de 5 Mo, comme le SDK officiel.
async function uploadFile(filePath, onProgress) {
  const size = fs.statSync(filePath).size;
  const fileId = newId();
  const name = path.basename(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    for (let start = 0; start < size || start === 0; start += CHUNK) {
      const end = Math.min(start + CHUNK, size);
      const buf = Buffer.alloc(end - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      const form = new FormData();
      form.append('fileId', fileId);
      form.append('file', new Blob([buf]), name);
      for (const p of ownerPerms()) form.append('permissions[]', p);
      const headers = {};
      if (size > CHUNK) headers['content-range'] = `bytes ${start}-${end - 1}/${size}`;
      if (start > 0) headers['x-appwrite-id'] = fileId;
      await request('POST', filesPath(), { body: form, headers });
      onProgress?.(end / size);
      if (end >= size) break;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { fileId, name, size };
}

async function deleteRow(row) {
  if (row.file_id) await request('DELETE', `${filesPath()}/${encodeURIComponent(row.file_id)}`).catch(() => {});
  await request('DELETE', `${rowsPath()}/${encodeURIComponent(row.$id)}`);
}

// Un extrait n'est pris en compte que s'il appartient au compte connecté, et à lui seul.
// Sécurité : n'importe quel compte peut créer via l'API une ligne lisible par tous
// (permission « any ») ; sans ce filtre, elle apparaîtrait dans l'historique des autres
// et compterait dans leurs 5 extraits (au risque d'effacer les leurs).
function isMine(row) {
  if (!store.user || !Array.isArray(row?.$permissions)) return false;
  const me = `user:${store.user.id}`;
  const perms = row.$permissions;
  return perms.includes(`read("${me}")`) && perms.every((p) => /^(read|update|delete)\("([^"]+)"\)$/.exec(p)?.[2] === me);
}

async function fetchRows() {
  const data = await request('GET', rowsPath(), { query: { queries: [q('orderDesc', '$createdAt'), q('limit', undefined, [100])] } });
  return (data?.rows || []).filter(isMine);
}

// Garde les 5 plus récents de moins de 30 jours ; supprime le reste (ligne + fichier).
async function enforceRetention(rows) {
  if (!store.user) return [];
  rows ||= await fetchRows();
  const cutoff = Date.now() - config.maxAgeDays * DAY;
  const keep = [];
  for (const r of rows) {
    if (keep.length < config.maxItems && Date.parse(r.$createdAt) >= cutoff) keep.push(r);
    else await deleteRow(r).catch(() => {});
  }
  return keep;
}

// Enregistre un export : fichier envoyé s'il fait 20 Mo ou moins, sinon seulement le découpage.
async function addClip({ url, videoId, title, uploader, start, end, format, filePath }, onProgress) {
  await ready;
  if (!configured() || !store.user) return { synced: false };
  let file = null;
  let skipped = false;
  if (filePath && fs.existsSync(filePath)) {
    if (fs.statSync(filePath).size <= config.maxFileBytes) file = await uploadFile(filePath, onProgress);
    else skipped = true;
  }
  try {
    await request('POST', rowsPath(), {
      body: {
        rowId: 'unique()',
        data: {
          source_url: url,
          video_id: videoId || null,
          title: String(title).slice(0, 500),
          uploader: uploader ? String(uploader).slice(0, 250) : null,
          start_s: Math.round(start * 1000) / 1000,
          end_s: Math.round(end * 1000) / 1000,
          format,
          file_id: file?.fileId || null,
          file_name: file ? file.name.slice(0, 250) : null,
          file_size: file?.size || null,
        },
        permissions: ownerPerms(),
      },
    });
  } catch (e) {
    if (file) await request('DELETE', `${filesPath()}/${file.fileId}`).catch(() => {});
    throw e;
  }
  await enforceRetention().catch(() => {});
  return { synced: true, uploaded: !!file, tooBig: skipped };
}

async function listClips() {
  await requireUser();
  const rows = await enforceRetention(await fetchRows());
  return rows.map((r) => ({
    id: r.$id,
    source_url: r.source_url,
    title: r.title,
    uploader: r.uploader,
    start_s: r.start_s,
    end_s: r.end_s,
    format: r.format,
    file_id: r.file_id || null,
    file_name: r.file_name || null,
    file_size: r.file_size || null,
    created_at: r.$createdAt,
    expires_at: new Date(Date.parse(r.$createdAt) + config.maxAgeDays * DAY).toISOString(),
  }));
}

async function getRow(id) {
  const row = await request('GET', `${rowsPath()}/${encodeURIComponent(id)}`);
  if (!isMine(row)) throw new Error('Cet extrait n\'appartient pas à ton compte.');
  return row;
}

async function deleteClip(id) {
  await requireUser();
  await deleteRow(await getRow(id));
}

// Télécharge le fichier d'un extrait vers outPath.
async function downloadClip(id, outPath, onProgress) {
  await requireUser();
  const row = await getRow(id);
  if (!row.file_id) throw new Error('Pas de fichier pour cet extrait : utilise « Recouper ».');
  const res = await request('GET', `${filesPath()}/${encodeURIComponent(row.file_id)}/download`, { raw: true });
  const total = Number(res.headers.get('content-length')) || row.file_size || 0;
  const tmp = `${outPath}.part`;
  const out = fs.createWriteStream(tmp);
  let got = 0;
  try {
    for await (const chunk of res.body) {
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      if (total) onProgress?.(Math.min(1, got / total));
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
    fs.renameSync(tmp, outPath);
  } catch (e) {
    out.destroy();
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return outPath;
}

async function clipInfo(id) {
  await requireUser();
  const r = await getRow(id);
  return { title: r.title, format: r.format, file_name: r.file_name };
}

module.exports = { init, state, login, logout, addClip, listClips, deleteClip, downloadClip, clipInfo, limits: config };
