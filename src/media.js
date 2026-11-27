'use strict';

// Wrappers autour de yt-dlp et ffmpeg (binaires externes trouvés dans le PATH,
// ou via CASSETTE_YTDLP / CASSETTE_FFMPEG).

const { spawn } = require('node:child_process');
const fs = require('node:fs');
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
const SOURCE_FORMAT = [
  'bv*[height<=1080][vcodec^=avc1]+ba[ext=m4a]',
  'b[ext=mp4][height<=1080]',
  'bv*[height<=1080]+ba',
  'b',
].join('/');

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

async function download(url, dir, { signal, onProgress } = {}) {
  let file = null;
  let part = 0;
  let lastPct = -1;
  await run(
    BIN.ytdlp,
    [
      '--no-playlist', '--no-warnings', '--no-simulate', '--progress', '--newline',
      '-f', SOURCE_FORMAT,
      '--merge-output-format', 'mp4',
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

const CODECS = {
  mp3: ['-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '320k'],
  wav: ['-map', '0:a:0', '-c:a', 'pcm_s16le', '-ar', '44100'],
  mp4: ['-map', '0:v:0?', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'],
};

async function exportClip({ src, out, start, end, format, title, artist }, { signal, onProgress } = {}) {
  const codec = CODECS[format];
  if (!codec) throw new Error(`Format inconnu : ${format}`);
  const dur = end - start;
  const args = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-progress', 'pipe:1', '-nostats', '-ss', start.toFixed(3), '-i', src, '-t', dur.toFixed(3), ...codec];
  if (title) args.push('-metadata', `title=${title}`);
  if (artist) args.push('-metadata', `artist=${artist}`);
  args.push(out);
  try {
    await run(BIN.ffmpeg, args, {
      signal,
      onLine: (line) => {
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m) onProgress?.(Math.min(1, Number(m[1]) / 1e6 / dur));
      },
    });
  } catch (e) {
    if (format !== 'mp4' && /matches no streams/i.test(e.message)) throw new Error('Cette source n\'a pas de piste audio.');
    throw e;
  }
  return out;
}

module.exports = { configure, updateYtdlp, checkTools,getInfo, download, peaks, exportClip, CanceledError };
