// POST /functions/v1/request-audit
// Body: { message?: string }
// L'utilisateur authentifié demande un contact pour audit (payé par virement
// hors Stripe). On enregistre la demande dans admin_alerts pour que Léa la
// voie et contacte le client. Un nouveau toggle côté admin débloquera
// ensuite l'accès Audit (customers.audit_active = true).
import { supabase, requireUser, json, errorResponse, handleCors, withCors } from '../_shared/lib.ts'

Deno.serve(async (req) => {
  const cors = handleCors(req)
  if (cors) return cors
  if (req.method !== 'POST') return withCors(errorResponse('method_not_allowed', 405))

  const { user, error: authErr } = await requireUser(req)
  if (!user) return withCors(errorResponse(authErr ?? 'unauthorized', 401))

  let body: { message?: string } = {}
  try { body = await req.json() } catch { /* corps optionnel */ }
  const userMessage = (body.message ?? '').toString().trim().slice(0, 2000)

  // Récupère le customer et la sub active pour contexte dans l'alerte.
  const { data: customer } = await supabase
    .from('customers')
    .select('id, stripe_customer_id, email, audit_active')
    .eq('user_id', user.id)
    .maybeSingle()

  if (!customer) return withCors(errorResponse('no_customer', 404))
  if (customer.audit_active) return withCors(json({ status: 'already_active' }))

  const { data: sub } = await supabase
    .from('subscriptions')
    .select('metadata, status')
    .eq('stripe_customer_id', customer.stripe_customer_id)
    .in('status', ['active', 'trialing', 'past_due'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  const planKey = sub?.metadata?.plan_key ?? null

  // On évite les doublons : si une demande non acquittée existe déjà pour
  // ce customer, on renvoie "already_requested" au lieu d'en créer une 2e.
  const { data: existing } = await supabase
    .from('admin_alerts')
    .select('id')
    .eq('kind', 'audit_request')
    .eq('stripe_customer_id', customer.stripe_customer_id)
    .is('acknowledged_at', null)
    .limit(1)
    .maybeSingle()
  if (existing) return withCors(json({ status: 'already_requested' }))

  const msg = `Demande d'audit (virement) — ${customer.email ?? user.email} ${planKey ? '(' + planKey + ')' : ''}${userMessage ? ' — ' + userMessage : ''}`
  const { error: insErr } = await supabase.from('admin_alerts').insert({
    kind: 'audit_request',
    severity: 'info',
    message: msg,
    stripe_customer_id: customer.stripe_customer_id,
    email: customer.email ?? user.email ?? null,
    stripe_object_id: null,
    stripe_event_id: null,
    payload: { user_id: user.id, user_message: userMessage, plan_key: planKey },
  })
  if (insErr) return withCors(errorResponse('db_error: ' + insErr.message, 500))

  return withCors(json({ status: 'request_sent' }))
})
