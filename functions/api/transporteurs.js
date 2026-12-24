// Page /transporteurs (B2B) : prix, réservation, paiement SumUp, demandes écrites, compteur de visites. Aucun appel à passer.
// GET  (sans paramètre)                                   → jours et heures réservables, forfaits, paiement ouvert ou fermé
// GET  ?prix=1&dep=…&arr=…&quoi=pli|petit|moyen|gros&veh=scooter|voiture&quand=heure|jour → prix HT et TTC, km aller-retour
// GET  ?commande=ID                                       → état du paiement, au retour de SumUp (aucune donnée personnelle)
// POST { action: 'reserver', … }                          → ligne « Paiement lancé » dans « Demandes » + lien de paiement SumUp
// POST { action: 'prevenir' | 'message', … }              → onglet « Messages transporteurs » + alerte
// POST { action: 'visite', mail }                         → compte une visite, sans nom ni adresse IP
// TRANSPORTEURS_PAIEMENT = « oui » (variable Cloudflare) ouvre la réservation payante. Sans elle, on note seulement qui prévenir :
// aucune course n'est vendue avant l'inscription au registre des transporteurs.
// Les prix des livraisons sortent de quote() (lib/core.js), donc de la même grille que l'accueil.
import { json, loadRules, quote, screen, contactKind, antiscanIp, sha, sheets, stamp, isHoliday, minutesAvant } from '../../lib/core.js';
import { telegram, gmailReady, gmailSend, findCourse, SUIVI } from '../../lib/courses.js';

// Ville affichée dans la phrase → commune connue de l'onglet Zones
const VILLES = {
  'Cannes': ['Cannes'], 'Mandelieu': ['Mandelieu-la-Napoule'], 'Mougins': ['Mougins'], 'Antibes': ['Antibes'], 'Grasse': ['Grasse'], 'Mouans-Sartoux': ['Mouans-Sartoux'],
  'Cagnes-sur-Mer': ['Cagnes-sur-Mer'], 'Carros': ['Carros'], 'Nice ouest': ['Nice', '06200'], 'Nice centre': ['Nice', '06000'], 'Monaco': ['Monaco'],
  'Fréjus': ['Fréjus'], 'Saint-Raphaël': ['Saint-Raphaël'], 'Puget-sur-Argens': ['Puget-sur-Argens'], 'Fayence': ['Fayence'], 'Draguignan': ['Draguignan'], 'Saint-Tropez': ['Saint-Tropez'], 'Sainte-Maxime': ['Sainte-Maxime']
};
const DEFAUT = 'Cannes>Nice centre'; // trajet affiché à l'ouverture : ne compte pas dans l'anti-scan
const QUOI = { pli: 'enveloppe', petit: 'petit colis', moyen: 'colis moyen', gros: 'gros colis' };
const FORFAIT = { demi: { scooter: 180, voiture: 240 }, jour: { scooter: 320, voiture: 420 } }; // € HT, chauffeur + véhicule
const DUREE = { course: 1, demi: 4, jour: 7 }, OUVERTURE = 8, FERMETURE = 18, TVA = 0.2;
const HEURES = Array.from({ length: FERMETURE - OUVERTURE }, (_, i) => i + OUVERTURE);
const JOURS = 10, DELAI = 60; // 10 jours ouvrés proposés, au moins 60 minutes à l'avance
const MAX = { visite: 20, reserver: 8, message: 5 }; // par connexion et par jour
const MAILS = { 1: 'Mail 1', 2: 'Mail 2', 3: 'Mail 3' };
const MESSAGES = 'Messages transporteurs', CLICS = 'Clics transporteurs';
const TITRES = { [MESSAGES]: ['Reçu le', 'Statut', 'Type', 'Société', 'Nom', 'E-mail', 'Message', 'Venu de'], [CLICS]: ['Date', 'Action', 'Venu de'] };
const ouvert = env => String(env.TRANSPORTEURS_PAIEMENT || '').toLowerCase() === 'oui' && !!(env.SUMUP_API_KEY && env.SUMUP_MERCHANT_CODE);
const BOITE = env => env.GMAIL_FROM || 'jeveuxuncoursier@gmail.com';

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

// « Dans l'heure » : jours ouvrés, de 8 h à 17 h. En dehors, la page propose le premier créneau libre.
export const urgentPossible = (now = new Date()) => { const d = parisJour(now); return ouvre(d) && minutesAvant(d, hh(OUVERTURE), now) <= 0 && minutesAvant(d, hh(FERMETURE - 1), now) >= 0; };
export function creneaux(now = new Date()) {
  const jours = []; let d = parisJour(now);
  for (let i = 0; i < 40 && jours.length < JOURS; i++, d = plus(d, 1)) {
    if (!ouvre(d)) continue;
    const libres = HEURES.filter(h => minutesAvant(d, hh(h), now) >= DELAI);
    if (libres.length) jours.push({ date: d, court: fmt(d, { weekday: 'short' }), num: fmt(d, { day: 'numeric' }), mois: fmt(d, { month: 'short' }), long: fmt(d, { weekday: 'long', day: 'numeric', month: 'long' }), libres });
  }
  return jours;
}

// ---------- Sheet ----------
async function ajouter(env, onglet, ligne) {
  const plage = a1 => encodeURIComponent(`'${onglet}'!${a1}`);
  const append = () => sheets(env, '/values/' + plage('A:X') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { method: 'POST', body: JSON.stringify({ values: [ligne] }) });
  try { return await append(); } catch (e) {
    if (!/ 400 /.test(e.message) || !TITRES[onglet]) throw e;
    try { // premier usage : on crée l'onglet et ses titres
      await sheets(env, ':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: onglet, gridProperties: { frozenRowCount: 1 } } } }] }) });
      await sheets(env, '/values/' + plage('A1') + '?valueInputOption=RAW', { method: 'PUT', body: JSON.stringify({ values: [TITRES[onglet]] }) });
    } catch (x) { if (!/ 400 /.test(x.message)) throw x; } // créé entre-temps par une autre visite
    return append();
  }
}
async function prevenirEquipe(env, titre, corps) {
  if (!await telegram(env, titre + '\n' + corps) && gmailReady(env)) await gmailSend(env, BOITE(env), titre, corps).catch(() => {});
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

// ---------- Prix ----------
async function tarif(env, rules, b, moment) {
  const dep = Object.hasOwn(VILLES, b.dep) && VILLES[b.dep], arr = Object.hasOwn(VILLES, b.arr) && VILLES[b.arr];
  if (!dep || !arr || !Object.hasOwn(QUOI, b.quoi) || !['scooter', 'voiture'].includes(b.veh)) return null;
  return quote(env, rules, { from: { city: dep[0], postcode: dep[1] }, to: { city: arr[0], postcode: arr[1] }, type: b.quoi === 'gros' ? 'volumineux' : 'colis', vehicule: b.veh, ...moment });
}

export async function onRequestGet({ request, env }) {
  if (!branche(env)) return json({ error: 'Grille non branchée.' }, 503);
  const u = new URL(request.url).searchParams, now = new Date();
  if (u.has('commande')) return etat(env, u.get('commande'));
  if (!u.has('prix')) return json({ urgent: urgentPossible(now), jours: creneaux(now), heures: HEURES, forfait: FORFAIT, ouvert: ouvert(env), mail: gmailReady(env) });
  const moment = { heure: { quand: 'now' }, jour: { quand: 'later', date: jourOuvre(now).date, heure: '10:00' } }[u.get('quand')];
  if (!moment) return json({ error: 'Course incomplète.' }, 400);
  try {
    const rules = await loadRules(env), b = Object.fromEntries(['dep', 'arr', 'quoi', 'veh'].map(k => [k, u.get(k)])), q = await tarif(env, rules, b, moment);
    if (!q) return json({ error: 'Course incomplète.' }, 400);
    if (q.horsZone) return json({ bloque: true });
    if (b.dep + '>' + b.arr !== DEFAUT) { // même plafond que l'accueil, compté à part pour ne pas bloquer l'accueil
      const a = await antiscanIp(env, rules, { ipKey: 'pro-' + await sha('ip:' + (request.headers.get('CF-Connecting-IP') || '0')), pair: q.zoneFrom + '>' + q.zoneTo, from: q.zoneFrom });
      if (!a.ok) return json({ bloque: true });
    }
    return json({ ht: q.ht, ttc: q.ttc, km: 2 * (rules.dist[q.zoneFrom]?.[q.zoneTo] || 0), majoration: q.majLabel });
  } catch { return json({ error: 'Tarif momentanément indisponible.' }, 503); }
}

// Retour de SumUp : on lit le Sheet, puis SumUp si l'avis de paiement n'est pas encore arrivé.
async function etat(env, id) {
  if (!/^[0-9a-f]{12}$/.test(id)) return json({ etat: 'inconnu' }, 400);
  try {
    const k = await findCourse(env, id); if (!k) return json({ etat: 'inconnu' }, 404);
    if (SUIVI.includes(k.statut)) return json({ etat: 'paye', quand: k.creneau });
    const ref = k.ref.replace(/^SumUp /, '').replace(/[^a-zA-Z0-9-]/g, '');
    const r = await fetch('https://api.sumup.com/v0.1/checkouts/' + ref, { headers: { Authorization: 'Bearer ' + env.SUMUP_API_KEY } }), c = await r.json().catch(() => ({}));
    return json({ etat: r.ok && c.status === 'PAID' ? 'paye' : 'attente', quand: k.creneau });
  } catch { return json({ etat: 'attente' }, 503); }
}

const texte = (v, n) => String(v || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
const PANNE = 'Rien n’a été enregistré. Réessayez, ou écrivez à jeveuxuncoursier@gmail.com.';
const TROP = 'Trop de demandes depuis cette connexion. Écrivez à jeveuxuncoursier@gmail.com.';
export async function onRequestPost({ request, env }) {
  if (!branche(env)) return json({ error: PANNE }, 503);
  let b; try { b = await request.json(); } catch { b = null; }
  if (!b || typeof b !== 'object') return json({ error: 'Requête invalide.' }, 400);
  const venu = MAILS[b.mail] || 'Autre';
  if (b.action === 'visite') {
    try { if (await sousLimite(env, request, 'clic', MAX.visite)) await ajouter(env, CLICS, [stamp(), 'Page ouverte', venu]); } catch { /* un compteur ne bloque jamais la page */ }
    return json({ ok: true });
  }
  if (!['message', 'prevenir', 'reserver'].includes(b.action)) return json({ error: 'Requête invalide.' }, 400);
  if (b.website) return json({ ok: true }); // champ piège invisible : robot
  const societe = texte(b.societe, 80), nom = texte(b.nom, 80), mel = texte(b.mel, 120);
  if (!societe) return json({ error: 'Il manque le nom de votre société.' }, 400);
  if (contactKind(mel) !== 'email') return json({ error: 'Cet e-mail ne semble pas complet.' }, 400);
  try { return b.action === 'reserver' ? await reserver({ request, env, b, venu, societe, nom, mel }) : await message({ request, env, b, venu, societe, nom, mel }); }
  catch { return json({ error: PANNE }, 503); }
}

async function message({ request, env, b, venu, societe, nom, mel }) {
  const mot = texte(b.texte, 1500); if (mot.length < 5) return json({ error: 'Dites-nous en une phrase ce qu’il vous faut.' }, 400);
  if (!await sousLimite(env, request, 'message', MAX.message)) return json({ error: TROP }, 429);
  const type = b.action === 'prevenir' ? 'À prévenir à l’ouverture' : 'Demande écrite';
  await ajouter(env, MESSAGES, [stamp(), 'À traiter', type, societe, nom, mel, mot, venu]);
  await prevenirEquipe(env, 'Transporteur, ' + type.toLowerCase() + ' : ' + societe, [nom, mel, mot, 'Venu de : ' + venu].filter(Boolean).join('\n'));
  return json({ ok: true });
}

async function reserver({ request, env, b, venu, societe, nom, mel }) {
  if (!ouvert(env)) return json({ error: 'La réservation n’est pas encore ouverte.' }, 409);
  const course = b.formule === 'course', urgent = b.quand === 'heure', now = new Date();
  if (!Object.hasOwn(DUREE, b.formule) || (urgent && !course) || !['scooter', 'voiture'].includes(b.veh)) return json({ error: 'Réservation incomplète.' }, 400);
  const a1 = texte(b.a1, 160), a2 = texte(b.a2, 160), fact = texte(b.fact, 200), tel = texte(b.tel, 25);
  if (!nom || a1.length < 6 || (course && a2.length < 6) || fact.length < 6) return json({ error: 'Il manque votre nom ou une adresse.' }, 400);
  if (!['mobile', 'fixe'].includes(contactKind(tel))) return json({ error: 'Ce numéro ne semble pas complet.' }, 400);
  let jour = null, heure = null;
  if (urgent) { if (!urgentPossible(now)) return json({ error: 'Le départ dans l’heure n’est plus possible aujourd’hui. Choisissez un autre créneau.' }, 409); }
  else {
    jour = creneaux(now).find(j => j.date === b.jour); heure = Number(b.heure);
    if (!jour?.libres.includes(heure) || heure + DUREE[b.formule] > FERMETURE) return json({ error: 'Ce créneau n’est plus possible. Choisissez-en un autre.' }, 409);
  }
  const rules = await loadRules(env);
  for (const contact of [tel, mel]) { const s = screen(rules, { contact, societe }); if (!s.ok) return json({ error: 'Pour cette réservation, écrivez-nous à jeveuxuncoursier@gmail.com.' }, 403); }
  let ht, zones = ['', ''], veh = b.veh;
  if (course) {
    const q = await tarif(env, rules, b, urgent ? { quand: 'now' } : { quand: 'later', date: jour.date, heure: hh(heure) });
    if (!q || q.horsZone) return json({ error: 'Ce trajet se fait sur demande. Écrivez-nous.' }, 400);
    ht = q.ht; zones = [q.zoneFrom, q.zoneTo]; veh = q.vehicule;
  } else ht = FORFAIT[b.formule][veh];
  const ttc = Math.round(ht * (1 + TVA) * 100) / 100;
  if (ttc !== b.ttc) return json({ error: 'Le prix vient de changer : ' + ttc.toLocaleString('fr-FR') + ' € TTC. Vérifiez et validez à nouveau.', ht, ttc }, 409);
  if (!await sousLimite(env, request, 'reserver', MAX.reserver)) return json({ error: TROP }, 429);

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12), origin = new URL(request.url).origin;
  const quand = urgent ? 'dans l’heure' : jour.long + ' à ' + heure + ' h';
  const type = (course ? QUOI[b.quoi] : b.formule === 'demi' ? 'chauffeur, demi-journée 4 h' : 'chauffeur, journée 7 h') + ' · ' + veh;
  const r = await fetch('https://api.sumup.com/v0.1/checkouts', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.SUMUP_API_KEY },
    body: JSON.stringify({ checkout_reference: 'AZUR-' + id + '-' + crypto.randomUUID().slice(0, 6), amount: ttc, currency: 'EUR', merchant_code: env.SUMUP_MERCHANT_CODE, description: ('Azur Express · ' + type + ' · ' + quand).slice(0, 120), redirect_url: origin + '/transporteurs?commande=' + id, return_url: origin + '/api/paiement-webhook', hosted_checkout: { enabled: true } })
  });
  const s = await r.json().catch(() => ({}));
  if (!r.ok || !s.hosted_checkout_url) return json({ error: 'Le paiement n’a pas pu être créé. Réessayez dans un instant.' }, 502);
  // Mêmes colonnes que l'accueil : la course payée apparaît dans « Courses en cours » de /cotation. Sans ligne écrite, pas de lien de paiement.
  await ajouter(env, 'Demandes', [stamp(), 'Paiement lancé', '', societe + ' · ' + nom + ' · ' + fact, tel, mel, 'Transporteur', ...zones, type, quand, 'Non', ttc, a1 + (course ? ', ' + b.dep : ''), course ? a2 + ', ' + b.arr : '', urgent ? parisJour(now) : jour.date, urgent ? '' : hh(heure), '', '', 'Venu de : ' + venu, '', 'SumUp ' + s.id, id, 'email']);
  return json({ url: s.hosted_checkout_url });
}
