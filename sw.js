/* HACCP Pro — Service Worker (PWA)
 * Strategie hybride pour avoir le beurre ET l'argent du beurre :
 *  - COQUILLE de l'app (page, script.js, style.css…) = RESEAU D'ABORD avec un
 *    court delai, repli sur le cache. => des qu'il y a du reseau, l'appareil
 *    charge TOUJOURS la derniere version (fini les iPhone bloques sur un vieux
 *    build, plus besoin de reinstaller). Sans reseau / au reveil de veille, on
 *    retombe vite sur le cache : l'app reste utilisable hors-ligne.
 *  - Ressources stables (images, icones, slides) = CACHE D'ABORD + revalidation
 *    en arriere-plan : chargement instantane, mise a jour discrete.
 * Les CDN externes (Supabase, Chart.js, polices…) ne sont pas interceptes.
 */
const CACHE = 'haccp-pro-v733';
const CORE = [
  './',
  './accueil.html',
  './index.html',
  './haccp.html',
  './portail.html',
  './mentions.html',
  './politique-confidentialite.html',
  './cgv.html',
  './cgu.html',
  './registre-traitements.html',
  './contrat-sous-traitance.html',
  './style.css',
  './pms_secteurs.js',
  './nomos-access.js',
  './script.js',
  './patch_photo_bl.js',
  './pms_generateur.js',
  './dossier_admin.js',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './img/logo-audit.png',
  './img/logo-traca.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './slides/slide-1.webp',
  './slides/slide-2.webp',
  './slides/slide-3.webp',
  './slides/slide-4.webp',
  './slides/slide-5.webp',
  './slides/slide-6.webp',
  './slides/slide-7.webp',
  './slides/slide-8.webp',
  // Module Audit (ExpertAudit / Nomos) — même PWA, même scope « / ».
  './audit/index.html',
  './audit/audit.html',
  './audit/controles.html',
  './audit/documents.html',
  './audit/sanctions.html',
  './audit/tarifs.html',
  './audit/shared.js',
  './audit/icon-192.png',
  './audit/apple-touch-icon.png'
];

// SW-3 — CDN critiques mis en cache pour que l'app fonctionne VRAIMENT hors-ligne
// (sinon, au premier lancement hors-ligne avant que le cache soit « chaud », un
// script externe manquant pouvait laisser une page noire). Stratégie : cache
// d'abord, revalidation en arrière-plan. Versions figées côté index.html (SW-2).
const CDN_HOSTS = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.allSettled(CORE.map((u) => cache.add(u)))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
    // Ne PLUS forcer le rechargement de toutes les fenetres a l'activation du SW :
    // cela ejectait l'utilisateur EN PLEINE SAISIE (perte du champ/du controle en cours).
    // La page (haccp.html) gere elle-meme une mise a jour DOUCE : elle ne recharge que
    // sur un ecran neutre, sinon elle propose un bouton « Mettre a jour ».
  );
});

// Met a jour le cache en arriere-plan (ne bloque jamais la reponse).
// Timeout reseau pour ne jamais laisser une requete tirer en longueur.
function revalidate(req) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  return fetch(req, { signal: ctrl.signal }).then((res) => {
    clearTimeout(t);
    if (res && (res.ok || res.type === 'opaque')) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  }).catch(() => {
    clearTimeout(t);
    return null;
  });
}

// COQUILLE DE L'APP (index.html, script.js…) : CACHE D'ABORD + revalidation en
// arriere-plan SANS DELAI (« stale-while-revalidate »).
//  • Pourquoi : script.js fait ~1,2 Mo. L'ancienne strategie « reseau d'abord »
//    avec abandon a 2,5 s ne finissait JAMAIS le telechargement sur mobile, donc
//    le cache n'etait jamais mis a jour et l'appareil restait sur un vieux build.
//  • Maintenant : on sert le cache tout de suite (instantane, marche hors-ligne),
//    et on telecharge la nouvelle version EN ENTIER en arriere-plan (aucun
//    timeout, aucun abandon) pour la prochaine ouverture. La livraison immediate
//    d'une grosse mise a jour reste assuree par le bump de version (CACHE), dont
//    l'event `install` recharge tout le CORE puis declenche un reload (cf. page).
function shellStrategy(req) {
  return caches.match(req).then((cached) => {
    const network = fetch(req).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => null);
    if (cached) return cached;                 // rapide + maj silencieuse en fond
    // Pas encore en cache : on attend le reseau, repli ultime BLINDÉ sur la page
    // d'accueil (ignoreSearch pour tolerer un start_url avec query/hash) → plus
    // jamais de page noire hors-ligne si la coquille est en cache.
    return network.then((res) => res
      || caches.match('./index.html', { ignoreSearch: true })
           .then((r) => r || caches.match('./', { ignoreSearch: true })));
  });
}

// SW-5 — NAVIGATION (ouverture / rechargement de l'app) : RESEAU D'ABORD.
//  La page HTML est petite (quelques Ko) et c'est ELLE qui reference la version
//  des scripts (script.js?v=NNN). En la rechargeant depuis le reseau a chaque
//  ouverture (quand il y a du reseau), l'appareil voit TOUJOURS la derniere
//  version immediatement — plus besoin de fermer/rouvrir plusieurs fois. Repli
//  rapide sur le cache si hors-ligne / reseau lent (delai 3,5 s).
function navStrategy(req) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 3500);
  return fetch(new Request(req.url, { cache: 'reload', credentials: 'same-origin' }), { signal: ctrl.signal }).then((res) => {
    clearTimeout(t);
    if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}); }
    return res;
  }).catch(() => {
    clearTimeout(t);
    return caches.match(req, { ignoreSearch: true })
      .then((r) => r || caches.match('./index.html', { ignoreSearch: true })
        .then((r2) => r2 || caches.match('./', { ignoreSearch: true })));
  });
}

// SW-3 — CDN critiques : cache d'abord + revalidation. Sert la version en cache
// instantanement (et hors-ligne), met a jour en fond quand il y a du reseau.
function cdnStrategy(req) {
  return caches.match(req).then((cached) => {
    const network = fetch(req).then((res) => {
      if (res && (res.ok || res.type === 'opaque')) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => null);
    return cached || network;
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // SW-3 — CDN critiques (Supabase, Dexie, Chart.js, polices…) : on les met en
  // cache pour un fonctionnement hors-ligne complet (au lieu de les ignorer).
  if (url.origin !== self.location.origin) {
    if (CDN_HOSTS.indexOf(url.hostname) !== -1) {
      event.respondWith(cdnStrategy(req));
    }
    return; // autres origines (ex. Supabase REST) : laisser passer normalement
  }

  const path = url.pathname;
  // SW-4 — L'app Audit (/audit/) doit TOUJOURS afficher la derniere version quand
  // il y a du reseau (ses pages n'ont pas le rechargement auto de l'app principale,
  // et le « cache d'abord » les figeait sur une vieille version). => RESEAU D'ABORD,
  // repli sur le cache uniquement hors-ligne.
  if (path.indexOf('/audit/') !== -1) {
    // RESEAU D'ABORD en CONTOURNANT le cache HTTP du navigateur (cache:'reload').
    // Sans ça, fetch() pouvait servir un shared.js figé par le cache HTTP (que la
    // reinstallation de l'app ne vide pas) → l'app Audit restait sur une vieille
    // version meme apres un nouveau deploiement. Repli sur le cache hors-ligne.
    event.respondWith(
      fetch(new Request(req.url, { cache: 'reload', credentials: 'same-origin' })).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => caches.match(req))
    );
    return;
  }
  // SW-5 — NAVIGATION : reseau d'abord (voir navStrategy) → derniere version tout
  // de suite quand il y a du reseau. La page HTML est petite, aucun risque de
  // timeout comme avec le gros script.js.
  if (req.mode === 'navigate') {
    event.respondWith(navStrategy(req));
    return;
  }
  // SW-1 : l'app est servie sur un sous-chemin (ex. /HACCP17-FACILE/), donc
  // `path === '/'` ne matchait jamais. On matche aussi la racine réelle (scope).
  let scopePath = '/';
  try { scopePath = new URL(self.registration.scope).pathname; } catch (e) {}
  // Coquille de l'app : fichiers de code versionnes (script.js?v=NNN…). Comme
  // l'URL change a chaque version, le « cache d'abord » sert quand meme la bonne.
  const isShell = path === '/'
    || path === scopePath
    || /\/(index\.html|script\.js|style\.css|patch_photo_bl\.js)$/.test(path);

  if (isShell) {
    // Cache d'abord + mise a jour complete en arriere-plan (voir shellStrategy).
    event.respondWith(shellStrategy(req));
    return;
  }

  // Autres ressources same-origin (images, icones, slides…) : cache d'abord,
  // revalidation en arriere-plan.
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = revalidate(req);
      return cached || network.then((res) => res || cached);
    })
  );
});
