#!/usr/bin/env node
// Pruebas del panel de administración (admin/index.html) en Chromium con Supabase simulado.
// Uso (desde la raíz): node tests/admin/probar.js     Con FOTOS=1 guarda capturas en tests/admin/capturas/.
'use strict';
const path = require('path'), fs = require('fs');
const { chromium } = require('playwright');

const RAIZ = path.resolve(__dirname, '..', '..');
const URL_APP = 'file://' + path.join(RAIZ, 'admin', 'index.html');
const SB = 'https://gljfxzqadxgyqexvbtcz.supabase.co';
const FOTOS = process.env.FOTOS === '1';
let bien = 0, mal = 0;
function ok(c, n) { if (c) { bien++; console.log('OK    ' + n); } else { mal++; console.log('FALLA ' + n); } }
async function foto(page, n) { if (FOTOS) { fs.mkdirSync(path.join(__dirname, 'capturas'), { recursive: true }); await page.screenshot({ path: path.join(__dirname, 'capturas', n + '.png'), fullPage: true }); } }

function hoyMas(d) { const f = new Date(); f.setDate(f.getDate() + d); return f.toISOString().slice(0, 10); }

function servidor() {
  return {
    cuentas: { 'jefe@timonel.cl': { clave: 'jefe12345', op: true }, 'negocio@prueba.cl': { clave: 'neg12345', op: false } },
    clientes: [
      { id: 'n1', nombre: 'El Timonel', protegido: true, rut: '11.111.111-1', comuna: 'Las Cabras', telefono: null, correo: 'negocio@prueba.cl', creado: '2026-11-01T10:00:00Z',
        cuentas: [{ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', correo: 'negocio@prueba.cl', ultimo_ingreso: new Date(Date.now() - 3600e3).toISOString() }],
        licencias: [{ modulo: 'inventario', vence: null, activa: true, vigente: true }, { modulo: 'pos', vence: hoyMas(10), activa: true, vigente: true }],
        productos: 120, ventas: 4, ultima_venta: new Date().toISOString() },
      { id: 'n2', nombre: 'Minimarket Vencido', rut: null, comuna: null, telefono: null, correo: 'x@x.cl', creado: '2026-01-01T10:00:00Z',
        cuentas: [{ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', correo: 'x@x.cl', ultimo_ingreso: null }],
        licencias: [{ modulo: 'pos', vence: '2026-01-31', activa: true, vigente: false }], productos: 0, ventas: 0, ultima_venta: null }
    ],
    llamadas: [], fn: [], sinFuncion: false
  };
}

async function conectar(page, S) {
  await page.route(SB + '/**', async (route) => {
    const req = route.request(), url = new URL(req.url()), ruta = url.pathname;
    const json = (d, st) => route.fulfill({ status: st || 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: d === undefined ? '' : JSON.stringify(d) });
    const b = JSON.parse(req.postData() || '{}');
    const tok = (req.headers()['authorization'] || '').replace('Bearer ', '');
    S.llamadas.push(ruta);
    if (ruta === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') {
        const c = S.cuentas[b.email];
        if (!c || c.clave !== b.password) return json({ error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
        return json({ access_token: 'tok:' + b.email, refresh_token: 'rt:' + b.email, expires_in: 3600, user: { email: b.email } });
      }
      const email = String(b.refresh_token || '').replace('rt:', '');
      if (!S.cuentas[email]) return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: 'tok:' + email, refresh_token: b.refresh_token, expires_in: 3600, user: { email } });
    }
    if (ruta === '/auth/v1/logout') return json(undefined, 204);
    const email = tok.replace('tok:', ''), esOp = !!(S.cuentas[email] && S.cuentas[email].op);
    if (ruta.startsWith('/rest/v1/rpc/')) {
      const fn = ruta.split('/').pop();
      if (fn === 'es_operador') return json(esOp);
      if (!esOp) return json({ message: 'Esta cuenta no es administradora de El Timonel.' }, 403);
      if (fn === 'op_clientes') return json(S.clientes);
      if (fn === 'op_proteger') { S.clientes.find((x) => x.id === b.p_negocio).protegido = b.p_protegido; return json(b.p_protegido); }
      if (fn === 'op_borrar_negocio') {
        S.borrar = b;
        const c = S.clientes.find((x) => x.id === b.p_negocio);
        if (c.protegido) return json({ message: 'El negocio "' + c.nombre + '" está protegido.' }, 400);
        if (b.p_confirmar.trim() !== c.nombre) return json({ message: 'Para confirmar escribe el nombre exacto del negocio' }, 400);
        S.clientes = S.clientes.filter((x) => x !== c);
        return json({ nombre: c.nombre, cuentas: c.cuentas.length, productos: c.productos, ventas: c.ventas });
      }
      if (fn === 'op_demo_marcar' || fn === 'op_demo_reiniciar') {
        S.demo = (S.demo || []).concat([[fn, b]]);
        const c = S.clientes.find((x) => x.id === b.p_negocio);
        if (fn === 'op_demo_marcar' && b.p_confirmar.trim() !== c.nombre) return json({ message: 'Para confirmar escribe el nombre exacto del negocio' }, 400);
        c.demo = true; c.nombre = 'Almacén Demo'; c.productos = 32; c.ventas = 650;
        return json({ productos: 32, ventas: 650, cierres: 29, guias: 22 });
      }
      if (fn === 'op_licencia') {
        S.ultLic = b;
        const c = S.clientes.find((x) => x.id === b.p_negocio);
        let l = c.licencias.find((x) => x.modulo === b.p_modulo);
        if (!l) { l = { modulo: b.p_modulo }; c.licencias.push(l); }
        Object.assign(l, { vence: b.p_vence, activa: b.p_activa, vigente: b.p_activa && (!b.p_vence || b.p_vence >= hoyMas(0)) });
        return json(l);
      }
    }
    if (ruta === '/functions/v1/admin-clientes') {
      if (S.sinFuncion) return route.fulfill({ status: 404, body: 'Requested function was not found' });
      if (!esOp) return json({ error: 'Esta cuenta no es administradora de El Timonel.' }, 403);
      S.fn.push(b);
      if (b.accion === 'crear') {
        if (S.clientes.some((c) => c.cuentas.some((a) => a.correo === b.correo))) return json({ error: 'La cuenta ' + b.correo + ' ya pertenece a un negocio.' }, 400);
        S.clientes.push({ id: 'n' + (S.clientes.length + 1), nombre: b.nombre, correo: b.correo, creado: new Date().toISOString(),
          cuentas: [{ id: 'cccccccc-cccc-cccc-cccc-cccccccccccc', correo: b.correo, ultimo_ingreso: null }],
          licencias: b.modulos.map((m) => ({ modulo: m, vence: b.vence, activa: true, vigente: true })), productos: 0, ventas: 0, ultima_venta: null });
        return json({ ok: true, negocio_id: 'n' + S.clientes.length, cuenta_nueva: true, correo: b.correo });
      }
      if (b.accion === 'clave') return json({ ok: true });
    }
    return json({ message: 'no simulado: ' + ruta }, 404);
  });
}

async function entrar(page, correo, clave) {
  await page.fill('#lCorreo', correo); await page.fill('#lClave', clave); await page.click('#lOk');
}

(async () => {
  const nav = await chromium.launch();
  const ctx = await nav.newContext({ viewport: { width: 1100, height: 800 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  let page = await ctx.newPage(), S = servidor();
  const errores = []; page.on('pageerror', (e) => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);

  ok(await page.isVisible('#pLogin'), 'sin sesión muestra el ingreso');
  await entrar(page, 'jefe@timonel.cl', 'mala');
  await page.waitForFunction(() => document.getElementById('lAviso').textContent);
  ok((await page.textContent('#lAviso')).includes('incorrectos'), 'contraseña mala: avisa en español');

  // Una cuenta de negocio no es operador
  await entrar(page, 'negocio@prueba.cl', 'neg12345');
  await page.waitForSelector('#pNoOp:not(.oculto)');
  ok((await page.textContent('#noSql')).includes("lower('negocio@prueba.cl')") && !S.llamadas.includes('/rest/v1/rpc/op_clientes'),
     'cuenta que no es administradora: no ve clientes y muestra cómo marcarla');
  await page.click('#noSalir');
  await page.waitForSelector('#pLogin:not(.oculto)');

  // Operador
  await entrar(page, 'jefe@timonel.cl', 'jefe12345');
  await page.waitForSelector('.cliente');
  await foto(page, '1-lista');
  ok((await page.$$('.cliente')).length === 2, 'el operador ve la lista de clientes');
  const txt = await page.textContent('#lista');
  ok(txt.includes('Caja (punto de venta) · vence') && txt.includes('Inventario · sin vencimiento') && txt.includes('venció 31-01-2026'),
     'muestra el estado de cada app: por vencer, sin vencimiento y vencida');
  ok((await page.textContent('#resumen')).replace(/\s+/g, ' ').includes('2 clientes')
     && /1\s*vencen en 15 días/.test(await page.textContent('#resumen')) && /1\s*con apps vencidas/.test(await page.textContent('#resumen')),
     'el resumen cuenta clientes, por vencer y vencidos');
  ok(txt.includes('120 productos') && txt.includes('negocio@prueba.cl'), 'muestra productos y la cuenta de cada cliente');
  await page.fill('#q', 'vencido');
  ok((await page.$$('.cliente')).length === 1, 'el buscador filtra');
  await page.fill('#q', '');
  await page.dispatchEvent('#q', 'input');

  // Nuevo cliente
  await page.click('#bNuevo');
  const clave = await page.inputValue('#nClave');
  ok(/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(clave), 'propone una contraseña al azar fácil de dictar');
  ok(await page.inputValue('#nVence') > hoyMas(27), 'por defecto la licencia vence en un mes');
  await page.fill('#nNombre', 'Almacén Rosita');
  await page.fill('#nCorreo', 'Rosita@Correo.cl');
  await page.check('input[name=mod][value=inventario]');
  await page.click('[data-meses="12"]');
  const vence = await page.inputValue('#nVence');
  ok(vence > hoyMas(360), '"1 año" pone la fecha a un año');
  await foto(page, '2-nuevo');
  await page.click('#nOk');
  await page.waitForSelector('#cTexto');
  await foto(page, '3-creado');
  const f = S.fn[0];
  ok(f && f.accion === 'crear' && f.correo === 'rosita@correo.cl' && f.clave === clave && f.modulos.sort().join() === 'inventario,pos' && f.vence === vence,
     'crea el cliente con correo, contraseña, apps y vencimiento');
  const acceso = await page.textContent('#cTexto');
  ok(acceso.includes('rosita@correo.cl') && acceso.includes(clave) && acceso.includes('/EL_timonel/pos/'), 'muestra los datos de acceso para enviar al cliente');
  ok(acceso.includes('Instrucciones y descargas: https://cristobalncnc123-cmyk.github.io/EL_timonel/ayuda/'), 'los datos de acceso traen el enlace a las instrucciones');
  ok((await page.getAttribute('#cWsp', 'href')).startsWith('https://wa.me/?text='), 'se pueden enviar por WhatsApp');
  await page.click('#cCopiar');
  ok((await page.evaluate(() => navigator.clipboard.readText())).includes(clave), 'botón copiar');
  await page.click('#cListo');
  ok((await page.$$('.cliente')).length === 3, 'el cliente nuevo aparece en la lista');

  // Error al crear (cuenta ya usada) y validación
  await page.click('#bNuevo');
  await page.fill('#nNombre', 'Repetido'); await page.fill('#nCorreo', 'x@x.cl');
  await page.click('#nOk');
  await page.waitForFunction(() => document.getElementById('nAviso').textContent);
  ok((await page.textContent('#nAviso')).includes('ya pertenece') && !(await page.isDisabled('#nOk')), 'error al crear: lo muestra y deja corregir');
  await page.uncheck('input[name=mod][value=pos]');
  const antes = S.fn.length;
  await page.click('#nOk');
  ok((await page.textContent('#nAviso')).includes('al menos una app') && S.fn.length === antes, 'sin apps no envía nada');
  await page.keyboard.press('Escape');

  // Gestionar licencias
  await page.click('[data-gestionar="n2"]');
  await foto(page, '4-gestionar');
  const caja = '.lic[data-mod="pos"]';
  await page.click(caja + ' [data-mas="1"]');
  const v1 = await page.inputValue(caja + ' .gVence');
  ok(v1 > hoyMas(27) && v1 < hoyMas(32), '+1 mes sobre una licencia vencida cuenta desde hoy');
  await page.click(caja + ' .gGuardar');
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('activa hasta'));
  ok(S.ultLic.p_negocio === 'n2' && S.ultLic.p_modulo === 'pos' && S.ultLic.p_vence === v1 && S.ultLic.p_activa === true, 'renueva la Caja de un cliente');
  ok(!(await page.textContent('.cliente[data-id="n2"]')).includes('venció'), 'la lista se actualiza: ya no aparece vencida');
  await page.click(caja + ' [data-mas="12"]');
  const v2 = await page.inputValue(caja + ' .gVence');
  ok(v2 > hoyMas(390), '+1 año suma sobre la fecha que ya tenía');
  await page.click('.lic[data-mod="guias"] [data-mas="0"]');
  await page.click('.lic[data-mod="guias"] .gGuardar');
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Guías'));
  ok(S.ultLic.p_modulo === 'guias' && S.ultLic.p_vence === null && S.ultLic.p_activa === true, 'agrega una app sin vencimiento');
  await page.uncheck('.lic[data-mod="pos"] .gActiva');
  await page.click('.lic[data-mod="pos"] .gGuardar');
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('apagada'));
  ok(S.ultLic.p_activa === false, 'apaga una app');

  // Cambiar contraseña
  await page.click('.lic[data-user] .gClave');
  const nueva = await page.inputValue('.gNueva');
  await page.click('.gOk');
  await page.waitForSelector('#cTexto');
  const ult = S.fn[S.fn.length - 1];
  ok(ult.accion === 'clave' && ult.user_id === 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' && ult.clave === nueva
     && (await page.textContent('#cTexto')).includes(nueva), 'cambia la contraseña de la cuenta del cliente y la muestra para enviarla');
  await page.click('#cListo');

  // Borrar un cliente de prueba
  ok((await page.textContent('.cliente[data-id="n1"] h3')).includes('🔒'), 'borrar: el negocio protegido muestra un candado');
  await page.click('[data-gestionar="n1"]');
  ok(!(await page.locator('#gBorrar').count()) && await page.isVisible('#gDesproteger'), 'borrar: un negocio protegido no ofrece borrar');
  await page.keyboard.press('Escape');
  await page.click('[data-gestionar="n2"]'); await page.click('#gBorrar');
  ok((await page.textContent('.ventana')).includes('x@x.cl') && await page.isDisabled('#bSi'), 'borrar: explica qué se borra y el botón parte desactivado');
  await page.fill('#bNombre', 'Minimarket');
  ok(await page.isDisabled('#bSi'), 'borrar: con un nombre incompleto no deja');
  await page.fill('#bNombre', 'Minimarket Vencido');
  await foto(page, '6-borrar');
  await page.click('#bSi');
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Se borró'));
  ok(S.borrar && S.borrar.p_negocio === 'n2' && !(await page.locator('.cliente[data-id="n2"]').count()), 'borrar: se borra y desaparece de la lista');
  // Proteger y quitar protección
  const nuevoId = S.clientes.find((x) => x.nombre === 'Almacén Rosita').id;
  await page.click('[data-gestionar="' + nuevoId + '"]'); await page.click('#gProteger');
  await page.waitForSelector('#gDesproteger');
  ok(S.clientes.find((x) => x.id === nuevoId).protegido === true, 'proteger: marca el cliente como protegido');
  await page.click('#gDesproteger'); await page.waitForSelector('#gBorrar');
  ok(S.clientes.find((x) => x.id === nuevoId).protegido === false, 'proteger: se puede quitar la protección');
  ok(await page.isVisible('#gDemo') , 'demostración: un negocio sin proteger ofrece "Usar como demostración"');
  await page.click('#gDemo');
  ok(await page.isDisabled('#dSi') && (await page.textContent('.ventana')).includes('Almacén Demo'), 'demostración: explica que se borran sus datos y pide el nombre');
  await page.fill('#dNombre', 'Almacén Rosita'); await page.click('#dSi');
  await page.waitForSelector('#gDemoRe');
  ok(S.demo[0][0] === 'op_demo_marcar' && S.demo[0][1].p_confirmar === 'Almacén Rosita' && (await page.textContent('#toast')).includes('Demostración lista'),
     'demostración: con el nombre exacto se carga y ofrece "Reiniciar la demostración"');
  await foto(page, '7-demo');
  page.once('dialog', (d) => d.accept());
  await page.click('#gDemoRe');
  await page.waitForFunction(() => document.getElementById('gDemoRe') && !document.getElementById('gDemoRe').disabled);
  ok(S.demo.length === 2 && S.demo[1][0] === 'op_demo_reiniciar', 'demostración: "Reiniciar" (con confirmación) vuelve a cargar los datos');
  await page.keyboard.press('Escape');
  ok((await page.textContent('.cliente[data-id="' + nuevoId + '"]')).includes('Demostración'), 'demostración: la lista la marca');
  await page.click('[data-gestionar="n1"]');
  ok(!(await page.locator('#gDemo').count()), 'demostración: un negocio protegido no se puede usar como demostración');
  await page.keyboard.press('Escape');

  // Recargar la página mantiene la sesión (misma pestaña)
  await page.reload();
  await page.waitForSelector('.cliente');
  ok(true, 'al recargar sigue dentro');

  // Función no publicada
  S.sinFuncion = true;
  await page.click('#bNuevo');
  await page.fill('#nNombre', 'Z'); await page.fill('#nCorreo', 'z@z.cl');
  await page.click('#nOk');
  await page.waitForFunction(() => document.getElementById('nAviso').textContent);
  ok((await page.textContent('#nAviso')).includes('admin-clientes'), 'si falta la función en Supabase lo dice claro');
  await page.keyboard.press('Escape');

  await page.click('#hSalir');
  await page.waitForSelector('#pLogin:not(.oculto)');
  ok(await page.evaluate(() => !sessionStorage.getItem('tm_admin_ses')), 'salir borra la sesión');

  // Celular
  const cel = await nav.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  const p2 = await cel.newPage(); const S2 = servidor(); p2.on('pageerror', (e) => errores.push(e.message));
  await conectar(p2, S2); await p2.goto(URL_APP);
  await entrar(p2, 'jefe@timonel.cl', 'jefe12345');
  await p2.waitForSelector('.cliente');
  await foto(p2, '5-celular');
  ok(await p2.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'en celular no se sale de la pantalla');

  ok(errores.length === 0, 'sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await nav.close();
  console.log('\n' + bien + ' bien, ' + mal + ' mal');
  process.exit(mal ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
