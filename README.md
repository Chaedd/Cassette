# Cassette

App de bureau Windows : colle un lien YouTube, choisis un extrait sur la forme d'onde, exporte en **MP3**, **WAV**, **MP4** ou **GIF**.

## Installer (utilisateurs)

1. Lance `Cassette-Setup-x.y.z.exe`. L'installation est automatique, sans droits administrateur. Elle crée un raccourci sur le bureau et ouvre l'app.
2. L'installeur n'est pas signé, donc Windows peut afficher « Windows a protégé votre ordinateur ». Clique sur **Informations complémentaires**, puis **Exécuter quand même**.

Rien d'autre à installer : yt-dlp et ffmpeg sont inclus. yt-dlp se met à jour tout seul à chaque lancement (s'il y a internet), pour suivre les changements de YouTube.

### Compte et historique

Le bouton **Se connecter** (en haut à droite) permet de se connecter avec Discord ou Google. Une fois connecté, chaque export est ajouté à ton **Historique**, avec le fichier s'il fait 20 Mo ou moins. Sur une autre machine, connecte-toi avec le même compte :

- **Télécharger** récupère le fichier tel quel ;
- **Recouper** re-télécharge la vidéo et retrouve le même découpage et le même format. Ça marche aussi pour les extraits sans fichier.

Le serveur garde les **5 derniers extraits** de chaque compte, pendant **30 jours** au maximum. Le bouton n'apparaît que si un projet Appwrite est configuré ([guide](docs/APPWRITE.md)).

### Mises à jour de Cassette

Au lancement, Cassette regarde s'il existe une version plus récente sur les [releases GitHub](https://github.com/Chaedd/Cassette/releases). Si oui, une fenêtre propose **Télécharger**, puis **Redémarrer et installer**. Le bouton de version (en haut à droite) lance une recherche manuelle. La version 0.1.0 n'a pas cette fonction : il faut installer la suivante à la main une fois.

## Utilisation

1. Colle un lien, choisis la qualité (**1080p** par défaut, **720p**, ou **Max** jusqu'à 2160p et plus), puis clique sur **Importer**. La vidéo est téléchargée dans un dossier temporaire.
2. Glisse les bords du cadre sur la forme d'onde, ou tape les temps dans **Début** / **Fin** (`1:23.4`).
3. Choisis le format, puis **Exporter**.

| Raccourci | Action |
|---|---|
| Espace | Lire / pause l'extrait |
| I / O | Début / fin à la position actuelle |
| ← → | ±1 s (Maj : ±5 s) |

Pour récupérer une vidéo en qualité maximale : choisis **Max**, importe, clique sur **Tout garder**, puis exporte en **Original**. La vidéo et le son sont copiés tels quels, sans réencodage : c'est instantané et sans perte, souvent en `.webm` (VP9, lisible par VLC, les navigateurs et le lecteur Windows). Sur un extrait, la coupe en Original se cale sur les images clés et peut commencer quelques secondes plus tôt ; pour une coupe exacte, utilise MP4.

Exports : MP3 320 kb/s, WAV 16 bits 44,1 kHz, MP4 H.264 + AAC (réencodé pour couper à l'image près), GIF animé (480 px, 15 images/s, en boucle).

## Développement

Prérequis : [Node.js](https://nodejs.org) 20+.

```powershell
npm install
npm run bin     # télécharge bin/yt-dlp.exe et bin/ffmpeg.exe (une fois)
npm start       # lance l'app
npm run dist    # crée l'installeur dans dist/
```

### Publier une version

1. Augmente `version` dans `package.json` (ex. `0.2.0`) et commit sur `main`.
2. Lance `npm run release`, ou `npm run release -- notes.md` pour fournir tes notes. Le script construit l'installeur et crée la release `v0.2.0` avec `gh`, en y joignant `latest.yml` et le `.blockmap`. Ces deux fichiers sont indispensables à la mise à jour intégrée.

Pour tester la mise à jour sans publier, définis `CASSETTE_UPDATE_URL` sur un serveur qui sert un dossier `dist/` d'une version plus récente.

Sans `bin/`, l'app utilise yt-dlp et ffmpeg du `PATH`. `CASSETTE_YTDLP` / `CASSETTE_FFMPEG` forcent d'autres binaires. `npm run icon` régénère `build/icon.png` à partir de `build/icon.svg`.

- `src/main.js` : processus principal, fenêtre, IPC, binaires embarqués, mises à jour (yt-dlp et app)
- `src/media.js` : yt-dlp (infos, téléchargement) et ffmpeg (forme d'onde, export)
- `src/cloud.js` : connexion Discord/Google (OAuth Appwrite, retour local), historique, envoi et téléchargement des fichiers, règles de conservation
- `src/appwrite-config.js` : endpoint et ID du projet Appwrite, limites (5 extraits, 20 Mo, 30 jours)
- `functions/purge/` : fonction Appwrite, déclenchée à chaque envoi (et chaque nuit si le plan le permet), qui applique ces limites côté serveur
- `scripts/setup-appwrite.js` : crée la base, la table, le stockage et la fonction (`npm run setup:appwrite`)
- `src/preload.js` : pont sécurisé vers l'interface
- `src/renderer/` : interface (HTML/CSS/JS sans framework)
- `scripts/prepare-bin.js` : récupère yt-dlp ([release officielle](https://github.com/yt-dlp/yt-dlp/releases)) et ffmpeg ([build essentials de gyan.dev](https://www.gyan.dev/ffmpeg/builds/))

## Licences

ffmpeg est distribué sous GPL (voir `FFMPEG-LICENSE.txt` dans le dossier `resources/bin` de l'app installée). yt-dlp est sous licence Unlicense.

Ne télécharge que des contenus que tu as le droit de récupérer.
