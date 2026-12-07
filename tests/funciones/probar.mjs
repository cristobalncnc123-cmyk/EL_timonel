// Pruebas de la Edge Function admin-clientes con un Supabase simulado (sin internet).
// Uso (desde la raíz): node tests/funciones/probar.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fn-')), 'f.mjs');
fs.copyFileSync(path.join(RAIZ, 'supabase/functions/admin-clientes/index.ts'), tmp);
const { manejar } = await import(pathToFileURL(tmp));

let bien = 0, mal = 0;
const ok = (c, n) => { if (c) { bien++; console.log('OK    ' + n); } else { mal++; console.log('FALLA ' + n); } };

const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEYS: '{"default":"sb_publishable_P"}',
              SUPABASE_SECRET_KEYS: '{"default":"sb_secret_S"}' };
const TOK_OP = 'tok-operador', TOK_CLI = 'tok-cliente';

function supa(opc = {}) {
  const S = { llamadas: [], usuarios: { 'ya@existe.cl': '11111111-1111-1111-1111-111111111111' }, borrados: [], claves: {} };
  const j = (st, d) => new Response(d === undefined ? '' : JSON.stringify(d), { status: st });
  S.f = async (url, o = {}) => {
    const h = o.headers || {};
    const u = url.replace(ENV.SUPABASE_URL, '');
    S.llamadas.push({ u, h, m: o.method });
    const body = o.body ? JSON.parse(o.body) : {};
    if (u.startsWith('/rest/v1/rpc/')) {
      if (h.apikey !== 'sb_publishable_P') return j(401, { message: 'no apikey' });
      const tok = (h.Authorization || '').replace('Bearer ', '');
      if (tok === 'vencido') return j(401, { message: 'JWT expired' });
      const esOp = tok === TOK_OP;
      const fn = u.split('/').pop();
      if (fn === 'es_operador') return j(200, esOp);
      if (!esOp) return j(403, { message: 'no es administradora' });
      if (fn === 'op_alta') {
        S.alta = body;
        if (opc.altaFalla) return j(400, { message: opc.altaFalla });
        return j(200, 'neg-1');
      }
      if (fn === 'op_cuenta_cliente') return j(200, body.p_user !== '99999999-9999-9999-9999-999999999999');
    }
    if (u.startsWith('/auth/v1/admin/users')) {
      if (h.apikey !== 'sb_secret_S' || h.Authorization) return j(401, { message: 'bad key' });
      if (o.method === 'POST') {
        if (S.usuarios[body.email]) return j(422, { code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' });
        if (body.password === 'debil1234') return j(422, { error_code: 'weak_password', msg: 'Password is known to be weak' });
        S.creado = body; S.usuarios[body.email] = '22222222-2222-2222-2222-222222222222';
        return j(200, { id: S.usuarios[body.email], email: body.email });
      }
      const id = u.split('/').pop();
      if (o.method === 'DELETE') { S.borrados.push(id); return j(200, {}); }
      if (o.method === 'PUT') { S.claves[id] = body.password; return j(200, { id }); }
    }
    return j(404, { message: 'ruta ' + u });
  };
  return S;
}
const pedir = (S, cuerpo, tok = TOK_OP, metodo = 'POST', env = ENV) =>
  manejar(new Request('https://x.supabase.co/functions/v1/admin-clientes', {
    method: metodo, headers: tok ? { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' } : {},
    body: metodo === 'POST' ? JSON.stringify(cuerpo) : undefined,
  }), env, S.f).then(async (r) => ({ st: r.status, d: r.status === 204 ? null : await r.json(), h: r.headers }));

const nuevo = { accion: 'crear', nombre: 'Almacén Rosita', correo: ' Rosita@Correo.cl ', clave: 'abc12345', modulos: ['pos', 'inventario'], vence: '2027-12-31' };

let S = supa(), r;
r = await pedir(S, null, TOK_OP, 'OPTIONS');
ok(r.st === 204 && r.h.get('access-control-allow-origin') === '*', 'responde al permiso CORS del navegador');
r = await pedir(S, nuevo, null);
ok(r.st === 401, 'sin sesión: no deja hacer nada');
r = await pedir(S, nuevo, 'sb_publishable_P');
ok(r.st === 401, 'con la clave pública en vez de sesión: no deja');
r = await pedir(S, nuevo, 'vencido');
ok(r.st === 401 && /venció/.test(r.d.error), 'sesión vencida: pide volver a entrar');
r = await pedir(S, nuevo, TOK_CLI);
ok(r.st === 403 && !S.creado, 'una cuenta de negocio (no operador) no puede crear clientes');
r = await pedir(S, { ...nuevo, clave: 'corta' });
ok(r.st === 400 && /8 caracteres/.test(r.d.error) && !S.creado, 'contraseña corta: no crea nada');
r = await pedir(S, { ...nuevo, modulos: ['contabilidad'] });
ok(r.st === 400 && !S.creado, 'app desconocida: no crea nada');
r = await pedir(S, { ...nuevo, correo: 'sin-arroba' });
ok(r.st === 400 && /correo/.test(r.d.error), 'correo inválido');
r = await pedir(S, { ...nuevo, nombre: '  ' });
ok(r.st === 400 && /nombre/.test(r.d.error), 'falta el nombre');

r = await pedir(S, nuevo);
ok(r.st === 200 && r.d.ok && r.d.negocio_id === 'neg-1' && r.d.cuenta_nueva, 'crea cliente: cuenta nueva + negocio');
ok(S.creado.email === 'rosita@correo.cl' && S.creado.email_confirm === true && S.creado.password === 'abc12345',
   'la cuenta se crea confirmada, con el correo limpio y la contraseña dada');
ok(S.alta.p_nombre === 'Almacén Rosita' && S.alta.p_vence === '2027-12-31' && S.alta.p_modulos.join() === 'pos,inventario',
   'el negocio se crea con op_alta usando la sesión del operador');
ok(S.llamadas.filter((c) => c.u.startsWith('/auth/v1/admin')).every((c) => c.h.apikey === 'sb_secret_S'),
   'la clave secreta solo se usa contra la administración de cuentas');
ok(S.llamadas.filter((c) => c.u.startsWith('/rest/')).every((c) => c.h.apikey === 'sb_publishable_P' && !/sb_secret/.test(c.h.Authorization || '')),
   'la base de datos se llama con la sesión del operador (nunca con la clave secreta)');

S = supa({ altaFalla: 'La cuenta x ya pertenece a un negocio.' });
r = await pedir(S, nuevo);
ok(r.st === 400 && /ya pertenece/.test(r.d.error) && S.borrados.includes('22222222-2222-2222-2222-222222222222'),
   'si falla el negocio, se borra la cuenta recién creada (no queda suelta)');

S = supa({ altaFalla: 'La cuenta ya pertenece a un negocio.' });
r = await pedir(S, { ...nuevo, correo: 'ya@existe.cl' });
ok(r.st === 400 && S.borrados.length === 0, 'si la cuenta ya existía, nunca se borra');
S = supa();
r = await pedir(S, { ...nuevo, correo: 'ya@existe.cl' });
ok(r.st === 200 && r.d.cuenta_nueva === false && !S.claves['11111111-1111-1111-1111-111111111111'],
   'cuenta creada a mano antes: se le asigna el negocio sin cambiarle la contraseña');
r = await pedir(S, { ...nuevo, correo: 'otro@x.cl', clave: 'debil1234' });
ok(r.st === 400 && /débil/.test(r.d.error), 'contraseña rechazada por Supabase: mensaje en español');

S = supa();
r = await pedir(S, { accion: 'clave', user_id: '22222222-2222-2222-2222-222222222222', clave: 'nueva1234' });
ok(r.st === 200 && S.claves['22222222-2222-2222-2222-222222222222'] === 'nueva1234', 'cambia la contraseña de un cliente');
r = await pedir(S, { accion: 'clave', user_id: '99999999-9999-9999-9999-999999999999', clave: 'nueva1234' });
ok(r.st === 403 && !S.claves['99999999-9999-9999-9999-999999999999'], 'no cambia la contraseña de una cuenta que no es de cliente');
r = await pedir(S, { accion: 'clave', user_id: '22222222-2222-2222-2222-222222222222', clave: 'nueva1234' }, TOK_CLI);
ok(r.st === 403, 'un cliente no puede cambiar contraseñas');
r = await pedir(S, { accion: 'clave', user_id: 'x', clave: 'nueva1234' });
ok(r.st === 400, 'cuenta inválida');
r = await pedir(S, { accion: 'borrar_todo' });
ok(r.st === 400, 'acción desconocida');

// Claves antiguas (JWT): la secreta va también en Authorization
S = supa();
const ENV2 = { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_ANON_KEY: 'sb_publishable_P', SUPABASE_SERVICE_ROLE_KEY: 'eyJ.antigua' };
r = await pedir(S, nuevo, TOK_OP, 'POST', ENV2);
const adm = S.llamadas.find((c) => c.u.startsWith('/auth/v1/admin'));
ok(adm && adm.h.apikey === 'eyJ.antigua' && adm.h.Authorization === 'Bearer eyJ.antigua', 'funciona también con la clave service_role antigua');

console.log('\n' + bien + ' bien, ' + mal + ' mal');
process.exit(mal ? 1 : 0);
