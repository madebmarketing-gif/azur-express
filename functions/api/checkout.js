// POST /api/checkout : vérifie le devis signé, la facturation et les consignes, puis crée le paiement.
// SumUp (lien de paiement hébergé, débit immédiat) si SUMUP_API_KEY est présent ; sinon Stripe (ancienne voie, carte réservée).
import { json, loadRules, verify, screen, contactKind, markStep2, updateRow, logRow, stamp, arretsTxt } from '../../lib/core.js';

const txt = (v, n = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const digits = s => String(s || '').replace(/\D/g, '');

export async function onRequestPost({ request, env }) {
  if (!env.SUMUP_API_KEY && !env.STRIPE_SECRET_KEY) return json({ error: 'Le paiement en ligne n’est pas encore activé.' }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
  const d = await verify(env, b.token);
  if (!d) return json({ error: 'Votre prix a expiré, recalculez-le.' }, 400);
  const soc = b.fact === 'societe';

  const nbArrets = (d.extraFrom || []).length + (d.extraTo || []).length, arrets = arretsTxt(d.extraFrom, d.extraTo);
  const bad = [];
  if (!b.cgv) bad.push('acceptation des CGV');
  if (d.kind !== 'mobile' && d.kind !== 'fixe' && digits(b.tel_coursier).length < 10) bad.push('votre téléphone');
  const canal = ['sms', 'whatsapp', 'email'].includes(b.canal) ? b.canal : '';
  const mobileOk = v => contactKind(v) === 'mobile';
  if (!canal) bad.push('le canal de confirmation');
  const telC = txt(b.tel_coursier, 30), parTel = canal === 'sms' || canal === 'whatsapp';
  if (parTel && !mobileOk(telC || (d.kind === 'mobile' ? d.contact : ''))) bad.push('un téléphone mobile');
  if (canal === 'email' && contactKind(b.email_suivi) !== 'email' && d.kind !== 'email') bad.push('votre e-mail');
  if (soc && (txt(b.societe).length < 2 || txt(b.soc_adresse).length < 5 || contactKind(b.soc_email) !== 'email')) bad.push('raison sociale, adresse et e-mail de la société');
  if (bad.length) return json({ error: 'À compléter : ' + [...new Set(bad)].join(', ') + '.' }, 400);

  // Prix affiché sans contact : les listes de blocage se vérifient ici, puis la ligne de la commande est créée dans « Demandes ».
  if (!d.kind) {
    const quand = d.quand === 'later' ? `Le ${d.date} ${d.creneau || d.heure}` : d.quand === 'now' ? 'Urgent, dans l\'heure' : 'Aujourd\'hui 8 h – 18 h';
    const type = { pli: 'Pli', colis: 'Colis', volumineux: 'Volumineux' }[d.type] + (d.vehicule === 'voiture' ? ' · voiture' : ' · scooter');
    const row = [stamp(), 'Prospect', '', '', telC, txt(b.email_suivi), '', d.zoneFrom, d.zoneTo, type, quand, d.retour ? 'Oui' : 'Non', d.ttc, d.from.label, d.to.label, d.date, d.heure, txt(b.dest, 100), txt(b.tel_dest, 30), arrets, d.idKey, '', d.id];
    try {
      const rules = await loadRules(env);
      for (const contact of [telC, txt(b.email_suivi)].filter(Boolean)) { const s = screen(rules, { contact }); if (!s.ok) { row[1] = 'Bloquée'; row[2] = s.why; await logRow(env, row); return json({ blocked: true, message: 'Pour cette commande, notre équipe vous répond directement sur WhatsApp.' }); } }
    } catch { /* règles indisponibles : on continue */ }
    await logRow(env, row);
  }
  if (soc) {
    try { const rules = await loadRules(env); const s = screen(rules, { contact: b.soc_email, societe: b.societe }); if (!s.ok) { await updateRow(env, d.id, { B: 'Bloquée', C: s.why, D: txt(b.societe, 100) }); return json({ blocked: true, message: 'Pour cette commande, notre équipe vous répond directement sur WhatsApp.' }); } } catch { /* règles indisponibles : on continue */ }
  }
  await markStep2(env, d.idKey);

  // options de preuve de livraison (prix lus dans le devis signé, venant du Sheet)
  const optHT = (b.photo ? +d.optPhoto || 0 : 0) + (b.signature ? +d.optSign || 0 : 0);
  const totalTTC = Math.round((d.ht + optHT) * (1 + (d.tvaRate || 0.2)) * 100) / 100;
  const preuve = [b.photo && 'photo', b.signature && 'signature'].filter(Boolean).join(' + ') || 'aucune';
  const email = contactKind(b.email_suivi) === 'email' ? txt(b.email_suivi) : d.kind === 'email' ? d.contact : soc ? txt(b.soc_email) : '';
  const phone = parTel && mobileOk(telC) ? telC : d.kind === 'mobile' ? d.contact : telC || d.contact;
  const factNom = soc ? txt(b.societe, 100) : txt(b.nom, 100);
  const factAdr = soc ? txt(b.soc_adresse, 200) : txt(b.adresse, 200);
  const label = (d.vehicule === 'voiture' ? 'Voiture' : 'Scooter') + ' · ' + d.zoneFrom + ' → ' + d.zoneTo + (nbArrets ? ' · +' + nbArrets + (nbArrets > 1 ? ' arrêts' : ' arrêt') : '') + (d.retour ? ' · aller-retour' : '');
  const meta = {
    demande: d.id, depart: txt(d.from.label, 300), arrivee: txt(d.to.label, 300), quand: d.quand === 'later' ? d.date + ' ' + d.heure : d.quand === 'now' ? 'urgent, dans l\'heure' : 'aujourd\'hui',
    type: d.type, retour: d.retour ? 'oui' : 'non', telephone: phone, suivi: d.kind === 'mobile' ? 'SMS' : 'e-mail', consignes: txt([arrets, txt(b.consignes, 800)].filter(Boolean).join(' · '), 480) || 'Aucune consigne',
    facture: soc ? 'société' : b.fact === 'aucune' ? 'aucune' : 'particulier', facture_nom: factNom, facture_adresse: factAdr,
    preuve_livraison: preuve, prix_ht: String(d.ht + optHT), prix_ttc: String(totalTTC), supplement_km: String(d.extraKm || 0), cgv_et_execution_immediate: 'acceptées', cle: d.idKey
  };
  const origin = new URL(request.url).origin;
  if (env.SUMUP_API_KEY && env.SUMUP_MERCHANT_CODE) {
    const ref = 'AZUR-' + d.id + '-' + crypto.randomUUID().slice(0, 6);
    const r = await fetch('https://api.sumup.com/v0.1/checkouts', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.SUMUP_API_KEY },
      body: JSON.stringify({ checkout_reference: ref, amount: totalTTC, currency: 'EUR', merchant_code: env.SUMUP_MERCHANT_CODE, description: ('Course ' + meta.quand + ' · ' + label).slice(0, 120), redirect_url: origin + '/merci.html?d=' + d.id, return_url: origin + '/api/paiement-webhook', hosted_checkout: { enabled: true } })
    });
    const s = await r.json().catch(() => ({}));
    if (!r.ok || !s.hosted_checkout_url) return json({ error: 'Le paiement n’a pas pu être créé. Réessayez ou écrivez-nous.' }, 502);
    await updateRow(env, d.id, { B: 'Paiement lancé', D: factNom + (factAdr ? ' · ' + factAdr : ''), E: phone, F: email, G: soc ? 'Professionnel' : 'Particulier', M: totalTTC, T: ([arrets, txt(b.consignes, 800)].filter(Boolean).join(' · ') || 'Aucune consigne') + ' · preuve : ' + preuve + ' · facture : ' + meta.facture, V: 'SumUp ' + s.id, X: canal });
    return json({ url: s.hosted_checkout_url });
  }
  const f = new URLSearchParams({
    mode: 'payment', locale: 'fr', success_url: origin + '/merci.html?s={CHECKOUT_SESSION_ID}', cancel_url: origin + '/#tarif-accueil',
    'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'eur', 'line_items[0][price_data][unit_amount]': String(Math.round(totalTTC * 100)),
    'line_items[0][price_data][product_data][name]': 'Course Azur Express Delivery', 'line_items[0][price_data][product_data][description]': label,
    'payment_intent_data[capture_method]': 'manual', 'payment_intent_data[description]': 'Course ' + meta.quand + ' · ' + label, client_reference_id: d.id
  });
  if (email) f.set('customer_email', email);
  if (soc) f.set('tax_id_collection[enabled]', 'true');
  for (const [k, v] of Object.entries(meta)) { f.set('metadata[' + k + ']', v); f.set('payment_intent_data[metadata][' + k + ']', v); }

  const r = await fetch('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' }, body: f });
  const s = await r.json().catch(() => ({}));
  if (!r.ok || !s.url) return json({ error: 'Le paiement n’a pas pu être créé. Réessayez ou écrivez-nous.' }, 502);
  await updateRow(env, d.id, { B: 'Paiement lancé', D: factNom + (factAdr ? ' · ' + factAdr : ''), E: phone, F: email, G: soc ? 'Professionnel' : 'Particulier', M: totalTTC, T: meta.consignes + ' · preuve : ' + preuve, V: s.id });
  return json({ url: s.url });
}
