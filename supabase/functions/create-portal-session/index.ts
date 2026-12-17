import { stripe, supabase, requireUser, json, errorResponse, handleCors, withCors } from '../_shared/lib.ts'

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

  const origin = req.headers.get('origin') ?? 'https://hygiene-plus-ojkh.netlify.app'

  const session = await stripe.billingPortal.sessions.create({
    customer: customer.stripe_customer_id,
    return_url: `${origin}/compte.html`,
  })

  return withCors(json({ url: session.url }))
})
