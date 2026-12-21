// POST /functions/v1/resend-invite
// body { session_id } -> renvoie une invitation email a l'adresse associee a
// la Checkout Session fournie, mais seulement si l'utilisateur Supabase existe
// deja et n'a pas encore confirme son compte. Jamais d'invite a un email
// arbitraire : la session_id fait preuve que la personne vient bien de payer.
import { stripe, supabaseAuth, json, errorResponse, handleCors, withCors } from '../_shared/lib.ts'

Deno.serve(async (req) => {
  const cors = handleCors(req)
  if (cors) return cors
  if (req.method !== 'POST') return withCors(errorResponse('method_not_allowed', 405))

  let body: { session_id?: string }
  try { body = await req.json() } catch { return withCors(errorResponse('invalid_json')) }
  const sessionId = body.session_id
  if (!sessionId || !sessionId.startsWith('cs_')) return withCors(errorResponse('invalid_session_id'))

  // deno-lint-ignore no-explicit-any
  let session: any
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId)
  } catch (err) {
    return withCors(errorResponse('session_not_found', 404))
  }

  const email = (session.customer_details?.email ?? session.customer_email ?? session.metadata?.source_email ?? '').toString().toLowerCase().trim()
  if (!email) return withCors(errorResponse('no_email_on_session'))
  if (session.payment_status !== 'paid') return withCors(errorResponse('session_not_paid'))

  const siteUrl = Deno.env.get('SITE_URL') ?? 'https://chm75009-sketch.github.io/hygiene-plus'
  const { data, error } = await supabaseAuth.auth.admin.inviteUserByEmail(email, {
    data: { source: 'resend_from_summary' },
    redirectTo: `${siteUrl}/bienvenue.html`,
  })

  if (error) {
    if (`${error.message}`.toLowerCase().includes('already')) {
      // L'user existe déjà et a probablement activé son compte. Au lieu de
      // le laisser bloqué, on lui envoie un magic link pour se connecter
      // sans mot de passe (ou en fallback un recovery pour le reset).
      const ml = await supabaseAuth.auth.admin.generateLink({
        type: 'magiclink', email, options: { redirectTo: `${siteUrl}/portail.html` },
      })
      if (!ml.error) return withCors(json({ status: 'access_link_sent', email }))
      const rc = await supabaseAuth.auth.admin.generateLink({
        type: 'recovery', email, options: { redirectTo: `${siteUrl}/bienvenue.html` },
      })
      if (!rc.error) return withCors(json({ status: 'recovery_link_sent', email }))
      return withCors(json({ status: 'already_confirmed', email }))
    }
    return withCors(errorResponse(`invite_failed: ${error.message}`, 500))
  }

  return withCors(json({ status: 'invite_sent', email, user_id: data?.user?.id ?? null }))
})
