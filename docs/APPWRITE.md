# Configurer Appwrite (connexion + historique)

À faire une seule fois, en 15 à 20 minutes. À la fin, Cassette aura besoin de deux valeurs : l'**endpoint** et l'**ID du projet**.

Ce que tu obtiens :

- connexion avec Discord ou Google ;
- les **5 derniers extraits** de chaque compte, avec leur fichier s'il fait **20 Mo ou moins** ;
- tout est **supprimé au bout de 30 jours**, par l'app et par une fonction côté serveur.

Dans tout le guide :

- `<endpoint>` est l'adresse de l'API, par exemple `https://fra.cloud.appwrite.io/v1` ;
- `<projet>` est l'ID du projet, visible dans **Settings** ou en haut du tableau de bord.

## 1. Créer le projet

1. Va sur [cloud.appwrite.io](https://cloud.appwrite.io) et crée un compte. Le plan **Free** suffit.
2. **Create project**. Nom : `Cassette`. Choisis une région proche (ex. *Frankfurt*).
3. Note l'**endpoint** et l'**ID du projet**, affichés dans **Settings** (ou dans **Overview**, puis **Integrations**).

## 2. Autoriser le retour vers Cassette

1. Menu de gauche : **CONNECT**, puis **Apps** (dans les anciennes versions de la console : **Overview**, puis **Add platform**).
2. Ajoute une app (ou plateforme) de type **Web**.
3. Nom : `Cassette`, hostname : `localhost`, puis enregistre. Ignore les étapes d'installation du SDK proposées ensuite.

Sans cette étape, Appwrite refuse de renvoyer la connexion vers l'app.

## 3. Activer Discord

1. Dans Appwrite : **Auth**, puis l'onglet **Social providers**, puis **Discord**. Copie l'**URI** affichée en bas, qui ressemble à `https://<…>/v1/account/sessions/oauth2/callback/discord/<projet>`.
2. Va sur le [portail développeur Discord](https://discord.com/developers/applications), puis **New Application** (nom : `Cassette`). Ouvre l'onglet **OAuth2** :
   - copie le **Client ID** ;
   - clique sur **Reset Secret** et copie le **Client Secret** ;
   - dans **Redirects**, colle l'URI copiée à l'étape 1 et enregistre.
3. De retour dans Appwrite, sur la fenêtre Discord : colle l'**App ID** (le Client ID) et l'**App Secret**, active le fournisseur et clique sur **Update**.

## 4. Activer Google

1. Dans Appwrite : **Auth**, puis l'onglet **Social providers**, puis **Google**. Copie l'**URI** affichée.
2. Va sur la [console Google Cloud](https://console.cloud.google.com) et crée un projet `Cassette`. Ensuite, dans **APIs & Services** :
   - **OAuth consent screen** (ou **Google Auth Platform**) : type **External**, nom `Cassette`, avec ton e-mail. Tant que l'app est en mode **Testing**, ajoute dans **Test users** les adresses Gmail qui pourront se connecter. Pour l'ouvrir à tout le monde, passe en **In production**.
   - **Credentials**, puis **Create credentials**, puis **OAuth client ID**. Choisis **Web application**, ajoute l'URI de l'étape 1 dans **Authorized redirect URIs**, crée le client et copie le **Client ID** et le **Client Secret**.
3. Dans Appwrite, sur la fenêtre Google : colle les deux valeurs, active le fournisseur et clique sur **Update**.

## 5. Créer la base, le stockage et la purge (automatique)

1. Dans Appwrite : **CONNECT**, puis **API Keys**, puis **Create API key**.
   - Nom : `setup cassette`, expiration : 1 jour suffit.
   - Coche **Databases** (tout), **Storage** (tout) et **Functions** (tout).
   - Copie la clé (**Secret**).
2. Dans un terminal, dans le dossier de Cassette :

```powershell
$env:CASSETTE_APPWRITE_ENDPOINT = "<endpoint>"
$env:CASSETTE_APPWRITE_PROJECT = "<projet>"
$env:APPWRITE_API_KEY = "<clé API>"
npm run setup:appwrite
```

Le script crée :

- la base `cassette` et la table `clips` (l'historique). Chaque ligne n'est lisible et supprimable que par son auteur ;
- le stockage `exports`, limité à **20 Mo par fichier** (refusé par le serveur au-delà), en MP3, WAV, MP4, GIF, WebM et MKV seulement et chiffré ;
- la fonction `purge`, lancée **à chaque nouvel extrait ou nouveau fichier**, et aussi **chaque nuit à 3 h (UTC)** si ton plan autorise la planification (le plan gratuit ne l'autorise pas : le script s'en passe alors). Elle garde les 5 derniers extraits de chaque compte, supprime tout ce qui a plus de 30 jours, et efface les fichiers orphelins.

Le script peut être relancé sans risque, par exemple après une mise à jour de la purge. La clé API ne sert qu'à ce script : **ne la mets jamais dans l'app**. Tu peux la supprimer ensuite.

3. Dans **Functions**, puis **Purge Cassette**, attends que le déploiement soit **Ready** (environ 1 minute). Tu peux cliquer sur **Execute** pour la tester : la réponse indique combien de lignes et de fichiers ont été supprimés.

## 6. Brancher Cassette

Mets l'endpoint et l'ID du projet dans [`src/appwrite-config.js`](../src/appwrite-config.js), ou donne-les à Claude. Ces deux valeurs sont publiques : la sécurité repose sur les permissions créées à l'étape 5.

Pour tester sans modifier le fichier :

```powershell
$env:CASSETTE_APPWRITE_ENDPOINT = "<endpoint>"
$env:CASSETTE_APPWRITE_PROJECT = "<projet>"
npm start
```

## Changer les limites

Les valeurs (5 extraits, 20 Mo, 30 jours) sont dans `src/appwrite-config.js` pour l'app. Pour la fonction, elles sont dans les variables `MAX_ITEMS` et `MAX_AGE_DAYS` (**Functions**, puis **Purge Cassette**, puis **Settings**, puis **Environment variables**). Après un changement de la limite de taille, relance `npm run setup:appwrite`.

## Sécurité

Le dépôt est public, donc l'endpoint et l'ID du projet le sont aussi. C'est normal : n'importe qui peut lancer Cassette et se connecter avec son propre compte. La sécurité repose sur trois protections.

1. **Permissions** : chaque extrait et chaque fichier n'est lisible et supprimable que par le compte qui l'a créé. Personne ne peut lire les extraits d'un autre compte.
2. **Filtre dans l'app** : même si quelqu'un crée, en appelant l'API directement, une entrée lisible par tous, Cassette n'affiche et ne compte que les extraits qui appartiennent au compte connecté, et à lui seul.
3. **Fonction `purge`** : elle se déclenche à chaque nouvel extrait ou nouveau fichier (et chaque nuit si ton plan le permet). À chaque passage, elle vérifie **tous les comptes** et supprime aussitôt :
   - toute entrée ou fichier qui n'est pas privé à un seul compte ;
   - les extraits au-delà de 5 par compte ;
   - les fichiers au-delà de 2 envois en cours par compte.

   Remplir le stockage en contournant l'app n'est donc plus possible.

### À faire dans la console (une fois)

**Auth → Settings** (méthodes de connexion) : désactive tout ce que Cassette n'utilise pas, c'est-à-dire **Email/Password**, **Anonymous**, **Magic URL**, **Email OTP** et **Phone**. Cassette n'utilise que Discord et Google. Les autres méthodes, activées par défaut, permettraient de créer des comptes à volonté sans passer par Discord ou Google.

Facultatif : **Auth → Security**, puis **Users limit**, pour plafonner le nombre total de comptes.

### Après une mise à jour de la purge

Relance `npm.cmd run setup:appwrite` avec une clé API temporaire (droits Databases, Storage et Functions), puis supprime la clé. Le script met à jour la fonction, ses déclencheurs et les formats acceptés.

Une clé API ne doit jamais être commitée ni mise dans l'app : elle ne sert qu'à ce script.
