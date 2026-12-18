// Vérifie que la requête vient bien de la gérante, connectée par Cloudflare Access (jeton signé par Cloudflare).
const b64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0));
let certs = null, certsAt = 0;
export async function accessUser(request, env) {
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!jwt || !env.ACCESS_TEAM || !env.ACCESS_AUD) return null;
  const [h, p, s] = jwt.split('.'); if (!s) return null;
  try {
    const head = JSON.parse(new TextDecoder().decode(b64(h))), pay = JSON.parse(new TextDecoder().decode(b64(p)));
    if (Date.now() - certsAt > 3600e3) { certs = (await (await fetch(`https://${env.ACCESS_TEAM}.cloudflareaccess.com/cdn-cgi/access/certs`)).json()).keys; certsAt = Date.now(); }
    const jwk = certs.find(k => k.kid === head.kid); if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(s), new TextEncoder().encode(h + '.' + p))) return null;
    const aud = [].concat(pay.aud); if (!aud.includes(env.ACCESS_AUD) || pay.exp * 1000 < Date.now()) return null;
    const allowed = String(env.ADMIN_EMAIL || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
    if (allowed.length && !allowed.includes(String(pay.email || '').toLowerCase())) return null;
    return pay.email || 'ok';
  } catch { return null; }
}
