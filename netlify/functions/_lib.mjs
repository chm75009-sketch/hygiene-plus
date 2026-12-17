// Utilitaires partagés par les Netlify Functions Hygiène+.
import Stripe from 'stripe'
import { createClient } from '@supabase/supabase-js'

export const stripe = new Stripe(Netlify.env.get('STRIPE_SECRET_KEY'))

// Client Supabase avec clé service_role : bypass RLS, utilisé côté serveur uniquement.
// Pointe sur le schéma hygiene_billing isolé du schéma public utilisé par Nomos.
export const supabase = createClient(
  Netlify.env.get('SUPABASE_URL'),
  Netlify.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { schema: 'hygiene_billing' },
  }
)

// Client Supabase "auth-only" pour valider les JWT dans auth.users.
// Même clé (service_role) mais sans override de schéma.
const supabaseAuth = createClient(
  Netlify.env.get('SUPABASE_URL'),
  Netlify.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } }
)

export async function requireUser(req) {
  const authHeader = req.headers.get('authorization') || ''
  const token = authHeader.replace(/^Bearer\s+/i, '').trim()
  if (!token) return { user: null, error: 'missing_token' }
  const { data, error } = await supabaseAuth.auth.getUser(token)
  if (error || !data?.user) return { user: null, error: 'invalid_token' }
  return { user: data.user, error: null }
}

export async function getOrCreateCustomer(user) {
  const { data: existing, error: selErr } = await supabase
    .from('customers')
    .select('id, stripe_customer_id, email')
    .eq('user_id', user.id)
    .maybeSingle()
  if (selErr) throw selErr
  if (existing) return existing

  const customer = await stripe.customers.create({
    email: user.email,
    metadata: { supabase_user_id: user.id, app: 'hygiene_plus' },
  })

  const { data: inserted, error: insErr } = await supabase
    .from('customers')
    .insert({
      user_id: user.id,
      stripe_customer_id: customer.id,
      email: user.email,
    })
    .select('id, stripe_customer_id, email')
    .single()
  if (insErr) throw insErr
  return inserted
}

export function json(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status || 200,
    headers: { 'content-type': 'application/json', ...(init.headers || {}) },
  })
}

export function errorResponse(message, status = 400) {
  return json({ error: message }, { status })
}
