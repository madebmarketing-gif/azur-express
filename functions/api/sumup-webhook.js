// POST /api/sumup-webhook : SumUp prévient qu'un paiement a changé d'état.
// On ne croit pas le message sur parole : on relit le paiement chez SumUp avec la clé API, puis on passe la demande à « Payée » dans le Sheet.
import { updateRow, json } from '../../lib/core.js';

export async function onRequestPost({ request, env }) {
  if (!env.SUMUP_API_KEY) return json({ ok: false }, 503);
  let b; try { b = await request.json(); } catch { return json({ ok: false }, 400); }
  const id = String(b.id || '').replace(/[^a-zA-Z0-9-]/g, '');
  if (!id) return json({ ok: false }, 400);
  const r = await fetch('https://api.sumup.com/v0.1/checkouts/' + id, { headers: { Authorization: 'Bearer ' + env.SUMUP_API_KEY } });
  const c = await r.json().catch(() => ({}));
  const m = String(c.checkout_reference || '').match(/^AZUR-(.+)-[0-9a-f]{6}$/);
  if (r.ok && c.status === 'PAID' && m) await updateRow(env, m[1], { B: 'Payée', V: 'SumUp ' + id });
  return json({ ok: true });
}
