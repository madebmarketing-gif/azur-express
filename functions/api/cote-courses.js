// /api/cote-courses : courses payées pour la calculette interne (chemin couvert par l'application Access « /api/cote* »).
// GET : liste des courses en cours. POST { id, statut, email?: { subject, body } } : passe la course à l'étape suivante,
// et envoie l'e-mail au client si son canal est l'e-mail et que Gmail est branché.
import { json, sheets, stamp } from '../../lib/core.js';
import { accessUser } from '../../lib/access.js';
import { readCourses, setStatut, gmailReady, gmailSend, SUIVI, EN_COURS } from '../../lib/courses.js';

export async function onRequestGet({ request, env }) {
  if (!await accessUser(request, env)) return json({ error: 'Accès réservé.' }, 401);
  if (!env.SHEET_ID) return json({ courses: [], gmail: false });
  try {
    const all = await readCourses(env);
    const courses = all.filter(c => EN_COURS.includes(c.statut)).map(({ empreinte, ...c }) => c).reverse();
    return json({ courses, gmail: gmailReady(env) });
  } catch (e) { return json({ error: 'Sheet inaccessible.', detail: String(e && e.message || e).slice(0, 200) }, 503); }
}
export async function onRequestPost({ request, env }) {
  if (!await accessUser(request, env)) return json({ error: 'Accès réservé.' }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
  if (b.action === 'tests') return seedTests(env);
  if (b.action === 'tests-off') return clearTests(env);
  if (!SUIVI.includes(b.statut)) return json({ error: 'Étape inconnue.' }, 400);
  let c; try { c = (await readCourses(env)).find(x => x.id === String(b.id || '')); } catch { return json({ error: 'Sheet inaccessible.' }, 503); }
  if (!c) return json({ error: 'Course introuvable.' }, 404);
  let sent = false, mailError = '';
  if (b.email && c.canal === 'email' && c.email && gmailReady(env)) {
    try { await gmailSend(env, c.email, String(b.email.subject || '').slice(0, 200), String(b.email.body || '').slice(0, 5000)); sent = true; } catch (e) { mailError = String(e.message || e).slice(0, 200); }
  }
  if (b.email && !sent && c.canal === 'email') return json({ error: mailError || 'Gmail n’est pas branché.', gmail: false }, 502);
  try { await setStatut(env, c, b.statut); } catch { return json({ error: 'Étape non enregistrée dans le Sheet.', sent }, 503); }
  return json({ ok: true, sent });
}

// ---------- Courses de test (bouton dans /cotation) : 10 lignes « COURSE TEST » dans l'onglet Demandes ----------
const TEL = '06 95 20 28 45', MAIL = 'jeveuxuncoursier@gmail.com';
const TESTS = [
  ['Payée', 'whatsapp', "Urgent, dans l'heure", 'Hôtel Martinez, 73 boulevard de la Croisette, Cannes', 'Hôtel de Paris, Monte-Carlo', 'Zone Cannes', 'Zone Monaco', 'Pli · scooter', 84, 'Remettre à la réception, au nom de M. Laurent'],
  ['Payée', 'sms', "Aujourd'hui 8 h – 18 h", 'Cabinet de radiologie, 10 boulevard Carnot, Cannes', 'Clinique Saint-George, 2 avenue de Rimiez, Nice', 'Zone Cannes', 'Zone Nice', 'Pli · scooter', 48, 'Pochette scellée, signature à la remise'],
  ['Payée', 'email', 'Le {J} 10 h – 12 h', 'Port Vauban, Antibes', 'Port Pierre Canto, Cannes', 'Zone Antibes', 'Zone Cannes', 'Colis · scooter', 42, 'Pièce détachée, remettre au capitaine'],
  ['Confirmée', 'whatsapp', "Aujourd'hui 8 h – 18 h", 'Palais des Festivals, Cannes', 'Gare de Nice-Ville', 'Zone Cannes', 'Zone Nice', 'Pli · scooter', 52, ''],
  ['Confirmée', 'sms', 'Le {J} 14 h – 16 h', 'Sophia Antipolis, Valbonne', 'Aéroport Nice Côte d’Azur', 'Zone Valbonne', 'Zone Nice', 'Volumineux · voiture', 96, 'Maquette fragile, 2 cartons'],
  ['En route', 'whatsapp', "Urgent, dans l'heure", 'Carlton, 58 boulevard de la Croisette, Cannes', 'Hôtel du Cap-Eden-Roc, Antibes', 'Zone Cannes', 'Zone Antibes', 'Pli · scooter', 39, 'Passeport oublié, en main propre'],
  ['En route', 'email', "Aujourd'hui 8 h – 18 h", 'Gare de Grasse', 'Avenue Notre-Dame de Vie, Mougins', 'Zone Grasse', 'Zone Mougins', 'Colis · scooter', 35, ''],
  ['Récupérée', 'sms', "Aujourd'hui 8 h – 18 h", 'Rue d’Antibes, Cannes', 'Tribunal judiciaire, Grasse', 'Zone Cannes', 'Zone Grasse', 'Pli · scooter', 45, 'Dépôt au greffe avant 16 h'],
  ['Livrée', 'whatsapp', "Aujourd'hui 8 h – 18 h", 'Majestic Barrière, 10 boulevard de la Croisette, Cannes', 'Port Hercule, Monaco', 'Zone Cannes', 'Zone Monaco', 'Colis · scooter', 88, 'Ne pas sonner avant 11 h'],
  ['Livrée', 'email', 'Le {J} 8 h – 10 h', 'Port de Saint-Tropez', 'Hôtel Byblos, Saint-Tropez', 'Zone Saint-Tropez', 'Zone Saint-Tropez', 'Pli · scooter', 30, '']
];
async function seedTests(env) {
  const j = new Date(Date.now() + 864e5).toISOString().slice(0, 10), now = stamp(), O = ['Payée', 'Confirmée', 'En route', 'Récupérée', 'Livrée'];
  const rows = TESTS.map((t, i) => { const cr = t[2].replace('{J}', j); return [now, t[0], 'TEST', 'COURSE TEST ' + (i + 1), TEL, MAIL, 'Test', t[5], t[6], t[7], cr, 'Non', t[8], t[3], t[4], /^Le /.test(cr) ? j : '', '', '', '', t[9], '', 'TEST', 'test' + crypto.randomUUID().slice(0, 6), t[1], O.slice(0, O.indexOf(t[0]) + 1).map(s => s + ' ' + now.slice(0, 16)).join(' · ')]; });
  try { await sheets(env, '/values/' + encodeURIComponent('Demandes!A:Y') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { method: 'POST', body: JSON.stringify({ values: rows }) }); }
  catch (e) { return json({ error: 'Sheet inaccessible.', detail: String(e.message || e).slice(0, 200) }, 503); }
  return json({ ok: true, n: rows.length });
}
async function clearTests(env) {
  let all; try { all = await readCourses(env); } catch { return json({ error: 'Sheet inaccessible.' }, 503); }
  const t = all.filter(c => c.raison === 'TEST' && EN_COURS.includes(c.statut));
  if (t.length) await sheets(env, '/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: t.map(c => ({ range: 'Demandes!B' + c.ligne, values: [['Terminée']] })) }) });
  return json({ ok: true, n: t.length });
}
