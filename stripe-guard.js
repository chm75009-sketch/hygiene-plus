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
  // On memorise aussi d'OU la session a ete lue pour ne reecrire QUE cette
  // clef (chaque clef peut porter une structure legerement differente).
  var _sessKey = null;
  var _sessStore = null; // 'session' | 'local'
  function getSess(){
    for (var i=0;i<SESSION_KEYS.length;i++){
      try { var s = sessionStorage.getItem(SESSION_KEYS[i]); if (s) { var o = JSON.parse(s); if (o) { _sessKey = SESSION_KEYS[i]; _sessStore = 'session'; return o; } } } catch(e){}
      try { var l = localStorage.getItem(SESSION_KEYS[i]); if (l) { var o2 = JSON.parse(l); if (o2) { _sessKey = SESSION_KEYS[i]; _sessStore = 'local'; return o2; } } } catch(e){}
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
      return { status: o.status || null, audit_active: !!o.audit_active, plan_key: o.plan_key || null };
    } catch(e) { return null; }
  }
  function writeCache(status, auditActive, planKey) {
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ status: status, audit_active: !!auditActive, plan_key: planKey || null, at: Date.now() })); } catch(e){}
    /* Expose le plan dans localStorage pour que haccp.html puisse
       verrouiller les modules hors offre sans refaire l appel. Partage
       la meme source de verite que le cache session. */
    try { if (planKey) localStorage.setItem('hp_plan_key', String(planKey)); } catch(e){}
  }

  // Synchronise le codeType de la session legacy avec l'état admin de l'Audit :
  // audit_active=true  → codeType='complet' (débloque la carte Audit)
  // audit_active=false → codeType='traca'   (verrouille la carte Audit)
  // Sans effet sur les comptes BLU BLU (déjà écartés en haut).
  // On n'ecrit QUE dans la clef/storage d'ou la session a ete lue pour
  // ne pas ecraser une autre structure (ex: nomos_sess d'une autre app).
  function syncAuditCodeType(auditActive) {
    try {
      var wantType = auditActive ? 'complet' : 'traca';
      if (sess.codeType === wantType) return;
      sess.codeType = wantType;
      if (!_sessKey) return;
      var payload = JSON.stringify(sess);
      if (_sessStore === 'session') sessionStorage.setItem(_sessKey, payload);
      else localStorage.setItem(_sessKey, payload);
    } catch(e){}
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
  if (cached && (cached.status === 'canceled' || cached.status === 'unpaid' || cached.status === 'incomplete' || cached.status === 'incomplete_expired')) {
    purgeAndRedirect(cached.status);
    return;
  }
  if (cached && (cached.status === 'active' || cached.status === 'trialing' || cached.status === 'past_due')) {
    // OK : rien à faire côté UI pour cet appel. On applique seulement la
    // synchronisation du codeType legacy avec l'Audit activé côté admin.
    syncAuditCodeType(cached.audit_active);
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
        var auditActive = !!(data && data.audit_active);
        var planKey = sub ? (sub.plan_key || null) : null;
        writeCache(status, auditActive, planKey);
        if (!sub || status === 'canceled' || status === 'unpaid' || status === 'incomplete' || status === 'incomplete_expired') {
          purgeAndRedirect(status);
          return;
        }
        syncAuditCodeType(auditActive);
      })
      .catch(function(){ /* réseau KO : on laisse l'app tourner */ });
    });
  }).catch(function(){ /* module KO : on laisse l'app tourner */ });
})();
