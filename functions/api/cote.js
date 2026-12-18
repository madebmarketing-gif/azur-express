// POST /api/cote : calculette interne. 4 prix (scooter / voiture × urgent / dans la journée) depuis le Google Sheet, sans anti-scan.
import { json, loadRules, quote } from '../../lib/core.js';
import { accessUser } from '../../lib/access.js';
const place = p => p && typeof p === 'object' ? { label: String(p.label || '').slice(0, 200), city: String(p.city || '').slice(0, 80), postcode: String(p.postcode || '').slice(0, 10), lat: +p.lat || null, lng: +p.lng || null } : null;
export async function onRequestPost({ request, env }) {
  if (!await accessUser(request, env)) return json({ error: 'Accès réservé.' }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
  const from = place(b.from), to = place(b.to), type = ['pli', 'colis', 'volumineux'].includes(b.type) ? b.type : 'pli';
  if (!from?.city || !to?.city) return json({ error: 'Adresses incomplètes.' }, 400);
  let rules; try { rules = await loadRules(env); } catch { return json({ error: 'Sheet inaccessible.' }, 503); }
  const out = {};
  for (const veh of ['scooter', 'voiture']) for (const quand of ['now', 'today']) {
    if (veh === 'scooter' && type === 'volumineux') continue;
    const q = await quote(env, rules, { from, to, type, vehicule: veh, quand, retour: !!b.retour });
    if (q.horsZone) return json({ horsZone: true, zoneFrom: q.zoneFrom, zoneTo: q.zoneTo });
    out[veh + '_' + quand] = { ht: q.ht, ttc: q.ttc, majLabel: q.maj ? q.majLabel : '', extraKm: q.extraKm };
    out.zoneFrom = q.zoneFrom; out.zoneTo = q.zoneTo; out.tva = q.tvaRate;
  }
  return json(out);
}
