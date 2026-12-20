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

  let bodyReturnUrl: string | undefined
  try {
    const body = await req.json()
    if (body && typeof body.return_url === 'string') bodyReturnUrl = body.return_url
  } catch (_) { /* no body */ }

  const origin = req.headers.get('origin') ?? Deno.env.get('SITE_URL') ?? 'https://chm75009-sketch.github.io/hygiene-plus'
  const returnUrl = bodyReturnUrl ?? `${origin}/portail.html`

  const session = await stripe.billingPortal.sessions.create({
    customer: customer.stripe_customer_id,
    return_url: returnUrl,
  })

  return withCors(json({ url: session.url }))
})
