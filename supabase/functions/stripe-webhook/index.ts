// Webhook Stripe (pas d'auth JWT, signature vérifiée).
// Point clé "pay-first" : sur checkout.session.completed, si l'email n'a pas
// encore de compte Supabase, on crée l'user et on envoie l'invitation par email
// via supabase.auth.admin.inviteUserByEmail.
import { stripe, supabase, supabaseAuth } from '../_shared/lib.ts'

const WEBHOOK_SECRET = Deno.env.get('STRIPE_WEBHOOK_SECRET') ?? ''

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method_not_allowed', { status: 405 })
  if (!WEBHOOK_SECRET) { console.error('[webhook] WEBHOOK_SECRET missing'); return new Response('webhook_secret_missing', { status: 500 }) }

  const signature = req.headers.get('stripe-signature')
  if (!signature) return new Response('missing_signature', { status: 400 })

  const rawBody = await req.text()
  // deno-lint-ignore no-explicit-any
  let event: any
  try {
    event = await stripe.webhooks.constructEventAsync(rawBody, signature, WEBHOOK_SECRET)
  } catch (err) {
    console.error('[webhook] signature verification failed', (err as Error)?.message)
    return new Response(`signature_error: ${(err as Error)?.message}`, { status: 400 })
  }

  const { data: seen } = await supabase.from('webhook_events').select('id').eq('id', event.id).maybeSingle()
  if (seen) return new Response('already_processed', { status: 200 })

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        await handleCheckoutCompleted(event.data.object); break
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        await upsertSubscription(event.data.object); break
      case 'customer.subscription.deleted':
        await upsertSubscription(event.data.object)
        await recordAlert({
          kind: 'subscription_canceled',
          severity: 'info',
          message: `Résiliation effective de l'abonnement ${event.data.object.id}`,
          stripe_customer_id: event.data.object.customer,
          stripe_object_id: event.data.object.id,
          stripe_event_id: event.id,
          payload: event.data.object,
        })
        break
      case 'invoice.paid':
        await recordInvoicePayment(event.data.object); break
      case 'invoice.payment_failed':
        await handleInvoiceFailed(event.data.object, event.id); break
      case 'charge.dispute.created':
        await recordAlert({
          kind: 'dispute_created',
          severity: 'critical',
          message: `Litige ouvert sur charge ${event.data.object.charge ?? event.data.object.id}`,
          stripe_customer_id: event.data.object.customer ?? null,
          stripe_object_id: event.data.object.id,
          stripe_event_id: event.id,
          payload: event.data.object,
        })
        break
      case 'charge.refunded':
        await recordAlert({
          kind: 'charge_refunded',
          severity: 'info',
          message: `Remboursement enregistré sur charge ${event.data.object.id}`,
          stripe_customer_id: event.data.object.customer ?? null,
          stripe_object_id: event.data.object.id,
          stripe_event_id: event.id,
          payload: event.data.object,
        })
        break
      case 'radar.early_fraud_warning.created':
        await recordAlert({
          kind: 'early_fraud_warning',
          severity: 'critical',
          message: `Alerte Stripe Radar fraude précoce : charge ${event.data.object.charge}`,
          stripe_customer_id: null,
          stripe_object_id: event.data.object.id,
          stripe_event_id: event.id,
          payload: event.data.object,
        })
        break
      case 'customer.updated':
        await syncCustomerEmail(event.data.object); break
      default: break
    }
    const { error: insErr } = await supabase.from('webhook_events').insert({ id: event.id, type: event.type, payload: event })
    if (insErr) console.error('[webhook] insert webhook_events failed', JSON.stringify(insErr))
    return new Response('ok', { status: 200 })
  } catch (err) {
    console.error('[webhook] handler error', event.type, (err as Error)?.message)
    return new Response('handler_error', { status: 500 })
  }
})

// deno-lint-ignore no-explicit-any
async function handleCheckoutCompleted(session: any) {
  // On n'invite et n'enregistre le client QUE si Stripe confirme le paiement.
  // 'paid' = carte prélevée OK. 'no_payment_required' = essai gratuit ou
  // coupon 100%. Tout autre état (unpaid, incomplete_expired...) : on sort.
  if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
    console.log('[webhook] checkout.completed ignoré, payment_status =', session.payment_status)
    return
  }

  const email = (session.customer_details?.email ?? session.customer_email ?? session.metadata?.source_email ?? '').toLowerCase().trim()
  const stripeCustomerId = session.customer as string | null

  let userId = session.metadata?.supabase_user_id || session.client_reference_id || null
  if (!userId || !isUuid(userId)) userId = null

  if (!userId && email) {
    userId = await resolveUserIdByEmail(email)
    if (userId) {
      // L'user existait DÉJÀ au moment du paiement (ex. 1er paiement échoué
      // puis retenté, ancien compte test, passage par /connexion.html avant
      // d'avoir une sub). On lui envoie un lien d'accès (magic/recovery)
      // pour qu'il puisse entrer directement sur son espace, sans que la
      // sub soit créée en silence.
      const siteUrl = Deno.env.get('SITE_URL') ?? 'https://chm75009-sketch.github.io/hygiene-plus'
      await sendAccessLink(email, siteUrl)
    } else {
      userId = await inviteUserByEmail(email, {
        plan_key: session.metadata?.plan_key,
        commitment: session.metadata?.commitment,
      })
    }
  }

  if (userId && stripeCustomerId) {
    await supabase.from('customers').upsert({
      user_id: userId,
      stripe_customer_id: stripeCustomerId,
      email: email || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'stripe_customer_id' })
  } else {
    console.warn('[webhook] checkout completed without resolvable user', { email, stripeCustomerId })
    await recordAlert({
      kind: 'orphan_subscription',
      severity: 'critical',
      message: `Abonnement Stripe créé mais aucun user Supabase rattaché (invite échoué ?) pour ${email || stripeCustomerId}`,
      stripe_customer_id: stripeCustomerId,
      email: email || null,
      stripe_object_id: session.id,
      payload: { session_id: session.id, email, stripe_customer_id: stripeCustomerId },
    })
  }

  if (session.mode === 'subscription' && session.subscription) {
    const sub = await stripe.subscriptions.retrieve(session.subscription)
    await upsertSubscription(sub)
  }
}

function isUuid(s: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
}

async function resolveUserIdByEmail(email: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('get_user_id_by_email', { p_email: email })
  if (error) { console.error('[webhook] rpc get_user_id_by_email failed', JSON.stringify(error)); return null }
  return (data as string | null) ?? null
}

async function inviteUserByEmail(email: string, meta: Record<string, string | undefined>): Promise<string | null> {
  const siteUrl = Deno.env.get('SITE_URL') ?? 'https://chm75009-sketch.github.io/hygiene-plus'
  const { data, error } = await supabaseAuth.auth.admin.inviteUserByEmail(email, {
    data: { source: 'stripe_checkout', ...meta },
    redirectTo: `${siteUrl}/bienvenue.html`,
  })
  if (error) {
    if (`${error.message}`.toLowerCase().includes('already')) {
      // L'user existe déjà (ex : 1er paiement échoué avec compte créé par
      // un autre flow, ancien lien d'invite expiré, retest...). On lui
      // envoie un lien d'accès via generateLink pour qu'il puisse entrer
      // sans être coincé.
      const existingId = await resolveUserIdByEmail(email)
      await sendAccessLink(email, siteUrl)
      return existingId
    }
    console.error('[webhook] invite failed', JSON.stringify(error))
    return null
  }
  return data?.user?.id ?? null
}

async function sendAccessLink(email: string, siteUrl: string) {
  // Essaie d'abord un magiclink (connexion sans mot de passe en un clic),
  // puis en fallback un recovery (reset password) si le projet Supabase
  // n'autorise pas les magic links.
  try {
    const { error: mlErr } = await supabaseAuth.auth.admin.generateLink({
      type: 'magiclink',
      email,
      options: { redirectTo: `${siteUrl}/bienvenue.html` },
    })
    if (!mlErr) { console.log('[webhook] magic link envoyé à existing user', email); return }
    console.warn('[webhook] magiclink KO, fallback recovery', mlErr.message)
  } catch (e) {
    console.warn('[webhook] magiclink threw', (e as Error)?.message)
  }
  try {
    const { error: rErr } = await supabaseAuth.auth.admin.generateLink({
      type: 'recovery',
      email,
      options: { redirectTo: `${siteUrl}/bienvenue.html` },
    })
    if (rErr) console.error('[webhook] recovery link KO', rErr.message)
  } catch (e) {
    console.error('[webhook] recovery link threw', (e as Error)?.message)
  }
}

// deno-lint-ignore no-explicit-any
async function upsertSubscription(sub: any) {
  const supabaseUserId = sub.metadata?.supabase_user_id ?? null
  const priceId = sub.items?.data?.[0]?.price?.id ?? null
  const { data: customer } = await supabase.from('customers').select('id').eq('stripe_customer_id', sub.customer).maybeSingle()

  // Si l'utilisateur a changé de formule (upgrade/downgrade via le portail
  // Stripe), les metadata de la sub restent celles du Checkout initial, donc
  // le plan_key stocké ne reflète plus la formule courante. On recalcule à
  // partir du price_id courant.
  let planKey = sub.metadata?.plan_key ?? null
  let commitment = sub.metadata?.commitment ?? null
  let engagementMonths = sub.metadata?.engagement_months ?? null
  if (priceId) {
    const { data: planRow } = await supabase
      .from('plans')
      .select('plan_key, commitment, engagement_months')
      .eq('stripe_price_id', priceId)
      .maybeSingle()
    if (planRow) {
      planKey = planRow.plan_key
      commitment = planRow.commitment
      engagementMonths = String(planRow.engagement_months)
    }
  }

  const row = {
    id: sub.id,
    customer_id: customer?.id ?? null,
    stripe_customer_id: sub.customer,
    status: sub.status,
    price_id: priceId,
    current_period_start: sub.current_period_start ? new Date(sub.current_period_start * 1000).toISOString() : null,
    current_period_end: sub.current_period_end ? new Date(sub.current_period_end * 1000).toISOString() : null,
    cancel_at_period_end: !!sub.cancel_at_period_end,
    canceled_at: sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null,
    trial_end: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
    metadata: {
      ...sub.metadata,
      supabase_user_id: supabaseUserId,
      plan_key: planKey,
      commitment: commitment,
      engagement_months: engagementMonths,
    },
    updated_at: new Date().toISOString(),
  }
  const { error } = await supabase.from('subscriptions').upsert(row, { onConflict: 'id' })
  if (error) console.error('[webhook] upsert subscription failed', JSON.stringify(error))
}

// deno-lint-ignore no-explicit-any
async function recordInvoicePayment(invoice: any) {
  if (invoice.status !== 'paid') return
  const { data: customer } = await supabase.from('customers').select('id').eq('stripe_customer_id', invoice.customer).maybeSingle()
  const row = {
    id: invoice.id,
    customer_id: customer?.id ?? null,
    stripe_customer_id: invoice.customer,
    kind: invoice.subscription ? 'subscription_invoice' : 'one_time',
    amount_total: invoice.amount_paid || invoice.total || 0,
    currency: invoice.currency || 'eur',
    status: invoice.status,
    description: invoice.description ?? null,
    stripe_invoice_id: invoice.id,
    stripe_checkout_session_id: null,
    metadata: invoice.metadata ?? {},
  }
  const { error } = await supabase.from('payments').upsert(row, { onConflict: 'id' })
  if (error) console.error('[webhook] upsert payment failed', JSON.stringify(error))
}

// deno-lint-ignore no-explicit-any
async function handleInvoiceFailed(invoice: any, eventId: string) {
  // On enregistre le paiement raté en 'payments' avec status=failed et on
  // ouvre un admin_alert. Le customer_email est resolu si possible.
  const { data: customer } = await supabase.from('customers').select('id, email').eq('stripe_customer_id', invoice.customer).maybeSingle()
  const row = {
    id: invoice.id,
    customer_id: customer?.id ?? null,
    stripe_customer_id: invoice.customer,
    kind: invoice.subscription ? 'subscription_invoice' : 'one_time',
    amount_total: invoice.amount_due || invoice.total || 0,
    currency: invoice.currency || 'eur',
    status: 'failed',
    description: invoice.description ?? null,
    stripe_invoice_id: invoice.id,
    stripe_checkout_session_id: null,
    metadata: { ...(invoice.metadata ?? {}), failure_reason: invoice.last_finalization_error?.message ?? null },
  }
  const { error } = await supabase.from('payments').upsert(row, { onConflict: 'id' })
  if (error) console.error('[webhook] upsert failed-payment failed', JSON.stringify(error))

  const amount = ((invoice.amount_due ?? invoice.total ?? 0) / 100).toFixed(2)
  await recordAlert({
    kind: 'payment_failed',
    severity: 'warning',
    message: `Paiement échoué : ${amount}€ pour ${customer?.email ?? invoice.customer_email ?? invoice.customer}`,
    stripe_customer_id: invoice.customer ?? null,
    email: customer?.email ?? invoice.customer_email ?? null,
    stripe_object_id: invoice.id,
    stripe_event_id: eventId,
    payload: invoice,
  })
}

// deno-lint-ignore no-explicit-any
async function syncCustomerEmail(customer: any) {
  const { error } = await supabase.from('customers').update({ email: customer.email, updated_at: new Date().toISOString() }).eq('stripe_customer_id', customer.id)
  if (error) console.error('[webhook] update customer email failed', JSON.stringify(error))
}

type AlertInput = {
  kind: string
  severity: 'info' | 'warning' | 'critical'
  message: string
  stripe_customer_id?: string | null
  email?: string | null
  stripe_object_id?: string | null
  stripe_event_id?: string | null
  // deno-lint-ignore no-explicit-any
  payload?: any
}

async function recordAlert(a: AlertInput) {
  const { error } = await supabase.from('admin_alerts').insert({
    kind: a.kind,
    severity: a.severity,
    message: a.message,
    stripe_customer_id: a.stripe_customer_id ?? null,
    email: a.email ?? null,
    stripe_object_id: a.stripe_object_id ?? null,
    stripe_event_id: a.stripe_event_id ?? null,
    payload: a.payload ?? null,
  })
  if (error) console.error('[webhook] admin_alerts insert failed', a.kind, JSON.stringify(error))
}
