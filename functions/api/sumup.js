// POST /api/sumup : crée un lien de paiement SumUp (Hosted Checkout, valable 30 min) pour la calculette interne.
import { json } from '../../lib/core.js';
import { accessUser } from '../../lib/access.js';
export async function onRequestPost({ request, env }) {
  if (!await accessUser(request, env)) return json({ error: 'Accès réservé.' }, 401);
  if (!env.SUMUP_API_KEY || !env.SUMUP_MERCHANT_CODE) return json({ error: 'SumUp n’est pas encore branché.' }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
  const amount = Math.round(+b.amount * 100) / 100;
  if (!(amount >= 1 && amount <= 5000)) return json({ error: 'Montant invalide.' }, 400);
  const r = await fetch('https://api.sumup.com/v0.1/checkouts', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.SUMUP_API_KEY },
    body: JSON.stringify({ checkout_reference: 'AZUR-' + crypto.randomUUID().slice(0, 12), amount, currency: 'EUR', merchant_code: env.SUMUP_MERCHANT_CODE, description: String(b.description || 'Course Azur Express').slice(0, 120), hosted_checkout: { enabled: true } })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.hosted_checkout_url) return json({ error: 'SumUp a refusé : ' + (j.message || j.error_message || r.status) }, 502);
  return json({ url: j.hosted_checkout_url, id: j.id });
}
