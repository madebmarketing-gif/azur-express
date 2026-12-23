// Cœur du calcul de prix et des protections, partagé par les fonctions Cloudflare.
// La grille et les règles viennent du Google Sheet « Tarifs et règles » (lu côté serveur, jamais envoyé au navigateur).
//
// Variables d'environnement (Cloudflare Pages → Paramètres → Variables et secrets) :
//   SHEET_ID            identifiant du Google Sheet
//   GOOGLE_SA_EMAIL     e-mail du compte de service Google qui a accès au Sheet
//   GOOGLE_SA_KEY       clé privée (PEM) de ce compte de service
//   STRIPE_SECRET_KEY   clé secrète Stripe (sk_test_… puis sk_live_…)
//   STRIPE_WEBHOOK_SECRET  secret de signature du webhook Stripe (whsec_…)
//   TOKEN_SECRET        texte aléatoire long, sert à signer les devis
//   GOOGLE_MAPS_KEY     (facultatif) clé Google pour la distance réelle par la route
// Liaison KV facultative : ANTISCAN (compteurs anti-scan). Sans elle, compteurs en mémoire (moins fiables).

const enc = new TextEncoder();
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlStr = s => b64url(enc.encode(s));
export const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9@.]+/g, ' ').trim();
export const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// ---------- Google Sheets (compte de service) ----------
let gTok = null;
async function googleToken(env) {
  if (gTok && gTok.exp > Date.now() + 60e3) return gTok.v;
  const now = Math.floor(Date.now() / 1000);
  const head = b64urlStr(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64urlStr(JSON.stringify({ iss: env.GOOGLE_SA_EMAIL, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  let raw = String(env.GOOGLE_SA_KEY || '');
  try { const o = JSON.parse(raw); if (o && o.private_key) raw = o.private_key; } catch { /* pas un JSON complet */ }
  raw = raw.replace(/\\n/g, '\n');
  const m = raw.match(/-----BEGIN PRIVATE KEY-----([\s\S]*?)-----END PRIVATE KEY-----/);
  if (!m) throw new Error('Clé Google mal collée : il manque -----BEGIN PRIVATE KEY----- ou -----END PRIVATE KEY----- (' + raw.length + ' caractères reçus)');
  const pem = m[1].replace(/[^A-Za-z0-9+/=]/g, '');
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(head + '.' + body));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + body + '.' + b64url(sig) }) });
  const j = await r.json();
  if (!j.access_token) throw new Error('Accès Google refusé : ' + (j.error_description || j.error || r.status));
  gTok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return gTok.v;
}
export async function sheets(env, path, opts = {}) {
  const t = await googleToken(env);
  const r = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + env.SHEET_ID + path, { ...opts, headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (!r.ok) throw new Error('Google Sheets ' + r.status + ' : ' + (await r.text()).slice(0, 160));
  return r.json();
}

// ---------- Lecture des règles (copie gardée 5 minutes) ----------
const RANGES = ["'Paramètres'!A1:D45", 'Zones!A2:B20', 'Distances!A1:Z30', "'Prix scooter'!A1:Z30", "'Prix voiture'!A1:Z30", "'Liste noire'!A2:B500", "'Liste blanche'!A2:B500", 'Concurrents!A2:B500'];
let cache = null;
export async function loadRules(env) {
  if (cache && cache.exp > Date.now()) return cache.v;
  const q = RANGES.map(r => 'ranges=' + encodeURIComponent(r)).join('&');
  const j = await sheets(env, '/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&' + q);
  const v = parseRules(j.valueRanges.map(x => x.values || []));
  cache = { v, exp: Date.now() + 5 * 60e3 };
  return v;
}
export function parseRules([P, Z, Dist, PS, PV, LN, LB, CC]) {
  const p = {}; P.forEach(r => { if (r[0]) p[String(r[0]).trim()] = r.slice(1); });
  const num = (k, i = 0, d = 0) => { const x = p[k]?.[i]; return typeof x === 'number' ? x : d; };
  const matrix = M => { const cols = M[0].slice(1); const o = {}; M.slice(1).filter(r => r[0]).forEach(r => { o[r[0]] = {}; cols.forEach((c, i) => o[r[0]][c] = r[i + 1]); }); return o; };
  const zones = Z.filter(r => r[0] && r[0] !== 'Autre…').map(r => ({ name: r[0], communes: String(r[1] || '').split(',').map(s => s.trim()).filter(Boolean) }));
  const list = L => L.filter(r => r[1] !== undefined && r[1] !== '').map(r => ({ type: norm(r[0]), value: norm(r[1]) }));
  return {
    perKm: { scooter: num('Prix par km (€ HT)', 0, 1.55), voiture: num('Prix par km (€ HT)', 1, 2.27) },
    maj: { now: num("Départ dans l'heure"), jour: num('Dans la journée, 8 h – 18 h'), hors: num('Avant 8 h ou après 18 h'), we: num('Week-end et jour férié') },
    remiseRetour: num('Remise sur la course retour', 0, 0.5),
    tva: num('TVA', 0, 0.2),
    anti: {
      maxId: num('Trajets différents maximum par e-mail ou téléphone', 0, 3), daysId: num('… sur une période de (jours)', 0, 7),
      maxIp: num('Trajets différents maximum par connexion internet', 0, 6), hoursIp: num('… sur une période de (heures)', 0, 24),
      sweep: num('Balayage : arrivées différentes depuis un même départ', 0, 3), sweepMin: num('… sur une période de (minutes)', 0, 60),
      minGap: num('Délai minimum entre deux trajets différents (secondes)', 0, 20), noStep2: num("Prix consultés sans passer à l'étape 2 (maximum)", 0, 2),
      blockH: num('Durée du blocage (heures)', 0, 24)
    },
    tolKm: num('Tolérance avant supplément (km)', 0, 5),
    opt: { photo: num('Photo de la remise', 0, 0), signature: num('Signature du destinataire', 0, 0) },
    zones, dist: matrix(Dist), prix: { scooter: matrix(PS), voiture: matrix(PV) },
    noire: list(LN), blanche: list(LB),
    concurrents: CC.filter(r => r[0]).map(r => ({ nom: norm(r[0]), domaine: /\./.test(String(r[1])) ? norm(r[1]) : '' }))
  };
}

// ---------- Zones ----------
// Une commune peut être suivie d'un code postal (« Nice 06200 ») pour départager les zones d'une même ville.
export function findZone(rules, place) {
  const city = norm(place.city), cp = String(place.postcode || '');
  let best = null;
  for (const z of rules.zones) for (const c of z.communes) {
    const m = norm(c).match(/^(.*?)(?: (\d{5}))?$/); const name = m[1], code = m[2];
    if (name === city && (!code || code === cp)) { const score = code ? 2 : 1; if (!best || score > best.score) best = { zone: z.name, score }; }
  }
  return best?.zone || null;
}

// ---------- Créneaux ----------
function paris(d) {
  const f = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(d);
  const g = t => f.find(x => x.type === t)?.value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, h: +g('hour') % 24, m: +g('minute') };
}
function easter(y) { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1; return Date.UTC(y, mo - 1, da); }
export function isHoliday(iso) {
  const [y, mo, d] = iso.split('-').map(Number);
  if (['01-01', '05-01', '05-08', '07-14', '08-15', '11-01', '11-11', '12-25'].includes(iso.slice(5))) return true;
  const e = easter(y), t = Date.UTC(y, mo - 1, d), day = 864e5;
  return [e + day, e + 39 * day, e + 50 * day].includes(t);
}
const weekend = iso => { const w = new Date(iso + 'T12:00:00Z').getUTCDay(); return w === 0 || w === 6; };
export function majInfo(rules, quand, date, heure, now = new Date()) {
  const n = paris(now); let d = n.date, h = n.h; const m = [];
  if (quand === 'now') m.push([rules.maj.now, 'Urgent, dans l\u2019heure']);
  if (quand === 'later') { d = date; h = +String(heure).slice(0, 2); }
  if (quand === 'today') h = Math.max(h, 8);
  if (weekend(d) || isHoliday(d)) m.push([rules.maj.we, 'Week-end et jour férié']);
  else if (h < 8 || h >= 18) m.push([rules.maj.hors, 'Avant 8 h ou après 18 h']);
  else m.push([rules.maj.jour, '']);
  // Urgent : la majoration urgence se cumule avec celle du créneau (week-end, férié, avant 8 h / après 18 h). Décision du 19/12/2026.
  const rate = Math.round((m.reduce((r, x) => r * (1 + (x[0] || 0)), 1) - 1) * 1e4) / 1e4;
  return { rate, label: m.filter(x => x[0] > 0).map(x => x[1]).filter(Boolean).join(' + ') };
}
// Minutes entre maintenant (heure de Paris) et l'heure choisie ; un autre jour à venir compte comme lointain.
export function minutesAvant(date, heure, now = new Date()) { const n = paris(now), [h, m] = String(heure).split(':').map(Number); return date < n.date ? -1 : date > n.date ? Infinity : h * 60 + m - n.h * 60 - n.m; }
// Arrêts ajoutés, en clair pour le journal, l'alerte et la calculette interne.
export const arretsTxt = (xf = [], xt = []) => [...xf.map((p, i) => (i ? '2e arrêt' : 'Arrêt') + ' après le départ : ' + p.label), ...xt.map((p, i) => (i ? '2e arrêt' : 'Arrêt') + ' après l’arrivée : ' + p.label)].join(' · ');
export const majoration = (...a) => majInfo(...a).rate;

// ---------- Distance réelle ----------
const hav = (a, b) => { const R = 6371, r = x => x * Math.PI / 180, dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng); const s = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };
export async function roadKm(env, a, b) {
  if (env.GOOGLE_MAPS_KEY) {
    try {
      const r = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_MAPS_KEY, 'X-Goog-FieldMask': 'routes.distanceMeters' }, body: JSON.stringify({ origin: { location: { latLng: { latitude: a.lat, longitude: a.lng } } }, destination: { location: { latLng: { latitude: b.lat, longitude: b.lng } } }, travelMode: 'DRIVE' }) });
      const j = await r.json(); const m = j.routes?.[0]?.distanceMeters; if (m) return m / 1000;
    } catch { /* repli ci-dessous */ }
  }
  return hav(a, b) * 1.5; // estimation sans service d’itinéraire (relief et côte : la route fait environ 1,5 fois la ligne droite)
}

// ---------- Prix ----------
export async function quote(env, rules, b) {
  const vehicule = b.type === 'volumineux' || b.vehicule === 'voiture' ? 'voiture' : 'scooter';
  const zA = findZone(rules, b.from), zB = findZone(rules, b.to);
  if (!zA || !zB) return { horsZone: true, zoneFrom: zA, zoneTo: zB };
  const base = rules.prix[vehicule][zA]?.[zB];
  if (typeof base !== 'number') return { horsZone: true, zoneFrom: zA, zoneTo: zB };
  const median = rules.dist[zA]?.[zB] || 0;
  let extraKm = 0;
  if (b.from.lat && b.to.lat) { const real = await roadKm(env, b.from, b.to); if (real > median + rules.tolKm) extraKm = Math.round(real - median); }
  const supp = Math.round(extraKm * rules.perKm[vehicule]);
  // Adresses ajoutées (calculette interne) : même zone que le départ (ou l'arrivée) = moitié du prix intra-zone ; autre zone = prix de la grille de zone à zone.
  let stops = 0;
  for (const [list, zRef, collecte] of [[b.extraFrom || [], zA, true], [b.extraTo || [], zB, false]]) for (const p of list) {
    const z = findZone(rules, p); if (!z) return { horsZone: true, zoneFrom: zA, zoneTo: zB };
    const full = z === zRef ? rules.prix[vehicule][zRef]?.[zRef] : collecte ? rules.prix[vehicule][z]?.[zRef] : rules.prix[vehicule][zRef]?.[z];
    if (typeof full !== 'number') return { horsZone: true, zoneFrom: zA, zoneTo: zB };
    stops += z === zRef ? Math.round(full / 2) : full;
  }
  const mi = majInfo(rules, b.quand, b.date, b.heure), maj = mi.rate;
  const aller = Math.round((base + supp + stops) * (1 + maj));
  const majAmt = aller - base - supp - stops;
  const remise = b.retour ? Math.round(aller * rules.remiseRetour) : 0;
  const retourAmt = b.retour ? aller - remise : 0;
  const ht = aller + retourAmt;
  const ttc = Math.round(ht * (1 + rules.tva) * 100) / 100;
  return { optPhoto: rules.opt?.photo || 0, optSign: rules.opt?.signature || 0, zoneFrom: zA, zoneTo: zB, vehicule, base, stops, maj, majLabel: mi.label, majAmt, extraKm, supp, aller, remise, retourAmt, ht, tvaRate: rules.tva, tva: Math.round((ttc - ht) * 100) / 100, ttc };
}

// ---------- Contrôles des coordonnées ----------
export function contactKind(s) {
  const t = String(s || '').trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t)) return 'email';
  const d = t.replace(/[^\d+]/g, '').replace(/^\+33/, '0').replace(/^0033/, '0');
  if (/^0[67]\d{8}$/.test(d) || /^\+(?!33)\d{8,15}$/.test(d)) return 'mobile';
  if (/^0[1-59]\d{8}$/.test(d)) return 'fixe';
  return null;
}
const inList = (L, type, v) => L.some(x => (!type || x.type.startsWith(type)) && x.value && v.includes(x.value));
export function screen(rules, { contact = '', societe = '' }) {
  const c = norm(contact), dom = c.includes('@') ? c.split('@')[1] : '', soc = norm(societe), digits = String(contact).replace(/\D/g, '');
  const white = (dom && inList(rules.blanche, 'domaine', dom)) || inList(rules.blanche, '', c) || (digits && inList(rules.blanche, 'telephone', digits)) || (soc && inList(rules.blanche, 'societe', soc));
  if (white) return { ok: true, white: true };
  if (dom && (inList(rules.noire, 'domaine', dom) || rules.concurrents.some(x => x.domaine && dom === x.domaine))) return { ok: false, why: dom && rules.concurrents.some(x => x.domaine === dom) ? 'Concurrent (domaine)' : 'E-mail bloqué' };
  if (inList(rules.noire, 'e mail', c) || (digits && rules.noire.some(x => x.type.startsWith('telephone') && x.value === digits))) return { ok: false, why: 'Liste noire' };
  if (soc && (inList(rules.noire, 'societe', soc) || rules.concurrents.some(x => x.nom && (soc.includes(x.nom) || x.nom.includes(soc)) && soc.length > 3))) return { ok: false, why: 'Concurrent (société)' };
  return { ok: true };
}

// ---------- Anti-scan ----------
const mem = new Map();
const kv = env => env.ANTISCAN || { get: async k => mem.get(k) ?? null, put: async (k, v) => { mem.set(k, v); }, delete: async k => { mem.delete(k); } };
export async function sha(s) { return b64url(await crypto.subtle.digest('SHA-256', enc.encode('azur:' + s))).slice(0, 22); }
export async function antiscan(env, rules, { idKey, ipKey, pair, from }, white) {
  if (white) return { ok: true };
  const K = kv(env), now = Date.now(), A = rules.anti;
  for (const k of [idKey, ipKey]) { const blk = await K.get('block:' + k); if (blk) return { ok: false, why: blk }; }
  const read = async k => JSON.parse((await K.get('h:' + k)) || '[]');
  const idH = (await read(idKey)).filter(x => now - x.t < A.daysId * 864e5);
  const ipH = (await read(ipKey)).filter(x => now - x.t < A.hoursIp * 36e5);
  const fresh = !idH.some(x => x.p === pair);
  let why = null;
  if (fresh) {
    const pairs = new Set([...idH.map(x => x.p), pair]), ipPairs = new Set([...ipH.map(x => x.p), pair]);
    const sweep = new Set([...idH, ...ipH].filter(x => x.f === from && now - x.t < A.sweepMin * 6e4).map(x => x.p)); sweep.add(pair);
    const last = Math.max(0, ...idH.map(x => x.t), ...ipH.map(x => x.t));
    const noStep2 = new Set(idH.filter(x => !x.s2).map(x => x.p)).size;
    if (pairs.size > A.maxId) why = 'Trop de trajets (e-mail ou téléphone)';
    else if (ipPairs.size > A.maxIp) why = 'Trop de trajets (connexion)';
    else if (sweep.size >= A.sweep) why = 'Balayage';
    else if (last && now - last < A.minGap * 1000) why = 'Vitesse';
    else if (noStep2 >= A.noStep2 + 1) why = 'Prix consultés sans avancer';
  }
  if (why) { for (const k of [idKey, ipKey]) await K.put('block:' + k, why, { expirationTtl: Math.round(A.blockH * 3600) }); return { ok: false, why, first: true }; }
  const entry = { p: pair, f: from, t: now };
  await K.put('h:' + idKey, JSON.stringify([...idH, entry].slice(-30)), { expirationTtl: Math.round(A.daysId * 86400) });
  await K.put('h:' + ipKey, JSON.stringify([...ipH, entry].slice(-50)), { expirationTtl: Math.round(A.hoursIp * 3600) });
  return { ok: true };
}
// Prix affiché sans contact (accueil) : seule la connexion est suivie, avec le plafond du Sheet (trajets différents par connexion).
export async function antiscanIp(env, rules, { ipKey, pair, from }) {
  const K = kv(env), now = Date.now(), A = rules.anti;
  const blk = await K.get('block:' + ipKey); if (blk) return { ok: false, why: blk };
  const h = JSON.parse((await K.get('h:' + ipKey)) || '[]').filter(x => now - x.t < A.hoursIp * 36e5);
  if (h.some(x => x.p === pair)) return { ok: true, fresh: false };
  if (new Set([...h.map(x => x.p), pair]).size > A.maxIp) {
    const why = 'Trop de trajets (connexion)';
    await K.put('block:' + ipKey, why, { expirationTtl: Math.round(A.blockH * 3600) });
    return { ok: false, why, first: true };
  }
  await K.put('h:' + ipKey, JSON.stringify([...h, { p: pair, f: from, t: now }].slice(-50)), { expirationTtl: Math.round(A.hoursIp * 3600) });
  return { ok: true, fresh: true };
}
export async function markStep2(env, idKey) {
  const K = kv(env), h = JSON.parse((await K.get('h:' + idKey)) || '[]');
  if (h.length) { h[h.length - 1].s2 = true; await K.put('h:' + idKey, JSON.stringify(h), { expirationTtl: 7 * 86400 }); }
}
export async function resetId(env, idKey) { const K = kv(env); await K.delete('h:' + idKey); await K.delete('block:' + idKey); }

// ---------- Devis signé (le prix ne peut pas être modifié par le navigateur) ----------
async function hmac(env, s) { const k = await crypto.subtle.importKey('raw', enc.encode(env.TOKEN_SECRET || 'dev'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return b64url(await crypto.subtle.sign('HMAC', k, enc.encode(s))); }
export async function sign(env, payload) { const p = b64urlStr(JSON.stringify({ ...payload, exp: Date.now() + 30 * 60e3 })); return p + '.' + await hmac(env, p); }
export async function verify(env, token) {
  const [p, s] = String(token || '').split('.');
  if (!p || s !== await hmac(env, p)) return null;
  const o = JSON.parse(decodeURIComponent(escape(atob(p.replace(/-/g, '+').replace(/_/g, '/')))));
  return o.exp > Date.now() ? o : null;
}

// ---------- Journal « Demandes » ----------
// Colonnes A→W : date, statut, raison, nom, téléphone, e-mail, statut client, départ, arrivée, type, créneau, aller-retour,
// prix TTC, adresse enlèvement, adresse livraison, date course, heure, destinataire, tél. destinataire, précisions, empreinte, réf. Stripe, ID demande
export async function logRow(env, row) {
  if (!env.SHEET_ID) return;
  try { await sheets(env, '/values/' + encodeURIComponent('Demandes!A:W') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { method: 'POST', body: JSON.stringify({ values: [row] }) }); } catch { /* le journal ne doit jamais bloquer une commande */ }
}
export async function updateRow(env, id, cells) {
  if (!env.SHEET_ID) return;
  try {
    const j = await sheets(env, '/values/' + encodeURIComponent('Demandes!W:W'));
    const i = (j.values || []).findIndex(r => r[0] === id); if (i < 0) return;
    const data = Object.entries(cells).map(([col, v]) => ({ range: `Demandes!${col}${i + 1}`, values: [[v]] }));
    await sheets(env, '/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data }) });
  } catch { /* idem */ }
}
export const stamp = () => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'medium' }).format(new Date());
