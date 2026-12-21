// POST /functions/v1/create-checkout-session
// Mode dual :
//   - Anonyme : body { plan_key, commitment, email }
//     Stripe créera un customer, le webhook rattachera l'user Supabase (invitation).
//   - Authentifié : header Authorization: Bearer <JWT>, body { plan_key, commitment }
//     On réutilise le customer Stripe déjà rattaché à l'user.
import { stripe, supabase, supabaseAuth, getOrCreateCustomer, json, errorResponse, handleCors, withCors } from '../_shared/lib.ts'

Deno.serve(async (req) => {
  const cors = handleCors(req)
  if (cors) return cors
  if (req.method !== 'POST') return withCors(errorResponse('method_not_allowed', 405))

  let body: { plan_key?: string; commitment?: string; email?: string }
  try { body = await req.json() } catch { return withCors(errorResponse('invalid_json')) }
  const { plan_key, commitment, email: bodyEmail } = body
  if (!plan_key || !commitment) return withCors(errorResponse('missing_plan'))

  // Auth optionnelle : si JWT présent et valide, on connaît l'user.
  const authHeader = req.headers.get('authorization') ?? ''
  const token = authHeader.replace(/^Bearer\s+/i, '').trim()
  // deno-lint-ignore no-explicit-any
  let user: any = null
  if (token) {
    const { data } = await supabaseAuth.auth.getUser(token)
    user = data?.user ?? null
  }

  const email = (user?.email ?? bodyEmail ?? '').trim().toLowerCase()
  if (!email || !/.+@.+\..+/.test(email)) return withCors(errorResponse('missing_or_invalid_email'))

  const { data: plan, error: planErr } = await supabase
    .from('plans')
    .select('stripe_price_id, engagement_months, active')
    .eq('plan_key', plan_key)
    .eq('commitment', commitment)
    .maybeSingle()
  if (planErr) return withCors(errorResponse('db_error', 500))
  if (!plan || !plan.active) return withCors(errorResponse('plan_not_found', 404))

  // SITE_URL en priorite : sur GitHub Pages sous un sous-chemin (/hygiene-plus),
  // le header `origin` ne contient que le host (sans le sous-chemin) et les
  // redirects Stripe tombent sur une 404. SITE_URL contient l'URL complete.
  const origin = (Deno.env.get('SITE_URL') ?? req.headers.get('origin') ?? 'https://chm75009-sketch.github.io/hygiene-plus').replace(/\/+$/, '')
  const taxRate = Deno.env.get('STRIPE_TAX_RATE_FR')

  // Mode authentifié : récupérer / créer le customer Stripe rattaché à cet user.
  let stripeCustomerId: string | undefined
  if (user) {
    const customer = await getOrCreateCustomer({ id: user.id, email })
    stripeCustomerId = customer.stripe_customer_id
  }

  const sessionParams = {
    mode: 'subscription',
    line_items: [{ price: plan.stripe_price_id, quantity: 1 }],
    success_url: `${origin}/abonnement-ok.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/tarifs.html?canceled=1`,
    allow_promotion_codes: true,
    billing_address_collection: 'required',
    client_reference_id: user?.id ?? email,
    metadata: {
      supabase_user_id: user?.id ?? '',
      source_email: email,
      plan_key,
      commitment,
      engagement_months: String(plan.engagement_months),
    },
    subscription_data: {
      default_tax_rates: taxRate ? [taxRate] : undefined,
      metadata: {
        supabase_user_id: user?.id ?? '',
        source_email: email,
        plan_key,
        commitment,
        engagement_months: String(plan.engagement_months),
      },
    },
    integration_identifier: 'hygiene_plus_sub_whgsnklx',
    ...(stripeCustomerId
      ? { customer: stripeCustomerId }
      : { customer_email: email }),
  }

  // deno-lint-ignore no-explicit-any
  const session = await stripe.checkout.sessions.create(sessionParams as any)

  return withCors(json({ url: session.url }))
})
