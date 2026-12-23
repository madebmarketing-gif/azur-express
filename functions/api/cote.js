// POST /api/cote : calculette interne. 6 prix (scooter / voiture × urgent / dans la journée / plus tard) depuis le Google Sheet, sans anti-scan.
import { json, loadRules, quote } from '../../lib/core.js';
import { loadForfaits, forfait } from '../../lib/forfaits.js';
import { accessUser } from '../../lib/access.js';
const place = p => p && typeof p === 'object' ? { label: String(p.label || '').slice(0, 200), city: String(p.city || '').slice(0, 80), postcode: String(p.postcode || '').slice(0, 10), lat: +p.lat || null, lng: +p.lng || null } : null;
export async function onRequestPost({ request, env }) {
  if (!await accessUser(request, env)) return json({ error: 'Accès réservé.' }, 401);
  if (!env.SHEET_ID || !env.GOOGLE_SA_EMAIL || !env.GOOGLE_SA_KEY) return new Response('Grille non branchée', { status: 404 }); // le site passe en mode démo
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
  const from = place(b.from), to = place(b.to), type = ['pli', 'colis', 'volumineux'].includes(b.type) ? b.type : 'pli';
  if (!from?.city || !to?.city) return json({ error: 'Adresses incomplètes.' }, 400);
  // adresses ajoutées : 3 collectes et 3 livraisons au plus (2 ajouts de chaque côté), au-delà devis sur mesure
  const extras = l => (Array.isArray(l) ? l : []).map(place);
  const extraFrom = extras(b.extraFrom), extraTo = extras(b.extraTo);
  if (extraFrom.length > 2 || extraTo.length > 2) return json({ error: 'Plus de 3 adresses : devis sur mesure.' }, 400);
  if ([...extraFrom, ...extraTo].some(p => !p?.city)) return json({ error: 'Adresses incomplètes.' }, 400);
  let rules; try { rules = await loadRules(env); } catch (e) { return json({ error: 'Sheet inaccessible.', detail: String(e && e.message || e).slice(0, 220) }, 503); }
  const out = {};
  // « Plus tard » : jour et créneau choisis, la grille applique seule la majoration (hors 8 h – 18 h, week-end, jour férié)
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : '', heure = /^\d{2}:\d{2}$/.test(b.heure || '') ? b.heure : '10:00';
  for (const veh of ['scooter', 'voiture']) for (const quand of date ? ['now', 'today', 'later'] : ['now', 'today']) {
    if (veh === 'scooter' && type === 'volumineux') continue;
    const q = await quote(env, rules, { from, to, type, vehicule: veh, quand, date, heure, retour: !!b.retour, extraFrom, extraTo });
    if (q.horsZone) return json({ horsZone: true, zoneFrom: q.zoneFrom, zoneTo: q.zoneTo });
    out[veh + '_' + quand] = { ht: q.ht, ttc: q.ttc, majLabel: q.maj ? q.majLabel : '', extraKm: q.extraKm, stops: q.stops, base: q.base, supp: q.supp, maj: q.maj, majAmt: q.majAmt, aller: q.aller, retourAmt: q.retourAmt, remise: q.remise }; // détail affiché pour contrôle
    out.zoneFrom = q.zoneFrom; out.zoneTo = q.zoneTo; out.tva = q.tvaRate;
  }
  // Essai « Prix au forfait » : ne doit jamais empêcher la grille actuelle de répondre
  try { out.forfait = await forfait(env, rules, await loadForfaits(env), { from, to, date, heure, retour: !!b.retour, extraFrom, extraTo }); } catch { out.forfait = null; }
  return json(out);
}
