// Envoi d'emails transactionnels via l'API Resend.
// Pas d'echec dur : si la cle est absente ou que Resend repond une erreur,
// on log et on retourne { ok:false }. L'action metier qui a declenche le
// mail (activation audit, enregistrement demande) ne doit JAMAIS echouer
// a cause d'un probleme d'envoi.

type SendInput = {
  to: string
  subject: string
  html: string
  text?: string
}

export async function sendEmail(input: SendInput): Promise<{ ok: boolean; id?: string; error?: string }> {
  const apiKey = Deno.env.get('RESEND_API_KEY')
  const from = Deno.env.get('MAIL_FROM') ?? 'Nomos <noreply@nomos-haccp.fr>'
  if (!apiKey) {
    console.warn('[mail] RESEND_API_KEY manquant, email non envoye:', input.subject, '->', input.to)
    return { ok: false, error: 'missing_api_key' }
  }
  if (!input.to || !/.+@.+\..+/.test(input.to)) {
    return { ok: false, error: 'invalid_to' }
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: input.subject,
        html: input.html,
        text: input.text ?? stripHtml(input.html),
      }),
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      console.warn('[mail] resend ko', res.status, body)
      return { ok: false, error: 'resend_' + res.status }
    }
    const data = await res.json().catch(() => null) as { id?: string } | null
    return { ok: true, id: data?.id }
  } catch (e) {
    console.warn('[mail] exception', (e as Error).message)
    return { ok: false, error: 'network' }
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Gabarit HTML sobre, cadre Nomos (teal + or).
export function wrapNomos(innerHtml: string): string {
  return `<!doctype html>
<html lang="fr"><body style="margin:0;padding:0;background:#faf6ea;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0b0e0d">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf6ea">
  <tr><td align="center" style="padding:24px 12px">
    <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fdfbf6;border:1px solid #e9e4d6;border-radius:14px;overflow:hidden">
      <tr><td style="padding:22px 26px;border-bottom:1px solid #e9e4d6">
        <div style="font-weight:700;color:#083a36;letter-spacing:.06em;font-size:14px">NOMOS</div>
        <div style="color:#8a8e8c;font-size:12px">Hygiene HACCP</div>
      </td></tr>
      <tr><td style="padding:22px 26px;font-size:15px;line-height:1.55;color:#0b0e0d">
        ${innerHtml}
      </td></tr>
      <tr><td style="padding:16px 26px;border-top:1px solid #e9e4d6;color:#8a8e8c;font-size:12px">
        Email automatique. Ne pas repondre a cette adresse.
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`
}
