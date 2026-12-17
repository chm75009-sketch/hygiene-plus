// POST /.netlify/functions/create-portal-session
// Header : Authorization: Bearer <JWT Supabase>
// Retour : { url: 'https://billing.stripe.com/...' }
import { stripe, supabase, requireUser, json, errorResponse } from './_lib.mjs'

export default async (req) => {
  if (req.method !== 'POST') return errorResponse('method_not_allowed', 405)

  const { user, error: authErr } = await requireUser(req)
  if (!user) return errorResponse(authErr || 'unauthorized', 401)

  const { data: customer, error: selErr } = await supabase
    .from('customers')
    .select('stripe_customer_id')
    .eq('user_id', user.id)
    .maybeSingle()
  if (selErr) return errorResponse('db_error', 500)
  if (!customer) return errorResponse('no_customer', 404)

  const origin = req.headers.get('origin') || Netlify.env.get('URL') || 'https://hygiene-plus-ojkh.netlify.app'

  const session = await stripe.billingPortal.sessions.create({
    customer: customer.stripe_customer_id,
    return_url: `${origin}/compte.html`,
  })

  return json({ url: session.url })
}

export const config = { path: '/api/create-portal-session', method: 'POST' }
