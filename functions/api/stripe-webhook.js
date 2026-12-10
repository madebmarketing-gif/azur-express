// POST /api/stripe-webhook : Stripe prévient quand un paiement est fait → la demande passe à « Payée » dans le Sheet.
// À déclarer dans Stripe → Développeurs → Webhooks, événement checkout.session.completed.
import { updateRow, resetId } from '../../lib/core.js';

const enc = new TextEncoder();
async function valid(secret, header, body) {
  const parts = Object.fromEntries(String(header || '').split(',').map(x => x.split('=')));
  if (!parts.t || !parts.v1 || Math.abs(Date.now() / 1000 - +parts.t) > 300) return false;
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(parts.t + '.' + body)))].map(b => b.toString(16).padStart(2, '0')).join('');
  return sig === parts.v1;
}
export async function onRequestPost({ request, env }) {
  const body = await request.text();
  if (!env.STRIPE_WEBHOOK_SECRET || !(await valid(env.STRIPE_WEBHOOK_SECRET, request.headers.get('Stripe-Signature'), body))) return new Response('signature', { status: 400 });
  const e = JSON.parse(body);
  if (e.type === 'checkout.session.completed') {
    const s = e.data.object;
    await updateRow(env, s.client_reference_id, { B: 'Payée', D: s.customer_details?.name || '', F: s.customer_details?.email || '', V: s.payment_intent || s.id });
    if (s.metadata?.cle) await resetId(env, s.metadata.cle); // un client qui paie repart à zéro
  }
  return new Response('ok');
}
