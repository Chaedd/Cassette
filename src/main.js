'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const media = require('./media');

const workRoot = path.join(app.getPath('temp'), 'cassette');
let win = null;
let current = null; // { dir, file, info }
let job = null; // AbortController de la tâche en cours
const exported = new Set();
const lastDir = {};

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 880,
    minWidth: 760,
    minHeight: 600,
    backgroundColor: '#ebe1d4',
    autoHideMenuBar: true,
    title: 'Cassette',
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

handle('source:load', async (url) => {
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
    const file = await media.download(parsed.href, dir, { signal, onProgress: (p) => send('download', p.percent, { part: p.part }) });
    send('analyse');
    const peaks = await media.peaks(file, { signal });

    if (current) fs.rmSync(current.dir, { recursive: true, force: true });
    current = { dir, file, info };
    return { info, fileUrl: pathToFileURL(file).href, peaks };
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
};

handle('clip:export', async ({ start, end, format, duration }) => {
  if (!current) throw new Error('Aucune source chargée.');
  if (!FILTERS[format]) throw new Error('Format inconnu.');
  start = Number(start);
  end = Number(end);
  if (!(start >= 0 && end > start + 0.05)) throw new Error('Sélection invalide.');

  const full = start < 0.05 && Math.abs(end - (Number(duration) || current.info.duration)) < 0.1;
  const base = sanitize(current.info.title) + (full ? '' : ` (${stamp(start)}-${stamp(end)})`);
  const kind = format === 'mp4' ? 'videos' : 'music';
  const dir = lastDir[kind] || app.getPath(kind);

  const res = await dialog.showSaveDialog(win, {
    title: 'Exporter',
    defaultPath: path.join(dir, `${base}.${format}`),
    filters: [FILTERS[format]],
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  lastDir[kind] = path.dirname(res.filePath);

  const { signal } = startJob();
  send('export', 0);
  await media.exportClip(
    { src: current.file, out: res.filePath, start, end, format, title: current.info.title, artist: current.info.uploader },
    { signal, onProgress: (p) => send('export', p) },
  );
  exported.add(res.filePath);
  return { path: res.filePath };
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

app.whenReady().then(() => {
  fs.rmSync(workRoot, { recursive: true, force: true });
  const canUpdate = setupBinaries();
  setupUpdater();
  createWindow();
  if (canUpdate && !process.env.CASSETTE_NO_UPDATE) media.updateYtdlp().then((msg) => console.log('[yt-dlp]', msg));
});

app.on('window-all-closed', () => app.quit());

app.on('will-quit', () => {
  job?.abort();
  try {
    fs.rmSync(workRoot, { recursive: true, force: true });
  } catch {
    /* fichier encore verrouillé : sera nettoyé au prochain lancement */
  }
});
