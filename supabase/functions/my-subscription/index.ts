// GET /functions/v1/my-subscription
// Renvoie la subscription active de l'utilisateur Supabase authentifie
// (ou null). Utilise par portail.html pour debloquer l'acces apres paiement.
import { supabase, requireUser, json, errorResponse, handleCors, withCors } from '../_shared/lib.ts'

Deno.serve(async (req) => {
  const cors = handleCors(req)
  if (cors) return cors
  if (req.method !== 'GET') return withCors(errorResponse('method_not_allowed', 405))

  const { user, error: authErr } = await requireUser(req)
  if (!user) return withCors(errorResponse(authErr ?? 'unauthorized', 401))

  const { data: customer } = await supabase
    .from('customers')
    .select('id, stripe_customer_id, audit_active')
    .eq('user_id', user.id)
    .maybeSingle()

  if (!customer) {
    return withCors(json({ subscription: null, audit_active: false }))
  }

  const auditActive = !!customer.audit_active

  // 1) Priorité à la sub ACTIVE / TRIALING / PAST_DUE la plus récente.
  const { data: active } = await supabase
    .from('subscriptions')
    .select('id, status, price_id, current_period_end, cancel_at_period_end, metadata')
    .eq('stripe_customer_id', customer.stripe_customer_id)
    .in('status', ['active', 'trialing', 'past_due'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (active) {
    return withCors(json({
      subscription: {
        id: active.id,
        status: active.status,
        plan_key: active.metadata?.plan_key ?? null,
        commitment: active.metadata?.commitment ?? null,
        current_period_end: active.current_period_end,
        cancel_at_period_end: active.cancel_at_period_end,
      },
      audit_active: auditActive,
    }))
  }

  // 2) Pas de sub active : on remonte la dernière sub TOUT statut confondu,
  // pour que le front puisse afficher "Accès suspendu" avec la raison
  // exacte (canceled, unpaid, incomplete...) au lieu d'un simple "no sub".
  const { data: last } = await supabase
    .from('subscriptions')
    .select('id, status, price_id, current_period_end, cancel_at_period_end, metadata')
    .eq('stripe_customer_id', customer.stripe_customer_id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (!last) {
    return withCors(json({ subscription: null, audit_active: auditActive }))
  }

  return withCors(json({
    subscription: {
      id: last.id,
      status: last.status,
      plan_key: last.metadata?.plan_key ?? null,
      commitment: last.metadata?.commitment ?? null,
      current_period_end: last.current_period_end,
      cancel_at_period_end: last.cancel_at_period_end,
    },
    audit_active: auditActive,
  }))
})
