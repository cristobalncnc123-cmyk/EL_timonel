// Pruebas de la Edge Function version-app (token OIDC de GitHub simulado, sin internet).
// Uso (desde la raíz): node tests/funciones/version.mjs
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { manejar, AUDIENCIA, EMISOR } = await import(pathToFileURL(path.join(RAIZ, 'supabase/functions/version-app/manejar.js')));
const sutil = webcrypto.subtle;
let bien = 0, mal = 0;
const ok = (c, n) => { if (c) { bien++; console.log('OK    ' + n); } else { mal++; console.log('FALLA ' + n); } };

const par = async () => sutil.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const gh = await par(), otra = await par();
const pub = { ...(await sutil.exportKey('jwk', gh.publicKey)), kid: 'k1', use: 'sig' };
const b64u = b => Buffer.from(b).toString('base64url');
const AHORA = Date.now(), seg = Math.floor(AHORA / 1000);
async function token(cambios = {}, opc = {}) {
  const cab = { alg: opc.alg || 'RS256', typ: 'JWT', kid: opc.kid || 'k1' };
  const datos = { iss: EMISOR, aud: AUDIENCIA, repository: 'cristobalncnc123-cmyk/inventario', ref: 'refs/heads/main', run_number: '57',
                  exp: seg + 300, nbf: seg - 10, ...cambios };
  const txt = b64u(JSON.stringify(cab)) + '.' + b64u(JSON.stringify(datos));
  const firma = await sutil.sign('RSASSA-PKCS1-v1_5', (opc.llave || gh).privateKey, new TextEncoder().encode(txt));
  return txt + '.' + b64u(new Uint8Array(firma));
}
const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SECRET_KEYS: '{"default":"sb_secret_S"}' };
function supa() {
  const S = { rpc: [], jwks: 0 };
  S.f = async (url, o = {}) => {
    if (url === EMISOR + '/.well-known/jwks') { S.jwks++; return new Response(JSON.stringify({ keys: [pub] })); }
    if (url === ENV.SUPABASE_URL + '/rest/v1/rpc/app_version_poner') {
      S.rpc.push({ h: o.headers, body: JSON.parse(o.body) });
      if (o.headers.apikey !== 'sb_secret_S') return new Response('sin clave', { status: 401 });
      return new Response(JSON.stringify(JSON.parse(o.body).p_compilacion));
    }
    if (url === ENV.SUPABASE_URL + '/storage/v1/object/upload/sign/apps/inventario/ElTimonel-Inventario.apk') {
      S.firma = (S.firma || []).concat([{ h: o.headers, metodo: o.method }]);
      if (o.headers.apikey !== 'sb_secret_S' || o.headers['x-upsert'] !== 'true') return new Response('sin permiso', { status: 403 });
      return new Response(JSON.stringify({ url: '/object/upload/sign/apps/inventario/ElTimonel-Inventario.apk?token=T1' }));
    }
    return new Response('no', { status: 404 });
  };
  return S;
}
const pedir = (tok, metodo = 'POST', q = '') => new Request('https://x.supabase.co/functions/v1/version-app' + q, { method: metodo, headers: tok ? { 'x-github-token': tok } : {} });
const llamar = async (S, req) => { const r = await manejar(req, ENV, S.f, sutil, AHORA); return { st: r.status, d: await r.json() }; };

let S = supa(), r = await llamar(S, pedir(await token()));
ok(r.st === 200 && r.d.app === 'inventario' && r.d.compilacion === 57, 'token válido de GitHub: anota inventario compilación 57');
ok(S.rpc.length === 1 && S.rpc[0].body.p_app === 'inventario' && S.rpc[0].body.p_compilacion === 57 && S.rpc[0].h.apikey === 'sb_secret_S',
   'llama app_version_poner con la clave secreta y el número del token');
const casos = [
  ['sin token', null, 'mal formado'],
  ['firmado con otra llave', await token({}, { llave: otra }), 'Firma inválida'],
  ['otro emisor', await token({ iss: 'https://otro.com' }), 'GitHub Actions'],
  ['otra audiencia', await token({ aud: 'sts.amazonaws.com' }), 'Audiencia'],
  ['vencido', await token({ exp: seg - 5 }), 'vencido'],
  ['otro repositorio', await token({ repository: 'alguien/otro' }), 'Repositorio no permitido'],
  ['otra rama', await token({ ref: 'refs/heads/prueba' }), 'rama main'],
  ['sin número', await token({ run_number: 'x' }), 'número de compilación'],
  ['otro algoritmo', await token({}, { alg: 'HS256' }), 'Algoritmo'],
  ['llave desconocida', await token({}, { kid: 'k9' }), 'Llave desconocida'],
];
for (const [n, t, msg] of casos) {
  S = supa(); r = await llamar(S, pedir(t));
  ok(r.st === 401 && String(r.d.error).includes(msg) && S.rpc.length === 0, 'rechaza: ' + n + ' (' + r.d.error + ')');
}
const tk = await token(); const partes = tk.split('.');
const cambiado = partes[0] + '.' + b64u(JSON.stringify({ ...JSON.parse(Buffer.from(partes[1], 'base64url')), run_number: '999' })) + '.' + partes[2];
S = supa(); r = await llamar(S, pedir(cambiado));
ok(r.st === 401 && S.rpc.length === 0, 'rechaza un token con el número cambiado a mano (la firma ya no calza)');
S = supa(); r = await llamar(S, pedir(await token(), 'GET'));
ok(r.st === 405, 'solo acepta POST');
r = await llamar(S, pedir(await token({ aud: [AUDIENCIA, 'otra'] })));
ok(r.st === 200, 'acepta la audiencia dentro de una lista');

// Subir el APK (?subir=1): URL firmada de Storage, sin anotar la versión todavía
S = supa(); r = await llamar(S, pedir(await token(), 'POST', '?subir=1'));
ok(r.st === 200 && r.d.subir === 'https://x.supabase.co/storage/v1/object/upload/sign/apps/inventario/ElTimonel-Inventario.apk?token=T1' && r.d.compilacion === 57,
   'subir: entrega la URL firmada de Storage para el APK del Inventario');
ok(S.firma.length === 1 && S.firma[0].metodo === 'POST' && S.firma[0].h.apikey === 'sb_secret_S' && S.rpc.length === 0,
   'subir: la pide con la clave secreta (reemplazando el anterior) y todavía no anota la versión');
S = supa(); r = await llamar(S, pedir(await token({ repository: 'alguien/otro' }), 'POST', '?subir=1'));
ok(r.st === 401 && !S.firma, 'subir: un token que no es del repositorio del Inventario no recibe URL');
S = supa(); r = await llamar(S, pedir(null, 'POST', '?subir=1'));
ok(r.st === 401 && !S.firma, 'subir: sin token no recibe URL');
S = supa(); const f0 = S.f; S.f = async (u, o) => u.includes('/storage/') ? new Response('caído', { status: 500 }) : f0(u, o);
r = await llamar(S, pedir(await token(), 'POST', '?subir=1'));
ok(r.st === 500 && /Storage/.test(r.d.error), 'subir: si Storage falla lo dice (el workflow no anota la versión)');

console.log('\n' + bien + ' bien, ' + mal + ' mal');
process.exit(mal ? 1 : 0);
