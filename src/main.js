'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const media = require('./media');
const cloud = require('./cloud');

const workRoot = path.join(app.getPath('temp'), 'cassette');
let win = null;
let current = null; // { dir, file, info }
let job = null; // AbortController de la tâche en cours
const exported = new Set();
const lastDir = {};

function createWindow() {
  // Large au lancement (éditeur + colonne historique), sans dépasser l'écran
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1520, sw - 40),
    height: Math.min(920, sh - 40),
    center: true,
    minWidth: 760,
    minHeight: 600,
    backgroundColor: '#ebe1d4',
    autoHideMenuBar: true,
    title: 'Cassette',
    icon: path.join(__dirname, 'renderer', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => (win = null));
}

const send = (stage, percent = null, extra = {}) => win?.webContents.send('progress', { stage, percent, ...extra });

function startJob() {
  job?.abort();
  job = new AbortController();
  return job;
}

// Les erreurs passent en { ok:false } pour garder des messages propres côté interface.
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, ...(await fn(...args)) };
    } catch (err) {
      return { ok: false, canceled: !!err.canceled, error: err.message || String(err) };
    }
  });
}

function sanitize(name) {
  return (name || 'clip').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'clip';
}

function stamp(t) {
  const s = Math.round(t);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

handle('tools:check', () => media.checkTools());

const QUALITIES = ['max', '1080', '720'];

handle('source:load', async (url, quality = '1080') => {
  quality = QUALITIES.includes(String(quality)) ? String(quality) : '1080';
  let parsed;
  try {
    parsed = new URL(String(url).trim());
  } catch {
    throw new Error('Lien invalide.');
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('Le lien doit commencer par http(s)://');

  const { signal } = startJob();
  send('info');
  const info = await media.getInfo(parsed.href, { signal });

  fs.mkdirSync(workRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(workRoot, 'src-'));
  try {
    send('download', 0);
    const file = await media.download(parsed.href, dir, { signal, quality, onProgress: (p) => send('download', p.percent, { part: p.part }) });
    send('analyse');
    const [peaks, src] = await Promise.all([media.peaks(file, { signal }), media.probe(file)]);
    const ext = path.extname(file).slice(1).toLowerCase();

    // L'ancienne source peut encore être ouverte par le lecteur : nettoyage sans bloquer (sinon à la fermeture)
    if (current) fs.rm(current.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }, () => {});
    current = { dir, file, info, src: { ...src, ext } };
    return { info, fileUrl: pathToFileURL(file).href, peaks, source: { ...src, ext } };
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
});

handle('job:cancel', () => {
  job?.abort();
  return {};
});

const FILTERS = {
  mp3: { name: 'Audio MP3', extensions: ['mp3'] },
  wav: { name: 'Audio WAV', extensions: ['wav'] },
  mp4: { name: 'Vidéo MP4', extensions: ['mp4'] },
  gif: { name: 'GIF animé', extensions: ['gif'] },
  original: { name: 'Vidéo originale', extensions: [] }, // extension = celle de la source
};
// Extension réelle d'un format (Original garde le conteneur de la source : webm, mp4, mkv)
const extOf = (format, srcExt) => (format === 'original' ? srcExt || 'mp4' : format);
const filterOf = (format, ext) => ({ name: FILTERS[format].name, extensions: [ext] });
// Dossier proposé par défaut selon le format
const kindOf = (format) => ({ mp4: 'videos', original: 'videos', gif: 'pictures' })[format] || 'music';

handle('clip:export', async ({ start, end, format, duration, maxMb }) => {
  if (!current) throw new Error('Aucune source chargée.');
  if (!FILTERS[format]) throw new Error('Format inconnu.');
  start = Number(start);
  end = Number(end);
  if (!(start >= 0 && end > start + 0.05)) throw new Error('Sélection invalide.');
  // Poids maximum demandé (en Mo), facultatif
  let maxBytes = null;
  if (maxMb != null && maxMb !== '') {
    const mb = Number(maxMb);
    if (!(mb >= 0.01 && mb <= 4000)) throw new Error('Poids max invalide (entre 0,01 et 4000 Mo).');
    maxBytes = Math.floor(mb * 1024 * 1024);
  }

  const full = start < 0.05 && Math.abs(end - (Number(duration) || current.info.duration)) < 0.1;
  const base = sanitize(current.info.title) + (full ? '' : ` (${stamp(start)}-${stamp(end)})`);
  const kind = kindOf(format);
  const dir = lastDir[kind] || app.getPath(kind);
  const ext = extOf(format, current.src?.ext);
  if (format === 'original') maxBytes = null; // copie sans réencodage : le poids est celui de la source

  const res = await dialog.showSaveDialog(win, {
    title: 'Exporter',
    defaultPath: path.join(dir, `${base}.${ext}`),
    filters: [filterOf(format, ext)],
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  // ffmpeg choisit le conteneur d'après l'extension : on force celle du format choisi
  if (path.extname(res.filePath).toLowerCase() !== `.${ext}`) res.filePath += `.${ext}`;
  lastDir[kind] = path.dirname(res.filePath);

  const { signal } = startJob();
  send('export', 0);
  const result = await media.exportClip(
    { src: current.file, out: res.filePath, start, end, format, title: current.info.title, artist: current.info.uploader, maxBytes, hdr: !!current.src?.hdr, full },
    { signal, onProgress: (p) => send('export', p) },
  );
  exported.add(res.filePath);

  // Historique cloud (si connecté) : un échec n'annule pas l'export
  let sync = { synced: false };
  try {
    sync = await cloud.addClip(
      { url: current.info.url, videoId: current.info.id, title: current.info.title, uploader: current.info.uploader, start, end, format, filePath: res.filePath },
      (p) => send('upload', p),
    );
  } catch (e) {
    sync = { synced: false, syncError: e.message };
  }
  return { path: res.filePath, size: result.size, reached: result.reached, maxBytes, ...sync };
});

/* ---------- Compte et historique ---------- */

handle('auth:state', () => cloud.state());
handle('auth:login', (provider) => cloud.login(provider));
handle('auth:logout', () => cloud.logout());
handle('history:list', async () => ({ clips: await cloud.listClips() }));
handle('history:delete', async (id) => {
  await cloud.deleteClip(String(id));
  return {};
});
handle('history:download', async (id) => {
  const info = await cloud.clipInfo(String(id));
  const format = FILTERS[info.format] ? info.format : 'mp3';
  const ext = format === 'original' ? (path.extname(info.file_name || '').slice(1).toLowerCase() || 'mp4') : format;
  const kind = kindOf(format);
  const name = sanitize(info.file_name ? path.parse(info.file_name).name : info.title);
  const res = await dialog.showSaveDialog(win, {
    title: 'Télécharger',
    defaultPath: path.join(lastDir[kind] || app.getPath(kind), `${name}.${ext}`),
    filters: [filterOf(format, ext)],
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  if (path.extname(res.filePath).toLowerCase() !== `.${ext}`) res.filePath += `.${ext}`;
  lastDir[kind] = path.dirname(res.filePath);
  send('fetch', 0);
  await cloud.downloadClip(String(id), res.filePath, (p) => send('fetch', p));
  exported.add(res.filePath);
  return { path: res.filePath };
});
handle('history:limits', () => {
  const { maxItems, maxFileBytes, maxAgeDays } = cloud.limits;
  return { maxItems, maxFileMb: Math.round(maxFileBytes / 1024 / 1024), maxAgeDays };
});

/* ---------- Mises à jour de l'app (releases GitHub via electron-updater) ---------- */

let updater = null;

function setupUpdater() {
  const feed = process.env.CASSETTE_UPDATE_URL; // serveur local pour tester
  if (!app.isPackaged && !feed) return;
  ({ autoUpdater: updater } = require('electron-updater'));
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  if (feed) {
    updater.setFeedURL({ provider: 'generic', url: feed });
    updater.forceDevUpdateConfig = true;
  }
  const sendU = (state, extra = {}) => win?.webContents.send('update', { state, ...extra });
  updater.on('update-available', (i) => sendU('available', { version: i.version }));
  updater.on('update-not-available', () => sendU('none', { version: app.getVersion() }));
  updater.on('download-progress', (p) => sendU('downloading', { percent: p.percent / 100 }));
  updater.on('update-downloaded', (i) => sendU('ready', { version: i.version }));
  updater.on('error', (e) => sendU('error', { error: (e?.message || String(e)).split('\n')[0] }));
}

handle('app:version', () => ({ version: app.getVersion() }));

handle('update:check', async () => {
  if (!updater) return { disabled: true };
  await updater.checkForUpdates();
  return {};
});

handle('update:download', async () => {
  if (!updater) return { disabled: true };
  await updater.downloadUpdate();
  return {};
});

handle('update:install', () => {
  if (!updater) return { disabled: true };
  job?.abort();
  setImmediate(() => updater.quitAndInstall(true, true)); // installation silencieuse puis relance
  return {};
});

handle('file:reveal', (p) => {
  if (exported.has(p)) shell.showItemInFolder(p);
  return {};
});

// Binaires embarqués : resources/bin une fois installé, ./bin en développement.
// yt-dlp est recopié dans le dossier utilisateur pour pouvoir se mettre à jour
// (le dossier d'installation n'est pas modifiable).
function setupBinaries() {
  const bundled = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, '..', 'bin');
  const ffmpeg = path.join(bundled, 'ffmpeg.exe');
  const bundledYtdlp = path.join(bundled, 'yt-dlp.exe');
  const userYtdlp = path.join(app.getPath('userData'), 'bin', 'yt-dlp.exe');

  let ytdlp = null;
  if (fs.existsSync(bundledYtdlp)) {
    try {
      // Recopie si absent, ou si l'app a été mise à jour avec un yt-dlp plus récent
      if (!fs.existsSync(userYtdlp) || fs.statSync(bundledYtdlp).mtimeMs > fs.statSync(userYtdlp).mtimeMs) {
        fs.mkdirSync(path.dirname(userYtdlp), { recursive: true });
        fs.copyFileSync(bundledYtdlp, userYtdlp);
      }
      ytdlp = userYtdlp;
    } catch {
      ytdlp = bundledYtdlp;
    }
  }
  media.configure({ ytdlp, ffmpeg: fs.existsSync(ffmpeg) ? ffmpeg : null });
  return ytdlp === userYtdlp;
}

// Une seule fenêtre Cassette : un second lancement ramène la fenêtre existante au premier plan
// (deux instances partageraient le dossier temporaire et pourraient effacer les fichiers de l'autre).
const isPrimary = app.requestSingleInstanceLock();
if (!isPrimary) app.quit();
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

// Nettoyage des fichiers temporaires d'une session précédente, sans jamais bloquer le démarrage
// (un fichier peut rester verrouillé par l'antivirus ou un lecteur).
function cleanWorkRoot() {
  try {
    fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 2 });
  } catch {
    /* sera retenté au prochain lancement */
  }
}

app.whenReady().then(() => {
  if (!isPrimary) return;
  cleanWorkRoot();
  const canUpdate = setupBinaries();
  setupUpdater();
  cloud.init((s) => win?.webContents.send('auth', s));
  createWindow();
  if (canUpdate && !process.env.CASSETTE_NO_UPDATE) media.updateYtdlp().then((msg) => console.log('[yt-dlp]', msg));
});

app.on('window-all-closed', () => app.quit());

app.on('will-quit', () => {
  if (!isPrimary) return; // ne pas toucher aux fichiers de la fenêtre déjà ouverte
  job?.abort();
  cleanWorkRoot();
});
