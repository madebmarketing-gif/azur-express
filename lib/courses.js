// Suivi des courses payées : lecture de l'onglet « Demandes », alerte Telegram, envoi d'e-mail Gmail.
// Colonnes ajoutées après W : X = canal choisi par le client (sms, whatsapp, email), Y = historique du suivi.
// Variables Cloudflare : TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (alerte), GMAIL_* (envoi des e-mails, voir cote-mail.js).
import { sheets, stamp } from './core.js';

export const CANAUX = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'E-mail' };
// Statuts d'une course payée, dans l'ordre. « Terminée » et « Avis relancé » sortent de la liste des courses en cours.
export const SUIVI = ['Payée', 'Confirmée', 'En route', 'Récupérée', 'Livrée', 'Avis relancé', 'Terminée'];
export const EN_COURS = ['Payée', 'Confirmée', 'En route', 'Récupérée', 'Livrée'];

const COLS = ['date', 'statut', 'raison', 'nom', 'tel', 'email', 'client', 'zoneDep', 'zoneArr', 'type', 'creneau', 'retour', 'ttc', 'depart', 'arrivee', 'jour', 'heure', 'dest', 'telDest', 'consignes', 'empreinte', 'ref', 'id', 'canal', 'suivi'];
const toObj = (r, i) => ({ ...Object.fromEntries(COLS.map((k, j) => [k, String(r[j] ?? '')])), ligne: i + 1 });

export async function readCourses(env) {
  const j = await sheets(env, '/values/' + encodeURIComponent('Demandes!A:Y'));
  const rows = j.values || [];
  if (rows[0] && !rows[0][23]) { // titres des colonnes ajoutées, une seule fois
    try { await sheets(env, '/values/' + encodeURIComponent('Demandes!X1:Y1') + '?valueInputOption=RAW', { method: 'PUT', body: JSON.stringify({ values: [['Canal', 'Suivi']] }) }); } catch { /* sans gravité */ }
  }
  return rows.map(toObj).slice(1);
}
export async function findCourse(env, id) { return (await readCourses(env)).find(c => c.id === id) || null; }

export async function setStatut(env, c, statut) {
  const suivi = (c.suivi ? c.suivi + ' · ' : '') + statut + ' ' + stamp().slice(0, 16);
  await sheets(env, '/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: [{ range: 'Demandes!B' + c.ligne, values: [[statut]] }, { range: 'Demandes!Y' + c.ligne, values: [[suivi.slice(-1500)]] }] }) });
}

export async function telegram(env, text, url) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  const body = { chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true, ...(url ? { reply_markup: { inline_keyboard: [[{ text: 'Voir la course', url }]] } } : {}) };
  const r = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  return !!(r && r.ok);
}

// ---------- Gmail (portée gmail.compose : brouillons et envoi) ----------
export const gmailReady = env => !!(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN);
const b64 = s => { const u = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(bin); };
const hdr = s => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + b64(s) + '?=';
export async function gmailSend(env, to, subject, body) {
  const t = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, refresh_token: env.GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token' }) });
  const tj = await t.json().catch(() => ({}));
  if (!tj.access_token) throw new Error('Autorisation Gmail refusée (' + (tj.error || t.status) + ')');
  const from = env.GMAIL_FROM || 'jeveuxuncoursier@gmail.com';
  const head = ['From: ' + hdr('Azur Express Delivery') + ' <' + from + '>', 'To: ' + to, 'Subject: ' + hdr(String(subject).replace(/[\r\n]+/g, ' ')), 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64'];
  const mime = head.join('\r\n') + '\r\n\r\n' + b64(String(body).replace(/\r?\n/g, '\r\n')).replace(/.{76}/g, '$&\r\n');
  const raw = b64(mime).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tj.access_token }, body: JSON.stringify({ raw }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw new Error('Gmail a refusé : ' + ((j.error && j.error.message) || r.status));
  return j.id;
}
