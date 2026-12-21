import { stripe, supabase, requireUser, json, errorResponse, handleCors, withCors } from '../_shared/lib.ts'

// Portal Configurations Stripe (voir Dashboard > Billing > Customer portal) :
// - FLEX    : annulation libre (at_period_end), aucun lock
// - ENGAGED : annulation desactivee (engagement 12 mois, contact service client)
const PORTAL_CFG_FLEX = Deno.env.get('STRIPE_PORTAL_CONFIG_FLEX') ?? 'bpc_1UooL2Le66Mq2o88HIYqRKww'
const PORTAL_CFG_ENGAGED = Deno.env.get('STRIPE_PORTAL_CONFIG_ENGAGED') ?? 'bpc_1UooLELe66Mq2o88fmB9NJww'

Deno.serve(async (req) => {
  const cors = handleCors(req)
  if (cors) return cors
  if (req.method !== 'POST') return withCors(errorResponse('method_not_allowed', 405))

  const { user, error: authErr } = await requireUser(req)
  if (!user) return withCors(errorResponse(authErr ?? 'unauthorized', 401))

  const { data: customer, error: selErr } = await supabase
    .from('customers')
    .select('stripe_customer_id')
    .eq('user_id', user.id)
    .maybeSingle()
  if (selErr) return withCors(errorResponse('db_error', 500))
  if (!customer) return withCors(errorResponse('no_customer', 404))

  let bodyReturnUrl: string | undefined
  try {
    const body = await req.json()
    if (body && typeof body.return_url === 'string') bodyReturnUrl = body.return_url
  } catch (_) { /* no body */ }

  const origin = (Deno.env.get('SITE_URL') ?? req.headers.get('origin') ?? 'https://chm75009-sketch.github.io/hygiene-plus').replace(/\/+$/, '')
  const returnUrl = bodyReturnUrl ?? `${origin}/mon-abonnement.html`

  // Choix de la Portal Configuration selon l'engagement de la derniere sub active.
  const { data: sub } = await supabase
    .from('subscriptions')
    .select('metadata, status')
    .eq('stripe_customer_id', customer.stripe_customer_id)
    .in('status', ['active', 'trialing', 'past_due'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  const commitment = sub?.metadata?.commitment ?? 'flex'
  const configurationId = commitment === 'engaged' ? PORTAL_CFG_ENGAGED : PORTAL_CFG_FLEX

  const session = await stripe.billingPortal.sessions.create({
    customer: customer.stripe_customer_id,
    return_url: returnUrl,
    configuration: configurationId,
  })

  return withCors(json({ url: session.url, commitment }))
})
