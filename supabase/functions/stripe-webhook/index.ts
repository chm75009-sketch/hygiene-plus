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
      case 'customer.subscription.deleted':
        await upsertSubscription(event.data.object); break
      case 'invoice.paid':
        await recordInvoicePayment(event.data.object); break
      case 'invoice.payment_failed':
      case 'charge.dispute.created':
      case 'charge.refunded':
      case 'radar.early_fraud_warning.created':
        console.warn('[webhook]', event.type, event.data.object.id); break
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
  if (session.payment_status === 'unpaid') return

  const email = (session.customer_details?.email ?? session.customer_email ?? session.metadata?.source_email ?? '').toLowerCase().trim()
  const stripeCustomerId = session.customer as string | null

  // Résout l'user Supabase (crée + invite si inconnu).
  let userId = session.metadata?.supabase_user_id || session.client_reference_id || null
  if (!userId || !isUuid(userId)) userId = null

  if (!userId && email) {
    userId = await resolveUserIdByEmail(email)
    if (!userId) userId = await inviteUserByEmail(email, {
      plan_key: session.metadata?.plan_key,
      commitment: session.metadata?.commitment,
    })
  }

  // Rattache customer Stripe <-> user Supabase.
  if (userId && stripeCustomerId) {
    await supabase.from('customers').upsert({
      user_id: userId,
      stripe_customer_id: stripeCustomerId,
      email: email || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'stripe_customer_id' })
  } else {
    console.warn('[webhook] checkout completed without resolvable user', { email, stripeCustomerId })
  }

  // Charge la subscription complète si applicable.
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
    // Si l'user existe déjà (course), on retente le lookup.
    if (`${error.message}`.toLowerCase().includes('already')) {
      return await resolveUserIdByEmail(email)
    }
    console.error('[webhook] invite failed', JSON.stringify(error))
    return null
  }
  return data?.user?.id ?? null
}

// deno-lint-ignore no-explicit-any
async function upsertSubscription(sub: any) {
  const supabaseUserId = sub.metadata?.supabase_user_id ?? null
  const priceId = sub.items?.data?.[0]?.price?.id ?? null
  const { data: customer } = await supabase.from('customers').select('id').eq('stripe_customer_id', sub.customer).maybeSingle()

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
    metadata: { ...sub.metadata, supabase_user_id: supabaseUserId },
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
async function syncCustomerEmail(customer: any) {
  const { error } = await supabase.from('customers').update({ email: customer.email, updated_at: new Date().toISOString() }).eq('stripe_customer_id', customer.id)
  if (error) console.error('[webhook] update customer email failed', JSON.stringify(error))
}
