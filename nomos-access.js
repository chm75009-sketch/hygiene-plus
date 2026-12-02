/* Nomos — module d'accès partagé entre Traça (haccp.html) et Audit (audit/audit.html).
 *
 * Définit la convention unifiée des types de codes et la fonction centrale
 * getCodeAccess(codeOrSession) qui dit à qui tel code donne accès à quoi.
 *
 * Types reconnus :
 *   - 'traca-decouverte' : Traça 7 jours (découverte)
 *   - 'traca'            : Traça permanent
 *   - 'audit'            : Audit permanent (consulter ses rapports publiés par l'admin)
 *   - 'docs'             : Documents réglementaires seuls
 *   - 'full'             : Audit + Documents (ancien type, inchangé)
 *   - 'complet'          : Traça + Audit + Documents permanent
 *   - 'admin_temp'       : session technique de l'admin pendant un audit client
 *
 * Compatibilité : les types historiques 'audit', 'docs', 'full' ne sont jamais
 * modifiés. Les nouveaux types s'ajoutent à côté. L'original BLU BLU, qui ne
 * connaît que les anciens types, continue de fonctionner à l'identique.
 */
(function (global) {
  'use strict';

  var DAY = 24 * 60 * 60 * 1000;
  var DECOUVERTE_JOURS = 7;

  /* Retourne un objet { traca, audit, docs, decouverte } indiquant ce qui est
   * accessible pour un code (ou pour la session courante). Chaque champ est
   * un booléen. decouverte=true signale un accès à durée limitée. */
  function getCodeAccess(input) {
    var type = '';
    if (!input) return { traca: false, audit: false, docs: false, decouverte: false };
    if (typeof input === 'string') type = input;
    else if (input.codeType) type = input.codeType;
    else if (input.type) type = input.type;

    switch (type) {
      case 'traca-decouverte':
        return { traca: true, audit: false, docs: false, decouverte: true };
      case 'traca':
        return { traca: true, audit: false, docs: false, decouverte: false };
      case 'audit':
        return { traca: false, audit: true, docs: false, decouverte: false };
      case 'docs':
        return { traca: false, audit: false, docs: true, decouverte: false };
      case 'full':
        return { traca: false, audit: true, docs: true, decouverte: false };
      case 'complet':
        return { traca: true, audit: true, docs: true, decouverte: false };
      case 'admin_temp':
        return { traca: false, audit: true, docs: true, decouverte: false };
      default:
        return { traca: false, audit: false, docs: false, decouverte: false };
    }
  }

  /* Vrai si le code est périmé.
   *  - Pour 'traca-decouverte' : expire 7 jours après usedAt (ou created).
   *  - Pour tout autre type : respecte uniquement le champ 'exp' s'il est posé.
   *    Les types 'audit', 'traca', 'full', 'complet' n'ont pas d'expiration
   *    automatique : ils vivent tant que le code existe en base. */
  function isCodeExpired(code) {
    if (!code) return false;
    if (code.exp) {
      try { if (new Date(code.exp) < new Date()) return true; } catch (e) {}
    }
    if (code.type === 'traca-decouverte') {
      var start = code.usedAt || code.created;
      if (!start) return false;
      return (Date.now() - start) > DECOUVERTE_JOURS * DAY;
    }
    return false;
  }

  /* Nombre de jours restants pour un code découverte, sinon null. */
  function daysLeft(code) {
    if (!code || code.type !== 'traca-decouverte') return null;
    var start = code.usedAt || code.created;
    if (!start) return DECOUVERTE_JOURS;
    var elapsedDays = (Date.now() - start) / DAY;
    var remaining = DECOUVERTE_JOURS - elapsedDays;
    return Math.max(0, Math.ceil(remaining));
  }

  /* Libellé humain pour un type (pour l'UI). */
  function labelForType(type) {
    switch (type) {
      case 'traca-decouverte': return 'Traça — découverte 7 jours';
      case 'traca':            return 'Traça';
      case 'audit':            return 'Audit HACCP';
      case 'docs':             return 'Documents réglementaires';
      case 'full':             return 'Audit + Documents';
      case 'complet':          return 'Pack complet (Traça + Audit + Documents)';
      case 'admin_temp':       return 'Session admin temporaire';
      default:                 return type || '—';
    }
  }

  global.NomosAccess = {
    DECOUVERTE_JOURS: DECOUVERTE_JOURS,
    getCodeAccess: getCodeAccess,
    isCodeExpired: isCodeExpired,
    daysLeft: daysLeft,
    labelForType: labelForType
  };
})(typeof window !== 'undefined' ? window : this);
