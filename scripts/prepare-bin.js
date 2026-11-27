'use strict';

// Récupère les binaires embarqués dans l'app : bin/yt-dlp.exe et bin/ffmpeg.exe.
// Sources officielles : release GitHub de yt-dlp, build "essentials" de gyan.dev (lié depuis ffmpeg.org).
// Lancé automatiquement avant `npm run dist`. `--force` pour tout retélécharger.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BIN = path.join(__dirname, '..', 'bin');
const SOURCES = {
  ytdlp: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
  ffmpeg: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
};
const force = process.argv.includes('--force');

async function fetchTo(url, dest) {
  console.log(`↓ ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url} : HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  console.log(`  ${(buf.length / 1e6).toFixed(1)} Mo`);
}

function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const r = findFile(p, name);
      if (r) return r;
    } else if (e.name.toLowerCase() === name) return p;
  }
  return null;
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Ce script prépare les binaires Windows uniquement.');
  fs.mkdirSync(BIN, { recursive: true });

  const ytdlp = path.join(BIN, 'yt-dlp.exe');
  if (force || !fs.existsSync(ytdlp)) await fetchTo(SOURCES.ytdlp, ytdlp);
  else console.log('✓ yt-dlp.exe déjà présent');

  const ffmpeg = path.join(BIN, 'ffmpeg.exe');
  if (force || !fs.existsSync(ffmpeg)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cassette-ffmpeg-'));
    try {
      const zip = path.join(tmp, 'ffmpeg.zip');
      await fetchTo(SOURCES.ffmpeg, zip);
      // tar de Windows (bsdtar) : sait lire les .zip, contrairement au tar GNU de Git Bash
      const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      execFileSync(tar, ['-xf', 'ffmpeg.zip'], { cwd: tmp, stdio: 'inherit' });
      const exe = findFile(tmp, 'ffmpeg.exe');
      if (!exe) throw new Error('ffmpeg.exe absent de l\'archive');
      fs.copyFileSync(exe, ffmpeg);
      const license = findFile(tmp, 'license');
      if (license) fs.copyFileSync(license, path.join(BIN, 'FFMPEG-LICENSE.txt'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } else console.log('✓ ffmpeg.exe déjà présent');

  for (const [exe, args] of [[ytdlp, ['--version']], [ffmpeg, ['-hide_banner', '-version']]]) {
    const v = execFileSync(exe, args, { encoding: 'utf8' }).split(/\r?\n/)[0];
    console.log(`✓ ${path.basename(exe)} : ${v}`);
  }
}

main().catch((e) => {
  console.error(`✗ ${e.message}`);
  process.exit(1);
});
