'use strict';

// Wrappers autour de yt-dlp et ffmpeg (binaires externes trouvés dans le PATH,
// ou via CASSETTE_YTDLP / CASSETTE_FFMPEG).

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BIN = {
  ytdlp: process.env.CASSETTE_YTDLP || 'yt-dlp',
  ffmpeg: process.env.CASSETTE_FFMPEG || 'ffmpeg',
};

// Chemins des binaires embarqués (les variables d'environnement restent prioritaires).
function configure({ ytdlp, ffmpeg } = {}) {
  // Chemins absolus : yt-dlp ignore silencieusement un --ffmpeg-location relatif.
  if (ytdlp && !process.env.CASSETTE_YTDLP) BIN.ytdlp = path.resolve(ytdlp);
  if (ffmpeg && !process.env.CASSETTE_FFMPEG) BIN.ffmpeg = path.resolve(ffmpeg);
}

// Met yt-dlp à jour (silencieux en cas d'échec : hors ligne, dossier protégé…).
async function updateYtdlp() {
  try {
    const out = await run(BIN.ytdlp, ['-U', '--no-warnings']);
    return out.split(/\r?\n/).filter(Boolean).pop() || '';
  } catch (e) {
    return `mise à jour impossible : ${e.message}`;
  }
}

// Vidéo H.264 + AAC en priorité (lecture directe dans Chromium), 1080p max.
// Qualités de téléchargement.
//  - 1080p / 720p : H.264 + AAC en MP4 en priorité (rapide à lire et à exporter)
//  - max : meilleure résolution disponible (jusqu'à 2160p et plus). À résolution égale on préfère
//    VP9 (décodage rapide) en SDR, avec du son Opus : tout tient dans un WebM, lu nativement.
const h264 = (h) => [`bv*[height<=${h}][vcodec^=avc1]+ba[ext=m4a]`, `b[ext=mp4][height<=${h}]`, `bv*[height<=${h}]+ba`, 'b'].join('/');
const QUALITIES = {
  1080: { format: h264(1080), merge: 'mp4' },
  720: { format: h264(720), merge: 'mp4' },
  max: { format: 'bv*+ba/b', sort: 'res,vcodec:vp9,acodec:opus', merge: 'webm/mkv/mp4' },
};

const PEAK_RATE = 4000; // Hz, échantillonnage mono pour la forme d'onde
const PEAK_BLOCK = 40; // 1 pic toutes les 10 ms
const PEAK_MAX = 20000; // nombre max de pics envoyés à l'interface

class CanceledError extends Error {
  constructor() {
    super('Annulé');
    this.canceled = true;
  }
}

function lineReader(cb) {
  let buf = '';
  return (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.search(/[\r\n]/)) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line) cb(line);
    }
  };
}

function run(cmd, args, { signal, onLine, onData } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CanceledError());

    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = '';
    const stderrTail = [];
    const onAbort = () => child.kill();
    signal?.addEventListener('abort', onAbort, { once: true });

    if (onData) child.stdout.on('data', onData);
    else {
      const read = onLine ? lineReader(onLine) : null;
      child.stdout.on('data', (c) => {
        stdout += c.toString('utf8');
        read?.(c);
      });
    }
    const readErr = lineReader((line) => {
      onLine?.(line);
      stderrTail.push(line);
      if (stderrTail.length > 20) stderrTail.shift();
    });
    child.stderr.on('data', readErr);

    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err.code === 'ENOENT' ? new Error(`${path.basename(cmd)} est introuvable. Installe-le et ajoute-le au PATH.`) : err);
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return reject(new CanceledError());
      if (code === 0) return resolve(stdout);
      const msg = stderrTail.filter((l) => /error/i.test(l)).pop() || stderrTail.pop() || `${path.basename(cmd)} a échoué (code ${code})`;
      reject(new Error(msg.replace(/^ERROR:\s*/, '')));
    });
  });
}

async function checkTools() {
  const probe = async (cmd, args) => {
    try {
      const out = await run(cmd, args);
      return { ok: true, version: out.split(/\r?\n/)[0].trim() };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };
  return {
    ytdlp: await probe(BIN.ytdlp, ['--version']),
    ffmpeg: await probe(BIN.ffmpeg, ['-hide_banner', '-version']),
  };
}

async function getInfo(url, { signal } = {}) {
  const out = await run(BIN.ytdlp, ['-J', '--no-playlist', '--no-warnings', '--', url], { signal });
  const j = JSON.parse(out);
  return {
    id: j.id,
    title: j.title || 'Sans titre',
    uploader: j.uploader || j.channel || '',
    duration: Number(j.duration) || 0,
    thumbnail: j.thumbnail || '',
    url: j.webpage_url || url,
  };
}

async function download(url, dir, { signal, onProgress, quality = '1080' } = {}) {
  const q = QUALITIES[quality] || QUALITIES[1080];
  let file = null;
  let part = 0;
  let lastPct = -1;
  await run(
    BIN.ytdlp,
    [
      '--no-playlist', '--no-warnings', '--no-simulate', '--progress', '--newline',
      '-f', q.format,
      ...(q.sort ? ['-S', q.sort] : []),
      '--merge-output-format', q.merge,
      ...(BIN.ffmpeg !== 'ffmpeg' ? ['--ffmpeg-location', BIN.ffmpeg] : []),
      '-o', path.join(dir, 'source.%(ext)s'),
      '--progress-template', 'download:[cassette] %(progress.downloaded_bytes)s %(progress.total_bytes,progress.total_bytes_estimate)s',
      '--print', 'after_move:[file] %(filepath)s',
      '--', url,
    ],
    {
      signal,
      onLine: (line) => {
        const p = /^\[cassette\] (\d+) (\d+(?:\.\d+)?)/.exec(line);
        if (p) {
          const pct = Math.min(1, Number(p[1]) / Number(p[2]));
          if (pct < lastPct - 0.5) part++; // nouvelle piste (vidéo puis audio)
          lastPct = pct;
          onProgress?.({ percent: pct, part });
          return;
        }
        const f = /^\[file\] (.+)$/.exec(line);
        if (f) file = f[1].trim();
      },
    },
  );
  if (!file || !fs.existsSync(file)) {
    const found = fs.readdirSync(dir).find((n) => n.startsWith('source.') && !n.endsWith('.part'));
    if (!found) throw new Error('Téléchargement terminé mais fichier introuvable.');
    file = path.join(dir, found);
  }
  // source.f137.mp4 = pistes vidéo/audio non fusionnées (ffmpeg introuvable pour yt-dlp)
  if (/^source\.f\d+\./.test(path.basename(file))) throw new Error('Impossible d\'assembler la vidéo et le son (ffmpeg introuvable).');
  return file;
}

// Infos sur la source téléchargée : résolution, codec, HDR (lu dans la sortie de « ffmpeg -i »).
async function probe(file) {
  const text = await new Promise((resolve) => {
    const child = spawn(BIN.ffmpeg, ['-hide_banner', '-i', file], { windowsHide: true });
    let err = '';
    child.stderr.on('data', (c) => (err += c));
    child.on('error', () => resolve(''));
    child.on('close', () => resolve(err)); // ffmpeg sort en erreur faute de sortie : normal
  });
  const v = /Stream #\S+: Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(text);
  return {
    vcodec: v ? v[1] : null,
    width: v ? Number(v[2]) : 0,
    height: v ? Number(v[3]) : 0,
    hdr: /smpte2084|arib-std-b67/.test(text), // PQ (HDR10) ou HLG
  };
}

async function peaks(file, { signal } = {}) {
  const blocks = [];
  let leftover = null;
  let blockMax = 0;
  let inBlock = 0;
  let globalMax = 0;

  const onData = (chunk) => {
    let buf = leftover ? Buffer.concat([leftover, chunk]) : chunk;
    const even = buf.length & ~1;
    leftover = even < buf.length ? buf.subarray(even) : null;
    for (let i = 0; i < even; i += 2) {
      const v = Math.abs(buf.readInt16LE(i));
      if (v > blockMax) blockMax = v;
      if (++inBlock === PEAK_BLOCK) {
        blocks.push(blockMax);
        if (blockMax > globalMax) globalMax = blockMax;
        blockMax = 0;
        inBlock = 0;
      }
    }
  };

  try {
    await run(BIN.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(PEAK_RATE), '-f', 's16le', 'pipe:1'], { signal, onData });
  } catch (e) {
    if (e.canceled) throw e;
    return []; // pas de piste audio : forme d'onde vide
  }
  if (inBlock) blocks.push(blockMax);

  // Réduction si la source est très longue
  let out = blocks;
  if (blocks.length > PEAK_MAX) {
    const step = blocks.length / PEAK_MAX;
    out = new Array(PEAK_MAX);
    for (let i = 0; i < PEAK_MAX; i++) {
      let m = 0;
      for (let j = Math.floor(i * step), e = Math.floor((i + 1) * step); j < e; j++) if (blocks[j] > m) m = blocks[j];
      out[i] = m;
    }
  }
  const norm = globalMax || 1;
  return out.map((v) => Math.round((v / norm) * 1000) / 1000);
}

/* ---------- Export ---------- */

// GIF : palette calculée sur l'extrait (couleurs fidèles), boucle infinie
// Source HDR (PQ / HLG) -> couleurs normales (SDR, BT.709) avant un réencodage, sinon l'image paraît délavée
const TONEMAP = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';
const gifFilter = (w, fps, colors, hdr = false) =>
  `${hdr ? `${TONEMAP},` : ''}fps=${fps},scale=${w}:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;

// Réglages par défaut (sans poids imposé)
const CODECS = {
  mp3: ['-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '320k'],
  wav: ['-map', '0:a:0', '-c:a', 'pcm_s16le', '-ar', '44100'],
  gif: ['-map', '0:v:0', '-an', '-vf', gifFilter(480, 15, 256), '-loop', '0'],
  mp4: ['-map', '0:v:0?', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'],
};

// Pour un poids cible : du plus lourd au plus léger
const MP3_RATES = [320, 256, 224, 192, 160, 128, 112, 96, 80, 64, 56, 48, 40, 32];
const WAV_STEPS = [[44100, 2], [44100, 1], [22050, 1], [16000, 1], [11025, 1], [8000, 1]]; // [Hz, canaux]
const GIF_STEPS = [[480, 15, 256], [480, 12, 192], [400, 12, 128], [360, 10, 128], [320, 10, 96], [280, 8, 64], [240, 8, 64], [200, 6, 48], [160, 6, 32], [120, 5, 32]];

async function ffmpeg(args, dur, { signal, onProgress }, from = 0, to = 1) {
  const full = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-progress', 'pipe:1', '-nostats', ...args];
  try {
    await run(BIN.ffmpeg, full, {
      signal,
      onLine: (line) => {
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m) onProgress?.(from + (to - from) * Math.min(1, Number(m[1]) / 1e6 / dur));
      },
    });
  } catch (e) {
    if (/matches no streams/i.test(e.message)) {
      throw new Error(args.includes('0:a:0') ? 'Cette source n\'a pas de piste audio.' : 'Cette source n\'a pas d\'image.');
    }
    throw e;
  }
}

const sizeOf = (p) => fs.statSync(p).size;

/**
 * Exporte [start, end] de src vers out.
 * maxBytes (optionnel) : poids cible ; la qualité est adaptée pour rester en dessous.
 * Renvoie { out, size, reached } — reached = false si même le réglage le plus léger dépasse.
 */
async function exportClip({ src, out, start, end, format, title, artist, maxBytes, hdr = false, full = false }, { signal, onProgress } = {}) {
  if (!CODECS[format] && format !== 'original') throw new Error(`Format inconnu : ${format}`);
  const dur = end - start;
  const input = ['-ss', start.toFixed(3), '-i', src, '-t', dur.toFixed(3)];

  // Original : copie des pistes telles quelles, sans réencodage (instantané, sans perte).
  // Pour un extrait, la coupe se cale sur l'image clé la plus proche.
  if (format === 'original') {
    const copyIn = full ? ['-i', src] : input;
    const mp4 = /.(mp4|m4v|mov)$/i.test(out);
    await ffmpeg([...copyIn, '-map', '0:v:0?', '-map', '0:a:0?', '-c', 'copy', '-avoid_negative_ts', 'make_zero', ...(mp4 ? ['-movflags', '+faststart'] : []), out], dur, { signal, onProgress });
    return { out, size: sizeOf(out), reached: true };
  }
  const meta = format === 'gif' ? [] : [...(title ? ['-metadata', `title=${title}`] : []), ...(artist ? ['-metadata', `artist=${artist}`] : [])];
  const opts = { signal, onProgress };
  const done = () => {
    const size = sizeOf(out);
    return { out, size, reached: !maxBytes || size <= maxBytes };
  };

  if (!maxBytes) {
    let codec = CODECS[format];
    if (format === 'gif') codec = ['-map', '0:v:0', '-an', '-vf', gifFilter(480, 15, 256, hdr), '-loop', '0'];
    if (format === 'mp4' && hdr) codec = [...codec, '-vf', TONEMAP];
    await ffmpeg([...input, ...codec, ...meta, out], dur, opts);
    return done();
  }

  if (format === 'mp3') {
    const kbps = (maxBytes * 8 * 0.98) / dur / 1000; // 2 % de marge (en-têtes, tags)
    const rate = MP3_RATES.find((r) => r <= kbps) || MP3_RATES[MP3_RATES.length - 1];
    await ffmpeg([...input, '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', `${rate}k`, ...meta, out], dur, opts);
    return done();
  }

  if (format === 'wav') {
    const step = WAV_STEPS.find(([hz, ch]) => hz * ch * 2 * dur + 1024 <= maxBytes) || WAV_STEPS[WAV_STEPS.length - 1];
    await ffmpeg([...input, '-map', '0:a:0', '-c:a', 'pcm_s16le', '-ar', String(step[0]), '-ac', String(step[1]), ...meta, out], dur, opts);
    return done();
  }

  if (format === 'gif') {
    // Essai au réglage max ; s'il est trop lourd, on estime (taille ∝ largeur² × i/s)
    // le premier réglage qui devrait passer et on recommence (5 essais au plus).
    const last = GIF_STEPS.length - 1;
    let i = 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      const [w, fps, colors] = GIF_STEPS[i];
      await ffmpeg([...input, '-map', '0:v:0', '-an', '-vf', gifFilter(w, fps, colors, hdr), '-loop', '0', out], dur, opts, attempt / 5, (attempt + 1) / 5);
      const size = sizeOf(out);
      if (size <= maxBytes || i === last) break;
      const k = size / (w * w * fps);
      const next = GIF_STEPS.findIndex(([w2, f2], j) => j > i && k * w2 * w2 * f2 <= maxBytes * 0.92);
      i = next === -1 ? last : next;
    }
    onProgress?.(1);
    return done();
  }

  // MP4 : débit calculé pour le poids visé, encodage en 2 passes (précis), image réduite si le débit est faible
  const log = path.join(os.tmpdir(), `cassette-2pass-${process.pid}-${Date.now()}`);
  const nul = process.platform === 'win32' ? 'NUL' : '/dev/null';
  let budget = maxBytes;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const total = (budget * 8 * 0.96) / dur / 1000; // kb/s, 4 % pour le conteneur
      const audio = total > 600 ? 128 : total > 200 ? 96 : 48;
      const video = Math.max(40, Math.floor(total - audio));
      const height = video >= 2000 ? 1080 : video >= 1000 ? 720 : video >= 500 ? 480 : video >= 250 ? 360 : 240;
      const vf = `${hdr ? `${TONEMAP},` : ''}scale=-2:'min(${height},ih)'`;
      const v = ['-map', '0:v:0', '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', `${video}k`, '-maxrate', `${Math.round(video * 1.5)}k`, '-bufsize', `${video * 2}k`, '-vf', vf, '-pix_fmt', 'yuv420p', '-passlogfile', log];
      await ffmpeg([...input, ...v, '-pass', '1', '-an', '-f', 'mp4', nul], dur, opts, attempt * 0.5, attempt * 0.5 + 0.25);
      await ffmpeg([...input, ...v, '-pass', '2', '-map', '0:a:0?', '-c:a', 'aac', '-b:a', `${audio}k`, '-movflags', '+faststart', ...meta, out], dur, opts, attempt * 0.5 + 0.25, attempt * 0.5 + 0.5);
      const size = sizeOf(out);
      if (size <= maxBytes || video === 40) break;
      budget *= (maxBytes / size) * 0.97; // dépassement : on recommence un peu plus bas
    }
  } finally {
    for (const f of fs.readdirSync(os.tmpdir())) {
      if (f.startsWith(path.basename(log))) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
    }
  }
  onProgress?.(1);
  return done();
}

module.exports = { configure, updateYtdlp, checkTools, getInfo, download, probe, peaks, exportClip, CanceledError };
