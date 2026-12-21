// /api/cote-courses : courses payées pour la calculette interne (chemin couvert par l'application Access « /api/cote* »).
// GET : liste des courses en cours. POST { id, statut, email?: { subject, body } } : passe la course à l'étape suivante,
// et envoie l'e-mail au client si son canal est l'e-mail et que Gmail est branché.
import { json } from '../../lib/core.js';
import { accessUser } from '../../lib/access.js';
import { readCourses, setStatut, gmailReady, gmailSend, SUIVI, EN_COURS } from '../../lib/courses.js';

export async function onRequestGet({ request, env }) {
  if (!await accessUser(request, env)) return json({ error: 'Accès réservé.' }, 401);
  if (!env.SHEET_ID) return json({ courses: [], gmail: false });
  try {
    const all = await readCourses(env);
    const courses = all.filter(c => EN_COURS.includes(c.statut)).map(({ empreinte, raison, ...c }) => c).reverse();
    return json({ courses, gmail: gmailReady(env) });
  } catch (e) { return json({ error: 'Sheet inaccessible.', detail: String(e && e.message || e).slice(0, 200) }, 503); }
}
export async function onRequestPost({ request, env }) {
  if (!await accessUser(request, env)) return json({ error: 'Accès réservé.' }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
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
