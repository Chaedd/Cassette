# Cassette

App de bureau Windows : colle un lien YouTube, choisis un extrait sur la forme d'onde, exporte en **MP3**, **WAV** ou **MP4**.

## Installer (utilisateurs)

1. Lance `Cassette-Setup-x.y.z.exe`. L'installation est automatique, sans droits administrateur. Elle crée un raccourci sur le bureau et ouvre l'app.
2. L'installeur n'est pas signé, donc Windows peut afficher « Windows a protégé votre ordinateur ». Clique sur **Informations complémentaires**, puis **Exécuter quand même**.

Rien d'autre à installer : yt-dlp et ffmpeg sont inclus. yt-dlp se met à jour tout seul à chaque lancement (s'il y a internet), pour suivre les changements de YouTube.

## Utilisation

1. Colle un lien et clique sur **Importer**. La vidéo est téléchargée dans un dossier temporaire (1080p max).
2. Glisse les poignées orange sur la forme d'onde, ou tape les temps dans **Début** / **Fin** (`1:23.4`).
3. Choisis le format, puis **Exporter l'extrait**.

| Raccourci | Action |
|---|---|
| Espace | Lire / pause l'extrait |
| I / O | Début / fin à la position actuelle |
| ← → | ±1 s (Maj : ±5 s) |

Exports : MP3 320 kb/s, WAV 16 bits 44,1 kHz, MP4 H.264 + AAC (réencodé pour couper à l'image près).

## Développement

Prérequis : [Node.js](https://nodejs.org) 20+.

```powershell
npm install
npm run bin     # télécharge bin/yt-dlp.exe et bin/ffmpeg.exe (une fois)
npm start       # lance l'app
npm run dist    # crée l'installeur dans dist/
```

Sans `bin/`, l'app utilise yt-dlp et ffmpeg du `PATH`. `CASSETTE_YTDLP` / `CASSETTE_FFMPEG` forcent d'autres binaires. `npm run icon` régénère `build/icon.png` à partir de `build/icon.svg`.

- `src/main.js` : processus principal, fenêtre, IPC, binaires embarqués, mise à jour de yt-dlp
- `src/media.js` : yt-dlp (infos, téléchargement) et ffmpeg (forme d'onde, export)
- `src/preload.js` : pont sécurisé vers l'interface
- `src/renderer/` : interface (HTML/CSS/JS sans framework)
- `scripts/prepare-bin.js` : récupère yt-dlp ([release officielle](https://github.com/yt-dlp/yt-dlp/releases)) et ffmpeg ([build essentials de gyan.dev](https://www.gyan.dev/ffmpeg/builds/))

## Licences

ffmpeg est distribué sous GPL (voir `FFMPEG-LICENSE.txt` dans le dossier `resources/bin` de l'app installée). yt-dlp est sous licence Unlicense.

Ne télécharge que des contenus que tu as le droit de récupérer.
