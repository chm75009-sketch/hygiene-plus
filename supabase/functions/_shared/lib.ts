// Utilitaires partagés des Edge Functions Hygiène+.
// Runtime : Deno Deploy (Supabase Edge Functions).
import Stripe from 'npm:stripe@^17.0.0'
import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@^2.45.0'

export const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', {
  httpClient: Stripe.createFetchHttpClient(),
})

// SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont injectés automatiquement
// par Supabase dans toutes les Edge Functions.
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

// Client orienté schéma hygiene_billing (données Stripe).
export const supabase: SupabaseClient = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  db: { schema: 'hygiene_billing' },
})

// Client "auth-only" pour valider un JWT utilisateur et pour les opérations
// d'administration (invitations, création d'user).
export const supabaseAuth: SupabaseClient = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
})

export async function requireUser(req: Request) {
  const authHeader = req.headers.get('authorization') ?? ''
  const token = authHeader.replace(/^Bearer\s+/i, '').trim()
  if (!token) return { user: null as null, error: 'missing_token' as const }
  const { data, error } = await supabaseAuth.auth.getUser(token)
  if (error || !data?.user) return { user: null as null, error: 'invalid_token' as const }
  return { user: data.user, error: null }
}

export async function getOrCreateCustomer(user: { id: string; email?: string }) {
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
      email: user.email ?? null,
    })
    .select('id, stripe_customer_id, email')
    .single()
  if (insErr) throw insErr
  return inserted
}

export function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  })
}

export function errorResponse(message: string, status = 400) {
  return json({ error: message }, { status })
}

// CORS pour les appels depuis le front statique (Netlify).
export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey',
  'Access-Control-Max-Age': '86400',
}

export function handleCors(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders })
  }
  return null
}

export function withCors(res: Response): Response {
  const headers = new Headers(res.headers)
  for (const [k, v] of Object.entries(corsHeaders)) headers.set(k, v)
  return new Response(res.body, { status: res.status, headers })
}
