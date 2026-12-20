// El Timonel · Edge Function "demo-entrar" (pedido del usuario, 2026-12-20): el botón "Probar la demo" de la página de
// presentación abre la Caja o Guías con ?demo=1 y la app pide aquí una sesión de la cuenta del negocio marcado como
// demostración (negocios.demo, supabase/demo.sql). La contraseña de esa cuenta no está en ningún lado: es una huella
// HMAC de la clave secreta del servidor y del id de la cuenta. Si alguien la cambió desde la demo, se vuelve a poner
// (API de administración) y se entra igual. Se publica con verify_jwt = false (la usa cualquiera, sin cuenta).
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-client-info',
               'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const responder = (status, datos) => new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

export function claveSecreta(env) {
  let k = '';
  try { k = JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default || ''; } catch (_) { /* nada */ }
  return k || env.SUPABASE_SERVICE_ROLE_KEY || '';
}
const cabeceras = k => k.startsWith('sb_') ? { apikey: k } : { apikey: k, Authorization: 'Bearer ' + k };

export async function claveDemo(secreta, uid, sutil = crypto.subtle) {
  const llave = await sutil.importKey('raw', new TextEncoder().encode(secreta), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const f = new Uint8Array(await sutil.sign('HMAC', llave, new TextEncoder().encode('eltimonel-demo:' + uid)));
  return 'D' + [...f].map(b => b.toString(16).padStart(2, '0')).join('') + '!';
}

export async function manejar(req, env, f = fetch, sutil = crypto.subtle) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder(405, { error: 'Usa POST' });
  const k = claveSecreta(env), url = env.SUPABASE_URL;
  if (!k || !url) return responder(500, { error: 'Falta la configuración del servidor.' });
  const H = cabeceras(k);
  // La cuenta de la demostración, por una función de la base (la clave secreta no lee las tablas directo)
  const q = await f(url + '/rest/v1/rpc/demo_cuenta', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: '{}' });
  if (!q.ok) throw new Error('La base no respondió (' + q.status + ')');
  const cta = await q.json();
  const uid = cta && cta.uid, email = cta && cta.email;
  if (!uid || !email) return responder(404, { error: 'La demostración no está disponible por ahora.' });
  const password = await claveDemo(k, uid, sutil);
  const entrar = () => f(url + '/auth/v1/token?grant_type=password', {
    method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  let r = await entrar();
  if (r.status === 400 || r.status === 401) {          // primera vez, o alguien cambió la contraseña desde la demo
    const c = await f(url + '/auth/v1/admin/users/' + encodeURIComponent(uid), {
      method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ password, email_confirm: true, ban_duration: 'none' }) });
    if (!c.ok) return responder(500, { error: 'No se pudo preparar la demostración (' + c.status + ').' });
    r = await entrar();
  }
  if (!r.ok) return responder(500, { error: 'No se pudo entrar a la demostración (' + r.status + ').' });
  const d = await r.json();
  return responder(200, { access_token: d.access_token, refresh_token: d.refresh_token, expires_in: d.expires_in, user: { email } });
}
