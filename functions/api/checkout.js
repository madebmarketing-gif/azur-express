// POST /api/checkout : vérifie le devis signé, les infos de réception, puis crée le paiement Stripe.
// La carte est seulement réservée (capture manuelle) : débit en cliquant « Capturer » dans Stripe à la confirmation de la course.
import { json, loadRules, verify, screen, contactKind, markStep2, updateRow } from '../../lib/core.js';

const txt = (v, n = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const digits = s => String(s || '').replace(/\D/g, '');

export async function onRequestPost({ request, env }) {
  if (!env.STRIPE_SECRET_KEY) return json({ error: 'Le paiement en ligne n’est pas encore activé.' }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
  const d = await verify(env, b.token);
  if (!d) return json({ error: 'Votre prix a expiré, recalculez-le.' }, 400);

  const bad = [];
  if (!b.cgv) bad.push('acceptation des CGV');
  if (!b.moi && (txt(b.dest_nom).length < 2 || digits(b.dest_tel).length < 10)) bad.push('nom et téléphone du destinataire');
  if (d.kind === 'email' && digits(b.tel_coursier).length < 10) bad.push('votre téléphone pour le coursier');
  if (d.kind === 'fixe' && contactKind(b.email_suivi) !== 'email') bad.push('votre e-mail pour le suivi');
  if (b.societe_on && txt(b.societe).length < 2) bad.push('nom de la société');
  if (bad.length) return json({ error: 'À compléter : ' + bad.join(', ') + '.' }, 400);

  if (b.societe_on) {
    try { const rules = await loadRules(env); const s = screen(rules, { contact: d.contact, societe: b.societe }); if (!s.ok) { await updateRow(env, d.id, { B: 'Bloquée', C: s.why, D: txt(b.societe, 100) }); return json({ blocked: true, message: 'Pour cette commande, notre équipe vous répond directement sur WhatsApp.' }); } } catch { /* règles indisponibles : on continue */ }
  }
  await markStep2(env, d.idKey);

  const email = d.kind === 'email' ? d.contact : d.kind === 'fixe' ? txt(b.email_suivi) : '';
  const phone = d.kind === 'email' ? txt(b.tel_coursier, 30) : d.contact;
  const label = (d.vehicule === 'voiture' ? 'Voiture' : 'Scooter') + ' · ' + d.zoneFrom + ' → ' + d.zoneTo + (d.retour ? ' · aller-retour' : '');
  const meta = {
    demande: d.id, depart: txt(d.from.label, 300), arrivee: txt(d.to.label, 300), quand: d.quand === 'later' ? d.date + ' ' + d.heure : d.quand === 'now' ? 'dans l\'heure' : 'aujourd\'hui',
    type: d.type, retour: d.retour ? 'oui' : 'non', telephone: phone, suivi: d.kind === 'mobile' ? 'SMS' : 'e-mail',
    destinataire: b.moi ? 'le client' : txt(b.dest_nom, 100), tel_destinataire: b.moi ? phone : txt(b.dest_tel, 30), precisions: txt(b.note, 400),
    societe: b.societe_on ? txt(b.societe, 100) : '', prix_ht: String(d.ht), prix_ttc: String(d.ttc), supplement_km: String(d.extraKm || 0), cgv_et_execution_immediate: 'acceptées', cle: d.idKey
  };
  const origin = new URL(request.url).origin;
  const f = new URLSearchParams({
    mode: 'payment', locale: 'fr', success_url: origin + '/merci.html?s={CHECKOUT_SESSION_ID}', cancel_url: origin + '/#tarif-accueil',
    'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'eur', 'line_items[0][price_data][unit_amount]': String(Math.round(d.ttc * 100)),
    'line_items[0][price_data][product_data][name]': 'Course Azur Express Delivery', 'line_items[0][price_data][product_data][description]': label,
    'payment_intent_data[capture_method]': 'manual', 'payment_intent_data[description]': 'Course ' + meta.quand + ' · ' + label, client_reference_id: d.id
  });
  if (email) f.set('customer_email', email);
  if (b.societe_on) { f.set('tax_id_collection[enabled]', 'true'); f.set('billing_address_collection', 'required'); }
  for (const [k, v] of Object.entries(meta)) { f.set('metadata[' + k + ']', v); f.set('payment_intent_data[metadata][' + k + ']', v); }

  const r = await fetch('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' }, body: f });
  const s = await r.json().catch(() => ({}));
  if (!r.ok || !s.url) return json({ error: 'Le paiement n’a pas pu être créé. Réessayez ou écrivez-nous.' }, 502);
  await updateRow(env, d.id, { B: 'Paiement lancé', D: b.societe_on ? txt(b.societe, 100) : '', E: phone, F: email, G: b.societe_on ? 'Professionnel' : 'Particulier', R: meta.destinataire, S: meta.tel_destinataire, T: meta.precisions, V: s.id });
  return json({ url: s.url });
}
