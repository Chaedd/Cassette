'use strict';

// Applique le thème avant l'affichage (évite un flash clair au lancement).
// Choix mémorisé ; sinon, suit le thème de Windows.
(() => {
  let theme = null;
  try {
    theme = localStorage.getItem('cassette-theme');
  } catch {
    /* stockage indisponible */
  }
  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = theme;
})();
