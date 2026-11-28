'use strict';

const api = window.cassette;
const $ = (id) => document.getElementById(id);

const els = {
  form: $('importForm'), url: $('url'), importBtn: $('importBtn'),
  status: $('status'), statusText: $('statusText'), statusBar: $('statusBar'), cancelBtn: $('cancelBtn'),
  error: $('error'), toolsWarning: $('toolsWarning'),
  empty: $('empty'), editor: $('editor'), video: $('video'),
  title: $('title'), uploader: $('uploader'), totalTime: $('totalTime'),
  wave: $('wave'), playBtn: $('playBtn'), clock: $('clock'), loop: $('loop'),
  startInput: $('startInput'), endInput: $('endInput'), setStart: $('setStart'), setEnd: $('setEnd'),
  selLen: $('selLen'), exportBtn: $('exportBtn'), resetBtn: $('resetBtn'),
  exportDone: $('exportDone'), exportPath: $('exportPath'), revealBtn: $('revealBtn'),
};

const MIN_SEL = 0.1;
const state = { duration: 0, start: 0, end: 0, peaks: [], busy: false, lastExport: null, drag: null, pendingCut: null };
const video = els.video;

/* ---------- Temps ---------- */

function fmt(t, decimals = 1) {
  const f = 10 ** decimals;
  const total = Math.round(Math.max(0, t) * f);
  const h = Math.floor(total / (3600 * f));
  const m = Math.floor((total % (3600 * f)) / (60 * f));
  const s = (total % (60 * f)) / f;
  const ss = s.toFixed(decimals).padStart(decimals ? 3 + decimals : 2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function parseTime(str) {
  const parts = String(str).trim().replace(',', '.').split(':');
  if (!parts.length || parts.length > 3 || parts.some((p) => !/^\d+(\.\d*)?$/.test(p))) return NaN;
  return parts.reduce((acc, p) => acc * 60 + parseFloat(p), 0);
}

/* ---------- Statut / erreurs ---------- */

const STAGES = {
  info: 'Récupération des infos…',
  download: 'Téléchargement…',
  analyse: 'Analyse de l\'audio…',
  export: 'Export…',
  upload: 'Envoi vers ton historique…',
  fetch: 'Téléchargement du fichier…',
};

function showStatus(stage, percent, part) {
  els.status.hidden = false;
  let text = STAGES[stage] || stage;
  if (stage === 'download' && part) text = `Téléchargement (piste ${part + 1})…`;
  if (percent != null) text += ` ${Math.round(percent * 100)} %`;
  els.statusText.textContent = text;
  const bar = els.statusBar.parentElement;
  bar.classList.toggle('indeterminate', percent == null);
  els.statusBar.style.width = percent == null ? '' : `${percent * 100}%`;
}

function hideStatus() { els.status.hidden = true; }

function showError(msg) {
  $('errorText').textContent = msg;
  els.error.hidden = false;
}

$('errorClose').addEventListener('click', () => hideError());

function hideError() { els.error.hidden = true; }

function setBusy(b) {
  state.busy = b;
  els.importBtn.disabled = b;
  els.exportBtn.disabled = b;
}

api.onProgress(({ stage, percent, part }) => {
  if (state.busy) showStatus(stage, percent, part);
});

els.cancelBtn.addEventListener('click', () => api.cancel());

/* ---------- Import ---------- */

els.form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = els.url.value.trim();
  if (!url || state.busy) return;

  hideError();
  setBusy(true);
  showStatus('info', null);
  const r = await api.load(url, quality.value);
  hideStatus();
  setBusy(false);

  if (!r.ok) {
    state.pendingCut = null;
    if (!r.canceled) showError(r.error);
    return;
  }
  openEditor(r);
});

const CODEC_NAMES = { h264: 'H.264', hevc: 'HEVC', vp9: 'VP9', vp8: 'VP8', av1: 'AV1' };

function openEditor({ info, fileUrl, peaks, source }) {
  state.source = source || null;
  $('srcInfo').textContent = source && source.height
    ? [`${source.height}p`, CODEC_NAMES[source.vcodec] || (source.vcodec || '').toUpperCase(), source.hdr ? 'HDR' : ''].filter(Boolean).join(' · ')
    : '';
  video.pause();
  state.peaks = peaks;
  state.duration = info.duration || 0;
  els.title.textContent = info.title;
  els.uploader.textContent = info.uploader;
  els.exportDone.hidden = true;
  if (info.thumbnail) video.poster = info.thumbnail;
  video.src = fileUrl;
  els.empty.hidden = true;
  els.editor.hidden = false;
  setSelection(0, state.duration);
  resizeWave();
}

video.addEventListener('loadedmetadata', () => {
  if (Number.isFinite(video.duration) && video.duration > 0) {
    state.duration = video.duration;
    setSelection(0, state.duration);
  }
  // « Recouper » depuis l'historique : on restaure la sélection et le format
  const cut = state.pendingCut;
  state.pendingCut = null;
  if (cut) {
    setSelection(cut.start, cut.end);
    video.currentTime = cut.start;
    const radio = document.querySelector(`input[name="fmt"][value="${cut.format}"]`);
    if (radio) radio.checked = true;
  }
});

video.addEventListener('error', () => showError('Impossible de lire ce fichier dans l\'aperçu. L\'export peut quand même fonctionner.'));

/* ---------- Sélection ---------- */

function setSelection(start, end) {
  const d = state.duration;
  start = Math.min(Math.max(0, start), Math.max(0, d - MIN_SEL));
  end = Math.max(Math.min(d, end), start + MIN_SEL);
  state.start = start;
  state.end = Math.min(end, d);
  els.startInput.value = fmt(state.start);
  els.endInput.value = fmt(state.end);
  els.startInput.classList.remove('invalid');
  els.endInput.classList.remove('invalid');
  els.selLen.textContent = fmt(state.end - state.start);
  els.totalTime.textContent = fmt(d, 0);
  draw();
}

function bindTimeInput(input, which) {
  const apply = () => {
    const t = parseTime(input.value);
    if (!Number.isFinite(t)) {
      input.classList.add('invalid');
      return;
    }
    if (which === 'start') setSelection(t, Math.max(state.end, t + MIN_SEL));
    else setSelection(Math.min(state.start, t - MIN_SEL), t);
  };
  input.addEventListener('change', apply);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { apply(); input.blur(); }
    if (e.key === 'Escape') { setSelection(state.start, state.end); input.blur(); }
  });
}
bindTimeInput(els.startInput, 'start');
bindTimeInput(els.endInput, 'end');

function markStart() { setSelection(video.currentTime, Math.max(state.end, video.currentTime + MIN_SEL)); }
function markEnd() { setSelection(Math.min(state.start, video.currentTime - MIN_SEL), video.currentTime); }

els.setStart.addEventListener('click', markStart);
els.setEnd.addEventListener('click', markEnd);
els.resetBtn.addEventListener('click', () => setSelection(0, state.duration));

/* ---------- Lecture ---------- */

function togglePlay() {
  if (!state.duration) return;
  if (video.paused) {
    if (video.currentTime < state.start || video.currentTime >= state.end - 0.05) video.currentTime = state.start;
    video.play();
  } else {
    video.pause();
  }
}

els.playBtn.addEventListener('click', togglePlay);
video.addEventListener('click', togglePlay);

let raf = 0;
function tick() {
  if (!video.paused && video.currentTime >= state.end) {
    if (els.loop.checked) video.currentTime = state.start;
    else {
      video.pause();
      video.currentTime = state.end;
    }
  }
  els.clock.textContent = fmt(video.currentTime);
  draw();
  raf = video.paused ? 0 : requestAnimationFrame(tick);
}

video.addEventListener('play', () => {
  els.playBtn.classList.add('playing');
  if (!raf) raf = requestAnimationFrame(tick);
});
video.addEventListener('pause', () => {
  els.playBtn.classList.remove('playing');
  tick();
});
video.addEventListener('seeked', () => { if (video.paused) tick(); });

/* ---------- Forme d'onde ---------- */

const ctx = els.wave.getContext('2d');
// Couleurs lues dans le thème actif (clair / sombre)
let COLORS = {};
function readColors() {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();
  COLORS = { on: v('--orange'), off: v('--wave-off'), shade: v('--wave-shade'), ink: v('--edge'), paper: v('--field'), head: v('--wave-head') };
}
readColors();

/* ---------- Thème clair / sombre ---------- */

const themeToggle = $('themeToggle');
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark';
  themeToggle.setAttribute('aria-checked', String(dark));
  themeToggle.title = dark ? 'Passer en mode clair' : 'Passer en mode sombre';
  readColors();
  draw();
}
themeToggle.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem('cassette-theme', next);
  } catch {
    /* stockage indisponible : le choix ne sera pas gardé */
  }
  applyTheme(next);
});
applyTheme(document.documentElement.dataset.theme || 'light');

function resizeWave() {
  const dpr = window.devicePixelRatio || 1;
  const r = els.wave.getBoundingClientRect();
  els.wave.width = Math.max(1, Math.round(r.width * dpr));
  els.wave.height = Math.max(1, Math.round(r.height * dpr));
  draw();
}
window.addEventListener('resize', resizeWave);

const timeToX = (t) => (state.duration ? (t / state.duration) * els.wave.width : 0);
const xToTime = (x) => Math.min(state.duration, Math.max(0, (x / els.wave.width) * state.duration));

function draw() {
  const { width: W, height: H } = els.wave;
  if (!W || els.editor.hidden) return;
  const dpr = window.devicePixelRatio || 1;
  ctx.clearRect(0, 0, W, H);

  const sx = timeToX(state.start);
  const ex = timeToX(state.end);
  ctx.fillStyle = COLORS.shade;
  ctx.fillRect(sx, 0, ex - sx, H);

  // Barres
  const peaks = state.peaks;
  const bar = 2 * dpr;
  const step = 3 * dpr;
  const mid = H / 2;
  if (peaks.length) {
    for (let x = 0; x < W; x += step) {
      const a = Math.floor((x / W) * peaks.length);
      const b = Math.max(a + 1, Math.floor(((x + step) / W) * peaks.length));
      let m = 0;
      for (let i = a; i < b && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i];
      const h = Math.max(1 * dpr, m * (H - 8 * dpr));
      ctx.fillStyle = x + bar >= sx && x <= ex ? COLORS.on : COLORS.off;
      ctx.fillRect(x, mid - h / 2, bar, h);
    }
  } else {
    ctx.fillStyle = COLORS.off;
    ctx.fillRect(0, mid - dpr / 2, W, dpr);
  }

  // Tête de lecture
  const px = timeToX(video.currentTime || 0);
  ctx.fillStyle = COLORS.head;
  ctx.fillRect(px - dpr, 0, 2 * dpr, H);

  // Cadre de sélection avec poignées carrées aux coins
  const c = 9 * dpr;
  const fx = Math.max(c / 2, sx);
  const gx = Math.min(W - c / 2, ex);
  ctx.strokeStyle = COLORS.ink;
  ctx.lineWidth = 2 * dpr;
  ctx.strokeRect(fx, c / 2, gx - fx, H - c);
  for (const x of [fx, gx]) {
    for (const y of [c / 2, H / 2, H - c / 2]) {
      ctx.fillStyle = COLORS.paper;
      ctx.fillRect(x - c / 2, y - c / 2, c, c);
      ctx.strokeRect(x - c / 2, y - c / 2, c, c);
    }
  }
}

function hitTest(clientX) {
  const r = els.wave.getBoundingClientRect();
  const x = ((clientX - r.left) / r.width) * els.wave.width;
  const tol = 8 * (window.devicePixelRatio || 1);
  const ds = Math.abs(x - timeToX(state.start));
  const de = Math.abs(x - timeToX(state.end));
  let target = 'seek';
  if (ds <= tol || de <= tol) target = ds <= de ? 'start' : 'end';
  return { x, target };
}

els.wave.addEventListener('pointerdown', (e) => {
  if (!state.duration) return;
  const { x, target } = hitTest(e.clientX);
  state.drag = target;
  els.wave.setPointerCapture(e.pointerId);
  moveDrag(x);
});

els.wave.addEventListener('pointermove', (e) => {
  const { x, target } = hitTest(e.clientX);
  if (state.drag) moveDrag(x);
  else els.wave.style.cursor = target === 'seek' ? 'pointer' : 'ew-resize';
});

const endDrag = () => { state.drag = null; };
els.wave.addEventListener('pointerup', endDrag);
els.wave.addEventListener('pointercancel', endDrag);

function moveDrag(x) {
  const t = xToTime(x);
  if (state.drag === 'start') setSelection(Math.min(t, state.end - MIN_SEL), state.end);
  else if (state.drag === 'end') setSelection(state.start, Math.max(t, state.start + MIN_SEL));
  else if (state.drag === 'seek') {
    video.currentTime = t;
    els.clock.textContent = fmt(t);
    draw();
  }
}

/* ---------- Clavier ---------- */

document.addEventListener('keydown', (e) => {
  if (els.editor.hidden || e.target.closest('input, textarea') || e.ctrlKey || e.altKey || e.metaKey) return;
  const seekBy = (d) => { video.currentTime = Math.min(state.duration, Math.max(0, video.currentTime + d)); };
  switch (e.key) {
    case ' ': e.preventDefault(); togglePlay(); break;
    case 'i': case 'I': markStart(); break;
    case 'o': case 'O': markEnd(); break;
    case 'ArrowLeft': e.preventDefault(); seekBy(e.shiftKey ? -5 : -1); break;
    case 'ArrowRight': e.preventDefault(); seekBy(e.shiftKey ? 5 : 1); break;
    case 'Home': video.currentTime = state.start; break;
    case 'End': video.currentTime = state.end; break;
    default: return;
  }
});

/* ---------- Export ---------- */

/* Poids max : vide = qualité maximale ; mémorisé entre deux lancements */
const maxSize = $('maxSize');
const mbText = (bytes) => `${(bytes / 1048576).toFixed(bytes < 10485760 ? 2 : 1).replace('.', ',')} Mo`;
function readMaxMb() {
  const raw = maxSize.value.trim().replace(',', '.').replace(/\s*mo$/i, '');
  if (!raw) return { ok: true, value: null };
  const v = Number(raw);
  return { ok: Number.isFinite(v) && v >= 0.01 && v <= 4000, value: v };
}
try {
  maxSize.value = localStorage.getItem('cassette-max-mb') || '';
} catch {
  /* stockage indisponible */
}
maxSize.addEventListener('input', () => maxSize.classList.toggle('invalid', !readMaxMb().ok));
maxSize.addEventListener('change', () => {
  if (!readMaxMb().ok) return; // on ne mémorise qu'une valeur valide
  try {
    localStorage.setItem('cassette-max-mb', maxSize.value.trim());
  } catch {
    /* ignoré */
  }
});

els.exportBtn.addEventListener('click', async () => {
  if (state.busy) return;
  const format = document.querySelector('input[name="fmt"]:checked').value;
  const max = readMaxMb();
  if (!max.ok) {
    maxSize.classList.add('invalid');
    showError('Poids max invalide : indique un nombre de Mo (ex. 8 ou 2,5), ou laisse vide.');
    return;
  }
  video.pause();
  hideError();
  setBusy(true);
  const r = await api.exportClip({ start: state.start, end: state.end, format, duration: state.duration, maxMb: max.value });
  hideStatus();
  setBusy(false);
  if (!r.ok) {
    if (!r.canceled) showError(r.error);
    return;
  }
  if (r.canceled) return;
  state.lastExport = r.path;
  els.exportPath.textContent = r.path;
  $('exportSize').textContent = ` · ${mbText(r.size)}${r.reached ? '' : ` (au plus léger possible, au-dessus des ${mbText(r.maxBytes)} demandés)`}`;
  $('exportSync').textContent = !r.synced
    ? (r.syncError ? ` · historique non mis à jour (${r.syncError})` : '')
    : r.uploaded ? ' · ajouté à l\'historique avec le fichier'
      : r.tooBig ? ` · ajouté à l'historique sans le fichier (plus de ${limits.maxFileMb} Mo)`
        : ' · ajouté à l\'historique';
  els.exportDone.hidden = false;
  if (r.synced && !hist.win.hidden) refreshHistory();
});

/* ---------- Compte et historique ---------- */

const hist = {
  side: $('side'), account: $('account'),
  pill: $('userPill'), avatar: $('userAvatar'), name: $('userName'),
  loginWin: $('login'), loginText: $('loginText'),
  win: $('history'), list: $('historyList'), empty: $('historyEmpty'), info: $('historyInfo'), logoutBtn: $('logoutBtn'),
  user: null,
};
const LOGIN_HINT = 'Connecte-toi pour retrouver tes extraits sur toutes tes machines.';
const PROVIDER_NAMES = { discord: 'Discord', google: 'Google' };
const providerBtns = [...document.querySelectorAll('[data-provider]')];

// Colonne de droite : connexion si déconnecté, historique si connecté
function renderAuth(s) {
  const wasOn = !!hist.user;
  hist.user = s.user;
  const on = !!s.user;
  hist.side.hidden = !s.configured;
  document.body.classList.toggle('with-side', !!s.configured);
  hist.account.hidden = !on;
  hist.pill.hidden = !on;
  hist.loginWin.hidden = on;
  hist.win.hidden = !on;
  if (on) {
    hist.name.textContent = s.user.name;
    hist.avatar.src = s.user.avatar || '';
    hist.info.textContent = `Via ${PROVIDER_NAMES[s.user.provider] || s.user.provider} · ${limits.maxItems} extraits max, ${limits.maxAgeDays} jours`;
    if (!wasOn) refreshHistory();
  } else {
    hist.loginText.textContent = LOGIN_HINT;
    providerBtns.forEach((b) => (b.disabled = false));
  }
  requestAnimationFrame(resizeWave); // la largeur de l'éditeur dépend de la colonne
}

const limits = { maxItems: 5, maxFileMb: 20, maxAgeDays: 30 };
api.historyLimits().then((r) => {
  if (r.ok) Object.assign(limits, r);
  return api.authState();
}).then((r) => r.ok && renderAuth(r));
api.onAuth(renderAuth);

document.querySelectorAll('.close-win').forEach((b) => b.addEventListener('click', () => {
  $(b.dataset.close).hidden = true;
}));

providerBtns.forEach((btn) => btn.addEventListener('click', async () => {
  providerBtns.forEach((b) => (b.disabled = true));
  hist.loginText.textContent = `Termine la connexion ${PROVIDER_NAMES[btn.dataset.provider] ? `avec ${PROVIDER_NAMES[btn.dataset.provider]} ` : ''}dans ton navigateur…`;
  const r = await api.login(btn.dataset.provider);
  providerBtns.forEach((b) => (b.disabled = false));
  if (r.ok) {
    renderAuth(r);
  } else if (!r.canceled) {
    hist.loginText.textContent = `Connexion impossible : ${r.error}`;
  }
}));

hist.logoutBtn.addEventListener('click', async () => {
  const r = await api.logout();
  if (r.ok) renderAuth(r);
});

function openHistory() {
  hist.win.hidden = false;
  refreshHistory();
}

async function refreshHistory() {
  hist.empty.hidden = true;
  hist.list.replaceChildren(Object.assign(document.createElement('li'), { className: 'muted', textContent: 'Chargement…' }));
  const r = await api.listHistory();
  hist.list.replaceChildren();
  if (!r.ok) {
    hist.list.append(Object.assign(document.createElement('li'), { className: 'muted', textContent: `Historique indisponible : ${r.error}` }));
    return;
  }
  hist.empty.hidden = r.clips.length > 0;
  for (const c of r.clips) hist.list.append(clipItem(c));
}

function clipItem(c) {
  const li = document.createElement('li');
  li.className = 'clip';

  const main = document.createElement('div');
  main.className = 'clip-main';
  const title = document.createElement('span');
  title.className = 'clip-title';
  title.textContent = c.title;
  title.title = c.title;
  const meta = document.createElement('span');
  meta.className = 'clip-meta';
  const day = (d) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  const size = c.file_size ? ` · ${(c.file_size / 1024 / 1024).toFixed(1).replace('.', ',')} Mo` : ' · sans fichier';
  meta.textContent = `${fmt(c.start_s)} → ${fmt(c.end_s)}${size}\nle ${day(c.created_at)} · expire le ${day(c.expires_at)}`;
  meta.title = c.uploader || '';
  main.append(title, meta);

  const tag = document.createElement('span');
  tag.className = `fmt-tag ${c.format}`;
  tag.textContent = c.format.toUpperCase();

  const recut = document.createElement('button');
  recut.type = 'button';
  recut.className = 'btn small blue';
  recut.textContent = 'Recouper';
  recut.title = 'Re-télécharger la vidéo et retrouver ce découpage';
  recut.addEventListener('click', () => {
    if (state.busy) return;
    els.url.value = c.source_url;
    state.pendingCut = { start: c.start_s, end: c.end_s, format: c.format };
    els.form.requestSubmit();
  });

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'x';
  del.textContent = '×';
  del.title = 'Retirer de l\'historique';
  del.setAttribute('aria-label', `Retirer « ${c.title} » de l'historique`);
  del.addEventListener('click', async () => {
    const yes = await confirmDialog({
      title: 'Retirer.exe',
      text: `Retirer « ${c.title} » de l'historique ?`,
      detail: `Extrait ${fmt(c.start_s)} → ${fmt(c.end_s)}${c.file_id ? ', fichier compris' : ''}. Tes fichiers déjà exportés sur ce PC ne sont pas touchés.`,
      ok: 'Retirer',
    });
    if (!yes) return;
    const r = await api.deleteHistory(c.id);
    if (r.ok) refreshHistory();
    else showError(r.error);
  });

  const actions = [recut];
  if (c.file_id) {
    const dl = document.createElement('button');
    dl.type = 'button';
    dl.className = 'btn small orange';
    dl.textContent = 'Télécharger';
    dl.title = 'Récupérer le fichier exporté tel quel';
    dl.addEventListener('click', async () => {
      if (state.busy) return;
      hideError();
      setBusy(true);
      const r = await api.downloadHistory(c.id);
      hideStatus();
      setBusy(false);
      if (!r.ok) {
        if (!r.canceled) showError(r.error);
        return;
      }
      if (r.canceled) return;
      state.lastExport = r.path;
      $('noticePath').textContent = r.path;
      $('notice').hidden = false;
    });
    actions.unshift(dl);
  }

  li.append(main, tag, ...actions, del);
  return li;
}

els.revealBtn.addEventListener('click', () => state.lastExport && api.reveal(state.lastExport));
$('noticeReveal').addEventListener('click', () => state.lastExport && api.reveal(state.lastExport));

/* ---------- Mises à jour de l'app ---------- */

const upd = {
  win: $('update'), text: $('updateText'), action: $('updateAction'), later: $('updateLater'),
  barWrap: $('updateBarWrap'), bar: $('updateBar'), versionBtn: $('versionBtn'),
  manual: false, hideTimer: 0,
  next: undefined, // 'download' | 'install' | null (téléchargement en cours)
};

function showUpdate(text, { action = null, later = false, percent = null, autoHide = false } = {}) {
  clearTimeout(upd.hideTimer);
  upd.win.hidden = false;
  upd.text.textContent = text;
  upd.action.hidden = !action;
  if (action) upd.action.textContent = action;
  upd.later.hidden = !later;
  upd.barWrap.hidden = percent == null;
  if (percent != null) upd.bar.style.width = `${percent * 100}%`;
  if (autoHide) upd.hideTimer = setTimeout(() => (upd.win.hidden = true), 5000);
}

api.onUpdate(({ state, version, percent, error }) => {
  switch (state) {
    case 'available':
      upd.next = 'download';
      showUpdate(`Cassette ${version} est disponible.`, { action: 'Télécharger', later: true });
      break;
    case 'downloading':
      upd.next = null;
      showUpdate(`Téléchargement de la mise à jour… ${Math.round(percent * 100)} %`, { percent });
      break;
    case 'ready':
      upd.next = 'install';
      showUpdate(`Cassette ${version} est prête.`, { action: 'Redémarrer et installer', later: true });
      break;
    case 'none':
      if (upd.manual) showUpdate(`Cassette est à jour (v${version}).`, { autoHide: true });
      break;
    case 'error':
      // Une vérification automatique qui échoue (hors ligne…) reste silencieuse
      if (upd.manual || upd.next === null) showUpdate(`Mise à jour impossible : ${error}`, { autoHide: true });
      break;
  }
  if (state !== 'available') upd.manual = upd.manual && state === 'downloading';
});

upd.action.addEventListener('click', async () => {
  if (upd.next === 'download') {
    upd.next = null;
    showUpdate('Téléchargement de la mise à jour… 0 %', { percent: 0 });
    api.downloadUpdate();
  } else if (upd.next === 'install') {
    if (state.busy && !(await confirmDialog({ title: 'Redemarrer.exe', text: 'Une tâche est en cours.', detail: 'Elle sera interrompue si Cassette redémarre maintenant pour installer la mise à jour.', ok: 'Redémarrer' }))) return;
    api.installUpdate();
  }
});

upd.later.addEventListener('click', () => (upd.win.hidden = true));

upd.versionBtn.addEventListener('click', async () => {
  upd.manual = true;
  upd.next = undefined;
  showUpdate('Recherche de mises à jour…');
  const r = await api.checkUpdate();
  if (r.disabled) showUpdate('Les mises à jour ne fonctionnent que dans l\'app installée.', { autoHide: true });
  else if (!r.ok) showUpdate(`Mise à jour impossible : ${r.error.split('\n')[0]}`, { autoHide: true });
});

api.version().then((r) => r.ok && (upd.versionBtn.textContent = `v${r.version}`));
setTimeout(() => api.checkUpdate(), 3000); // vérification silencieuse au démarrage

/* ---------- Qualité de téléchargement ---------- */

const quality = $('quality');
try {
  const saved = localStorage.getItem('cassette-quality');
  if ([...quality.options].some((o) => o.value === saved)) quality.value = saved;
} catch {
  /* stockage indisponible */
}
quality.addEventListener('change', () => {
  try {
    localStorage.setItem('cassette-quality', quality.value);
  } catch {
    /* ignoré */
  }
});

/* ---------- Format « Original » : pas de poids max (copie sans réencodage) ---------- */

function syncFormatOptions() {
  const original = document.querySelector('input[name="fmt"]:checked').value === 'original';
  maxSize.disabled = original;
  maxSize.closest('.weight').classList.toggle('disabled', original);
  maxSize.placeholder = original ? '—' : 'auto';
}
document.querySelectorAll('input[name="fmt"]').forEach((r) => r.addEventListener('change', syncFormatOptions));
syncFormatOptions();

/* ---------- Fenêtre de confirmation (remplace confirm()) ---------- */

function confirmDialog({ title = 'Confirmer.exe', text, detail = '', ok = 'OK', cancel = 'Annuler' }) {
  const box = $('confirm');
  const okBtn = $('confirmOk');
  const cancelBtn = $('confirmCancel');
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmDetail').textContent = detail;
  $('confirmDetail').hidden = !detail;
  okBtn.textContent = ok;
  cancelBtn.textContent = cancel;
  const previous = document.activeElement;
  box.hidden = false;
  cancelBtn.focus(); // action sans risque par défaut
  return new Promise((resolve) => {
    const close = (answer) => {
      box.hidden = true;
      okBtn.removeEventListener('click', yes);
      cancelBtn.removeEventListener('click', no);
      box.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', keys, true);
      previous?.focus?.();
      resolve(answer);
    };
    const yes = () => close(true);
    const no = () => close(false);
    const outside = (e) => { if (e.target === box) close(false); };
    const keys = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
      if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === okBtn ? cancelBtn : okBtn).focus(); }
      if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); // pas de lecture vidéo derrière
    };
    okBtn.addEventListener('click', yes);
    cancelBtn.addEventListener('click', no);
    box.addEventListener('mousedown', outside);
    document.addEventListener('keydown', keys, true);
  });
}

/* ---------- Démarrage ---------- */

api.checkTools().then((r) => {
  if (!r.ok) return;
  const missing = [];
  if (!r.ytdlp.ok) missing.push('yt-dlp');
  if (!r.ffmpeg.ok) missing.push('ffmpeg');
  if (missing.length) {
    els.toolsWarning.textContent = `Composant manquant : ${missing.join(' et ')}. Réinstalle Cassette pour le récupérer.`;
    els.toolsWarning.hidden = false;
  }
});
