// POST /.netlify/functions/create-checkout-session
// Body JSON : { plan_key: 'essentiel'|'pro'|'business', commitment: 'engaged'|'flex' }
// Header : Authorization: Bearer <JWT Supabase>
// Retour : { url: 'https://checkout.stripe.com/...' }
import { stripe, supabase, requireUser, getOrCreateCustomer, json, errorResponse } from './_lib.mjs'

export default async (req) => {
  if (req.method !== 'POST') return errorResponse('method_not_allowed', 405)

  const { user, error: authErr } = await requireUser(req)
  if (!user) return errorResponse(authErr || 'unauthorized', 401)

  let body
  try { body = await req.json() } catch { return errorResponse('invalid_json') }
  const { plan_key, commitment } = body || {}
  if (!plan_key || !commitment) return errorResponse('missing_plan')

  const { data: plan, error: planErr } = await supabase
    .from('plans')
    .select('stripe_price_id, engagement_months, display_name, active')
    .eq('plan_key', plan_key)
    .eq('commitment', commitment)
    .maybeSingle()
  if (planErr) return errorResponse('db_error', 500)
  if (!plan || !plan.active) return errorResponse('plan_not_found', 404)

  const customer = await getOrCreateCustomer(user)
  const origin = req.headers.get('origin') || Netlify.env.get('URL') || 'https://hygiene-plus-ojkh.netlify.app'
  const taxRate = Netlify.env.get('STRIPE_TAX_RATE_FR')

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
  })

  return json({ url: session.url })
}

export const config = { path: '/api/create-checkout-session', method: 'POST' }
