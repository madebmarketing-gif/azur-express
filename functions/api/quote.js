// POST /api/quote : calcule le prix d'une course à partir du Google Sheet, avec les protections anti-scan.
import { json, loadRules, quote, contactKind, screen, antiscan, antiscanIp, sha, sign, logRow, stamp, findZone, arretsTxt, minutesAvant } from '../../lib/core.js';

const TYPES = { pli: 'Pli', colis: 'Colis', volumineux: 'Volumineux' };
const QUAND = { now: 'Urgent, dans l\'heure', today: 'Aujourd\'hui 8 h – 18 h', later: 'Le' };
const place = p => p && typeof p === 'object' ? { label: String(p.label || '').slice(0, 200), city: String(p.city || '').slice(0, 80), postcode: String(p.postcode || '').slice(0, 10), lat: +p.lat || null, lng: +p.lng || null } : null;
const WA = 'Pour ce trajet, notre équipe vous répond directement sur WhatsApp.';

export async function onRequestPost({ request, env }) {
  if (!env.SHEET_ID || !env.GOOGLE_SA_EMAIL || !env.GOOGLE_SA_KEY) return new Response('Grille non branchée', { status: 404 }); // le site passe en mode démo
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
  if (b.website) return json({ blocked: true, message: WA }); // champ piège invisible : robot
  const from = place(b.from), to = place(b.to);
  if (!from?.city || !to?.city || !TYPES[b.type] || !QUAND[b.quand]) return json({ error: 'Course incomplète.' }, 400);
  if (b.quand === 'later' && (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || !/^\d{2}:\d{2}$/.test(b.heure || ''))) return json({ error: 'Date et heure à préciser.' }, 400);
  if (b.quand === 'later') { const m = minutesAvant(b.date, b.heure); if (m < 45) return json({ error: m < 0 ? 'Cette heure est passée : choisissez-en une autre.' : 'Pour un départ si proche, choisissez « dans l’heure ».' }, 400); }
  // arrêts ajoutés : mêmes limites et même calcul que la calculette interne (2 prises en charge et 2 livraisons en plus au maximum)
  const extras = l => (Array.isArray(l) ? l : []).slice(0, 3).map(place), extraFrom = extras(b.extraFrom), extraTo = extras(b.extraTo);
  if (extraFrom.length > 2 || extraTo.length > 2) return json({ blocked: true, message: 'Au-delà de 2 arrêts après le départ ou de 2 après l’arrivée, le prix se fait sur mesure.' });
  if ([...extraFrom, ...extraTo].some(p => !p?.city)) return json({ error: 'Arrêt incomplet : choisissez une adresse dans la liste.' }, 400);
  const anon = !b.contact; // accueil : le prix s'affiche avant de demander un contact
  const kind = anon ? null : contactKind(b.contact);
  if (!anon && !kind) return json({ error: 'Mobile ou e-mail invalide.' }, 400);

  // TEST paiement réel (à retirer après le test) : trajet fictif à 1 € TTC, sans effet sur les vrais trajets
  if (from.label.startsWith('TEST Azur ') && to.label.startsWith('TEST Azur ')) {
    const id = crypto.randomUUID().slice(0, 8), idKey = await sha(anon ? 'ip:' + (request.headers.get('CF-Connecting-IP') || '0') : String(b.contact).replace(/\s+/g, '').toLowerCase());
    const q = { zoneFrom: 'TEST', zoneTo: 'TEST', vehicule: 'scooter', base: 0.83, maj: 0, majLabel: '', majAmt: 0, extraKm: 0, supp: 0, aller: 0.83, remise: 0, retourAmt: 0, ht: 0.83, tvaRate: 0.2, tva: 0.17, ttc: 1, optPhoto: 0, optSign: 0 };
    if (!anon) await logRow(env, [stamp(), 'Prospect', 'TEST', '', kind === 'email' ? '' : b.contact, kind === 'email' ? b.contact : '', '', 'TEST', 'TEST', 'Test · scooter', QUAND[b.quand], 'Non', 1, from.label, to.label, b.date || '', b.heure || '', '', '', '', '', '', id]);
    const token = await sign(env, { id, idKey, kind, contact: String(b.contact || '').slice(0, 120), from, to, type: b.type, quand: b.quand, date: b.date || '', heure: b.heure || '', retour: false, ...q });
    return json({ token, kind, retour: false, ...q });
  }
  let rules; try { rules = await loadRules(env); } catch { return json({ error: 'Tarif momentanément indisponible.', wa: true }, 503); }
  const ip = request.headers.get('CF-Connecting-IP') || '0';
  const ipKey = await sha('ip:' + ip), idKey = anon ? ipKey : await sha(String(b.contact).replace(/\s+/g, '').toLowerCase());
  const id = crypto.randomUUID().slice(0, 8);
  const base = [stamp(), '', '', '', kind === 'email' || anon ? '' : b.contact, kind === 'email' ? b.contact : '', '', '', '', TYPES[b.type] + (b.vehicule === 'voiture' || b.type === 'volumineux' ? ' · voiture' : ' · scooter'), QUAND[b.quand] + (b.quand === 'later' ? ` ${b.date} ${String(b.creneau || b.heure).slice(0, 30)}` : ''), b.retour ? 'Oui' : 'Non', '', from.label, to.label, b.date || '', b.heure || '', '', '', arretsTxt(extraFrom, extraTo), ipKey, '', id];

  const scr = screen(rules, { contact: b.contact });
  if (!scr.ok) { base[1] = 'Bloquée'; base[2] = scr.why; await logRow(env, base); return json({ blocked: true, message: WA }); }

  const q = await quote(env, rules, { ...b, from, to, extraFrom, extraTo });
  base[7] = q.zoneFrom || 'Hors zone'; base[8] = q.zoneTo || 'Hors zone';
  if (q.horsZone) { base[1] = 'Prospect'; base[2] = 'Hors zone'; await logRow(env, base); return json({ horsZone: true, message: 'Cette adresse est hors de nos zones : prix sur demande.' }); }

  const via = [...extraFrom.map(p => '+' + findZone(rules, p)), ...extraTo.map(p => '-' + findZone(rules, p))].sort().join(''); // un arrêt dans une autre zone compte comme un nouveau trajet
  const anti = anon ? await antiscanIp(env, rules, { ipKey, pair: q.zoneFrom + '>' + q.zoneTo + via, from: q.zoneFrom }) : await antiscan(env, rules, { idKey, ipKey, pair: q.zoneFrom + '>' + q.zoneTo + '>' + q.vehicule + via, from: q.zoneFrom }, scr.white);
  if (!anti.ok) { base[1] = 'Bloquée'; base[2] = anti.why; await logRow(env, base); return json({ blocked: true, message: WA }); }

  // Sans contact : une ligne « Prix vu » par nouveau trajet ; la ligne de la commande est créée au paiement (checkout.js).
  base[1] = anon ? 'Prix vu' : 'Prospect'; base[12] = q.ttc;
  if (anon) base[22] = 'vu-' + id;
  if (!anon || anti.fresh) await logRow(env, base);
  const token = await sign(env, { id, idKey, kind, contact: String(b.contact || '').slice(0, 120), creneau: String(b.creneau || '').slice(0, 30), from, to, extraFrom, extraTo, type: b.type, vehicule: q.vehicule, quand: b.quand, date: b.date || '', heure: b.heure || '', retour: !!b.retour, ...q });
  const pick = ['optPhoto', 'optSign', 'zoneFrom', 'zoneTo', 'vehicule', 'base', 'maj', 'majLabel', 'majAmt', 'extraKm', 'supp', 'stops', 'aller', 'remise', 'retourAmt', 'ht', 'tvaRate', 'tva', 'ttc'];
  return json({ token, kind, retour: !!b.retour, ...Object.fromEntries(pick.map(k => [k, q[k]])) });
}
