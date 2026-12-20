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
    .select('id, stripe_customer_id')
    .eq('user_id', user.id)
    .maybeSingle()

  if (!customer) {
    return withCors(json({ subscription: null }))
  }

  const { data: sub } = await supabase
    .from('subscriptions')
    .select('id, status, price_id, current_period_end, cancel_at_period_end, metadata')
    .eq('stripe_customer_id', customer.stripe_customer_id)
    .in('status', ['active', 'trialing', 'past_due'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (!sub) {
    return withCors(json({ subscription: null }))
  }

  return withCors(json({
    subscription: {
      id: sub.id,
      status: sub.status,
      plan_key: sub.metadata?.plan_key ?? null,
      commitment: sub.metadata?.commitment ?? null,
      current_period_end: sub.current_period_end,
      cancel_at_period_end: sub.cancel_at_period_end,
    }
  }))
})
