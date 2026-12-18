// El Timonel · Edge Function "version-app": GitHub Actions avisa que compiló una versión nueva de una app.
// No usa claves guardadas: el workflow manda su token OIDC de GitHub (cabecera x-github-token) y aquí se comprueba
// la firma con las llaves públicas de GitHub, que venga del repositorio y la rama main permitidos y que no esté vencido.
// El número de compilación sale del mismo token (run_number), no se puede inventar. Luego llama app_version_poner
// (supabase/versiones.sql) con la clave secreta del servidor. Se publica con verify_jwt = false (el token es de GitHub).
export const EMISOR = 'https://token.actions.githubusercontent.com';
export const AUDIENCIA = 'eltimonel-version';
export const REPOS = { 'cristobalncnc123-cmyk/inventario': 'inventario' };
// ?subir=1 (antes de anotar la versión): entrega una URL firmada (2 h) para que el workflow suba el APK a la carpeta privada
// "apps" de Storage (supabase/versiones.sql). Desde ahí lo baja la app con "Actualizar ahora" (solo con licencia de Inventario).
export const CARPETA = 'apps';
export const APK = { inventario: 'inventario/ElTimonel-Inventario.apk' };

const responder = (status, datos) => new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });
const b64u = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - s.length % 4) % 4); return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const json64 = s => JSON.parse(new TextDecoder().decode(b64u(s)));

let llaves = null, llavesT = 0;
async function jwks(f, ahora, forzar) {
  if (!llaves || forzar || ahora - llavesT > 3600e3) {
    const r = await f(EMISOR + '/.well-known/jwks');
    if (!r.ok) throw new Error('No se pudieron leer las llaves de GitHub');
    llaves = (await r.json()).keys || []; llavesT = ahora;
  }
  return llaves;
}

// Devuelve los datos del token si es válido; si no, lanza un Error con el motivo.
export async function verificarToken(token, f, sutil, ahora = Date.now()) {
  const partes = String(token || '').split('.');
  if (partes.length !== 3) throw new Error('Token mal formado');
  let cab, datos;
  try { cab = json64(partes[0]); datos = json64(partes[1]); } catch (_) { throw new Error('Token mal formado'); }
  if (cab.alg !== 'RS256') throw new Error('Algoritmo no permitido');
  let jwk = (await jwks(f, ahora)).find(k => k.kid === cab.kid);
  if (!jwk) jwk = (await jwks(f, ahora, true)).find(k => k.kid === cab.kid);   // GitHub cambió sus llaves
  if (!jwk) throw new Error('Llave desconocida');
  const llave = await sutil.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const bien = await sutil.verify('RSASSA-PKCS1-v1_5', llave, b64u(partes[2]), new TextEncoder().encode(partes[0] + '.' + partes[1]));
  if (!bien) throw new Error('Firma inválida');
  const seg = Math.floor(ahora / 1000);
  if (datos.iss !== EMISOR) throw new Error('No viene de GitHub Actions');
  if (!(Array.isArray(datos.aud) ? datos.aud.includes(AUDIENCIA) : datos.aud === AUDIENCIA)) throw new Error('Audiencia incorrecta');
  if (!(Number(datos.exp) > seg)) throw new Error('Token vencido');
  if (datos.nbf && Number(datos.nbf) > seg + 60) throw new Error('Token aún no válido');
  if (!REPOS[datos.repository]) throw new Error('Repositorio no permitido');
  if (datos.ref !== 'refs/heads/main') throw new Error('Solo la rama main');
  const n = Number(datos.run_number);
  if (!Number.isInteger(n) || n <= 0) throw new Error('Sin número de compilación');
  return { app: REPOS[datos.repository], compilacion: n };
}

function claveSecreta(env) {
  let k = '';
  try { k = JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default || ''; } catch (_) { /* nada */ }
  k = k || env.SUPABASE_SERVICE_ROLE_KEY || '';
  return k.startsWith('sb_') ? { apikey: k } : { apikey: k, Authorization: 'Bearer ' + k };
}

export async function manejar(req, env, f = fetch, sutil = crypto.subtle, ahora = Date.now()) {
  if (req.method !== 'POST') return responder(405, { error: 'Usa POST' });
  let v;
  try { v = await verificarToken(req.headers.get('x-github-token'), f, sutil, ahora); }
  catch (e) { return responder(401, { error: e.message }); }
  if (new URL(req.url).searchParams.get('subir') === '1') {
    const s = await f(env.SUPABASE_URL + '/storage/v1/object/upload/sign/' + CARPETA + '/' + APK[v.app], {
      method: 'POST', headers: { ...claveSecreta(env), 'x-upsert': 'true', 'Content-Type': 'application/json' }, body: '{}'
    });
    if (!s.ok) return responder(500, { error: 'Storage no entregó la URL para subir: ' + (await s.text()) });
    const d = await s.json();
    if (!d || typeof d.url !== 'string' || !d.url.includes('token=')) return responder(500, { error: 'Storage no entregó la URL para subir' });
    return responder(200, { app: v.app, compilacion: v.compilacion, subir: env.SUPABASE_URL + '/storage/v1' + d.url });
  }
  const r = await f(env.SUPABASE_URL + '/rest/v1/rpc/app_version_poner', {
    method: 'POST', headers: { ...claveSecreta(env), 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_app: v.app, p_compilacion: v.compilacion })
  });
  if (!r.ok) return responder(500, { error: 'La base no anotó la versión: ' + (await r.text()) });
  return responder(200, { app: v.app, compilacion: await r.json() });
}
