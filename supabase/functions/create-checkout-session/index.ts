import { stripe, supabase, requireUser, getOrCreateCustomer, json, errorResponse, handleCors, withCors } from '../_shared/lib.ts'

Deno.serve(async (req) => {
  const cors = handleCors(req)
  if (cors) return cors
  if (req.method !== 'POST') return withCors(errorResponse('method_not_allowed', 405))

  const { user, error: authErr } = await requireUser(req)
  if (!user) return withCors(errorResponse(authErr ?? 'unauthorized', 401))

  let body: { plan_key?: string; commitment?: string }
  try { body = await req.json() } catch { return withCors(errorResponse('invalid_json')) }
  const { plan_key, commitment } = body
  if (!plan_key || !commitment) return withCors(errorResponse('missing_plan'))

  const { data: plan, error: planErr } = await supabase
    .from('plans')
    .select('stripe_price_id, engagement_months, display_name, active')
    .eq('plan_key', plan_key)
    .eq('commitment', commitment)
    .maybeSingle()
  if (planErr) return withCors(errorResponse('db_error', 500))
  if (!plan || !plan.active) return withCors(errorResponse('plan_not_found', 404))

  const customer = await getOrCreateCustomer({ id: user.id, email: user.email ?? undefined })
  const origin = req.headers.get('origin') ?? 'https://hygiene-plus-ojkh.netlify.app'
  const taxRate = Deno.env.get('STRIPE_TAX_RATE_FR')

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customer.stripe_customer_id,
    line_items: [{ price: plan.stripe_price_id, quantity: 1 }],
    success_url: `${origin}/abonnement-ok.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/tarifs.html?canceled=1`,
    allow_promotion_codes: true,
    billing_address_collection: 'required',
    client_reference_id: user.id,
    metadata: {
      supabase_user_id: user.id,
      plan_key,
      commitment,
      engagement_months: String(plan.engagement_months),
    },
    subscription_data: {
      default_tax_rates: taxRate ? [taxRate] : undefined,
      metadata: {
        supabase_user_id: user.id,
        plan_key,
        commitment,
        engagement_months: String(plan.engagement_months),
      },
    },
    integration_identifier: 'hygiene_plus_sub_whgsnklx',
  // deno-lint-ignore no-explicit-any
  } as any)

  return withCors(json({ url: session.url }))
})
