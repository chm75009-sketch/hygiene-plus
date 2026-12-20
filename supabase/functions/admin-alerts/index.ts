// GET  /functions/v1/admin-alerts           -> liste des alertes (filtrees par ack)
// PATCH /functions/v1/admin-alerts?id=uuid   -> marque l'alerte comme acquittee
// Securise par liste blanche d'emails administrateurs (env ADMIN_EMAILS).
import { supabase, requireUser, json, errorResponse, handleCors, withCors } from '../_shared/lib.ts'

function isAdmin(email: string): boolean {
  const list = (Deno.env.get('ADMIN_EMAILS') ?? '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean)
  if (list.length === 0) return false
  return list.includes(email.toLowerCase())
}

Deno.serve(async (req) => {
  const cors = handleCors(req)
  if (cors) return cors

  const { user, error: authErr } = await requireUser(req)
  if (!user) return withCors(errorResponse(authErr ?? 'unauthorized', 401))
  if (!isAdmin(user.email ?? '')) return withCors(errorResponse('forbidden', 403))

  const url = new URL(req.url)

  if (req.method === 'GET') {
    const onlyOpen = url.searchParams.get('open') !== '0'
    let q = supabase
      .from('admin_alerts')
      .select('id, kind, severity, message, email, stripe_customer_id, stripe_object_id, acknowledged_at, created_at')
      .order('created_at', { ascending: false })
      .limit(100)
    if (onlyOpen) q = q.is('acknowledged_at', null)

    const { data, error } = await q
    if (error) return withCors(errorResponse('db_error: ' + error.message, 500))
    return withCors(json({ alerts: data ?? [] }))
  }

  if (req.method === 'PATCH') {
    // PATCH ?id=uuid              -> acquitte l'alerte
    // PATCH ?toggle_audit=email   -> active l'Audit (ou le désactive) sur le customer
    const toggleEmail = url.searchParams.get('toggle_audit')
    if (toggleEmail) {
      const email = toggleEmail.trim().toLowerCase()
      // Recherche case-insensitive et on prend le customer le plus recent si
      // plusieurs rangs partagent cet email (pas de contrainte UNIQUE sur email).
      const { data: custs, error: selErr } = await supabase
        .from('customers')
        .select('id, audit_active, email, created_at')
        .ilike('email', email)
        .order('created_at', { ascending: false })
        .limit(1)
      if (selErr) return withCors(errorResponse('db_error: ' + selErr.message, 500))
      const cust = custs && custs[0]
      if (!cust) return withCors(errorResponse('no_customer_for_email', 404))
      const nextVal = !cust.audit_active
      const { error: updErr } = await supabase
        .from('customers')
        .update({ audit_active: nextVal, updated_at: new Date().toISOString() })
        .eq('id', cust.id)
      if (updErr) return withCors(errorResponse('db_error: ' + updErr.message, 500))
      // Trace admin : alerte info AUTO-ACQUITTEE (historique, pas action a faire)
      const nowIso = new Date().toISOString()
      await supabase.from('admin_alerts').insert({
        kind: nextVal ? 'audit_activated' : 'audit_deactivated',
        severity: 'info',
        message: (nextVal ? 'Audit active' : 'Audit desactive') + ' pour ' + (cust.email ?? email) + ' par ' + (user.email ?? user.id),
        email: cust.email ?? email,
        acknowledged_at: nowIso,
        payload: { by: user.email, customer_id: cust.id, audit_active: nextVal },
      })
      // On acquitte aussi la demande en attente (audit_request) du client
      // si on vient d'activer son Audit, pour nettoyer la liste "A traiter".
      if (nextVal) {
        await supabase
          .from('admin_alerts')
          .update({ acknowledged_at: nowIso })
          .eq('kind', 'audit_request')
          .ilike('email', email)
          .is('acknowledged_at', null)
      }
      return withCors(json({ status: 'ok', audit_active: nextVal, email: cust.email ?? email }))
    }

    const id = url.searchParams.get('id')
    if (!id) return withCors(errorResponse('missing_id'))
    const { error } = await supabase
      .from('admin_alerts')
      .update({ acknowledged_at: new Date().toISOString() })
      .eq('id', id)
    if (error) return withCors(errorResponse('db_error: ' + error.message, 500))
    return withCors(json({ status: 'acknowledged' }))
  }

  return withCors(errorResponse('method_not_allowed', 405))
})
