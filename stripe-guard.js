/* Nomos Hygiène+ — garde-fou Stripe.
 *
 * Chargé sur haccp.html et audit/audit.html pour les comptes Hygiène+
 * (ceux dont haccp_session_v10 porte hygienePlus:true). Vérifie en tâche
 * de fond que l'abonnement Stripe est bien actif. Si canceled/unpaid/
 * incomplete : purge la session locale et redirige vers tarifs.html.
 *
 * Les comptes BLU BLU (sans hygienePlus) ne sont jamais vérifiés : ce
 * script sort immédiatement et ne fait aucun appel réseau.
 */
(function(){
  'use strict';
  var SESSION_KEYS = ['haccp_session_v10', 'haccp_session', 'nomos_sess'];
  function getSess(){
    for (var i=0;i<SESSION_KEYS.length;i++){
      try { var s = sessionStorage.getItem(SESSION_KEYS[i]); if (s) { var o = JSON.parse(s); if (o) return o; } } catch(e){}
      try { var l = localStorage.getItem(SESSION_KEYS[i]); if (l) { var o2 = JSON.parse(l); if (o2) return o2; } } catch(e){}
    }
    return null;
  }
  var sess = getSess();
  if (!sess || sess.hygienePlus !== true) return;

  var SUPABASE_URL = 'https://kiknaxuzpovvivkjqzss.supabase.co';
  var SUPABASE_ANON = 'sb_publishable_hH7xvXyplV50Ob28-T1qBw_4jivVaN9';

  // Cache court : on évite de requêter my-subscription à chaque navigation.
  // 5 min de confiance en l'état mémorisé.
  var CACHE_KEY = 'hp_stripe_status';
  var CACHE_TTL_MS = 5 * 60 * 1000;
  function readCache() {
    try {
      var raw = sessionStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.at) return null;
      if (Date.now() - o.at > CACHE_TTL_MS) return null;
      return o.status || null;
    } catch(e) { return null; }
  }
  function writeCache(status) {
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ status: status, at: Date.now() })); } catch(e){}
  }

  function purgeAndRedirect(reason) {
    var LS_KILL = [
      'haccp_session_v10','haccp_session','haccp_etab','haccp_etab_id',
      'haccp_last_code','hp_onboarded',CACHE_KEY
    ];
    try { for (var j=0;j<LS_KILL.length;j++) { localStorage.removeItem(LS_KILL[j]); sessionStorage.removeItem(LS_KILL[j]); } } catch(e){}
    // On évite les boucles : si on est déjà sur tarifs.html, on ne redirige pas.
    if (/tarifs\.html/i.test(location.pathname)) return;
    var sep = location.pathname.indexOf('/audit/') >= 0 ? '../' : '';
    location.href = sep + 'tarifs.html?suspended=' + encodeURIComponent(reason || 'inactive');
  }

  var cached = readCache();
  if (cached === 'canceled' || cached === 'unpaid' || cached === 'incomplete' || cached === 'incomplete_expired') {
    purgeAndRedirect(cached);
    return;
  }
  if (cached === 'active' || cached === 'trialing' || cached === 'past_due') {
    // OK : rien à faire côté UI pour cet appel. On laisse l'app charger
    // normalement. Un prochain passage sur portail.html affichera le
    // bandeau past_due.
    return;
  }

  // Pas de cache ou cache expiré : on vérifie en tâche de fond. L'app
  // continue de charger pendant ce temps : on ne bloque jamais le rendu
  // pour éviter de pénaliser un client payant hors-ligne ou sur un
  // réseau lent.
  import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm').then(function(mod){
    var sb = mod.createClient(SUPABASE_URL, SUPABASE_ANON);
    sb.auth.getSession().then(function(r){
      var authSess = r && r.data && r.data.session;
      if (!authSess || !authSess.access_token) {
        // Déconnecté Supabase : on ne purge pas (pour laisser le temps à
        // un refresh de session). L'utilisateur devra se reconnecter
        // sur connexion.html s'il veut regénérer un token.
        return;
      }
      fetch(SUPABASE_URL + '/functions/v1/my-subscription', {
        headers: { 'Authorization': 'Bearer ' + authSess.access_token, 'apikey': SUPABASE_ANON }
      })
      .then(function(res){ return res.ok ? res.json() : null; })
      .then(function(data){
        var sub = data && data.subscription;
        var status = sub ? sub.status : 'none';
        writeCache(status);
        if (!sub || status === 'canceled' || status === 'unpaid' || status === 'incomplete' || status === 'incomplete_expired') {
          purgeAndRedirect(status);
        }
      })
      .catch(function(){ /* réseau KO : on laisse l'app tourner */ });
    });
  }).catch(function(){ /* module KO : on laisse l'app tourner */ });
})();
