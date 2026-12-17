// Webhook Stripe — pas d'auth JWT (c'est Stripe qui appelle).
// La signature stripe-signature valide l'origine.
import { stripe, supabase } from '../_shared/lib.ts'

const WEBHOOK_SECRET = Deno.env.get('STRIPE_WEBHOOK_SECRET') ?? ''

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method_not_allowed', { status: 405 })
  if (!WEBHOOK_SECRET) return new Response('webhook_secret_missing', { status: 500 })

  const signature = req.headers.get('stripe-signature')
  if (!signature) return new Response('missing_signature', { status: 400 })

  const rawBody = await req.text()
  // deno-lint-ignore no-explicit-any
  let event: any
  try {
    event = await stripe.webhooks.constructEventAsync(rawBody, signature, WEBHOOK_SECRET)
  } catch (err) {
    console.error('webhook signature verification failed', (err as Error)?.message)
    return new Response(`signature_error: ${(err as Error)?.message}`, { status: 400 })
  }

  // Idempotence.
  const { data: seen } = await supabase
    .from('webhook_events')
    .select('id')
    .eq('id', event.id)
    .maybeSingle()
  if (seen) return new Response('already_processed', { status: 200 })

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        await handleCheckoutCompleted(event.data.object)
        break
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        await upsertSubscription(event.data.object)
        break
      case 'invoice.paid':
        await recordInvoicePayment(event.data.object)
        break
      case 'invoice.payment_failed':
        console.warn('invoice.payment_failed', event.data.object.id)
        break
      case 'charge.dispute.created':
        console.warn('charge.dispute.created', event.data.object.id)
        break
      case 'charge.refunded':
        console.warn('charge.refunded', event.data.object.id)
        break
      case 'radar.early_fraud_warning.created':
        console.warn('radar.early_fraud_warning.created', event.data.object.id)
        break
      case 'customer.updated':
        await syncCustomerEmail(event.data.object)
        break
      default:
        break
    }

    await supabase.from('webhook_events').insert({
      id: event.id,
      type: event.type,
      payload: event,
    })

    return new Response('ok', { status: 200 })
  } catch (err) {
    console.error('webhook handler error', event.type, err)
    return new Response('handler_error', { status: 500 })
  }
})

// deno-lint-ignore no-explicit-any
async function handleCheckoutCompleted(session: any) {
  if (session.payment_status === 'unpaid') return
  if (session.mode === 'subscription' && session.subscription) {
    const sub = await stripe.subscriptions.retrieve(session.subscription)
    await upsertSubscription(sub)
  }
}

// deno-lint-ignore no-explicit-any
async function upsertSubscription(sub: any) {
  const supabaseUserId = sub.metadata?.supabase_user_id ?? null
  const priceId = sub.items?.data?.[0]?.price?.id ?? null

  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('stripe_customer_id', sub.customer)
    .maybeSingle()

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

  await supabase.from('subscriptions').upsert(row, { onConflict: 'id' })
}

// deno-lint-ignore no-explicit-any
async function recordInvoicePayment(invoice: any) {
  if (invoice.status !== 'paid') return

  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('stripe_customer_id', invoice.customer)
    .maybeSingle()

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
  await supabase.from('payments').upsert(row, { onConflict: 'id' })
}

// deno-lint-ignore no-explicit-any
async function syncCustomerEmail(customer: any) {
  await supabase
    .from('customers')
    .update({ email: customer.email, updated_at: new Date().toISOString() })
    .eq('stripe_customer_id', customer.id)
}
