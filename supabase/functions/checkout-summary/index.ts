// GET /functions/v1/checkout-summary?session_id=cs_test_...
// Renvoie le resume public d'une Checkout Session (plan, engagement,
// montant total, email masque) pour affichage sur abonnement-ok.html.
// Pas d'auth JWT : la session_id a elle-meme fonction de token d'acces.
import { stripe, json, errorResponse, handleCors, withCors } from '../_shared/lib.ts'

Deno.serve(async (req) => {
  const cors = handleCors(req)
  if (cors) return cors
  if (req.method !== 'GET') return withCors(errorResponse('method_not_allowed', 405))

  const url = new URL(req.url)
  const sessionId = url.searchParams.get('session_id')
  if (!sessionId || !sessionId.startsWith('cs_')) return withCors(errorResponse('invalid_session_id'))

  // deno-lint-ignore no-explicit-any
  let session: any
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['line_items'] })
  } catch (err) {
    return withCors(errorResponse('session_not_found', 404))
  }

  const email = (session.customer_details?.email ?? session.customer_email ?? session.metadata?.source_email ?? '').toString()
  const masked = maskEmail(email)

  return withCors(json({
    email: masked,
    plan_key: session.metadata?.plan_key ?? null,
    commitment: session.metadata?.commitment ?? null,
    engagement_months: session.metadata?.engagement_months ?? null,
    amount_total: session.amount_total ?? null,
    currency: session.currency ?? 'eur',
    payment_status: session.payment_status ?? null,
  }))
})

function maskEmail(email: string): string {
  if (!email || !email.includes('@')) return ''
  const [local, domain] = email.split('@')
  if (local.length <= 2) return `${local[0] ?? ''}***@${domain}`
  return `${local[0]}${'*'.repeat(Math.max(1, local.length - 2))}${local[local.length - 1]}@${domain}`
}
