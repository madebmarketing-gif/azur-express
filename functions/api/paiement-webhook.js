// POST /api/paiement-webhook : SumUp prévient qu'un paiement a changé d'état (adresse donnée en return_url par checkout.js).
// Hors de l'application Cloudflare Access (qui couvre /api/sumup*) : SumUp doit pouvoir l'appeler.
// On ne croit pas le message sur parole : on relit le paiement chez SumUp avec la clé API.
// Si la course vient de passer à « Payée » : mise à jour du Sheet et alerte Telegram à l'équipe.
import { json } from '../../lib/core.js';
import { findCourse, setStatut, telegram, gmailReady, gmailSend, CANAUX } from '../../lib/courses.js';

export async function onRequestPost({ request, env }) {
  if (!env.SUMUP_API_KEY) return json({ ok: false }, 503);
  let b; try { b = await request.json(); } catch { return json({ ok: false }, 400); }
  const id = String(b.id || b.checkout_id || '').replace(/[^a-zA-Z0-9-]/g, '');
  if (!id) return json({ ok: false }, 400);
  const r = await fetch('https://api.sumup.com/v0.1/checkouts/' + id, { headers: { Authorization: 'Bearer ' + env.SUMUP_API_KEY } });
  const c = await r.json().catch(() => ({}));
  const m = String(c.checkout_reference || '').match(/^AZUR-(.+)-[0-9a-f]{6}$/);
  if (!(r.ok && c.status === 'PAID' && m)) return json({ ok: true });
  let k; try { k = await findCourse(env, m[1]); } catch { k = null; }
  if (!k) return json({ ok: true });
  if (k.statut === 'Paiement lancé' || k.statut === 'Prospect' || !k.statut) { // première notification seulement
    try { await setStatut(env, k, 'Payée'); } catch { /* on prévient quand même */ }
    const origin = new URL(request.url).origin;
    const txt = ['Nouvelle course payée · ' + (k.ttc ? k.ttc + ' € TTC' : ''), k.creneau, 'Départ : ' + k.depart, 'Arrivée : ' + k.arrivee, k.type, 'Client : ' + [k.nom, k.tel, k.email].filter(Boolean).join(' · '), 'Confirmation par : ' + (CANAUX[k.canal] || 'non précisé'), k.consignes ? 'Consignes : ' + k.consignes : ''].filter(Boolean).join('\n');
    await telegram(env, txt, origin + '/cotation#c-' + k.id);
    if (k.client === 'Transporteur' && k.email && gmailReady(env)) { // page /transporteurs : confirmation envoyée toute seule
      const mot = ['Bonjour,', '', 'Votre réservation est payée et confirmée.', '', 'Quand : ' + k.creneau, 'Prestation : ' + k.type, (k.arrivee ? 'Collecte : ' : 'Rendez-vous : ') + k.depart, k.arrivee ? 'Livraison : ' + k.arrivee : null, 'Montant : ' + k.ttc + ' € TTC', '', 'Un changement ? Répondez à cet e-mail.', '', 'Azur Express Delivery'].filter(x => x !== null).join('\n');
      await gmailSend(env, k.email, 'Réservation confirmée, ' + k.creneau, mot).catch(() => {});
    }
  }
  return json({ ok: true });
}
