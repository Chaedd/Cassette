'use strict';

// Projet Appwrite utilisé pour la connexion et l'historique (voir docs/APPWRITE.md).
// L'ID de projet est public : la sécurité repose sur les permissions
// (chaque extrait n'est lisible et supprimable que par son auteur).
module.exports = {
  endpoint: process.env.CASSETTE_APPWRITE_ENDPOINT ?? 'https://fra.cloud.appwrite.io/v1',
  projectId: process.env.CASSETTE_APPWRITE_PROJECT ?? '6b09ff2e003a9fa6829b', // projet « Cassette Data »
  databaseId: 'cassette',
  tableId: 'clips',
  bucketId: 'exports',

  // Règles de conservation (appliquées par l'app et par la fonction « purge » côté serveur)
  maxItems: 5, // éléments gardés par compte
  maxFileBytes: 20 * 1024 * 1024, // 20 Mo par fichier
  maxAgeDays: 30, // purge au bout d'un mois
};
