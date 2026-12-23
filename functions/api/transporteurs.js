// Page /transporteurs (B2B) : prix de la phrase, créneaux de rappel, compteur de clics.
// GET  ?prix=1&dep=…&arr=…&quoi=pli|colis|gros&veh=scooter|voiture&quand=heure|jour|soir|we  → prix HT et TTC, km aller-retour
// GET  (sans prix)                                                                          → jours et heures libres pour un rappel
// POST { action: 'rappel', jour, heure, societe, nom, tel, mail }                          → réserve un créneau
// POST { action: 'visite' | 'appel', mail }                                                → compte un clic, sans nom ni adresse IP
// Rien n'est calculé ici : les prix sortent de quote() (lib/core.js), donc de la même grille que l'accueil.
// Onglets créés au premier usage dans le Sheet : « Rappels transporteurs » et « Clics transporteurs ».
import { json, loadRules, quote, contactKind, antiscanIp, sha, sheets, stamp, isHoliday, minutesAvant } from '../../lib/core.js';
import { telegram, gmailReady, gmailSend } from '../../lib/courses.js';

// Ville affichée dans la phrase → commune connue de l'onglet Zones
const VILLES = {
  'Cannes': ['Cannes'], 'Mandelieu': ['Mandelieu-la-Napoule'], 'Mougins': ['Mougins'], 'Antibes': ['Antibes'], 'Grasse': ['Grasse'], 'Mouans-Sartoux': ['Mouans-Sartoux'],
  'Cagnes-sur-Mer': ['Cagnes-sur-Mer'], 'Carros': ['Carros'], 'Nice ouest': ['Nice', '06200'], 'Nice centre': ['Nice', '06000'], 'Monaco': ['Monaco'],
  'Fréjus': ['Fréjus'], 'Saint-Raphaël': ['Saint-Raphaël'], 'Puget-sur-Argens': ['Puget-sur-Argens'], 'Fayence': ['Fayence'], 'Draguignan': ['Draguignan'], 'Saint-Tropez': ['Saint-Tropez'], 'Sainte-Maxime': ['Sainte-Maxime']
};
const DEFAUT = 'Cannes>Nice centre'; // trajet affiché à l'ouverture : ne compte pas dans l'anti-scan
export const HEURES = Array.from({ length: 12 }, (_, i) => i + 7); // rappels de 7 h à 19 h : dernier appel à 18 h
const JOURS = 5, DELAI = 60; // 5 jours ouvrés proposés, au moins 60 minutes à l'avance
const MAX_RAPPELS = 3, MAX_CLICS = 20; // par connexion et par jour
const MAILS = { 1: 'Mail 1', 2: 'Mail 2', 3: 'Mail 3' };
const RAPPELS = 'Rappels transporteurs', CLICS = 'Clics transporteurs';
const TITRES = { [RAPPELS]: ['Demandé le', 'Statut', 'Jour', 'Heure', 'Société', 'Nom', 'Téléphone', 'Venu de', 'ID'], [CLICS]: ['Date', 'Action', 'Venu de'] };

// ---------- Dates (heure de Paris) ----------
const parisJour = now => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', dateStyle: 'short' }).format(now);
const plus = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const semaine = iso => new Date(iso + 'T12:00:00Z').getUTCDay();
const ouvre = iso => semaine(iso) % 6 !== 0 && !isHoliday(iso);
const fmt = (iso, o) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', ...o }).format(new Date(iso + 'T12:00:00Z'));
const hh = h => String(h).padStart(2, '0') + ':00';
// Jour ouvré visé par « aujourd'hui » : aujourd'hui jusqu'à 17 h, sinon le prochain jour ouvré.
export function jourOuvre(now = new Date()) {
  const auj = parisJour(now); let d = auj;
  if (minutesAvant(auj, '17:00', now) < 0) d = plus(d, 1);
  while (!ouvre(d)) d = plus(d, 1);
  return { date: d, nom: d === auj ? 'aujourd’hui' : d === plus(auj, 1) ? 'demain' : fmt(d, { weekday: 'long' }) };
}
const samedi = now => { let d = parisJour(now); while (semaine(d) !== 6) d = plus(d, 1); return d; };

// ---------- Sheet ----------
const plage = (onglet, a1) => encodeURIComponent(`'${onglet}'!${a1}`);
async function lire(env, onglet) {
  try { return (await sheets(env, '/values/' + plage(onglet, 'A:I'))).values || []; }
  catch (e) { if (!/ 400 /.test(e.message)) throw e; return null; } // 400 : l'onglet n'existe pas encore
}
async function ajouter(env, onglet, ligne) {
  const append = () => sheets(env, '/values/' + plage(onglet, 'A:I') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { method: 'POST', body: JSON.stringify({ values: [ligne] }) });
  try { return await append(); } catch (e) {
    if (!/ 400 /.test(e.message)) throw e;
    try { // premier usage : on crée l'onglet et ses titres
      await sheets(env, ':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: onglet, gridProperties: { frozenRowCount: 1 } } } }] }) });
      await sheets(env, '/values/' + plage(onglet, 'A1') + '?valueInputOption=RAW', { method: 'PUT', body: JSON.stringify({ values: [TITRES[onglet]] }) });
    } catch (x) { if (!/ 400 /.test(x.message)) throw x; } // créé entre-temps par une autre visite
    return append();
  }
}
const statut = (env, ligne, s) => sheets(env, '/values/' + plage(RAPPELS, 'B' + ligne) + '?valueInputOption=RAW', { method: 'PUT', body: JSON.stringify({ values: [[s]] }) });
// Une réservation est active tant que son statut est « À rappeler » ; effacer la ligne ou changer le statut libère le créneau.
const actifs = lignes => (lignes || []).map((r, i) => ({ statut: r[1], jour: r[2], heure: r[3], tel: r[6], id: r[8], ligne: i + 1 })).filter(r => r.statut === 'À rappeler');

export function creneaux(pris, now = new Date()) {
  const jours = []; let d = parisJour(now);
  for (let i = 0; i < 30 && jours.length < JOURS; i++, d = plus(d, 1)) {
    if (!ouvre(d)) continue;
    const libres = HEURES.filter(h => minutesAvant(d, hh(h), now) >= DELAI && !pris.has(d + ' ' + hh(h)));
    if (libres.length) jours.push({ date: d, court: fmt(d, { weekday: 'short' }), num: fmt(d, { day: 'numeric' }), mois: fmt(d, { month: 'short' }), long: fmt(d, { weekday: 'long', day: 'numeric', month: 'long' }), libres });
  }
  return jours;
}

// ---------- Limites par connexion ----------
const mem = new Map();
async function sousLimite(env, request, quoi, max) {
  const K = env.ANTISCAN || { get: async k => mem.get(k), put: async (k, v) => { mem.set(k, v); } };
  const k = 'pro:' + quoi + ':' + parisJour(new Date()) + ':' + await sha('ip:' + (request.headers.get('CF-Connecting-IP') || '0'));
  const n = +(await K.get(k)) || 0; if (n >= max) return false;
  await K.put(k, String(n + 1), { expirationTtl: 86400 });
  return true;
}
const branche = env => env.SHEET_ID && env.GOOGLE_SA_EMAIL && env.GOOGLE_SA_KEY;

export async function onRequestGet({ request, env }) {
  if (!branche(env)) return json({ error: 'Grille non branchée.' }, 503);
  const u = new URL(request.url).searchParams, now = new Date(), jour = jourOuvre(now);
  if (!u.has('prix')) {
    try { return json({ jour: jour.nom, heures: HEURES, jours: creneaux(new Set(actifs(await lire(env, RAPPELS)).map(r => r.jour + ' ' + r.heure)), now) }); }
    catch { return json({ jour: jour.nom, error: 'Créneaux indisponibles.' }, 503); }
  }
  const dep = VILLES[u.get('dep')], arr = VILLES[u.get('arr')], quand = u.get('quand');
  const moment = { heure: { quand: 'now' }, jour: { quand: 'later', date: jour.date, heure: '10:00' }, soir: { quand: 'later', date: jour.date, heure: '19:00' }, we: { quand: 'later', date: samedi(now), heure: '10:00' } }[quand];
  if (!dep || !arr || !moment) return json({ error: 'Course incomplète.' }, 400);
  try {
    const rules = await loadRules(env);
    const q = await quote(env, rules, { from: { city: dep[0], postcode: dep[1] }, to: { city: arr[0], postcode: arr[1] }, type: u.get('quoi') === 'gros' ? 'volumineux' : 'colis', vehicule: u.get('veh'), ...moment });
    if (q.horsZone) return json({ bloque: true });
    const pair = u.get('dep') + '>' + u.get('arr');
    if (pair !== DEFAUT) { // même plafond que l'accueil, compté à part pour ne pas bloquer l'accueil
      const a = await antiscanIp(env, rules, { ipKey: 'pro-' + await sha('ip:' + (request.headers.get('CF-Connecting-IP') || '0')), pair: q.zoneFrom + '>' + q.zoneTo, from: q.zoneFrom });
      if (!a.ok) return json({ bloque: true });
    }
    return json({ ht: q.ht, ttc: q.ttc, km: 2 * (rules.dist[q.zoneFrom]?.[q.zoneTo] || 0), majoration: q.majLabel });
  } catch { return json({ error: 'Tarif momentanément indisponible.' }, 503); }
}

const texte = (v, n) => String(v || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
export async function onRequestPost({ request, env }) {
  if (!branche(env)) return json({ error: 'Réservation indisponible. Appelez-nous.' }, 503);
  let b; try { b = await request.json(); } catch { b = null; }
  if (!b || typeof b !== 'object') return json({ error: 'Requête invalide.' }, 400);
  const venu = MAILS[b.mail] || 'Autre';

  if (b.action === 'visite' || b.action === 'appel') {
    try { if (await sousLimite(env, request, 'clic', MAX_CLICS)) await ajouter(env, CLICS, [stamp(), b.action === 'appel' ? 'Clic sur Appeler' : 'Page ouverte', venu]); } catch { /* un compteur ne bloque jamais la page */ }
    return json({ ok: true });
  }
  if (b.action !== 'rappel') return json({ error: 'Requête invalide.' }, 400);
  if (b.website) return json({ ok: true }); // champ piège invisible : robot

  const societe = texte(b.societe, 80), nom = texte(b.nom, 80), tel = texte(b.tel, 25);
  if (!societe || !nom) return json({ error: 'Il manque votre société ou votre nom.' }, 400);
  if (!['mobile', 'fixe'].includes(contactKind(tel))) return json({ error: 'Ce numéro de téléphone ne semble pas complet.' }, 400);
  const jour = String(b.jour || ''), heure = hh(b.heure), chiffres = tel.replace(/\D/g, '').replace(/^(?:00)?33/, '0');
  const pris = { error: 'Ce créneau vient d’être pris. Choisissez-en un autre.', pris: true };
  try {
    const avant = actifs(await lire(env, RAPPELS)), siens = avant.filter(r => String(r.tel).replace(/\D/g, '').replace(/^(?:00)?33/, '0') === chiffres);
    const offre = creneaux(new Set(avant.map(r => r.jour + ' ' + r.heure))).find(j => j.date === jour);
    if (!offre?.libres.includes(Number(b.heure))) return json(pris, 409);
    if (!await sousLimite(env, request, 'rappel', MAX_RAPPELS)) return json({ error: 'Trop de demandes depuis cette connexion. Appelez-nous.' }, 429);
    const id = crypto.randomUUID().slice(0, 8);
    await ajouter(env, RAPPELS, [stamp(), 'À rappeler', jour, heure, societe, nom, tel, venu, id]);
    // Deux réservations au même instant : la première ligne du Sheet gagne.
    const apres = actifs(await lire(env, RAPPELS)), moi = apres.find(r => r.id === id);
    if (moi && apres.find(r => r.jour === jour && r.heure === heure).id !== id) { await statut(env, moi.ligne, 'Doublon'); return json(pris, 409); }
    // Même téléphone, autre créneau : l'ancien est libéré.
    for (const r of apres.filter(r => siens.some(s => s.id === r.id))) await statut(env, r.ligne, 'Déplacé');
    const quand = offre.long + ' à ' + Number(b.heure) + ' h', msg = ['Rappel transporteur : ' + quand, societe + ' · ' + nom, tel, 'Venu de : ' + venu].join('\n');
    if (!await telegram(env, msg) && gmailReady(env)) await gmailSend(env, env.GMAIL_FROM || 'jeveuxuncoursier@gmail.com', 'Rappel transporteur, ' + quand, msg).catch(() => {});
    return json({ ok: true, quand });
  } catch { return json({ error: 'La réservation n’a pas pu être enregistrée. Appelez-nous.' }, 503); }
}
