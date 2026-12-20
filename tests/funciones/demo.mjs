// Pruebas de la Edge Function demo-entrar (Supabase simulado, sin internet).
// Uso (desde la raíz): node tests/funciones/demo.mjs
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { manejar, claveDemo } = await import(pathToFileURL(path.join(RAIZ, 'supabase/functions/demo-entrar/manejar.js')));
const sutil = webcrypto.subtle;
let bien = 0, mal = 0;
const ok = (c, n) => { if (c) { bien++; console.log('OK    ' + n); } else { mal++; console.log('FALLA ' + n); } };

const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SECRET_KEYS: '{"default":"sb_secret_S"}' };
function supa(o = {}) {
  const S = { clave: o.clave || null, puts: 0, entradas: 0, demo: o.demo !== false, cab: [] };
  S.f = async (url, op = {}) => {
    const u = new URL(url), m = op.method || 'GET';
    S.cab.push(op.headers || {});
    if (u.pathname === '/rest/v1/negocios') return new Response(JSON.stringify(S.demo ? [{ id: 'n-demo' }] : []));
    if (u.pathname === '/rest/v1/miembros') return new Response(JSON.stringify(u.searchParams.get('negocio_id') === 'eq.n-demo' ? [{ user_id: 'u1' }] : []));
    if (u.pathname === '/auth/v1/admin/users/u1' && m === 'GET') return new Response(JSON.stringify({ id: 'u1', email: 'demo@x.cl' }));
    if (u.pathname === '/auth/v1/admin/users/u1' && m === 'PUT') { S.puts++; S.clave = JSON.parse(op.body).password; return new Response('{}'); }
    if (u.pathname === '/auth/v1/token') {
      S.entradas++; const b = JSON.parse(op.body);
      if (b.email === 'demo@x.cl' && b.password === S.clave) return new Response(JSON.stringify({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600 }));
      return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    }
    return new Response('{}', { status: 404 });
  };
  return S;
}
const pedir = (S, metodo = 'POST') => manejar(new Request('https://f/demo-entrar', { method: metodo }), ENV, S.f, sutil);

const clave = await claveDemo('sb_secret_S', 'u1', sutil);
ok(clave === await claveDemo('sb_secret_S', 'u1', sutil) && clave !== await claveDemo('sb_secret_S', 'u2', sutil) && clave !== await claveDemo('otra', 'u1', sutil) && clave.length > 60,
   'demo: la contraseña sale de la clave secreta y de la cuenta (fija, larga, distinta por cuenta)');
let S = supa(), r = await pedir(S), d = await r.json();
ok(r.status === 200 && d.refresh_token === 'RT' && d.user.email === 'demo@x.cl' && S.puts === 1 && S.clave === clave,
   'demo: la primera vez pone la contraseña y entrega la sesión');
ok(r.headers.get('Access-Control-Allow-Origin') === '*', 'demo: se puede llamar desde la página (CORS)');
ok(S.cab.every(h => h.apikey === 'sb_secret_S' && !h.Authorization), 'demo: usa la clave secreta nueva sin Authorization');
S = supa({ clave }); r = await pedir(S);
ok(r.status === 200 && S.puts === 0 && S.entradas === 1, 'demo: las siguientes veces entra directo');
S = supa({ clave: 'cambiada-por-un-visitante' }); r = await pedir(S);
ok(r.status === 200 && S.puts === 1 && S.clave === clave, 'demo: si un visitante cambió la contraseña, se repone y entra igual');
S = supa({ demo: false }); r = await pedir(S); d = await r.json();
ok(r.status === 404 && /no está disponible/.test(d.error), 'demo: sin negocio de demostración avisa en español');
r = await pedir(supa(), 'GET'); ok(r.status === 405, 'demo: solo POST');
r = await manejar(new Request('https://f/demo-entrar', { method: 'OPTIONS' }), ENV, supa().f, sutil);
ok(r.status === 200 && r.headers.get('Access-Control-Allow-Methods').includes('POST'), 'demo: responde la consulta previa del navegador');
r = await manejar(new Request('https://f/demo-entrar', { method: 'POST' }), { SUPABASE_URL: 'https://x' }, supa().f, sutil);
ok(r.status === 500, 'demo: sin clave del servidor no hace nada');

console.log('\n' + bien + ' bien, ' + mal + ' mal');
process.exit(mal ? 1 : 0);
