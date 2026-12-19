// /api/cote-mail : dépose le devis en brouillon dans la boîte Gmail de l'entreprise (calculette interne).
// GET : indique si Gmail est branché. POST { to, subject, body } : crée le brouillon.
// Variables Cloudflare : GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN (portée gmail.compose), GMAIL_FROM facultatif.
// Chemin couvert par l'application Access « /api/cote* ».
import { json } from '../../lib/core.js';
import { accessUser } from '../../lib/access.js';
const ready = env => !!(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN);
const b64 = s => { const u = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(bin); };
const hdr = s => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + b64(s) + '?=';
export async function onRequestGet({ request, env }) {
  if (!await accessUser(request, env)) return json({ error: 'Accès réservé.' }, 401);
  return json({ ready: ready(env) });
}
export async function onRequestPost({ request, env }) {
  if (!await accessUser(request, env)) return json({ error: 'Accès réservé.' }, 401);
  if (!ready(env)) return json({ error: 'Gmail n’est pas encore branché.' }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: 'Requête invalide.' }, 400); }
  const to = String(b.to || '').trim(), subject = String(b.subject || '').replace(/[\r\n]+/g, ' ').slice(0, 200), body = String(b.body || '').slice(0, 5000);
  if (to && !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(to)) return json({ error: 'Adresse e-mail du client invalide.' }, 400);
  const t = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, refresh_token: env.GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token' }) });
  const tj = await t.json().catch(() => ({}));
  if (!tj.access_token) return json({ error: 'Autorisation Gmail refusée (' + (tj.error || t.status) + '). Il faut refaire l’autorisation.' }, 502);
  const from = env.GMAIL_FROM || 'jeveuxuncoursier@gmail.com';
  const head = ['From: ' + hdr('Azur Express Delivery') + ' <' + from + '>', ...(to ? ['To: ' + to] : []), 'Subject: ' + hdr(subject), 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64'];
  const mime = head.join('\r\n') + '\r\n\r\n' + b64(body.replace(/\r?\n/g, '\r\n')).replace(/.{76}/g, '$&\r\n');
  const raw = b64(mime).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tj.access_token }, body: JSON.stringify({ message: { raw } }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) return json({ error: 'Gmail a refusé : ' + ((j.error && j.error.message) || r.status) }, 502);
  return json({ ok: true, id: j.id, url: 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(from) + '#drafts' });
}
