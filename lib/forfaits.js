// ESSAI « Prix au forfait » (calculette privée /cotation uniquement ; le site public ne lit pas ce fichier).
// Source : onglet « Prix au forfait » du Google Sheet (A : départ, B : arrivée, C : prix TTC scooter, D : prix TTC voiture). Tant que l'onglet n'existe pas, la liste ci-dessous sert.
import { sheets, norm, majInfo, roadKm } from './core.js';

// Départ, arrivée, prix TTC scooter, prix TTC voiture : coût cost killer (aller + retour à vide) + TVA, arrondi aux 5 € supérieurs (demande du 23/12)
export const DEFAUT = [
  ['Cannes', 'Cannes', 40, 45],
  ['Cannes', 'La Bocca', 40, 45],
  ['Cannes', 'Le Cannet', 40, 45],
  ['Cannes', 'Mougins', 40, 45],
  ['Cannes', 'Mandelieu', 45, 50],
  ['Cannes', 'Vallauris', 40, 45],
  ['Cannes', 'Antibes', 70, 80],
  ['Cannes', 'Sophia Antipolis', 60, 70],
  ['Cannes', 'Valbonne', 75, 85],
  ['Cannes', 'Biot', 80, 90],
  ['Cannes', 'Villeneuve-Loubet', 105, 125],
  ['Cannes', 'Mouans-Sartoux', 60, 70],
  ['Cannes', 'Pégomas', 60, 70],
  ['Cannes', 'Grasse', 100, 120],
  ['Cannes', 'Peymeinade', 105, 125],
  ['Cannes', 'Opio', 95, 115],
  ['Cannes', 'Cagnes-sur-Mer', 120, 140],
  ['Cannes', 'Saint-Laurent-du-Var', 140, 160],
  ['Cannes', 'Nice Ouest', 160, 185],
  ['Cannes', 'Nice Aéroport', 145, 170],
  ['Cannes', 'Nice Est', 190, 225],
  ['Cannes', 'Vence', 150, 175],
  ['Cannes', 'Carros', 215, 250],
  ['Cannes', 'Monaco', 280, 325],
  ['Cannes', 'Menton', 335, 390],
  ['Cannes', 'Fréjus', 185, 215],
  ['Cannes', 'Saint-Raphaël', 175, 200],
  ['Cannes', 'Draguignan', 315, 365],
  ['Cannes', 'Sainte-Maxime', 290, 340],
  ['Nice', 'Sophia Antipolis', 140, 160]
];
const MAJ = { now: 0.5, jour: 0, hors: 1, we: 1 }; // forfait : urgent +50 %, soir et week-end +100 % (demande du 21/12)
const COUT = { actuel: { scooter: 2.36, voiture: 3.24 }, optimise: { scooter: 1.97, voiture: 2.29 } }; // repli si le Sheet ne répond pas
const KM_MIN = 8; // traversée médiane de la zone Cannes dans l'onglet Distances

let cache = null;
export async function loadForfaits(env) {
  if (cache && cache.exp > Date.now()) return cache.v;
  const get = r => sheets(env, '/values/' + encodeURIComponent(r) + '?valueRenderOption=UNFORMATTED_VALUE').then(j => j.values || []);
  const [T, P] = await Promise.all([get("'Prix au forfait'!A1:D200").catch(() => null), get("'Paramètres'!A40:C70").catch(() => [])]);
  const rows = (T || []).filter(r => r[0] && r[1] && r[2] > 0 && r[3] > 0 && typeof r[2] === 'number' && typeof r[3] === 'number');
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
  for (const [d, a, scooter, voiture] of rows) for (const [x, y] of [[A, B], [B, A]]) { // même prix dans les deux sens
    const i = x.indexOf(norm(d)), j = y.indexOf(norm(a));
    if (i >= 0 && j >= 0 && (!best || i + j < best.rang)) best = { depart: d, arrivee: a, prix: { scooter, voiture }, rang: i + j };
  }
  return best;
}
// Un forfait scooter et un forfait voiture. Prix TTC, retour à −50 % comme la grille actuelle.
export async function forfait(env, rules, F, b) {
  const km = Math.max(KM_MIN, b.from.lat && b.to.lat ? await roadKm(env, b.from, b.to) : KM_MIN), cr = {};
  for (const k of ['actuel', 'optimise']) { cr[k] = {}; for (const v of ['scooter', 'voiture']) cr[k][v] = Math.round(km * 2 * F.cout[k][v]); } // aller + retour à vide
  const out = { source: F.source, km: Math.round(km), cout: cr, trouve: null };
  if ((b.extraFrom || []).length || (b.extraTo || []).length) return { ...out, raison: 'Forfait prévu pour un seul départ et une seule arrivée.' };
  const f = findForfait(F.rows, b.from, b.to);
  if (!f) return { ...out, raison: 'Pas encore de forfait pour ce trajet.' };
  out.trouve = f.depart + ' → ' + f.arrivee; out.base = f.prix; out.prix = {};
  for (const v of ['scooter', 'voiture']) { out.prix[v] = {}; for (const quand of b.date ? ['now', 'today', 'later'] : ['now', 'today']) {
    const m = majInfo({ maj: MAJ }, quand, b.date, b.heure), aller = Math.round(f.prix[v] * (1 + m.rate)), retour = b.retour ? aller - Math.round(aller * rules.remiseRetour) : 0;
    const ttc = aller + retour; out.prix[v][quand] = { ttc, ht: Math.round(ttc / (1 + rules.tva) * 100) / 100, maj: m.rate, majLabel: m.label, aller, retour };
  } }
  return out;
}
