// ESSAI « Prix au forfait » (calculette privée /cotation uniquement ; le site public ne lit pas ce fichier).
// Source : onglet « Prix au forfait » du Google Sheet (A : départ, B : arrivée, C : prix TTC). Tant que l'onglet n'existe pas, la liste ci-dessous sert.
import { sheets, norm, majInfo, roadKm } from './core.js';

export const DEFAUT = [
  ['Cannes', 'Cannes', 35], ['Cannes', 'La Bocca', 40], ['Cannes', 'Mandelieu', 45], ['Cannes', 'Nice Ouest', 70], ['Cannes', 'Nice Est', 90],
  ['Cannes', 'Monaco', 250], ['Cannes', 'Grasse', 50], ['Cannes', 'Sophia Antipolis', 50], ['Cannes', 'Vallauris', 40], ['Cannes', 'Valbonne', 45],
  ['Cannes', 'Nice Aéroport', 90], ['Cannes', 'Le Cannet', 40], ['Cannes', 'Opio', 60], ['Nice', 'Sophia Antipolis', 60], ['Cannes', 'Carros', 130], ['Cannes', 'Mougins', 45]
];
const MAJ = { now: 0.5, jour: 0, hors: 1, we: 1 }; // forfait : urgent +50 %, soir et week-end +100 % (demande du 21/12)
const COUT = { actuel: { scooter: 2.36, voiture: 3.24 }, optimise: { scooter: 2.09, voiture: 2.9 } }; // repli si le Sheet ne répond pas
const KM_MIN = 8; // traversée médiane de la zone Cannes dans l'onglet Distances

let cache = null;
export async function loadForfaits(env) {
  if (cache && cache.exp > Date.now()) return cache.v;
  const get = r => sheets(env, '/values/' + encodeURIComponent(r) + '?valueRenderOption=UNFORMATTED_VALUE').then(j => j.values || []);
  const [T, P] = await Promise.all([get("'Prix au forfait'!A1:C200").catch(() => null), get("'Paramètres'!A40:C70").catch(() => [])]);
  const rows = (T || []).filter(r => r[0] && r[1] && typeof r[2] === 'number' && r[2] > 0);
  const cout = JSON.parse(JSON.stringify(COUT));
  for (const r of P) { const k = /cout de revient au km/.test(norm(r[0])) && (/optimise/.test(norm(r[0])) ? 'optimise' : /actuel/.test(norm(r[0])) ? 'actuel' : null); if (k) ['scooter', 'voiture'].forEach((v, i) => { if (typeof r[i + 1] === 'number') cout[k][v] = r[i + 1]; }); }
  const v = { rows: rows.length ? rows : DEFAUT, source: rows.length ? 'sheet' : 'liste', cout };
  cache = { v, exp: Date.now() + 5 * 60e3 };
  return v;
}

// Noms possibles d'une adresse, du plus précis au plus large
const near = (p, lat, lng, km) => p.lat && p.lng && Math.hypot((p.lat - lat) * 111.2, (p.lng - lng) * 80.5) < km;
export function lieux(p) {
  const c = norm(p.city), cp = String(p.postcode || (String(p.label || '').match(/\b(06|83|98)\d{3}\b/) || [''])[0]), l = norm(p.label), out = [];
  if (/^nice$/.test(c)) {
    if (/aeroport/.test(l) || near(p, 43.6620, 7.2100, 1.2)) out.push('nice aeroport');
    if (cp === '06200') out.push('nice ouest'); else if (/^06(000|100|300)$/.test(cp)) out.push('nice est');
  }
  if (/^(valbonne|biot|antibes|vallauris|mougins)$/.test(c) && (/sophia/.test(l) || near(p, 43.6163, 7.0553, 1.8))) out.push('sophia antipolis');
  if (c === 'cannes' && (cp === '06150' || /\bbocca\b/.test(l))) out.push('la bocca');
  if (c === 'mandelieu la napoule') out.push('mandelieu');
  out.push(c);
  return out;
}
export function findForfait(rows, from, to) {
  const A = lieux(from), B = lieux(to); let best = null;
  for (const [d, a, prix] of rows) for (const [x, y] of [[A, B], [B, A]]) { // même prix dans les deux sens
    const i = x.indexOf(norm(d)), j = y.indexOf(norm(a));
    if (i >= 0 && j >= 0 && (!best || i + j < best.rang)) best = { depart: d, arrivee: a, prix, rang: i + j };
  }
  return best;
}
// Même forfait en scooter et en voiture. Prix TTC, retour à −50 % comme la grille actuelle.
export async function forfait(env, rules, F, b) {
  const km = Math.max(KM_MIN, b.from.lat && b.to.lat ? await roadKm(env, b.from, b.to) : KM_MIN), cr = {};
  for (const k of ['actuel', 'optimise']) { cr[k] = {}; for (const v of ['scooter', 'voiture']) cr[k][v] = Math.round(km * 2 * F.cout[k][v]); } // aller + retour à vide
  const out = { source: F.source, km: Math.round(km), cout: cr, trouve: null };
  if ((b.extraFrom || []).length || (b.extraTo || []).length) return { ...out, raison: 'Forfait prévu pour un seul départ et une seule arrivée.' };
  const f = findForfait(F.rows, b.from, b.to);
  if (!f) return { ...out, raison: 'Pas encore de forfait pour ce trajet.' };
  out.trouve = f.depart + ' → ' + f.arrivee; out.base = f.prix; out.prix = {};
  for (const quand of b.date ? ['now', 'today', 'later'] : ['now', 'today']) {
    const m = majInfo({ maj: MAJ }, quand, b.date, b.heure), aller = Math.round(f.prix * (1 + m.rate)), retour = b.retour ? aller - Math.round(aller * rules.remiseRetour) : 0;
    const ttc = aller + retour; out.prix[quand] = { ttc, ht: Math.round(ttc / (1 + rules.tva) * 100) / 100, maj: m.rate, majLabel: m.label, aller, retour };
  }
  return out;
}
