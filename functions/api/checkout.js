// Cloudflare Pages Function : POST /api/checkout
// Recalcule le prix côté serveur (on ne fait jamais confiance au prix envoyé par le navigateur)
// puis crée une session de paiement Stripe Checkout.
// La carte est seulement réservée (capture manuelle) : le débit se fait quand la course est confirmée
// dans le tableau de bord Stripe (bouton « Capturer »). Une réservation non capturée expire après 7 jours.
//
// Variable d'environnement à définir dans Cloudflare Pages : STRIPE_SECRET_KEY (sk_test_… puis sk_live_…)

// Grille HT : [destination, scooter, voiture]. Doit rester identique à celle de index.html.
export const D = [['Cannes intra-muros', 35, 45], ['Vallauris', 35, 50], ['Villeneuve-Loubet', 55, 75], ['Opio', 60, 85], ['Grasse', 60, 85], ['Saint-Laurent-du-Var', 65, 85], ['Nice Ouest', 75, 100], ['Nice Nord', 90, 125], ['Monaco', 120, 170]];
const TYPES = { pli: 'Pli ou document', colis: 'Petit colis', caisses: 'Caisses ou cartons' };
const CRENEAUX = { jour: 'Semaine 8 h – 19 h', soir: 'Soir ou samedi', dim: 'Dimanche ou férié' };

export function price(b) {
  const d = D[b.dest];
  if (!d || !TYPES[b.type] || !CRENEAUX[b.creneau]) return null;
  const car = b.type === 'caisses';
  const maj = Math.max(b.urgent ? .3 : 0, b.creneau === 'soir' ? .3 : 0, b.creneau === 'dim' ? .5 : 0);
  const ht = Math.round((car ? d[2] : d[1]) * (b.aller_retour ? 1.5 : 1) * (1 + maj));
  return { ht, ttc: Math.round(ht * 120) / 100, cents: Math.round(ht * 120), car, dest: d[0], maj };
}

const txt = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

export function validate(b) {
  const e = [];
  if (txt(b.nom).length < 2) e.push('nom');
  if (txt(b.telephone).replace(/\D/g, '').length < 10) e.push('téléphone');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(txt(b.email))) e.push('e-mail');
  if (txt(b.depart).length < 5) e.push("adresse d'enlèvement");
  if (txt(b.arrivee).length < 5) e.push('adresse de livraison');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) e.push('date');
  else {
    const day = Date.parse(b.date + 'T00:00:00Z'), now = Date.now();
    if (day < now - 2 * 864e5 || day > now + 7 * 864e5) e.push('date (dans les 6 jours)');
  }
  if (!/^\d{2}:\d{2}$/.test(b.heure || '')) e.push('heure');
  if (txt(b.dest_nom).length < 2) e.push('nom du destinataire');
  if (txt(b.dest_tel).replace(/\D/g, '').length < 10) e.push('téléphone du destinataire');
  if (b.cgv !== true) e.push('acceptation des CGV');
  if (b.statut === 'part' && b.execution_immediate !== true) e.push("demande d'exécution immédiate");
  return e;
}

export async function onRequestPost({ request, env }) {
  if (!env.STRIPE_SECRET_KEY) return json({ error: 'Paiement en ligne pas encore configuré.' }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
  if (b.type === 'contrat') return json({ error: 'Les contrats sont sur devis.' }, 400);
  const p = price(b); if (!p) return json({ error: 'Course invalide.' }, 400);
  const bad = validate(b); if (bad.length) return json({ error: 'À compléter : ' + bad.join(', ') + '.' }, 400);

  const origin = new URL(request.url).origin;
  const label = (p.car ? 'Voiture' : 'Scooter') + ' · ' + p.dest + (b.aller_retour ? ' · aller-retour' : '') + (p.maj ? ' · majoration ' + Math.round(p.maj * 100) + ' %' : '');
  const meta = {
    client: txt(b.nom, 100), telephone: txt(b.telephone, 30), statut: b.statut === 'part' ? 'particulier' : 'professionnel',
    destination: p.dest, vehicule: p.car ? 'voiture' : 'scooter', type: TYPES[b.type], creneau: CRENEAUX[b.creneau],
    aller_retour: b.aller_retour ? 'oui' : 'non', urgent: b.urgent ? 'oui' : 'non',
    depart: txt(b.depart, 300), arrivee: txt(b.arrivee, 300), date: b.date, heure: b.heure, precisions: txt(b.note, 400),
    destinataire: txt(b.dest_nom, 100), tel_destinataire: txt(b.dest_tel, 30), prix_ht: String(p.ht), prix_ttc: String(p.ttc),
    cgv_acceptees: 'oui', execution_immediate: b.statut === 'part' ? 'oui' : 'non concerné'
  };
  const f = new URLSearchParams({
    mode: 'payment', locale: 'fr', customer_email: txt(b.email, 200),
    success_url: origin + '/merci.html?s={CHECKOUT_SESSION_ID}',
    cancel_url: origin + '/#tarif-accueil',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'eur',
    'line_items[0][price_data][unit_amount]': String(p.cents),
    'line_items[0][price_data][product_data][name]': 'Course Azur Express Delivery',
    'line_items[0][price_data][product_data][description]': label + ' · ' + b.date + ' ' + b.heure,
    'payment_intent_data[capture_method]': 'manual',
    'payment_intent_data[description]': 'Course ' + b.date + ' ' + b.heure + ' · ' + label
  });
  for (const [k, v] of Object.entries(meta)) { f.set('metadata[' + k + ']', v); f.set('payment_intent_data[metadata][' + k + ']', v); }

  const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: f
  });
  const s = await r.json().catch(() => ({}));
  if (!r.ok || !s.url) return json({ error: 'Le paiement n’a pas pu être créé. Réessayez ou écrivez-nous.' }, 502);
  return json({ url: s.url });
}
