#!/usr/bin/env node
// Pruebas de la app de caja (pos/index.html) en Chromium sin pantalla.
// Uso (desde la raíz):  node tests/pos/probar.js        (necesita Playwright)
// Supabase se reemplaza por uno simulado (rutas de red interceptadas), que
// imita PostgREST y las funciones mi_sesion, pos_cobrar y pos_resumen.
// Con FOTOS=1 guarda capturas en tests/pos/capturas/.
'use strict';
const path = require('path'), fs = require('fs'), crypto = require('crypto');
const VER_CAJA = (require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'pos', 'index.html'), 'utf8').match(/const VERSION = '([^']+)'/) || [])[1];
const { chromium } = require('playwright');

const RAIZ = path.resolve(__dirname, '..', '..');
const URL_APP = 'file://' + path.join(RAIZ, 'pos', 'index.html');
const SB = 'https://gljfxzqadxgyqexvbtcz.supabase.co';
const FOTOS = process.env.FOTOS === '1';
const OSCURO = process.env.OSCURO === '1';   // OSCURO=1: el teléfono/PC en modo oscuro (fotos en capturas-oscuro/)
const CAPT = OSCURO ? 'capturas-oscuro' : 'capturas';
// Token de recuperación con el formato de Supabase (JWT; solo se lee el correo)
const TOKEN_REC = 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify({ email: 'negocio@prueba.cl', amr: [{ method: 'recovery' }] })).toString('base64url') + '.firma';
const sha = t => crypto.createHash('sha256').update(t).digest('hex');

let bien = 0, mal = 0;
function ok(cond, nombre) { if (cond) { bien++; console.log('OK    ' + nombre); } else { mal++; console.log('FALLA ' + nombre); } }

// ---------- Supabase simulado ----------
function nuevoServidor() {
  const S = {
    caido: false, licenciaPos: true, refrescos: 0, clave: 'clave123',
    productos: [
      { id: 'p1', cod: '7801234567890', nom: 'Bebida Cola 1,5 L', fam: 'Bebidas', marca: 'Cola', uni: 'unidad', pre: 1990, stock: 10, min: 3, del: false, srv: 1000 },
      { id: 'p2', cod: '7809876543210', nom: 'Galletas Agua', fam: 'Galletas', marca: '', uni: 'unidad', pre: 990, stock: 4, min: 3, del: false, srv: 1001 },
      { id: 'p3', cod: '', nom: 'Queso Gauda', fam: 'Lácteos', marca: '', uni: 'kilo', pre: 9000, stock: 2, min: 0, del: false, srv: 1002 },
      { id: 'p9', cod: '111', nom: 'Producto borrado', uni: 'unidad', pre: 1, stock: 0, min: 0, del: true, srv: 1003 }
    ],
    usuarios: [
      { id: 'adm1', nom: 'Cristobal', rol: 'admin', h: sha('adm1:1234'), del: false },
      { id: 'emp1', nom: 'Ana', rol: 'empleado', h: sha('emp1:5555'), del: false },
      { id: '__rec', nom: '', rol: 'rec', h: sha('x'), del: false }
    ],
    botones: [{ id: 'b1', nom: 'Pan', pre: 2400, uni: 'kilo', pid: null, color: '#d97706', orden: 0, del: false }],
    ventas: [], cierres: [], llamadasCobro: 0, num: 0, negocio: { id: 'n1', nombre: 'El Timonel', rut: '11.111.111-1', pie: 'Gracias por su compra', zona: 'America/Santiago' }
  };
  return S;
}

function turnoSimulado(vs) {
  const ok = vs.filter(v => v.estado === 'ok'), por = {};
  for (const v of ok) { por[v.p.medio] = por[v.p.medio] || { ventas: 0, total: 0 }; por[v.p.medio].ventas++; por[v.p.medio].total += v.res.total; }
  return { desde: vs.length ? vs.map(v => v.res.t).sort()[0] : null, ventas: ok.length, total: ok.reduce((a, v) => a + v.res.total, 0),
           exento: ok.reduce((a, v) => a + (v.res.exento || 0), 0),
           efectivo: ok.filter(v => v.p.medio === 'efectivo').reduce((a, v) => a + v.res.total + (v.res.redondeo || 0), 0),   // como pos_caja_datos: con el redondeo
           redondeo: ok.filter(v => v.p.medio === 'efectivo').reduce((a, v) => a + (v.res.redondeo || 0), 0),
           anuladas: vs.length - ok.length, anulado_total: vs.filter(v => v.estado !== 'ok').reduce((a, v) => a + v.res.total, 0),
           por_medio: por, devoluciones: 0, devoluciones_total: 0, devoluciones_efectivo: 0,
           por_vendedor: Object.values(ok.reduce((m, v) => { const n = v.p.us_nom || 'Sin nombre'; m[n] = m[n] || { nom: n, ventas: 0, total: 0 }; m[n].ventas++; m[n].total += v.res.total; return m; }, {})) };
}

async function conectar(page, S) {
  // Capi no avisa al entrar en las pruebas antiguas (su globo taparía botones); pruebaCapiAvisos pone __capiConAvisos antes
  await page.addInitScript(() => { if (!window.__capiConAvisos) window.__capiSinAvisos = 1; });
  await page.route(SB + '/**', async route => {
    const req = route.request(), url = new URL(req.url()), ruta = url.pathname, m = req.method();
    const json = (d, st) => route.fulfill({ status: st || 200, contentType: 'application/json', body: d == null ? '' : JSON.stringify(d) });
    if (S.caido) return route.abort('internetdisconnected');
    if (ruta === '/auth/v1/token') {
      const b = JSON.parse(req.postData() || '{}');
      if (url.searchParams.get('grant_type') === 'password') {
        if (b.email !== 'negocio@prueba.cl' || b.password !== S.clave) return json({ error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
      } else { S.refrescos++; if (b.refresh_token !== 'rt-ok') return json({ error: 'invalid_grant' }, 400); }
      return json({ access_token: 'at-ok', refresh_token: 'rt-ok', expires_in: 3600, user: { email: 'negocio@prueba.cl' } });
    }
    if (ruta === '/functions/v1/demo-entrar') {
      S.demoEntradas = (S.demoEntradas || 0) + 1;
      if (S.sinDemo) return json({ error: 'La demostración no está disponible por ahora.' }, 404);
      return json({ access_token: 'at-ok', refresh_token: 'rt-ok', expires_in: 3600, user: { email: 'demo@eltimonel.cl' } });
    }
    if (ruta === '/auth/v1/recover') {
      S.recover = Object.assign({ redirect_to: url.searchParams.get('redirect_to') }, JSON.parse(req.postData() || '{}'));
      return S.recoverError ? json(S.recoverError.d, S.recoverError.st) : json({});
    }
    if (ruta === '/auth/v1/user' && m === 'PUT') {
      if (req.headers()['authorization'] !== 'Bearer ' + TOKEN_REC) return json({ code: 403, error_code: 'bad_jwt', msg: 'invalid JWT' }, 403);
      const b = JSON.parse(req.postData() || '{}');
      if (b.password === S.clave) return json({ code: 422, error_code: 'same_password', msg: 'New password should be different from the old password.' }, 422);
      S.clave = b.password; return json({ email: 'negocio@prueba.cl' });
    }
    if (ruta === '/auth/v1/logout') { S.salidas = (S.salidas || 0) + 1; S.logouts = (S.logouts || []).concat([url.search]); return json(null, 204); }
    if (req.headers()['authorization'] !== 'Bearer at-ok') return json({ message: 'JWT expired' }, 401);
    const cuerpo = req.postData() ? JSON.parse(req.postData()) : null;
    if (ruta === '/rest/v1/negocios' && m === 'PATCH') {
      if (S.negocioSinPermiso) return json({ code: '42501', message: 'permission denied for table negocios' }, 403);
      if (S.negocioIgnorado) return json([], 200);           // la base no tocó ninguna fila
      Object.assign(S.negocio, cuerpo); S.patchesNegocio = (S.patchesNegocio || 0) + 1;
      return (req.headers()['prefer'] || '').includes('return=representation') ? json([S.negocio]) : json(null, 204);
    }
    // Seguridad (seguridad.sql): el PIN se comprueba aquí y entrega un pase; S.estricto = etapa 4 (sin pase no se acepta)
    S.pases = S.pases || {};
    const dePase = pase => pase && S.pases[pase] ? S.usuarios.find(u => u.id === S.pases[pase] && !u.del) || null : null;
    const quien = (us, pase, admin) => {   // [usuario, error] como pase_exigir
      let u;
      if (pase) {
        u = dePase(pase); if (!u) return [null, 'Tu ingreso venció: vuelve a entrar con tu PIN.'];
        if (us && u.id !== us) return [null, 'El usuario no coincide con su PIN: vuelve a entrar.'];
      } else {
        if (S.estricto) return [null, 'Vuelve a entrar con tu PIN (si sigue pasando, actualiza la app).'];
        u = S.usuarios.find(x => x.id === us && !x.del); if (!u) return [null, 'Usuario no válido: vuelve a ingresar con tu PIN.'];
      }
      if (admin && u.rol !== 'admin') return [null, 'Solo un administrador puede hacer esto.'];
      return [u, null];
    };
    const prohibido = msg => json({ code: '42501', message: msg }, 403);
    // Reglas de administrador (seguridad_admin.sql): los cambios directos a estas tablas llevan el pase en "x-pase"; S.adminEstricto = sin pase no se acepta
    if (m !== 'GET' && /^\/rest\/v1\/(pos_botones|pos_promos|proveedores|prov_facturas|prov_cheques|productos)$/.test(ruta)) {
      const xp = req.headers()['x-pase'] || null, ux = dePase(xp);
      S.xPases = (S.xPases || []).concat([{ ruta, m, pase: xp }]);
      S.xEmpleado = xp ? !(ux && ux.rol === 'admin') : !!S.adminEstricto;
      if (S.xEmpleado && !(ruta === '/rest/v1/productos' && m === 'PATCH')) return prohibido('Solo un administrador puede hacer este cambio. Si eres administrador, vuelve a entrar con tu PIN.');
    }
    const error400 = msg => json({ code: '22023', message: msg }, 400);
    const malo = (msg, st) => json({ code: '22023', message: msg }, st || 400);
    const claveFiado = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');   // = fiado_nom_clave
    const fiadoSaldo = id => (S.fiadoMovs || []).filter(m => m.cliente === id && !m.anulado).reduce((a, m) => a + (m.tipo === 'cargo' ? m.monto : -m.monto), 0);
    if (ruta === '/rest/v1/rpc/usuario_entrar') {
      S.entradas = (S.entradas || []).concat([cuerpo.p_us]);
      if (S.sinSeguridad) return json({ code: 'PGRST202', message: 'Could not find the function public.usuario_entrar' }, 404);
      const u = S.usuarios.find(x => x.id === cuerpo.p_us && !x.del && ['admin', 'empleado'].includes(x.rol));
      if (!u) return json({ ok: false, error: 'Ese usuario ya no existe. Actualiza la lista.' });
      S.fallos = S.fallos || {};
      if ((S.fallos[u.id] || 0) >= 5) return json({ ok: false, espera: 30, error: 'Demasiados intentos. Espera 30 s.' });
      if (sha(u.id + ':' + cuerpo.p_pin) !== u.h) {
        S.fallos[u.id] = (S.fallos[u.id] || 0) + 1;
        return json(S.fallos[u.id] >= 5 ? { ok: false, espera: 30, error: 'PIN incorrecto. Demasiados intentos: espera 30 s.' } : { ok: false, quedan: 5 - S.fallos[u.id], error: 'PIN incorrecto.' });
      }
      S.fallos[u.id] = 0;
      const pase = 'pase-' + u.id + '-' + (Object.keys(S.pases).length + 1); S.pases[pase] = u.id;
      return json({ ok: true, pase, expira: Date.now() + 7 * 864e5, usuario: { id: u.id, nom: u.nom, rol: u.rol } });
    }
    if (ruta === '/rest/v1/rpc/usuario_lista') { S.listas = (S.listas || 0) + 1; return json(S.usuarios.map(u => ({ id: u.id, nom: u.nom, rol: u.rol, del: !!u.del, u: u.u || 0 }))); }
    if (ruta === '/rest/v1/rpc/usuario_guardar') {
      const p = cuerpo.p, vivos = S.usuarios.filter(u => !u.del && ['admin', 'empleado'].includes(u.rol));
      let yo = null;
      if (vivos.length) { const [u, err] = quien(p.us, p.pase, true); if (err) return prohibido(err); yo = u; }
      else if (p.rol !== 'admin' || !p.pin) return malo('El primer usuario debe ser un administrador con PIN.');
      const id = p.id || 'u' + Date.now(), prev = S.usuarios.find(u => u.id === id), rolAntes = prev && prev.rol;
      if (p.pin && !/^\d{4}$/.test(p.pin)) return malo('El PIN debe tener 4 números.');
      if (!prev && !p.pin) return malo('Falta el PIN.');
      const nom = p.nom || (prev && prev.nom);
      if (!p.del && vivos.some(u => u.id !== id && u.nom.toLowerCase() === String(nom).toLowerCase())) return malo('Ya existe un usuario con ese nombre.', 409);
      if (p.del && yo && yo.id === id) return malo('No puedes quitarte a ti mismo.');
      if (prev && prev.rol === 'admin' && (p.del || p.rol !== 'admin') && !vivos.some(u => u.id !== id && u.rol === 'admin')) return malo('Debe quedar al menos un administrador.');
      const fila = { id, nom, rol: p.rol || rolAntes, h: p.pin ? sha(id + ':' + p.pin) : prev.h, del: !!p.del, u: Math.max(Date.now(), ((prev && prev.u) || 0) + 1) };
      S.subidasUs = (S.subidasUs || []).concat([Object.assign({ pase: p.pase || null }, fila)]);
      if (prev) Object.assign(prev, fila); else S.usuarios.push(fila);
      if (prev && (!yo || yo.id !== id) && (p.del || p.pin || fila.rol !== rolAntes)) for (const k of Object.keys(S.pases)) if (S.pases[k] === id) delete S.pases[k];
      return json({ id, nom: fila.nom, rol: fila.rol, del: fila.del, u: fila.u });
    }
    if (ruta === '/rest/v1/rpc/mi_sesion') return json({ negocio: S.negocio, modulos: S.sinInventario ? ['pos'] : S.licenciaPos ? ['inventario', 'pos'] : ['inventario'] });
    if (ruta === '/rest/v1/productos' && m === 'POST') {
      const fila = Object.assign({}, cuerpo, { srv: Math.max(...S.productos.map(p => p.srv)) + 1 });
      S.productos.push(fila); S.creado = fila; return json([fila], 201);
    }
    if (ruta === '/rest/v1/productos' && m === 'PATCH') {
      const id = (url.searchParams.get('id') || '').replace('eq.', ''), pr = S.productos.find(p => p.id === id);
      S.patchesProducto = (S.patchesProducto || []).concat([{ id, cuerpo }]);
      if (S.productoSinPermiso) return json({ code: '42501', message: 'permission denied for table productos' }, 403);
      if (!pr || !(cuerpo.u > (pr.u || 0))) return json([]);   // como tm_sello: gana el u más nuevo
      if (S.xEmpleado) for (const k of ['cod', 'nom', 'fam', 'pre', 'min', 'foto', 'del', 'marca', 'uni', 'prov', 'origen', 'exento', 'costo']) delete cuerpo[k];   // productos_admin
      Object.assign(pr, cuerpo, { srv: Math.max(...S.productos.map(p => p.srv)) + 1 });
      return json([pr]);
    }
    if (ruta === '/rest/v1/productos' && m === 'GET' && url.searchParams.get('id')) { const id = url.searchParams.get('id').replace('eq.', ''); return json(S.productos.filter(p => p.id === id).map(p => ({ stock: p.stock }))); }
    if (ruta === '/rest/v1/movimientos' && m === 'POST') {   // como el trigger inv_mov_stock: entrada suma, merma/salida resta (solo con Inventario)
      if (S.sinRedMovs) return route.abort();
      for (const mv of [].concat(cuerpo)) {
        if ((S.movs || []).some(x => x.id === mv.id)) continue;   // on_conflict=id + ignore-duplicates
        S.movs = (S.movs || []).concat([mv]); const p = S.productos.find(x => x.id === mv.pid);
        if (p && !S.sinInventario) { p.stock = Math.round(((Number(p.stock) || 0) + (mv.tipo === 'entrada' ? 1 : -1) * mv.cant) * 1000) / 1000; p.srv = (p.srv || 0) + 1000; p.u = (p.u || 0) + 1; }
      }
      return json(null, 201);
    }
    if (ruta === '/rest/v1/productos') { const desde = Number((url.searchParams.get('srv') || 'gt.0').slice(3)); return json(S.productos.filter(p => p.srv > desde)); }
    if (ruta === '/rest/v1/usuarios' && m === 'GET') return S.sinHuella ? prohibido('permission denied for table usuarios') : json(S.usuarios);
    if (ruta === '/rest/v1/usuarios' && m === 'POST') {
      for (const f of [].concat(cuerpo)) {
        S.subidasUs = (S.subidasUs || []).concat([f]);
        const i = S.usuarios.findIndex(x => x.id === f.id);
        if (i < 0) S.usuarios.push(f);
        else if ((f.u || 0) > (S.usuarios[i].u || 0)) S.usuarios[i] = Object.assign({}, S.usuarios[i], f); // como tm_sello
      }
      return json(null, 201);
    }
    if (ruta === '/rest/v1/pos_botones' && m === 'GET') return json(S.botones.filter(b => !b.del));
    if (ruta === '/rest/v1/pos_botones' && m === 'POST') {
      const i = S.botones.findIndex(b => b.id === cuerpo.id); if (i >= 0) S.botones[i] = cuerpo; else S.botones.push(cuerpo); S.ultimoBoton = cuerpo; return json(null, 201);
    }
    if (ruta === '/rest/v1/proveedores' && m === 'GET') { if (S.sinProveedores) return json({ message: 'relation "proveedores" does not exist' }, 404);
      if (S.sinPagos && /tope/.test(url.searchParams.get('select') || '')) return json({ message: 'column proveedores.tope does not exist' }, 400);
      return json((S.proveedores || []).filter(b => !b.del)); }
    if (ruta === '/rest/v1/proveedores' && m === 'PATCH') {   // como nucleo_sello: gana el u más nuevo
      const id = (url.searchParams.get('id') || '').replace('eq.', ''), pv = (S.proveedores || []).find(x => x.id === id);
      if (pv && cuerpo.u > (pv.u || 0)) Object.assign(pv, cuerpo, { srv: Date.now() }); return json(null, 204);
    }
    if (/^\/rest\/v1\/prov_(facturas|cheques)$/.test(ruta)) {   // pagos a proveedores (pagos.sql)
      const k = ruta.endsWith('facturas') ? 'facturas' : 'cheques';
      if (S.sinPagos) return json({ message: 'relation "' + ruta.slice(9) + '" does not exist' }, 404);
      S[k] = S[k] || [];
      if (m === 'GET') return json(S[k].filter(x => !x.del));
      if (m === 'POST') { const f = Object.assign({}, cuerpo, { srv: Date.now() }), i = S[k].findIndex(x => x.id === f.id);
        if (i >= 0) { if (!(f.u > (S[k][i].u || 0))) return json([S[k][i]], 201); S[k][i] = f; } else S[k].push(f); return json([f], 201); }
    }
    if (ruta === '/rest/v1/proveedores' && m === 'POST') {
      S.proveedores = S.proveedores || []; const f = Object.assign({}, cuerpo, { srv: Date.now() }); const i = S.proveedores.findIndex(b => b.id === f.id);
      S.ultimoProv = f; if (i >= 0) S.proveedores[i] = Object.assign({}, S.proveedores[i], f); else S.proveedores.push(f);   // merge-duplicates: solo cambia lo que se envía
      return json([i >= 0 ? S.proveedores[i] : f], 201);
    }
    if (ruta === '/rest/v1/rpc/inv_informe') return S.invInforme ? json(S.invInforme) : json({ message: 'function inv_informe does not exist' }, 404);
    if (ruta === '/rest/v1/pos_promos' && m === 'GET') return json((S.promos || []).filter(b => !b.del));
    if (ruta === '/rest/v1/pos_promos' && m === 'POST') {
      S.promos = S.promos || []; const i = S.promos.findIndex(b => b.id === cuerpo.id); if (i >= 0) S.promos[i] = cuerpo; else S.promos.push(cuerpo); S.ultimaPromo = cuerpo; return json(null, 201);
    }
    if (ruta === '/rest/v1/rpc/pos_cobrar') {
      S.llamadasCobro++;
      const p = cuerpo.p;
      if (!S.licenciaPos) return json({ code: '42501', message: 'El Punto de Venta no está activo para este negocio.' }, 403);
      const ya = S.ventas.find(v => v.id === p.id);
      if (ya) return json(Object.assign({}, ya.res, { repetida: true }));
      const promo = (p.promos || []).reduce((a, x) => a + Math.round(x.ahorro || 0), 0);   // como pos_cobrar: el ahorro va dentro del descuento
      const desc = Math.round(p.descuento || 0), total = p.items.reduce((s, i) => s + Math.round(i.pre * i.cant), 0) - desc - promo;
      if ((p.promos || []).some(x => !(x.ahorro >= 0))) return json({ code: '22023', message: 'Promoción no válida.' }, 400);
      if (desc < 0 || total < 0) return json({ code: '22023', message: 'El descuento es mayor que el total.' }, 400);
      const alertas = [];
      for (const i of p.items) { const pr = S.productos.find(x => x.id === i.pid); if (pr) { pr.stock -= i.cant * (i.pack || 1); if (pr.stock <= pr.min) alertas.push({ pid: pr.id, nom: pr.nom, stock: pr.stock, min: pr.min }); } }
      let ad = null;
      if (desc && p.desc_aut_pase) { const u = dePase(p.desc_aut_pase); ad = u && u.rol === 'admin' ? u : null; }
      else if (desc && !S.estricto) ad = S.usuarios.find(u => u.rol === 'admin' && !u.del && u.id === (p.desc_aut || p.us)) || null;
      const red = p.medio === 'efectivo' && 'redondeo' in p ? Math.floor((total + 4) / 10) * 10 - total : 0;   // como pos_redondeo
      const sub = i => Math.round(i.pre * i.cant), bruto = p.items.reduce((a, i) => a + sub(i), 0);
      const exs = p.items.filter(i => { const pr = S.productos.find(x => x.id === i.pid); return pr ? !!pr.exento : !!i.exento; }).reduce((a, i) => a + sub(i), 0);
      const res = { exento: bruto > 0 ? Math.round(exs * total / bruto) : 0, id: p.id, numero: ++S.num, total, descuento: desc + promo, promo, desc_aut_nom: ad ? ad.nom : null, vuelto: p.recibido != null ? p.recibido - total - red : null, redondeo: red, t: new Date().toISOString(), inv: true, repetida: false, alertas };
      if (p.recibido != null && p.recibido < total + red) return json({ code: '22023', message: 'El monto recibido (' + p.recibido + ') es menor que el total (' + (total + red) + ').' }, 400);
      for (const i of p.items) {   // precio cambiado en el carro: como pos_cobrar (pase de un admin; sin pase, el id en modo transición)
        if (i.pre_orig == null || i.pre_orig === i.pre) { delete i.pre_orig; continue; }
        let pa = null;
        if (i.pre_aut_pase) { const u = dePase(i.pre_aut_pase); pa = u && u.rol === 'admin' ? u : null; }
        else if (!S.estricto) pa = S.usuarios.find(u => u.rol === 'admin' && !u.del && u.id === (i.pre_aut || p.us)) || null;
        i.pre_aut_nom = pa ? pa.nom : null;
      }
      if (p.medio === 'fiado') {   // como pos_cobrar (Caja 1.32): crea el cliente si es nuevo y anota el cargo
        S.fiadoCli = S.fiadoCli || []; S.fiadoMovs = S.fiadoMovs || [];
        if (!p.fiado || !p.fiado.cliente) return error400('Elige el cliente que se lleva al fiado.');
        let c = S.fiadoCli.find(x => x.id === p.fiado.cliente);
        if (!c) c = S.fiadoCli.find(x => !x.del && claveFiado(x.nom) && claveFiado(x.nom) === claveFiado(p.fiado.nom));   // Caja 1.67: mismo nombre = el que ya existe
        if (!c) { c = { id: p.fiado.cliente, nom: p.fiado.nom, tel: p.fiado.tel || '', nota: '', tope: 0, del: false }; S.fiadoCli.push(c); }
        let fa = null;
        if (p.fiado.aut_pase) { const u = dePase(p.fiado.aut_pase); fa = u && u.rol === 'admin' ? u : null; }
        else if (!S.estricto) fa = S.usuarios.find(u => u.rol === 'admin' && !u.del && u.id === (p.fiado.aut || p.us)) || null;
        S.fiadoMovs.push({ id: 'v:' + p.id, cliente: c.id, tipo: 'cargo', monto: total, venta_id: p.id, venta_num: res.numero, us_nom: p.us_nom, aut_nom: fa ? fa.nom : null, t: res.t, anulado: false });
        res.fiado = { cliente: c.id, nom: c.nom, saldo: fiadoSaldo(c.id), aut_nom: fa ? fa.nom : null };
      }
      S.ventas.push({ id: p.id, p, res, estado: 'ok' });
      return json(res);
    }
    // Fiado (Caja 1.32)
    if (ruta === '/rest/v1/rpc/fiado_saldos') {
      S.pedidosFiado = (S.pedidosFiado || 0) + 1;
      return json((S.fiadoCli || []).map(c => Object.assign({}, c, { saldo: fiadoSaldo(c.id) })).filter(c => !c.del || c.saldo));
    }
    if (ruta === '/rest/v1/fiado_movs') { const cli = (url.searchParams.get('cliente') || '').replace('eq.', ''); return json((S.fiadoMovs || []).filter(m => m.cliente === cli).slice().reverse()); }
    if (ruta === '/rest/v1/rpc/fiado_cliente_guardar') {
      const p = cuerpo.p; S.fiadoCli = S.fiadoCli || [];
      const [u, err] = quien(p.us, p.pase, false); if (err) return prohibido(err);
      const c = S.fiadoCli.find(x => x.id === p.id);
      if ((c || p.del || p.tope > 0) && u.rol !== 'admin') return prohibido('Solo un administrador puede cambiar o quitar un cliente del fiado, o ponerle tope.');
      if (p.del) { if (fiadoSaldo(c.id)) return error400('No se puede quitar: tiene saldo.'); c.del = true; return json(Object.assign({}, c, { saldo: 0 })); }
      { const o = S.fiadoCli.find(x => x.id !== p.id && !x.del && claveFiado(x.nom) === claveFiado(p.nom)); if (o) return error400('Ya hay un cliente del fiado llamado ' + o.nom + '. Si es otra persona, agrégale el apellido o un apodo.'); }
      const f = { id: p.id, nom: p.nom, tel: p.tel || '', nota: p.nota || '', tope: p.tope || 0, del: false };
      if (c) Object.assign(c, f); else S.fiadoCli.push(f);
      return json(Object.assign({}, f, { saldo: fiadoSaldo(p.id) }));
    }
    if (ruta === '/rest/v1/rpc/fiado_abonar') {
      const p = cuerpo.p; S.abonos = (S.abonos || []).concat([p]);
      const ya = (S.fiadoMovs || []).find(m => m.id === p.id); if (ya) return json(Object.assign({}, ya, { repetido: true, saldo: fiadoSaldo(ya.cliente) }));
      const [u, err] = quien(p.us, p.pase, false); if (err) return prohibido(err);
      const debe = fiadoSaldo(p.cliente);
      if (p.monto > debe) return error400('Debe $' + debe.toLocaleString('es-CL') + ': el abono no puede ser mayor.');
      const m = { id: p.id, cliente: p.cliente, tipo: 'abono', monto: p.monto, medio: p.medio, us_nom: u.nom, nota: p.nota || null, t: new Date().toISOString(), anulado: false };
      if (p.medio === 'efectivo') { S.movs = S.movs || []; S.movs.push({ id: 'f:' + p.id, caja: p.caja || 'principal', tipo: 'ingreso', motivo: 'fiado', monto: p.monto, nota: 'Abono', us: u.id, us_nom: u.nom, t: m.t, anulado: false }); m.caja_mov = 'f:' + p.id; }
      S.fiadoMovs.push(m);
      return json(Object.assign({}, m, { repetido: false, saldo: debe - p.monto }));
    }
    if (ruta === '/rest/v1/rpc/fiado_abono_anular') {
      const p = cuerpo.p; const [, err] = quien(p.us, p.pase, true); if (err) return prohibido(err);
      const m = S.fiadoMovs.find(x => x.id === p.id); m.anulado = true;
      if (m.caja_mov) S.movs.find(x => x.id === m.caja_mov).anulado = true;
      return json(Object.assign({}, m, { saldo: fiadoSaldo(m.cliente) }));
    }
    if (ruta === '/rest/v1/rpc/pos_mas_vendidos') { S.pedidosMasV = (S.pedidosMasV || 0) + 1; return json((S.masVendidos || []).map(pid => ({ pid, n: 1, cant: 1 }))); }
    if (ruta === '/rest/v1/rpc/pos_informe') {   // informe de ventas: datos de ejemplo según el periodo pedido
      const p = cuerpo.p; S.informes = (S.informes || []).concat([p]);
      { const [, err] = quien(p.us, p.pase, true); if (err) return prohibido(err); }
      const d0 = new Date(p.desde + 'T12:00:00'), d1 = new Date(p.hasta + 'T12:00:00'), dias = Math.round((d1 - d0) / 864e5) + 1, pd = [];
      for (let i = 0; i < dias; i++) { const d = new Date(d0); d.setDate(d.getDate() + i); const v = i % 3 === 1 ? 0 : 2 + (i % 4); pd.push({ d: d.toISOString().slice(0, 10), ventas: v, total: v * 4500 }); }
      const total = pd.reduce((a, x) => a + x.total, 0), ventas = pd.reduce((a, x) => a + x.ventas, 0), f = total / 100000;
      const prods = Array.from({ length: 14 }, (_, i) => ({ pid: 'x' + i, nom: 'Producto ' + (i + 1), cod: '78' + i, unidades: i === 13 ? 500 : 20 - i, total: Math.round((14 - i) * 1000 * f + 1), ventas: 3 }));
      return json(p.caja === 'k2' ? { desde: p.desde, hasta: p.hasta, dias, caja: 'k2', totales: { ventas: 0, total: 0, unidades: 0, descuento: 0, exento: 0, anuladas: 0, anulado_total: 0 }, anterior: { total: 0, ventas: 0 }, por_dia: [], por_hora: [], por_medio: [], por_vendedor: [], por_caja: [], productos: [], productos_n: 0, por_familia: [] } : {
        desde: p.desde, hasta: p.hasta, dias, caja: p.caja || null,
        totales: { ventas, total, unidades: 321, descuento: 1500, exento: 4000, anuladas: 1, anulado_total: 990 },
        anterior: { desde: '2000-01-01', hasta: '2000-01-07', ventas: 10, total: Math.round(total / 1.25) },
        por_dia: pd, por_hora: Array.from({ length: 24 }, (_, h) => ({ h, ventas: h >= 9 && h <= 20 ? (h === 18 ? 9 : 2) : 0, total: h >= 9 && h <= 20 ? (h === 18 ? 40000 : 9000) : 0 })),
        por_medio: [{ medio: 'efectivo', ventas: 10, total: Math.round(total * 0.6) }, { medio: 'debito', ventas: 6, total: total - Math.round(total * 0.6) }],
        por_vendedor: [{ us: 'adm1', nom: 'Cristobal', ventas: 9, total: Math.round(total * 0.7), descuento: 1500 }, { us: 'emp1', nom: 'Ana', ventas: 7, total: total - Math.round(total * 0.7), descuento: 0 }],
        por_caja: [{ caja: 'principal', nom: 'Caja 1', ventas: 12, total: Math.round(total * 0.8) }, { caja: 'k2', nom: 'Caja 2', ventas: 4, total: total - Math.round(total * 0.8) }],
        productos: prods, productos_n: 14, por_familia: [{ fam: 'Bebidas', total: Math.round(total * 0.5), unidades: 200 }, { fam: 'Galletas', total: total - Math.round(total * 0.5), unidades: 121 }] });
    }
    if (ruta === '/rest/v1/rpc/pos_resumen') {
      const ok = S.ventas.filter(v => v.estado === 'ok'), por = {};
      for (const v of ok) { por[v.p.medio] = por[v.p.medio] || { ventas: 0, total: 0 }; por[v.p.medio].ventas++; por[v.p.medio].total += v.res.total; }
      return json({ ventas: ok.length, total: ok.reduce((s, v) => s + v.res.total, 0), anuladas: 0, anulado_total: 0, por_medio: por, productos: [] });
    }
    if (ruta === '/rest/v1/ventas' && url.searchParams.get('caja')) {   // comprobantes del turno abierto de una caja
      const cj = url.searchParams.get('caja').replace('eq.', ''); S.ventasCaja = cj;
      return json(S.ventas.filter(v => !v.cierre && (v.p.caja || 'principal') === cj).map(v => ({ id: v.id, numero: v.res.numero, t: v.res.t, total: v.res.total, descuento: 0, medio: v.p.medio, us_nom: v.p.us_nom, estado: v.estado,
        venta_items: (v.p.items || []).map((i, n) => ({ n: n + 1, nom: i.nom, cant: i.cant, pre: i.pre, subtotal: Math.round(i.pre * i.cant) })) })).reverse());
    }
    if (ruta === '/rest/v1/ventas' && (url.searchParams.get('id') || '').startsWith('in.')) {   // productos de las compras del fiado (Caja 1.67)
      const ids = url.searchParams.get('id').replace(/^in\.\(|\)$/g, '').split(',').map(x => decodeURIComponent(x.replace(/^"|"$/g, '')));
      S.pedidosDetalle = (S.pedidosDetalle || 0) + 1;
      return json(S.ventas.filter(v => ids.includes(v.id)).map(v => ({ id: v.id, venta_items: v.p.items.map((i, n) => ({ n: n + 1, nom: i.nom, cant: i.cant, pre: i.pre, subtotal: Math.round(i.pre * i.cant), devuelto: i.devuelto || 0 })) })));
    }
    if (ruta === '/rest/v1/ventas') return json(S.ventas.map(v => ({ id: v.id, numero: v.res.numero, t: v.res.t, total: v.res.total, descuento: v.res.descuento || 0, promo: v.res.promo || 0, promos: v.p.promos || null, desc_aut_nom: v.res.desc_aut_nom || null, nota: v.p.nota || null, medio: v.p.medio, recibido: v.p.recibido, vuelto: v.res.vuelto, redondeo: v.res.redondeo || 0, us_nom: v.p.us_nom, estado: v.estado,
      fiado_nom: v.p.fiado ? v.p.fiado.nom : null, devuelto: v.devuelto || 0,
      venta_items: v.p.items.map((i, n) => ({ n: n + 1, pid: i.pid || null, nom: i.nom, cant: i.cant, pre: i.pre, subtotal: Math.round(i.pre * i.cant), exento: !!i.exento, devuelto: i.devuelto || 0,
        pre_orig: i.pre_orig != null ? i.pre_orig : null, pre_aut_nom: i.pre_aut_nom || null })) })).reverse());
    const cajaDe = v => v.p.caja || 'principal';
    const nomCaja = id => ((S.cajas || []).find(c => c.id === id) || {}).nom || (id === 'principal' ? 'Caja 1' : id);
    if (ruta === '/rest/v1/pos_cajas') return json(S.cajas || []);
    if (ruta === '/rest/v1/guia_precios') { S.consultasPrecios = (S.consultasPrecios || 0) + 1; return S.guiaPrecios ? json(S.guiaPrecios) : route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"no existe"}' }); }
    if (ruta === '/rest/v1/producto_codigos') return S.codigos ? json(S.codigos.filter(c => !c.del)) : json({ message: 'no existe' }, 404);
    if (ruta === '/rest/v1/rpc/pos_codigo_guardar') {
      const p = cuerpo.p; S.codigos = S.codigos || []; S.codigosGuardados = (S.codigosGuardados || []).concat([p]);
      { const [, err] = quien(p.us, p.pase, true); if (err) return prohibido(err); }
      let c = S.codigos.find(x => x.cod === p.cod);
      if (p.del) { if (!c) return json({ code: '22023', message: 'Ese código no existe.' }, 400); c.del = true; return json(Object.assign({}, c)); }
      const dueño = S.productos.find(x => x.cod === p.cod && !x.del);
      if (dueño) return json({ code: '23505', message: 'Ese código ya es el código principal de "' + dueño.nom + '".' }, 409);
      if (c && !c.del && c.pid !== p.pid) return json({ code: '23505', message: 'Ese código ya está en otro producto.' }, 409);
      if (!c) { c = { cod: p.cod }; S.codigos.push(c); }
      Object.assign(c, { pid: p.pid, nom: p.nom || null, pre: p.pre, cant: p.cant || 1, del: false });
      return json(Object.assign({}, c));
    }
    if (ruta === '/rest/v1/rpc/pos_caja_guardar') {
      const p = cuerpo.p; S.cajasGuardadas = (S.cajasGuardadas || []).concat([p]); S.cajas = S.cajas || [];
      { const [, err] = quien(p.us, p.pase, true); if (err) return prohibido(err); }
      const id = p.id || 'caja' + (S.cajas.length + 1), c = S.cajas.find(x => x.id === id) || { id, nom: nomCaja(id), del: false };
      if (p.nom) c.nom = p.nom; if (p.del) c.del = true; if (!S.cajas.includes(c)) S.cajas.push(c);
      return json(Object.assign({}, c));
    }
    // Ingresos y egresos de efectivo
    const movsDe = (caja, cierre) => (S.movs || []).filter(m => !m.anulado && (cierre ? m.cierre === cierre : !m.cierre && (m.caja || 'principal') === caja));
    // Caja 1.64: solo los de medio 'caja' cuentan en el efectivo; los otros van en `fuera` (S.sinMedio = base sin la columna medio)
    const conMovs = (d, todos) => { const l = todos.filter(m => (m.medio || 'caja') === 'caja'), f = todos.filter(m => (m.medio || 'caja') !== 'caja' && m.motivo !== 'guia'), g = todos.filter(m => m.motivo === 'guia');
      const sumG = md => g.filter(m => m.medio === md).reduce((a, m) => a + m.monto, 0);   // pagos de guías (Caja 1.68)
      Object.assign(d, { guias: sumG('caja'), guias_debito: sumG('debito'), guias_credito: sumG('credito'), guias_transf: sumG('transferencia'), guias_l: g.map(m => Object.assign({}, m)) });
      Object.assign(d, { ingresos: l.filter(m => m.tipo === 'ingreso').reduce((a, m) => a + m.monto, 0),
      egresos: l.filter(m => m.tipo === 'egreso').reduce((a, m) => a + m.monto, 0), proveedores: l.filter(m => m.motivo === 'proveedor').reduce((a, m) => a + m.monto, 0),
      retiros: l.filter(m => m.motivo === 'retiro').reduce((a, m) => a + m.monto, 0), movs: l.map(m => Object.assign({}, m)) });
      if (!S.sinMedio) Object.assign(d, { a_chica: l.filter(m => m.motivo === 'chica').reduce((a, m) => a + m.monto, 0), fuera: f.map(m => Object.assign({}, m)),
        fuera_chica: f.filter(m => m.medio === 'chica').reduce((a, m) => a + m.monto, 0), fuera_transf: f.filter(m => m.medio === 'transferencia').reduce((a, m) => a + m.monto, 0) });
      if (!S.sinMedio && !S.sinOtro) d.fuera_otro = f.filter(m => m.medio === 'otro').reduce((a, m) => a + m.monto, 0);   // Caja 1.65 (S.sinOtro = base de la 1.64)
      return d; };
    const chicaSaldoS = () => (S.chica || []).filter(x => !x.anulado).reduce((a, x) => a + x.monto, 0) - (S.movs || []).filter(m => !m.anulado && m.medio === 'chica').reduce((a, m) => a + m.monto, 0);
    const enCaja = caja => { const u = S.cierres.filter(c => (c.caja || 'principal') === caja).slice(-1)[0];
      const d = conMovs(turnoSimulado(S.ventas.filter(v => !v.cierre && cajaDe(v) === caja)), movsDe(caja));
      return (u ? u.deja : 0) + d.efectivo + d.ingresos - d.egresos - devsDe(caja).reduce((a, x) => a + x.efectivo, 0); };
    const devsDe = (caja, cierre) => (S.devs || []).filter(x => cierre ? x.cierre === cierre : !x.cierre && x.caja === caja);
    const conDevs = (d, l) => Object.assign(d, { devoluciones: d.devoluciones + l.length, devoluciones_total: d.devoluciones_total + l.reduce((a, x) => a + x.monto, 0),
      devoluciones_efectivo: d.devoluciones_efectivo + l.reduce((a, x) => a + x.efectivo, 0), parciales: l.length });
    if (ruta === '/rest/v1/rpc/caja_chica_datos') {
      if (S.sinMedio) return json({ code: 'PGRST202', message: 'Could not find the function public.caja_chica_datos' }, 404);
      const l = (S.chica || []).map(x => Object.assign({}, x)).concat((S.movs || []).filter(m => m.medio === 'chica').map(m => ({ id: m.id, tipo: 'pago', monto: m.monto, proveedor: m.proveedor, nota: m.nota, us_nom: m.us_nom, t: m.t, anulado: m.anulado })));
      return json({ saldo: chicaSaldoS(), movs: l.sort((a, b) => String(b.t).localeCompare(String(a.t))) });
    }
    if (ruta === '/rest/v1/rpc/caja_chica_mov') {
      const p = cuerpo.p; S.chica = S.chica || []; S.chicaRecibidos = (S.chicaRecibidos || []).concat([p]);
      { const [, err] = quien(p.us, p.pase, true); if (err) return prohibido(err); }
      const ya = S.chica.find(x => x.id === p.id); if (ya) return json(Object.assign({}, ya, { repetido: true, saldo: chicaSaldoS() }));
      const u = S.usuarios.find(x => x.id === p.us) || {};
      let monto = p.monto;
      if (p.tipo === 'ajuste') { monto = p.contado - chicaSaldoS(); if (!monto) return json({ cuadra: true, saldo: chicaSaldoS() }); }
      if (p.de_caja) {
        const hay = enCaja(p.de_caja); if (monto > hay) return json({ code: '22023', message: 'No hay suficiente efectivo en la caja: hay $' + hay.toLocaleString('es-CL') + '.' }, 400);
        S.movs = S.movs || []; S.movs.push({ id: 'cc:' + p.id, caja: p.de_caja, tipo: 'egreso', motivo: 'chica', medio: 'caja', monto, nota: p.nota || null, us: p.us, us_nom: u.nom, t: new Date().toISOString(), anulado: false });
      }
      const x = { id: p.id, tipo: p.tipo, monto, caja: p.de_caja || null, caja_mov: p.de_caja ? 'cc:' + p.id : null, nota: p.nota || null, us_nom: u.nom, t: new Date().toISOString(), anulado: false };
      S.chica.push(x); return json(Object.assign({}, x, { repetido: false, saldo: chicaSaldoS() }));
    }
    if (ruta === '/rest/v1/rpc/caja_chica_anular') {
      const p = cuerpo.p; { const [, err] = quien(p.us, p.pase, true); if (err) return prohibido(err); }
      const x = (S.chica || []).find(y => y.id === p.id);
      if (x.monto > 0 && chicaSaldoS() - x.monto < 0) return json({ code: '22023', message: 'No se puede anular: sin esa carga la caja chica quedaría con menos de $0 (ya se pagó con ella).' }, 400);
      x.anulado = true; if (x.caja_mov) S.movs.find(m => m.id === x.caja_mov).anulado = true;
      return json(Object.assign({}, x, { saldo: chicaSaldoS() }));
    }
    // Devoluciones parciales (Caja 1.42): mismo cálculo que pos_devolver
    if (ruta === '/rest/v1/pos_devoluciones' && m === 'GET') {
      const vid = (url.searchParams.get('venta_id') || '').replace('eq.', '');
      return json((S.devs || []).filter(d => !vid || d.venta_id === vid).map(d => Object.assign({}, d)));
    }
    if (ruta === '/rest/v1/rpc/pos_devolver') {
      const p = cuerpo.p; S.devs = S.devs || []; S.devsRecibidas = (S.devsRecibidas || []).concat([p]);
      const ya = S.devs.find(d => d.id === p.id); if (ya) return json(Object.assign({}, ya, { repetida: true }));
      const [yo, err] = quien(p.us, p.pase, false); if (err) return prohibido(err);
      let aut = yo && yo.rol === 'admin' ? yo : null;
      if (!aut && p.aut_pase) { const u = dePase(p.aut_pase); aut = u && u.rol === 'admin' ? u : null; }
      else if (!aut && !S.estricto) aut = S.usuarios.find(u => u.rol === 'admin' && !u.del && u.id === p.aut);
      if (!aut) return json({ code: '42501', message: 'Una devolución necesita la autorización de un administrador.' }, 403);
      if (!p.mot) return error400('Indica el motivo de la devolución.');
      const v = S.ventas.find(x => x.id === p.venta_id), its = v.p.items, bruto = its.reduce((a, i) => a + Math.round(i.pre * i.cant), 0), tot = v.res.total;
      let monto = 0; const items = [];
      for (const x of p.items) {
        const i = its[x.n - 1];
        if (x.cant > i.cant - (i.devuelto || 0) + 1e-9) return error400('De "' + i.nom + '" quedan ' + (i.cant - (i.devuelto || 0)) + ' por devolver.');
        const mm = Math.round(Math.round(i.pre * i.cant) * tot / bruto * x.cant / i.cant); monto += mm;
        items.push({ n: x.n, pid: i.pid || null, nom: i.nom, cant: x.cant, monto: mm });
      }
      const nuevos = its.map((i, k) => (i.devuelto || 0) + ((p.items.find(x => x.n === k + 1) || {}).cant || 0));
      if (its.every((i, k) => nuevos[k] >= i.cant - 1e-9)) monto = tot - (v.devuelto || 0);
      const efe = monto;
      if (efe > enCaja(p.caja || 'principal')) return error400('No hay suficiente efectivo en la caja: hay $' + enCaja(p.caja || 'principal').toLocaleString('es-CL') + '.');
      its.forEach((i, k) => { i.devuelto = nuevos[k]; }); v.devuelto = (v.devuelto || 0) + monto;
      const d = { id: p.id, numero: S.devs.length + 1, venta_id: v.id, venta_num: v.res.numero, t: new Date().toISOString(), caja: p.caja || 'principal', monto, efectivo: efe, fiado: 0,
                  items, mot: p.mot, us: yo.id, us_nom: yo.nom, aut: aut.id, aut_nom: aut.nom, cierre: null };
      S.devs.push(d); return json(Object.assign({}, d, { venta_devuelto: v.devuelto, venta_total: tot }));
    }
    if (ruta === '/rest/v1/rpc/pos_caja_mov') {
      const p = cuerpo.p; S.movs = S.movs || []; S.movLlamadas = (S.movLlamadas || 0) + 1;
      const ya = S.movs.find(m => m.id === p.id); if (ya) return json(Object.assign({}, ya, { repetido: true }));
      S.movsRecibidos = (S.movsRecibidos || []).concat([p]);
      if (p.pase || S.estricto) { const [, err] = quien(p.us, p.pase, false); if (err) return prohibido(err); }
      if (!(p.monto > 0)) return json({ code: '22023', message: 'Indica un monto mayor que cero.' }, 400);
      if (p.motivo === 'proveedor' && !p.proveedor) return json({ code: '22023', message: 'Indica a qué proveedor se le pagó.' }, 400);
      const medio = S.sinMedio ? 'caja' : p.medio || 'caja';
      if (medio !== 'caja' && p.motivo !== 'proveedor' && p.motivo !== 'guia') return json({ code: '22023', message: 'Solo un pago a proveedor se puede hacer por transferencia u otros.' }, 400);
      let gg = null, gpag = 0;   // pago de guía (Caja 1.68): mismo control que pos_caja_mov
      if (p.motivo === 'guia') {
        if (!['despacho', 'consignacion'].includes(p.guia_tipo) || !(p.guia_num > 0)) return error400('Indica el tipo y el número de la guía.');
        const tx = (p.guia_tipo === 'consignacion' ? 'consignación' : 'guía de despacho') + ' N° ' + p.guia_num;
        gg = (S.guiasPago || []).find(x => x.tipo === p.guia_tipo && x.numero === p.guia_num) || null;
        if (gg) {
          gpag = (S.movs || []).filter(m => !m.anulado && m.guia_id === gg.id).reduce((a, m) => a + m.monto, 0);
          if (!p.sin_red && gg.estado === 'anulada') return error400('La ' + tx + ' está anulada.');
          if (!p.sin_red && gpag + p.monto > gg.total) return error400('La ' + tx + ' es por $' + gg.total.toLocaleString('es-CL') + ': falta $' + (gg.total - gpag).toLocaleString('es-CL') + '.');
        } else if (!p.sin_red && !S.sinGuias) return error400('No se encontró la ' + tx + ' en Guías. Revisa el número y el tipo.');
      }
      if (medio === 'otro' && !(p.nota || '').trim()) return json({ code: '22023', message: 'Con «Otros», escribe en la nota de dónde salió la plata.' }, 400);
      if (medio === 'chica' && !p.sin_red && p.monto > chicaSaldoS()) return json({ code: '22023', message: 'No alcanza la caja chica: tiene $' + chicaSaldoS().toLocaleString('es-CL') + '.' }, 400);
      if (p.motivo !== 'ingreso' && p.motivo !== 'guia' && medio === 'caja' && !p.sin_red) {
        const hay = enCaja(p.caja || 'principal');
        if (p.monto > hay) return json({ code: '22023', message: 'No hay suficiente efectivo en la caja: hay $' + hay.toLocaleString('es-CL') + '.' }, 400);
      }
      let aut = null;
      if (p.motivo === 'retiro') {
        if (p.aut_pase) { const u = dePase(p.aut_pase); aut = u && u.rol === 'admin' ? u : null; }
        else if (!S.estricto) aut = S.usuarios.find(u => u.rol === 'admin' && !u.del && u.id === (p.aut || p.us));
        if (!aut) return json({ code: '42501', message: 'Un retiro de caja necesita la autorización de un administrador.' }, 403);
      }
      const m = { id: p.id, caja: p.caja || 'principal', tipo: p.motivo === 'ingreso' || p.motivo === 'guia' ? 'ingreso' : 'egreso', motivo: p.motivo, medio, monto: p.monto,
                  proveedor: p.proveedor || null, nota: p.nota || null, us: p.us, us_nom: p.us_nom, aut: aut ? aut.id : null, aut_nom: aut ? aut.nom : null,
                  t: new Date(p.t || Date.now()).toISOString(), anulado: false };
      if (p.motivo === 'guia') Object.assign(m, { guia_id: gg ? gg.id : null, guia_tipo: p.guia_tipo, guia_num: p.guia_num, guia_cli: (gg && gg.cli_nom) || p.guia_cli || null });
      const pagada = !!gg && gg.tipo === 'consignacion' && gpag + p.monto >= gg.total;
      if (pagada) gg.pago = 'pagada';
      S.movs.push(m); return json(Object.assign({}, m, { repetido: false }, p.motivo === 'guia' ? { guia: { existe: !!gg, total: gg && gg.total, pagado: gpag + p.monto, pagada } } : {}));
    }
    if (ruta === '/rest/v1/rpc/pos_guia_buscar') {
      const p = cuerpo.p || {}; S.guiaBuscadas = (S.guiaBuscadas || []).concat([p]);
      const pag = g => (S.movs || []).filter(m => !m.anulado && m.guia_id === g.id).reduce((a, m) => a + m.monto, 0);
      const con = g => Object.assign({}, g, { pagado: pag(g), falta: Math.max(g.total - pag(g), 0) });
      if (p.numero) { const g = (S.guiasPago || []).find(x => x.tipo === p.tipo && x.numero === Number(p.numero)); return json({ guias: !S.sinGuias, guia: g ? con(g) : null }); }
      return json({ guias: !S.sinGuias, lista: (S.guiasPago || []).filter(g => g.estado === 'activa' && g.total > pag(g) && (g.tipo === 'despacho' || g.pago === 'pendiente')).map(con) });
    }
    if (ruta === '/rest/v1/rpc/pos_caja_mov_anular') {
      const p = cuerpo.p;
      { const [, err] = quien(p.us, p.pase, true); if (err) return prohibido(err); }
      const m = (S.movs || []).find(x => x.id === p.id); m.anulado = true; return json(Object.assign({}, m));
    }
    if (ruta === '/rest/v1/rpc/pos_caja') {
      const caja = cuerpo && cuerpo.p_caja || 'principal'; S.cajaPedida = caja;
      const u = S.cierres.filter(c => (c.caja || 'principal') === caja).slice(-1)[0];
      const ids = ['principal'].concat((S.cajas || []).filter(c => !c.del).map(c => c.id));
      return json({ caja, nom: nomCaja(caja), en_caja: enCaja(caja), abierta: conDevs(conMovs(turnoSimulado(S.ventas.filter(v => !v.cierre && cajaDe(v) === caja)), movsDe(caja)), devsDe(caja)),
                    ultimo: u ? { id: u.id, numero: u.numero, hasta: u.hasta, deja: u.deja, us_nom: u.us_nom, rev_t: u.rev_t || null, rev_us_nom: u.rev_us_nom || null,
                                  rev_esperado: u.rev_esperado, rev_contado: u.rev_contado, rev_nota: u.rev_nota || null } : null,
                    cajas: ids.map(id => ({ id, nom: nomCaja(id), abierta: turnoSimulado(S.ventas.filter(v => !v.cierre && cajaDe(v) === id)) })) });
    }
    if (ruta === '/rest/v1/rpc/pos_revisar') {
      const p = cuerpo.p, caja = p.caja || 'principal', u = S.cierres.filter(c => (c.caja || 'principal') === caja).slice(-1)[0];
      if (p.pase || S.estricto) { const [, err] = quien(p.us, p.pase, false); if (err) return prohibido(err); }
      S.revisiones = (S.revisiones || 0) + 1;
      if (!u || u.id !== p.cierre) return error400('Hubo otro cierre de esta caja. Vuelve a abrir la revisión.');
      const r = x => ({ id: x.id, rev_t: x.rev_t, rev_us_nom: x.rev_us_nom, rev_esperado: x.rev_esperado, rev_contado: x.rev_contado, rev_nota: x.rev_nota });
      if (u.rev_t) return json(Object.assign(r(u), { repetido: true }));
      const esp = enCaja(caja);
      if (p.contado !== esp && !p.nota) return error400('La caja no cuadra: escribe una nota con lo que pasó.');
      Object.assign(u, { rev_t: new Date().toISOString(), rev_us: p.us, rev_us_nom: p.us_nom, rev_esperado: esp, rev_contado: p.contado, rev_nota: p.nota || null });
      return json(Object.assign(r(u), { repetido: false }));
    }
    if (ruta === '/rest/v1/rpc/pos_cerrar') {
      const p = cuerpo.p; let c = S.cierres.find(x => x.id === p.id), repetido = !!c;
      if (!c && (p.pase || S.estricto)) { const [, err] = quien(p.us, p.pase, false); if (err) return prohibido(err); }
      if (!c) {
        const caja = p.caja || 'principal', ab = S.ventas.filter(v => !v.cierre && cajaDe(v) === caja), lm = movsDe(caja);
        const ld = devsDe(caja), d = conDevs(conMovs(turnoSimulado(ab), lm), ld), esp = p.fondo + d.efectivo - d.devoluciones_efectivo + d.ingresos - d.egresos;
        ld.forEach(x => { x.cierre = p.id; });
        ab.forEach(v => { v.cierre = p.id; }); (S.movs || []).filter(m => !m.cierre && (m.caja || 'principal') === caja).forEach(m => { m.cierre = p.id; });
        c = { id: p.id, numero: S.cierres.length + 1, desde: d.desde, hasta: new Date().toISOString(), ventas: d.ventas, total: d.total,
              efectivo: d.efectivo, devol_efectivo: d.devoluciones_efectivo, ingresos: d.ingresos, egresos: d.egresos, fondo: p.fondo, esperado: esp, contado: p.contado, diferencia: p.contado - esp,
              deja: p.deja, us: p.us, us_nom: p.us_nom, nota: p.nota || null, detalle: d, caja, caja_nom: nomCaja(caja) };
        S.cierres.push(c); S.llamadasCierre = (S.llamadasCierre || 0) + 1;
        if (S.cortarCierre) { S.cortarCierre = false; return route.abort('connectionreset'); } // se guardó, pero la respuesta no llegó
      }
      return json(Object.assign({}, c, { repetido }));
    }
    if (ruta === '/rest/v1/pos_cierres') { const f = (url.searchParams.get('caja') || '').replace('eq.', ''); S.filtroCierres = f; return json(S.cierres.filter(c => !f || (c.caja || 'principal') === f).slice().reverse()); }
    if (ruta === '/rest/v1/rpc/pos_anular') { const [, err] = quien(cuerpo.p_us, cuerpo.p_pase, true); if (err) return prohibido(err); const v = S.ventas.find(x => x.id === cuerpo.p_id); v.estado = 'anulada'; S.anulada = cuerpo; return json({ estado: 'anulada' }); }
    return json({ message: 'ruta no simulada: ' + m + ' ' + ruta }, 404);
  });
}

const visible = async (page, sel) => page.locator(sel).first().isVisible();
const texto = async (page, sel) => (await page.locator(sel).first().textContent()) || '';
const foto = async (page, nombre) => { if (FOTOS) { fs.mkdirSync(path.join(__dirname, CAPT), { recursive: true }); await page.screenshot({ path: path.join(__dirname, CAPT, nombre + '.png'), animations: 'disabled' }); } };
const esperar = ms => new Promise(r => setTimeout(r, ms));

async function ingresar(page) {
  await page.fill('#lCorreo', 'negocio@prueba.cl'); await page.fill('#lClave', 'clave123'); await page.click('#fLogin button');
  await page.waitForSelector('#pPin:not(.oculto)');
}
async function pin(page, nombre, clave) {
  await page.click('#pinUsuarios button:has-text("' + nombre + '")');
  for (const d of clave) await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk');
  // Después del PIN se abre el Inicio: para las pruebas de venta se entra a "Vender" (pruebaInicio prueba el Inicio)
  await page.waitForFunction(() => { const a = document.getElementById('pinAviso').textContent.trim();
    return !document.getElementById('pInicio').classList.contains('oculto') || (a && a !== 'Comprobando…'); }, null, { timeout: 8000 }).catch(() => {});
  if (await page.isVisible('#rOk')) return;   // después de un cierre: primero se revisa la caja (revisar)
  if (await page.isVisible('#pInicio')) await page.click('#iVender');
}
// Revisión de la caja al empezar el turno: cuenta y confirma
async function revisar(page, contado, nota) {
  await page.waitForSelector('#rOk');
  await page.fill('#rCont', String(contado)); if (nota) await page.fill('#rNota', nota);
  await page.click('#rOk'); await page.waitForFunction(() => !document.getElementById('rOk'));
}

// Recargar la app: siempre pide primero quién atiende; entra con el mismo usuario que estaba (o el indicado) y va a Vender.
// Autorizar con el PIN de un administrador: espera la respuesta del servidor (el botón se desactiva mientras tanto)
async function clicAut(page, sel) { await page.click(sel); await page.waitForFunction(s => !document.querySelector(s) || !document.querySelector(s).disabled, sel); }
const PINES = { Cristobal: '1234', Ana: '5555' };
async function recargarVenta(page, nombre) {
  nombre = nombre || await page.evaluate(() => usuario && usuario.nom) || 'Cristobal';
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)', { timeout: 15000 });
  await pin(page, nombre, PINES[nombre]);
  if (await page.isVisible('#pInicio')) await page.click('#iVender');
  await page.waitForSelector('#pVenta:not(.oculto)');
}

// Revisa que unos bytes sean un PNG / PDF bien formados.
function infoPNG(b) { return b.slice(1, 4).toString() === 'PNG' ? { ancho: b.readUInt32BE(16), alto: b.readUInt32BE(20) } : null; }
function pdfValido(b) {
  const s = b.toString('latin1'), m = s.match(/startxref\n(\d+)\n%%EOF\n$/);
  if (!s.startsWith('%PDF-1.4') || !m || !s.slice(+m[1]).startsWith('xref\n0 6')) return false;
  const offs = s.slice(+m[1]).split('\n').slice(3, 8).map(l => +l.slice(0, 10));
  return offs.every((o, i) => s.slice(o).startsWith((i + 1) + ' 0 obj')) && /\/MediaBox \[0 0 226\.77 [\d.]+\]/.test(s) && s.includes('/DCTDecode');
}

async function pruebaPC(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);

  // Cuenta del negocio
  ok(await visible(page, '#pLogin'), 'sin sesión se pide la cuenta del negocio');
  await page.fill('#lCorreo', 'negocio@prueba.cl'); await page.fill('#lClave', 'mala'); await page.click('#fLogin button');
  await page.waitForFunction(() => document.getElementById('lAviso').textContent);
  ok((await texto(page, '#lAviso')).includes('incorrectos'), 'contraseña mala: avisa "Correo o contraseña incorrectos"');
  await page.fill('#lClave', 'clave123'); await page.click('#fLogin button');
  await page.waitForSelector('#pPin:not(.oculto)');
  ok(!(await page.evaluate(() => localStorage.getItem('pos.ses.v1'))).includes('clave123'), 'la contraseña no se guarda en el equipo');
  const nombres = await page.locator('#pinUsuarios button').allTextContents();
  ok(nombres.length === 2 && nombres.join().includes('Cristobal') && nombres.join().includes('Ana'), 'muestra los usuarios del inventario (sin la fila de recuperación)');

  // PIN
  await pin(page, 'Cristobal', '9999');
  await page.waitForFunction(() => document.getElementById('pinAviso').textContent);
  ok((await texto(page, '#pinAviso')).startsWith('PIN incorrecto'), 'PIN incorrecto: avisa y no entra');
  await page.click('#pinVolver'); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pVenta:not(.oculto)');
  ok(true, 'PIN correcto (mismo cálculo que la app de inventario): entra a la caja');
  await foto(page, 'pc-1-caja');
  ok((await page.locator('#zProductos .prod').count()) === 3, 'lista los 3 productos vivos (no el borrado)');
  ok((await texto(page, '#zRapidos')).includes('Pan'), 'muestra los botones rápidos de la nube');

  // Buscar y agregar
  await page.fill('#q', 'galleta');
  ok((await page.locator('#zProductos .prod').count()) === 1, 'buscar "galleta" encuentra 1 producto');
  await page.click('#zProductos .prod'); await page.click('#zProductos .prod');
  ok((await page.locator('#items .item').count()) === 1 && (await texto(page, '#items output')) === '2', 'tocar 2 veces suma cantidad en la misma línea');
  // Pistola USB: código + Enter en el buscador
  await page.fill('#q', '7801234567890'); await page.press('#q', 'Enter');
  ok((await page.locator('#items .item').count()) === 2 && (await page.inputValue('#q')) === '', 'código de barras + Enter agrega el producto y limpia el buscador');
  // Pistola USB con el foco fuera del buscador
  await page.click('#hNeg');
  await page.keyboard.type('7801234567890', { delay: 5 }); await page.keyboard.press('Enter');
  ok((await page.locator('#items .item').first().locator('output').textContent()) === '2' || (await page.locator('#items output').allTextContents()).includes('2'),
     'la pistola funciona aunque el buscador no tenga el foco');
  // Botón rápido por kilo: por defecto pide el precio que marca la pesa
  await page.click('#zRapidos .rapidos button');
  ok(await visible(page, '#aMonto') && !(await visible(page, '#aCant')), 'kilo: por defecto pide el precio de la pesa');
  await page.click('#aModo [data-md="kg"]');
  ok(await visible(page, '#aCant') && !(await visible(page, '#aMonto')), 'kilo: "Por peso" pide los kilos');
  await page.fill('#aCant', '0,5'); await page.click('#aOk');
  ok((await texto(page, '#items')).includes('Pan') && (await texto(page, '#items')).includes('$1.200'), 'botón Pan por kilo: 0,5 kg × $2.400 = $1.200');
  // Producto por kilo de la lista
  await page.fill('#q', 'queso'); await page.click('#zProductos .prod');
  await page.fill('#aCant', '0,25'); await page.press('#aCant', 'Enter');
  ok((await texto(page, '#items')).includes('$2.250'), 'queso por kilo: 0,25 kg × $9.000 = $2.250');
  ok(await page.evaluate(() => JSON.parse(localStorage.getItem('pos.kgmodo.v1'))) === 'kg', 'kilo: recuerda "Por peso" en el equipo');
  // Por precio: se escribe lo que marca la pesa y la Caja calcula los kilos
  await page.fill('#q', 'queso'); await page.click('#zProductos .prod');
  await page.click('#aModo [data-md="pre"]');
  await page.fill('#aMonto', '1.494');
  ok((await texto(page, '#aSub')).includes('0,166') && (await texto(page, '#aSub')).includes('$1.494'), 'por precio: $1.494 de queso a $9.000 = 0,166 kg ($1.494)');
  await page.press('#aMonto', 'Enter');
  ok((await texto(page, '#items')).includes('0,166 kg') && (await texto(page, '#items')).includes('$1.494'), 'por precio: entra al carro con 0,166 kg y $1.494');
  // La pesa marca el precio de un peso en gramos: para cualquier peso, los kilos calculados dan justo ese monto
  ok(await page.evaluate(() => [2400, 1990, 9000, 1290, 12990, 650].every(p => { for (let g = 1; g <= 5000; g++) { const m = Math.round(p * (g / 1000)); if (Math.round(kgDesdeMonto(m, p) * p) !== m) return false; } return true; })),
     'por precio: los kilos calculados dan justo el monto que marca la pesa');
  ok(await page.evaluate(() => kgDesdeMonto(1500, 9000) === 0.166667 && kgDesdeMonto(0, 9000) === 0
       && [[1500, 9000], [1000, 1900], [999, 1990], [3333, 12990], [50, 2400]].every(([m, p]) => Math.round(kgDesdeMonto(m, p) * p) === m)),
     'por precio: cualquier monto escrito da justo ese monto ($1.500 a $9.000 = 0,166667 kg)');
  // Se piden $1.500 de queso: la línea dice $1.500 (no $1.503)
  await page.fill('#q', 'queso'); await page.click('#zProductos .prod');
  await page.fill('#aMonto', '1.500');
  ok((await texto(page, '#aSub')) === '0,167 kg · $1.500', 'por precio: $1.500 de queso muestra 0,167 kg · $1.500');
  await page.press('#aMonto', 'Enter');
  ok(await page.evaluate(() => carro.some(i => i.cant === 0.166667 && Math.round(i.pre * i.cant) === 1500)), 'por precio: entra al carro con 0,166667 kg = $1.500');
  // Abrir la línea y guardar sin cambiar la cantidad no la cambia
  await page.locator('#items .item', { hasText: '0,167 kg' }).locator('.nom').click();
  await page.click('#eOk');
  ok(await page.evaluate(() => carro.some(i => i.cant === 0.166667)), 'por precio: editar la línea sin cambiar la cantidad deja los $1.500');
  await page.evaluate(() => { carro = carro.filter(i => i.cant !== 0.166667); guardarCarro(); });
  await page.click('#zProductos .prod'); await page.click('#aOk');
  ok((await texto(page, '#aAviso')).includes('precio que marca la pesa'), 'por precio: sin monto avisa');
  await page.click('.ventana button:has-text("Cancelar")');
  // Quitar la línea de prueba del queso por precio
  await page.evaluate(() => { carro = carro.filter(i => !(i.cant === 0.166)); guardarCarro(); guardar('pos.kgmodo.v1', 'kg'); });
  // Código desconocido → venta rápida
  await page.fill('#q', '7800000000000'); await page.press('#q', 'Enter');
  ok(await visible(page, '#vPre'), 'código desconocido: ofrece venta rápida');
  await page.fill('#vNom', 'Chicle'); await page.fill('#vPre', '300'); await page.click('#vOk');
  await page.waitForFunction(() => !document.getElementById('vOk'));
  const total = 2 * 990 + 2 * 1990 + 1200 + 2250 + 300;
  ok((await texto(page, '#cTotal')) === '$' + total.toLocaleString('es-CL'), 'total del carro = ' + total);
  ok(JSON.parse(await page.evaluate(() => localStorage.getItem('pos.carro.v1'))).length === 5, 'el carro se guarda (no se pierde si se cierra la app)');

  // Cobrar en efectivo
  await page.click('#bCobrar');
  ok((await texto(page, '.ventana .grande')) === '$' + total.toLocaleString('es-CL'), 'la ventana de cobro muestra el total');
  await page.fill('#cRec', '5.000');
  ok((await texto(page, '#cVuelto')).includes('Faltan'), 'si el monto no alcanza, avisa cuánto falta');
  await page.fill('#cRec', '20000');
  ok((await texto(page, '#cVuelto')).includes('$' + (20000 - total).toLocaleString('es-CL')), 'calcula el vuelto');
  await foto(page, 'pc-2-cobro');
  await page.click('#cOk');
  await page.waitForFunction(() => document.querySelector('.ventana h2') && document.querySelector('.ventana h2').textContent.includes('registrada'));
  ok((await texto(page, '.ticket')).includes('N° 000001'), 'comprobante N° 000001');
  ok((await texto(page, '.ticket')).includes('11.111.111-1') && (await texto(page, '.ticket')).includes('Gracias por su compra'), 'el comprobante lleva RUT y mensaje del negocio');
  ok((await texto(page, '.ticket')).includes('No válido como boleta'), 'dice que es comprobante interno');
  await foto(page, 'pc-3-comprobante');
  const v1 = S.ventas[0].p;
  ok(v1.medio === 'efectivo' && v1.recibido === 20000 && v1.us === 'adm1' && v1.items.length === 5, 'la venta llega a la base con medio, monto, usuario y productos');
  ok(v1.items.find(i => i.nom === 'Pan').pid === null && v1.items.find(i => i.nom === 'Queso Gauda').cant === 0.25, 'los productos van con id y cantidades correctas');
  ok(S.productos.find(p => p.id === 'p2').stock === 2, 'el stock se descuenta en la base (galletas 4 → 2)');
  ok((await texto(page, '#toast')).includes('Poco stock'), 'avisa poco stock');
  // Comprobante como PDF e imagen: en el PC se descargan
  ok(await visible(page, '#tImagen') && await visible(page, '#tPDF') && await visible(page, '#tImprimir'), 'PC: botones Imagen, PDF e Imprimir');
  let [baja] = await Promise.all([page.waitForEvent('download'), page.click('#tPDF')]);
  const pdf = fs.readFileSync(await baja.path());
  ok(baja.suggestedFilename() === 'Comprobante-000001.pdf' && pdfValido(pdf), 'PC: "PDF" descarga Comprobante-000001.pdf (PDF válido, 80 mm de ancho)');
  [baja] = await Promise.all([page.waitForEvent('download'), page.click('#tImagen')]);
  const png = fs.readFileSync(await baja.path()), ip = infoPNG(png);
  ok(baja.suggestedFilename() === 'Comprobante-000001.png' && ip && ip.ancho === 1080 && ip.alto > 1000, 'PC: "Imagen" descarga un PNG nítido (' + (ip && ip.ancho + '×' + ip.alto) + ')');
  if (FOTOS) fs.writeFileSync(path.join(__dirname, CAPT, 'comprobante.png'), png);
  ok((await texto(page, '#toast')).includes('Descargas'), 'PC: avisa dónde quedó el archivo');
  await page.click('#tNueva');
  ok((await page.locator('#items .item').count()) === 0, 'después de cobrar, el carro queda vacío');

  // Teclas de cobro: F1 efectivo, F2 débito, F3 crédito, F4 transferencia
  await page.keyboard.press('F1');
  ok((await texto(page, '#toast')).includes('Agrega productos') && await page.isHidden('.cobro-medios'), 'teclas: F1 con el carro vacío avisa y no abre el cobro');
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  ok(await visible(page, '#teclasAyuda') && (await texto(page, '#teclasAyuda')).includes('F2 Débito'), 'teclas: en el PC se ve la ayuda bajo Cobrar');
  const medioSel = () => page.evaluate(() => { const b = document.querySelector('.cobro-medios .sel'); return b && b.dataset.m; });
  const foco = () => page.evaluate(() => document.activeElement && document.activeElement.id);
  await page.focus('#q'); await page.keyboard.press('F3'); await page.waitForSelector('.cobro-medios');
  ok((await medioSel()) === 'credito' && (await foco()) === 'cOk', 'teclas: F3 (aun escribiendo en el buscador) abre el cobro en Crédito, listo para Enter');
  ok((await page.locator('.cobro-medios kbd.tecla').count()) === 4 && (await texto(page, '[data-m="transferencia"] kbd')) === 'F4', 'teclas: cada medio muestra su tecla');
  await page.keyboard.press('F1');
  ok((await medioSel()) === 'efectivo' && (await foco()) === 'cRec', 'teclas: F1 en el cobro cambia a Efectivo y pone el cursor en "Recibido"');
  await page.keyboard.press('F4');
  ok((await medioSel()) === 'transferencia', 'teclas: F4 cambia a Transferencia');
  await page.keyboard.press('Escape'); await page.waitForSelector('#ventana.oculto', { state: 'attached' });
  // Sin internet: la venta queda guardada y se envía sola (cobrada solo con el teclado: F2 y Enter)
  S.caido = true;
  await page.keyboard.press('F2'); await page.waitForSelector('.cobro-medios');
  ok((await medioSel()) === 'debito', 'teclas: F2 abre el cobro en Débito');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.estado') && document.querySelector('.estado').textContent.includes('Sin conexión'));
  ok(true, 'sin internet: avisa que la venta quedó guardada');
  ok((await texto(page, '.ticket')).includes('(pendiente)'), 'el comprobante dice "pendiente" mientras no hay número');
  ok((await texto(page, '#hNube')).includes('1 por enviar'), 'el encabezado muestra "1 por enviar"');
  ok(await page.evaluate(() => cola.slice(-1)[0].venta.medio === 'debito'), 'teclas: F2 + Enter cobró con débito');
  S.caido = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => document.querySelector('.ticket') && document.querySelector('.ticket').textContent.includes('000002'));
  ok(true, 'al volver internet se envía sola y recibe N° 000002');
  await page.evaluate(() => enviarCola()); await esperar(200);
  ok(S.ventas.length === 2, 'no se duplica la venta al reintentar');
  await page.click('#tNueva');

  // Venta rechazada por la base (licencia vencida)
  S.licenciaPos = false;
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => document.querySelector('.estado.mal'));
  ok((await texto(page, '.estado.mal')).includes('no está activo'), 'si la base rechaza la venta, se muestra el motivo');
  await page.click('#tRecuperar');
  ok((await page.locator('#items .item').count()) === 1, '"Volver al carro" recupera los productos');
  S.licenciaPos = true;
  await page.click('#cVaciar'); await page.waitForSelector('#cfSi');
  ok(await visible(page, '.dialogo.t-rojo') && (await page.getAttribute('#cfSi', 'class')) === 'peligro', 'confirmar: vaciar el carro se muestra en rojo (acción que borra)');
  await foto(page, 'confirmar'); await page.click('#cfSi');

  // Ventas del día
  await page.click('#hMenu'); await page.waitForSelector('.menu-cab');
  ok((await texto(page, '.menu-cab')).includes('Cristobal') && (await texto(page, '.menu-cab')).includes('Administrador · Caja 1') && await page.isVisible('#mUsuarios'),
     'menú: muestra quién atiende, su rol y la caja; el admin ve Administración');
  await foto(page, 'pc-5-menu');
  await page.click('.menu-cab .ib'); ok(!(await page.isVisible('.menu-cab')), 'menú: la ✕ lo cierra');
  await page.click('#hMenu'); await page.click('#mVentas');
  await page.waitForSelector('.resumen');
  ok((await texto(page, '.resumen')).includes('$' + (total + 1990).toLocaleString('es-CL')), 'ventas del día: total vendido');
  ok((await page.locator('.lista-ventas [data-id]').count()) === 2, 'ventas del día: lista los 2 comprobantes');
  await page.locator('.lista-ventas [data-id]').first().click(); await page.waitForSelector('#vVolver');
  ok(await visible(page, '.comp-est.bien') && await visible(page, '.comp-papel') && (await texto(page, '.comp-montos')).includes('Total'), 'ver venta: mismo diseño que el comprobante (estado, total y papel)');
  await foto(page, 'venta-1-ver');
  if (FOTOS) { await page.setViewportSize({ width: 390, height: 844 }); await esperar(150); await foto(page, 'cel-13-venta'); await page.setViewportSize({ width: 1280, height: 800 }); await esperar(150); }
  await page.click('#vAnular'); await page.waitForSelector('#aMot');
  ok((await texto(page, '.mv-cab')).includes('Anular venta') && (await page.getAttribute('#aSi', 'class')) === 'peligro', 'anular venta: ventana en rojo con el monto');
  await foto(page, 'venta-2-anular');
  await page.fill('#aMot', 'Cliente devolvió'); await page.click('#aSi');
  await page.waitForFunction(() => document.querySelector('.ventana h2') && document.querySelector('.ventana h2').textContent.includes('Ventas del día'));
  ok(S.anulada && S.anulada.p_mot.includes('Cliente devolvió') && S.anulada.p_us === 'adm1', 'el administrador puede anular con motivo');
  await foto(page, 'pc-4-ventas');
  if (FOTOS) { await page.setViewportSize({ width: 390, height: 844 }); await esperar(150); await foto(page, 'cel-6-ventas'); await page.setViewportSize({ width: 1280, height: 800 }); await esperar(150); }
  ok(await page.evaluate(() => ticketFilas({ numero: 1, t: Date.now(), items: [], total: 0, medio: 'efectivo', estado: 'anulada', anul_mot: 'x' })
     .some(f => f.s === '*** VENTA ANULADA ***')), 'la imagen de una venta anulada lleva "*** VENTA ANULADA ***"');
  await page.locator('.lista-ventas [data-id]').first().click();
  [baja] = await Promise.all([page.waitForEvent('download'), page.click('#vPDF')]);
  ok(pdfValido(fs.readFileSync(await baja.path())), 'ventas del día: el comprobante guardado también sale en PDF');
  await page.click('#vVolver'); await page.waitForSelector('.resumen');
  await page.keyboard.press('Escape');

  // Botones rápidos (administrador)
  await page.click('#hMenu'); await page.click('#mBotones'); await page.waitForSelector('#bNuevo');
  ok((await page.locator('.lista-ventas.lp [data-id] .bcol').count()) === 1 && (await texto(page, '.lista-ventas.lp')).includes('Pan'), 'botones rápidos: lista con color, nombre y precio');
  await foto(page, 'botones-1-lista');
  await page.click('#bNuevo'); await foto(page, 'botones-2-editar');
  await page.fill('#bNom', 'Bolsa'); await page.fill('#bPre', '50'); await page.click('[data-col="#0f9d6b"]'); await page.click('#bGuardar');
  await page.waitForFunction(() => document.querySelectorAll('#zRapidos .rapidos button').length === 2);
  ok(S.ultimoBoton.nom === 'Bolsa' && S.ultimoBoton.pre === 50 && S.ultimoBoton.color === '#0f9d6b' && S.ultimoBoton.u > 0, 'crear botón rápido lo guarda en la nube');
  await page.keyboard.press('Escape');
  await page.click('#zRapidos .rapidos button:has-text("Bolsa")');
  ok((await texto(page, '#items')).includes('Bolsa'), 'botón con precio fijo agrega directo');
  // Pedido del usuario: tocar el mismo botón rápido otra vez suma en la misma línea (no una línea nueva por toque)
  await page.click('#zRapidos .rapidos button:has-text("Bolsa")'); await page.click('#zRapidos .rapidos button:has-text("Bolsa")');
  { const b = await page.evaluate(() => carro.filter(i => i.nom === 'Bolsa').map(i => i.cant));
    ok(b.length === 1 && b[0] === 3 && (await page.locator('#items .item:has-text("Bolsa")').count()) === 1, 'botón rápido sin producto: 3 toques = 1 línea con cantidad 3'); }
  // Un producto igual pero en pack, o con otro precio, sigue en su propia línea
  await page.evaluate(() => { agregarItem({ pid: null, cod: null, nom: 'Bolsa', pre: 80, uni: 'unidad', exento: false, cant: 1 }); });
  ok(await page.evaluate(() => carro.filter(i => i.nom === 'Bolsa').length) === 2, 'mismo nombre con otro precio va en otra línea');
  await page.evaluate(() => { carro = carro.filter(i => !(i.nom === 'Bolsa' && i.pre === 80)); carro.forEach(i => { if (i.nom === 'Bolsa') i.cant = 1; }); guardarCarro(); pintarTodo(); });

  // Empleado: no administra
  await page.click('#hMenu'); await page.click('#mUsuario'); await pin(page, 'Ana', '5555');
  await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#hMenu');
  ok(!(await page.locator('#mBotones').count()) && !(await page.locator('#mSalir').count()), 'un empleado no ve "Botones rápidos" ni "Cerrar sesión"');
  await page.keyboard.press('Escape');

  // Reabrir la app: sigue la sesión del negocio, pero pide quién atiende
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto), #pVenta:not(.oculto), #pInicio:not(.oculto)');
  ok(await page.isVisible('#pPin'), 'al reabrir la app sigue la sesión del negocio y pide quién atiende');
  await page.reload(); await recargarVenta(page, 'Ana');
  ok((await texto(page, '#hUsuario')) === 'Ana', 'al reabrir entra el usuario que se elige');
  ok((await page.locator('#items .item').count()) === 1, 'al reabrir conserva el carro');

  ok(errores.length === 0, 'sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaCelular(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage(); const errores = [];
  await page.addInitScript(() => {
    navigator.canShare = d => !!(d && d.files && d.files.length);
    navigator.share = async d => {
      if (window.__cancelar) { window.__cancelar = false; throw new DOMException('cancelado', 'AbortError'); }
      const f = d.files[0], b = new Uint8Array(await f.arrayBuffer());
      window.__compartido = { nombre: f.name, tipo: f.type, png: b[1] === 80 && b[2] === 78 && b[3] === 71,
                              pdf: String.fromCharCode.apply(null, b.slice(0, 5)) === '%PDF-' };
    };
  });
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await foto(page, 'cel-1-pin');
  if (FOTOS) { // capturas del teclado del PIN (solo para mirar el diseño)
    await page.click('#pinUsuarios button:has-text("Cristobal")');
    await page.click('#pinTeclas button[data-k="1"]'); await page.click('#pinTeclas button[data-k="2"]');
    await foto(page, 'cel-1b-teclado'); await page.click('#pinVolver');
  }
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok(await visible(page, '.barra-movil'), 'celular: barra inferior con total y Cobrar');
  ok(await page.evaluate(() => { const r = document.getElementById('carro').getBoundingClientRect(); return r.top >= innerHeight - 5; }), 'celular: el carro está escondido hasta tocarlo');
  await page.tap('#zProductos .prod >> nth=0'); await page.tap('#zProductos .prod >> nth=1');
  ok((await texto(page, '#mCant')) === '2 productos', 'celular: la barra cuenta los productos');
  await foto(page, 'cel-2-caja');
  if (FOTOS) { await page.click('#hInicio'); await esperar(200); await foto(page, 'cel-5-inicio'); await page.click('#iVender'); await esperar(200); }
  if (FOTOS) { await page.tap('#hMenu'); await esperar(200); await foto(page, 'cel-9-menu'); await page.tap('.menu-cab .ib'); await esperar(150); }
  await page.tap('#mVer'); await esperar(300);
  ok(await page.evaluate(() => document.getElementById('carro').getBoundingClientRect().top < innerHeight / 2), 'celular: "Ver carro" abre el carro');
  await foto(page, 'cel-3-carro');
  await page.tap('#bCobrar'); await page.tap('[data-b]'); await foto(page, 'cel-10-cobro');
  ok((await texto(page, '.cobro-tot')).includes('2 artículos') && (await texto(page, '#cVuelto')).includes('Vuelto'), 'celular: el cobro muestra los artículos y el vuelto');
  await page.tap('#cOk');
  await page.waitForFunction(() => document.querySelector('.ticket') && document.querySelector('.ticket').textContent.includes('000001'));
  ok(true, 'celular: cobro con "Exacto" registra la venta');
  await foto(page, 'cel-4-comprobante');
  // Celular (navegador): abre el menú de compartir con el archivo
  await page.tap('#tImagen');
  await page.waitForFunction(() => window.__compartido);
  let c = await page.evaluate(() => window.__compartido);
  ok(c.nombre === 'Comprobante-000001.png' && c.tipo === 'image/png' && c.png, 'celular: "Imagen" abre compartir con el PNG del comprobante');
  await page.evaluate(() => { window.__compartido = null; });
  await page.tap('#tPDF'); await page.waitForFunction(() => window.__compartido);
  c = await page.evaluate(() => window.__compartido);
  ok(c.nombre === 'Comprobante-000001.pdf' && c.tipo === 'application/pdf' && c.pdf, 'celular: "PDF" abre compartir con el PDF');
  // Si la persona cierra el menú sin elegir, no se muestra error
  await page.evaluate(() => { window.__cancelar = true; window.__compartido = null; document.getElementById('toast').textContent = ''; });
  await page.tap('#tImagen'); await esperar(400);
  ok(!(await texto(page, '#toast')).includes('No se pudo'), 'celular: cancelar el menú de compartir no muestra error');
  ok(!(await page.locator('#tImagen').isDisabled()), 'celular: el botón vuelve a quedar activo');
  ok(errores.length === 0, 'celular: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaPrimerUso(browser) {
  // Negocio nuevo que compró solo el POS: aún no tiene usuarios
  const S = nuevoServidor(); S.usuarios = [];
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
  const page = await ctx.newPage();
  await conectar(page, S);
  await page.route(SB + '/rest/v1/usuarios', async route => {
    if (route.request().method() === 'POST') { S.usuarios.push(JSON.parse(route.request().postData())); return route.fulfill({ status: 201, body: '' }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(S.usuarios) });
  });
  await page.goto(URL_APP); await ingresar(page);
  ok(await visible(page, '#pinCrear'), 'negocio nuevo sin usuarios: ofrece crear el administrador');
  await page.click('#pinCrear'); await page.fill('#nNom', 'Dueña'); await page.fill('#nPin', '4321'); await page.fill('#nPin2', '4321'); await page.click('#nOk');
  await page.waitForSelector('#pinUsuarios button:has-text("Dueña")');
  const u = S.usuarios[0];
  ok(u && u.rol === 'admin' && u.h === sha(u.id + ':4321'), 'el administrador se crea con el mismo formato de PIN que el inventario');
  await pin(page, 'Dueña', '4321'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok(true, 'y puede entrar con su PIN');
  await ctx.close();

  // Sin licencia del POS
  const S2 = nuevoServidor(); S2.licenciaPos = false;
  const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage();
  await conectar(p2, S2); await p2.goto(URL_APP);
  await p2.fill('#lCorreo', 'negocio@prueba.cl'); await p2.fill('#lClave', 'clave123'); await p2.click('#fLogin button');
  await p2.waitForSelector('#pBloqueo:not(.oculto)');
  ok((await texto(p2, '#bloqueoTxt')).includes('licencia'), 'sin licencia del POS: no deja vender y lo explica');
  await ctx2.close();
}

async function pruebaOlvideClave(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  let page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  ok(await visible(page, '#lOlvide'), 'olvidé: el ingreso muestra "¿Olvidaste la contraseña?"');
  await page.fill('#lCorreo', 'negocio@prueba.cl'); await page.tap('#lOlvide');
  ok((await page.inputValue('#oCorreo')) === 'negocio@prueba.cl', 'olvidé: trae el correo ya escrito');
  await page.fill('#oCorreo', 'malo'); await page.tap('#oEnviar');
  ok((await texto(page, '#oAv')).includes('válido') && !S.recover, 'olvidé: no envía si el correo no es válido');
  await page.fill('#oCorreo', 'negocio@prueba.cl');
  S.recoverError = { st: 400, d: { code: 400, error_code: 'email_address_not_authorized', msg: 'Email address not authorized' } };
  await page.tap('#oEnviar'); await page.waitForFunction(() => document.getElementById('oAv').textContent);
  ok((await texto(page, '#oAv')).includes('Avisa a El Timonel'), 'olvidé: si Supabase no puede enviar a ese correo, lo explica en español');
  S.recoverError = { st: 429, d: { code: 429, error_code: 'over_email_send_rate_limit', msg: 'email rate limit exceeded' } };
  await page.tap('#oEnviar'); await page.waitForFunction(() => document.getElementById('oAv').textContent.includes('minutos'));
  ok(true, 'olvidé: si se pidieron muchos correos, pide esperar unos minutos');
  S.recoverError = null;
  await page.tap('#oEnviar'); await page.waitForSelector('.ventana h2:has-text("Revisa tu correo")');
  ok(S.recover.email === 'negocio@prueba.cl' && S.recover.redirect_to === 'https://cristobalncnc123-cmyk.github.io/EL_timonel/pos/',
     'olvidé: pide el correo a Supabase con regreso a la página web de la Caja');
  await foto(page, 'olvide-1-correo');
  await page.close();

  // Abrir el enlace del correo
  page = await ctx.newPage(); page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S);
  await page.goto(URL_APP + '#access_token=' + TOKEN_REC + '&expires_in=3600&refresh_token=rt-rec&token_type=bearer&type=recovery');
  await page.waitForSelector('#pNueva:not(.oculto)');
  ok((await texto(page, '#nvCorreo')) === 'negocio@prueba.cl', 'enlace: muestra la pantalla "Contraseña nueva" con la cuenta');
  ok(!(await page.evaluate(() => location.href)).includes('access_token'), 'enlace: el token se borra de la barra de direcciones');
  await page.fill('#nvClave', 'corta'); await page.fill('#nvClave2', 'corta'); await page.tap('#fNueva button');
  ok((await texto(page, '#nvAviso')).includes('8 caracteres'), 'enlace: pide al menos 8 caracteres');
  await page.fill('#nvClave', 'nueva2026x'); await page.fill('#nvClave2', 'nueva2026y'); await page.tap('#fNueva button');
  ok((await texto(page, '#nvAviso')).includes('no coinciden'), 'enlace: avisa si las dos contraseñas no coinciden');
  await page.fill('#nvClave', 'clave123'); await page.fill('#nvClave2', 'clave123'); await page.tap('#fNueva button');
  await page.waitForFunction(() => document.getElementById('nvAviso').textContent.includes('distinta'));
  ok(true, 'enlace: si es la misma contraseña de antes, lo explica');
  await foto(page, 'olvide-2-nueva');
  await page.fill('#nvClave', 'nueva2026x'); await page.fill('#nvClave2', 'nueva2026x'); await page.tap('#fNueva button');
  await page.waitForSelector('#pLogin:not(.oculto)');
  ok(S.clave === 'nueva2026x' && (await texto(page, '#lAviso')).includes('Contraseña cambiada') && (await page.inputValue('#lCorreo')) === 'negocio@prueba.cl',
     'enlace: guarda la contraseña nueva y vuelve al ingreso con el correo escrito');
  await esperar(100);
  ok(S.salidas === 1, 'enlace: cierra la sesión temporal del enlace');
  await page.fill('#lClave', 'nueva2026x'); await page.tap('#fLogin button.pri');
  await page.waitForSelector('#pPin:not(.oculto)');
  ok(true, 'enlace: se entra con la contraseña nueva');
  await page.close();

  // Enlace vencido o ya usado
  page = await ctx.newPage(); page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => localStorage.clear());
  await conectar(page, S);
  await page.goto(URL_APP + '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
  await page.waitForSelector('#pLogin:not(.oculto)');
  ok((await texto(page, '#lAviso')).includes('venció'), 'enlace vencido: lo explica y deja pedir otro');
  ok(errores.length === 0, 'olvidé: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaCierre(browser) {
  const S = nuevoServidor();
  const venta = (id, medio, total, estado) => ({ id, p: { medio, items: [] }, res: { total, t: new Date(Date.now() - 3600e3).toISOString() }, estado: estado || 'ok' });
  S.ventas.push(venta('v1', 'efectivo', 3000), venta('v2', 'debito', 1990), venta('v3', 'efectivo', 500, 'anulada'));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#hMenu'); await page.click('#mCierre');
  await page.waitForSelector('#kFondo');
  ok((await texto(page, '.resumen')).includes('$4.990') && (await texto(page, '.resumen')).includes('Anuladas'), 'cierre: muestra lo vendido en el turno ($4.990) y las anuladas');
  ok((await page.inputValue('#kFondo')) === '0' && await page.locator('#kOk').isDisabled(), 'cierre: sin contar el efectivo no deja cerrar');
  await page.fill('#kFondo', '10.000'); await page.fill('#kCont', '14000');
  ok((await texto(page, '#kCuadre')).includes('debería haber $13.000') && (await texto(page, '#kCuadre')).includes('Sobran $1.000'),
     'cierre: fondo 10.000 + efectivo 3.000 = 13.000; contó 14.000 → sobran 1.000');
  await page.fill('#kCont', '12500');
  ok((await texto(page, '#kCuadre')).includes('Faltan $500'), 'cierre: si falta plata lo muestra');
  await page.fill('#kCont', '14000'); await page.fill('#kDeja', '20000'); await page.click('#kOk');
  ok((await texto(page, '#kAv')).includes('más de lo que contaste') && !S.cierres.length, 'cierre: no deja dejar en caja más de lo contado');
  await page.fill('#kDeja', '10000'); await page.fill('#kNota', 'Todo bien');
  await foto(page, 'cierre-1-cuadre');
  if (FOTOS) {   // arriba de la ventana y la versión celular
    await page.evaluate(() => { document.getElementById('ventanaIn').scrollTop = 0; }); await foto(page, 'cierre-0-arriba');
    await page.setViewportSize({ width: 390, height: 844 }); await esperar(150);
    await page.evaluate(() => { document.getElementById('ventanaIn').scrollTop = 0; }); await foto(page, 'cel-7-cierre');
    await page.evaluate(() => document.getElementById('kCuadre').scrollIntoView({ block: 'center' })); await foto(page, 'cel-8-cuadre');
    await page.setViewportSize({ width: 1280, height: 900 }); await esperar(150);
  }
  S.cortarCierre = true; await page.click('#kOk');
  await page.waitForFunction(() => document.getElementById('kAv') && document.getElementById('kAv').textContent.includes('conexión'));
  ok(S.cierres.length === 1, 'cierre: si se corta internet al cerrar, avisa (el cierre sí quedó en la base)');
  await page.click('#kOk');
  await page.waitForSelector('.ventana h2:has-text("Caja cerrada")');
  ok(S.cierres.length === 1 && S.llamadasCierre === 1, 'cierre: al reintentar no se crea un segundo cierre');
  const tk = await texto(page, '.ticket');
  ok(tk.includes('CIERRE DE CAJA N° 000001') && tk.includes('SOBRANTE') && tk.includes('$1.000') && tk.includes('Retiro') && tk.includes('$4.000') && tk.includes('Todo bien'),
     'cierre: comprobante con N°, sobrante $1.000, retiro $4.000 y nota');
  ok(S.cierres[0].us === 'adm1' && S.cierres[0].us_nom === 'Cristobal' && S.cierres[0].fondo === 10000, 'cierre: guarda quién cerró y el fondo');
  await foto(page, 'cierre-2-comprobante');
  let [baja] = await Promise.all([page.waitForEvent('download'), page.click('#kPDF')]);
  ok(baja.suggestedFilename() === 'Cierre-000001.pdf' && pdfValido(fs.readFileSync(await baja.path())), 'cierre: se descarga en PDF');
  [baja] = await Promise.all([page.waitForEvent('download'), page.click('#kImagen')]);
  const png = fs.readFileSync(await baja.path());
  ok(baja.suggestedFilename() === 'Cierre-000001.png' && infoPNG(png), 'cierre: se descarga como imagen');
  if (FOTOS) fs.writeFileSync(path.join(__dirname, CAPT, 'cierre.png'), png);
  ok((await texto(page, '.ventana')).includes('esa persona cuenta la caja'), 'cierre: avisa que el turno siguiente revisa la caja');
  await page.click('.ventana .botones .pri');
  // Después del cierre se elige quién atiende y esa persona revisa la caja
  ok(await page.isVisible('#pPin') && (await texto(page, '#pinSub')).includes('Quién atiende') && !(await page.evaluate(() => localStorage.getItem('pos.usr.v1'))),
     'después del cierre: vuelve a "¿Quién atiende?"');
  await pin(page, 'Ana', '5555');
  await page.waitForSelector('#rOk');
  ok((await texto(page, '.ventana h2')).includes('Revisa la caja') && (await texto(page, '.ventana .cuadre-caja')).includes('debería haber $10.000') && await page.isDisabled('#rOk'),
     'revisión: Ana debe contar la caja (debería haber los $10.000 que se dejaron)');
  await page.mouse.click(5, 5); await page.keyboard.press('Escape');
  ok(await page.isVisible('#rOk'), 'revisión: no se puede cerrar sin confirmar (ni tocando afuera ni con Escape)');
  await page.fill('#rCont', '9500');
  ok((await texto(page, '#rRes')).includes('Faltan $500'), 'revisión: muestra cuánto falta');
  await page.click('#rOk');
  ok((await texto(page, '#rAv')).includes('escribe una nota') && !S.revisiones, 'revisión: si no cuadra exige una nota');
  await foto(page, 'cierre-3-revision');
  await page.click('#rOtro');
  ok(await page.isVisible('#pPin') && !(await page.isVisible('#rOk')), 'revisión: "Cambiar de usuario" vuelve a elegir quién atiende');
  await pin(page, 'Cristobal', '1234');
  await revisar(page, 10000);
  ok(S.cierres[0].rev_us_nom === 'Cristobal' && S.cierres[0].rev_contado === 10000 && S.cierres[0].rev_esperado === 10000, 'revisión: se guarda quién revisó y que cuadra');
  ok((await texto(page, '#toast')).includes('Caja revisada: cuadra') && await page.isVisible('#pInicio'), 'revisión: confirma y sigue al Inicio');
  await page.click('#iVender');
  // Al volver a entrar ya no la pide (ya está revisada)
  await page.click('#hInicio'); await page.click('#iUsuario'); await pin(page, 'Ana', '5555');
  ok(!(await page.isVisible('#rOk')) && await page.isVisible('#pVenta'), 'revisión: una vez revisada no se vuelve a pedir');

  // Turno siguiente: parte con lo que quedó en caja; avisa ventas por enviar
  await page.evaluate(() => { cola.push({ venta: { id: 'pend', items: [] }, estado: 'pendiente', t: Date.now(), total: 100 }); });
  await page.click('#hMenu'); await page.click('#mCierre'); await page.waitForSelector('#kFondo');
  ok((await page.inputValue('#kFondo')) === '10000' && (await texto(page, '#kCuerpo')).includes('cierre N° 1'), 'cierre: el turno nuevo parte con el fondo que se dejó (10.000)');
  ok((await texto(page, '#kCuerpo')).includes('1 venta por enviar'), 'cierre: avisa si hay ventas sin enviar');
  ok((await texto(page, '#kCuerpo')).includes('Cristobal revisó la caja: cuadraba'), 'cierre: muestra la revisión del inicio del turno');
  await page.evaluate(() => { cola = cola.filter(v => v.venta.id !== 'pend'); });
  await page.click('#kHist'); await page.waitForSelector('[data-c]');
  ok((await page.locator('#kLista .pill').count()) >= 1, 'cierres anteriores: sobrante/faltante como pastilla');
  await foto(page, 'cierres-anteriores');
  ok((await texto(page, '#kLista')).includes('sobró $1.000'), 'cierres anteriores: lista con sobrante/faltante');
  await page.click('[data-c]'); await page.waitForSelector('#kVolver');
  ok((await texto(page, '.ventana h2')) === 'Cierre N° 1' && await visible(page, '#kImprimir'), 'cierres anteriores: se puede ver, compartir e imprimir');
  ok((await texto(page, '.ticket')).includes('REVISIÓN AL EMPEZAR EL TURNO SIGUIENTE') && (await texto(page, '.ticket')).includes('$0 (cuadra)'), 'cierres anteriores: el comprobante incluye la revisión');
  ok(errores.length === 0, 'cierre: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaCajas(browser) {
  const S = nuevoServidor(); S.licenciaPos = true;
  const venta = (id, total, caja, us_nom) => ({ id, p: { medio: 'efectivo', items: [], caja, us_nom }, res: { total, t: new Date(Date.now() - 3600e3).toISOString() }, estado: 'ok' });
  S.ventas.push(venta('w1', 1000, undefined, 'Ana'), venta('w2', 2500, 'k3', 'Ana'));
  S.cajas = [{ id: 'k3', nom: 'Caja Bodega', del: false }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok((await texto(page, '#hNeg')) === 'El Timonel · Caja 1', 'cajas: sin elegir, el equipo es la "Caja 1" (la de siempre)');

  // El administrador agrega la Caja 2 y la elige para este equipo
  await page.click('#hMenu');
  ok((await texto(page, '#mCajas')).includes('Este equipo: Caja 1'), 'menú (admin): Cajas, mostrando la de este equipo');
  await page.click('#mCajas'); await page.waitForSelector('#cjL .item');
  ok((await texto(page, '#cjL')).includes('Caja 1') && (await texto(page, '#cjL')).includes('Caja Bodega') && (await page.inputValue('#cjNom')) === 'Caja 3',
     'cajas: lista las del negocio y sugiere el nombre de la siguiente');
  await page.fill('#cjNom', 'caja bodega'); await page.click('#cjCrear');
  ok((await texto(page, '#cjAv')).includes('Ya existe') && !S.cajasGuardadas, 'cajas: no repite nombres');
  await page.fill('#cjNom', 'Caja 2'); await page.click('#cjCrear');
  await page.waitForFunction(() => document.querySelectorAll('#cjL .item').length === 3);
  ok(S.cajasGuardadas[0].nom === 'Caja 2' && S.cajasGuardadas[0].us === 'adm1', 'cajas: se crea en la base con pos_caja_guardar');
  await page.click('#cjL .item:has-text("Caja 2") button[data-a="usar"]');
  await page.click('#cfSi');
  await page.waitForFunction(() => document.getElementById('hNeg').textContent.includes('Caja 2'));
  ok((await texto(page, '#cjL .item:has-text("Caja 2")')).includes('este equipo'), 'cajas: este equipo ahora es la Caja 2 (se ve en el encabezado)');
  await foto(page, 'cajas-1-lista');
  await page.evaluate(() => cerrarVentana());

  const k2 = S.cajas.find(c => c.nom === 'Caja 2').id;
  // Vender en la Caja 2
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => cola.every(v => v.estado !== 'pendiente'));
  ok(S.ventas.slice(-1)[0].p.caja === k2, 'la venta se envía con la caja de este equipo');
  await page.evaluate(() => cerrarVentana());

  // Cierre solo de esta caja; el admin ve las otras
  await page.click('#hMenu'); await page.click('#mCierre'); await page.waitForSelector('#kFondo');
  ok((await texto(page, '.ventana h2')).includes('Cierre de caja · Caja 2') && S.cajaPedida === k2, 'cierre: es el de la caja de este equipo');
  ok((await texto(page, '.resumen')).includes('$1.990') && !(await texto(page, '.resumen')).includes('$3.500'), 'cierre: solo cuenta las ventas de esta caja');
  const otras = await texto(page, '#kOtras');
  ok(otras.includes('Caja 1') && otras.includes('$1.000') && otras.includes('Caja Bodega') && otras.includes('$2.500') && otras.includes('$5.490'),
     'cierre (admin): turno abierto de las otras cajas y el total de todas');
  await foto(page, 'cajas-2-cierre');
  await page.fill('#kCont', '1990'); await page.click('#kOk');
  await page.waitForSelector('.ventana h2:has-text("Caja cerrada")');
  ok(S.cierres[0].caja === k2 && (await texto(page, '.ticket')).includes('Caja 2'), 'cierre: se envía con la caja y el comprobante dice cuál');
  ok(S.ventas.filter(v => !v.cierre).length === 2, 'cierre: las ventas de las otras cajas siguen abiertas');
  await page.click('.ventana .botones .pri');
  await pin(page, 'Cristobal', '1234'); await revisar(page, 0); await page.click('#iVender');
  ok(S.cierres[0].rev_contado === 0, 'revisión: es la de la caja de este equipo');
  await page.click('#hMenu'); await page.click('#mCierre'); await page.waitForSelector('#kHist'); await page.click('#kHist');
  await page.waitForSelector('[data-c]');
  ok(S.filtroCierres === k2, 'cierres anteriores: por defecto los de esta caja');
  await page.click('#kFiltro button[data-v="0"]'); await page.waitForSelector('[data-c]');
  ok(S.filtroCierres === '' && (await texto(page, '#kLista')).includes('Caja 2'), 'cierres anteriores (admin): ver todas las cajas');
  await page.evaluate(() => cerrarVentana());

  // El vendedor no ve el menú de cajas; el equipo recuerda su caja al recargar
  await recargarVenta(page);
  ok((await texto(page, '#hNeg')).includes('Caja 2'), 'al recargar, el equipo sigue siendo la Caja 2');
  await page.click('#hMenu'); await page.click('#mUsuario'); await pin(page, 'Ana', '5555'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#hMenu');
  ok(!(await visible(page, '#mCajas')) && (await texto(page, '#mCierre')).includes('Caja 2'), 'vendedor: no cambia la caja, pero ve cuál es');
  ok(errores.length === 0, 'cajas: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaIVA(browser) {
  const S = nuevoServidor();
  S.productos.push({ id: 'cig', cod: '7800000000017', nom: 'Cigarros Rojo 20', fam: 'Cigarros', marca: '', uni: 'unidad', pre: 4000, stock: 50, min: 0, del: false, srv: 1004, exento: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.fill('#q', 'cigarros'); await page.click('#zProductos .prod');
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => cola.every(v => v.estado !== 'pendiente'));
  const it = S.ventas.slice(-1)[0].p.items;
  ok(it.find(i => i.pid === 'cig').exento === true && !it.find(i => i.pid === 'p1').exento, 'IVA: el cigarro va marcado exento; la bebida, afecta');
  const tk = await texto(page, '.ticket');
  // total 5.990: exento 4.000; afecto 1.990 → neto 1.672 + IVA 318
  ok(tk.includes('Cigarros Rojo 20 (E)') && tk.includes('Exento (E)') && tk.includes('$4.000') && tk.includes('Afecto') && tk.includes('$1.990') &&
     tk.includes('Neto') && tk.includes('$1.672') && tk.includes('IVA 19% (incluido)') && tk.includes('$318'),
     'IVA: el ticket separa afecto $1.990 (neto $1.672 + IVA $318) y exento $4.000');
  await foto(page, 'iva-ticket');
  await page.evaluate(() => cerrarVentana());
  // Sin productos exentos: solo neto e IVA
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => cola.every(v => v.estado !== 'pendiente'));
  const tk2 = await texto(page, '.ticket');
  ok(!tk2.includes('Exento') && tk2.includes('Neto') && tk2.includes('$832') && tk2.includes('$158'), 'IVA: sin exentos, el ticket muestra neto $832 + IVA $158 de $990');
  await page.evaluate(() => cerrarVentana());
  // Cierre e informe del día
  await page.click('#hMenu'); await page.click('#mCierre'); await page.waitForSelector('#kFondo');
  const kc = await texto(page, '#kCuerpo');
  ok(kc.includes('Ventas afectas') && kc.includes('$2.980') && kc.includes('IVA 19%') && kc.includes('Exento') && kc.includes('$4.000'),
     'IVA: el cierre muestra ventas afectas $2.980, IVA y exento $4.000');
  await page.evaluate(() => cerrarVentana());
  // Marcar un producto como exento
  await page.click('#hMenu'); await page.click('#mProductos'); await page.fill('#gpQ', 'galletas'); await page.click('[data-gp="p2"]');
  ok(!(await page.isChecked('#gExento')), 'editor: un producto normal no viene marcado exento');
  await page.check('#gExento'); await page.click('#gGuardar');
  await page.waitForFunction(() => document.getElementById('gpQ'));
  ok(S.patchesProducto.slice(-1)[0].cuerpo.exento === true && S.productos.find(x => x.id === 'p2').exento === true, 'editor: se guarda "Exento de IVA" en la base');
  ok((await texto(page, '#gpLista')).includes('Exento de IVA'), 'la lista de productos indica cuáles son exentos');
  ok((await page.locator('#gpLista .lp-s').count()) > 0, 'con inventario la lista muestra el stock de cada producto');
  await foto(page, 'productos-0-lista');
  ok(errores.length === 0, 'IVA: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaFamilias(browser) {
  const S = nuevoServidor();
  S.productos.push({ id: 'd1', cod: '7800000000024', nom: 'Bebida Cola 1,5 L x6 (mayor)', fam: 'Distribuidora', marca: '', uni: 'unidad', pre: 9990, stock: 5, min: 0, del: false, srv: 1004 },
                   { id: 'd2', cod: '', nom: 'Pack Galletas x12', fam: ' distribuidora ', marca: '', uni: 'unidad', pre: 8000, stock: 5, min: 0, del: false, srv: 1005 },
                   { id: 's1', cod: '', nom: 'Bolsa', fam: '', marca: '', uni: 'unidad', pre: 50, stock: 5, min: 0, del: false, srv: 1006 });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  const chips = await page.locator('#zFams button').allInnerTexts();
  ok(chips.map(c => c.replace(/\s+/g, '')).join('|') === 'Todas6|Bebidas1|Distribuidora2|Galletas1|Lácteos1|Sinfamilia1',
     'familias: botones Todas, cada familia (sin repetir por mayúsculas/espacios) y Sin familia al final: ' + chips.join(' | '));
  const grupos = await page.locator('#zProductos .grupo span').allInnerTexts();
  ok(grupos.join(',') === 'Bebidas,Distribuidora,Galletas,Lácteos,Sin familia' && (await page.locator('#zProductos .prod').count()) === 6,
     'familias: en "Todas" los productos salen separados por familia: ' + grupos.join(','));
  await foto(page, 'familias-todas');
  await page.click('#zFams button[data-f="distribuidora"]');
  ok((await page.locator('#zProductos .prod').count()) === 2 && (await page.locator('#zProductos .grupo').count()) === 0 &&
     (await page.getAttribute('#zFams button.sel', 'data-f')) === 'distribuidora', 'familias: al elegir Distribuidora se ven solo sus 2 productos');
  await foto(page, 'familias-una');
  await page.fill('#q', 'pack');
  ok((await page.locator('#zProductos .prod').count()) === 1 && (await texto(page, '#tProductos')).includes('en Distribuidora'), 'familias: buscar dentro de la familia elegida');
  await page.fill('#q', 'agua');
  ok((await page.locator('#zProductos .prod').count()) === 1 && (await texto(page, '#tProductos')).includes('todas las familias') &&
     (await texto(page, '#zProductos')).includes('Galletas'), 'familias: si no está en la familia elegida, busca en todas y muestra su familia');
  await page.press('#q', 'Enter');
  ok(await page.evaluate(() => carro.some(i => i.pid === 'p2')), 'familias: Enter con un único resultado de otra familia lo agrega');
  // la pistola lee códigos de cualquier familia
  await page.fill('#q', '7801234567890'); await page.press('#q', 'Enter');
  ok(await page.evaluate(() => carro.some(i => i.pid === 'p1')), 'familias: un código escaneado de otra familia igual se agrega');
  await page.fill('#q', '');
  await page.click('#zFams button[data-f="-"]');
  ok((await page.locator('#zProductos .prod').count()) === 1 && (await texto(page, '#zProductos')).includes('Bolsa'), 'familias: "Sin familia" muestra los productos sin familia');
  // se recuerda en este equipo
  await recargarVenta(page).catch(() => {});
  if (await page.isVisible('#pVenta')) {
    ok((await page.getAttribute('#zFams button.sel', 'data-f')) === '-', 'familias: la familia elegida se recuerda en el equipo');
  } else {
    ok(await page.evaluate(() => JSON.parse(localStorage.getItem('pos.fam.v1')) === '-'), 'familias: la familia elegida se recuerda en el equipo');
  }
  ok(errores.length === 0, 'familias: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaPacks(browser) {
  const S = nuevoServidor();
  S.guiaPrecios = [
    { lista: 'mayorista', pid: 'p1', pack: 6, pre: 10740 },
    { lista: 'oferta', pid: 'p1', pack: 6, pre: 9990 },
    { lista: 'consignacion', pid: 'p1', pack: 12, pre: 22000 },
    { lista: 'retorno', pid: 'p1', pack: 6, pre: 500 },
    { lista: 'mayorista', pid: 'p3', pack: 5, pre: 40000 }
  ];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  const pk = await page.locator('#zProductos .prod-pack').allInnerTexts();
  ok(pk.length === 2 && pk[0].includes('Pack x6') && pk[0].includes('10.740') && pk[1].includes('Pack x12') && pk[1].includes('22.000'),
     'packs: la bebida muestra sus packs de las Guías (x6 a precio mayorista, x12); no los de retorno: ' + pk.join(' | '));
  ok((await page.locator('#zProductos .prod-pack[data-id="p3"]').count()) === 0, 'packs: un producto por kilo no muestra pack');
  await foto(page, 'packs');
  await page.click('#zProductos .prod-pack[data-pack="6"]'); await page.click('#zProductos .prod-pack[data-pack="6"]');
  await page.click('#zProductos .prod[data-id="p1"]');
  ok((await texto(page, '#items')).includes('Bebida Cola 1,5 L (pack x6)') && (await texto(page, '#cTotal')).includes('23.470'),
     'packs: el carro suma 2 packs x6 ($21.480) + 1 unidad ($1.990) = $23.470');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => cola.every(v => v.estado !== 'pendiente'));
  const it = S.ventas.slice(-1)[0].p.items;
  ok(it.length === 2 && it[0].pack === 6 && it[0].cant === 2 && it[0].pre === 10740 && !it[1].pack, 'packs: se envía el pack (6) y la cantidad de packs (2); la unidad va sin pack');
  ok(S.productos.find(x => x.id === 'p1').stock === 10 - 13, 'packs: la base descuenta 2 × 6 + 1 = 13 unidades');
  ok((await texto(page, '.ticket')).includes('(pack x6)'), 'packs: el ticket dice "(pack x6)"');
  await page.evaluate(() => cerrarVentana());
  ok(errores.length === 0, 'packs: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // Sin módulo de guías (la consulta falla): la Caja funciona igual, sin packs
  const S2 = nuevoServidor();
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page2 = await ctx2.newPage(); const err2 = [];
  page2.on('pageerror', e => err2.push(e.message));
  await conectar(page2, S2); await page2.goto(URL_APP);
  await ingresar(page2); await pin(page2, 'Cristobal', '1234'); await page2.waitForSelector('#pVenta:not(.oculto)');
  ok(S2.consultasPrecios > 0 && (await page2.locator('#zProductos .prod-pack').count()) === 0 && (await page2.locator('#zProductos .prod').count()) === 3 && err2.length === 0,
     'packs: sin precios de guías la Caja funciona igual (sin botones de pack)');
  await ctx2.close();
}

async function pruebaOtrosCodigos(browser) {
  const S = nuevoServidor();
  S.codigos = [{ cod: '7801234567906', pid: 'p1', nom: 'Pack x6', pre: 9990, cant: 6, del: false },
               { cod: '7801234567913', pid: 'p1', nom: '', pre: 1800, cant: 1, del: false }];
  S.guiaPrecios = [
    { lista: 'mayorista', cod: '6000', pid: 'p1', pack: 6, pre: 10740 },
    { lista: 'oferta', cod: '6290', pid: 'p1', pack: 6, pre: 9500 },
    { lista: 'consignacion', cod: '6653', pid: 'p1', pack: 12, pre: 22000 }
  ];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  const pk = await page.locator('#zProductos .prod-pack').allInnerTexts();
  ok(pk.length === 2 && pk[0].includes('9.990') && pk[1].includes('Pack x12'), 'códigos: el pack x6 de la Caja ($9.990) manda sobre el de Guías; x12 viene de Guías: ' + pk.join(' | '));
  // Escanear (pistola: código + Enter) los distintos códigos del mismo producto
  for (const c of ['7801234567906', '7801234567913', '6290', '6000']) { await page.fill('#q', c); await page.press('#q', 'Enter'); }
  const carro = await page.evaluate(() => carro.map(i => i.nom + '|' + i.pre + '|' + (i.pack || 1)));
  ok(carro.join(',') === 'Bebida Cola 1,5 L (Pack x6)|9990|6,Bebida Cola 1,5 L|1800|1,Bebida Cola 1,5 L (oferta x6)|9500|6,Bebida Cola 1,5 L (pack x6)|10740|6',
     'códigos: cada código entra con su precio y sus unidades: ' + carro.join(','));
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => cola.every(v => v.estado !== 'pendiente'));
  ok(S.productos.find(x => x.id === 'p1').stock === 10 - (6 + 1 + 6 + 6), 'códigos: todos descuentan del mismo producto (6 + 1 + 6 + 6 = 19 unidades)');
  const aviso = await page.evaluate(() => [...document.querySelectorAll('.toast, #toast')].map(e => e.textContent).join(' '));
  ok(!aviso.includes('Poco stock') || (aviso.match(/Bebida Cola/g) || []).length === 1, 'códigos: el aviso de poco stock nombra el producto una sola vez: ' + aviso);
  const it = S.ventas.slice(-1)[0].p.items;
  ok(it[0].cod === '7801234567906' && it[2].cod === '7801234567890', 'códigos: la línea guarda el código leído (o el del producto si viene de Guías)');
  await page.evaluate(() => cerrarVentana());
  // Editor: agregar, cambiar y quitar otro código
  await page.click('#hMenu'); await page.click('#mProductos'); await page.fill('#gpQ', 'bebida'); await page.click('[data-gp="p1"]');
  const lista = await texto(page, '#gCods');
  ok(lista.includes('7801234567906') && lista.includes('Pack x6') && lista.includes('6000') && lista.includes('Guías · oferta x6'), 'editor: muestra los otros códigos y los de Guías');
  await foto(page, 'otros-codigos');
  await page.fill('#gNom', 'Bebida Cola 1,5 L (editado)');
  await page.click('#gxAbrir'); await page.fill('#gxCod', '7801234567890'); await page.fill('#gxPre', '100'); await page.click('#gxGuardar');
  ok((await texto(page, '#gxAviso')).includes('código principal'), 'editor: no deja usar el código principal');
  await page.fill('#gxCod', '7809876543210'); await page.click('#gxGuardar');
  ok((await texto(page, '#gxAviso')).includes('Galletas'), 'editor: no deja usar el código de otro producto');
  await page.fill('#gxCod', '17801234567897'); await page.fill('#gxNom', 'Caja x24'); await page.fill('#gxPre', '35000'); await page.fill('#gxCant', '24');
  await page.click('#gxGuardar');
  await page.waitForFunction(() => document.getElementById('gxForm').classList.contains('oculto'));
  ok(S.codigos.some(c => c.cod === '17801234567897' && c.pid === 'p1' && c.cant === 24 && c.pre === 35000 && c.nom === 'Caja x24') &&
     S.codigosGuardados.slice(-1)[0].us === 'adm1', 'editor: guarda el código nuevo en la base (admin, descuenta 24)');
  ok((await page.inputValue('#gNom')) === 'Bebida Cola 1,5 L (editado)', 'editor: lo escrito arriba no se pierde al agregar un código');
  await page.click('[data-cx="7801234567913"]'); await page.fill('#gxPre', '1850'); await page.click('#gxGuardar');
  await page.waitForFunction(() => document.getElementById('gxForm').classList.contains('oculto'));
  ok(S.codigos.find(c => c.cod === '7801234567913').pre === 1850, 'editor: cambia el precio de un código');
  await page.click('[data-cx="7801234567906"]'); await page.click('#gxQuitar');
  await page.waitForFunction(() => !document.querySelector('[data-cx="7801234567906"]'));
  ok(S.codigos.find(c => c.cod === '7801234567906').del === true, 'editor: quita un código');
  await page.click('#gVolver'); await page.evaluate(() => cerrarVentana());
  await page.fill('#q', '17801234567897'); await page.press('#q', 'Enter');
  ok(await page.evaluate(() => carro.some(i => i.pack === 24 && i.pre === 35000)), 'códigos: el código recién agregado ya se puede vender');
  await page.fill('#q', '7801234567906'); await page.press('#q', 'Enter');
  ok(!(await page.evaluate(() => carro.some(i => i.cod === '7801234567906'))), 'códigos: el código quitado ya no se vende como pack');
  ok(errores.length === 0, 'códigos: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// El código principal es el código de barras; los códigos de las Guías (4 números) solo como otros códigos
async function pruebaCodigoBarras(browser) {
  const S = nuevoServidor();
  S.productos.push({ id: 'px', cod: '6000', nom: 'Coca-Cola 3L', fam: 'Bebidas', uni: 'unidad', pre: 2800, stock: 30, min: 0, del: false, srv: 1010 });
  S.guiaPrecios = [{ lista: 'mayorista', cod: '6000', pid: 'px', pack: 6, pre: 15000 }, { lista: 'oferta', cod: '6290', pid: 'px', pack: 6, pre: 14000 }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  // Producto nuevo: no acepta un código corto ni uno de las Guías como principal
  await page.click('#hMenu'); await page.click('#mProductos'); await page.click('#gpNuevo');
  await page.fill('#gCod', '1234'); await page.fill('#gNom', 'Algo'); await page.fill('#gPre', '500'); await page.click('#gGuardar');
  ok((await texto(page, '#gAviso')).includes('código de barras') && (await texto(page, '#gAviso')).includes('Otros códigos') && !S.creado,
     'código principal: no acepta un código corto (1234) y dice que va en "Otros códigos"');
  await page.fill('#gCod', '6290'); await page.click('#gGuardar');
  ok((await texto(page, '#gAviso')).includes('código de las Guías') && !S.creado, 'código principal: no acepta un código de las Guías (6290)');
  await page.click('#gVolver');
  // Producto antiguo con el código de la guía como principal: se puede cambiar el precio sin tocar el código
  await page.fill('#gpQ', 'coca'); await page.click('[data-gp="px"]');
  await page.fill('#gPre', '2900'); await page.click('#gGuardar'); await page.waitForSelector('#gpNuevo');
  ok(S.productos.find(p => p.id === 'px').pre === 2900, 'código principal: un producto antiguo (6000) igual se puede editar si no se cambia el código');
  await page.fill('#gpQ', 'galletas'); await page.click('[data-gp="p2"]');
  await page.fill('#gCod', '6000'); await page.click('#gGuardar');
  ok((await texto(page, '#gAviso')).includes('código de las Guías') && S.productos.find(p => p.id === 'p2').cod === '7809876543210', 'código principal: no deja cambiar un código de barras por uno de las Guías');
  await page.click('#gVolver');
  await page.fill('#gpQ', 'coca'); await page.click('[data-gp="px"]');
  await page.fill('#gCod', ''); await page.click('#gGuardar'); await page.waitForSelector('#gpNuevo');
  const px = S.productos.find(p => p.id === 'px');
  ok(px.cod === '' && px.pre === 2900, 'código principal: sin código de barras sí se guarda (queda para asignarlo después)');
  await page.keyboard.press('Escape');
  // El código de la guía sigue funcionando: descuenta el pack del producto
  await page.fill('#q', '6000'); await page.press('#q', 'Enter');
  ok(await page.evaluate(() => carro.some(i => i.pid === 'px' && i.pack === 6 && i.pre === 15000)), 'código de guía: 6000 entra como pack x6 del producto');
  await page.click('#cVaciar'); if (await page.locator('.ventana .pri').count()) await page.click('.ventana .pri');
  // Código de barras desconocido: asignarlo al producto que no tiene
  await page.fill('#q', '7801610001196'); await page.press('#q', 'Enter');
  ok(await visible(page, '#vAsignar'), 'código nuevo: ofrece "Es un producto que ya existe (sin código de barras)"');
  await page.click('#vAsignar');
  const op = await texto(page, '#acL');
  ok(op.includes('Coca-Cola 3L') && op.includes('Queso Gauda') && !op.includes('Bebida Cola'), 'asignar: lista solo los productos sin código de barras: ' + op);
  await page.fill('#acQ', 'coca');
  ok((await page.locator('#acL [data-ac]').count()) === 1, 'asignar: busca por nombre');
  await foto(page, 'asignar-codigo');
  await page.click('#acL [data-ac="px"]');
  await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(S.productos.find(p => p.id === 'px').cod === '7801610001196', 'asignar: el código de barras queda como principal en la nube');
  ok(await page.evaluate(() => carro.some(i => i.pid === 'px' && !i.pack && i.pre === 2900)), 'asignar: el producto entra al carro (una unidad)');
  await page.fill('#q', '7801610001196'); await page.press('#q', 'Enter');
  ok(await page.evaluate(() => carro.find(i => i.pid === 'px' && !i.pack).cant === 2), 'asignar: la próxima vez el código ya se reconoce');
  // Un código corto desconocido no se puede guardar como producto
  await page.fill('#q', '123456'); await page.press('#q', 'Enter');
  ok(await visible(page, '#vPre') && !(await page.locator('#vGuardar').count()) && !(await page.locator('#vAsignar').count()),
     'código corto desconocido: venta rápida, sin crear producto con ese código');
  await page.evaluate(() => cerrarVentana());
  ok(errores.length === 0, 'código de barras: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// App de Windows (Tauri) simulada: window.__TAURI__.core.invoke registra lo que se pide
async function pruebaWindows(browser) {
  const S = nuevoServidor();
  S.guiaPrecios = [{ lista: 'mayorista', cod: '6000', pid: 'p1', pack: 6, pre: 10740 }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    window.__inv = []; window.__dialogo = 0; window.print = () => { window.__dialogo++; };
    window.__TAURI__ = { core: { invoke: async (cmd, args) => {
      window.__inv.push({ cmd, args: args || {} });
      if (cmd === 'impresoras') return { lista: ['Microsoft Print to PDF', 'XP-80C'], defecto: 'Microsoft Print to PDF' };
      if (cmd === 'plugin:autostart|is_enabled') return false;
      if (cmd === 'imprimir' && window.__falla) throw 'No se pudo abrir la impresora "XP-80C"';
      return null;
    } } };
  });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  const inv = () => page.evaluate(() => window.__inv.slice());
  const bytes = b64 => Buffer.from(b64, 'base64');
  // Permisos del programa: Tauri revisa el ORIGEN de la página (encabezado Origin, sin la ruta /EL_timonel/pos/)
  const capa = JSON.parse(fs.readFileSync(path.join(RAIZ, 'apps/caja-windows/src-tauri/capabilities/caja.json'), 'utf8'));
  const inicio = fs.readFileSync(path.join(RAIZ, 'apps/caja-windows/www/index.html'), 'utf8');
  const cajaUrl = (inicio.match(/var CAJA = '([^']+)'/) || [])[1];
  ok(cajaUrl && await page.evaluate(([urls, origen]) => urls.some(u => new URLPattern(u).test(origen)), [capa.remote.urls, new URL(cajaUrl).origin + '/']),
    'programa: el permiso de la Caja web coincide con el origen que revisa Tauri (' + (cajaUrl && new URL(cajaUrl).origin) + ')');
  ok(['allow-impresoras', 'allow-imprimir', 'allow-pantalla-completa', 'autostart:allow-is-enabled'].every(x => capa.permissions.includes(x)), 'programa: tiene permiso para impresoras, imprimir, pantalla completa e inicio');
  // Sin configurar nada: busca sola la térmica (no el PDF predeterminado) y nunca abre la ventana de imprimir
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => window.__inv.filter(i => i.cmd === 'imprimir').length >= 2);
  let im0 = (await inv()).filter(i => i.cmd === 'imprimir');
  ok(im0.every(i => i.args.impresora === 'XP-80C') && bytes(im0[0].args.datos).includes(Buffer.from([0x1b, 0x70])) && im0.length === 2,
    'sin configurar: abre el cajón e imprime solo en la térmica XP-80C (no en el PDF predeterminado)');
  await page.click('#tImprimir'); await page.waitForFunction(() => window.__inv.filter(i => i.cmd === 'imprimir').length === 3);
  ok((await page.evaluate(() => window.__dialogo)) === 0, 'sin configurar: Imprimir va directo, sin la ventana de imprimir de Windows');
  await page.evaluate(() => { cerrarVentana(); window.__inv = []; });
  // Menú y ajustes
  await page.click('#hMenu');
  ok(await page.isVisible('#mImpresora') && await page.isVisible('#mCajon'), 'Windows: el menú muestra "Impresora y cajón" y "Abrir cajón"');
  await page.click('#mImpresora'); await page.waitForFunction(() => document.querySelectorAll('#iNom option').length > 2);
  ok((await page.inputValue('#iNom')) === 'XP-80C' && (await texto(page, '#iNom')).includes('(predeterminada)'), 'ajustes: lista las impresoras de Windows y sugiere la térmica (XP-80C)');
  await foto(page, 'windows-impresora');
  await page.click('#iProbar'); await page.waitForFunction(() => window.__inv.some(i => i.cmd === 'imprimir'));
  let im = (await inv()).filter(i => i.cmd === 'imprimir');
  let b = bytes(im[0].args.datos);
  ok(im[0].args.impresora === 'XP-80C' && b[0] === 0x1b && b[1] === 0x40, 'probar impresión: va directo a la XP-80C empezando con ESC @');
  const iv = b.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0x00]));
  ok(iv > 0 && b[iv + 4] === 72 && b[iv + 5] === 0, 'ticket: imagen ESC/POS de 576 puntos (72 bytes por línea)');
  ok(b.slice(-7).equals(Buffer.from([0x1b, 0x64, 0x04, 0x1d, 0x56, 0x42, 0x00])), 'ticket: termina avanzando el papel y cortando');
  ok(b.slice(iv + 8, iv + 8 + 72 * 128).some(x => x !== 0), 'ticket: la imagen tiene texto (puntos negros)');
  ok(!b.includes(Buffer.from([0x1b, 0x70])), 'probar impresión: no abre el cajón');
  if (FOTOS) { // lo que saldría en el papel: se vuelve a dibujar la imagen ESC/POS
    const url = await page.evaluate(b64 => {
      const b = Uint8Array.from(atob(b64), c => c.charCodeAt(0)), filas = [];
      for (let i = 0; i < b.length - 7; i++) if (b[i] === 0x1d && b[i + 1] === 0x76 && b[i + 2] === 0x30) {
        const w = b[i + 4] + b[i + 5] * 256, h = b[i + 6] + b[i + 7] * 256;
        for (let y = 0; y < h; y++) filas.push(b.subarray(i + 8 + y * w, i + 8 + (y + 1) * w)); i += 8 + w * h - 1;
      }
      const c = document.createElement('canvas'); c.width = 576; c.height = filas.length;
      const x = c.getContext('2d'), d = x.createImageData(576, filas.length);
      filas.forEach((f, y) => { for (let px = 0; px < 576; px++) { const on = f[px >> 3] & (0x80 >> (px & 7)), k = (y * 576 + px) * 4; d.data[k] = d.data[k + 1] = d.data[k + 2] = on ? 0 : 255; d.data[k + 3] = 255; } });
      x.putImageData(d, 0, 0); return c.toDataURL();
    }, im[0].args.datos);
    fs.writeFileSync(path.join(__dirname, CAPT, 'windows-papel-prueba.png'), Buffer.from(url.split(',')[1], 'base64'));
  }
  await page.click('#iCajonP'); await page.waitForFunction(() => window.__inv.filter(i => i.cmd === 'imprimir').length === 2);
  im = (await inv()).filter(i => i.cmd === 'imprimir');
  ok(bytes(im[1].args.datos).equals(Buffer.from([0x1b, 0x40, 0x1b, 0x70, 0x00, 0x19, 0xfa])), 'probar cajón: envía solo la orden de abrir el cajón (ESC p)');
  ok(!(await page.evaluate(() => localStorage.getItem('pos.imp.v1'))), 'probar no guarda los ajustes hasta tocar Guardar');
  await page.check('#iInicio'); await page.check('#iCompleta'); await page.click('#iGuardar');
  const cmds = (await inv()).map(i => i.cmd);
  ok(cmds.includes('plugin:autostart|enable') && (await inv()).some(i => i.cmd === 'pantalla_completa' && i.args.si === true), 'guardar: activa "abrir al prender el PC" y la pantalla completa');
  ok(JSON.parse(await page.evaluate(() => localStorage.getItem('pos.imp.v1'))).nom === 'XP-80C', 'guardar: la impresora queda guardada en este equipo');
  // Cobro en efectivo: abre el cajón al tiro y luego imprime el ticket con número
  await page.evaluate(() => { window.__inv = []; });
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod-pack');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => window.__inv.filter(i => i.cmd === 'imprimir').length >= 2);
  im = (await inv()).filter(i => i.cmd === 'imprimir');
  ok(bytes(im[0].args.datos).equals(Buffer.from([0x1b, 0x40, 0x1b, 0x70, 0x00, 0x19, 0xfa])), 'efectivo: primero abre el cajón');
  ok(bytes(im[1].args.datos).includes(Buffer.from([0x1d, 0x76, 0x30, 0x00])) && im.length === 2, 'efectivo: después imprime el ticket (una sola vez)');
  if (FOTOS) fs.writeFileSync(path.join(__dirname, CAPT, 'windows-ticket.b64'), im[1].args.datos);
  ok(await page.evaluate(() => productos.p.p1.stock === 4), 'pack: en pantalla el stock baja 6 (10 → 4), igual que en la base');
  await page.evaluate(() => cerrarVentana());
  // Débito: no abre el cajón, sí imprime
  await page.evaluate(() => { window.__inv = []; });
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('[data-m="debito"]'); await page.click('#cOk');
  await page.waitForFunction(() => window.__inv.some(i => i.cmd === 'imprimir'));
  await page.waitForTimeout(300);
  im = (await inv()).filter(i => i.cmd === 'imprimir');
  ok(im.length === 1 && !bytes(im[0].args.datos).includes(Buffer.from([0x1b, 0x70])), 'débito: imprime el ticket sin abrir el cajón');
  // Reimprimir desde el comprobante
  await page.click('#tImprimir'); await page.waitForFunction(() => window.__inv.filter(i => i.cmd === 'imprimir').length === 2);
  ok(true, 'el botón Imprimir del comprobante imprime directo');
  await page.evaluate(() => cerrarVentana());
  // Sin internet: imprime igual (sin número), y no lo repite al volver
  await page.evaluate(() => { window.__inv = []; });
  S.caido = true;
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('[data-m="debito"]'); await page.click('#cOk');
  await page.waitForFunction(() => window.__inv.some(i => i.cmd === 'imprimir'), null, { timeout: 15000 });
  S.caido = false; await page.evaluate(() => enviarCola()); await page.waitForTimeout(400);
  ok((await inv()).filter(i => i.cmd === 'imprimir').length === 1, 'sin internet: imprime igual y al volver no lo repite');
  await page.evaluate(() => cerrarVentana());
  // Impresora con problemas: avisa y la venta queda igual
  await page.evaluate(() => { window.__inv = []; window.__falla = true; });
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('[data-m="debito"]'); await page.click('#cOk');
  await page.waitForFunction(() => /No se imprimió/.test(document.getElementById('toast').textContent));
  ok(S.ventas.length >= 4, 'impresora apagada: avisa "No se imprimió" y la venta queda registrada');
  await page.evaluate(() => { window.__falla = false; cerrarVentana(); });
  // Sin "imprimir al cobrar": no imprime
  await page.evaluate(() => { window.__inv = []; localStorage.setItem('pos.imp.v1', JSON.stringify({ nom: 'XP-80C', auto: false, cajon: false })); });
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk'); await page.waitForSelector('#tNueva');
  await page.waitForTimeout(500);
  ok(!(await inv()).some(i => i.cmd === 'imprimir'), 'sin "imprimir al cobrar" ni cajón: no envía nada a la impresora');
  await page.evaluate(() => cerrarVentana());
  // Cierre de caja: Imprimir va directo
  await page.evaluate(() => { window.__inv = []; });
  await page.click('#hMenu'); await page.click('#mCierre'); await page.waitForSelector('#kCont');
  await page.fill('#kCont', '0'); await page.fill('#kDeja', '0'); await page.click('#kOk');
  await page.waitForSelector('#kImprimir');
  await page.click('#kImprimir'); await page.waitForFunction(() => window.__inv.some(i => i.cmd === 'imprimir'));
  ok(true, 'cierre: Imprimir va directo a la impresora');
  ok(errores.length === 0, 'Windows: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // Solo hay impresoras PDF: avisa y tampoco abre la ventana de imprimir (también con __TAURI_INTERNALS__ sin __TAURI__)
  const S3 = nuevoServidor();
  const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx3.addInitScript(() => {
    window.__inv = []; window.__dialogo = 0; window.print = () => { window.__dialogo++; };
    window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
      window.__inv.push({ cmd, args: args || {} });
      if (cmd === 'impresoras') return { lista: ['Microsoft Print to PDF', 'Microsoft XPS Document Writer'], defecto: 'Microsoft Print to PDF' };
      return null;
    } };
  });
  const page3 = await ctx3.newPage();
  await page3.addInitScript(() => { const v = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = (c, a) => window.__acl && c === 'impresoras' ? Promise.reject('Command impresoras not allowed by ACL') : v(c, a); });
  await conectar(page3, S3); await page3.goto(URL_APP);
  await ingresar(page3); await pin(page3, 'Cristobal', '1234'); await page3.waitForSelector('#pVenta:not(.oculto)');
  await page3.fill('#q', 'galletas'); await page3.click('#zProductos .prod');
  await page3.click('#bCobrar'); await page3.click('[data-m="debito"]'); await page3.click('#cOk');
  await page3.waitForFunction(() => /No encontré la impresora/.test(document.getElementById('toast').textContent));
  ok(!(await page3.evaluate(() => window.__inv.some(i => i.cmd === 'imprimir'))) && (await page3.evaluate(() => window.__dialogo)) === 0,
    'solo impresoras PDF: avisa "No encontré la impresora", no manda nada al PDF ni abre la ventana de imprimir');
  await page3.evaluate(() => { cerrarVentana(); window.__acl = true; });
  await page3.click('#hMenu'); await page3.click('#mImpresora');
  await page3.waitForFunction(() => /instalador nuevo/.test(document.getElementById('iAv').textContent));
  ok(true, 'programa antiguo sin permiso: avisa en español que hay que instalar el instalador nuevo');
  await ctx3.close();
  // En el navegador (sin app de Windows) el menú no muestra estas opciones
  const S2 = nuevoServidor();
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page2 = await ctx2.newPage();
  await conectar(page2, S2); await page2.goto(URL_APP);
  await ingresar(page2); await pin(page2, 'Cristobal', '1234'); await page2.waitForSelector('#pVenta:not(.oculto)');
  await page2.click('#hMenu');
  ok(!(await page2.isVisible('#mImpresora')), 'navegador: el menú no muestra "Impresora y cajón"');
  await ctx2.close();
}

// Versión web sin internet: el trabajador (pos/sw.js) entrega la última copia guardada.
async function pruebaSinInternet(browser) {
  const http = require('http');
  const tipos = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
  const srv = http.createServer((q, r) => {
    let f = decodeURIComponent(q.url.split('?')[0]).replace(/^\/pos\//, '');
    if (!f || f.endsWith('/')) f += 'index.html';
    const ruta = path.join(RAIZ, 'pos', f);
    if (!ruta.startsWith(path.join(RAIZ, 'pos')) || !fs.existsSync(ruta)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'Content-Type': tipos[path.extname(ruta)] || 'application/octet-stream' }); r.end(fs.readFileSync(ruta));
  });
  await new Promise(res => srv.listen(0, '127.0.0.1', res));
  const base = 'http://127.0.0.1:' + srv.address().port + '/pos/';
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await ctx.route(SB + '/**', r => r.abort());
  // file:// (pruebas, APK): no se registra
  const p0 = await ctx.newPage(); await p0.goto(URL_APP);
  ok(!(await p0.evaluate(() => navigator.serviceWorker && navigator.serviceWorker.controller)), 'sin internet: en file:// no se instala el trabajador');
  await p0.close();
  await page.goto(base);
  // en http://127.0.0.1 la página no lo registra (solo https); se registra a mano para probarlo
  ok(!(await page.evaluate(() => navigator.serviceWorker.getRegistrations().then(l => l.length))), 'sin internet: solo se registra en https');
  await page.evaluate(() => navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready));
  await page.reload(); await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForTimeout(300);
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('#pLogin:not(.oculto), #pVenta:not(.oculto)', { timeout: 8000 }).catch(() => {});
  const ver = await page.evaluate(() => typeof VERSION === 'string' ? VERSION : '');
  ok(/^1\.\d+$/.test(ver), 'sin internet: la Caja abre con la copia guardada (versión ' + ver + ')');
  ok(await page.evaluate(() => fetch('zxing.min.js').then(r => r.ok).catch(() => false)), 'sin internet: el lector (zxing) también queda guardado');
  ok(await page.evaluate(() => fetch('https://gljfxzqadxgyqexvbtcz.supabase.co/rest/v1/x').then(() => false).catch(() => true)), 'sin internet: Supabase no se sirve desde la copia');
  await ctx.setOffline(false);
  ok(!errores.length, 'sin internet: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close(); srv.close();
}

// Inicio: botones grandes después del PIN
async function pruebaInicio(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")');
  for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk');
  await page.waitForSelector('#pInicio:not(.oculto)');
  ok((await texto(page, '#iHola')).includes('Hola, Cristobal') && (await texto(page, '#iNeg')).includes('El Timonel · Caja 1'), 'inicio: después del PIN saluda con el nombre, la fecha y la caja');
  const ids = await page.evaluate(() => [...document.querySelectorAll('#iBotones button')].map(b => b.id));
  ok(['iVender', 'iIngreso', 'iEgreso', 'iVentas', 'iCierre', 'iProductos', 'iUsuario'].every(i => ids.includes(i)) && !ids.some(i => ['iUsuarios', 'iCajas', 'iNegocio', 'iImpresora'].includes(i)),
    'inicio (admin): Vender, Ingreso, Egreso, Ventas del día, Cierre, Productos y Cambiar usuario (la configuración va en el Menú)');
  await foto(page, 'inicio');
  // Ventas del día se abre encima y al cerrar sigue en el Inicio
  await page.click('#iVentas'); await page.waitForSelector('#ventana:not(.oculto)');
  await page.evaluate(() => cerrarVentana());
  ok(await page.isVisible('#pInicio'), 'inicio: Ventas del día se abre y al cerrar vuelve al Inicio');
  // Menú desde el Inicio: ofrece Vender
  await page.click('#iMenu'); ok(await page.isVisible('#mVender') && !(await page.isVisible('#mInicio')), 'inicio: el menú ofrece "Vender"');
  await page.click('#mVender'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok(true, 'inicio: Menú → Vender abre la venta');
  await page.click('#zProductos .prod >> nth=0');
  await page.click('#hInicio'); await page.waitForSelector('#pInicio:not(.oculto)');
  ok((await texto(page, '#iVender')).includes('Seguir con la venta') && (await texto(page, '#iVender')).includes('1 producto en la venta'), 'inicio: con productos en el carro dice "Seguir con la venta (1 producto)"');
  // Recargar con un carro a medias: primero pide quién atiende y después sigue en la venta
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto), #pInicio:not(.oculto), #pVenta:not(.oculto)');
  ok(await page.isVisible('#pPin') && (await texto(page, '#pinSub')) === '¿Quién atiende?', 'inicio: al abrir la app lo primero es elegir el usuario');
  await page.click('#pinUsuarios button:has-text("Cristobal")');
  for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto), #pVenta:not(.oculto)');
  ok(await page.isVisible('#pVenta') && (await page.locator('#items .item').count()) === 1, 'inicio: al reabrir con una venta a medias, después del PIN sigue en la venta');
  await page.click('#cVaciar'); if (await page.isVisible('#cfSi')) await page.click('#cfSi');
  await page.click('#hMenu'); ok(await page.isVisible('#mInicio'), 'venta: el menú ofrece "Inicio"');
  await page.click('#mInicio'); await page.waitForSelector('#pInicio:not(.oculto)');
  // Pistola en el Inicio: el código pasa a la venta y se agrega
  await page.keyboard.type('7809876543210'); await page.keyboard.press('Enter');
  await page.waitForSelector('#pVenta:not(.oculto)');
  await page.waitForFunction(() => carro.some(i => i.pid === 'p2')).catch(() => {});
  ok(await page.evaluate(() => carro.some(i => i.pid === 'p2')), 'inicio: escanear con la pistola en el Inicio abre la venta y agrega el producto');
  await page.click('#cVaciar'); if (await page.isVisible('#cfSi')) await page.click('#cfSi');
  // Recargar con el carro vacío: pide el usuario y abre el Inicio
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)');
  ok(!(await page.evaluate(() => localStorage.getItem('pos.usr.v1'))), 'al abrir la app no queda ningún usuario elegido de antes');
  await page.click('#pinUsuarios button:has-text("Cristobal")');
  for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto), #pVenta:not(.oculto)');
  ok(await page.isVisible('#pInicio'), 'inicio: al reabrir la app (sin venta a medias), después del PIN se abre el Inicio');
  // Vendedor: sin botones de administrador
  await page.click('#iUsuario'); await page.click('#pinUsuarios button:has-text("Ana")');
  for (const d of '5555') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  const ids2 = await page.evaluate(() => [...document.querySelectorAll('#iBotones button')].map(b => b.id));
  ok(['iVender', 'iIngreso', 'iEgreso', 'iCierre'].every(i => ids2.includes(i)) && !ids2.includes('iProductos'),
    'inicio (vendedor): Vender, Ingreso, Egreso, Ventas, Cierre y Cambiar usuario (sin Productos)');
  ok(errores.length === 0, 'inicio: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // Programa de Windows (admin): también Impresora y cajón
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx2.addInitScript(() => { window.__TAURI__ = { core: { invoke: async () => null } }; });
  const p2 = await ctx2.newPage();
  await conectar(p2, nuevoServidor()); await p2.goto(URL_APP); await ingresar(p2);
  await p2.click('#pinUsuarios button:has-text("Cristobal")');
  for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]');
  await p2.click('#pinOk'); await p2.waitForSelector('#pInicio:not(.oculto)');
  await p2.click('#iMenu');
  ok(await p2.isVisible('#mImpresora') && await p2.isVisible('#mCajon') && await p2.isVisible('#mUsuarios') && await p2.isVisible('#mNegocio'),
    'menú (Windows, admin): Usuarios, Datos del comprobante, Impresora y cajón, Abrir cajón');
  await ctx2.close();
}

// Ingresos y egresos de efectivo (proveedor, retiro con autorización, ingreso) y su efecto en el cierre
async function pruebaMovimientos(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  const entrar = async (nom, clave) => {
    await page.click('#pinUsuarios button:has-text("' + nom + '")');
    for (const d of clave) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  };
  const toastTxt = () => page.evaluate(() => document.getElementById('toast').textContent);
  await entrar('Cristobal', '1234');
  // Ingreso
  await page.click('#iIngreso'); await page.waitForSelector('#mvMonto');
  ok(!(await page.isVisible('#mvProv')) && await page.isVisible('#mvMot [data-v="ingreso"].sel') && !(await page.isVisible('#mvGuiaZ')), 'ingreso: parte en «Ingreso de efectivo» y solo pide monto y nota');
  await page.click('#mvOk'); ok((await texto(page, '#mvAv')).includes('monto'), 'ingreso: sin monto avisa');
  await page.fill('#mvMonto', '10000'); await page.fill('#mvNota', 'Sencillo');
  ok((await texto(page, '#mvOk')).includes('$10.000'), 'ingreso: el botón muestra el monto');
  await page.click('#mvOk'); await page.waitForSelector('#ventana.oculto', { state: 'attached' });
  ok(S.movs.length === 1 && S.movs[0].tipo === 'ingreso' && S.movs[0].monto === 10000 && S.movs[0].nota === 'Sencillo' && S.movs[0].us === 'adm1',
    'ingreso: se registra en la base con monto, nota y quién');
  ok((await toastTxt()).includes('Ingreso de efectivo de $10.000 registrado'), 'ingreso: confirma con un aviso');
  // Egreso a proveedor
  await page.click('#iEgreso'); await page.waitForSelector('#mvMot');
  ok(await page.isVisible('#mvProv'), 'egreso: parte en "Pago a proveedor" y pide el proveedor');
  await page.fill('#mvMonto', '3000'); await page.click('#mvOk');
  ok((await texto(page, '#mvAv')).includes('proveedor'), 'egreso: sin proveedor avisa');
  await page.fill('#mvProv', 'Distribuidora Sur'); await page.click('#mvOk'); await page.waitForSelector('#ventana.oculto', { state: 'attached' });
  ok(S.movs[1].motivo === 'proveedor' && S.movs[1].proveedor === 'Distribuidora Sur' && S.movs[1].tipo === 'egreso', 'egreso: pago a proveedor registrado');
  await page.click('#iEgreso'); await page.waitForSelector('#mvProvL', { state: 'attached' });
  ok((await page.evaluate(() => [...document.querySelectorAll('#mvProvL option')].map(o => o.value))).includes('Distribuidora Sur'), 'egreso: recuerda los proveedores para elegirlos rápido');
  // No se saca más de lo que hay (hay 10.000 − 3.000 = 7.000)
  await page.click('#mvMot button[data-v="retiro"]');
  await page.waitForFunction(() => /Efectivo en la caja/.test(document.getElementById('mvHay').textContent));
  ok((await texto(page, '#mvHay')).includes('$7.000'), 'egreso: muestra el efectivo que hay en la caja ($7.000)');
  ok(await visible(page, '.mv-cab.t-rojo') && (await texto(page, '.mv-cab')).includes('Egreso de efectivo'), 'egreso: encabezado rojo con caja y usuario');
  await foto(page, 'egreso');
  await page.fill('#mvMonto', '7001');
  ok((await texto(page, '#mvHay')).includes('No alcanza'), 'egreso: avisa al escribir un monto mayor al que hay');
  const antes = S.movLlamadas; await page.click('#mvOk');
  ok((await texto(page, '#mvAv')).includes('No hay suficiente efectivo en la caja: hay $7.000') && S.movLlamadas === antes, 'egreso: no deja registrar más de lo que hay (ni lo envía)');
  await page.evaluate(() => cerrarVentana());
  await page.click('#iEgreso'); await page.waitForSelector('#mvMot');
  // Retiro del administrador: no pide PIN
  await page.click('#mvMot button[data-v="retiro"]');
  ok(!(await page.isVisible('#mvProv')), 'retiro: no pide proveedor');
  await page.fill('#mvMonto', '2000'); await page.click('#mvOk'); await page.waitForSelector('#ventana.oculto', { state: 'attached' });
  ok(S.movs[2].motivo === 'retiro' && S.movs[2].aut === 'adm1', 'retiro del administrador: queda autorizado por él mismo, sin pedir PIN');
  // Vendedora: retiro con PIN del administrador
  await page.click('#iUsuario'); await entrar('Ana', '5555');
  await page.click('#iEgreso'); await page.waitForSelector('#mvMot');
  await page.click('#mvMot button[data-v="retiro"]'); await page.fill('#mvMonto', '1000'); await page.click('#mvOk');
  ok(await page.isVisible('#mvAut') && S.movs.length === 3, 'retiro de vendedora: pide la autorización de un administrador');
  await page.fill('#mvAutPin', '9999'); await clicAut(page, '#mvAutOk');
  ok((await texto(page, '#mvAv')).includes('PIN incorrecto') && S.movs.length === 3, 'retiro: con PIN malo no se registra');
  await page.fill('#mvAutPin', '1234'); await clicAut(page, '#mvAutOk'); await page.waitForSelector('#ventana.oculto', { state: 'attached' });
  ok(S.movs[3].motivo === 'retiro' && S.movs[3].us === 'emp1' && S.movs[3].aut === 'adm1' && S.movs[3].aut_nom === 'Cristobal',
    'retiro: con el PIN del administrador se registra (hizo Ana, autorizó Cristobal)');
  // Sin internet: queda en cola y se envía después
  S.caido = true;
  await page.click('#iIngreso'); await page.fill('#mvMonto', '500'); await page.click('#mvOk'); await page.waitForSelector('#ventana.oculto', { state: 'attached' });
  ok((await page.evaluate(() => movCola.length)) === 1 && (await toastTxt()).includes('sin internet'), 'sin internet: el ingreso queda guardado para enviarlo después');
  ok((await texto(page, '#iEgreso')).includes('1 por enviar'), 'sin internet: el Inicio muestra cuántos faltan por enviar');
  S.caido = false; await page.evaluate(() => enviarCola());
  await page.waitForFunction(() => movCola.length === 0);
  ok(S.movs.length === 5 && S.movs[4].monto === 500, 'al volver internet se envía (una sola vez)');
  // Venta en efectivo y cierre
  await page.click('#iVender'); await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk'); await page.waitForSelector('#tNueva'); await page.evaluate(() => cerrarVentana());
  await page.click('#hMenu'); ok(await page.isVisible('#mIngreso') && await page.isVisible('#mEgreso'), 'menú: también tiene Ingreso y Egreso');
  await page.click('#mCierre'); await page.waitForSelector('#kCont');
  const cuadre = await texto(page, '#kCuadre');
  ok(cuadre.includes('+ ingresos $10.500') && cuadre.includes('− egresos $6.000') && cuadre.includes('debería haber $6.490'),
    'cierre: fondo 0 + ventas 1.990 + ingresos 10.500 − egresos 6.000 = $6.490');
  ok((await page.locator('#kCuerpo .item.mov').count()) === 5 && !(await page.isVisible('[data-anmov]')), 'cierre: lista los 5 movimientos (la vendedora no los puede anular)');
  await page.evaluate(() => cerrarVentana());
  // El administrador anula un retiro mal ingresado
  await page.click('#hInicio'); await page.click('#iUsuario'); await entrar('Cristobal', '1234');
  await page.click('#iCierre'); await page.waitForSelector('[data-anmov]');
  await foto(page, 'cierre-movimientos');
  await page.click('[data-anmov="' + S.movs[3].id + '"]'); await page.click('#cfSi');
  await page.waitForFunction(() => /debería haber \$7\.490/.test(document.getElementById('kCuadre') && document.getElementById('kCuadre').textContent));
  ok(S.movs[3].anulado, 'cierre: el administrador anula un movimiento y el cuadre se recalcula ($7.490)');
  await page.fill('#kCont', '7490'); await page.fill('#kDeja', '0');
  ok((await texto(page, '#kCuadre')).includes('Cuadra'), 'cierre: contando $7.490 cuadra');
  await page.click('#kOk'); await page.waitForSelector('#kImprimir');
  const tk = await texto(page, '#ventana');
  ok(tk.includes('Ingresos de efectivo') && tk.includes('Pagos a proveedores') && tk.includes('Retiros de caja') && tk.includes('Distribuidora Sur') && tk.includes('INGRESOS Y EGRESOS'),
    'comprobante del cierre: muestra ingresos, pagos a proveedores, retiros y el detalle');
  ok(S.cierres[0].diferencia === 0 && S.cierres[0].ingresos === 10500 && S.cierres[0].egresos === 5000, 'cierre: guarda ingresos y egresos y cuadra');
  ok(errores.length === 0, 'movimientos: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // Programa de Windows: el egreso abre el cajón e imprime el comprobante para firmar
  const S2 = nuevoServidor();
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx2.addInitScript(() => { window.__inv = []; window.__TAURI__ = { core: { invoke: async (cmd, args) => { window.__inv.push({ cmd, args }); return cmd === 'impresoras' ? { lista: ['XP-80C'], defecto: 'XP-80C' } : null; } } }; });
  const p2 = await ctx2.newPage();
  await conectar(p2, S2); await p2.goto(URL_APP); await ingresar(p2);
  await p2.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]'); await p2.click('#pinOk');
  await p2.waitForSelector('#pInicio:not(.oculto)');
  await p2.click('#iIngreso'); await p2.fill('#mvMonto', '5000'); await p2.click('#mvOk'); await p2.waitForSelector('#ventana.oculto', { state: 'attached' });
  await p2.evaluate(() => { window.__inv = []; });
  await p2.click('#iEgreso'); await p2.waitForFunction(() => /Efectivo en la caja/.test(document.getElementById('mvHay').textContent)); await p2.fill('#mvProv', 'Agua Sur'); await p2.fill('#mvMonto', '4500'); await p2.click('#mvOk');
  await p2.waitForFunction(() => window.__inv.filter(i => i.cmd === 'imprimir').length >= 2);
  const im = await p2.evaluate(() => window.__inv.filter(i => i.cmd === 'imprimir').map(i => i.args.datos));
  ok(Buffer.from(im[0], 'base64').equals(Buffer.from([0x1b, 0x40, 0x1b, 0x70, 0x00, 0x19, 0xfa])) && Buffer.from(im[1], 'base64').includes(Buffer.from([0x1d, 0x76, 0x30, 0x00])),
    'Windows: el egreso abre el cajón e imprime el comprobante para firmar');
  // Sin internet no se puede revisar el efectivo: se registra igual (la plata ya salió) y la base lo acepta al volver
  S2.caido = true;
  await p2.click('#iEgreso'); await p2.waitForFunction(() => /Sin internet/.test(document.getElementById('mvHay').textContent));
  await p2.fill('#mvProv', 'Gas'); await p2.fill('#mvMonto', '99000'); await p2.click('#mvOk'); await p2.waitForSelector('#ventana.oculto', { state: 'attached' });
  ok(await p2.evaluate(() => movCola.length === 1 && movCola[0].p.sin_red === true), 'sin internet: el egreso queda en cola marcado "sin revisar"');
  S2.caido = false; await p2.evaluate(() => enviarCola()); await p2.waitForFunction(() => movCola.length === 0);
  ok(S2.movs.some(m => m.monto === 99000), 'sin internet: al volver, la base lo acepta');
  await ctx2.close();
}

// Sin familias: no se muestran los botones
async function pruebaSinFamilias(browser) {
  const S = nuevoServidor();
  S.productos.forEach(p => { p.fam = ''; });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok(!(await page.isVisible('#zFams')) && (await page.locator('#zProductos .grupo').count()) === 0, 'sin familias: no hay botones de familia ni títulos de grupo');
  await ctx.close();
}

// Productos con códigos EAN/UPC reales (con dígito verificador válido) para probar la cámara
function conCodigosReales(S) {
  S.productos.push({ id: 'p5', cod: '7802215505263', nom: 'Leche Entera 1 L', uni: 'unidad', pre: 1100, stock: 20, min: 0, del: false, srv: 1004 },
                   { id: 'p6', cod: '036000291452', nom: 'Pañuelos UPC', uni: 'unidad', pre: 1500, stock: 5, min: 0, del: false, srv: 1005 });
  return S;
}

async function pruebaLectorReglas(browser) {
  const S = conCodigosReales(nuevoServidor());
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pVenta:not(.oculto)');
  const r = await page.evaluate(() => {
    const out = {};
    out.gtin = [gtinOk('7802215505263'), gtinOk('7802215505264'), gtinOk('036000291452'), gtinOk('96385074'), gtinOk('12345678')];
    out.upce = expandirUPCE('04252614');
    out.nec = [lecturasNecesarias('7802215505263', 'EAN_13'), lecturasNecesarias('7802215505264', 'ean_13'), lecturasNecesarias('12345678901234', 'ITF'),
               lecturasNecesarias('123456', 'itf'), lecturasNecesarias('ABC', 'CODE_128'), lecturasNecesarias('AB12', 'code_128'), lecturasNecesarias('http://x', 'qr_code')];
    // Filtro con reloj simulado
    let t = 1000; const real = Date.now; Date.now = () => t; const ok = [];
    const f = nuevoFiltro(c => ok.push(c));
    f('7802215505263', 'ean_13'); out.unaVez = ok.length;
    t += 100; f('7802215505263', 'ean_13'); out.dosVeces = ok.length;
    for (let i = 0; i < 20; i++) { t += 100; f('7802215505263', 'ean_13'); } out.sigueFrente = ok.length;
    t += 1500; f('7802215505263', 'ean_13'); t += 100; f('7802215505263', 'ean_13'); out.vuelve = ok.length;
    t += 2000; f('AB12CD', 'code_128'); t += 100; f('AB12CD', 'code_128'); out.code128dos = ok.length; t += 100; f('AB12CD', 'code_128'); out.code128tres = ok.length;
    t += 2000; f('7802215505263', 'ean_13'); t += 2000; f('7802215505263', 'ean_13'); out.separadas = ok.length;
    Date.now = real;
    out.busca = [buscarCodigo('0036000291452') && buscarCodigo('0036000291452').id, buscarCodigo('7802215505263').id, buscarCodigo('999') === null];
    return out;
  });
  ok(JSON.stringify(r.gtin) === '[true,false,true,true,false]', 'lector: revisa el dígito verificador de EAN-13, UPC-A y EAN-8');
  ok(r.upce === '042100005264', 'lector: convierte UPC-E a UPC-A para revisarlo');
  ok(JSON.stringify(r.nec) === '[2,0,0,0,0,3,0]', 'lector: EAN válido pide 2 lecturas, Code128 3; descarta EAN malos, ITF que no son de caja y QR');
  ok(r.unaVez === 0 && r.dosVeces === 1, 'lector: una sola lectura no basta; dos iguales seguidas sí');
  ok(r.sigueFrente === 1, 'lector: si el código se queda frente a la cámara no suma más unidades');
  ok(r.vuelve === 2, 'lector: al retirarlo y mostrarlo de nuevo, suma otra unidad');
  ok(r.code128dos === 2 && r.code128tres === 3, 'lector: Code128 necesita 3 lecturas iguales');
  ok(r.separadas === 3, 'lector: dos lecturas muy separadas en el tiempo no cuentan como confirmación');
  ok(JSON.stringify(r.busca) === '["p6","p5",true]', 'lector: encuentra el producto aunque el código venga con un 0 adelante (UPC-A leído como EAN-13)');
  await ctx.close();
}

async function pruebaLectorNativo(browser) {
  const S = conCodigosReales(nuevoServidor());
  const ctx = await browser.newContext({ viewport: { width: 800, height: 1280 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => {
    const n = window.__ml = { llamadas: [], oyente: null };
    const reg = (k, r) => async o => { n.llamadas.push([k, o]); return r; };
    window.Capacitor = { isNativePlatform: () => true, Plugins: { BarcodeScanner: {
      requestPermissions: reg('permiso', { camera: 'granted' }),
      addListener: (ev, cb) => { n.oyente = cb; n.evento = ev; return { remove: () => { n.oyente = null; n.llamadas.push(['quitar']); } }; },
      startScan: reg('iniciar'), stopScan: reg('detener'), enableTorch: reg('luz'), disableTorch: reg('sinLuz'),
      getMaxZoomRatio: reg('zoomMax', { zoomRatio: 8 }), setZoomRatio: reg('zoom')
    } } };
    // Simula que la cámara ve un código (como lo envía ML Kit)
    window.__ver = (raw, format) => n.oyente && n.oyente({ barcodes: [{ rawValue: raw, displayValue: raw, format }] });
  });
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.tap('#bEscanear'); await page.waitForFunction(() => window.__ml.llamadas.some(l => l[0] === 'iniciar'));
  const ini = await page.evaluate(() => window.__ml.llamadas.find(l => l[0] === 'iniciar')[1]);
  ok(ini.resolution === 2 && ini.formats.includes('EAN_13') && !ini.formats.includes('QR_CODE') && !ini.formats.includes('CODABAR'),
     'app Android: usa el lector nativo (ML Kit) a 1920×1080, solo con formatos de productos');
  ok(await page.evaluate(() => document.documentElement.classList.contains('cam-nativo') && getComputedStyle(document.getElementById('pVenta')).visibility === 'hidden'
     && getComputedStyle(document.getElementById('escListo')).visibility === 'visible'), 'app Android: la página se vuelve transparente para ver la cámara; quedan el recuadro y los botones');
  const cuantos = () => page.evaluate(() => carro.reduce((a, i) => a + i.cant, 0));
  const ver = async (raw, fmt, veces, pausa) => { for (let i = 0; i < (veces || 1); i++) { await page.evaluate(([r, f]) => window.__ver(r, f), [raw, fmt]); await esperar(pausa || 60); } };
  await ver('12345678901234', 'ITF', 6); await ver('2002468', 'ITF', 6); await ver('7802215505264', 'EAN_13', 6);
  ok((await cuantos()) === 0, 'app Android: descarta lecturas con números de más o mal leídas (ITF falsos, dígito verificador malo)');
  await ver('7802215505263', 'EAN_13', 1);
  ok((await cuantos()) === 0, 'app Android: una lectura sola no agrega');
  await ver('7802215505263', 'EAN_13', 1);
  ok((await cuantos()) === 1 && (await texto(page, '#escMsg')).includes('Leche Entera'), 'app Android: dos lecturas iguales agregan el producto y lo muestra');
  await ver('7802215505263', 'EAN_13', 12, 80);
  ok((await cuantos()) === 1, 'app Android: con el código quieto frente a la cámara no se suman unidades');
  await esperar(1300); await ver('7802215505263', 'EAN_13', 2);
  ok((await cuantos()) === 2, 'app Android: al volver a mostrarlo suma la segunda unidad');
  await ver('0036000291452', 'EAN_13', 2);
  ok((await page.evaluate(() => carro.some(i => i.pid === 'p6'))), 'app Android: código UPC leído con un 0 adelante encuentra el producto');
  await page.tap('#escLuz'); await page.tap('#escZoom');
  ok(await page.evaluate(() => window.__ml.llamadas.some(l => l[0] === 'luz') && window.__ml.llamadas.some(l => l[0] === 'zoom' && l[1].zoomRatio === 2)),
     'app Android: linterna y zoom 2× funcionan');
  await ver('4006381333931', 'EAN_13', 2); await esperar(200);
  ok(await page.evaluate(() => !document.documentElement.classList.contains('cam-nativo') && window.__ml.llamadas.some(l => l[0] === 'detener') && window.__ml.oyente === null),
     'app Android: un código que no está en el inventario cierra la cámara');
  ok(await visible(page, '#vPre') && (await texto(page, '.ventana')).includes('4006381333931'), 'app Android: y ofrece la venta rápida con ese código');
  // Ficha de producto: la cámara llena el campo del código (no vende)
  await page.keyboard.press('Escape');
  const enCarro = await cuantos();
  await page.tap('#hMenu'); await page.tap('#mProductos'); if (FOTOS) { await esperar(150); await foto(page, 'cel-11-productos'); }
  await page.tap('#gpNuevo'); if (FOTOS) { await esperar(150); await foto(page, 'cel-12-producto'); }
  await page.tap('#gCam');
  await page.waitForFunction(() => document.documentElement.classList.contains('cam-nativo'));
  await ver('7802215505263', 'EAN_13', 2); await esperar(200);
  ok(await page.inputValue('#gCod') === '7802215505263' && (await cuantos()) === enCarro && !(await page.evaluate(() => document.documentElement.classList.contains('cam-nativo'))),
     'ficha de producto: la cámara pone el código en el campo, se cierra y no agrega nada al carro');
  ok((await texto(page, '#gCodAv')).includes('Ya está ingresado') && (await texto(page, '#gCodAv')).includes('Leche Entera'), 'ficha de producto: avisa al tiro si el código escaneado ya es de otro producto');
  await page.keyboard.press('Escape');
  await page.tap('#bEscanear'); await page.waitForFunction(() => document.documentElement.classList.contains('cam-nativo'));
  await ver('7802215505263', 'EAN_13', 2);
  ok((await cuantos()) === enCarro + 1, 'después, el botón de escanear vuelve a vender normalmente');
  await page.tap('#escListo');
  await page.keyboard.press('Escape');
  await page.tap('#bEscanear'); await page.waitForFunction(() => window.__ml.oyente);
  await page.tap('#escListo');
  ok(await page.evaluate(() => window.__ml.oyente === null && !document.documentElement.classList.contains('cam-nativo')), 'app Android: "Listo" apaga la cámara');
  ok(errores.length === 0, 'lector nativo: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaLectorWeb() {
  // Cámara simulada de Chromium mostrando un EAN-13 real (lector del navegador: ZXing)
  const video = path.join(require('os').tmpdir(), 'timonel-ean-7802215505263.y4m');
  if (!fs.existsSync(video)) require('child_process').execFileSync('python3', [path.join(__dirname, 'camara', 'generar.py'), '7802215505263', video]);
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + video] });
  const S = conCodigosReales(nuevoServidor());
  const ctx = await b.newContext({ viewport: { width: 1000, height: 800 }, permissions: ['camera'] });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#bEscanear');
  const leyo = await page.waitForFunction(() => carro.some(i => i.pid === 'p5'), null, { timeout: 15000 }).then(() => true, () => false);
  ok(leyo, 'navegador: la cámara lee el EAN-13 del video y agrega el producto');
  await foto(page, 'lector-web');
  await esperar(2500);
  ok(await page.evaluate(() => carro.reduce((a, i) => a + i.cant, 0)) === 1, 'navegador: con el código quieto frente a la cámara queda 1 unidad (no se repite)');
  await page.click('#escListo');
  ok(await page.evaluate(() => !$('vid').srcObject && $('escaner').classList.contains('oculto')), 'navegador: "Listo" apaga la cámara');
  ok(errores.length === 0, 'lector del navegador: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await b.close();
}

// Ticket: logo, tabla de productos, descuento y nota
async function pruebaTicket(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  // Subir logo (una imagen grande de 1200×800 se achica)
  const logo = Buffer.from((await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 1200; c.height = 800;
    const x = c.getContext('2d'); x.fillStyle = '#1d4ed8'; x.fillRect(0, 0, 1200, 800); x.fillStyle = '#fff'; x.font = 'bold 300px sans-serif'; x.fillText('LOGO', 150, 520);
    return c.toDataURL('image/png'); })).split(',')[1], 'base64');
  await page.click('#hMenu'); await page.click('#mNegocio');
  ok((await texto(page, '#nLogoVista')).includes('Sin logo'), 'logo: al principio dice "Sin logo"');
  await page.setInputFiles('#nLogoArchivo', { name: 'logo.png', mimeType: 'image/png', buffer: logo });
  await page.waitForSelector('#nLogoVista img');
  ok((await page.locator('.ventana .ed-sec').count()) === 4, 'datos del comprobante: en secciones (logo, negocio, dirección, pie)');
  await foto(page, 'datos-comprobante');
  const tam = await page.evaluate(() => new Promise(r => { const i = new Image(); i.onload = () => r([i.naturalWidth, i.naturalHeight]); i.src = document.querySelector('#nLogoVista img').src; }));
  ok(tam[0] <= 600 && tam[1] <= 240 && Math.abs(tam[0] / tam[1] - 1.5) < 0.02, 'logo: se achica (' + tam.join('×') + ') sin deformarse');
  await page.click('#nGuardar'); await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(String(S.negocio.logo).startsWith('data:image/') && S.negocio.logo.length < 300000, 'logo: se guarda en la nube (' + Math.round(S.negocio.logo.length / 1024) + ' KB)');
  // Venta con descuento en % y nota
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod'); await page.click('#zProductos .prod');
  await page.fill('#q', 'queso'); await page.click('#zProductos .prod'); await page.click('#aModo [data-md="kg"]'); await page.fill('#aCant', '0,5'); await page.click('#aOk');
  await page.click('#bCobrar');
  await page.click('#cExtra');
  await page.fill('#cDesc', '20000');
  ok((await texto(page, '#cAviso')).includes('mayor que el total'), 'descuento: avisa si es mayor que el total');
  await page.click('#cOk'); ok(S.llamadasCobro === 0, 'descuento: con un descuento inválido no cobra');
  await page.click('[data-td="%"]'); await page.fill('#cDesc', '10');
  ok((await texto(page, '#cTot')) === '$7.632' && (await texto(page, '#cSub')).includes('848') && (await texto(page, '#cOk')).includes('$7.630'),
     'descuento 10%: $8.480 → $7.632 (muestra subtotal y descuento; en efectivo se confirma $7.630)');
  ok((await texto(page, '#cRed')) === 'En efectivo se paga $7.630 (redondeo −$2)', 'redondeo: en efectivo muestra lo que se paga ($7.632 → $7.630)');
  ok((await page.locator('#cBilletes [data-b]').first().getAttribute('data-b')) === '7630', 'descuento: "Exacto" usa el total con descuento y el redondeo del efectivo');
  await page.click('[data-m="debito"]');
  ok(await page.isHidden('#cRed') && (await texto(page, '#cOk')).includes('$7.632'), 'redondeo: con débito se cobra exacto ($7.632)');
  await page.click('[data-m="efectivo"]');
  await page.fill('#cNota', 'Cliente Juan Pérez');
  await page.fill('#cRec', '10000');
  ok((await texto(page, '#cVuelto')).includes('2.370'), 'descuento: el vuelto se calcula sobre el total con descuento y redondeo ($10.000 − $7.630)');
  await foto(page, 'ticket-1-cobro');
  await page.click('#cOk'); await page.waitForSelector('#tNueva');
  await page.waitForFunction(() => document.querySelector('.ventana h2').textContent.includes('registrada'));
  const vp = S.ventas[0].p;
  ok(vp.descuento === 848 && vp.nota === 'Cliente Juan Pérez' && vp.recibido === 10000, 'descuento y nota llegan a la base');
  ok(vp.redondeo === -2, 'redondeo: la venta lleva el redondeo del efectivo');
  const tk = await texto(page, '.ticket');
  ok(tk.includes('CANT.') && tk.includes('DESCRIPCIÓN') && tk.includes('2 × $1.990') && tk.includes('$3.980'), 'ticket: tabla Cant. | Descripción | Total con el precio unitario');
  ok(tk.includes('Artículos3') && tk.includes('Subtotal$8.480') && tk.includes('Descuento−$848'), 'ticket: artículos, subtotal y descuento');
  ok((await texto(page, '.ticket .box')).replace(/\s/g, '') === 'TOTAL$7.632', 'ticket: total en un recuadro');
  ok(tk.includes('Nota: Cliente Juan Pérez') && tk.includes('Vuelto$2.370'), 'ticket: nota y vuelto');
  ok(tk.includes('Redondeo efectivo−$2') && tk.includes('Total pagado$7.630'), 'redondeo: el ticket muestra el redondeo y el total pagado (el TOTAL queda exacto)');
  ok((await texto(page, '.comp-red')).includes('$7.630'), 'redondeo: el comprobante muestra lo pagado en efectivo');
  ok(await page.locator('.ticket img.logo').count() === 1, 'ticket: muestra el logo');
  await foto(page, 'ticket-2-comprobante');
  const [baja] = await Promise.all([page.waitForEvent('download'), page.click('#tImagen')]);
  const png = fs.readFileSync(await baja.path()), ip = infoPNG(png);
  ok(ip && ip.ancho === 1080, 'ticket: la imagen se genera (' + (ip && ip.ancho + '×' + ip.alto) + ')');
  if (FOTOS) fs.writeFileSync(path.join(__dirname, CAPT, 'ticket-imagen.png'), png);
  // La imagen tiene el logo azul arriba
  const azul = await page.evaluate(async b64 => { const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode();
    const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0);
    const d = x.getImageData(0, 0, i.width, 330).data; let n = 0; for (let k = 0; k < d.length; k += 4) if (d[k + 2] > 180 && d[k] < 80) n++; return n; }, png.toString('base64'));
  ok(azul > 5000, 'ticket: la imagen incluye el logo arriba');
  const [bpdf] = await Promise.all([page.waitForEvent('download'), page.click('#tPDF')]);
  ok(pdfValido(fs.readFileSync(await bpdf.path())), 'ticket: el PDF se genera bien con el logo');
  await page.click('#tNueva');
  // Ventas del día: el comprobante guardado muestra descuento y nota
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('#dCuerpo [data-id]');
  await page.click('#dCuerpo [data-id]');
  const tk2 = await texto(page, '.ticket');
  ok(tk2.includes('Descuento−$848') && tk2.includes('Nota: Cliente Juan Pérez') && tk2.includes('Subtotal$8.480'), 'ventas del día: el comprobante muestra descuento y nota');
  await page.keyboard.press('Escape');
  // Venta sin descuento: el ticket no muestra subtotal ni descuento
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('[data-m="debito"]'); await page.click('#cOk'); await page.waitForSelector('#tNueva');
  const tk3 = await texto(page, '.ticket');
  ok(!tk3.includes('Descuento') && !tk3.includes('Subtotal') && !tk3.includes('Nota') && S.ventas[1].p.descuento === undefined, 'sin descuento: el ticket no lo muestra y no se envía');
  await page.click('#tNueva');
  // Quitar el logo
  await page.click('#hMenu'); await page.click('#mNegocio'); await page.click('#nLogoQuitar'); await page.click('#nGuardar');
  await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(S.negocio.logo === null, 'logo: se puede quitar');
  ok(errores.length === 0, 'ticket: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Marca (Caja 1.43, pedido del usuario): color propio y mensaje de temporada (negocios.color, temp_msg, temp_desde, temp_hasta)
async function pruebaMarca(browser) {
  const S = nuevoServidor();
  Object.assign(S.negocio, { color: null, temp_msg: null, temp_desde: null, temp_hasta: null });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  const acc = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--acc').trim());
  ok(await acc() === '#4f46e5', 'marca: sin color propio la Caja usa su índigo');
  await page.click('#hMenu'); await page.click('#mNegocio'); await page.waitForSelector('#mcCols');
  ok(await page.locator('#mcCols [data-c]').count() === 11 && await page.isVisible('#mcOtro') && await page.isVisible('#mcMsg'), 'marca: en Datos del comprobante, 10 colores + el de la app + otro, y el mensaje');
  await page.click('#mcCols [data-c="#be185d"]');
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('.mc-bot')).backgroundColor) === 'rgb(190, 24, 93)', 'marca: la vista previa muestra el color elegido');
  await page.click('#mcPres [data-p="0"]');
  const hoy = await page.evaluate(() => hoyISO());
  ok(/Feliz Navidad/.test(await page.inputValue('#mcMsg')) && await page.inputValue('#mcDesde') <= hoy && await page.inputValue('#mcHasta') >= hoy,
     'marca: el botón "Navidad y Año Nuevo" llena el mensaje y fechas vigentes');
  await page.fill('#mcDesde', '2027-02-01'); await page.fill('#mcHasta', '2027-01-01'); await page.click('#nGuardar');
  ok(/no puede ser antes/.test(await texto(page, '#nAv')) && S.negocio.color === null, 'marca: "Hasta" antes de "Desde" no se guarda');
  await page.click('#mcPres [data-p="0"]');
  await foto(page, 'marca-1-datos');
  await page.click('#nGuardar'); await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(S.negocio.color === '#be185d' && /Feliz Navidad/.test(S.negocio.temp_msg) && S.negocio.temp_hasta >= hoy, 'marca: color y mensaje quedan en la nube');
  ok(await acc() === '#be185d' && await page.evaluate(() => document.querySelector('meta[name="theme-color"]').content) === '#be185d', 'marca: los botones y la barra del celular toman el color');
  // Comprobante: nombre y total con el color, mensaje de temporada
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('[data-m="debito"]'); await page.click('#cOk'); await page.waitForSelector('#tNueva');
  const mk = await page.$$eval('.ticket .mk', l => l.map(e => [e.textContent, getComputedStyle(e).color]));
  ok(mk.length === 2 && mk[0][0] === 'El Timonel' && /Feliz Navidad/.test(mk[1][0]) && mk.every(x => x[1] === 'rgb(190, 24, 93)') || console.log(mk), 'marca: el comprobante muestra el nombre y el mensaje de temporada con el color');
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('.ticket .box')).borderTopColor) === 'rgb(190, 24, 93)', 'marca: el recuadro del total con el color');
  await foto(page, 'marca-2-comprobante');
  const [baja] = await Promise.all([page.waitForEvent('download'), page.click('#tImagen')]);
  const rosado = await page.evaluate(async b64 => { const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode();
    const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0);
    const d = x.getImageData(0, 0, i.width, i.height).data; let n = 0; for (let k = 0; k < d.length; k += 4) if (d[k] > 150 && d[k + 1] < 90 && d[k + 2] > 60 && d[k + 2] < 140) n++; return n; },
    fs.readFileSync(await baja.path()).toString('base64'));
  ok(rosado > 500, 'marca: la imagen del comprobante lleva el color (' + rosado + ' puntos)');
  const termica = await page.evaluate(() => { const v = { numero: 1, t: Date.now(), items: [{ nom: 'Bebida', cant: 1, pre: 1990, subtotal: 1990 }], total: 1990, medio: 'debito' }; const cv = filasCanvas(ticketFilas(v), 2, true), d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let n = 0; for (let k = 0; k < d.length; k += 4) if (Math.abs(d[k] - d[k + 1]) > 30 || Math.abs(d[k + 1] - d[k + 2]) > 30) n++; return n; });
  ok(termica === 0, 'marca: para la impresora térmica el ticket sigue sin colores');
  ok(await page.evaluate(() => { const m = temporada('2026-12-21'); return /Feliz Navidad/.test(m) && temporada('2027-03-01') === '' && temporada('2026-11-30') === ''; }),
     'marca: el mensaje sale solo entre sus fechas');
  // Modo oscuro: un color claro y legible
  ok(await page.evaluate(() => { document.documentElement.dataset.tema = 'oscuro'; const c = getComputedStyle(document.documentElement).getPropertyValue('--acc').trim();
    document.documentElement.dataset.tema = 'claro'; return c !== '#be185d' && contraste(c, '#141726') >= 4.5; }), 'marca: en modo oscuro usa un tono que se lee');
  await page.click('#tNueva');
  // Volver al color de la app y sin mensaje
  await page.click('#hMenu'); await page.click('#mNegocio'); await page.waitForSelector('#mcCols');
  ok((await page.getAttribute('#mcCols [data-c="#be185d"]', 'class') || '').includes('sel'), 'marca: al volver a abrir, el color guardado sale marcado');
  await page.click('#mcCols [data-c=""]'); await page.click('#mcPres [data-p="x"]'); await page.click('#nGuardar');
  await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(S.negocio.color === null && S.negocio.temp_msg === null && await acc() === '#4f46e5' && !(await page.$('#estMarca')), 'marca: se puede volver al color de la Caja y quitar el mensaje');
  // Base sin las columnas nuevas: no se ofrece (y guardar sigue funcionando)
  for (const k of ['color', 'temp_msg', 'temp_desde', 'temp_hasta']) delete S.negocio[k];
  await page.evaluate(() => cargarSesion());
  await page.click('#hMenu'); await page.click('#mNegocio'); await page.waitForSelector('#n_nombre');
  ok(!(await page.$('#mcCols')), 'marca: si la base no tiene las columnas, no se ofrece');
  await page.click('#nGuardar'); await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(!('color' in S.negocio), 'marca: y guardar los datos no las envía');
  ok(errores.length === 0, 'marca: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Impresión en impresora térmica de 80 mm (XP-80): sin encabezado del navegador, todo negro, logo en blanco y negro
async function pruebaImpresion(browser) {
  const S = nuevoServidor();
  S.negocio.giro = 'Supermercado'; S.negocio.direccion = 'Los Aromos 123';
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  // Logo con gris y colores (como uno real)
  await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 120; const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, 300, 120); x.fillStyle = '#888'; x.fillRect(0, 0, 150, 120); x.fillStyle = '#c00'; x.fillRect(150, 0, 150, 60);
    x.fillStyle = '#ddd'; x.fillRect(150, 60, 150, 60); negocio.negocio.logo = c.toDataURL('image/png'); window.print = () => { window._impreso = (window._impreso || 0) + 1; }; });
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('[data-m="debito"]'); await page.click('#cOk'); await page.waitForSelector('#tNueva');
  await page.click('#tImprimir');
  await page.waitForFunction(() => window._impreso === 1);
  const px = await page.evaluate(async () => { const i = document.querySelector('#impresion img.logo'); await i.decode();
    const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext('2d'); x.drawImage(i, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data, r = { otros: 0, negro: 0, blanco: 0 };
    for (let k = 0; k < d.length; k += 4) { const v = d[k] + ',' + d[k + 1] + ',' + d[k + 2]; if (v === '0,0,0') r.negro++; else if (v === '255,255,255') r.blanco++; else r.otros++; }
    return r; });
  ok(px.otros === 0 && px.negro > 0 && px.blanco > 0, 'imprimir: el logo va solo en blanco y negro (sin grises que salgan punteados)');
  await page.emulateMedia({ media: 'print' });
  const est = await page.evaluate(() => {
    const t = document.querySelector('#impresion .ticket'), col = sel => [...t.querySelectorAll(sel)].map(e => getComputedStyle(e).color);
    return { visible: getComputedStyle(document.getElementById('impresion')).display, app: getComputedStyle(document.querySelector('header') || document.body.firstElementChild).display,
             colores: [...new Set(col('div, span, small, b'))], fondoTotal: getComputedStyle(t.querySelector('.box')).backgroundColor,
             ancho: document.getElementById('impresion').getBoundingClientRect().width };
  });
  ok(est.visible === 'block', 'imprimir: se imprime solo el comprobante');
  ok(est.colores.length === 1 && est.colores[0] === 'rgb(0, 0, 0)', 'imprimir: todo el texto en negro puro (' + est.colores.join(' / ') + ')');
  ok(est.fondoTotal === 'rgb(255, 255, 255)', 'imprimir: el recuadro TOTAL sin fondo gris');
  ok(Math.abs(est.ancho - 68 * 96 / 25.4) < 2, 'imprimir: ancho de 68 mm (cabe en los 72 mm de la XP-80)');
  // Con papel de rollo (80 x 3276 mm, como la XP-80 en Windows) el comprobante empieza arriba de todo
  const pdf = await page.pdf({ width: '80mm', height: '3276mm', printBackground: true });
  const reglas = await page.evaluate(() => [...document.styleSheets].flatMap(h => [...h.cssRules]).filter(r => r.type === CSSRule.PAGE_RULE).map(r => r.cssText).join(' '));
  ok(/margin: 0px/.test(reglas) && !/size/.test(reglas) && !(await page.$('#pagina')),
     'imprimir: margen 0 (sin fecha ni dirección del navegador) y sin tamaño fijo de hoja (no se centra en el papel): ' + reglas);
  if (FOTOS) { fs.mkdirSync(path.join(__dirname, CAPT), { recursive: true }); fs.writeFileSync(path.join(__dirname, CAPT, 'impresion.pdf'), pdf); }
  const arriba = await page.evaluate(() => { const r = document.querySelector('#impresion img.logo').getBoundingClientRect(); return r.top; });
  ok(arriba < 20, 'imprimir: el logo queda arriba de todo (' + Math.round(arriba) + ' px)');
  await page.emulateMedia({ media: 'screen' });
  ok(errores.length === 0, 'imprimir: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Descuento de una vendedora: lo autoriza un administrador con su PIN
async function pruebaDescuentoAutorizado(browser) {
  const S = nuevoServidor();
  S.usuarios.push({ id: 'adm2', nom: 'Rosa', rol: 'admin', h: sha('adm2:9999'), del: false });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Ana', '5555'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cExtra'); await page.fill('#cDesc', '190');
  await page.click('[data-m="debito"]'); await page.click('#cOk');
  ok(S.llamadasCobro === 0 && !(await page.locator('#zAut').evaluate(e => e.classList.contains('oculto'))) && (await texto(page, '#cAviso')).includes('autorización'),
     'descuento vendedora: no cobra y pide la autorización de un administrador');
  ok((await texto(page, '#cAutQuien')).includes('Cristobal') && (await texto(page, '#cAutQuien')).includes('Rosa') && !(await texto(page, '#cAutQuien')).includes('Ana'),
     'descuento vendedora: ofrece solo a los administradores');
  await page.fill('#cAutPin', '9999'); await clicAut(page, '#cAutOk');
  ok((await texto(page, '#cAviso')).includes('Elige'), 'descuento vendedora: con dos administradores hay que elegir quién autoriza');
  await page.click('[data-aut="adm1"]'); await page.fill('#cAutPin', '0000'); await clicAut(page, '#cAutOk');
  ok((await texto(page, '#cAviso')) === 'PIN incorrecto' && S.llamadasCobro === 0, 'descuento vendedora: PIN incorrecto no autoriza');
  await page.fill('#cAutPin', '1111'); await clicAut(page, '#cAutOk'); await page.fill('#cAutPin', '2222'); await clicAut(page, '#cAutOk');
  ok((await texto(page, '#cAviso')).includes('Espera 30'), 'descuento vendedora: después de 3 intentos hay que esperar');
  await page.evaluate(() => { Date._n = Date.now; Date.now = () => Date._n() + 31000; });
  await foto(page, 'descuento-autorizar');
  await page.fill('#cAutPin', '1234'); await clicAut(page, '#cAutOk');
  await page.waitForSelector('#tNueva');
  await page.evaluate(() => { Date.now = Date._n; });
  const vp = S.ventas[0].p;
  ok(vp.descuento === 190 && vp.desc_aut === 'adm1' && vp.desc_aut_nom === 'Cristobal' && vp.us === 'emp1', 'descuento vendedora: con el PIN correcto cobra y envía quién autorizó');
  ok(!(await texto(page, '.ticket')).includes('autoriz'), 'descuento vendedora: el comprobante del cliente no muestra la autorización');
  await page.click('#tNueva');
  // Cambiar el monto después de autorizar pide autorizar de nuevo
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cExtra'); await page.fill('#cDesc', '100'); await page.click('[data-m="debito"]'); await page.click('#cOk');
  await page.click('[data-aut="adm2"]'); await page.fill('#cAutPin', '9999'); await clicAut(page, '#cAutOk');
  await page.waitForSelector('#tNueva');
  ok(S.ventas[1].p.desc_aut === 'adm2', 'descuento vendedora: autoriza la otra administradora (Rosa)');
  await page.click('#tNueva');
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cExtra'); await page.fill('#cDesc', '100'); await page.click('[data-m="debito"]'); await page.click('#cOk');
  await page.click('[data-aut="adm2"]'); await page.fill('#cAutPin', '9999');
  await page.fill('#cDesc', '50'); await page.click('#cOk');
  ok(S.llamadasCobro === 2 && (await texto(page, '#cAviso')).includes('autorización'), 'descuento vendedora: si cambia el monto antes de autorizar vuelve a pedir el PIN');
  await page.fill('#cAutPin', '9999'); await clicAut(page, '#cAutOk'); await page.waitForSelector('#tNueva');
  ok(S.ventas[2].p.descuento === 50 && S.ventas[2].p.desc_aut === 'adm2', 'descuento vendedora: autoriza el monto final ($50)');
  await page.click('#tNueva');
  // Sin descuento no pide nada
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('[data-m="debito"]'); await page.click('#cOk'); await page.waitForSelector('#tNueva');
  ok(S.ventas[3].p.desc_aut === undefined, 'sin descuento: la vendedora cobra sin autorización');
  await page.click('#tNueva');
  // Ventas del día: muestra quién autorizó
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('#dCuerpo [data-id]');
  await page.click('#dCuerpo [data-id="' + S.ventas[0].id + '"]');
  ok((await texto(page, '.ventana')).includes('Descuento autorizado por Cristobal'), 'ventas del día: muestra quién autorizó el descuento');
  await page.keyboard.press('Escape');
  // Un administrador no necesita autorización
  await page.evaluate(() => { usuario = { id: 'adm1', nom: 'Cristobal', rol: 'admin' }; });
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cExtra'); await page.fill('#cDesc', '100'); await page.click('[data-m="debito"]'); await page.click('#cOk');
  await page.waitForSelector('#tNueva');
  ok(S.ventas[4].p.desc_aut === 'adm1', 'administrador: da el descuento sin pedir PIN (queda como autorizado por él)');
  ok(errores.length === 0, 'descuento autorizado: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Productos desde la Caja (sin la app de inventario): agregar, editar y borrar
async function pruebaGestionProductos(browser) {
  const S = nuevoServidor(); S.sinInventario = true;
  S.productos.find(p => p.id === 'p1').u = Date.now() + 60000;   // el reloj del equipo va atrasado respecto de la última venta
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok(!(await texto(page, '#zProductos')).includes('Stock'), 'solo Caja: las tarjetas no muestran stock (no se lleva sin inventario)');
  await page.click('#hMenu');
  ok(await visible(page, '#mProductos'), 'productos: el administrador ve "Productos" en el menú');
  await page.click('#mProductos');
  ok((await page.locator('[data-gp]').count()) === 3 && (await page.locator('#gpLista .lp-s').count()) === 0, 'productos: lista los productos del negocio (sin inventario no muestra stock)');
  // Nuevo con la pistola (código + Enter pasa al nombre)
  await page.click('#gpNuevo');
  await page.fill('#gCod', '7802215505263'); await page.press('#gCod', 'Enter');
  ok(await page.evaluate(() => document.activeElement.id === 'gNom'), 'nuevo: después del código (pistola + Enter) pasa al nombre');
  await page.click('#gGuardar');
  ok((await texto(page, '#gAviso')).includes('nombre') && !S.creado, 'nuevo: pide el nombre');
  await page.fill('#gNom', 'Leche Entera 1 L'); await page.fill('#gPre', '1.100'); await page.fill('#gFam', 'Lácteos'); await page.fill('#gMarca', 'Colún');
  await foto(page, 'productos-1-nuevo');
  await page.click('#gGuardar');
  await page.waitForSelector('#gpNuevo');
  const c = S.creado;
  ok(c && c.cod === '7802215505263' && c.nom === 'Leche Entera 1 L' && c.pre === 1100 && c.fam === 'Lácteos' && c.marca === 'Colún' && c.uni === 'unidad' && c.del === false,
     'nuevo: se guarda en la nube con código, nombre, precio, familia y marca');
  ok((await page.locator('[data-gp]').count()) === 4, 'nuevo: aparece en la lista');
  await page.keyboard.press('Escape');
  await page.fill('#q', '7802215505263'); await page.press('#q', 'Enter');
  ok(await page.evaluate(() => carro.some(i => i.nom === 'Leche Entera 1 L' && i.pre === 1100)), 'nuevo: ya se puede vender escaneando su código');
  // Código repetido: lo dice apenas se lee (pedido del usuario, 2026-12-21), no recién al guardar
  await page.click('#hMenu'); await page.click('#mProductos'); await page.click('#gpNuevo');
  ok(await texto(page, '#gCodAv') === '', 'código al leer: la ficha nueva parte sin aviso');
  await page.fill('#gCod', '7801234567890'); await page.press('#gCod', 'Enter');
  { const t = await texto(page, '#gCodAv');
    ok(t.includes('Ya está ingresado') && t.includes('Bebida Cola') && t.includes('$1.990') && !t.includes('stock'), 'código al leer: la pistola + Enter avisa al tiro que ya es de "Bebida Cola" con su precio (sin inventario no muestra stock)'); }
  ok(await page.evaluate(() => document.activeElement.id === 'gNom'), 'código al leer: igual pasa al nombre');
  await page.fill('#gCod', '7804444444448'); await page.waitForFunction(() => document.getElementById('gCodAv').textContent.includes('Código nuevo'));
  ok((await texto(page, '#gCodAv')).includes('Código nuevo'), 'código al leer: un código que no existe dice "Código nuevo: no está ingresado" (sin Enter)');
  await page.fill('#gCod', '6290'); await esperar(900);
  ok((await texto(page, '#gCodAv')).includes('Otros códigos'), 'código al leer: un código corto explica que va en "Otros códigos"');
  await page.fill('#gCod', '7801234567890'); await esperar(400);
  await page.click('#gCodAbrir');
  ok(await page.inputValue('#gNom') === 'Bebida Cola 1,5 L' && await texto(page, '#gCodAv') === '', 'código al leer: "Abrir ese producto" abre su ficha (sin aviso: es su propio código)');
  await page.click('#gVolver'); await page.click('#gpNuevo');
  await page.fill('#gCod', '7801234567890'); await page.fill('#gNom', 'Otra bebida'); await page.fill('#gPre', '500'); await page.click('#gGuardar');
  ok((await texto(page, '#gAviso')).includes('Bebida Cola') && S.productos.length === 5, 'nuevo: no deja repetir un código que ya es de otro producto');
  await page.click('#gVolver');
  // Editar precio (aunque el reloj del equipo vaya atrasado)
  await page.fill('#gpQ', 'cola'); await page.click('[data-gp="p1"]');
  ok(await page.inputValue('#gNom') === 'Bebida Cola 1,5 L' && await page.inputValue('#gPre') === '1990', 'editar: muestra los datos del producto');
  await page.fill('#gPre', '2190'); await page.click('#gGuardar');
  await page.waitForSelector('#gpNuevo');
  const pt = S.patchesProducto[S.patchesProducto.length - 1];
  ok(S.productos.find(p => p.id === 'p1').pre === 2190 && !('stock' in pt.cuerpo), 'editar: cambia el precio en la nube y nunca envía el stock');
  ok((await texto(page, '#zProductos')).includes('2.190'), 'editar: la Caja ya muestra el precio nuevo');
  // Borrar
  await page.fill('#gpQ', 'galletas'); await page.click('[data-gp="p2"]'); await page.click('#gBorrar');
  await foto(page, 'productos-2-borrar');
  await page.click('#gbSi'); await page.waitForSelector('#gpNuevo');
  ok(S.productos.find(p => p.id === 'p2').del === true, 'borrar: queda borrado en la nube (del = true)');
  ok(!(await page.evaluate(() => !!productos.p.p2)) && !(await texto(page, '#zProductos')).includes('Galletas'), 'borrar: desaparece de la Caja');
  // Sin permiso en la base
  S.productoSinPermiso = true;
  await page.fill('#gpQ', 'queso'); await page.click('[data-gp="p3"]'); await page.fill('#gPre', '9500'); await page.click('#gGuardar');
  await page.waitForFunction(() => document.getElementById('gAviso').textContent);
  ok((await texto(page, '#gAviso')).includes('permiso') && S.productos.find(p => p.id === 'p3').pre === 9000, 'editar: si la base no deja, lo dice y no cambia nada');
  S.productoSinPermiso = false;
  await page.keyboard.press('Escape');
  // Un empleado no puede
  await page.click('#hMenu'); await page.click('#mUsuario'); await pin(page, 'Ana', '5555'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#hMenu');
  ok(!(await page.locator('#mProductos').count()), 'un empleado no ve "Productos"');
  ok(errores.length === 0, 'productos: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();

  // Negocio nuevo sin productos: el administrador puede agregarlos desde la pantalla de venta
  const S2 = nuevoServidor(); S2.sinInventario = true; S2.productos = [{ id: 'px', nom: 'x', del: true, srv: 1 }];
  const c2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const p2 = await c2.newPage();
  await conectar(p2, S2); await p2.goto(URL_APP);
  await ingresar(p2); await pin(p2, 'Cristobal', '1234'); await p2.waitForSelector('#pVenta:not(.oculto)');
  ok(await visible(p2, '#pAgregar'), 'negocio vacío: ofrece "＋ Agregar productos"');
  await p2.click('#pAgregar');
  ok(await visible(p2, '#gNom'), 'negocio vacío: abre la ficha de producto nuevo');
  await c2.close();
}

async function pruebaProductoNuevo(browser) {
  const S = conCodigosReales(nuevoServidor());
  S.productos.push({ id: 'pz', cod: '7802800002016', nom: 'Zuko Manzana Caja', uni: 'unidad', pre: 2490, stock: -2, min: 0, del: false, srv: 1006, origen: '' });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok(await visible(page, '#hStock') && (await texto(page, '#hStock')).includes('1 sin stock'), 'stock: el encabezado avisa los productos en negativo (Zuko -2)');
  // Código que no está en el inventario
  await page.fill('#q', '7802420008627'); await page.press('#q', 'Enter');
  ok(await visible(page, '#vGuardar') && await page.isChecked('#vGuardar'), 'producto nuevo: el administrador ve "Guardar también como producto del inventario" (marcado)');
  await page.fill('#vPre', '1390'); await page.click('#vOk');
  ok((await texto(page, '#vAviso')).includes('nombre') && !S.creado, 'producto nuevo: pide el nombre antes de guardarlo');
  await page.fill('#vNom', 'Te Club 40 bolsitas'); await foto(page, 'nuevo-1-venta-rapida'); await page.click('#vOk');
  await page.waitForFunction(() => !document.getElementById('vOk'));
  const c = S.creado;
  ok(c && c.cod === '7802420008627' && c.nom === 'Te Club 40 bolsitas' && c.pre === 1390 && c.stock === 0 && c.origen === 'caja' && c.u > 0 && c.del === false,
     'producto nuevo: se guarda en el inventario con código, nombre, precio, stock 0 y marca "caja"');
  ok(await page.evaluate(id => carro.some(i => i.pid === id), c.id), 'producto nuevo: entra al carro como producto (descontará stock)');
  ok((await texto(page, '#hStock')).includes('2 sin stock'), 'stock: el aviso suma el producto nuevo');
  await page.fill('#q', 'te club');
  ok((await page.locator('#zProductos .prod').count()) === 1, 'producto nuevo: ya aparece en la lista de productos de la Caja');
  await page.fill('#q', '');
  await page.click('#bCobrar'); await page.click('[data-b]'); await page.click('#cOk');
  await page.waitForSelector('.estado.stock');
  ok((await texto(page, '.estado.stock')).includes('Te Club') && !(await texto(page, '.estado.stock')).includes('Zuko'),
     'al terminar la venta: recuerda ingresar el stock del producto vendido (solo los de esta venta)');
  ok(S.productos.find(p => p.id === c.id).stock === -1, 'la venta descuenta el producto nuevo (queda en -1)');
  await foto(page, 'nuevo-2-comprobante');
  await page.click('#tNueva');
  // Lista de stock por completar
  await page.click('#hStock');
  let lista = await texto(page, '.ventana .lista-ventas');
  ok(lista.includes('Te Club') && lista.includes('Zuko') && lista.includes('quedó en -2'), 'stock por completar: lista los productos y el motivo');
  await foto(page, 'nuevo-3-lista');
  // En el inventario le ingresan stock al Té Club
  const tc = S.productos.find(p => p.id === c.id); tc.stock = 11; tc.srv = 9999;
  await page.click('#spAct'); await page.waitForFunction(() => !document.querySelector('.ventana').textContent.includes('Te Club'));
  ok((await texto(page, '#hStock')).includes('1 sin stock'), 'stock por completar: al ingresarle stock en el inventario sale de la lista');
  await page.keyboard.press('Escape');
  // Cierre de caja: aviso al terminar el turno
  await page.click('#hMenu'); await page.click('#mCierre'); await page.waitForSelector('#kFondo');
  ok((await texto(page, '#kCuerpo')).includes('Antes de terminar') && (await texto(page, '#kCuerpo')).includes('Zuko'), 'cierre de caja: recuerda los productos sin stock');
  await page.keyboard.press('Escape');
  // Sin internet: se vende igual como venta rápida
  S.caido = true;
  await page.fill('#q', '4006381333931'); await page.press('#q', 'Enter');
  await page.fill('#vNom', 'Lápiz'); await page.fill('#vPre', '500'); await page.click('#vOk');
  await page.waitForFunction(() => !document.getElementById('vOk'));
  ok(await page.evaluate(() => carro.some(i => i.nom === 'Lápiz' && i.pid === null)) && (await texto(page, '#toast')).includes('No se pudo guardar'),
     'sin internet: avisa que no se guardó el producto y lo vende como venta rápida');
  S.caido = false;
  // Un empleado no puede crear productos
  await page.click('#hMenu'); await page.click('#mUsuario'); await pin(page, 'Ana', '5555'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.fill('#q', '4006381333931'); await page.press('#q', 'Enter');
  ok(await visible(page, '#vPre') && !(await page.locator('#vGuardar').count()), 'un empleado hace venta rápida pero no crea productos');
  ok(errores.length === 0, 'producto nuevo: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaDatosComprobante(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  const abrir = async () => { await page.click('#hMenu'); await page.click('#mNegocio'); await page.waitForSelector('#n_nombre'); };
  const llenar = async () => { await page.fill('#n_nombre', 'Comercial Prueba'); await page.fill('#n_rut', '77.130.858-9'); await page.fill('#n_giro', 'Supermercado');
    await page.fill('#n_direccion', 'Los Aromos 1'); await page.fill('#n_comuna', 'Las Cabras'); await page.fill('#n_telefono', '912345678'); await page.fill('#n_pie', '¡Gracias!'); };
  // La base rechaza el permiso (lo que pasó en la tablet)
  S.negocioSinPermiso = true; await abrir(); await llenar(); await page.click('#nGuardar');
  await page.waitForFunction(() => document.getElementById('nAv').textContent);
  ok((await texto(page, '#nAv')).includes('No se guardaron') && await visible(page, '#n_nombre'), 'datos del comprobante: si la base no da permiso, lo dice claro y no cierra la ventana');
  // La base responde sin error pero no cambia nada
  S.negocioSinPermiso = false; S.negocioIgnorado = true; await page.click('#nGuardar');
  await page.waitForFunction(() => document.getElementById('nAv').textContent.includes('no aceptó'));
  ok(S.negocio.nombre === 'El Timonel', 'datos del comprobante: si la base no cambió nada, avisa que no se guardó');
  // Ahora sí
  S.negocioIgnorado = false; await page.click('#nGuardar');
  await page.waitForFunction(() => !document.getElementById('nGuardar'));
  ok(S.negocio.nombre === 'Comercial Prueba' && S.negocio.rut === '77.130.858-9' && S.negocio.pie === '¡Gracias!' && (await texto(page, '#toast')).includes('guardados'),
     'datos del comprobante: se guardan en la base y lo confirma');
  // Al recargar la app (o instalar una versión nueva) siguen ahí, porque vienen de la base
  await recargarVenta(page);
  ok((await texto(page, '#hNeg')).includes('Comercial Prueba'), 'datos del comprobante: siguen después de recargar la app');
  await page.evaluate(() => localStorage.removeItem('pos.neg.v1')); await recargarVenta(page);
  ok((await texto(page, '#hNeg')).includes('Comercial Prueba'), 'datos del comprobante: siguen aunque se borren los datos guardados en el equipo');
  ok(errores.length === 0, 'datos del comprobante: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaAppAndroid(browser) {
  // Simula la app instalada (Capacitor): debe escribir el archivo en la caché y compartirlo con Share.
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 800, height: 1280 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => {
    window.__nat = { escritos: [], compartidos: [] };
    window.Capacitor = { isNativePlatform: () => true, Plugins: {
      Filesystem: { writeFile: async o => { window.__nat.escritos.push(o); return { uri: 'file:///data/cache/' + o.path }; } },
      Share: { share: async o => { if (window.__nat.cancelar) { window.__nat.cancelar = false; throw new Error('Share canceled'); } window.__nat.compartidos.push(o); return {}; } }
    } };
  });
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.tap('#zProductos .prod >> nth=0');
  if (await visible(page, '#mVer')) { await page.tap('#mVer'); await esperar(300); }
  await page.tap('#bCobrar'); await page.tap('[data-b]'); await page.tap('#cOk');
  await page.waitForFunction(() => document.querySelector('.ticket') && document.querySelector('.ticket').textContent.includes('000001'));
  ok(!(await page.locator('#tImprimir').count()), 'app Android: no muestra "Imprimir"');
  await page.tap('#tImagen'); await page.waitForFunction(() => window.__nat.compartidos.length === 1);
  let n = await page.evaluate(() => window.__nat);
  const png = Buffer.from(n.escritos[0].data, 'base64');
  ok(n.escritos[0].directory === 'CACHE' && n.escritos[0].path === 'Comprobante-000001.png' && infoPNG(png),
     'app Android: guarda el PNG en la caché de la app');
  ok(JSON.stringify(n.compartidos[0].files) === '["file:///data/cache/Comprobante-000001.png"]', 'app Android: abre el menú de compartir de Android con el archivo');
  await page.tap('#tPDF'); await page.waitForFunction(() => window.__nat.compartidos.length === 2);
  n = await page.evaluate(() => window.__nat);
  ok(pdfValido(Buffer.from(n.escritos[1].data, 'base64')) && n.compartidos[1].files[0].endsWith('.pdf'), 'app Android: comparte el PDF');
  await page.evaluate(() => { window.__nat.cancelar = true; document.getElementById('toast').textContent = ''; });
  await page.tap('#tImagen'); await esperar(400);
  ok(!(await texto(page, '#toast')).includes('No se pudo'), 'app Android: cerrar el menú sin compartir no muestra error');
  // Comprobante largo (100 productos con nombres largos): la imagen no se pasa del límite de los celulares
  const dim = await page.evaluate(() => { const cv = ticketCanvas({ numero: 5, t: Date.now(), total: 1, medio: 'efectivo', recibido: 1, vuelto: 0,
    items: Array.from({ length: 100 }, (_, i) => ({ nom: 'Producto con un nombre bastante largo que no cabe en una sola línea ' + i, cant: 1, pre: 1990, subtotal: 1990 })) }, 3);
    return [cv.width, cv.height]; });
  ok(dim[1] <= 14000 && dim[0] >= 360, 'comprobante muy largo: la imagen se ajusta (' + dim.join('×') + ')');
  ok(errores.length === 0, 'app Android: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaUsuarios(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page);
  ok((await texto(page, '#pinUsuarios')).includes('Vendedor'), 'PIN: el rol se muestra como "Vendedor"');
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  const av = () => texto(page, '#usAv');
  await page.click('#hMenu');
  ok(await visible(page, '#mUsuarios'), 'usuarios: el administrador ve "Usuarios" en el menú');
  await page.click('#mUsuarios'); await page.waitForSelector('#usL');
  await foto(page, 'usuarios');
  const lista = await texto(page, '#usL');
  ok(lista.includes('Cristobal') && lista.includes('Ana') && lista.includes('Vendedor') && lista.includes('Administrador'), 'usuarios: lista con roles');
  ok((await page.locator('#usL button[data-a="del"]').count()) === 1, 'usuarios: no puedes quitarte a ti mismo');
  ok((await page.locator('#usL .item.yo').count()) === 1 && (await texto(page, '#usL .item.yo')).includes('tú') && (await page.locator('#usL .ini').count()) >= 2, 'usuarios: tarjetas con inicial y "tú" en el usuario actual');
  await page.fill('#usNom', 'ANA'); await page.fill('#usPin', '1111'); await page.fill('#usPin2', '1111'); await page.click('#usCrear');
  ok((await av()).includes('Ya existe'), 'usuarios: no repite nombres');
  await page.fill('#usNom', 'Pedro'); await page.fill('#usPin', '12'); await page.fill('#usPin2', '12'); await page.click('#usCrear');
  ok((await av()).includes('4 números'), 'usuarios: el PIN debe tener 4 números');
  await page.fill('#usPin', '2468'); await page.fill('#usPin2', '2469'); await page.click('#usCrear');
  ok((await av()).includes('no coinciden'), 'usuarios: los PIN deben coincidir');
  await page.fill('#usPin2', '2468'); await page.click('#usCrear');
  await page.waitForFunction(() => document.querySelector('#usL') && document.querySelector('#usL').textContent.includes('Pedro'));
  const pedro = S.usuarios.find(u => u.nom === 'Pedro');
  ok(pedro && pedro.rol === 'empleado' && pedro.h === sha(pedro.id + ':2468') && pedro.del === false && pedro.u > 0, 'usuarios: crea un vendedor con el PIN cifrado como el inventario');
  const btn = (a, id) => page.click('#usL button[data-a="' + a + '"][data-id="' + id + '"]');
  // PIN nuevo para Ana
  await btn('pin', 'emp1'); await page.fill('#uePin', '7777'); await page.fill('#uePin2', '7777'); await page.click('#ueOk');
  await page.waitForSelector('#usL');
  ok(S.usuarios.find(u => u.id === 'emp1').h === sha('emp1:7777'), 'usuarios: cambia el PIN');
  // Ana pasa a administradora
  await btn('rol', 'emp1'); await page.click('#cfSi');
  await page.waitForFunction(() => document.querySelector('#usL button[data-a="rol"][data-id="emp1"]')?.textContent.includes('vendedor'));
  ok(S.usuarios.find(u => u.id === 'emp1').rol === 'admin', 'usuarios: cambia el rol');
  // quitar a Pedro
  const uAntes = S.usuarios.find(u => u.id === pedro.id).u;
  await btn('del', pedro.id); await page.click('#cfSi');
  await page.waitForFunction(() => document.querySelector('#usL') && !document.querySelector('#usL').textContent.includes('Pedro'));
  const pS = S.usuarios.find(u => u.id === pedro.id);
  ok(pS.del === true && pS.u > uAntes, 'usuarios: quitar envía del=true con u mayor');
  // con un solo admin no se puede bajar
  await btn('rol', 'emp1'); await page.click('#cfSi');
  await page.waitForFunction(() => document.querySelector('#usL button[data-a="rol"][data-id="emp1"]')?.textContent.includes('admin'));
  const n = S.subidasUs.length;
  await btn('rol', 'adm1');
  ok((await av()).includes('al menos un administrador') && S.subidasUs.length === n, 'usuarios: debe quedar al menos un administrador');
  await page.evaluate(() => cerrarVentana());
  // Ana entra con su PIN nuevo como vendedora y no ve Usuarios
  await page.click('#hMenu'); await page.click('#mUsuario');
  ok(!(await texto(page, '#pinUsuarios')).includes('Pedro'), 'PIN: el usuario quitado ya no aparece');
  await pin(page, 'Ana', '7777'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#hMenu');
  ok(!(await page.locator('#mUsuarios').count()), 'un vendedor no ve "Usuarios"');
  ok(!errores.length, 'usuarios: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaSeguridad(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page);
  // Límite de intentos del PIN
  for (let i = 1; i <= 4; i++) { await pin(page, 'Ana', '0000'); await page.click('#pinVolver'); }
  await pin(page, 'Ana', '0000');
  ok((await texto(page, '#pinAviso')).includes('espera'), 'PIN: al 5º intento malo pide esperar');
  await page.click('#pinVolver'); await pin(page, 'Ana', '5555');
  ok((await texto(page, '#pinAviso')).includes('Demasiados intentos') && !(await visible(page, '#pVenta')), 'PIN: mientras espera, ni el PIN correcto entra');
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)');
  await pin(page, 'Ana', '5555');
  ok((await texto(page, '#pinAviso')).includes('Demasiados intentos'), 'PIN: recargar la página no borra la espera');
  ok((S.fallos || {}).emp1 === 5, 'PIN: los intentos los cuenta el servidor');
  S.fallos = {};   // pasó la espera en el servidor
  await page.evaluate(() => { const k = Object.keys(localStorage).find(x => x.endsWith('.pinf.v1')); const f = JSON.parse(localStorage.getItem(k)); f.hasta = Date.now() - 1; localStorage.setItem(k, JSON.stringify(f)); });
  await page.click('#pinVolver'); await pin(page, 'Ana', '5555');
  await page.waitForSelector('#pVenta:not(.oculto)');
  ok(await page.evaluate(() => !Object.keys(localStorage).some(x => x.endsWith('.pinf.v1'))), 'PIN: pasada la espera entra con el PIN correcto y se reinicia el contador');
  await page.click('#hMenu');
  ok(!(await page.locator('#mTodos').count()), 'un vendedor no ve "Cerrar sesión en todos los equipos"');
  await page.click('#mUsuario'); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#hMenu'); await page.click('#mTodos'); await page.click('#cfSi');
  await page.waitForSelector('#pLogin:not(.oculto)');
  const salidas = S.logouts || [];
  ok(salidas.some(q => q.includes('scope=global')) && (await texto(page, '#lAviso')).includes('todos los equipos'), 'cerrar en todos: pide a Supabase cerrar todas las sesiones y vuelve al ingreso');
  ok(!errores.length, 'seguridad: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Etapa 3 de seguridad: el PIN se comprueba en el servidor y el pase va en cada acción. S.estricto = la base ya no acepta nada sin pase.
async function pruebaPinServidor(browser) {
  const S = nuevoServidor(); S.estricto = true;
  S.usuarios.push({ id: 'adm2', nom: 'Rosa', rol: 'admin', h: sha('adm2:4321'), del: false });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '0000');
  ok((await texto(page, '#pinAviso')).includes('PIN incorrecto') && (await texto(page, '#pinAviso')).includes('Quedan 4') && S.fallos.adm1 === 1,
     'PIN seguro: el servidor comprueba el PIN y cuenta el intento');
  await page.click('#pinVolver'); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  const pases = await page.evaluate(() => JSON.parse(localStorage.getItem('pos.pases.v1')));
  ok(pases.adm1 && S.pases[pases.adm1.pase] === 'adm1', 'PIN seguro: al entrar guarda el pase que entrega el servidor');
  // Venta y anulación (la base exige el pase de un administrador)
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod'); await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForSelector('#tNueva'); await page.click('#tNueva');
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('.lista-ventas [data-id]');
  await page.locator('.lista-ventas [data-id]').first().click();
  await page.click('#vAnular'); await page.fill('#aMot', 'Prueba'); await page.click('#aSi');
  await page.waitForFunction(() => document.querySelector('.ventana h2') && document.querySelector('.ventana h2').textContent.includes('Ventas del día'));
  ok(S.anulada && S.pases[S.anulada.p_pase] === 'adm1' && S.ventas[0].estado === 'anulada', 'modo estricto: anular envía el pase del administrador y la base lo acepta');
  await page.evaluate(() => cerrarVentana());
  // Usuarios: se guardan con usuario_guardar y el pase del administrador
  await page.click('#hMenu'); await page.click('#mUsuarios'); await page.waitForSelector('#usL');
  await page.fill('#usNom', 'Pedro'); await page.fill('#usPin', '2468'); await page.fill('#usPin2', '2468'); await page.click('#usCrear');
  await page.waitForFunction(() => document.querySelector('#usL') && document.querySelector('#usL').textContent.includes('Pedro'));
  const pe = S.usuarios.find(u => u.nom === 'Pedro'), sub = S.subidasUs.slice(-1)[0];
  ok(pe && pe.h === sha(pe.id + ':2468') && S.pases[sub.pase] === 'adm1', 'modo estricto: crear un usuario usa usuario_guardar con el pase (el servidor convierte el PIN)');
  await page.evaluate(() => cerrarVentana());
  // Vendedora: descuento y retiro autorizados con el PIN de un administrador (comprobado en el servidor)
  await page.click('#hMenu'); await page.click('#mUsuario'); await pin(page, 'Ana', '5555'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cExtra'); await page.fill('#cDesc', '190'); await page.click('[data-m="efectivo"]'); await page.click('#cOk');
  await page.click('[data-aut="adm2"]'); await page.fill('#cAutPin', '4321'); await clicAut(page, '#cAutOk');
  await page.waitForSelector('#tNueva');
  const v = S.ventas.slice(-1)[0];
  ok(S.pases[v.p.desc_aut_pase] === 'adm2' && v.res.desc_aut_nom === 'Rosa', 'modo estricto: el descuento va con el pase de Rosa y queda autorizado por ella');
  await page.click('#tNueva');
  await page.click('#hInicio'); await page.click('#iEgreso'); await page.waitForSelector('#mvMot');
  await page.click('#mvMot button[data-v="retiro"]'); await page.fill('#mvMonto', '500'); await page.click('#mvOk');
  await page.click('[data-aut="adm1"]'); await page.fill('#mvAutPin', '1234'); await clicAut(page, '#mvAutOk');
  await page.waitForSelector('#ventana.oculto', { state: 'attached' });
  const mv = S.movsRecibidos.slice(-1)[0];
  ok(S.movs.length === 1 && S.movs[0].aut === 'adm1' && S.pases[mv.aut_pase] === 'adm1' && S.pases[mv.pase] === 'emp1', 'modo estricto: el retiro va con el pase de Ana y el del administrador que autorizó');
  // Cierre de caja con el pase de la vendedora
  await page.click('#iCierre'); await page.waitForSelector('#kFondo');
  await page.fill('#kCont', '1300'); await page.click('#kOk'); await page.waitForSelector('#kImprimir');
  ok(S.cierres.length === 1 && S.cierres[0].us === 'emp1', 'modo estricto: el cierre de caja se acepta con el pase');
  await page.evaluate(() => cerrarVentana());
  // Pase vencido: al abrir la app pide el PIN de nuevo
  await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('pos.pases.v1')); p.emp1.expira = Date.now() - 1000; localStorage.setItem('pos.pases.v1', JSON.stringify(p)); });
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)');
  ok(true, 'pase vencido: al abrir la Caja pide el PIN otra vez');
  // Sin internet: entra comparando el PIN en el equipo
  S.caido = true;
  await pin(page, 'Ana', '5555'); await page.waitForSelector('#pInicio:not(.oculto), #pVenta:not(.oculto)');
  ok(true, 'sin internet: entra con el PIN guardado en el equipo');
  S.caido = false;
  ok(!errores.length, 'PIN seguro: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();

  // Base que ya no entrega la huella del PIN (etapa 4): lista con usuario_lista y sin internet solo entra quien ya entró en el equipo
  const S2 = nuevoServidor(); S2.sinHuella = true; S2.estricto = true;
  const c2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const p2 = await c2.newPage();
  const e2 = []; p2.on('pageerror', e => e2.push(e.message));
  await conectar(p2, S2); await p2.goto(URL_APP);
  await ingresar(p2);
  ok(S2.listas > 0 && (await texto(p2, '#pinUsuarios')).includes('Ana'), 'sin huella: la lista de usuarios viene de usuario_lista');
  await pin(p2, 'Cristobal', '1234'); await p2.waitForSelector('#pVenta:not(.oculto)');
  ok(await p2.evaluate(() => !usuarios.some(u => u.h)), 'sin huella: el equipo no recibe la huella del PIN de nadie');
  S2.caido = true;
  await p2.click('#hMenu'); await p2.click('#mUsuario'); await pin(p2, 'Ana', '5555');
  ok((await texto(p2, '#pinAviso')).includes('todavía no ha entrado en este equipo'), 'sin huella y sin internet: quien nunca entró en este equipo debe conectarse');
  await p2.click('#pinVolver'); await pin(p2, 'Cristobal', '9999');
  ok((await texto(p2, '#pinAviso')).includes('PIN incorrecto'), 'sin huella y sin internet: un PIN malo no entra');
  await p2.click('#pinVolver'); await pin(p2, 'Cristobal', '1234'); await p2.waitForSelector('#pVenta:not(.oculto)');
  ok(true, 'sin huella y sin internet: quien ya entró en el equipo puede entrar');
  ok(!e2.length, 'sin huella: sin errores de JavaScript' + (e2.length ? ': ' + e2.join(' | ') : ''));
  await c2.close();
}

// Boleta electrónica (SII): integración, boleta al cobrar con timbre PDF417, sin internet (opción A) y reimpresión
const TED_PRUEBA = f => '<TED version="1.0"><DD><RE>76192083-9</RE><TD>39</TD><F>' + f + '</F><FE>2026-12-14</FE><RR>66666666-6</RR><RSR>Sin RUT</RSR><MNT>1990</MNT>' +
  '<IT1>Bebida Cola 1,5 L</IT1><CAF version="1.0"><DA><RE>76192083-9</RE><RS>COMERCIAL PRUEBA</RS><TD>39</TD><RNG><D>1</D><H>50</H></RNG><FA>2026-12-01</FA><RSAPK><M>' +
  'x'.repeat(86) + '==</M><E>Aw==</E></RSAPK><IDK>100</IDK></DA><FRMA algoritmo="SHA1withRSA">' + 'y'.repeat(86) + '==</FRMA></CAF><TSTED>2026-12-14T10:30:00</TSTED></DD>' +
  '<FRMT algoritmo="SHA1withRSA">' + 'z'.repeat(86) + '==</FRMT></TED>';
function conSii(page, S) {
  S.sii = { config: { activo: true, ambiente: 'certificacion', rut_emisor: '76192083-9', razon: 'Comercial Prueba SpA', giro: 'Venta de bebidas y alimentos',
    direccion: 'Calle Uno 123', comuna: 'Santiago', ciudad: 'Santiago', unidad: 'SANTIAGO CENTRO', fch_resol: '2026-12-01', nro_resol: 0,
    tiene_cert: true, cert_rut: '11111111-1', cert_nombre: 'JUAN PEREZ', cert_vence: '2027-12-01T00:00:00Z' },
    folios: [{ id: 1, tipo: 39, desde: 1, hasta: 50, fecha: '2026-12-01', ambiente: 'certificacion', usados: 0 }] };
  S.siiDocs = []; S.siiPedidos = [];
  return page.route(SB + '/{rest/v1/rpc/sii_estado,rest/v1/sii_documentos*,functions/v1/sii}', async route => {
    const req = route.request(), url = new URL(req.url()), json = (d, st) => route.fulfill({ status: st || 200, contentType: 'application/json', body: JSON.stringify(d) });
    if (S.caido) return route.abort('internetdisconnected');
    if (req.headers()['authorization'] !== 'Bearer at-ok') return json({ message: 'JWT expired' }, 401);
    const cuenta = l => l.reduce((m, d) => (m[d.estado] = (m[d.estado] || 0) + 1, m), {});
    const estado = () => ({ config: S.sii.config, folios: S.sii.folios, documentos: cuenta(S.siiDocs.filter(d => d.tipo !== 61)), notas: cuenta(S.siiDocs.filter(d => d.tipo === 61)) });
    if (url.pathname === '/rest/v1/rpc/sii_estado') return json(estado());
    if (url.pathname === '/rest/v1/sii_documentos') {
      const ids = ((url.searchParams.get('venta_id') || '').match(/^in\.\((.*)\)$/) || [, ''])[1].split(',');
      return json(S.siiDocs.filter(d => ids.includes(d.venta_id)));
    }
    const b = JSON.parse(req.postData() || '{}'); S.siiPedidos.push(b);
    const u = S.usuarios.find(x => S.pases && S.pases[b.pase] === x.id && x.id === b.us);
    if (!u) return json({ error: 'Tu ingreso venció: vuelve a entrar con tu PIN.' }, 403);
    if (['config', 'folios', 'anular'].includes(b.accion) && u.rol !== 'admin') return json({ error: 'Solo un administrador puede hacer esto.' }, 403);
    if (b.accion === 'estado') return json(estado());
    if (b.accion === 'config') {
      if (b.pfx) {
        if (b.clave !== 'secreta') return json({ error: 'La contraseña del certificado no es correcta' }, 400);
        Object.assign(S.sii.config, { tiene_cert: true, cert_rut: '22222222-2', cert_nombre: 'MARIA SOTO' }); S.pfxRecibido = b.pfx; S.rutCert = b.rut_cert;
      }
      Object.assign(S.sii.config, b.datos || {});
      return json(estado());
    }
    if (b.accion === 'folios') {
      S.cafRecibido = b.xml;
      const t = /<TD>61<\/TD>/.test(b.xml) ? 61 : 39, rango = t === 61 ? [1, 20] : [51, 100];
      S.sii.folios.push({ id: S.sii.folios.length + 1, tipo: t, desde: rango[0], hasta: rango[1], fecha: '2026-12-02', ambiente: 'certificacion', usados: 0 });
      return json({ id: S.sii.folios.length, repetido: false, tipo: t, desde: rango[0], hasta: rango[1], estado: estado() });
    }
    if (b.accion === 'emitir') {
      if (S.siiError) return json({ error: S.siiError }, 400);
      const v = S.ventas.find(x => x.id === b.venta_id);
      if (!v) return json({ error: 'No encuentro la venta ' + b.venta_id }, 400);
      if (v.estado !== 'ok') return json({ error: 'La venta está anulada' }, 400);
      let d = S.siiDocs.find(x => x.venta_id === b.venta_id && x.tipo === 39);
      if (!d) { d = { venta_id: b.venta_id, tipo: 39, folio: S.siiDocs.filter(x => x.tipo === 39).length + 1, ted: TED_PRUEBA(S.siiDocs.length + 1), fecha: '2026-12-14', total: v.res.total, estado: b.enviar ? 'enviado' : 'firmado' }; S.siiDocs.push(d); }
      return json(Object.assign({ id: 'doc' + d.folio }, d));
    }
    if (b.accion === 'anular') {
      if (S.ncError) return json({ error: S.ncError }, 400);
      const v = S.ventas.find(x => x.id === b.venta_id);
      if (!v || v.estado !== 'anulada') return json({ error: 'La venta no está anulada: no lleva nota de crédito' }, 400);
      const bol = S.siiDocs.find(x => x.venta_id === b.venta_id && x.tipo === 39);
      if (!bol) return json({ sin_boleta: true });
      let d = S.siiDocs.find(x => x.venta_id === b.venta_id && x.tipo === 61);
      if (!d) { d = { venta_id: b.venta_id, tipo: 61, folio: S.siiDocs.filter(x => x.tipo === 61).length + 1, ted: '<TED/>', fecha: '2026-12-14', total: bol.total, estado: 'enviado' }; S.siiDocs.push(d); }
      return json(Object.assign({ id: 'nc' + d.folio, boleta: { tipo: 39, folio: bol.folio }, envio: { enviados: 0, notas: 1 } }, d));
    }
    if (b.accion === 'enviar') return json({ enviados: 0 });
    if (b.accion === 'consultar') return json({ revisados: [{ track_id: '9001', estado: 'EPR', final: true, rechazados: 0 }] });
    return json({ error: 'Acción desconocida.' }, 400);
  });
}
async function pruebaBoleta(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await conSii(page, S); await page.goto(URL_APP);
  await page.addScriptTag({ path: path.join(RAIZ, 'pos', 'zxing.min.js') });
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok(await page.evaluate(() => siiActivo() && sii.razon === 'Comercial Prueba SpA' && !JSON.stringify(sii).includes('cifrado')), 'boleta: la Caja baja los datos del SII (sin secretos) y queda activa');
  // 1. Venta con internet: boleta con timbre
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => cola.length && cola.slice(-1)[0].bol, null, { timeout: 8000 });
  await page.waitForFunction(() => document.querySelector('.ticket img.ted'));
  const tk = await texto(page, '.ticket');
  ok(tk.includes('BOLETA ELECTRÓNICA') && tk.includes('N° 1') && tk.includes('R.U.T.: 76.192.083-9') && tk.includes('S.I.I. - SANTIAGO CENTRO') && tk.includes('Comercial Prueba SpA'),
     'boleta: el ticket dice BOLETA ELECTRÓNICA N° 1 con RUT, razón social y oficina del SII');
  ok(tk.includes('Timbre Electrónico SII') && tk.includes('Res. 0 de 2026') && tk.includes('www.sii.cl') && !tk.includes('Comprobante interno'),
     'boleta: lleva el timbre, la resolución y "Verifique documento"; ya no dice "comprobante interno"');
  const pedido = S.siiPedidos.find(p => p.accion === 'emitir');
  ok(pedido && pedido.venta_id === S.ventas[0].id && pedido.enviar === true && /^pase-adm1/.test(pedido.pase), 'boleta: se pide al servidor con la venta registrada y el pase del usuario');
  const lee = await page.evaluate(() => {
    const lector = c => { try { return new ZXing.PDF417Reader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(c)))).getText(); } catch (e) { return 'ERROR ' + e; } };
    const img = document.querySelector('.ticket img.ted'), c1 = document.createElement('canvas');
    c1.width = img.naturalWidth; c1.height = img.naturalHeight; c1.getContext('2d').drawImage(img, 0, 0);
    const v = datosDeReg(cola.slice(-1)[0]);
    return { pantalla: lector(c1), termica: lector(filasCanvas(ticketFilas(v), ANCHO_PUNTOS / 360)), png: lector(filasCanvas(ticketFilas(v), 3)), ted: v.bol.ted };
  });
  ok(lee.pantalla === lee.ted, 'boleta: el código PDF417 de la pantalla se lee y es el timbre exacto');
  ok(lee.termica === lee.ted, 'boleta: el ticket dibujado para la térmica (576 puntos) se lee con el lector');
  ok(lee.png === lee.ted, 'boleta: la imagen/PDF del ticket también se lee');
  await foto(page, 'boleta-ticket');
  await page.evaluate(() => cerrarVentana());
  // 2. Sin internet: comprobante interno y la boleta se emite al volver
  S.caido = true;
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => cola.slice(-1)[0].err);
  const tk2 = await texto(page, '#ventanaIn');
  ok(tk2.includes('Comprobante interno') && tk2.includes('La boleta electrónica se emitirá al volver internet') && !tk2.includes('BOLETA ELECTRÓNICA'),
     'sin internet: sale el comprobante interno y avisa que la boleta se emite al volver');
  await page.evaluate(() => cerrarVentana());
  S.caido = false; await page.evaluate(() => enviarCola());
  await page.waitForFunction(() => cola.slice(-1)[0].bol, null, { timeout: 8000 });
  ok(S.siiDocs.length === 2 && S.siiDocs[1].venta_id === S.ventas[1].id, 'al volver internet la venta se registra y su boleta se emite sola (N° 2)');
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('#dCuerpo .lista-ventas');
  ok((await texto(page, '#dCuerpo')).includes('🧾 Boleta 2'), 'Ventas del día muestra el N° de boleta');
  await page.click('#dCuerpo [data-id="' + S.ventas[1].id + '"]');
  await page.waitForSelector('.ticket img.ted');
  ok((await texto(page, '#ventanaIn h2')).includes('Boleta N° 2') && (await texto(page, '.ticket')).includes('BOLETA ELECTRÓNICA'), 'desde Ventas del día se reimprime la boleta con su timbre');
  await page.evaluate(() => cerrarVentana());
  // 3. El servidor no puede emitir (sin folios): avisa y queda el comprobante interno; luego se emite desde Ventas del día
  S.siiError = 'Se acabaron los folios de boleta: sube un archivo de folios (CAF) nuevo';
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => cola.slice(-1)[0].bolErr, null, { timeout: 8000 });
  const tk3 = await texto(page, '#ventanaIn');
  ok(tk3.includes('Se acabaron los folios') && tk3.includes('Comprobante interno'), 'sin folios: avisa el problema y entrega el comprobante interno');
  ok((await texto(page, '#hNube')).includes('1 boleta por emitir'), 'el encabezado muestra las boletas por emitir');
  await page.evaluate(() => cerrarVentana());
  S.siiError = null;
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('#dEmitir');
  await page.click('#dEmitir');
  await page.waitForFunction(() => !cola.some(esperaBoleta), null, { timeout: 8000 });
  ok(S.siiDocs.length === 3, 'con folios nuevos, "Emitir ahora" emite las boletas pendientes');
  await page.evaluate(() => cerrarVentana());
  // 4. Integración SII (administrador)
  await page.click('#hMenu'); await page.click('#mSii'); await page.waitForSelector('#sRutC');
  const si = await texto(page, '#sCuerpo');
  ok((await page.locator('#sCuerpo .ed-sec').count()) === 4, 'Integración SII: en secciones (certificado, empresa, folios, envíos)');
  await foto(page, 'sii');
  ok(si.includes('Certificación (pruebas)') && si.includes('JUAN PEREZ') && si.includes('Folios de boleta disponibles') && await page.isChecked('#sActivo'), 'Integración SII: muestra ambiente, certificado, folios y si está activa');
  await page.fill('#sRutC', '22.222.222-2'); await page.fill('#sClave', 'mala');
  await page.setInputFiles('#sPfx', { name: 'cert.pfx', mimeType: 'application/x-pkcs12', buffer: Buffer.from([0x30, 0x82, 1, 2, 3, 4, 250]) });
  await page.click('#sCert'); await page.waitForFunction(() => document.getElementById('sAviso').textContent);
  ok((await texto(page, '#sAviso')).includes('contraseña del certificado no es correcta'), 'Integración SII: contraseña mala del certificado avisa');
  await page.fill('#sClave', 'secreta'); await page.click('#sCert');
  await page.waitForFunction(() => document.getElementById('sAviso') && document.getElementById('sAviso').textContent.includes('Certificado guardado'));
  ok(S.pfxRecibido === Buffer.from([0x30, 0x82, 1, 2, 3, 4, 250]).toString('base64') && S.rutCert === '22.222.222-2', 'Integración SII: el archivo .pfx y el RUT llegan al servidor');
  ok((await texto(page, '#sCuerpo')).includes('MARIA SOTO') && (await page.inputValue('#sClave')) === '', 'Integración SII: muestra el certificado nuevo y borra la contraseña escrita');
  ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('secreta') && !(await page.evaluate(() => JSON.stringify(localStorage))).includes(Buffer.from([0x30, 0x82, 1, 2, 3, 4, 250]).toString('base64')),
     'Integración SII: ni el certificado ni su contraseña quedan en el equipo');
  await page.setInputFiles('#sCaf', { name: 'folios.xml', mimeType: 'text/xml', buffer: Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><AUTORIZACION><CAF><DA><RS>PEÑA</RS></DA></CAF></AUTORIZACION>', 'latin1') });
  await page.click('#sSubirCaf'); await page.waitForFunction(() => document.getElementById('sAviso') && document.getElementById('sAviso').textContent.includes('Folios'));
  ok(S.cafRecibido.includes('<RS>PEÑA</RS>'), 'Integración SII: el archivo de folios (ISO-8859-1) llega con la Ñ correcta');
  ok((await texto(page, '#sCuerpo')).includes('51 a 100'), 'Integración SII: lista los folios subidos');
  await page.fill('#sGiro', 'Bebidas'); await page.fill('#sUnidad', 'santiago oriente'); await page.click('#sDatos');
  await page.waitForFunction(() => document.getElementById('sAviso') && document.getElementById('sAviso').textContent.includes('Datos guardados'));
  const ult = S.siiPedidos.slice(-1)[0];
  ok(ult.accion === 'config' && ult.datos.giro === 'Bebidas' && ult.datos.rut_emisor === '76.192.083-9' && ult.datos.nro_resol === 0 && ult.datos.ambiente === 'certificacion', 'Integración SII: guarda los datos de la empresa');
  await page.uncheck('#sActivo');
  await page.waitForFunction(() => sii && sii.activo === false);
  await page.evaluate(() => cerrarVentana());
  const antes = S.siiDocs.length;
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await page.click('#bCobrar'); await page.click('#cOk');
  await page.waitForFunction(() => cola.every(v => v.estado !== 'pendiente')); await page.waitForTimeout(300);
  ok(S.siiDocs.length === antes && (await texto(page, '.ticket')).includes('Comprobante interno'), 'desactivada: la venta sale solo con comprobante interno');
  await page.evaluate(() => cerrarVentana());
  // 5. Anular una venta con boleta: el servidor emite la nota de crédito (61)
  ok((await page.evaluate(() => { abrirSii(); return new Promise(r => setTimeout(r, 400)); }), (await texto(page, '#sCuerpo')).includes('Folios de nota de crédito disponibles')),
     'Integración SII: muestra los folios de nota de crédito disponibles');
  await page.fill('#sActeco', '47A'); await page.click('#sDatos');
  await page.waitForFunction(() => document.getElementById('sAviso') && document.getElementById('sAviso').textContent.includes('actividad'));
  ok(true, 'Integración SII: un código de actividad mal escrito avisa');
  await page.fill('#sActeco', '472101'); await page.click('#sDatos');
  await page.waitForFunction(() => document.getElementById('sAviso') && document.getElementById('sAviso').textContent.includes('Datos guardados'));
  ok(S.siiPedidos.slice(-1)[0].datos.acteco === '472101' && (await page.inputValue('#sActeco')) === '472101', 'Integración SII: guarda el código de actividad económica (Acteco)');
  await page.setInputFiles('#sCaf', { name: 'folios61.xml', mimeType: 'text/xml', buffer: Buffer.from('<?xml version="1.0"?><AUTORIZACION><CAF><DA><TD>61</TD></DA></CAF></AUTORIZACION>') });
  await page.click('#sSubirCaf'); await page.waitForFunction(() => document.getElementById('sAviso') && document.getElementById('sAviso').textContent.includes('Folios'));
  ok((await texto(page, '#sAviso')).includes('nota de crédito 1 a 20') && (await texto(page, '#sCuerpo')).includes('Nota de crédito · 1 a 20'), 'Integración SII: sube y lista los folios de nota de crédito');
  await page.evaluate(() => cerrarVentana());
  const vBol = S.ventas[0];
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('#dCuerpo [data-id="' + vBol.id + '"]');
  await page.click('#dCuerpo [data-id="' + vBol.id + '"]'); await page.waitForSelector('#vAnular');
  await page.click('#vAnular'); await page.fill('#aMot', 'Cliente devolvió la bebida'); await page.click('#aSi');
  await page.waitForFunction(() => document.getElementById('dCuerpo') && document.getElementById('dCuerpo').textContent.includes('NC 1'), null, { timeout: 8000 });
  const pAn = S.siiPedidos.find(p => p.accion === 'anular');
  ok(vBol.estado === 'anulada' && pAn && pAn.venta_id === vBol.id && /^pase-adm1/.test(pAn.pase), 'anular una venta con boleta pide la nota de crédito al servidor (con el pase del admin)');
  ok((await texto(page, '#dCuerpo')).includes('🧾 Boleta 1 · NC 1'), 'Ventas del día muestra la boleta y su nota de crédito');
  await page.click('#dCuerpo [data-id="' + vBol.id + '"]'); await page.waitForSelector('#vVolver');
  ok((await texto(page, '#ventanaIn')).includes('anulada con la nota de crédito N° 1') && !(await page.isVisible('#vNota')), 'la venta anulada dice con qué nota de crédito se anuló');
  await page.click('#vVolver'); await page.waitForSelector('#dCuerpo .lista-ventas');
  // Si el servidor no puede emitirla, queda el aviso y el botón para emitirla después
  S.ncError = 'Se acabaron los folios de nota de crédito: sube un archivo de folios (CAF) nuevo';
  const vBol2 = S.ventas[1];
  await page.click('#dCuerpo [data-id="' + vBol2.id + '"]'); await page.waitForSelector('#vAnular');
  await page.click('#vAnular'); await page.fill('#aMot', 'Error'); await page.click('#aSi');
  await page.waitForFunction(() => document.getElementById('dCuerpo') && document.getElementById('dCuerpo').querySelector('.lista-ventas'));
  ok(vBol2.estado === 'anulada' && !S.siiDocs.some(d => d.tipo === 61 && d.venta_id === vBol2.id), 'sin folios de nota de crédito la venta igual queda anulada');
  await page.click('#dCuerpo [data-id="' + vBol2.id + '"]'); await page.waitForSelector('#vNota');
  ok((await texto(page, '#ventanaIn')).includes('Falta la nota de crédito que anula la boleta N° 2'), 'la venta muestra que falta su nota de crédito');
  S.ncError = null;
  await page.click('#vNota');
  await page.waitForFunction(() => document.getElementById('ventanaIn').textContent.includes('anulada con la nota de crédito N° 2'), null, { timeout: 8000 });
  ok(S.siiDocs.some(d => d.tipo === 61 && d.folio === 2 && d.venta_id === vBol2.id), '"Emitir nota de crédito" la emite después');
  await page.evaluate(() => cerrarVentana());
  // Un vendedor no ve la integración
  await page.evaluate(() => { usuario = null; localStorage.removeItem('pos.usr.v1'); mostrarPin(); });
  await pin(page, 'Ana', '5555');
  await page.click('#hMenu');
  ok(!(await page.isVisible('#mSii')), 'un vendedor no ve "Integración SII"');
  ok(errores.length === 0, 'boleta: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Informe de ventas (solo administrador): periodos, comparación, gráficos, productos, cajas y planilla
// ---------- stock en la Caja (solo con Inventario, solo admin) ----------
// Cambiar el precio en el carro (Caja 1.30): un vendedor necesita el PIN de un administrador; se puede guardar en el producto
async function pruebaPrecioAutorizado(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Ana', '5555'); await page.waitForSelector('#pVenta:not(.oculto)');
  const abrirLinea = async (n = 0) => { await page.click('#items .item >> nth=' + n + ' >> .nom'); await page.waitForSelector('#ePre'); };
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await abrirLinea();
  ok(await page.isHidden('#eFijarZ') && await page.isHidden('#ePreInfo'), 'precio: sin cambiar el precio no ofrece guardarlo ni muestra el de antes');
  await page.fill('#eCant', '2'); await page.click('#eOk');
  ok(await page.isHidden('.ventana') || !(await page.$('#ePre')), 'precio: cambiar solo la cantidad no pide autorización');
  await abrirLinea();
  await page.fill('#ePre', '1500');
  ok((await texto(page, '#ePreInfo')).includes('Precio de antes: $1.990') && (await texto(page, '#ePreInfo')).includes('baja $490') && await page.isVisible('#eFijarZ'),
     'precio: muestra el precio de antes y ofrece "Guardar este precio en el producto"');
  await page.click('#eOk');
  ok(!(await page.isHidden('#eAut')) && (await texto(page, '#eAutQuien')).includes('Cristobal') && !(await texto(page, '#eAutQuien')).includes('Ana'),
     'precio: una vendedora necesita la autorización de un administrador (solo los ofrece a ellos)');
  ok(await page.evaluate(() => carro[0].pre) === 1990, 'precio: sin autorizar el carro no cambia');
  await page.fill('#eAutPin', '0000'); await clicAut(page, '#eAutOk');
  ok((await texto(page, '#eAviso')) === 'PIN incorrecto' && await page.evaluate(() => carro[0].pre) === 1990, 'precio: PIN incorrecto no autoriza');
  await page.fill('#eAutPin', '1111'); await clicAut(page, '#eAutOk'); await page.fill('#eAutPin', '2222'); await clicAut(page, '#eAutOk');
  ok((await texto(page, '#eAviso')).includes('Espera 30'), 'precio: después de 3 intentos hay que esperar');
  await page.evaluate(() => { Date._n = Date.now; Date.now = () => Date._n() + 31000; });
  await foto(page, 'precio-autorizar');
  await page.fill('#eAutPin', '1234'); await clicAut(page, '#eAutOk');
  await page.waitForFunction(() => !document.querySelector('#ePre'));
  await page.evaluate(() => { Date.now = Date._n; });
  const it = await page.evaluate(() => carro[0]);
  ok(it.pre === 1500 && it.cant === 2 && it.pre_orig === 1990 && it.pre_aut === 'adm1' && it.pre_aut_nom === 'Cristobal' && !!it.pre_aut_pase,
     'precio: con el PIN correcto cambia el precio y guarda el de antes y quién autorizó');
  ok(!S.patchesProducto, 'precio: sin marcar la casilla el producto no cambia (solo esta venta)');
  ok((await texto(page, '#items')).includes('$1.990') && (await page.locator('#items .pre-antes').count()) === 1, 'precio: el carro muestra el precio de antes tachado');
  // volver a abrir la línea: el precio autorizado sigue autorizado
  await abrirLinea(); ok((await texto(page, '#eAutListo')).includes('Precio autorizado por Cristobal'), 'precio: al reabrir muestra quién lo autorizó');
  await page.fill('#ePre', '1400'); await page.click('#eOk');
  ok(!(await page.isHidden('#eAut')), 'precio: si se cambia otra vez hay que autorizar de nuevo');
  await page.fill('#ePre', '1990'); await page.click('#eOk'); await page.waitForFunction(() => !document.querySelector('#ePre'));
  ok(await page.evaluate(() => carro[0].pre === 1990 && carro[0].pre_orig === undefined && carro[0].pre_aut === undefined), 'precio: volver al precio de antes no pide PIN y borra el cambio');
  await abrirLinea(); await page.fill('#ePre', '1500'); await page.click('#eOk'); await page.fill('#eAutPin', '1234'); await clicAut(page, '#eAutOk');
  await page.waitForFunction(() => !document.querySelector('#ePre'));
  await page.click('#bCobrar'); await page.click('[data-m="debito"]'); await page.click('#cOk'); await page.waitForSelector('#tNueva');
  const vi = S.ventas[0].p.items[0];
  ok(vi.pre === 1500 && vi.pre_orig === 1990 && vi.pre_aut === 'adm1' && !!vi.pre_aut_pase && S.ventas[0].res.total === 3000, 'precio: la venta envía el precio de antes, quién autorizó y su pase');
  ok(!(await texto(page, '.ticket')).includes('1.990') && !(await texto(page, '.ticket')).includes('autoriz'), 'precio: el comprobante del cliente no muestra el cambio');
  await page.click('#tNueva');
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('#dCuerpo [data-id]');
  await page.click('#dCuerpo [data-id="' + S.ventas[0].id + '"]');
  ok((await texto(page, '.ventana')).includes('Bebida Cola 1,5 L: precio cambiado de $1.990 a $1.500 · autorizado por Cristobal'), 'ventas del día: muestra el precio cambiado y quién lo autorizó');
  await page.keyboard.press('Escape');
  // Sin autorización (venta antigua o modo estricto sin pase): lo marca
  S.ventas[0].p.items[0].pre_aut_nom = null;
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('#dCuerpo [data-id]');
  await page.click('#dCuerpo [data-id="' + S.ventas[0].id + '"]');
  ok((await texto(page, '.ventana')).includes('⚠ sin autorización'), 'ventas del día: un precio cambiado sin autorización sale con aviso');
  await page.keyboard.press('Escape');
  // Guardar el precio en el producto (con autorización)
  await page.fill('#q', 'galletas'); await page.click('#zProductos .prod');
  await abrirLinea(); await page.fill('#ePre', '1100'); await page.check('#eFijar'); await page.click('#eOk');
  ok(!S.patchesProducto, 'guardar precio: antes de autorizar no toca el producto');
  await page.fill('#eAutPin', '1234'); await clicAut(page, '#eAutOk');
  await page.waitForFunction(() => !document.querySelector('#ePre'));
  ok(S.patchesProducto && S.patchesProducto[0].id === 'p2' && S.patchesProducto[0].cuerpo.pre === 1100 && S.productos.find(p => p.id === 'p2').pre === 1100,
     'guardar precio: con la casilla y la autorización guarda el precio en el producto');
  { const x = (S.xPases || []).filter(x => x.ruta === '/rest/v1/productos' && x.m === 'PATCH').pop();
    ok(x && x.pase && S.pases[x.pase] && S.usuarios.find(u => u.id === S.pases[x.pase]).rol === 'admin', 'guardar precio: va con el pase del administrador que autorizó (x-pase), no el del vendedor'); }
  ok(await page.evaluate(() => productos.p.p2.pre === 1100 && carro[0].pre === 1100 && carro[0].pre_orig === 990), 'guardar precio: el equipo lo usa desde ya y la línea recuerda el de antes');
  ok((await texto(page, '#zProductos')).includes('$1.100'), 'guardar precio: la tarjeta del producto muestra el precio nuevo');
  // sin internet no se guarda en el producto (avisa y no cambia el carro)
  await page.evaluate(() => { carro = []; guardarCarro(); });
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  S.caido = true;
  await abrirLinea(); await page.fill('#ePre', '1800'); await page.check('#eFijar'); await page.click('#eOk');
  await page.fill('#eAutPin', '1234'); await clicAut(page, '#eAutOk');
  await page.waitForFunction(() => /internet|conexión|No se guardó/.test(document.querySelector('#eAviso').textContent));
  ok(await page.evaluate(() => carro[0].pre) === 1990 && S.productos.find(p => p.id === 'p1').pre === 1990, 'guardar precio: sin internet avisa y no cambia nada');
  S.caido = false;
  await page.uncheck('#eFijar'); await page.click('#eOk'); await page.waitForFunction(() => !document.querySelector('#ePre'));
  ok(await page.evaluate(() => carro[0].pre === 1800 && carro[0].pre_aut === 'adm1'), 'precio: sin la casilla se usa solo en esta venta (ya autorizado)');
  // Un administrador cambia el precio sin PIN y queda como quien lo autorizó
  await page.evaluate(() => { carro = []; guardarCarro(); usuario = { id: 'adm1', nom: 'Cristobal', rol: 'admin' }; });
  await page.fill('#q', 'bebida'); await page.click('#zProductos .prod');
  await abrirLinea(); await page.fill('#ePre', '2200'); await page.click('#eOk'); await page.waitForFunction(() => !document.querySelector('#ePre'));
  ok(await page.evaluate(() => carro[0].pre === 2200 && carro[0].pre_orig === 1990 && carro[0].pre_aut === 'adm1'), 'precio: un administrador lo cambia sin PIN');
  // Un pack o una venta rápida no ofrecen guardar en el producto
  await page.evaluate(() => { carro = [{ k: 'x1', pid: 'p1', nom: 'Bebida Cola 1,5 L (pack x6)', pre: 10740, cant: 1, pack: 6, uni: 'unidad' }, { k: 'x2', nom: 'Venta rápida', pre: 500, cant: 1, uni: 'unidad' }]; guardarCarro(); });
  await abrirLinea(0); ok(!(await page.$('#eFijarZ')), 'precio: un pack no ofrece guardar el precio en el producto'); await page.keyboard.press('Escape');
  await abrirLinea(1); ok(!(await page.$('#eFijarZ')), 'precio: una venta sin producto no ofrece guardar el precio en el producto'); await page.keyboard.press('Escape');
  ok(errores.length === 0, 'precio: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Todas las cajas (Caja 1.31): el administrador ve el turno abierto de cada caja y sus cierres, también desde el celular
// Venta en espera (Caja 1.32): guardar el carro, atender a otro y retomarlo
async function pruebaEspera(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pVenta:not(.oculto)');
  ok(!(await page.isVisible('#cEspera')) && !(await page.isVisible('#zEspera')), 'espera: con el carro vacío no aparece');
  const tarjeta = nom => page.click('#zProductos .prod:has-text("' + nom + '")');
  await tarjeta('Bebida Cola'); await tarjeta('Bebida Cola'); await tarjeta('Galletas Agua');
  await page.click('#cEspera'); await page.waitForSelector('#esNom');
  await page.fill('#esNom', 'Señora del pan'); await page.click('#esOk');
  ok(await page.evaluate(() => carro.length) === 0 && (await texto(page, '#zEspera')).includes('Señora del pan') && (await texto(page, '#zEspera')).includes('$4.970'),
     'espera: el carro queda vacío y la venta aparece en espera con su nombre y total');
  await foto(page, 'espera-1');
  await tarjeta('Galletas Agua');
  await page.click('#zEspera .espera-ret'); await page.waitForFunction(() => carro.length === 2);
  ok((await texto(page, '#cTotal')) === '$4.970' && (await texto(page, '#zEspera')).includes('Cliente') && (await texto(page, '#zEspera')).includes('$990'),
     'espera: retomarla trae sus productos y la venta que había queda en espera');
  await recargarVenta(page, 'Cristobal');
  ok(await page.evaluate(() => enEspera.length) === 1 && (await texto(page, '#zEspera')).includes('$990'), 'espera: queda guardada al recargar');
  await page.click('#hInicio'); await page.waitForSelector('#pInicio:not(.oculto)');
  ok((await texto(page, '#iVender')).includes('1 en espera'), 'espera: el Inicio avisa cuántas hay');
  await page.click('#iVender'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#zEspera .espera-x'); await page.click('#cfSi');
  ok(await page.evaluate(() => enEspera.length) === 0 && !(await page.isVisible('#zEspera')), 'espera: se puede quitar (con confirmación)');
  await page.evaluate(() => { enEspera = Array.from({ length: 9 }, (_, i) => ({ id: 'e' + i, t: Date.now(), nom: 'C' + i, us: '', items: [{ k: 'x', nom: 'Pan', pre: 100, cant: 1 }] })); guardarEspera(); pintarCarro(); });
  await page.click('#cEspera');
  await page.waitForFunction(() => /Ya hay 9/.test(document.getElementById('toast').textContent));
  ok(await page.evaluate(() => enEspera.length) === 9 && await page.evaluate(() => carro.length) > 0, 'espera: máximo 9; avisa y no pierde la venta');
  ok((await texto(page, '#mCant')).includes('9 en espera'), 'espera: la barra del celular muestra cuántas hay');
  await page.click('#bCobrar'); await page.waitForSelector('#cOk'); await page.click('#cOk');
  await page.waitForSelector('.comp-v');
  ok(S.ventas.length === 1 && S.ventas[0].p.items.length === 2 && S.ventas[0].p.items.reduce((a, i) => a + i.pre * i.cant, 0) === 4970, 'espera: la venta retomada se cobra normal');
  ok(!errores.length || console.log(errores), 'espera: sin errores en la página');
  await ctx.close();
}

// Devoluciones parciales (Caja 1.42, pedido del usuario): devolver algunos productos; siempre en efectivo; vendedor con PIN de admin
async function pruebaDevoluciones(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Ana', '5555');
  await page.waitForSelector('#pVenta:not(.oculto)');
  // El cálculo: la parte de lo pagado de cada línea (descuento repartido); al devolver todo, justo lo que faltaba
  const dm = await page.evaluate(() => [
    devMonto({ total: 10000, devuelto: 0, venta_items: [{ n: 1, cant: 3, subtotal: 6000 }, { n: 2, cant: 1, subtotal: 5000, exento: true }] }, { 1: 1 }),
    devMonto({ total: 10000, devuelto: 1818, venta_items: [{ n: 1, cant: 3, subtotal: 6000, devuelto: 1 }, { n: 2, cant: 1, subtotal: 5000, exento: true }] }, { 1: 2, 2: 1 })]);
  ok(dm[0].monto === 1818 && dm[1].monto === 8182 && dm[1].exento === 4545,
     'devolución: 1 de 3 bebidas de una venta con descuento devuelve $1.818; el resto, justo lo que faltaba ($8.182)');
  const tarjeta = nom => page.click('#zProductos .prod:has-text("' + nom + '")');
  await tarjeta('Bebida Cola'); await tarjeta('Bebida Cola'); await tarjeta('Bebida Cola'); await tarjeta('Galletas Agua');
  await page.click('#bCobrar'); await page.waitForSelector('#cOk'); await page.click('#cOk'); await page.waitForSelector('#tNueva'); await page.click('#tNueva');
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('#dCuerpo [data-id]');
  await page.click('#dCuerpo [data-id]'); await page.waitForSelector('#vDevolver');
  ok(!(await page.isVisible('#vAnular')), 'devolución: un vendedor no ve "Anular venta", pero sí "Devolver productos"');
  await page.click('#vDevolver'); await page.waitForSelector('#dvLista');
  await page.waitForFunction(() => /Efectivo en la caja/.test(document.getElementById('dvHay').textContent));
  ok((await texto(page, '#dvHay')).includes('$6.960'), 'devolución: muestra el efectivo que hay en la caja');
  await page.click('#dvOk');
  ok((await texto(page, '#dvAv')).includes('Elige qué productos'), 'devolución: pide elegir productos');
  await page.click('[data-mas="1"]');
  ok((await texto(page, '#dvTot')) === '$1.990' && (await page.inputValue('#dvC1')) === '1', 'devolución: ＋ suma una unidad y muestra cuánto se devuelve');
  await page.click('[data-mas="1"]'); await page.click('[data-mas="1"]'); await page.click('[data-mas="1"]');
  ok((await page.inputValue('#dvC1')) === '3', 'devolución: no deja pasar de lo vendido (3)');
  await page.click('[data-menos="1"]'); await page.click('[data-menos="1"]');
  await page.click('#dvOk');
  ok((await texto(page, '#dvAv')).includes('motivo'), 'devolución: pide el motivo');
  await page.fill('#dvMot', 'Venía abierta');
  await foto(page, 'devolucion-1-elegir');
  await page.click('#dvOk'); await page.waitForSelector('#dvAut:not(.oculto)');
  ok(!S.devsRecibidas, 'devolución: un vendedor necesita el PIN de un administrador antes de enviar');
  await page.click('#dvAutQuien [data-aut]'); await page.fill('#dvAutPin', '0000'); await page.click('#dvAutOk');
  await page.waitForFunction(() => /incorrecto/i.test(document.getElementById('dvAv').textContent));
  ok(!S.devsRecibidas, 'devolución: con un PIN incorrecto no se hace');
  await page.fill('#dvAutPin', '1234'); await page.click('#dvAutOk');
  await page.waitForSelector('#dsVolver');
  const r1 = S.devsRecibidas && S.devsRecibidas[0];
  ok(r1 && r1.items.length === 1 && r1.items[0].n === 1 && r1.items[0].cant === 1 && r1.aut_pase && r1.mot === 'Venía abierta' && S.devs[0].aut_nom === 'Cristobal',
     'devolución: con el PIN de la admin se envía 1 bebida, con el motivo y la autorización');
  const papel = await texto(page, '.comp-papel');
  ok(papel.includes('DEVOLUCIÓN N° 000001') && papel.includes('Bebida Cola') && papel.includes('$1.990') && papel.includes('Firma del cliente') && papel.includes('Cristobal'),
     'devolución: comprobante con N°, producto, monto, quién autorizó y firma del cliente');
  await foto(page, 'devolucion-2-comprobante');
  await page.click('#dsVolver'); await page.waitForSelector('#vDevs .lv');
  ok((await texto(page, '.comp-montos')).includes('−$1.990') && (await texto(page, '#vDevs')).includes('Devolución N° 1') && (await texto(page, '#vDevs')).includes('Venía abierta'),
     'devolución: la venta muestra lo devuelto y la lista de devoluciones');
  // Devolver el resto (Todo)
  await page.click('#vDevolver'); await page.waitForSelector('#dvLista');
  ok((await texto(page, '#dvLista')).includes('ya devolvió 1'), 'devolución: recuerda lo que ya se devolvió');
  await page.click('[data-todo="1"]'); await page.click('[data-todo="2"]');
  ok((await texto(page, '#dvTot')) === '$4.970', 'devolución: "Todo" devuelve lo que queda ($4.970)');
  await page.fill('#dvMot', 'Se arrepintió'); await page.click('#dvOk');
  await page.click('#dvAutQuien [data-aut]'); await page.fill('#dvAutPin', '1234'); await page.click('#dvAutOk');
  await page.waitForSelector('#dsVolver'); await page.click('#dsVolver'); await page.waitForSelector('.comp-v');
  await page.waitForSelector('#vDevs .lv');
  ok(!(await page.isVisible('#vDevolver')) && S.ventas[0].devuelto === 6960, 'devolución: devuelta entera ya no ofrece devolver más');
  ok(await page.evaluate(() => efectivoEnCaja()) === 0, 'devolución: el efectivo de la caja bajó lo devuelto ($6.960 → $0)');
  // Sin efectivo suficiente (venta con débito: igual se devuelve en efectivo)
  await page.click('#vVolver'); await page.waitForSelector('#dCuerpo [data-id]');
  ok((await texto(page, '#dCuerpo')).includes('Devolución'), 'devolución: la lista de ventas marca las que tienen devolución');
  await page.evaluate(() => cerrarVentana());
  await tarjeta('Galletas Agua');
  await page.click('#bCobrar'); await page.click('[data-m="debito"]'); await page.click('#cOk'); await page.waitForSelector('#tNueva'); await page.click('#tNueva');
  await page.click('#hMenu'); await page.click('#mVentas'); await page.waitForSelector('#dCuerpo [data-id]');
  await page.click('#dCuerpo [data-id]'); await page.click('#vDevolver'); await page.waitForSelector('#dvLista');
  await page.waitForFunction(() => /Efectivo en la caja/.test(document.getElementById('dvHay').textContent));
  ok((await texto(page, '#dvTot')) === '$990' && (await texto(page, '#dvHay')).includes('No alcanza'),
     'devolución: con un solo producto viene elegido; avisa si no hay efectivo para devolver');
  await page.fill('#dvMot', 'X'); await page.click('#dvOk');
  ok((await texto(page, '#dvAv')).includes('No hay suficiente efectivo') && S.devs.length === 2, 'devolución: no se puede devolver más efectivo del que hay');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(200);
  ok(await page.evaluate(() => { const v = document.querySelector('.dev-v'); return v && v.scrollWidth <= v.clientWidth + 1 && [...document.querySelectorAll('.dv-it')].every(e => e.scrollWidth <= e.clientWidth + 1); }),
     'devolución: en el celular la ventana no se desborda');
  await foto(page, 'devolucion-3-celular');
  ok(!errores.length || console.log(errores), 'devolución: sin errores en la página');
  await ctx.close();
}

// Promociones (Caja 1.40, pedido del usuario): N por $X, lleva N paga M y combo; se aplican solas en el carro
async function pruebaPromociones(browser) {
  const S = nuevoServidor();
  S.productos.push({ id: 'p4', cod: '7800000000017', nom: 'Jugo Naranja 1 L', fam: 'Bebidas', marca: '', uni: 'unidad', pre: 1490, stock: 20, min: 0, del: false, srv: 1004 });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pVenta:not(.oculto)');
  // 1. El cálculo
  const calc = (items, lista) => page.evaluate(([i, l]) => calcPromos(i, l), [items, lista]);
  const it = (pid, pre, cant, x) => Object.assign({ pid, pre, cant, uni: 'unidad' }, x || {});
  const nPor = { id: 'a', nom: '3 por $5.000', tipo: 'n_por', n: 3, precio: 5000, prods: [{ pid: 'p1' }, { pid: 'p4' }], activa: true };
  let r = await calc([it('p1', 1990, 2), it('p4', 1490, 1)], [nPor]);
  ok(r.ahorro === 470 && r.lista[0].veces === 1, 'promo N por $X: 2 bebidas + 1 jugo (mezclados) = $5.000, ahorra $470');
  r = await calc([it('p1', 1990, 7)], [nPor]);
  ok(r.ahorro === 2 * 970 && r.lista[0].veces === 2, 'promo N por $X: 7 unidades = 2 veces la promo y 1 a precio normal');
  r = await calc([it('p1', 1990, 2)], [nPor]);
  ok(r.ahorro === 0 && !r.lista.length, 'promo N por $X: con menos unidades no se aplica');
  r = await calc([it('p1', 1990, 3, { pre_orig: 2500 })], [nPor]);
  ok(r.ahorro === 0, 'promo: no se aplica a un precio cambiado en el carro');
  r = await calc([it('p1', 1990, 3, { pack: 6 })], [nPor]);
  ok(r.ahorro === 0, 'promo: no se aplica a los packs');
  const lleva = { id: 'b', nom: 'Lleva 3 paga 2', tipo: 'lleva_paga', n: 3, m: 2, prods: [{ pid: 'p1' }, { pid: 'p2' }], activa: true };
  r = await calc([it('p1', 1990, 2), it('p2', 990, 1)], [lleva]);
  ok(r.ahorro === 990, 'promo lleva 3 paga 2: la más barata del grupo va gratis');
  r = await calc([it('p1', 1990, 6)], [lleva]);
  ok(r.ahorro === 2 * 1990 && r.lista[0].veces === 2, 'promo lleva 3 paga 2: 6 unidades = 2 gratis');
  const combo = { id: 'c', nom: 'Once', tipo: 'combo', precio: 2500, prods: [{ pid: 'p1', cant: 1 }, { pid: 'p2', cant: 1 }], activa: true };
  r = await calc([it('p1', 1990, 2), it('p2', 990, 1)], [combo]);
  ok(r.ahorro === 480 && r.lista[0].veces === 1, 'promo combo: bebida + galletas por $2.500 (una vez: hay 1 galleta)');
  r = await calc([it('p1', 1990, 3), it('p2', 990, 1)], [combo, nPor]);
  ok(r.ahorro === 480 && r.lista.length === 1, 'promo: cada unidad entra en una sola promoción (el combo usa 1 bebida; quedan 2, no alcanza para 3 por $5.000)');
  r = await calc([it('p1', 1990, 3)], [Object.assign({}, nPor, { activa: false })]);
  ok(r.ahorro === 0, 'promo: una promoción pausada no se aplica');
  // 2. Crearla (admin)
  await page.click('#hMenu'); await page.click('#mPromos'); await page.waitForSelector('#prPrimera');
  await foto(page, 'promos-1-vacio');
  await page.click('#prPrimera'); await page.waitForSelector('#prNom');
  await page.fill('#prNom', '3 bebidas por $5.000');
  await page.click('#prGuardar');
  ok((await texto(page, '#prAviso')).includes('precio'), 'promo: pide el precio');
  await page.fill('#prN', '3'); await page.fill('#prPre', '7000');
  await page.click('#prGuardar');
  await page.waitForFunction(re => new RegExp(re).test(document.getElementById('prAviso').textContent), 'al menos un producto', { timeout: 3000 }).catch(() => {});
  ok((await texto(page, '#prAviso')).includes('al menos un producto'), 'promo: pide elegir productos');
  await page.fill('#prQ', 'bebida'); await page.click('#prRes [data-pid="p1"]');
  await page.fill('#prQ', 'jugo'); await page.click('#prRes [data-pid="p4"]');
  ok(await page.locator('#prSel .pr-it').count() === 2, 'promo: se eligen varios productos con el buscador');
  await page.click('#prGuardar');
  await page.waitForFunction(re => new RegExp(re).test(document.getElementById('prAviso').textContent), 'no es menor', { timeout: 3000 }).catch(() => {});
  ok((await texto(page, '#prAviso')).includes('no es menor'), 'promo: avisa si el precio no es menor que el normal (3 × $1.490 = $4.470)');
  await page.fill('#prPre', '4000');
  await foto(page, 'promos-2-editar');
  await page.click('#prGuardar'); await page.waitForSelector('#prLista [data-id]');
  const pr = S.ultimaPromo;
  ok(S.promos.length === 1 && pr.tipo === 'n_por' && pr.n === 3 && pr.precio === 4000 && pr.prods.length === 2 && pr.activa === true, 'promo: se guarda en la base (3 por $4.000, 2 productos)');
  ok((await texto(page, '#prLista')).includes('Activa') && (await texto(page, '#prLista')).includes('3 por $4.000'), 'promo: la lista la muestra activa');
  await foto(page, 'promos-3-lista');
  // 3. En el carro
  await page.click('.ventana .botones .pri'); 
  const tarjeta = nom => page.click('#zProductos .prod:has-text("' + nom + '")');
  await tarjeta('Bebida Cola'); await tarjeta('Bebida Cola');
  ok(!(await page.isVisible('.item.promo')) && (await texto(page, '#cTotal')) === '$3.980', 'carro: sin juntar 3 no hay promoción');
  await tarjeta('Jugo Naranja');
  await page.waitForSelector('.item.promo');
  ok((await texto(page, '.item.promo')).includes('3 bebidas por $5.000') && (await texto(page, '.item.promo')).includes('−$1.470') &&
     (await texto(page, '#cTotal')) === '$4.000' && (await texto(page, '#bCobrar')) === 'Cobrar $4.000', 'carro: la promoción aparece sola y el total baja a $4.000');
  await foto(page, 'promos-4-carro');
  // 4. Cobrar con promo + descuento
  await page.click('#bCobrar'); await page.waitForSelector('#cOk');
  ok((await texto(page, '#cTot')) === '$4.000' && (await texto(page, '#cPromo')).includes('$1.470'), 'cobro: total con la promoción y aviso del ahorro');
  await page.click('#cExtra'); await page.fill('#cDesc', '500');
  ok((await texto(page, '#cTot')) === '$3.500', 'cobro: un descuento a mano se suma a la promoción');
  await page.click('[data-m="debito"]');
  await page.click('#cOk'); await page.waitForSelector('#tNueva');
  await page.waitForFunction(() => document.querySelector('.ventana h2').textContent.includes('registrada'));
  await page.waitForFunction(() => /Descuento−\$500/.test(document.querySelector('.ticket').textContent) && document.querySelector('.ticket').textContent.includes('$5.000−$1.470'), null, { timeout: 5000 }).catch(() => {});
  const vp = S.ventas[0].p;
  ok(vp.promos && vp.promos.length === 1 && vp.promos[0].ahorro === 1470 && vp.promos[0].id === pr.id && vp.descuento === 500 && S.ventas[0].res.total === 3500,
     'cobro: la venta lleva la promoción y el descuento por separado; total $3.500');
  const tk = await texto(page, '.ticket');
  ok(tk.includes('Subtotal$5.470') && tk.includes('Promo 3 bebidas por $5.000−$1.470') && tk.includes('Descuento−$500') || console.log('TK', tk), 'ticket: subtotal, promoción y descuento');
  ok((await texto(page, '.ticket .box')).replace(/\s/g, '') === 'TOTAL$3.500', 'ticket: total con promoción');
  await foto(page, 'promos-5-ticket');
  await page.click('#tNueva');
  // 5. Ventas del día: el comprobante guardado muestra la promoción y "sin autorización" solo mira el descuento a mano
  const f = await page.evaluate(() => ticketFilas({ items: [{ nom: 'Bebida', pre: 1990, cant: 3 }], total: 4000, descuento: 1970, promo: 1970, promos: [{ nom: 'X', veces: 1, ahorro: 1970 }], medio: 'efectivo', t: Date.now() })
    .map(x => (x.a || '') + (x.b || '') + (x.s || '')).join('|'));
  ok(f.includes('Promo X−$1.970') && !f.includes('Descuento'), 'ventas del día: una venta solo con promo no muestra "Descuento"');
  // 6. Pausarla
  await page.click('#hMenu'); await page.click('#mPromos'); await page.click('#prLista [data-id]'); await page.waitForSelector('#prAct');
  await page.uncheck('#prAct'); await page.click('#prGuardar'); await page.waitForSelector('#prLista [data-id]');
  ok(S.ultimaPromo.activa === false && (await texto(page, '#prLista')).includes('Pausada'), 'promo: se puede pausar sin borrarla');
  await page.click('.ventana .botones .pri');
  await tarjeta('Bebida Cola'); await tarjeta('Bebida Cola'); await tarjeta('Bebida Cola');
  ok(!(await page.isVisible('.item.promo')) && (await texto(page, '#cTotal')) === '$5.970', 'carro: una promoción pausada no se aplica');
  // 7. Un vendedor no la configura, pero sí se le aplica; se recuerda sin internet
  await page.click('#hMenu'); await page.click('#mPromos'); await page.click('#prLista [data-id]'); await page.waitForSelector('#prAct');
  await page.check('#prAct'); await page.click('#prGuardar'); await page.waitForSelector('#prLista [data-id]');
  await recargarVenta(page, 'Ana');
  ok(await page.evaluate(() => promos.length) === 1 && (await texto(page, '#cTotal')) === '$4.000' && await page.isVisible('.item.promo'),
     'vendedora: al volver a activarla se aplica también a ella (el carro guardado se recalcula: 3 bebidas = $4.000)');
  await page.click('#hMenu');
  ok(!(await page.isVisible('#mPromos')), 'vendedora: no ve Promociones en el Menú');
  ok(!errores.length || console.log(errores), 'promociones: sin errores en la página');
  await ctx.close();
}

// Demostración (pedido del usuario, 2026-12-20): ?demo=1 entra sin contraseña, muestra los PIN de muestra y se bloquea a los 15 días en ese equipo
async function pruebaDemo(browser) {
  const S = nuevoServidor(); S.negocio = Object.assign({}, S.negocio, { nombre: 'Almacén Demo' });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP + '?demo=1');
  await page.waitForSelector('#pPin:not(.oculto)');
  ok(S.demoEntradas === 1 && await page.evaluate(() => esDemo() && !location.search), 'demo: ?demo=1 entra sola a la cuenta de demostración (sin escribir correo ni contraseña)');
  ok((await texto(page, '#pinDemo')).includes('quedan 15 días') && (await texto(page, '#pinDemo')).includes('1234'), 'demo: el PIN avisa los días que quedan y los PIN de muestra');
  ok(await page.evaluate(() => !JSON.stringify(localStorage).includes('clave')), 'demo: no se guarda ninguna contraseña');
  await foto(page, 'demo-1-pin');
  await pin(page, 'Cristobal', '1234');
  await page.click('#hMenu'); await page.waitForSelector('.menu-cab');
  ok(!(await page.isVisible('#mTodos')) && !(await page.isVisible('#mSii')) && (await texto(page, '#mSalir')).includes('Salir de la demostración'),
     'demo: el Menú no ofrece cerrar sesión en todos los equipos ni la Integración SII');
  await page.click('.menu-cab .ib');
  // Día 14: aún entra (queda 1 día)
  await page.evaluate(() => guardar(K.demo, { ini: Date.now() - 14 * 864e5 }));
  await page.goto(URL_APP); await page.waitForSelector('#pPin:not(.oculto)');
  ok((await texto(page, '#pinDemo')).includes('queda 1 día'), 'demo: al día 14 avisa que queda 1 día');
  // Día 15: bloqueada, con WhatsApp para contratar; volver a ?demo=1 no la reabre
  await page.evaluate(() => guardar(K.demo, { ini: Date.now() - 15 * 864e5 - 1000 }));
  await page.goto(URL_APP); await page.waitForSelector('#pBloqueo:not(.oculto)');
  ok((await texto(page, '#bloqueoTit')) === 'Tu prueba terminó' && (await page.getAttribute('#demoWsp', 'href')).startsWith('https://wa.me/56932973931?text=') &&
     !(await page.isVisible('#bloqueoReintentar')), 'demo: a los 15 días se bloquea y ofrece contratar por WhatsApp');
  await foto(page, 'demo-2-fin');
  const antes = S.demoEntradas;
  await page.goto(URL_APP + '?demo=1'); await page.waitForSelector('#pBloqueo:not(.oculto)');
  ok(S.demoEntradas === antes && (await texto(page, '#bloqueoTit')) === 'Tu prueba terminó', 'demo: con el plazo vencido, el enlace de la demo ya no entra');
  await page.click('#demoCuenta'); await page.waitForSelector('#pLogin:not(.oculto)');
  ok(true, 'demo: "Tengo una cuenta" lleva al ingreso normal');
  // Un equipo con una cuenta real no se cambia a la demo
  await ingresar(page);
  await page.goto(URL_APP + '?demo=1'); await page.waitForSelector('#pPin:not(.oculto)');
  ok(await page.evaluate(() => !esDemo()) && S.demoEntradas === antes, 'demo: si el equipo ya tiene una cuenta real, el enlace no la cambia');
  // Sin demostración en el servidor: aviso claro
  await ctx.clearCookies(); await page.evaluate(() => localStorage.clear()); S.sinDemo = true;
  await page.goto(URL_APP + '?demo=1'); await page.waitForSelector('#pBloqueo:not(.oculto)');
  ok((await texto(page, '#bloqueoTxt')).includes('no está disponible'), 'demo: si no hay demostración avisa en español');
  ok(!errores.length || console.log(errores), 'demo: sin errores en la página');
  await ctx.close();
}

// Fiado (Caja 1.32, pedido del usuario): vender al fiado (el vendedor con PIN de un admin), tope, abonos y la cuenta del cliente
async function pruebaFiado(browser) {
  const S = nuevoServidor();
  S.fiadoCli = [{ id: 'fc1', nom: 'Don Juan', tel: '912345678', nota: '', tope: 5000, del: false }];
  S.fiadoMovs = [{ id: 'v:old', cliente: 'fc1', tipo: 'cargo', monto: 3000, venta_num: 1, us_nom: 'Cristobal', aut_nom: 'Cristobal', t: new Date(Date.now() - 3 * 864e5).toISOString(), anulado: false }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Ana', '5555');
  await page.waitForSelector('#pVenta:not(.oculto)');
  ok(await page.evaluate(() => fiadoLista().length) === 1 && S.pedidosFiado >= 1, 'fiado: baja los clientes con su saldo al entrar');
  const tarjeta = nom => page.click('#zProductos .prod:has-text("' + nom + '")');
  await tarjeta('Bebida Cola');   // $1.990
  await page.click('#bCobrar'); await page.waitForSelector('#cOk');
  ok(await page.isVisible('[data-m="fiado"]'), 'fiado: aparece como forma de pago');
  await page.click('[data-m="fiado"]');
  await page.click('#cOk');
  ok((await texto(page, '#cAviso')).includes('cliente'), 'fiado: sin cliente pide elegirlo');
  await page.fill('#fiQ', 'juan');
  ok((await texto(page, '#fiL')).includes('Don Juan') && (await texto(page, '#fiL')).includes('Debe $3.000'), 'fiado: busca el cliente y muestra lo que debe');
  await page.click('#fiL [data-fc="fc1"]');
  ok((await texto(page, '#fiTope')).includes('quedará debiendo $4.990') && (await texto(page, '#fiTope')).includes('tope $5.000'), 'fiado: avisa cuánto quedará debiendo y su tope');
  await page.click('#cOk');
  ok(await page.isVisible('#zAut') && (await texto(page, '#cAutTit')) === 'Autorización del fiado' && S.ventas.length === 0, 'fiado: un vendedor necesita el PIN de un administrador');
  await page.fill('#cAutPin', '1234'); await page.click('#cAutOk');
  await page.waitForSelector('.comp-v'); await page.waitForFunction(() => cola.every(r => r.estado === 'ok'));
  const v = S.ventas[0];
  ok(v.p.medio === 'fiado' && v.p.fiado.cliente === 'fc1' && S.pases[v.p.fiado.aut_pase] === 'adm1' && v.res.fiado.aut_nom === 'Cristobal', 'fiado: la venta va con el cliente y el pase del administrador');
  ok((await texto(page, '.comp-v')).includes('Fiado: Don Juan') && (await texto(page, '.comp-papel')).includes('$4.990'), 'fiado: el comprobante muestra el cliente y el total que debe');
  ok(await page.evaluate(() => fiadoLista().find(c => c.id === 'fc1').saldo) === 4990, 'fiado: el saldo queda al día en el equipo');
  await foto(page, 'fiado-1-comprobante');
  await page.click('#tNueva');
  // Pasa el tope y cliente nuevo sin internet
  await tarjeta('Bebida Cola');
  await page.click('#bCobrar'); await page.waitForSelector('#cOk'); await page.click('[data-m="fiado"]');
  await page.fill('#fiQ', 'Don'); await page.click('#fiL [data-fc="fc1"]');
  ok((await texto(page, '#fiTope')).includes('pasa su tope de $5.000'), 'fiado: avisa si pasa el tope');
  await page.click('#fiCambiar');
  S.caido = true;
  await page.fill('#fiQ', 'Señora Rosa');
  await page.click('#fiNuevo'); await page.fill('#fiTel', '987654321');
  await foto(page, 'fiado-2-cobro');
  await page.click('#cOk'); await page.fill('#cAutPin', '1234'); await page.click('#cAutOk');
  await page.waitForSelector('.comp-v');
  ok(await page.evaluate(() => fiadoLista().some(c => c.nom === 'Señora Rosa' && c.saldo === 1990)), 'fiado: sin internet crea el cliente nuevo en el equipo');
  S.caido = false; await page.evaluate(() => enviarCola()); await page.waitForFunction(() => cola.every(r => r.estado === 'ok'));
  ok(S.fiadoCli.some(c => c.nom === 'Señora Rosa' && c.tel === '987654321'), 'fiado: al volver internet la base crea el cliente nuevo con su teléfono');
  await page.click('#tNueva');
  // Ventana Fiado: lista, cuenta, abono
  await page.click('#hMenu'); await page.click('#mFiado'); await page.waitForSelector('#fdLista [data-fc]');
  ok((await texto(page, '#fdTotal')) === '$6.980' && (await texto(page, '#fdLista')).includes('Señora Rosa'), 'fiado: la ventana muestra el total por cobrar y cada cliente');
  await foto(page, 'fiado-3-lista');
  await page.click('#fdLista [data-fc="fc1"]'); await page.waitForSelector('#fcMovs .item');
  ok((await texto(page, '#fcSaldo')) === '$4.990' && (await texto(page, '#fcMovs')).includes('Compra N° 1'), 'fiado: la cuenta del cliente muestra el saldo y las compras');
  ok(!(await page.isVisible('#fcEditar')) && !(await page.isVisible('[data-anab]')), 'fiado: un vendedor no edita clientes ni anula abonos');
  await page.click('#fcAbono'); await page.waitForSelector('#faMonto');
  await page.fill('#faMonto', '9000'); await page.click('#faOk');
  ok((await texto(page, '#faAviso')).includes('no puede ser mayor'), 'fiado: no deja abonar más de lo que debe');
  await page.fill('#faMonto', '2000'); await page.click('#faOk');
  await page.waitForSelector('#fcMovs .item:has-text("Abono")');
  ok(S.abonos[0].medio === 'efectivo' && S.abonos[0].caja === 'principal' && (await texto(page, '#fcSaldo')) === '$2.990', 'fiado: el abono en efectivo baja la deuda');
  ok(S.movs.some(m => m.motivo === 'fiado' && m.monto === 2000), 'fiado: el abono en efectivo entra a la caja');
  await foto(page, 'fiado-4-cuenta');
  await page.click('#fcCompartir');
  await page.waitForFunction(() => window.__ultimoTexto).catch(() => {});
  const txt = await page.evaluate(() => window.__ultimoTexto || '');
  ok(txt.includes('Cuenta de Don Juan') && txt.includes('Total que debe: $2.990') && txt.includes('Abono (Efectivo): −$2.000'), 'fiado: comparte la cuenta del cliente');
  // Con los productos y la fecha de cada compra (Caja 1.67, pedido del usuario): lo que debe desde que quedó al día
  const hoyTx = new Date().toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' });
  ok(txt.includes('Detalle de lo que debe:') && txt.includes(hoyTx + ' · Compra N° 1: $1.990') && txt.includes('1 × Bebida Cola 1,5 L: $1.990') && /Compra N° 1: \$3\.000/.test(txt),
    'fiado detalle: la cuenta lleva la fecha de cada compra y sus productos (' + txt.replace(/\n/g, ' | ').slice(0, 220) + ')');
  ok((await texto(page, '#fcMovs')).includes('1 × Bebida Cola 1,5 L $1.990'), 'fiado detalle: los movimientos muestran los productos de cada compra');
  await foto(page, 'fiado-7-detalle');
  await page.evaluate(() => { window.__ultimoTexto = ''; }); await page.uncheck('#fcDet'); await page.click('#fcCompartir');
  await page.waitForFunction(() => window.__ultimoTexto).catch(() => {});
  const txt2 = await page.evaluate(() => window.__ultimoTexto || '');
  ok(txt2.includes('Últimos movimientos:') && !txt2.includes('Bebida Cola') && await page.evaluate(() => JSON.parse(localStorage.getItem('pos.fiadodet.v1')) === false), 'fiado detalle: sin la casilla va solo con los totales (y se recuerda)');
  await page.check('#fcDet');
  // Administrador: anula el abono, edita el tope
  await recargarVenta(page, 'Cristobal');
  await page.click('#hMenu'); await page.click('#mFiado'); await page.waitForSelector('#fdLista [data-fc="fc1"]');
  await page.click('#fdLista [data-fc="fc1"]'); await page.waitForSelector('[data-anab]');
  await page.click('[data-anab]'); await page.click('#cfSi');
  await page.waitForSelector('#fcMovs .anulado');
  ok((await texto(page, '#fcSaldo')) === '$4.990' && S.movs.find(m => m.motivo === 'fiado').anulado, 'fiado: el admin anula un abono y vuelve la deuda');
  await page.click('#fcEditar'); await page.fill('#feTope', '20000'); await page.click('#feOk');
  await page.waitForSelector('#fcSaldo');
  ok(S.fiadoCli.find(c => c.id === 'fc1').tope === 20000 && (await texto(page, '.v-intro')).includes('Tope $20.000'), 'fiado: el admin cambia el tope');
  await page.click('#fcVolver'); await page.click('#fdNuevo'); await page.fill('#feNom', 'don juan'); await page.click('#feOk');
  await page.waitForFunction(() => /Ya hay/.test(document.getElementById('feAviso').textContent)).catch(() => {});
  ok((await texto(page, '#feAviso')).includes('Ya hay'), 'fiado: no deja repetir el nombre');
  await page.click('#feVolver'); await page.keyboard.press('Escape');
  // Inicio
  await page.click('#hInicio'); await page.waitForSelector('#iFiado');
  ok((await texto(page, '#iFiado')).includes('2 clientes deben $6.980'), 'fiado: el Inicio muestra cuánto deben');
  ok(!errores.length || console.log(errores), 'fiado: sin errores en la página');
  await ctx.close();
  // En el celular: el cobro con 5 formas de pago y el cliente no se sale de la pantalla
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p2 = await ctx2.newPage();
  await conectar(p2, S); await p2.goto(URL_APP);
  await ingresar(p2); await pin(p2, 'Cristobal', '1234'); await p2.waitForSelector('#pVenta:not(.oculto)');
  await p2.click('#zProductos .prod:has-text("Bebida Cola")'); await p2.click('#mCobrar'); await p2.waitForSelector('#cOk');
  await p2.click('[data-m="fiado"]'); await p2.fill('#fiQ', 'Don'); await p2.click('#fiL [data-fc="fc1"]');
  const anchos = await p2.evaluate(() => [document.getElementById('ventanaIn').scrollWidth, document.getElementById('ventanaIn').clientWidth]);
  ok(anchos[0] <= anchos[1] + 1, 'fiado: en el celular el cobro no se sale de la pantalla');
  await foto(p2, 'fiado-5-celular');
  await p2.click('#cOk'); await p2.waitForSelector('.comp-v');
  ok(S.ventas.slice(-1)[0].p.fiado.aut === 'adm1' && !(await p2.isVisible('#zAut')), 'fiado: un administrador vende al fiado sin pedir PIN');
  await ctx2.close();
}

// Sin clientes del fiado repetidos (Caja 1.67, pedido del usuario, 2026-12-29: "que no ingresen 2 clientes con el mismo nombre")
async function pruebaFiadoSinRepetir(browser) {
  const S = nuevoServidor();
  S.fiadoCli = [{ id: 'fc1', nom: 'Juan Pérez', tel: '912345678', nota: '', tope: 0, del: false }];
  S.fiadoMovs = [{ id: 'v:old', cliente: 'fc1', tipo: 'cargo', monto: 3000, venta_num: 1, us_nom: 'Cristobal', aut_nom: 'Cristobal', t: new Date().toISOString(), anulado: false }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pVenta:not(.oculto)');
  const tarjeta = nom => page.click('#zProductos .prod:has-text("' + nom + '")');
  // En el cobro: escrito distinto (mayúsculas, sin tilde, espacios, punto) no ofrece crear otro
  await tarjeta('Bebida Cola'); await page.click('#bCobrar'); await page.waitForSelector('#cOk'); await page.click('[data-m="fiado"]');
  await page.fill('#fiQ', 'JUAN  perez.');
  ok(!(await page.$('#fiNuevo')) && (await texto(page, '#fiYa')).includes('Ya está en el fiado como «Juan Pérez»') && (await page.getAttribute('#fiL [data-fc]', 'data-fc')) === 'fc1',
    'fiado sin repetir: en el cobro, "JUAN  perez." no deja crear otro y muestra el que ya está');
  await foto(page, 'fiado-6-ya-existe');
  await page.fill('#fiQ', 'Juan Pérez (feria)');
  ok(await page.isVisible('#fiNuevo'), 'fiado sin repetir: con un apodo sí se puede crear');
  await page.keyboard.press('Escape');
  // En la ficha: no deja crear ni renombrar igual a otro, y lleva al que ya existe
  const antes = S.llamadas ? JSON.stringify(S.fiadoCli) : JSON.stringify(S.fiadoCli);
  await page.evaluate(() => editarClienteFiado(null, 'juan pérez')); await page.waitForSelector('#feOk');
  await page.click('#feOk');
  ok((await texto(page, '#feAviso')).includes('Ya hay un cliente del fiado llamado Juan Pérez (debe $3.000)') && JSON.stringify(S.fiadoCli) === antes, 'fiado sin repetir: la ficha no deja crear otro "Juan Pérez" (ni lo manda a la base)');
  await page.click('#feVerOtro'); await page.waitForSelector('#fcSaldo');
  ok((await texto(page, '#fcSaldo')) === '$3.000', 'fiado sin repetir: "Ver ese cliente" abre su cuenta');
  await page.keyboard.press('Escape');
  // Otra caja creó "Pedro Soto" y este equipo aún no lo sabe; sin internet aquí se crea otra vez: al volver internet se junta con el que ya está
  S.fiadoCli.push({ id: 'fc9', nom: 'Pedro Soto', tel: '', nota: '', tope: 0, del: false });
  S.caido = true;
  await tarjeta('Bebida Cola'); await page.click('#bCobrar'); await page.waitForSelector('#cOk'); await page.click('[data-m="fiado"]');
  await page.fill('#fiQ', 'pedro soto'); await page.click('#fiNuevo');
  await page.click('#cOk'); await page.waitForSelector('.comp-v');
  const tmp = await page.evaluate(() => fiadoLista().find(c => c.nom === 'pedro soto').id);
  S.caido = false; await page.evaluate(() => enviarCola()); await page.waitForFunction(() => cola.every(r => r.estado === 'ok'));
  const loc = await page.evaluate(() => fiadoLista().filter(c => fiadoClave(c.nom) === 'pedrosoto').map(c => c.id + ':' + c.saldo));
  ok(tmp !== 'fc9' && S.fiadoCli.filter(c => claveDe(c.nom) === 'pedrosoto').length === 1 && S.fiadoMovs.find(m => m.id === 'v:' + S.ventas.slice(-1)[0].p.id).cliente === 'fc9' &&
     loc.length === 1 && loc[0] === 'fc9:' + S.ventas.slice(-1)[0].res.total, 'fiado sin repetir: el cliente creado sin internet se junta con el que ya existía (' + loc.join(', ') + ')');
  ok(!errores.length || console.log(errores), 'fiado sin repetir: sin errores en la página');
  await ctx.close();
}
const claveDe = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

// Etiquetas de precio (pedido del usuario): PDF hoja carta con nombre, precio y código de barras; avisa los que cambiaron de precio
async function pruebaEtiquetas(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pVenta:not(.oculto)');
  // Códigos de barras: se leen con ZXing (EAN-13, EAN-8, UPC-A y Code 128)
  await page.addScriptTag({ path: path.join(RAIZ, 'pos', 'zxing.min.js') });
  const leidos = await page.evaluate(() => ['4006381333931', '96385074', '036000291452', 'AC-203', '1234', '7801234567890'].map(cod => {
    const h = etqHojas([{ nom: 'Prueba', pre: 1000, uni: 'unidad', cod }], 'grande')[0], c = document.createElement('canvas');
    c.width = 288 * ETQ_ESC; c.height = 189 * ETQ_ESC; c.getContext('2d').drawImage(h, -18 * ETQ_ESC, -18 * ETQ_ESC);   // solo la primera etiqueta
    try { const r = new ZXing.MultiFormatReader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(c)))); return r.getText(); }
    catch (e) { return 'ERROR ' + e; }
  }));
  ok(leidos[0] === '4006381333931' && leidos[1] === '96385074' && leidos[2] === '036000291452', 'etiquetas: EAN-13, EAN-8 y UPC-A se leen con un lector (' + leidos.slice(0, 3).join(', ') + ')');
  ok(leidos[3] === 'AC-203' && leidos[4] === '1234' && leidos[5] === '7801234567890', 'etiquetas: los demás códigos van en Code 128 y se leen (' + leidos.slice(3).join(', ') + ')');
  const chica = await page.evaluate(() => ['4006381333931', '7801234567890'].map(cod => {
    const h = etqHojas([{ nom: 'Prueba', pre: 1000, cod }], 'chica')[0], c = document.createElement('canvas');
    c.width = 192 * ETQ_ESC; c.height = 94.5 * ETQ_ESC; c.getContext('2d').drawImage(h, -18 * ETQ_ESC, -18 * ETQ_ESC);
    try { return new ZXing.MultiFormatReader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(c)))).getText(); } catch (e) { return 'ERROR ' + e; }
  }));
  ok(chica[0] === '4006381333931' && chica[1] === '7801234567890', 'etiquetas: en la etiqueta chica el código también se lee (' + chica.join(', ') + ')');
  ok(await page.evaluate(() => etqHojas(Array(25).fill({ nom: 'X', pre: 1 }), 'chica').length === 2 && etqHojas(Array(8).fill({ nom: 'X', pre: 1 }), 'grande').length === 1),
     'etiquetas: 24 chicas u 8 grandes por hoja');
  const med = await page.evaluate(() => ['4006381333931', '7801234567890'].map(cod => {
    const h = etqHojas([{ nom: 'Prueba', pre: 1000, cod }], 'mediana')[0], c = document.createElement('canvas');
    c.width = 288 * ETQ_ESC; c.height = 126 * ETQ_ESC; c.getContext('2d').drawImage(h, -18 * ETQ_ESC, -18 * ETQ_ESC);
    try { return new ZXing.MultiFormatReader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(c)))).getText(); } catch (e) { return 'ERROR ' + e; }
  }));
  ok(med[0] === '4006381333931' && med[1] === '7801234567890' && await page.evaluate(() => etqHojas(Array(13).fill({ nom: 'X', pre: 1 }), 'mediana').length === 2 && ETQ_TAM_DEF === 'mediana'),
     'etiquetas: la mediana (12 por hoja, la que sale primero) también se lee (' + med.join(', ') + ')');
  await page.click('#hMenu'); await page.click('#mProductos'); await page.click('#gpEtiq'); await page.waitForSelector('#etLista');
  ok(/Mediana/.test(await page.textContent('#etTam .sel')), 'etiquetas: el tamaño que sale elegido es la Mediana');
  ok(!(await page.isVisible('#etAviso')) && (await page.$$('#etLista [data-id]')).length === 3, 'etiquetas: la primera vez muestra todos los productos');
  await page.click('#etTodos');
  ok((await texto(page, '#etOk')).includes('3 etiquetas (1 hoja)'), 'etiquetas: cuenta las etiquetas y las hojas');
  await foto(page, 'etiquetas-1');
  await page.click('#etOk');
  await page.waitForFunction(() => window.__ultimoPDF);
  const pdf = await page.evaluate(async () => { const t = new TextDecoder('latin1').decode(new Uint8Array(await window.__ultimoPDF.arrayBuffer())); return { ini: t.slice(0, 8), pags: (t.match(/\/Type \/Page /g) || []).length }; });
  ok(pdf.ini === '%PDF-1.4' && pdf.pags === 1, 'etiquetas: arma un PDF de una hoja');
  ok(JSON.stringify(await page.evaluate(() => leer(K.etiq, {}))) === JSON.stringify({ p1: 1990, p2: 990, p3: 9000 }), 'etiquetas: recuerda el precio impreso de cada producto');
  // Foto de la hoja (para revisarla)
  if (FOTOS) { const png = await page.evaluate(() => etqHojas(Object.values(productos.p).filter(p => !p.del).concat([{ nom: 'Detergente líquido para ropa concentrado 3 litros aroma lavanda', marca: 'Marca', pre: 12990, cod: '96385074' }]), 'chica')[0].toDataURL('image/png'));
    fs.writeFileSync(path.join(__dirname, CAPT, 'etiquetas-hoja.png'), Buffer.from(png.split(',')[1], 'base64'));
    const png2 = await page.evaluate(() => etqHojas(Object.values(productos.p).filter(p => !p.del), 'grande')[0].toDataURL('image/png'));
    fs.writeFileSync(path.join(__dirname, CAPT, 'etiquetas-hoja-grande.png'), Buffer.from(png2.split(',')[1], 'base64')); }
  await page.keyboard.press('Escape');
  // Cambia un precio: la próxima vez lo ofrece primero
  const p1 = S.productos.find(p => p.id === 'p1'); p1.pre = 2190; p1.srv = 5000;
  await page.evaluate(() => cargarDatos(true));
  await page.click('#hMenu'); await page.click('#mEtiquetas'); await page.waitForSelector('#etLista');
  ok((await texto(page, '#etAviso')).includes('1 producto cambió de precio') && (await page.$$('#etLista [data-id]')).length === 1 &&
     (await texto(page, '#etLista')).includes('antes $1.990') && await page.isChecked('#etLista [data-id="p1"]'), 'etiquetas: ofrece marcados los que cambiaron de precio');
  await foto(page, 'etiquetas-2-cambio');
  ok(!errores.length || console.log(errores), 'etiquetas: sin errores en la página');
  await ctx.close();
}

// Más vendidos (Caja 1.32): primero en "Todas" y dentro de cada familia
async function pruebaMasVendidos(browser) {
  const S = nuevoServidor();
  for (let i = 1; i <= 14; i++) S.productos.push({ id: 'x' + i, cod: '78000000000' + String(i).padStart(2, '0'), nom: 'Abarrote ' + String(i).padStart(2, '0'), fam: 'Abarrotes', uni: 'unidad', pre: 100 * i, stock: 5, min: 0, del: false, srv: 2000 + i });
  S.masVendidos = ['x09', 'x9', 'p2', 'x3', 'p1', 'p9'];   // un pid que no existe y uno borrado se ignoran
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#zFams button[data-f=""]');
  ok(S.pedidosMasV >= 1 && await page.isVisible('#zProductos .grupo.top'), 'más vendidos: se piden a la base y salen arriba en "Todas"');
  const nombres = await page.$$eval('#zProductos > *', l => { const r = []; let en = false; for (const e of l) { if (e.classList.contains('grupo')) { if (en) break; en = e.classList.contains('top'); continue; } if (en) r.push(e.querySelector('b').textContent); } return r; });
  ok(nombres.join('|') === 'Abarrote 09|Galletas Agua|Abarrote 03|Bebida Cola 1,5 L' || console.log(nombres), 'más vendidos: en el orden de ventas, sin los que no existen');
  await foto(page, 'mas-vendidos');
  await page.click('#zFams button:has-text("Abarrotes")');
  const fam = await page.$$eval('#zProductos .prod b', l => l.map(x => x.textContent));
  ok(fam[0] === 'Abarrote 09' && fam[1] === 'Abarrote 03' && fam[2] === 'Abarrote 01' && !(await page.isVisible('#zProductos .grupo.top')), 'más vendidos: dentro de la familia van primero, sin el grupo aparte');
  await page.click('#zFams button[data-f=""]');
  await page.fill('#q', 'Abarrote');
  ok(!(await page.isVisible('#zProductos .grupo.top')), 'más vendidos: al buscar no se muestran aparte');
  ok(!errores.length || console.log(errores), 'más vendidos: sin errores en la página');
  await ctx.close();
}

// Tema (Caja 1.33, pedido del usuario): Automático (como el equipo) / Claro / Oscuro
async function pruebaTema(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Ana', '5555');
  await page.waitForSelector('#pVenta:not(.oculto)');

  const tema = () => page.evaluate(() => document.documentElement.dataset.tema);
  ok(await tema() === 'claro', 'tema: sin elegir sigue al equipo (claro)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.tema === 'oscuro');
  ok(true, 'tema: en Automático cambia solo cuando el equipo pasa a oscuro');
  await page.click('#hMenu');
  ok(/Automático/.test(await page.textContent('#mTema')), 'tema: el Menú dice el tema elegido');
  ok(await page.isVisible('#mBuscarAct') && (await page.textContent('#mBuscarAct')).includes('Buscar actualizaciones'), 'menú: "Buscar actualizaciones" está en Este equipo (para todos)');
  await page.click('#mTema'); await page.waitForSelector('#tmOp');
  ok(await page.locator('#tmOp button.sel').getAttribute('data-v') === 'auto', 'tema: la ventana marca "Automático"');
  await foto(page, 'tema-1-ventana');
  await page.click('#tmOp [data-v="claro"]');
  ok(await tema() === 'claro' && await page.evaluate(() => JSON.parse(localStorage.getItem(K.tema))) === 'claro', 'tema: "Claro" se aplica y se guarda en el equipo');
  await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(150);
  ok(await tema() === 'claro', 'tema: con "Claro" no cambia aunque el equipo esté en oscuro');
  await page.click('#tmOp [data-v="oscuro"]');
  ok(await tema() === 'oscuro', 'tema: "Oscuro"');
  await page.emulateMedia({ colorScheme: 'light' }); await page.waitForTimeout(150);
  ok(await tema() === 'oscuro', 'tema: con "Oscuro" se queda oscuro');
  await page.click('#tmOp [data-v="auto"]');
  ok(await tema() === 'claro' && await page.evaluate(() => localStorage.getItem(K.tema)) === null, 'tema: volver a "Automático" sigue otra vez al equipo');
  await page.evaluate(() => localStorage.setItem(K.tema, '"oscuro"'));   // lo que guardaba el botón antiguo se respeta
  await recargarVenta(page, 'Ana');
  ok(await tema() === 'oscuro', 'tema: lo elegido con la versión anterior se mantiene');
  ok(!errores.length || console.log(errores), 'tema: sin errores en la página');
  await ctx.close();
}

// Tamaño de letra (Caja 1.32): por equipo, sin desbordar en el celular
// Volver a pedir el PIN (Caja 1.45, pedido del usuario): al abrir siempre, y al volver después de más de 1 minuto fuera
async function pruebaVolverPin(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Ana', '5555');
  await page.waitForSelector('#pVenta:not(.oculto)');
  await page.fill('#q', '7801234567890'); await page.press('#q', 'Enter');
  await page.waitForFunction(() => carro.length === 1);
  // simula que la app pasa a segundo plano y vuelve después de "seg" segundos
  const salirYVolver = seg => page.evaluate(seg => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    ocultaDesde = Date.now() - seg * 1000;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  }, seg);
  const enPin = () => page.evaluate(() => !document.getElementById('pPin').classList.contains('oculto') && usuario === null && localStorage.getItem(K.usr) === null);
  await salirYVolver(20);
  ok(!(await enPin()) && await page.isVisible('#pVenta'), 'volver: después de 20 segundos fuera se sigue sin pedir el PIN');
  await page.evaluate(() => abrirCobro()); await page.waitForSelector('#cOk');
  await salirYVolver(90);
  ok(await enPin(), 'volver: después de más de 1 minuto fuera pide el PIN otra vez');
  ok(!(await page.isVisible('#ventana')), 'volver: se cierra la ventana que estaba abierta');
  ok(await page.evaluate(() => carro.length === 1 && JSON.parse(localStorage.getItem(K.carro)).length === 1), 'volver: la venta a medias queda guardada');
  await pin(page, 'Ana', '5555');
  ok(await page.isVisible('#pVenta') && await page.evaluate(() => carro.length === 1), 'volver: después del PIN se sigue con la venta');
  // el navegador la restaura de su memoria (cerrar y volver a abrir la pestaña)
  await page.evaluate(() => { const e = new Event('pageshow'); Object.defineProperty(e, 'persisted', { value: true }); window.dispatchEvent(e); });
  ok(await enPin(), 'volver: si el navegador la restaura de su memoria pide el PIN');
  await pin(page, 'Ana', '5555');
  // el equipo estuvo dormido (los relojes de la página se pararon)
  await page.evaluate(() => { ultimoLatido = Date.now() - 120000; });
  await page.waitForTimeout(5600);
  ok(await enPin(), 'volver: si el equipo estuvo dormido pide el PIN');
  // en la pantalla del PIN no hace nada (no hay usuario)
  await salirYVolver(90);
  ok(await enPin() && !errores.length, 'volver: en la pantalla del PIN no falla' + (errores.length ? ': ' + errores.join(' | ') : ''));
  // cerrar y abrir la app: pide el PIN
  await pin(page, 'Ana', '5555');
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)');
  ok(await enPin(), 'volver: al abrir la app de nuevo pide el PIN');
  await ctx.close();
}
// Enlaces de afuera en el programa de Windows (pedido del usuario, 2026-12-21): WhatsApp e Instrucciones no hacían nada en el programa
async function pruebaEnlacesWindows(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.route('**/EL_timonel/ayuda/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Instrucciones</h1>' }));
  await conectar(page, S); await page.goto(URL_APP); await page.waitForSelector('#pLogin:not(.oculto) .sop-wsp');
  // registra si la página dejó seguir el enlace (y no abre pestañas de verdad)
  await page.evaluate(() => { window.__siguio = []; window.__abiertas = [];
    document.addEventListener('click', ev => { const a = ev.target.closest('a[href]'); if (a) { window.__siguio.push(!ev.defaultPrevented); ev.preventDefault(); } });
    const o = window.open; window.open = function (u) { window.__abiertas.push(String(u)); return null; }; window.__openOrig = o; });
  const vent = () => page.evaluate(() => !document.getElementById('ventana').classList.contains('oculto') && document.getElementById('ventanaIn').classList.contains('fuera-v'));
  // en el navegador: los enlaces siguen igual
  await page.click('#pLogin .sop-wsp');
  ok(await page.evaluate(() => window.__siguio.pop() === true) && !(await vent()), 'enlaces: en el navegador WhatsApp se abre como siempre');
  // programa de Windows instalado antes (sin __ET_ENLACES): muestra los datos dentro de la app
  await page.evaluate(() => { window.__TAURI_INTERNALS__ = { invoke: () => Promise.reject('no') }; });
  await page.click('#pLogin .sop-wsp');
  const txt = await page.textContent('#ventanaIn');
  ok(await vent() && await page.evaluate(() => window.__siguio.pop() === false), 'enlaces: en el programa antiguo WhatsApp no queda sin hacer nada (abre una ventana)');
  ok(/Contacto de El Timonel/.test(txt) && txt.includes('+56 9 3297 3931') && txt.includes('eltimonel.app@gmail.com'), 'enlaces: muestra el WhatsApp y el correo de contacto');
  ok(/instala de nuevo el programa|versión nueva del programa/.test(txt), 'enlaces: explica cómo dejarlo abriendo solo');
  await page.click('#ventanaIn [data-copia="n"]'); await page.waitForFunction(() => document.querySelector('#ventanaIn [data-copia="n"]').textContent !== 'Copiar').catch(() => {});
  ok(await page.textContent('#ventanaIn [data-copia="n"]') === 'Copiado ✔' && await page.evaluate(() => navigator.clipboard.readText()) === '+56 9 3297 3931', 'enlaces: "Copiar" copia el número');
  await page.click('#ventanaIn button.pri'); await page.click('#pLogin .sop-ayuda');
  ok(await vent() && await page.evaluate(() => { const f = document.querySelector('#ventanaIn iframe.fu-ayuda'); return !!f && f.src === SOPORTE.ayuda; }), 'enlaces: Instrucciones se ven dentro del programa');
  await page.click('#ventanaIn button.pri'); await page.click('#pLogin .sop-pie a[href^="mailto:"]');
  ok(await vent() && (await page.textContent('#ventanaIn')).includes('eltimonel.app@gmail.com'), 'enlaces: el correo muestra la dirección');
  await page.click('#ventanaIn button.pri');
  // window.open (pedido, cierre, estado de cuenta…) en el programa antiguo: número y mensaje para copiar
  await page.evaluate(() => { window.open = window.__openOrig; window.open('https://wa.me/56911112222?text=' + encodeURIComponent('Hola, pedido:\n- 2 Arroz')); });
  const t2 = await page.textContent('#ventanaIn');
  ok(await vent() && /Enviar por WhatsApp/.test(t2) && t2.includes('+56 9 1111 2222') && await page.inputValue('#ventanaIn .fu-msg') === 'Hola, pedido:\n- 2 Arroz', 'enlaces: un mensaje de WhatsApp muestra el número y el mensaje para copiar');
  await page.click('#ventanaIn [data-copia="t"]'); await page.waitForFunction(() => document.querySelector('#ventanaIn [data-copia="t"]').textContent !== 'Copiar mensaje').catch(() => {});
  ok(await page.evaluate(() => navigator.clipboard.readText()) === 'Hola, pedido:\n- 2 Arroz', 'enlaces: "Copiar mensaje" copia el mensaje');
  await page.click('#ventanaIn button.pri');
  // programa nuevo (avisa con __ET_ENLACES): los enlaces siguen y el programa los abre en el navegador
  await page.evaluate(() => { window.__ET_ENLACES = 1; window.open = function (u) { window.__abiertas.push(String(u)); return null; }; });
  await page.click('#pLogin .sop-ayuda');
  ok(await page.evaluate(() => window.__siguio.pop() === true) && !(await vent()), 'enlaces: con el programa nuevo Instrucciones sigue al navegador');
  ok(!errores.length, 'enlaces: sin errores' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}
// Capi, el ayudante (Caja 1.51): saludo una vez, panel por pantalla con avisos que llevan al lugar, chico en la venta sin tapar el total ni Cobrar,
// no le quita el foco al buscador (la pistola sigue leyendo), Escape solo lo cierra a él, permisos y silenciar en Menú → Este equipo.
async function pruebaCapi(browser) {
  const S = nuevoServidor();
  S.productos.find(p => p.id === 'p2').min = 5;   // Galletas: 4 de stock con mínimo 5 → bajo el mínimo
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  const entrar = async (nombre, clave) => {
    await page.click('#pinUsuarios button:has-text("' + nombre + '")');
    for (const d of clave) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto), #pVenta:not(.oculto)');
  };
  const vis = sel => page.isVisible(sel);
  ok(!(await vis('#capiBot')) && !(await vis('#capiBurb')), 'capi: no aparece antes del PIN');
  await entrar('Cristobal', '1234');
  ok(await vis('#capiBot') && (await texto(page, '#capiBurb')).includes('Hola, soy Capi'), 'capi: después del PIN, botón flotante y saludo la primera vez');
  await page.click('#capiBurb .x');
  ok(!(await vis('#capiBurb')) && (await page.evaluate(() => JSON.parse(localStorage.getItem('pos.capi.v1')).hola)) === 1, 'capi: el saludo se cierra y queda guardado');
  // Panel del Inicio con avisos (admin con Inventario: stock bajo y primer respaldo)
  await page.click('#capiBot'); await page.waitForSelector('#capiPanel:not(.oculto)');
  let tx = await texto(page, '#capiPanel');
  await foto(page, 'capi-1-inicio');
  ok(tx.includes('Estás en el Inicio') && tx.includes('Vender') && tx.includes('Cierre de caja'), 'capi: el panel explica el Inicio en pasos');
  ok(tx.includes('1 producto') && tx.includes('bajo el mínimo') && tx.includes('respaldo'), 'capi: avisos de stock bajo y respaldo para el admin');
  const n = await texto(page, '#capiBot .capi-n');
  ok(Number(n) === await page.evaluate(() => capiAvisos().length) && Number(n) >= 2, 'capi: el número rojo cuenta los avisos (' + n + ')');
  await page.click('#capiPanel button:has-text("Ver stock")');
  await page.waitForSelector('#sbQ');
  ok(!(await vis('#capiPanel')) && (await page.evaluate(() => invFiltro)) === 'bajo', 'capi: "Ver stock" lleva al Stock filtrado en bajo el mínimo');
  ok(await page.isVisible('#ventanaIn .capi-mini') && !(await vis('#capiBot')), 'capi: en una ventana, botón chico en su cabecera (el flotante se esconde)');
  await page.click('#ventanaIn .capi-mini'); await page.waitForSelector('#capiPanel:not(.oculto)');
  ok((await texto(page, '#capiPanel')).includes('Ingresar mercadería'), 'capi: en Stock explica el Stock');
  await page.keyboard.press('Escape');
  ok(!(await vis('#capiPanel')) && await vis('#ventana'), 'capi: Escape cierra solo a Capi, no la ventana de atrás');
  await page.evaluate(() => cerrarVentana());
  // Venta: chico en la cabecera, no tapa el total ni Cobrar, no roba el foco y la pistola sigue leyendo
  await page.click('#iVender'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok(!(await vis('#capiBot')) && await vis('#capiCab'), 'capi: en la venta va chico en la cabecera');
  const caja = async s => page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }, s);
  const cruza = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  const cab = await caja('#capiCab');
  ok(!cruza(cab, await caja('#bCobrar')) && !cruza(cab, await caja('#cTotal')), 'capi: no tapa el total ni Cobrar');
  await page.focus('#q');
  await page.click('#capiCab'); await page.waitForSelector('#capiPanel:not(.oculto)');
  await foto(page, 'capi-2-venta');
  ok((await texto(page, '#capiPanel')).includes('Estás vendiendo') && (await page.evaluate(() => document.activeElement.id)) === 'q', 'capi: abrirlo no le quita el foco al buscador');
  await page.keyboard.type('7801234567890'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => carro.length === 1);
  ok(!(await vis('#capiPanel')), 'capi: la pistola sigue leyendo con Capi abierto (y lo cierra)');
  // Cobro: no se abre solo; botón chico; Escape cierra solo a Capi
  await page.click('#bCobrar'); await page.waitForSelector('#cTot');
  ok(!(await vis('#capiPanel')) && await vis('#ventanaIn .capi-mini'), 'capi: en el cobro no se abre solo y tiene su botón chico');
  await page.click('#ventanaIn .capi-mini');
  await foto(page, 'capi-3-cobro');
  ok((await texto(page, '#capiPanel')).includes('Estás cobrando'), 'capi: en el cobro explica el cobro');
  await page.keyboard.press('Escape');
  ok(!(await vis('#capiPanel')) && await vis('#cTot'), 'capi: Escape en el cobro cierra a Capi y el cobro sigue abierto');
  await page.evaluate(() => cerrarVentana());
  // Venta en espera → aviso con "Retomar"
  await page.evaluate(() => { enEspera.push({ id: 'e1', t: Date.now(), nom: '', us: 'Cristobal', items: [] }); });
  await page.click('#hInicio'); await page.waitForSelector('#pInicio:not(.oculto)');
  await page.click('#capiBot');
  ok((await texto(page, '#capiPanel')).includes('1 venta en espera'), 'capi: avisa la venta en espera');
  await page.click('#capiPanel button:has-text("Retomar")'); await page.waitForSelector('#pVenta:not(.oculto)');
  ok(true, 'capi: "Retomar" lleva a la venta');
  await page.evaluate(() => { enEspera.length = 0; });
  // Tocar afuera lo cierra
  await page.click('#hInicio'); await page.click('#capiBot'); await page.click('#iHola');
  ok(!(await vis('#capiPanel')), 'capi: tocar afuera lo cierra');
  // Vendedor: sin avisos de stock ni respaldo
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); });
  await entrar('Ana', '5555');
  if (await vis('#pVenta')) await page.click('#hInicio');
  await page.click('#capiBot'); tx = await texto(page, '#capiPanel');
  ok(!tx.includes('bajo el mínimo') && !tx.includes('respaldo') && tx.includes('Todo en orden'), 'capi: un vendedor no ve avisos de stock ni respaldo');
  ok(!(await vis('#capiBurb')), 'capi: el saludo no se repite (una vez por equipo)');
  await page.click('#capiPanel .x');
  // Silenciar en Menú → Este equipo; queda guardado al recargar; se vuelve a activar ahí mismo
  await page.click('#iMenu'); await page.click('#mCapi');
  ok(!(await vis('#capiBot')) && !(await vis('#capiCab')) && (await texto(page, '#mCapi')).includes('Silenciado'), 'capi: Menú → Capi lo silencia');
  await page.evaluate(() => cerrarVentana());
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)'); await entrar('Ana', '5555');
  if (await vis('#pVenta')) await page.click('#hInicio');
  ok(!(await vis('#capiBot')), 'capi: silenciado sigue así al volver a abrir');
  await page.click('#iMenu'); await page.click('#mCapi'); await page.evaluate(() => cerrarVentana());
  ok(await vis('#capiBot'), 'capi: se vuelve a activar desde el Menú');
  await ctx.close();
  // Celular con letra muy grande y modo oscuro: el panel cabe en la pantalla
  const c2 = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const p2 = await c2.newPage(); p2.on('pageerror', e => errores.push(e.message));
  await conectar(p2, nuevoServidor()); await p2.addInitScript(() => localStorage.setItem('pos.letra.v1', 'muy'));
  await p2.goto(URL_APP); await ingresar(p2);
  await p2.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]');
  await p2.click('#pinOk'); await p2.waitForSelector('#pInicio:not(.oculto)');
  await p2.tap('#capiBot'); await p2.waitForSelector('#capiPanel:not(.oculto)');
  const r = await p2.evaluate(() => { const b = document.getElementById('capiPanel').getBoundingClientRect(); return [b.left, b.right, b.top, innerWidth, document.documentElement.dataset.tema]; });
  ok(r[0] >= 0 && r[1] <= r[3] && r[2] >= 0 && r[4] === 'oscuro', 'capi: en el celular con letra muy grande y oscuro el panel cabe');
  await p2.waitForFunction(() => [...document.querySelectorAll('#capiPanel img')].every(i => i.complete)); await foto(p2, 'capi-cel-oscuro');
  await c2.close();
  ok(errores.length === 0, 'capi: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
}

// Pregúntale a Capi (Caja 1.52): vuelto con billetes y redondeo, lo más vendido, precio y stock (también escaneando), etiquetas, temas de ayuda,
// permisos, y que Enter en la pregunta no confirme el cobro.
// Capi aprende lo que no sabe y da un consejo del día (Caja 1.58, pedido del usuario, 2026-12-26)
async function pruebaCapiAprende(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__capiConAvisos = 1; if (!localStorage.getItem('pos.capi.v1')) localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })); });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  const entrar = async (nom, clave) => { await page.click('#pinUsuarios button:has-text("' + nom + '")'); for (const d of clave) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)'); };
  const salir = async () => page.evaluate(() => { capiCerrar(); capiAvisoCerrar(); usuario = null; localStorage.removeItem(K.usr); mostrarPin(); });
  // un vendedor sin avisos: el consejo del día, en el globo y sin tomar el foco
  await entrar('Ana', '5555');
  await page.waitForSelector('#capiAviso:not(.oculto)', { timeout: 15000 }).catch(() => {});
  let av = await texto(page, '#capiAviso');
  ok(av.includes('Consejo de Capi') && await page.isVisible('#capiAviso button:has-text("No más consejos")'), 'capi consejo: sin avisos, al entrar da un consejo del día (' + av.slice(0, 90) + ')');
  ok(!av.includes('botón rápido') && !av.includes('Promociones'), 'capi consejo: al vendedor no le da consejos de administrador');
  await foto(page, 'capi-13-consejo');
  const primero = await page.evaluate(() => capiEst().cons[0]);
  await salir(); await entrar('Ana', '5555'); await page.waitForTimeout(2500);
  ok(await page.isHidden('#capiAviso'), 'capi consejo: uno solo al día');
  await page.evaluate(() => capiGuardar({ consD: '' })); await salir(); await entrar('Ana', '5555');
  await page.waitForSelector('#capiAviso:not(.oculto)', { timeout: 15000 }).catch(() => {});
  ok((await page.evaluate(() => capiEst().cons)).length === 2 && (await page.evaluate(() => capiEst().cons[1])) !== primero, 'capi consejo: al otro día, otro consejo distinto');
  await page.click('#capiAviso button:has-text("No más consejos")');
  ok(await page.evaluate(() => capiEst().sinCons === 1) && await page.isHidden('#capiAviso'), 'capi consejo: "No más consejos" los apaga');
  await page.evaluate(() => capiGuardar({ consD: '' })); await salir(); await entrar('Ana', '5555'); await page.waitForTimeout(2500);
  ok(await page.isHidden('#capiAviso'), 'capi consejo: apagados no salen al entrar');
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r'); return texto(page, '#capiResp .capi-r'); };
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  let r = await preguntar('dame un consejo');
  ok(r.includes('💡') && await page.isVisible('#capiResp button:has-text("Volver a darme consejos")'), 'capi consejo: "dame un consejo" da uno y ofrece volver a activarlos');
  // lo que no sabe: lo anota
  r = await preguntar('cuando llega el camion del gas');
  ok(r.includes('Todavía no sé') && r.includes('La anoté'), 'capi aprende: lo que no sabe lo anota');
  await preguntar('cuando llega el camion del gas'); await preguntar('se puede pagar con bitcoin'); await preguntar('quien gano el partido');
  const nose = await page.evaluate(() => capiEst().nose);
  ok(nose.length === 3 && nose.find(x => x.q.includes('camion')).n === 2, 'capi aprende: sin repetir, cuenta las veces');
  r = await preguntar('que no sabes');
  ok(r.includes('administrador') && !(await page.isVisible('#capiResp a[data-capi-nose]')), 'capi aprende: el vendedor no ve la lista');
  // el administrador: aviso en el panel, la lista y WhatsApp a soporte
  await salir(); await entrar('Cristobal', '1234');
  ok(await page.evaluate(() => capiAvisos().some(a => a.tx.includes('3 preguntas</b> que no supe'))), 'capi aprende: el administrador ve el aviso de las preguntas sin respuesta');
  await page.evaluate(() => capiAvisoCerrar()); await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  r = await preguntar('¿ke no sabes?');
  const href = await page.getAttribute('#capiResp a[data-capi-nose]', 'href');
  ok(r.includes('no supe responder') && r.includes('bitcoin') && r.includes('2 veces'), 'capi aprende: el administrador ve la lista (' + r.slice(0, 60) + ')');
  ok(href.startsWith('https://wa.me/56932973931?text=') && decodeURIComponent(href).includes('se puede pagar con bitcoin') && decodeURIComponent(href).includes('Caja 1.'), 'capi aprende: "Mandar por WhatsApp" lleva las preguntas a soporte');
  await foto(page, 'capi-14-no-se');
  await page.evaluate(() => { document.querySelector('#capiResp a[data-capi-nose]').removeAttribute('href'); document.querySelector('#capiResp a[data-capi-nose]').click(); });
  ok(await page.evaluate(() => capiNoSeNuevas().length === 0 && !capiAvisos().some(a => a.tx.includes('no supe'))), 'capi aprende: al mandarlas, el aviso se va');
  await page.click('#capiResp button:has-text("Borrar la lista")');
  ok(await page.evaluate(() => (capiEst().nose || []).length === 0), 'capi aprende: "Borrar la lista" la borra');
  ok(errores.length === 0, 'capi aprende: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}

// Capi explica el programa (Caja 1.57, pedido del usuario: "que responda más preguntas del programa y su uso, por ejemplo para qué sirven los botones rápidos")
async function pruebaCapiExplica(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  const entrar = async (nom, clave) => { await page.click('#pinUsuarios button:has-text("' + nom + '")'); for (const d of clave) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)'); };
  await entrar('Cristobal', '1234');
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r'); return texto(page, '#capiResp .capi-r'); };
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  let r = await preguntar('¿para qué sirven los botones rápidos?');
  ok(r.includes('Botones rápidos') && r.includes('no tiene código de barras') && r.includes('Nuevo botón') && r.includes('Menú ☰'), 'capi explica: para qué sirven los botones rápidos, cómo se usan y dónde están (' + r.slice(0, 70) + ')');
  await foto(page, 'capi-11-explica');
  await page.click('#capiResp button:has-text("Abrir Botones rápidos")');
  await page.waitForFunction(() => document.querySelector('#ventana:not(.oculto)') && document.querySelector('#ventana').textContent.includes('Nuevo botón'));
  ok(await page.isHidden('#capiPanel'), 'capi explica: "Abrir Botones rápidos" abre esa ventana');
  await page.evaluate(() => cerrarVentana());
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  r = await preguntar('para ke sirbe el fiado');
  ok(r.includes('Fiado') && r.includes('pagan después') && await page.isVisible('#capiResp button:has-text("Abrir Fiado")'), 'capi explica: entiende con faltas ("para ke sirbe el fiado")');
  r = await preguntar('donde esta el cierre de caja');
  ok(r.includes('Cierre de caja') && r.includes('Menú ☰') && await page.isVisible('#capiResp button:has-text("Guíame paso a paso")'), 'capi explica: dónde está el cierre, con "Guíame paso a paso"');
  r = await preguntar('que es la venta en espera');
  ok(r.includes('En espera') && r.includes('cliente fue a buscar'), 'capi explica: qué es la venta en espera');
  r = await preguntar('modo oscuro');
  ok(r.includes('Tema') && r.includes('Oscuro'), 'capi explica: solo el nombre ("modo oscuro") también lo explica');
  r = await preguntar('¿Cuánto vendí hoy?');
  ok(!r.includes('Informe de ventas</b>:') && !r.includes('para qué sirve'), 'capi explica: las preguntas de datos siguen respondiendo datos');
  r = await preguntar('que puedes hacer');
  const n = await page.locator('#capiResp [data-capi-q]').count();
  ok(r.includes('Te explico cualquier parte') && n > 25, 'capi explica: "¿qué puedes hacer?" muestra todas las partes del programa (' + n + ')');
  await foto(page, 'capi-12-que-hay');
  await page.click('#capiResp [data-capi-q]:has-text("Promociones")'); await page.waitForFunction(() => document.querySelector('#capiResp .capi-r').textContent.includes('3 por $5.000'));
  ok(await page.evaluate(() => document.activeElement.id) !== 'capiResp' && (await texto(page, '#capiResp .capi-yo')).includes('Promociones'), 'capi explica: al tocar una parte la explica');
  r = await preguntar('para que sirve el boton fantasma');
  ok(r.includes('No sé cuál es esa parte') && await page.locator('#capiResp [data-capi-q]').count() > 25, 'capi explica: si no sabe qué botón es, muestra la lista');
  // un vendedor: le explica, pero lo de administrador no se abre
  await page.evaluate(() => { capiCerrar(); usuario = null; localStorage.removeItem(K.usr); mostrarPin(); });
  await entrar('Ana', '5555');
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  r = await preguntar('para que sirven los botones rapidos');
  ok(r.includes('lo usa un administrador') && !(await page.isVisible('#capiResp button:has-text("Abrir")')), 'capi explica: al vendedor le dice que es de administrador, sin botón para abrir');
  r = await preguntar('que puedes hacer');
  ok(!r.includes('Integración SII') && r.includes('Cierre de caja'), 'capi explica: al vendedor solo le muestra lo suyo');
  ok(errores.length === 0, 'capi explica: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}

// Capi entiende más y avisa al entrar (Caja 1.56): faltas de ortografía, datos del día (ventas, cierre, efectivo, fiado) y el globo "Capi te avisa"
// Capi entiende las fechas: ventas de otros días (pedido del usuario, 2026-12-26)
async function pruebaCapiFechas(browser) {
  const S = nuevoServidor();
  S.ventas.push({ id: 'v1', p: { medio: 'efectivo', items: [] }, res: { total: 4000, t: new Date().toISOString() }, estado: 'ok' });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })); });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  // El calendario de Capi (sábado 26-12-2026)
  const P = await page.evaluate(() => { const h = new Date(2026, 11, 26, 15), f = q => { const r = capiPeriodo(q, h); return r ? r.desde + '|' + r.hasta + '|' + r.txt : null; };
    return { ayer: f('cuanto vendi ayer'), ante: f('y antier'), sem: f('ventas de la semana pasada'), esta: f('como va la semana'), mes: f('como va el mes comparado con el anterior'), pas: f('el mes pasado'),
      dic: f('lo mas vendido en disiembre'), feb: f('ventas de febrero'), sab: f('como nos fue el sabado'), d15: f('el 15 de diciembre'), barra: f('ventas del 20/12'), ult: f('ultimos 7 dias'),
      nada: f('cuanto vendi'), mayor: f('precio mayorista'), ano: f('este año') }; });
  ok(P.ayer === '2026-12-25|2026-12-25|ayer' && P.ante === '2026-12-24|2026-12-24|anteayer', 'capi fechas: ayer y anteayer');
  ok(P.sem === '2026-12-14|2026-12-20|la semana pasada' && P.esta === '2026-12-21|2026-12-26|esta semana', 'capi fechas: la semana pasada (lunes a domingo) y esta semana');
  ok(P.mes === '2026-12-01|2026-12-26|este mes' && P.pas === '2026-11-01|2026-11-30|noviembre' && P.dic === '2026-12-01|2026-12-26|diciembre' && P.feb === '2026-02-01|2026-02-28|febrero', 'capi fechas: este mes, el mes pasado y un mes por su nombre (con faltas)');
  ok(P.sab === '2026-12-19|2026-12-19|el sábado 19 de diciembre' && P.d15.startsWith('2026-12-15|2026-12-15') && P.barra.startsWith('2026-12-20|') && P.ult === '2026-12-20|2026-12-26|los últimos 7 días', 'capi fechas: el sábado, el 15 de diciembre, 20/12 y los últimos 7 días');
  ok(P.nada === null && P.mayor === null && P.ano === '2026-01-01|2026-12-26|este año', 'capi fechas: sin fecha no inventa una ("mayorista" no es mayo)');
  const comp = await page.evaluate(() => [capiAnterior(capiPeriodo('este mes', new Date(2026, 11, 26))).txt, capiAnterior(capiPeriodo('ayer', new Date(2026, 11, 26))).txt, capiAnterior(capiPeriodo('noviembre', new Date(2026, 11, 26))).desde]);
  ok(comp[0] === 'noviembre (hasta el 26)' && comp[1] === 'el viernes anterior' && comp[2] === '2026-10-01', 'capi fechas: compara con el mismo tramo de antes (' + comp.join(', ') + ')');
  // Preguntas
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r');
    await page.waitForFunction(() => !document.querySelector('#capiResp .capi-pens'), null, { timeout: 8000 }); return texto(page, '#capiResp .capi-r'); };
  const n0 = (S.informes || []).length;
  let r = await preguntar('¿Cuánto vendí ayer?');
  const inf = (S.informes || [])[n0] || {}, ay = await page.evaluate(() => capiISO(capiMas(new Date(), -1)));
  ok(inf.desde === ay && inf.hasta === ay && !inf.caja && r.includes('Ayer se vendieron') && /\$[\d.]+/.test(r) && r.includes('%') && r.includes('Efectivo'), 'capi fechas: "¿cuánto vendí ayer?" da el total, la comparación y los medios (' + r.slice(0, 110) + ')');
  r = await preguntar('¿Cómo va el mes comparado con el anterior?');
  ok(r.includes('Ventas de este mes') && r.includes('mejor día') && r.includes('Lo más vendido') && r.includes('Producto 1'), 'capi fechas: el mes con el mejor día y lo más vendido');
  await foto(page, 'capi-15-fechas');
  r = await preguntar('lo mas vendido en noviembre');
  ok(r.includes('Lo más vendido de noviembre') && r.includes('Producto 1') && r.includes('u.)'), 'capi fechas: lo más vendido de un mes');
  r = await preguntar('cuanto vendi hoy');
  ok(r.includes('Hoy van') && r.includes('$4.000'), 'capi fechas: hoy sigue como antes');
  r = await preguntar('¿Para qué sirve Ventas del día?');
  ok(r.includes('Cómo se usa') || r.includes('📍'), 'capi fechas: "¿para qué sirve Ventas del día?" sigue explicando el botón');
  // Un vendedor no ve las ventas de otros días
  await page.evaluate(() => { capiCerrar(); usuario = null; mostrarPin(); });
  await page.click('#pinUsuarios button:has-text("Ana")'); for (const d of '5555') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  const n1 = (S.informes || []).length;
  r = await preguntar('cuanto vendimos la semana pasada');
  ok(r.includes('administrador') && (S.informes || []).length === n1, 'capi fechas: al vendedor le dice que eso lo revisa un administrador');
  ok(errores.length === 0, 'capi fechas: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}
async function pruebaPagosProveedores(browser) {
  const S = nuevoServidor(), D = 86400000, hoy = new Date().getDay();
  const iso = d => { const x = new Date(Date.now() + d * D); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
  S.proveedores = [{ id: 'pv1', nom: 'Distribuidora Norte', tel: '', dias: [hoy], nota: '', tope: 150000, u: 1, del: false },
                   { id: 'pv2', nom: 'Lácteos del Sur', tel: '', dias: [(hoy + 2) % 7], nota: '', tope: 0, u: 1, del: false }];
  S.facturas = [{ id: 'f1', prov_id: 'pv1', prov_nom: 'Distribuidora Norte', numero: '4512', monto: 250000, emision: iso(-30), vence: iso(-2), estado: 'pendiente', nota: '', u: 1, del: false },
                { id: 'f2', prov_id: 'pv2', prov_nom: 'Lácteos del Sur', numero: '88', monto: 80000, emision: iso(-3), vence: iso(5), estado: 'pendiente', nota: '', u: 1, del: false },
                { id: 'f9', prov_id: 'pv2', prov_nom: 'Lácteos del Sur', numero: '70', monto: 5000, emision: iso(-3), vence: iso(5), estado: 'pendiente', nota: '', u: 1, del: true }];
  S.cheques = [{ id: 'c1', prov_id: 'pv2', prov_nom: 'Lácteos del Sur', numero: '000777', banco: 'Banco Uno', monto: 60000, emision: iso(-5), cobro: iso(2), estado: 'pendiente', nota: '', u: 1, del: false }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  const entrar = async (nom, pinx) => {
    await page.click('#pinUsuarios button:has-text("' + nom + '")'); for (const d of pinx) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  };
  await entrar('Cristobal', '1234');
  await page.evaluate(() => cargarDatos()).catch(() => {}); await page.evaluate(() => pintarInicio());
  ok(await page.isVisible('#iPagos') && (await texto(page, '#iPagos')).includes('1 factura vencida') && (await texto(page, '#iPagos')).includes('1 cheque en 2 días')
     && await page.$eval('#iPagos', b => b.classList.contains('aviso-i')), 'pagos: el Inicio del admin avisa la factura vencida y el cheque que se cobra pronto');
  ok(await page.isVisible('#iTopes') && (await texto(page, '#iTopes')).includes('Distribuidora Norte') && (await texto(page, '#iTopes')).includes('Déjale hasta $150.000')
     && !(await texto(page, '#iTopes')).includes('Lácteos'), 'pagos: el Inicio dice cuánto dejarle al proveedor que viene hoy (solo los de hoy con tope)');
  await page.click('#iPagos'); await page.waitForSelector('#pgLista');
  ok((await texto(page, '#pgPorPagar')).includes('$330.000') && (await texto(page, '#pgVencidas')).includes('$250.000') && (await texto(page, '#pgCheques')).includes('$60.000')
     && (await texto(page, '#pgSemana')).includes('$390.000'), 'pagos: resumen por pagar, vencidas, cheques y próximos 7 días (sin las quitadas)');
  const filas = await page.$$eval('#pgLista [data-pf]', l => l.map(b => b.dataset.pf + ':' + b.textContent));
  ok(filas.length === 2 && filas[0].startsWith('f1:') && filas[0].includes('Vencida hace 2 días') && filas[1].includes('Vence en 5 días'), 'pagos: facturas por pagar, la que vence primero arriba con su pastilla');
  await foto(page, 'pagos-1-facturas');
  // Pagar con cheque: queda el cheque con su fecha de cobro
  await page.click('[data-pf="f1"]'); await page.waitForSelector('#pfPagar'); await page.click('#pfPagar');
  await page.click('#ppMedio [data-m="cheque"]'); await page.fill('#ppNum', '000801'); await page.fill('#ppBanco', 'Banco Uno'); await page.fill('#ppCobro', iso(10));
  await page.click('#ppOk'); await page.waitForSelector('#pfDeshacer');
  const f1 = S.facturas.find(x => x.id === 'f1'), ch = S.cheques.find(x => x.numero === '000801');
  ok(f1.estado === 'pagada' && f1.pago_medio === 'cheque' && ch && f1.cheque_id === ch.id && ch.monto === 250000 && ch.cobro === iso(10) && ch.prov_id === 'pv1' && f1.u > 1,
     'pagos: marcar pagada con cheque guarda el pago y crea el cheque con su fecha de cobro');
  ok((await texto(page, '#ventanaIn')).includes('Cheque N° 000801'), 'pagos: la factura pagada muestra el cheque');
  // Factura nueva con plazo de 30 días
  await page.click('#pfVolver'); await page.waitForSelector('#pgNuevaF'); await page.click('#pgNuevaF');
  await page.fill('#pgProv', 'lacteos del sur'); await page.fill('#pfNum', '91'); await page.fill('#pfMonto', '45.000'); await page.fill('#pfEmi', iso(0));
  await page.click('#pfPlazo [data-d="30"]');
  ok(await page.inputValue('#pfVence') === iso(30), 'pagos: el plazo de 30 días pone el vencimiento');
  await page.click('#pfOk'); await page.waitForSelector('#pfPagar');
  const fn = S.facturas.find(x => x.numero === '91');
  ok(fn && fn.monto === 45000 && fn.prov_id === 'pv2' && fn.prov_nom === 'Lácteos del Sur' && fn.vence === iso(30) && fn.estado === 'pendiente' && fn.us === 'Cristobal',
     'pagos: factura nueva enlazada a la ficha del proveedor (aunque se escriba distinto)');
  await page.click('#pfVolver'); await page.waitForSelector('#pgLista');
  // Cheques
  await page.click('#pgTab [data-t="cheques"]'); await page.waitForSelector('#pgLista [data-pc]');
  const chs = await page.$$eval('#pgLista [data-pc]', l => l.map(b => b.dataset.pc + ':' + b.textContent));
  ok(chs.length === 2 && chs[0].startsWith('c1:') && chs[0].includes('Se cobra en 2 días'), 'pagos: cheques por cobrar, el más próximo arriba');
  await foto(page, 'pagos-2-cheques');
  await page.click('[data-pc="c1"]'); await page.waitForSelector('#pcCobrado'); await page.click('#pcCobrado'); await page.waitForSelector('#pgLista');
  ok(S.cheques.find(x => x.id === 'c1').estado === 'cobrado' && S.cheques.find(x => x.id === 'c1').cobrado_t === iso(0), 'pagos: un cheque se marca cobrado');
  await page.click('#pgFil [data-f="hist"]');
  ok((await texto(page, '#pgLista')).includes('Cobrado'), 'pagos: los cobrados quedan en su lista');
  // Topes
  await page.click('#pgTab [data-t="topes"]'); await page.waitForSelector('#pgTopes');
  ok(await page.inputValue('[data-pt="pv1"]') === '$150.000' && await page.inputValue('[data-pt="pv2"]') === '', 'pagos: los topes guardados (vacío = sin tope)');
  await page.fill('[data-pt="pv2"]', '60.000'); await page.click('#pgTopOk'); await page.waitForTimeout(300);
  ok(S.proveedores.find(x => x.id === 'pv2').tope === 60000 && S.proveedores.find(x => x.id === 'pv1').u === 1, 'pagos: guarda solo el tope que cambió');
  await page.click('#pgTab [data-t="topes"]'); await foto(page, 'pagos-3-topes');
  // Capi
  const capi = q => page.evaluate(async q => { const r = await capiResponder(q); return r && r.html; }, q);
  const rp = await capi('que facturas tengo por pagar');
  ok(rp && rp.includes('por pagar') && rp.includes('Lácteos del Sur'), 'pagos: Capi responde las facturas por pagar al admin');
  await page.evaluate(() => cerrarVentana());
  // Menú del admin
  await page.click('#iMenu'); ok(await page.isVisible('#mPagos'), 'pagos: Menú → Administración "Pagos a proveedores"');
  // El encargado (vendedora): no ve los pagos, sí cuánto dejarle al proveedor de hoy
  await page.click('#mUsuario'); await entrar('Ana', '5555');
  ok(!(await page.isVisible('#iPagos')) && await page.isVisible('#iTopes'), 'pagos: la vendedora no ve Pagos a proveedores, sí el tope del proveedor de hoy');
  const rv = await capi('que facturas debo');
  ok(rv.includes('administrador') && !rv.includes('45.000') && !rv.includes('Lácteos'), 'pagos: Capi no le muestra las facturas a la vendedora');
  ok((await capi('cuanto le dejo al proveedor')).includes('hasta <b>$150.000</b>'), 'pagos: Capi le dice a la vendedora cuánto dejarle');
  await foto(page, 'pagos-4-inicio-encargado');
  await page.click('#iTopes [data-tp="pv1"]'); await page.waitForSelector('#mvTope:not(.oculto)');
  ok(await page.inputValue('#mvProv') === 'Distribuidora Norte' && (await texto(page, '#mvTope')).includes('hasta $150.000'), 'pagos: "Registrar pago" abre el egreso con el proveedor y su tope');
  await page.fill('#mvMonto', '200.000');
  ok(await page.$eval('#mvTope', e => e.classList.contains('mal')) && (await texto(page, '#mvTope')).includes('Pasa el tope') && !(await page.isDisabled('#mvOk')),
     'pagos: pagar más del tope lo advierte, sin bloquear');
  await foto(page, 'pagos-5-egreso-tope');
  await page.fill('#mvProv', 'Otro proveedor'); await page.dispatchEvent('#mvProv', 'input');
  ok(await page.isHidden('#mvTope'), 'pagos: un proveedor sin tope no muestra nada');
  await page.evaluate(() => cerrarVentana());
  await page.click('#iMenu'); ok(!(await page.isVisible('#mPagos')), 'pagos: la vendedora no tiene Pagos a proveedores en el Menú');
  await page.evaluate(() => cerrarVentana());
  ok(errores.length === 0, 'pagos: sin errores en la página ' + errores.join(' | '));
  await ctx.close();
  // Base sin pagos.sql: los proveedores se leen sin tope y la ventana lo explica
  const S2 = nuevoServidor(); S2.sinPagos = true;
  S2.proveedores = [{ id: 'pv1', nom: 'Distribuidora Norte', tel: '', dias: [hoy], nota: '', u: 1, del: false }];
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }), p2 = await ctx2.newPage(), err2 = [];
  p2.on('pageerror', e => err2.push(e.message));
  await conectar(p2, S2); await p2.goto(URL_APP); await ingresar(p2);
  await p2.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]');
  await p2.click('#pinOk'); await p2.waitForSelector('#pInicio:not(.oculto)'); await p2.waitForTimeout(500);
  ok(await p2.evaluate(() => proveedores.length) === 1 && !(await p2.isVisible('#iTopes')), 'pagos: base antigua: los proveedores se leen igual, sin topes');
  await p2.click('#iPagos'); await p2.waitForSelector('.vx-t');
  ok((await texto(p2, '#ventanaIn')).includes('Falta preparar la base de datos'), 'pagos: base antigua: la ventana lo explica');
  ok(err2.length === 0, 'pagos: base antigua sin errores ' + err2.join(' | '));
  await ctx2.close();
}
// Caja 1.63 (pedido del usuario: "hay pedidos que se hacen hoy pero llegan los jueves"): el tope sale el día en que LLEGA el pedido
// Cómo se pagó a un proveedor (Caja 1.64-1.65, pedido del usuario: "en vez de caja chica coloquemos otros y exigir una nota para saber de dónde salió la plata")
// Pago de guías en la Caja (Caja 1.68, pedido del usuario, 2026-12-31: "ventas a terreno… en débito o efectivo… enlazar eso con un número de guía")
async function pruebaPagoGuia(browser) {
  const S = nuevoServidor(), hoy = new Date().toISOString().slice(0, 10);
  S.guiasPago = [
    { id: 'gd1', tipo: 'despacho', numero: 15, fecha: hoy, cli_nom: 'Minimarket Sol', total: 50000, estado: 'activa', pago: null },
    { id: 'gc1', tipo: 'consignacion', numero: 15, fecha: hoy, cli_nom: 'Don Pepe', total: 30000, estado: 'activa', pago: 'pendiente' },
    { id: 'gd2', tipo: 'despacho', numero: 17, fecha: hoy, cli_nom: 'Kiosco', total: 9000, estado: 'anulada', pago: null }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), page = await ctx.newPage(), errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  const entrar = async (nom, pinx) => {
    await page.click('#pinUsuarios button:has-text("' + nom + '")'); for (const d of pinx) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  };
  const cerrada = () => page.waitForSelector('#ventana.oculto', { state: 'attached' });
  const toastTxt = () => page.evaluate(() => document.getElementById('toast').textContent);
  const info = async (txt) => { await page.waitForFunction(t => (document.getElementById('mvGInfo').textContent || '').includes(t), txt, { timeout: 8000 }).catch(() => {}); return texto(page, '#mvGInfo'); };
  await entrar('Ana', '5555');   // un vendedor también puede
  // 1. La opción dentro del Ingreso
  await page.click('#iIngreso'); await page.waitForSelector('#mvMot');
  await page.click('#mvMot [data-v="guia"]');
  ok(await page.isVisible('#mvGuiaZ') && (await texto(page, '#mvTit')) === 'Pago de guía' && await page.evaluate(() => document.activeElement.id === 'mvGNum')
     && await page.isVisible('#mvGTipo [data-gt="despacho"].sel') && await page.isVisible('#mvGMedio [data-gm="caja"].sel'),
     'guía: «Pago de guía» pide el tipo (despacho por defecto), el N° y cómo pagó (efectivo por defecto)');
  const med = await texto(page, '#mvGMedio');
  ok(['Efectivo', 'Débito', 'Crédito', 'Transferencia'].every(x => med.includes(x)), 'guía: medios efectivo, débito, crédito y transferencia');
  await page.fill('#mvMonto', '1000'); await page.click('#mvOk');
  ok((await texto(page, '#mvAv')).includes('número de la guía') && !(S.movsRecibidos || []).length, 'guía: sin número no se registra');
  // 2. Buscar: encuentra el cliente y lo que falta
  await page.fill('#mvMonto', ''); await page.fill('#mvGNum', '15');
  let tx = await info('Minimarket Sol');
  ok(tx.includes('Guía de despacho N° 15') && tx.includes('Minimarket Sol') && tx.includes('$50.000') && tx.includes('Falta'), 'guía: la encuentra con su cliente, total y lo que falta (' + tx + ')');
  ok((await page.inputValue('#mvMonto')) === '$50.000', 'guía: el monto queda con lo que falta');
  await page.click('#mvGTipo [data-gt="consignacion"]');
  tx = await info('Don Pepe');
  ok(tx.includes('Consignación N° 15') && (await page.inputValue('#mvMonto')) === '$30.000', 'guía: el mismo N° en consignación es otra guía (y cambia el monto)');
  await page.click('#mvGTipo [data-gt="despacho"]'); await info('Minimarket Sol');
  // 3. No deja pagar de más
  await page.fill('#mvMonto', '60000');
  await page.waitForFunction(() => /no puedes ingresar más/.test(document.getElementById('mvGInfo').textContent));
  await page.click('#mvOk');
  ok((await texto(page, '#mvAv')).includes('falta $50.000') && !(S.movsRecibidos || []).length, 'guía: no deja ingresar más de lo que falta');
  // 4. Efectivo: $20.000 (la primera parte)
  await page.fill('#mvMonto', '20000'); await page.fill('#mvNota', 'Lo trajo el repartidor');
  await foto(page, 'guia-1-pago');
  await page.click('#mvOk'); await cerrada();
  const m1 = S.movs.find(m => m.motivo === 'guia');
  ok(m1 && m1.tipo === 'ingreso' && m1.medio === 'caja' && m1.monto === 20000 && m1.guia_tipo === 'despacho' && m1.guia_num === 15 && m1.guia_id === 'gd1' && m1.guia_cli === 'Minimarket Sol' && m1.us === 'emp1',
     'guía: se registra enlazada a la guía, en efectivo, con quién lo hizo');
  ok((await toastTxt()).includes('Pago de guía de $20.000 registrado') && (await toastTxt()).includes('Guía de despacho N° 15'), 'guía: el aviso dice la guía');
  ok(await page.evaluate(() => efectivoEnCaja()) === 20000, 'guía: el efectivo entra a la caja');
  // 5. Débito: el resto; "Por cobrar" para elegirla
  await page.click('#iIngreso'); await page.waitForSelector('#mvMot'); await page.click('#mvMot [data-v="guia"]');
  await page.click('#mvGVer'); await page.waitForSelector('#mvGL [data-gi]');
  const lista = await texto(page, '#mvGL');
  ok(lista.includes('Guía de despacho N° 15') && lista.includes('$30.000') && lista.includes('ya pagó $20.000') && lista.includes('Consignación N° 15') && !lista.includes('N° 17'),
     'por cobrar: lista lo que falta (sin la anulada)');
  await foto(page, 'guia-2-por-cobrar');
  await page.click('#mvGL [data-gi]:has-text("Guía de despacho N° 15")');
  tx = await info('ya se ingresaron');
  ok(tx.includes('ya se ingresaron $20.000') && (await page.inputValue('#mvMonto')) === '$30.000' && (await page.inputValue('#mvGNum')) === '15', 'por cobrar: al tocarla queda elegida con lo que falta');
  await page.click('#mvGMedio [data-gm="debito"]');
  ok((await texto(page, '#mvGMedioAv')).includes('no entra efectivo'), 'débito: avisa que no entra efectivo a la caja');
  await page.click('#mvOk'); await cerrada();
  ok(S.movs.some(m => m.motivo === 'guia' && m.medio === 'debito' && m.monto === 30000) && await page.evaluate(() => efectivoEnCaja()) === 20000, 'débito: se registra y no cambia el efectivo');
  // 6. Pagada completa
  await page.click('#iIngreso'); await page.waitForSelector('#mvMot'); await page.click('#mvMot [data-v="guia"]'); await page.fill('#mvGNum', '15');
  tx = await info('pagada completa');
  ok(tx.includes('pagada completa'), 'guía pagada completa: lo dice');
  await page.fill('#mvMonto', '100'); await page.click('#mvOk');
  ok((await texto(page, '#mvAv')).includes('pagada completa'), 'guía pagada completa: no recibe más');
  // 7. Anulada y que no existe
  await page.fill('#mvGNum', '17'); tx = await info('anulada');
  ok(tx.includes('anulada'), 'guía anulada: avisa');
  await page.fill('#mvGNum', '99'); tx = await info('No se encontró');
  await page.click('#mvOk');
  ok(tx.includes('No se encontró') && (await texto(page, '#mvAv')).includes('No se encontró'), 'guía que no existe: no se registra');
  // 8. Consignación con transferencia: queda pagada en Guías
  await page.fill('#mvMonto', ''); await page.click('#mvGTipo [data-gt="consignacion"]'); await page.fill('#mvGNum', '15'); await info('Don Pepe');
  ok((await page.inputValue('#mvMonto')) === '$30.000', 'consignación: con el monto vacío se llena con lo que falta');
  await page.click('#mvGMedio [data-gm="transferencia"]'); await page.click('#mvOk'); await cerrada();
  ok(S.guiasPago[1].pago === 'pagada' && (await toastTxt()).includes('quedó pagada en Guías'), 'consignación: pagada completa queda «Pagada» en Guías y lo avisa');
  // 9. Sin internet: se guarda en la cola y se envía después
  S.caido = true;
  await page.click('#iIngreso'); await page.waitForSelector('#mvMot'); await page.click('#mvMot [data-v="guia"]'); await page.fill('#mvGNum', '40');
  tx = await info('Sin internet');
  await page.fill('#mvMonto', '5000'); await page.click('#mvOk'); await cerrada();
  const enCola = await page.evaluate(() => movCola.map(m => m.p));
  ok(tx.includes('Sin internet') && enCola.length === 1 && enCola[0].guia_num === 40 && enCola[0].sin_red, 'sin internet: el pago de guía queda en la cola');
  S.caido = false; await page.evaluate(() => enviarMovs());
  ok(S.movs.some(m => m.guia_num === 40 && !m.guia_id) && await page.evaluate(() => movCola.length) === 0, 'sin internet: al volver se envía aunque no se pueda enlazar');
  // 10. Cierre: lista aparte, el efectivo cuadra
  await page.evaluate(() => cerrarVentana()).catch(() => {});
  await page.click('#iUsuario'); await page.waitForSelector('#pinUsuarios button'); await entrar('Cristobal', '1234');
  await page.evaluate(() => abrirCierre()); await page.waitForSelector('#kGuias');
  const kg = await texto(page, '#kGuias'), kt = await texto(page, '#kGuiasTot');
  ok(kg.includes('Guía de despacho N° 15') && kg.includes('Minimarket Sol') && kg.includes('Débito') && kg.includes('Consignación N° 15') && kg.includes('Transferencia'),
     'cierre: los pagos de guías salen en su propia lista');
  ok(kt.includes('$85.000') && kt.includes('Efectivo $25.000') && kt.includes('Débito $30.000') && kt.includes('Transferencia $30.000'), 'cierre: total de guías por medio (' + kt + ')');
  ok(!(await page.isVisible('#kFuera')), 'cierre: no salen como pagos a proveedores');
  await page.fill('#kCont', '25000');
  ok((await texto(page, '#kCuadre')).includes('Cuadra'), 'cierre: con el efectivo de las guías ($25.000) cuadra');
  await foto(page, 'guia-3-cierre');
  const F = await page.evaluate(() => cierreFilas({ numero: 9, total: 0, ventas: 0, fondo: 0, efectivo: 0, ingresos: 25000, egresos: 0, esperado: 25000, contado: 25000, diferencia: 0, deja: 0,
    detalle: { guias: 25000, guias_debito: 30000, guias_transf: 30000, guias_l: [{ t: new Date().toISOString(), medio: 'debito', monto: 30000, guia_tipo: 'despacho', guia_num: 15, guia_cli: 'Minimarket Sol' }],
      movs: [{ t: new Date().toISOString(), tipo: 'ingreso', motivo: 'guia', monto: 25000 }] } }).map(f => (f.s || '') + ' ' + (f.a || '') + ' ' + (f.b || '')).join('\n'));
  ok(F.includes('+ Pagos de guías') && F.includes('PAGOS DE GUÍAS') && F.includes('Despacho N° 15 Minimarket Sol (Débito)') && F.includes('Total débito') && !F.includes('+ Ingresos de efectivo') && !F.includes('INGRESOS Y EGRESOS'),
     'comprobante del cierre: los pagos de guías aparte, sin repetirlos como ingresos');
  const R = await page.evaluate(() => resumenCierreTxt({ numero: 9, total: 0, ventas: 0, fondo: 0, efectivo: 0, ingresos: 25000, egresos: 0, esperado: 25000, contado: 25000, diferencia: 0, deja: 0,
    detalle: { guias: 25000, guias_debito: 30000, guias_l: [{}, {}] } }));
  ok(R.includes('Pagos de guías (2): efectivo $25.000 · débito $30.000') && !R.includes('Ingresos de efectivo'), 'resumen por WhatsApp: los pagos de guías por medio');
  // 11. Capi lo conoce
  ok(await page.evaluate(() => { const f = CAPI_FUNCIONES.find(x => x.n === 'Pago de guía'); return !!f && /ventas en terreno/.test(f.k.join(' ')); }), 'Capi: sabe qué es el pago de guía');
  ok(!errores.length, 'pago de guía: sin errores de la página ' + errores.join(' | '));
  await ctx.close();
}

async function pruebaMedioOtros(browser) {
  const S = nuevoServidor();
  S.movs = [{ id: 'i1', caja: 'principal', tipo: 'ingreso', motivo: 'ingreso', medio: 'caja', monto: 20000, nota: 'Sencillo', us: 'adm1', us_nom: 'Cristobal', t: new Date().toISOString(), anulado: false }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), page = await ctx.newPage(), errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => localStorage.setItem('pos.chica.v1', JSON.stringify({ saldo: 1, movs: [], t: 1 })));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  const entrar = async (nom, pinx) => {
    await page.click('#pinUsuarios button:has-text("' + nom + '")'); for (const d of pinx) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  };
  const cambiar = async (nom, pinx) => { await page.evaluate(() => cerrarVentana()).catch(() => {}); await page.click('#iUsuario'); await page.waitForSelector('#pinUsuarios button'); await entrar(nom, pinx); };
  const cerrada = () => page.waitForSelector('#ventana.oculto', { state: 'attached' });
  await entrar('Ana', '5555');
  ok(await page.evaluate(() => localStorage.getItem('pos.chica.v1') === null), 'otros: se borra lo guardado de la caja chica de la Caja 1.64');
  // 1. Las opciones
  await page.click('#iEgreso'); await page.waitForSelector('#mvMedioZ:not(.oculto)');
  const op = await texto(page, '#mvMedio');
  ok(op.includes('Efectivo de la caja') && op.includes('Transferencia') && op.includes('Otros') && !op.includes('Caja chica') && await page.isVisible('#mvMedio [data-md="caja"].sel'),
     'egreso: "¿Cómo se pagó?" con efectivo de la caja (por defecto), transferencia u otros; ya no caja chica');
  ok((await texto(page, '#mvNotaL')).includes('opcional'), 'egreso: con efectivo de la caja la nota es opcional');
  // 2. Otros: la nota es obligatoria
  await page.fill('#mvProv', 'Panadería San José'); await page.click('#mvMedio [data-md="otro"]');
  ok((await texto(page, '#mvNotaL')).includes('obligatorio') && await page.evaluate(() => document.activeElement.id === 'mvNota'), 'otros: la nota pasa a obligatoria y queda lista para escribir');
  await page.fill('#mvMonto', '60000');
  ok(!(await page.isVisible('#mvHay')) && (await texto(page, '#mvMedioAv')).includes('de dónde salió la plata'), 'otros: no muestra el efectivo de la caja y pide decir de dónde salió la plata');
  const n0 = S.movLlamadas || 0; await page.click('#mvOk');
  ok((await texto(page, '#mvAv')).includes('de dónde salió la plata') && (S.movLlamadas || 0) === n0, 'otros: sin nota no se registra');
  await page.fill('#mvNota', '   '); await page.click('#mvOk');
  ok((S.movLlamadas || 0) === n0, 'otros: una nota con solo espacios tampoco');
  await page.fill('#mvNota', 'Lo pagó el dueño de su bolsillo');
  ok(!(await texto(page, '#mvAv')), 'otros: al escribir la nota se va el aviso'); await foto(page, 'otros-1-egreso'); await page.click('#mvOk'); await cerrada();
  const po = S.movs.find(m => m.medio === 'otro');
  ok(po && po.monto === 60000 && po.nota === 'Lo pagó el dueño de su bolsillo' && po.us === 'emp1', 'otros: se registra con su nota aunque sea más que el efectivo de la caja');
  ok((await page.evaluate(() => document.getElementById('toast').textContent)).includes('(otros)'), 'otros: el aviso dice cómo se pagó');
  // 3. Transferencia: la nota sigue opcional
  await page.click('#iEgreso'); await page.waitForSelector('#mvMedioZ:not(.oculto)');
  await page.fill('#mvProv', 'Lácteos del Sur'); await page.click('#mvMedio [data-md="otro"]'); await page.click('#mvMedio [data-md="transferencia"]'); await page.fill('#mvMonto', '80000');
  ok((await texto(page, '#mvMedioAv')).includes('No sale efectivo') && (await texto(page, '#mvNotaL')).includes('opcional'), 'transferencia: explica que no sale efectivo y la nota es opcional');
  await page.click('#mvOk'); await cerrada();
  ok(S.movs.some(m => m.medio === 'transferencia' && m.monto === 80000), 'transferencia: se registra sin nota');
  ok(await page.evaluate(() => efectivoEnCaja()) === 20000, 'caja: los pagos por transferencia u otros no cambian el efectivo ($20.000)');
  ok(await page.evaluate(async () => { movCola.push({ p: { caja: cajaAct().id, tipo: 'egreso', motivo: 'proveedor', medio: 'otro', monto: 1000, nota: 'x' } }); const n = await efectivoEnCaja(); movCola.pop(); return n; }) === 20000,
     'caja: un pago con otros en cola (sin internet) tampoco resta del efectivo');
  // 4. Efectivo de la caja sigue igual
  await page.click('#iEgreso'); await page.waitForSelector('#mvMedioZ:not(.oculto)');
  await page.fill('#mvProv', 'Mayorista Central'); await page.fill('#mvMonto', '21000');
  await page.waitForFunction(() => /No alcanza/.test(document.getElementById('mvHay').textContent));
  ok(true, 'egreso con efectivo de la caja: sigue sin dejar sacar más de lo que hay');
  await page.evaluate(() => cerrarVentana());
  // 5. Cierre: aparte, con la nota, sin cambiar el cuadre
  await cambiar('Cristobal', '1234');
  await page.evaluate(() => abrirCierre()); await page.waitForSelector('#kFuera');
  const kf = await texto(page, '#kFuera');
  ok(kf.includes('Panadería San José') && kf.includes('Otros') && kf.includes('Lo pagó el dueño') && kf.includes('$60.000') && kf.includes('Transferencia'),
     'cierre: los pagos por otros (con su nota) y transferencia salen aparte');
  await page.fill('#kCont', '20000');
  ok((await texto(page, '#kCuadre')).includes('Cuadra'), 'cierre: con $20.000 contados cuadra (sin restar los pagos de afuera)');
  await foto(page, 'otros-2-cierre');
  const F = await page.evaluate(() => { const c = { numero: 7, total: 0, ventas: 0, fondo: 0, efectivo: 0, ingresos: 20000, egresos: 0, esperado: 20000, contado: 20000, diferencia: 0, deja: 20000,
    detalle: { fuera_otro: 60000, fuera_transf: 80000, fuera: [{ t: new Date().toISOString(), motivo: 'proveedor', medio: 'otro', monto: 60000, proveedor: 'Panadería San José', nota: 'Lo pagó el dueño' }] } };
    return { f: cierreFilas(c).map(x => [x.s, x.a, x.b].join(' ')).join('\n'), w: resumenCierreTxt(c) }; });
  ok(F.f.includes('PAGOS SIN EFECTIVO DE LA CAJA') && F.f.includes('Total otros $60.000') && F.f.includes('Otros): Lo pagó el dueño'), 'cierre: el comprobante lista los otros con su nota');
  ok(F.w.includes('otros $60.000') && F.w.includes('transferencia $80.000'), 'cierre: el resumen por WhatsApp también');
  const fv = await page.evaluate(() => cierreFilas({ numero: 1, total: 0, detalle: { fuera_chica: 5000, fuera: [{ t: 1, medio: 'chica', monto: 5000, proveedor: 'X' }] } }).map(x => [x.s, x.a, x.b].join(' ')).join('\n'));
  ok(fv.includes('Caja chica') && fv.includes('Total caja chica $5.000'),
     'cierre: un pago antiguo con caja chica (Caja 1.64) se sigue mostrando');
  await page.evaluate(() => cerrarVentana());
  // 6. Ya no hay pestaña Caja chica
  await page.evaluate(() => abrirPagos('chica')); await page.waitForSelector('#pgTab');
  ok(!(await texto(page, '#pgTab')).includes('Caja chica') && await page.isVisible('#pgTab [data-t="facturas"].sel'), 'pagos: ya no hay pestaña Caja chica (abre Facturas)');
  ok(!(await page.evaluate(async () => (await capiResponder('para que sirve la caja chica')).html)).includes('Cargar'), 'Capi: ya no explica la caja chica');
  ok(!errores.length, 'otros: sin errores en la página ' + errores.join(' | '));
  await ctx.close();
  // 7. Base sin actualizar (sin medio o de la Caja 1.64 sin 'otro'): no ofrece el medio
  for (const k of ['sinMedio', 'sinOtro']) {
    const S2 = nuevoServidor(); S2[k] = true; S2.movs = [{ id: 'i1', caja: 'principal', tipo: 'ingreso', motivo: 'ingreso', monto: 20000, us: 'adm1', us_nom: 'Cristobal', t: new Date().toISOString(), anulado: false }];
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }), p2 = await ctx2.newPage(), err2 = [];
    p2.on('pageerror', e => err2.push(e.message));
    await conectar(p2, S2); await p2.goto(URL_APP); await ingresar(p2);
    await p2.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]'); await p2.click('#pinOk'); await p2.waitForSelector('#pInicio:not(.oculto)');
    await p2.click('#iEgreso'); await p2.waitForFunction(() => /Efectivo en la caja/.test(document.getElementById('mvHay').textContent));
    ok(!(await p2.isVisible('#mvMedio')), 'base sin actualizar (' + k + '): el egreso no ofrece cómo se pagó');
    await p2.fill('#mvProv', 'Distribuidora Norte'); await p2.fill('#mvMonto', '1000'); await p2.click('#mvOk'); await p2.waitForSelector('#ventana.oculto', { state: 'attached' });
    ok(!('medio' in S2.movsRecibidos[0]), 'base sin actualizar (' + k + '): el pago no envía el medio');
    ok(!err2.length, 'base sin actualizar (' + k + '): sin errores ' + err2.join(' | '));
    await ctx2.close();
  }
}
// Reglas de administrador en la base (Caja 1.66): cada cambio directo va con el pase del PIN en el encabezado x-pase
async function pruebaReglasAdmin(browser) {
  const S = nuevoServidor(); S.adminEstricto = true;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), page = await ctx.newPage(), errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  // Un botón rápido nuevo: lo guarda con el pase del administrador
  const r = await page.evaluate(async () => { try { await api('pos_botones?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: [{ id: 'bx', nom: 'Pan', pre: 500, u: Date.now(), del: false }] }); return 'ok'; } catch (e) { return e.message; } });
  const xb = (S.xPases || []).filter(x => x.ruta === '/rest/v1/pos_botones');
  ok(r === 'ok' && xb.length && xb[0].pase && S.pases[xb[0].pase] === 'adm1', 'reglas: el cambio va con el pase del administrador (x-pase) y la base lo acepta');
  const g = (S.xPases || []).length; await page.evaluate(() => api('pos_botones?select=*')); ok((S.xPases || []).length === g, 'reglas: las lecturas no llevan el pase');
  // Un vendedor (si llegara a intentarlo) recibe el aviso de la base
  await page.evaluate(() => cerrarVentana()).catch(() => {}); await page.click('#iUsuario'); await page.waitForSelector('#pinUsuarios button');
  await page.click('#pinUsuarios button:has-text("Ana")'); for (const d of '5555') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  const r2 = await page.evaluate(async () => { try { await api('pos_botones?on_conflict=id', { method: 'POST', body: [{ id: 'by', nom: 'X', pre: 1, u: Date.now(), del: false }] }); return 'ok'; } catch (e) { return e.message; } });
  ok(r2.includes('Solo un administrador'), 'reglas: con el pase de un vendedor la base no deja y la app muestra su aviso');
  ok(!S.botones.some(b => b.id === 'by'), 'reglas: el botón del vendedor no se guardó');
  const pid = S.productos.find(p => !p.del).id, antes = S.productos.find(p => p.id === pid).pre;
  const r3 = await page.evaluate(async id => { try { await guardarProducto(id, { pre: 1 }); return 'ok'; } catch (e) { return e.message; } }, pid);
  ok(r3.includes('Solo un administrador') && S.productos.find(p => p.id === pid).pre === antes, 'reglas: si la base deja el precio como estaba, la Caja avisa (no dice "guardado")');
  const pa = await page.evaluate(() => Object.entries(JSON.parse(localStorage.getItem('pos.pases.v1') || '{}')).map(([k, v]) => [k, v && v.pase || v]));
  const paseAdm = (pa.find(x => x[0] === 'adm1') || [])[1];
  const r4 = await page.evaluate(async ([id, pase]) => { try { await guardarProducto(id, { pre: 777 }, pase); return 'ok'; } catch (e) { return e.message; } }, [pid, paseAdm]);
  ok(paseAdm && r4 === 'ok' && S.productos.find(p => p.id === pid).pre === 777, 'reglas: con el pase del administrador que autorizó, el vendedor fija el precio');
  ok(!errores.length, 'reglas: sin errores en la página ' + errores.join(' | '));
  await ctx.close();
}
async function pruebaDiasLlegada(browser) {
  const hoy = new Date().getDay(), man = (hoy + 1) % 7, otro = (hoy + 3) % 7;
  const S = nuevoServidor();
  S.proveedores = [{ id: 'pv1', nom: 'Distribuidora Norte', tel: '', dias: [hoy], entrega: [man], nota: '', tope: 100000, u: 1, del: false },
                   { id: 'pv2', nom: 'Mayorista Central', tel: '', dias: [otro], entrega: [hoy], nota: '', tope: 50000, u: 1, del: false },
                   { id: 'pv3', nom: 'Panadería San José', tel: '', dias: [hoy], entrega: [], nota: '', tope: 20000, u: 1, del: false }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), page = await ctx.newPage(), errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  const entrar = async (p, nom, pinx) => {
    await p.click('#pinUsuarios button:has-text("' + nom + '")'); for (const d of pinx) await p.click('#pinTeclas button[data-k="' + d + '"]');
    await p.click('#pinOk'); await p.waitForSelector('#pInicio:not(.oculto)');
  };
  await entrar(page, 'Ana', '5555');
  await page.evaluate(() => cargarDatos()).catch(() => {}); await page.evaluate(() => pintarInicio());
  const it = await texto(page, '#iTopes');
  ok(it.includes('Pedidos que llegan hoy') && it.includes('Mayorista Central') && it.includes('$50.000') && !it.includes('Distribuidora Norte'),
     'llegada: el encargado ve el tope del proveedor cuyo pedido llega hoy, no el del que se le pide hoy y llega otro día');
  ok(it.includes('Panadería San José'), 'llegada: sin días de llegada, se usan los días en que se le pide');
  const cp = await page.evaluate(async () => (await capiResponder('cuanto le dejo al proveedor')).html);
  ok(cp.includes('Hoy llega el pedido de') && cp.includes('Mayorista Central') && !cp.includes('Distribuidora Norte'), 'llegada: Capi dice de quién llega el pedido hoy');
  await page.click('#iCambiar').catch(async () => { await page.click('#iMenu'); await page.click('#mUsuario'); });
  await page.waitForSelector('#pinUsuarios'); await entrar(page, 'Cristobal', '1234');
  await page.evaluate(() => abrirProveedores()); await page.waitForSelector('#pvLista');
  const lista = await texto(page, '#pvLista');
  ok(lista.includes('Pide: ' + ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'][hoy]) && lista.includes('Llega: ' + ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'][man]),
     'llegada: la lista de proveedores muestra cuándo se le pide y cuándo llega');
  await page.click('[data-pv="pv3"]'); await page.waitForSelector('#pvLlega');
  ok(await page.locator('#pvLlega .sel').count() === 0 && await page.locator('#pvDias .sel').count() === 1, 'llegada: la ficha tiene los días en que llega el pedido, aparte');
  await page.click('#pvLlega [data-d="' + otro + '"]'); await foto(page, 'pagos-6-dias-llegada'); await page.click('#pvOk'); await page.waitForSelector('#pvLista');
  const p3 = S.proveedores.find(x => x.id === 'pv3');
  ok(JSON.stringify(p3.entrega) === JSON.stringify([otro]) && JSON.stringify(p3.dias) === JSON.stringify([hoy]) && p3.tope === 20000, 'llegada: se guardan los días de llegada sin tocar los de pedido ni el tope');
  await page.evaluate(() => { cerrarVentana(); pintarInicio(); });
  ok(!(await texto(page, '#iTopes')).includes('Panadería'), 'llegada: al marcar que llega otro día, hoy ya no sale su tope');
  await page.evaluate(() => abrirPagos('topes')); await page.waitForSelector('#pgTopes');
  const tp = await texto(page, '#pgTopes');
  ok(tp.includes('Llega: ') && (await page.$eval('[data-pt="pv2"]', i => i.closest('.pg-tope').textContent)).includes('Hoy'), 'llegada: los topes dicen cuándo llega cada pedido');
  ok(errores.length === 0, 'llegada: sin errores ' + errores.join(' | '));
  await ctx.close();
  // Base sin pagos.sql: no hay columna para los días de llegada; la ficha no los pide ni los envía
  const S2 = nuevoServidor(); S2.sinPagos = true;
  S2.proveedores = [{ id: 'pv1', nom: 'Distribuidora Norte', tel: '', dias: [hoy], nota: '', u: 1, del: false }];
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }), p2 = await ctx2.newPage(), err2 = [];
  p2.on('pageerror', e => err2.push(e.message));
  await conectar(p2, S2); await p2.goto(URL_APP); await ingresar(p2); await entrar(p2, 'Cristobal', '1234'); await p2.waitForTimeout(400);
  await p2.evaluate(() => abrirProveedores()); await p2.click('[data-pv="pv1"]'); await p2.waitForSelector('#pvDias');
  ok(!(await p2.$('#pvLlega')), 'llegada: base antigua: la ficha no muestra los días de llegada');
  await p2.fill('#pvNota', 'x'); await p2.click('#pvOk'); await p2.waitForSelector('#pvLista');
  ok(!('entrega' in S2.ultimoProv), 'llegada: base antigua: no se envía esa columna');
  ok(err2.length === 0, 'llegada: base antigua sin errores ' + err2.join(' | '));
  await ctx2.close();
}
async function pruebaRetiroBodega(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Ana', '5555');   // vendedora: el retiro es para cualquier usuario
  await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#hInicio'); await page.waitForSelector('#iRetiro');
  ok(await page.isVisible('#iRetiro'), 'retiro: la vendedora ve "Retiro de bodega" en el Inicio');
  await page.click('#iRetiro');
  await page.waitForSelector('#rtQ');
  await page.fill('#rtQ', '7801234567890'); await page.press('#rtQ', 'Enter');
  await page.fill('#rtQ', '7801234567890'); await page.press('#rtQ', 'Enter');
  ok(await page.inputValue('[data-rc="0"]') === '2', 'retiro: escanear dos veces el mismo código suma 2');
  await page.fill('#rtQ', 'galletas'); await page.click('#rtRes [data-ra="p2"]');
  await page.fill('#rtQ', 'queso'); await page.click('#rtRes [data-ra="p3"]');
  await page.fill('[data-rc="0"]', '1,5'); await page.dispatchEvent('[data-rc="0"]', 'change');   // el queso (va primero) en kilos
  ok(await page.locator('#rtLista .rt-l').count() === 3 && (await page.textContent('#rtLista')).includes('Sin código de barras'), 'retiro: tres productos; avisa el que no tiene código');
  await page.fill('#rtNota', 'Almacén Don Pepe');
  // Lo que se está armando no se pierde al cerrar
  await page.evaluate(() => cerrarVentana()); await page.click('#iRetiro'); await page.waitForSelector('#rtQ');
  ok(await page.locator('#rtLista .rt-l').count() === 3 && await page.inputValue('#rtNota') === 'Almacén Don Pepe', 'retiro: al cerrar y volver sigue lo que estabas armando');
  await page.click('[data-rp="2"]');   // bebida: 2 → 3
  await page.click('#rtOk');
  await page.waitForSelector('.comp-papel .ticket');
  const tk = await page.textContent('.comp-papel .ticket');
  ok(tk.includes('RETIRO DE BODEGA') && tk.includes('N° 0001') && tk.includes('Almacén Don Pepe') && tk.includes('Retiró: Ana'), 'retiro: comprobante con N°, nota y quién retiró');
  ok(!/\$/.test(tk), 'retiro: el comprobante no tiene precios');
  ok(tk.includes('× 3') && tk.includes('× 1,5 kg') && await page.locator('.comp-papel .bar img').count() === 2, 'retiro: cantidades y un código de barras por producto con código');
  await page.waitForTimeout(500);
  const st = id => S.productos.find(p => p.id === id).stock;
  ok(st('p1') === 7 && st('p2') === 3 && st('p3') === 0.5, 'retiro: descuenta el stock en la nube (10→7, 4→3, 2→0,5)');
  const mv = S.movs.filter(m => m.mot === 'Retiro de bodega');
  ok(mv.length === 3 && mv.every(m => m.tipo === 'salida' && m.us === 'Ana' && m.nota.includes('Retiro N° 0001') && m.nota.includes('Don Pepe')), 'retiro: una salida por producto con motivo, N° y quién');
  // El código de barras del comprobante se lee con un lector (imagen para compartir y térmica)
  await page.addScriptTag({ path: path.join(RAIZ, 'pos', 'zxing.min.js') });
  const leido = await page.evaluate(() => {
    const r = JSON.parse(localStorage.getItem('pos.retiros.v1')).l[0], lee = cv => { try { return new ZXing.MultiFormatReader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(cv)))).getText(); } catch (e) { return 'ERROR'; } };
    const bars = retFilas(r).filter(f => f.k === 'bar');
    return bars.map(f => lee(filasCanvas([f], 3))).concat(bars.map(f => lee(filasCanvas([f], ANCHO_PUNTOS / 360, true)))).sort();
  });
  ok(leido.join() === '7801234567890,7801234567890,7809876543210,7809876543210', 'retiro: el código de barras del comprobante se lee (' + leido.join(', ') + ')');
  await foto(page, 'retiro-bodega');
  // Sin internet: el comprobante sale igual y el stock se descuenta al volver
  S.sinRedMovs = true;
  await page.click('#rtNuevo'); await page.waitForSelector('#rtQ');
  ok(await page.locator('#rtLista .rt-l').count() === 0, 'retiro: el nuevo retiro parte vacío');
  await page.fill('#rtQ', '7809876543210'); await page.press('#rtQ', 'Enter');
  await page.click('#rtOk'); await page.waitForSelector('#rtPend');
  ok((await page.textContent('.comp-papel .ticket')).includes('N° 0002') && st('p2') === 3, 'retiro sin internet: sale el comprobante N° 0002 y el stock queda por descontar');
  S.sinRedMovs = false;
  await page.evaluate(() => enviarRetiros()); await page.waitForTimeout(300);
  await page.evaluate(() => enviarRetiros()); await page.waitForTimeout(300);   // reenviar no duplica
  ok(st('p2') === 2 && S.movs.filter(m => m.mot === 'Retiro de bodega').length === 4 && await page.evaluate(() => retCola.length === 0), 'retiro: al volver internet se descuenta una sola vez');
  // Volver a ver un retiro anterior
  await page.click('#rtNuevo'); await page.waitForSelector('#rtHist');
  await page.click('#rtHist summary'); await page.click('[data-rh="1"]');
  ok((await page.textContent('.comp-papel .ticket')).includes('N° 0001'), 'retiro: se puede volver a ver e imprimir un retiro anterior');
  ok(errores.length === 0, 'retiro: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // Sin la licencia de Inventario: solo comprobante, no toca el stock
  const S2 = nuevoServidor(); S2.sinInventario = true;
  const c2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const p2 = await c2.newPage();
  await conectar(p2, S2); await p2.goto(URL_APP); await ingresar(p2); await pin(p2, 'Cristobal', '1234');
  await p2.waitForSelector('#pVenta:not(.oculto)');
  await p2.evaluate(() => abrirRetiro()); await p2.waitForSelector('#rtQ');
  ok((await p2.textContent('.v-intro')).includes('solo sale el comprobante'), 'retiro sin Inventario: avisa que solo sale el comprobante');
  await p2.fill('#rtQ', '7801234567890'); await p2.press('#rtQ', 'Enter'); await p2.click('#rtOk');
  await p2.waitForSelector('.comp-papel .ticket'); await p2.waitForTimeout(300);
  ok(!(S2.movs || []).length && await p2.evaluate(() => retCola.length === 0), 'retiro sin Inventario: no manda movimientos de stock');
  await c2.close();
}
async function pruebaCapiVoz(browser) {
  // Voz del navegador simulada: anota lo que dice y sigue "hablando" hasta __vozFin() o cancel()
  const vozSim = () => { window.__dichos = []; let actual = null;
    window.SpeechSynthesisUtterance = function (t) { this.text = t; };
    const voces = [{ name: 'Google español de Estados Unidos', lang: 'es-US', localService: false }, { name: 'Microsoft Sabina', lang: 'es-MX', localService: true }, { name: 'Google español', lang: 'es-ES', localService: false }, { name: 'Samantha', lang: 'en-US' }];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => voces, addEventListener() {}, speak(u) { actual = u; window.__dichos.push({ text: u.text, rate: u.rate, voz: u.voice && u.voice.name, lang: u.lang }); },
      cancel() { if (actual) { const u = actual; actual = null; u.onend && u.onend(); } } } });
    window.__vozFin = () => { if (actual) { const u = actual; actual = null; u.onend(); } }; };
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })); });
  await page.addInitScript(vozSim);
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  // Capi animado: la cara viva reemplaza la imagen del botón (parpadea), con id propios en cada copia
  await page.waitForSelector('#capiBot .capi-cara svg.capi-vivo');
  const ids = await page.evaluate(() => [...document.querySelectorAll('.capi-cara clipPath')].map(c => c.id));
  ok(ids.length >= 2 && new Set(ids).size === ids.length, 'capi voz: Capi animado en el botón, cada copia con sus propios id (' + ids.join(', ') + ')');
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('#capiBot .cv-oa')).animationName === 'cvPa'), 'capi voz: Capi parpadea');
  // Texto para la voz
  const tv = await page.evaluate(() => [capiTextoVoz('<b>Total:</b> $12.500 💵 · N° 15 · ▲ 20 % más<br>Vuelto -$500'), capiTextoVoz('<p>Hola</p><button>Abrir</button><ul><li>Uno</li><li>Dos</li></ul>')]);
  ok(tv[0] === 'Total: 12.500 pesos número 15 20 por ciento más. Vuelto menos 500 pesos', 'capi voz: dice los montos como pesos, sin emojis ni signos (' + tv[0] + ')');
  ok(tv[1] === 'Hola. Uno. Dos.', 'capi voz: sin los botones, cada línea con su pausa (' + tv[1] + ')');
  // Escuchar una respuesta
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  await page.fill('#capiQ', 'vuelto de 7500 con 10000'); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-oir');
  ok(await page.isVisible('#capiResp .capi-r .capi-cara'), 'capi voz: la respuesta con Capi animado');
  ok((await page.evaluate(() => window.__dichos.length)) === 0, 'capi voz: no habla solo (hay que tocar Escuchar)');
  await page.click('#capiResp .capi-oir');
  const d1 = await page.evaluate(() => window.__dichos[0]);
  ok(d1 && d1.text.includes('2.500 pesos') && !/[<$]/.test(d1.text) && d1.voz === 'Microsoft Sabina' && d1.rate === 1 && !/\d[A-Za-z]/.test(d1.text), 'capi voz: "Escuchar" lee la respuesta con la voz en español (' + (d1 && d1.text) + ' · ' + (d1 && d1.voz) + ')');
  ok(await page.evaluate(() => document.querySelector('#capiResp .capi-r .capi-cara').classList.contains('hablando') && document.querySelector('#capiResp .capi-oir').classList.contains('on')), 'capi voz: mientras habla mueve la boca y el botón dice Callar');
  await foto(page, 'capi-16-voz');
  await page.click('#capiResp .capi-oir');
  ok(await page.evaluate(() => !document.querySelector('#capiResp .capi-cara.hablando') && document.querySelector('#capiResp .capi-oir span').textContent === 'Escuchar'), 'capi voz: "Callar" lo detiene');
  await page.click('#capiResp .capi-oir'); await page.evaluate(() => window.__vozFin());
  ok(await page.evaluate(() => !document.querySelector('.capi-cara.hablando')), 'capi voz: al terminar de hablar cierra la boca');
  await page.click('#capiResp .capi-oir'); await page.keyboard.press('Escape');
  ok(await page.evaluate(() => !capiHabla), 'capi voz: cerrar a Capi lo hace callar');
  // Ajustes: Menú → Este equipo → Voz de Capi
  await page.click('#iMenu'); await page.click('#mCapiVoz'); await page.waitForSelector('#cvVel');
  const opc = await page.$$eval('#cvVoz option', o => o.map(x => x.textContent));
  ok(opc.length === 3 && opc[0].includes('Sabina') && !opc.some(x => x.includes('Samantha')), 'capi voz: elige entre las voces en español (' + opc.join(', ') + ')');
  await page.click('#cvVel [data-v="lenta"]'); await page.selectOption('#cvVoz', 'Google español de Estados Unidos'); await page.check('#cvGuia');
  await page.click('#cvProbar');
  const d2 = await page.evaluate(() => window.__dichos[window.__dichos.length - 1]);
  ok(d2.voz === 'Google español de Estados Unidos' && d2.rate === 0.8 && d2.text.includes('12.500 pesos'), 'capi voz: "Probar la voz" con la voz y la velocidad elegidas');
  await foto(page, 'capi-17-ajustes');
  const cfg = await page.evaluate(() => JSON.parse(localStorage.getItem('pos.capi.v1')));
  ok(cfg.voz && cfg.voz.guia === true && cfg.voz.vel === 'lenta' && cfg.voz.voz === 'Google español de Estados Unidos' && cfg.hola === 1, 'capi voz: se guarda en este equipo sin perder lo demás de Capi');
  await page.evaluate(() => cerrarVentana());
  // Guía paso a paso leída en voz alta
  const n = await page.evaluate(() => window.__dichos.length);
  await page.evaluate(() => capiGuiaIniciar('cierre'));
  await page.waitForSelector('#capiGuia:not(.oculto) .capi-gvoz.on');
  const d3 = await page.evaluate(() => window.__dichos.slice(-1)[0]);
  ok((await page.evaluate(() => window.__dichos.length)) === n + 1 && d3.text.startsWith('Cuenta los billetes') && await page.evaluate(() => document.querySelector('#capiGuia .capi-cara').classList.contains('hablando')), 'capi voz: lee el paso de la guía y mueve la boca');
  await page.waitForSelector('#capiFoco:not(.oculto)'); await page.waitForTimeout(300);
  await foto(page, 'capi-18-guia-voz');
  await page.click('#capiGuia [data-cg="sig"]');
  ok((await page.evaluate(() => window.__dichos.slice(-1)[0].text)).includes('cuadra'), 'capi voz: al pasar al paso siguiente lee el nuevo');
  await page.click('#capiGuia [data-cg="voz"]');
  ok(await page.evaluate(() => !capiHabla && !capiVozCfg().guia && !document.querySelector('#capiGuia .capi-gvoz.on')), 'capi voz: el parlante de la guía lo apaga y calla');
  const n2 = await page.evaluate(() => window.__dichos.length);
  await page.click('#capiGuia [data-cg="sig"]');
  ok((await page.evaluate(() => window.__dichos.length)) === n2, 'capi voz: apagado, la guía sigue sin voz');
  await page.click('#capiGuia [data-cg="fin"]');
  ok(errores.length === 0, 'capi voz: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
  // En el APK: complemento TextToSpeech (voz de Android)
  const ctx2 = await browser.newContext({ viewport: { width: 400, height: 820 }, isMobile: true, hasTouch: true });
  const p2 = await ctx2.newPage(); const err2 = [];
  p2.on('pageerror', e => err2.push(e.message));
  await p2.addInitScript(() => { localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })); window.__tts = [];
    window.Capacitor = { isNativePlatform: () => true, Plugins: { TextToSpeech: {
      isLanguageSupported: ({ lang }) => Promise.resolve({ supported: lang === 'es-US' }),
      speak: o => { window.__tts.push(o); return new Promise(r => { window.__ttsFin = r; }); }, stop: () => { window.__ttsStop = (window.__ttsStop || 0) + 1; return Promise.resolve(); } } } }; });
  await conectar(p2, S); await p2.goto(URL_APP); await ingresar(p2);
  await p2.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]');
  await p2.click('#pinOk'); await p2.waitForSelector('#pInicio:not(.oculto)');
  await p2.click('#capiBot'); await p2.waitForSelector('#capiQ');
  await p2.fill('#capiQ', 'vuelto de 7500 con 10000'); await p2.press('#capiQ', 'Enter'); await p2.waitForSelector('#capiResp .capi-oir');
  await p2.click('#capiResp .capi-oir'); await p2.waitForFunction(() => window.__tts.length > 0);
  const t = await p2.evaluate(() => window.__tts[0]);
  ok(t.lang === 'es-US' && t.text.includes('pesos') && t.rate === 1, 'capi voz APK: habla con la voz de Android en el español que tiene el teléfono (' + t.lang + ')');
  await p2.evaluate(() => window.__ttsFin());
  await p2.waitForFunction(() => !document.querySelector('.capi-cara.hablando'));
  await p2.click('#capiResp .capi-oir'); await p2.click('#capiResp .capi-oir');
  ok((await p2.evaluate(() => window.__ttsStop)) >= 1, 'capi voz APK: "Callar" detiene la voz de Android');
  ok(err2.length === 0, 'capi voz APK: sin errores' + (err2.length ? ' (' + err2.join(' | ') + ')' : ''));
  await ctx2.close();
}
async function pruebaCapiEntiende(browser) {
  const S = nuevoServidor(); S.masVendidos = ['p2', 'p1'];
  const venta = (id, medio, total) => ({ id, p: { medio, items: [] }, res: { total, t: new Date(Date.now() - 3600e3).toISOString() }, estado: 'ok' });
  S.ventas.push(venta('v1', 'efectivo', 3000), venta('v2', 'debito', 1990));
  S.cierres.push({ id: 'c9', numero: 7, caja: 'principal', hasta: new Date(Date.now() - 86400e3).toISOString(), total: 9000, diferencia: -500, deja: 20000, us_nom: 'Ana', detalle: {}, rev_t: Date.now() - 80000e3, rev_us_nom: 'Ana', rev_esperado: 20000, rev_contado: 20000 });
  S.fiadoCli = [{ id: 'f1', nom: 'Juan Pérez', tel: '', tope: 0, del: false }, { id: 'f2', nom: 'María Soto', tel: '', tope: 0, del: false }];
  S.fiadoMovs = [{ id: 'm1', cliente: 'f1', tipo: 'cargo', monto: 5000 }, { id: 'm2', cliente: 'f2', tipo: 'cargo', monto: 2000 }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__capiConAvisos = 1; localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })); });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  // Capi te avisa al entrar: lo más importante primero (el cierre que no cuadró), sin tomar el foco
  await page.waitForSelector('#capiAviso:not(.oculto)', { timeout: 15000 }).catch(() => {});
  let av = await texto(page, '#capiAviso');
  ok(av.includes('Capi te avisa') && av.includes('N° 7') && av.includes('faltaron $500'), 'capi avisa: al entrar dice que el último cierre no cuadró (' + av.slice(0, 90) + ')');
  ok(av.includes('aviso') && await page.isVisible('#capiAviso button:has-text("Ver todos")'), 'capi avisa: dice que hay más avisos (ayer, stock…)');
  await foto(page, 'capi-9-aviso');
  await page.click('#capiAviso button:has-text("Ver cierres")'); await page.waitForSelector('#kLista');
  ok(await page.isHidden('#capiAviso'), 'capi avisa: el botón lleva a los cierres y el globo se va');
  await page.evaluate(() => cerrarVentana());
  // Volver a entrar el mismo día: no repite
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); });
  await page.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)'); await page.waitForTimeout(2500);
  ok(await page.isHidden('#capiAviso'), 'capi avisa: el mismo día no repite los avisos');
  ok(await page.evaluate(() => { const e = JSON.parse(localStorage.getItem('pos.capi.v1')); return e.vistos1['cierre:c9'] === 1 && !!e.vistos.ayer; }), 'capi avisa: el cierre que no cuadró se avisa una sola vez; los otros una vez al día');
  // Preguntas mal escritas y con datos del día
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r');
    await page.waitForFunction(() => !document.querySelector('#capiResp .capi-pens'), null, { timeout: 8000 }).catch(() => {}); return texto(page, '#capiResp .capi-r'); };
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  let r = await preguntar('kuanto bale la bevida');
  ok(r.includes('Bebida Cola 1,5 L') && r.includes('$1.990'), 'capi entiende: "kuanto bale la bevida" = precio de la bebida (' + r.slice(0, 70) + ')');
  r = await preguntar('precio galleta agaua');
  ok(r.includes('Galletas Agua') && r.includes('$990'), 'capi entiende: una letra de más en el nombre del producto');
  r = await preguntar('lo mas bendido');
  ok(r.includes('últimos 30 días'), 'capi entiende: "lo mas bendido" = lo más vendido');
  r = await preguntar('como sierro la caja');
  ok(r.includes('Cuenta el efectivo'), 'capi entiende: "sierro" = cierro');
  r = await preguntar('¿cuánto vendí hoy?');
  ok(r.includes('$4.990') && r.includes('2 ventas') && r.includes('Débito'), 'capi datos: cuánto se vendió hoy, por medio de pago (' + r.slice(0, 80) + ')');
  r = await preguntar('cuadró la caja?');
  ok(r.includes('N° 7') && r.includes('Ana') && r.includes('faltaron $500'), 'capi datos: cómo quedó el último cierre');
  r = await preguntar('cuanta plata hay en la caja');
  ok(r.includes('debería haber') && /\$[\d.]+/.test(r), 'capi datos: el efectivo que debería haber en la caja');
  r = await preguntar('quien me debe');
  ok(r.includes('$7.000') && r.indexOf('Juan Pérez') < r.indexOf('María Soto') && r.includes('$5.000'), 'capi datos: quién debe en el fiado, el que más debe primero');
  r = await preguntar('cuanto debe juan peres');
  ok(r.includes('Juan Pérez') && r.includes('$5.000') && !r.includes('María') && await page.isVisible('#capiResp button:has-text("Ver su cuenta")'), 'capi datos: cuánto debe una persona (con faltas en el nombre)');
  await foto(page, 'capi-10-datos');
  // Sin internet: lo dice, sin quedarse pegado
  S.caido = true;
  r = await preguntar('cuanto vendi hoy');
  ok(r.includes('Sin internet'), 'capi datos: sin internet avisa que no puede ver el total');
  S.caido = false;
  ok(errores.length === 0, 'capi entiende: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}

async function pruebaCapiPreguntas(browser) {
  const S = nuevoServidor(); S.masVendidos = ['p2', 'p1'];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.addInitScript(() => localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })));
  await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r'); return texto(page, '#capiResp .capi-r'); };
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  ok(await page.isVisible('#capiPanel .capi-chip:has-text("Lo más vendido")'), 'capi preguntas: caja para preguntar y sugerencias');
  let r = await preguntar('vuelto de 14.440 con 20.000');
  ok(await page.inputValue('#capiQ') === '' && (await texto(page, '#capiResp .capi-yo')).includes('vuelto de 14.440'), 'capi preguntas: al enviar, la caja de la pregunta se vacía y la pregunta queda en la burbuja');
  ok(r.includes('$5.560') && r.includes('1 × $5.000') && r.includes('1 × $500') && r.includes('1 × $50') && r.includes('1 × $10'), 'capi preguntas: vuelto con billetes y monedas (' + r.slice(0, 80) + ')');
  r = await preguntar('cuanto le doy si son 14445 y me paga con 20 mil');
  ok(r.includes('$5.560') && r.includes('redondea a $14.440'), 'capi preguntas: el vuelto en efectivo usa el redondeo (Ley 20.956) y entiende "20 mil"');
  await foto(page, 'capi-5-vuelto');
  r = await preguntar('vuelto 9000 con 5000');
  ok(r.includes('faltan') && r.includes('$4.000'), 'capi preguntas: si no alcanza, dice cuánto falta');
  r = await preguntar('¿Qué es lo más vendido?');
  ok(r.indexOf('Galletas Agua') >= 0 && r.indexOf('Galletas Agua') < r.indexOf('Bebida Cola') && r.includes('últimos 30 días'), 'capi preguntas: lo más vendido, en orden');
  r = await preguntar('¿cuánto cuesta la bebida?');
  ok(r.includes('Bebida Cola 1,5 L') && r.includes('$1.990') && r.includes('stock 10'), 'capi preguntas: precio y stock de un producto');
  r = await preguntar('7809876543210');
  ok(r.includes('Galletas Agua') && r.includes('$990'), 'capi preguntas: escanear un código en la pregunta da ese producto');
  r = await preguntar('¿cómo cierro la caja?');
  ok(r.includes('Cuenta el efectivo') && await page.isVisible('#capiResp button:has-text("Ir al cierre")'), 'capi preguntas: cómo cerrar la caja, con botón');
  r = await preguntar('xyzzy qwerty');
  ok(r.includes('Todavía no sé'), 'capi preguntas: si no entiende, lo dice');
  r = await preguntar('necesito ayuda con las etiquetas');
  ok(r.includes('Etiquetas de precio') && r.includes('tamaño'), 'capi preguntas: explica las etiquetas');
  await page.click('#capiResp button:has-text("Abrir etiquetas")'); await page.waitForSelector('#etFil');
  ok(!(await page.isVisible('#capiPanel')), 'capi preguntas: el botón de la respuesta lleva a las etiquetas');
  await page.evaluate(() => cerrarVentana());
  // Venta: el vuelto toma el total del carro; "Agregar a la venta"; Enter en el cobro no cobra
  await page.click('#iVender'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#capiCab'); r = await preguntar('cuanto cuesta galletas');
  await page.click('#capiResp button:has-text("Agregar a la venta")');
  await page.waitForFunction(() => carro.length === 1 && carro[0].pid === 'p2');
  ok(true, 'capi preguntas: "Agregar a la venta" agrega el producto al carro');
  await page.click('#bCobrar'); await page.waitForSelector('#cTot');
  await page.click('#ventanaIn .capi-mini'); await page.waitForSelector('#capiQ');
  await page.click('#capiPanel .capi-chip:has-text("Calcular el vuelto")'); await page.waitForSelector('#capiResp .capi-r');
  ok((await texto(page, '#capiResp')).includes('$990'), 'capi preguntas: en el cobro el vuelto toma el total a cobrar');
  const ventas0 = await page.evaluate(() => cola.length);
  r = await preguntar('paga con 2000');
  ok(r.includes('$1.010') && await page.isVisible('#cTot') && await page.evaluate(n => cola.length === n, ventas0), 'capi preguntas: Enter en la pregunta no confirma el cobro');
  await page.keyboard.press('Escape'); await page.evaluate(() => cerrarVentana());
  // Vendedor: etiquetas las hace un administrador
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); });
  await page.click('#pinUsuarios button:has-text("Ana")'); for (const d of '5555') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto), #pVenta:not(.oculto)');
  await page.click(await page.isVisible('#capiBot') ? '#capiBot' : '#capiCab'); await page.waitForSelector('#capiQ');
  r = await preguntar('etiquetas');
  ok(r.includes('administrador') && !(await page.isVisible('#capiResp button:has-text("Abrir etiquetas")')), 'capi preguntas: a un vendedor le dice que las etiquetas las hace un administrador');
  await foto(page, 'capi-4-pregunta');
  ok(errores.length === 0, 'capi preguntas: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}

// Guías paso a paso de Capi (Caja 1.53): marca dónde tocar, avanza solo al hacer el paso, salta lo que no aplica, termina con "¡Muy bien!",
// se deja sola si se cierra la pantalla, la tarjeta no tapa lo marcado y un vendedor no ve las guías de administrador.
async function pruebaCapiGuias(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.addInitScript(() => localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })));
  await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  const paso = () => page.evaluate(() => capiG ? capiG.i : -1);
  const esperaPaso = n => page.waitForFunction(n => capiG && capiG.i === n, n, { timeout: 5000 });
  const noTapa = async () => page.evaluate(() => { const a = document.getElementById('capiGuia').getBoundingClientRect(), b = document.getElementById('capiFoco').getBoundingClientRect();
    return !(a.left < b.right - 6 && b.left + 6 < a.right && a.top < b.bottom - 6 && b.top + 6 < a.bottom); });
  // Etiquetas desde una pregunta
  await page.click('#capiBot'); await page.fill('#capiQ', 'necesito ayuda con las etiquetas'); await page.press('#capiQ', 'Enter');
  await page.click('#capiResp button:has-text("Guíame paso a paso")');
  await page.waitForSelector('#etFil'); await page.waitForSelector('#capiFoco:not(.oculto)');
  ok((await texto(page, '#capiGuia')).includes('paso 1 de 4') && await noTapa(), 'capi guía: abre Etiquetas, marca el paso 1 y la tarjeta no lo tapa');
  await foto(page, 'capi-6-guia');
  await page.click('#etFil [data-v="todos"]'); await esperaPaso(1);
  ok(true, 'capi guía: tocar lo marcado pasa al paso 2');
  await page.click('#etLista input[type=checkbox] >> nth=0'); await esperaPaso(2);
  ok(true, 'capi guía: marcar un producto pasa solo al paso 3');
  await page.click('#etTam [data-v]'); await esperaPaso(3);
  await page.click('#capiGuia [data-cg="ant"]'); await esperaPaso(2);
  await page.click('#capiGuia [data-cg="sig"]'); await esperaPaso(3);
  ok(true, 'capi guía: Anterior y Siguiente');
  await page.click('#etOk'); await page.waitForSelector('#capiGuia.fin');
  ok((await texto(page, '#capiGuia')).includes('Muy bien') && await page.evaluate(() => !capiG), 'capi guía: al terminar dice "¡Muy bien!"');
  await page.evaluate(() => { document.getElementById('capiGuia').classList.add('oculto'); cerrarVentana(); });
  // Cerrar la pantalla deja la guía
  await page.evaluate(() => capiGuiaIniciar('producto')); await page.waitForSelector('#gpNuevo');
  await page.evaluate(() => cerrarVentana());
  await page.waitForFunction(() => !capiG, null, { timeout: 12000 });
  ok(await page.isHidden('#capiGuia') && await page.isHidden('#capiFoco'), 'capi guía: si se cierra la pantalla, la guía se deja');
  // Producto nuevo desde el panel de Productos
  await page.evaluate(() => abrirProductos()); await page.waitForSelector('#gpNuevo');
  await page.click('#ventanaIn .capi-mini'); await page.click('#capiPanel .capi-guiame');
  await page.waitForSelector('#gpNuevo'); await esperaPaso(0);
  await page.click('#gpNuevo'); await esperaPaso(1);
  await page.click('#capiGuia [data-cg="sig"]'); await esperaPaso(2);
  await page.fill('#gNom', 'Pan amasado'); await page.click('#gMarca'); await esperaPaso(3);
  await page.fill('#gPre', '1500'); await page.click('#gMarca'); await esperaPaso(4);
  ok(true, 'capi guía: producto nuevo avanza solo al escribir nombre y precio');
  await page.click('#capiGuia [data-cg="sig"]'); await esperaPaso(5);
  await page.click('#gGuardar'); await page.waitForSelector('#capiGuia.fin');
  ok(true, 'capi guía: producto nuevo hasta Guardar');
  await page.evaluate(() => { document.getElementById('capiGuia').classList.add('oculto'); cerrarVentana(); pantalla('pInicio'); });
  // Vender desde el panel del Inicio: con débito se salta "Recibido"
  await page.click('#capiBot'); await page.click('#capiPanel .capi-guiame');
  await page.waitForSelector('#pVenta:not(.oculto)'); await esperaPaso(0);
  await page.focus('#q'); await page.keyboard.type('7801234567890'); await page.keyboard.press('Enter'); await esperaPaso(1);
  ok(await page.evaluate(() => document.activeElement.id) === 'q', 'capi guía: al escanear pasa a "Cobrar" y el buscador sigue con el cursor');
  await page.click('#bCobrar'); await esperaPaso(2);
  await page.click('.cobro-medios [data-m="debito"]'); await esperaPaso(4);
  ok(true, 'capi guía: con débito se salta "cuánto te entrega"');
  const n0 = S.ventas.length;
  await page.click('#cOk'); await page.waitForSelector('#capiGuia.fin');
  await page.waitForFunction(() => !cola.some(v => v.estado !== 'ok'));
  ok(S.ventas.length === n0 + 1, 'capi guía: la venta se cobra de verdad y termina la guía');
  await page.evaluate(() => { document.getElementById('capiGuia').classList.add('oculto'); cerrarVentana(); });
  // Cierre: espera que cargue, avanza al escribir lo contado
  await page.evaluate(() => capiGuiaIniciar('cierre')); await page.waitForSelector('#kCont'); await esperaPaso(0);
  await page.fill('#kCont', '5000'); await page.click('#kNota'); await esperaPaso(1);
  ok((await texto(page, '#capiGuia')).includes('cuadra'), 'capi guía: cierre avanza al escribir el efectivo contado y explica el cuadre');
  await page.click('#capiGuia [data-cg="fin"]');
  ok(await page.evaluate(() => !capiG) && await page.isHidden('#capiFoco'), 'capi guía: la ✕ deja la guía');
  await page.evaluate(() => { document.getElementById('capiGuia').classList.add('oculto'); cerrarVentana(); });
  // Vendedor: sin guías de administrador
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); });
  await page.click('#pinUsuarios button:has-text("Ana")'); for (const d of '5555') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto), #pVenta:not(.oculto)');
  await page.click(await page.isVisible('#capiBot') ? '#capiBot' : '#capiCab');
  await page.fill('#capiQ', 'guíame paso a paso'); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r');
  const g = await texto(page, '#capiResp');
  ok(g.includes('Hacer una venta') && g.includes('Cierre de caja') && !g.includes('Etiquetas') && !g.includes('Agregar un producto'), 'capi guía: un vendedor solo ve las guías que puede usar');
  await ctx.close();
  // Celular: la guía de venta cabe en la pantalla
  const c2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p2 = await c2.newPage(); p2.on('pageerror', e => errores.push(e.message));
  await conectar(p2, nuevoServidor()); await p2.addInitScript(() => localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })));
  await p2.goto(URL_APP); await ingresar(p2);
  await p2.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]');
  await p2.click('#pinOk'); await p2.waitForSelector('#pInicio:not(.oculto)');
  await p2.evaluate(() => capiGuiaIniciar('vender')); await p2.waitForSelector('#capiFoco:not(.oculto)');
  await p2.click('#zProductos .prod >> nth=0'); await p2.waitForFunction(() => capiG && capiG.i === 1);
  await p2.waitForTimeout(400);
  const r = await p2.evaluate(() => { const a = document.getElementById('capiGuia').getBoundingClientRect(), b = document.getElementById('capiFoco').getBoundingClientRect();
    return [a.left >= 0 && a.right <= innerWidth && a.top >= 0 && a.bottom <= innerHeight, !(a.top < b.bottom - 6 && b.top + 6 < a.bottom)]; });
  ok(r[0] && r[1], 'capi guía: en el celular la tarjeta cabe y no tapa "Cobrar"');
  await foto(p2, 'capi-7-guia-cel');
  await c2.close();
  ok(errores.length === 0, 'capi guía: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
}

// Capi ofrece ayuda si alguien se demora (Caja 1.55): solo si está intentando, una vez por ventana, sin tomar el foco; "Guíame" sigue en la misma
// ventana sin perder lo hecho; 3 "No, gracias" lo apagan ahí; nunca en el cobro; en la venta, búsquedas sin resultado solo hacen latir el botón.
async function pruebaCapiLento(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.addInitScript(() => localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })));
  await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  await page.evaluate(() => { capiEscala = 0.0001; });
  const tick = () => page.evaluate(() => capiLentoTick());
  // Sin hacer nada no se ofrece (puede estar atendiendo o se fue)
  await page.evaluate(() => abrirEtiquetas()); await page.waitForSelector('#etFil'); await tick(); await page.waitForTimeout(50); await tick();
  ok(await page.isHidden('#capiSug'), 'capi demora: si no está haciendo nada, no interrumpe');
  // Intentando un rato → "¿Te ayudo?"
  await page.click('#etFil [data-v="todos"]'); await page.click('#etLista input[type=checkbox] >> nth=0'); await page.click('#etFil [data-v="nuevo"]'); await page.click('#etFil [data-v="todos"]');
  await tick();
  ok(await page.isVisible('#capiSug') && (await texto(page, '#capiSug')).includes('Etiquetas de precio'), 'capi demora: después de un rato intentando, ofrece ayuda');
  const foco0 = await page.evaluate(() => document.activeElement && document.activeElement.id);
  await page.click('#capiSug [data-cs="g"]');
  await page.waitForSelector('#capiFoco:not(.oculto)');
  ok(await page.evaluate(() => capiG && capiG.id === 'etiquetas') && await page.isChecked('#etLista input[type=checkbox] >> nth=0'), 'capi demora: "Guíame paso a paso" sigue en la misma ventana sin perder lo marcado');
  ok(await page.evaluate(() => document.activeElement && document.activeElement.id) === foco0, 'capi demora: no le quita el foco a nada');
  await page.evaluate(() => capiGuiaFin(true)); await tick();
  ok(await page.isHidden('#capiSug'), 'capi demora: se ofrece una sola vez por ventana abierta');
  // 3 "No, gracias" → no lo ofrece más en esa pantalla
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => cerrarVentana()); await tick();
    await page.evaluate(() => abrirEtiquetas()); await page.waitForSelector('#etFil'); await tick();
    for (let k = 0; k < 3; k++) await page.click('#etFil [data-v="todos"]');
    await tick(); await page.click('#capiSug [data-cs="no"]');
  }
  await page.evaluate(() => cerrarVentana()); await tick(); await page.evaluate(() => abrirEtiquetas()); await page.waitForSelector('#etFil'); await tick();
  for (let k = 0; k < 3; k++) await page.click('#etFil [data-v="todos"]');
  await tick();
  ok(await page.isHidden('#capiSug'), 'capi demora: después de 3 "No, gracias" no lo ofrece más en esa pantalla');
  await page.evaluate(() => cerrarVentana()); await tick();
  // "Ver ayuda" en el cierre abre el panel de esa pantalla
  await page.evaluate(() => abrirCierre()); await page.waitForSelector('#kCont'); await tick();
  await page.click('#kCont'); await page.keyboard.type('1'); await page.click('#kNota'); await page.click('#kCont'); await tick();
  await page.click('#capiSug [data-cs="a"]');
  ok((await texto(page, '#capiPanel')).includes('Cierre de caja') && await page.inputValue('#kCont') === '1', 'capi demora: "Ver ayuda" abre la ayuda del cierre sin borrar lo escrito');
  await page.keyboard.press('Escape'); await page.evaluate(() => cerrarVentana()); await tick();
  // Cobro: nunca se ofrece
  await page.click('#iVender'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#zProductos .prod >> nth=0'); await page.click('#bCobrar'); await page.waitForSelector('#cTot'); await tick();
  for (let k = 0; k < 4; k++) await page.click('.cobro-medios [data-m="efectivo"]');
  await tick();
  ok(await page.isHidden('#capiSug'), 'capi demora: en el cobro nunca interrumpe');
  await page.evaluate(() => cerrarVentana());
  // Venta: dos búsquedas sin resultado → late el botón, sin abrirse y con el cursor en el buscador
  await page.fill('#q', 'zzqq'); await page.waitForTimeout(1500); await page.fill('#q', 'xxyy'); await page.waitForTimeout(1500);
  ok(await page.evaluate(() => document.getElementById('capiCab').classList.contains('capi-pulso')) && await page.isHidden('#capiPanel') && await page.evaluate(() => document.activeElement.id) === 'q',
    'capi demora: dos búsquedas sin resultado hacen latir a Capi, sin abrirse ni quitar el cursor');
  await page.click('#capiCab');
  ok((await texto(page, '#capiPanel')).includes('¿No encuentras un producto?') && !(await page.evaluate(() => document.getElementById('capiCab').classList.contains('capi-pulso'))), 'capi demora: al tocarlo ayuda a encontrar el producto');
  await page.keyboard.press('Escape');
  // Silenciado: nada
  await page.evaluate(() => { capiSilenciar(true); cerrarVentana(); abrirEtiquetas(); }); await page.waitForSelector('#etFil'); await tick();
  for (let k = 0; k < 3; k++) await page.click('#etFil [data-v="todos"]');
  await page.evaluate(() => { const n = capiEst().nos; n.etiquetas = 0; capiGuardar({ nos: n }); }); await tick();
  ok(await page.isHidden('#capiSug'), 'capi demora: con Capi silenciado no ofrece nada');
  await ctx.close();
  // Celular: la sugerencia va arriba y no tapa los botones de abajo de la ventana
  const c2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p2 = await c2.newPage(); p2.on('pageerror', e => errores.push(e.message));
  await conectar(p2, nuevoServidor()); await p2.addInitScript(() => localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })));
  await p2.goto(URL_APP); await ingresar(p2);
  await p2.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]');
  await p2.click('#pinOk'); await p2.waitForSelector('#pInicio:not(.oculto)');
  await p2.evaluate(() => { capiEscala = 0.0001; abrirEtiquetas(); }); await p2.waitForSelector('#etFil'); await p2.evaluate(() => capiLentoTick());
  for (let k = 0; k < 3; k++) await p2.click('#etFil [data-v="todos"]');
  await p2.evaluate(() => capiLentoTick()); await p2.waitForSelector('#capiSug:not(.oculto)');
  const r = await p2.evaluate(() => { const a = document.getElementById('capiSug').getBoundingClientRect(), b = document.getElementById('etOk').getBoundingClientRect();
    return a.top >= 0 && a.bottom < innerHeight / 2 && !(a.top < b.bottom && b.top < a.bottom); });
  ok(r, 'capi demora: en el celular la sugerencia va arriba y no tapa "Crear PDF"');
  await foto(p2, 'capi-8-sugerencia');
  await c2.close();
  ok(errores.length === 0, 'capi demora: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
}

async function pruebaLetra(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Ana', '5555');
  await page.waitForSelector('#pVenta:not(.oculto)');
  const tam = () => page.evaluate(() => getComputedStyle(document.body).fontSize);
  ok(await tam() === '16px', 'letra: normal por defecto');
  await page.click('#hMenu'); await page.click('#mLetra'); await page.waitForSelector('#lzOp');
  await page.click('#lzOp [data-v="grande"]');
  ok(await tam() === '18px' && await page.evaluate(() => document.documentElement.dataset.letra) === 'grande', 'letra: "Grande" agranda al instante (también para un vendedor)');
  await page.click('#lzOp [data-v="muy"]');
  ok(await tam() === '20px', 'letra: "Muy grande"');
  await foto(page, 'letra-1-ventana');
  await page.click('.ventana .botones button.pri');
  await recargarVenta(page, 'Ana');
  ok(await tam() === '20px', 'letra: queda guardada en el equipo');
  await page.click('#zProductos .prod:has-text("Bebida Cola")');
  let ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(ancho <= 392, 'letra: la venta no desborda con "Muy grande" (' + ancho + ' px)');
  await foto(page, 'letra-2-venta');
  await page.click('#hInicio'); await page.waitForSelector('#pInicio:not(.oculto)');
  ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(ancho <= 392, 'letra: el Inicio no desborda con "Muy grande" (' + ancho + ' px)');
  await foto(page, 'letra-3-inicio');
  ok(!errores.length || console.log(errores), 'letra: sin errores en la página');
  await ctx.close();
}

async function pruebaTodasCajas(browser) {
  const S = nuevoServidor(); S.licenciaPos = true;
  const venta = (id, total, caja, us_nom, medio, numero) => ({ id, p: { medio: medio || 'efectivo', items: [{ nom: 'Pan', pre: total, cant: 1 }], caja, us_nom }, res: { total, numero, t: new Date(Date.now() - 3600e3).toISOString() }, estado: 'ok' });
  S.ventas.push(venta('w1', 1000, undefined, 'Ana', 'efectivo', 1), venta('w2', 2500, 'k3', 'Ana', 'debito', 2), venta('w3', 700, 'k3', 'Cristobal', 'efectivo', 3));
  S.cajas = [{ id: 'k3', nom: 'Caja Bodega', del: false }];
  S.cierres.push({ id: 'c1', numero: 1, caja: 'k3', caja_nom: 'Caja Bodega', hasta: new Date(Date.now() - 86400e3).toISOString(), total: 9000, diferencia: -500, deja: 20000, us_nom: 'Ana', detalle: {} },
                 { id: 'c2', numero: 2, caja: 'principal', caja_nom: 'Caja 1', hasta: new Date(Date.now() - 86400e3).toISOString(), total: 4000, diferencia: 0, deja: 10000, us_nom: 'Cristobal', detalle: {} });
  S.movs = [{ id: 'mv1', caja: 'k3', tipo: 'egreso', motivo: 'proveedor', proveedor: 'Distribuidora Sur', monto: 3000, us_nom: 'Ana', t: Date.now() - 1800e3 }];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page);
  const entrar = async (nombre, clave) => {
    await page.click('#pinUsuarios button:has-text("' + nombre + '")');
    for (const d of clave) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto), #pVenta:not(.oculto), .ventana');
  };
  await entrar('Cristobal', '1234');
  if (await page.$('#rCont')) await revisar(page, 11000);
  await page.waitForSelector('#pInicio:not(.oculto)');
  ok(await page.isVisible('#iTodas') && (await texto(page, '#iTodas')).includes('2 cajas'), 'todas las cajas: el administrador tiene el botón en el Inicio (hay 2 cajas)');
  await page.click('#iTodas'); await page.waitForSelector('#tcLista [data-tc]');
  ok((await page.locator('#tcLista [data-tc]').count()) === 2, 'todas las cajas: lista cada caja');
  ok((await texto(page, '#tcTotal')) === '$4.200', 'todas las cajas: total de los turnos abiertos de todas');
  const bod = await texto(page, '#tcLista [data-tc="k3"]');
  ok(bod.includes('Caja Bodega') && bod.includes('$3.200') && bod.includes('2 ventas') && bod.includes('Ana') && bod.includes('último cierre N° 1'), 'todas las cajas: cada una con ventas, total, vendedores y último cierre');
  ok((await texto(page, '#tcLista [data-tc="principal"]')).includes('Este equipo'), 'todas las cajas: marca la de este equipo');
  const ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(ancho <= 392, 'todas las cajas: cabe en el celular sin desbordar (' + ancho + ' px)');
  await foto(page, 'todas-1-lista');
  await page.click('#tcLista [data-tc="k3"]'); await page.waitForSelector('#tcVentas [data-id]');
  const det = await texto(page, '.ventana');
  ok(det.includes('Caja Bodega') && det.includes('debería haber') && (await texto(page, '#tcEfe')).includes('$17.700'), 'caja: detalle con el efectivo que debería haber (fondo + efectivo − egresos)');
  ok(det.includes('Distribuidora Sur') && !(await page.$('.ventana [data-anmov]')), 'caja: muestra los ingresos y egresos (solo para mirar, sin anular)');
  ok(S.ventasCaja === 'k3' && (await page.locator('#tcVentas [data-id]').count()) === 2, 'caja: comprobantes del turno abierto de esa caja');
  ok(!(await page.$('#kOk')), 'caja: solo se mira, no se cierra otra caja');
  await foto(page, 'todas-2-caja');
  await page.click('#tcVentas [data-id="w2"]'); await page.waitForSelector('#vVolver');
  ok((await texto(page, '#vVolver')) === 'Volver', 'caja: abre el comprobante de una venta');
  await page.click('#vVolver'); await page.waitForSelector('#tcVentas [data-id]');
  ok((await texto(page, '.ventana h2')).includes('Caja Bodega'), 'caja: "Volver" regresa a la caja');
  await page.click('#tcCierres'); await page.waitForSelector('#kLista [data-c]');
  ok(S.filtroCierres === 'k3' && (await texto(page, '#kFiltro .sel')) === 'Caja Bodega' && (await page.locator('#kLista [data-c]').count()) === 1,
     'cierres anteriores: los de esa caja');
  ok((await texto(page, '#kLista')).includes('faltó $500'), 'cierres anteriores: con lo que sobró o faltó');
  await page.click('#kLista [data-c="c1"]'); await page.waitForSelector('#kVolver');
  await page.click('#kVolver'); await page.waitForSelector('#kLista [data-c]');
  ok(S.filtroCierres === 'k3', 'cierres anteriores: al volver del comprobante sigue en la misma caja');
  await page.click('#kFiltro button[data-v="1"]'); await page.waitForSelector('#kLista [data-c]');
  ok(S.filtroCierres === 'principal', 'cierres anteriores: botón de esta caja');
  await page.click('#kFiltro button[data-v="0"]'); await page.waitForSelector('#kLista [data-c]');
  ok(S.filtroCierres === '' && (await page.locator('#kLista [data-c]').count()) === 2, 'cierres anteriores: todas las cajas');
  await page.click('#kFiltro button[data-k="k3"]'); await page.waitForSelector('#kLista [data-c]');
  await page.click('#kNuevo'); await page.waitForSelector('#tcLista');
  ok(true, 'cierres de otra caja: "Volver a las cajas" vuelve al panel');
  // sin internet avisa
  await page.evaluate(() => cerrarVentana()); S.caido = true;
  await page.click('#iTodas'); await page.waitForFunction(() => /internet/.test(document.querySelector('#tcCuerpo').textContent));
  ok(true, 'todas las cajas: sin internet avisa'); S.caido = false;
  await page.evaluate(() => cerrarVentana());
  // Menú (admin) y vendedor sin acceso
  await page.click('#iMenu'); ok(await page.isVisible('#mTodas'), 'todas las cajas: también en el Menú (Administración)');
  await page.evaluate(() => cerrarVentana());
  await page.click('#iUsuario'); await entrar('Ana', '5555');
  if (!(await page.isVisible('#pInicio'))) await page.click('#hInicio');
  ok(!(await page.$('#iTodas')), 'vendedor: no ve "Todas las cajas"');
  ok(errores.length === 0, 'todas las cajas: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Proveedores y pedido por WhatsApp (Caja 1.44)
async function pruebaProveedores(browser) {
  const S = nuevoServidor(), D = 86400000, hoy = new Date().getDay();
  Object.assign(S.productos.find(p => p.id === 'p1'), { prov: 'Distribuidora Norte' });
  Object.assign(S.productos.find(p => p.id === 'p2'), { prov: 'distribuidora  NORTE', min: 5 });   // mismo proveedor escrito distinto
  Object.assign(S.productos.find(p => p.id === 'p3'), { prov: 'Quesos Ltda' });                     // sin ficha de proveedor
  S.proveedores = [{ id: 'pv1', nom: 'Distribuidora Norte', tel: '56911112222', dias: [hoy], nota: 'Antes de las 12', u: 1, del: false },
                   { id: 'pv9', nom: 'Proveedor quitado', tel: '', dias: [], nota: '', u: 1, del: true }];
  S.invInforme = { ahora: Date.now(), dias: 30, productos: [{ pid: 'p1', pri: Date.now() - 60 * D, ult: Date.now() - D, vendido: 60 }, { pid: 'p3', pri: Date.now() - 60 * D, ult: Date.now() - D, vendido: 30 }] };
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await page.evaluate(() => { window.open = () => null; });
  await page.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  ok(await page.isVisible('#iPedido') && (await texto(page, '#iPedido')).includes('Hoy se le pide a Distribuidora Norte'), 'proveedores: el Inicio recuerda a quién se le pide hoy');
  await page.click('#iPedido'); await page.waitForSelector('#pdCuerpo .pd-g');
  const grupos = await page.$$eval('#pdCuerpo .pd-g .pd-cab b', l => l.map(e => e.textContent));
  ok(grupos.join('|') === 'Distribuidora Norte|Quesos Ltda', 'pedido: un grupo por proveedor (el de hoy primero; "distribuidora  NORTE" es el mismo) ' + grupos.join('|'));
  const g0 = await texto(page, '.pd-g[data-g="0"]');
  ok(g0.includes('Hoy se le pide') && g0.includes('+56 9 1111 2222') && g0.includes('Antes de las 12') && g0.includes('se venden 2 al día'), 'pedido: muestra el WhatsApp, la nota y cuánto se vende');
  ok(await page.inputValue('[data-pq="p1"]') === '20' && await page.inputValue('[data-pq="p2"]') === '2' && await page.inputValue('[data-pq="p3"]') === '13',
     'pedido: para 15 días (60 vendidos en 30 días: 2 al día × 15 − 10 = 20), lo que falta para el mínimo (2) y en kilos (13)');
  await page.click('[data-pw="0"]');
  let w = await page.evaluate(() => window.__ultimoWsp || ''), txt = decodeURIComponent(w.split('?text=')[1] || '');
  ok(w.startsWith('https://wa.me/56911112222?text=') && txt.startsWith('Hola, Distribuidora Norte. Le escribo de El Timonel para hacer un pedido:') &&
     txt.includes('• 20 unidades de Bebida Cola 1,5 L (Cola)') && txt.includes('• 2 unidades de Galletas Agua') && txt.includes('2 productos'), 'pedido: "Enviar por WhatsApp" abre el chat del proveedor con el pedido');
  await page.fill('[data-pq="p2"]', '0'); await page.dispatchEvent('[data-pq="p2"]', 'change');
  await page.click('[data-pw="0"]'); txt = decodeURIComponent((await page.evaluate(() => window.__ultimoWsp)).split('?text=')[1]);
  ok(!txt.includes('Galletas') && txt.includes('1 producto.'), 'pedido: con 0 un producto no va en el pedido');
  await page.click('#pdPara [data-d="30"]');
  ok(await page.inputValue('[data-pq="p1"]') === '50', 'pedido: "Para 30 días" recalcula (2 × 30 − 10 = 50)');
  ok(!(await page.isVisible('.pd-g[data-g="1"] [data-pw]')) && await page.isVisible('.pd-g[data-g="1"] [data-pa]'), 'pedido: un proveedor sin ficha ofrece agregar su WhatsApp');
  await foto(page, 'pedido-1');
  await page.click('.pd-g[data-g="1"] [data-pa]'); await page.waitForSelector('#pvNom');
  ok(await page.inputValue('#pvNom') === 'Quesos Ltda', 'proveedores: la ficha nueva trae el nombre de los productos');
  await page.fill('#pvTel', '123'); await page.click('#pvOk');
  ok((await texto(page, '#pvAv')).includes('no parece un número'), 'proveedores: un WhatsApp mal escrito se avisa');
  await page.fill('#pvTel', '9 8765 4321'); await page.click('#pvDias [data-d="1"]'); await page.click('#pvDias [data-d="4"]'); await page.click('#pvOk');
  await page.waitForSelector('#pdCuerpo .pd-g');
  ok(S.ultimoProv && S.ultimoProv.nom === 'Quesos Ltda' && S.ultimoProv.tel === '56987654321' && S.ultimoProv.dias.join() === '1,4' && S.ultimoProv.u > 0,
     'proveedores: se guarda en la nube con el número para WhatsApp (56…) y sus días');
  ok(await page.isVisible('.pd-g [data-pw="1"]') || await page.isVisible('.pd-g [data-pw="0"]'), 'pedido: vuelve al pedido y ya se le puede mandar por WhatsApp');
  // Menú → Proveedores: lista, nombre repetido, cambiar el nombre (los productos lo siguen), quitar
  await page.click('#pdProv'); await page.waitForSelector('#pvLista');
  ok((await page.locator('#pvLista [data-pv]').count()) === 2 && !(await texto(page, '#pvLista')).includes('quitado') && (await texto(page, '#pvLista [data-pv="pv1"]')).includes('2 productos'),
     'proveedores: la lista (sin los quitados) con cuántos productos tiene cada uno');
  await page.click('#pvLista [data-pv="pv1"]'); await page.waitForSelector('#pvNom');
  ok(await page.inputValue('#pvTel') === '+56 9 1111 2222' && await page.locator('#pvDias .sel').count() === 1, 'proveedores: la ficha muestra el WhatsApp y los días');
  await page.fill('#pvNom', 'quesos ltda'); await page.click('#pvOk');
  ok((await texto(page, '#pvAv')).includes('Ya hay un proveedor'), 'proveedores: no se repiten nombres');
  await page.fill('#pvNom', 'Distribuidora Norte SpA'); await page.click('#pvOk'); await page.waitForSelector('#pvLista');
  ok(S.productos.find(p => p.id === 'p1').prov === 'Distribuidora Norte SpA' && S.productos.find(p => p.id === 'p2').prov === 'Distribuidora Norte SpA' && S.productos.find(p => p.id === 'p3').prov === 'Quesos Ltda',
     'proveedores: al cambiar el nombre, sus productos pasan al nombre nuevo');
  await foto(page, 'proveedores-1');
  await page.click('#pvLista [data-pv="pv1"]'); await page.waitForSelector('#pvQuitar'); await page.click('#pvQuitar'); await page.click('#cfSi');
  await page.waitForSelector('#pvLista');
  ok(S.proveedores.find(p => p.id === 'pv1').del === true && (await page.locator('#pvLista [data-pv]').count()) === 1, 'proveedores: quitar = del en la nube');
  // Ficha del producto: campo Proveedor; egreso: el proveedor sale en la lista
  await page.evaluate(() => editarProducto(productos.p.p2)); await page.waitForSelector('#gProv');
  ok(await page.inputValue('#gProv') === 'Distribuidora Norte SpA' && (await page.$$eval('#gProvs option', l => l.map(o => o.value))).includes('Quesos Ltda'), 'producto: campo Proveedor con la lista de proveedores');
  await page.fill('#gProv', 'QUESOS LTDA'); await page.click('#gGuardar'); await page.waitForFunction(() => !document.getElementById('gProv'));
  ok(S.productos.find(p => p.id === 'p2').prov === 'Quesos Ltda', 'producto: el proveedor se guarda con el nombre de su ficha');
  await page.evaluate(() => abrirMov('egreso')); await page.waitForSelector('#mvProvL', { state: 'attached' });
  ok((await page.$$eval('#mvProvL option', l => l.map(o => o.value))).includes('Quesos Ltda'), 'egreso: el pago a proveedor sugiere los proveedores guardados');
  // Base sin la tabla de proveedores: el pedido sigue funcionando
  ok(errores.length === 0, 'proveedores: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  const S2 = nuevoServidor(); S2.sinProveedores = true; S2.productos.find(p => p.id === 'p2').min = 5;
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const p2 = await ctx2.newPage(); const err2 = [];
  p2.on('pageerror', e => err2.push(e.message));
  await conectar(p2, S2); await p2.goto(URL_APP); await ingresar(p2);
  await p2.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]');
  await p2.click('#pinOk'); await p2.waitForSelector('#pInicio:not(.oculto)');
  ok(!(await p2.isVisible('#iPedido')), 'proveedores: sin proveedores no sale el botón del pedido en el Inicio');
  await p2.evaluate(() => abrirPedido()); await p2.waitForSelector('#pdCuerpo .pd-g');
  ok((await texto(p2, '.pd-g')).includes('Galletas Agua') && err2.length === 0, 'proveedores: con una base sin la tabla, el pedido funciona igual');
  await ctx2.close();
}
// Resumen del cierre por WhatsApp (Caja 1.44)
async function pruebaCierreWsp(browser) {
  const S = nuevoServidor();
  const venta = (id, medio, total) => ({ id, p: { medio, items: [], us_nom: 'Cristobal' }, res: { total, t: new Date(Date.now() - 3600e3).toISOString() }, estado: 'ok' });
  S.ventas.push(venta('v1', 'efectivo', 3000), venta('v2', 'debito', 1990));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.evaluate(() => { window.open = () => null; });
  await page.click('#hMenu'); await page.click('#mNegocio'); await page.waitForSelector('#nGuardar');
  ok(!(await page.isVisible('#nCierreWsp')), 'cierre WhatsApp: con una base sin la columna no se muestra el número');
  await page.click('#ventanaIn button:has-text("Cancelar")');
  S.negocio.cierre_wsp = null; await page.evaluate(() => cargarSesion());
  await page.click('#hMenu'); await page.click('#mNegocio'); await page.waitForSelector('#nCierreWsp');
  await page.fill('#nCierreWsp', '1234'); await page.click('#nGuardar');
  ok((await texto(page, '#nAv')).includes('no parece un número') && S.negocio.cierre_wsp === null, 'cierre WhatsApp: un número mal escrito no se guarda');
  await page.fill('#nCierreWsp', '+56 9 1234 5678'); await page.click('#nGuardar'); await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(S.negocio.cierre_wsp === '56912345678', 'cierre WhatsApp: el número del dueño queda en la nube (solo dígitos)');
  await page.click('#hMenu'); await page.click('#mCierre'); await page.waitForSelector('#kFondo');
  await page.fill('#kFondo', '10000'); await page.fill('#kCont', '12500'); await page.fill('#kDeja', '10000'); await page.fill('#kNota', 'Faltó vuelto');
  await page.click('#kOk'); await page.waitForSelector('#kWsp');
  ok(await page.isVisible('#kWsp'), 'cierre WhatsApp: el comprobante del cierre tiene "Enviar resumen por WhatsApp"');
  await page.click('#kWsp');
  const w = await page.evaluate(() => window.__ultimoWsp || ''), t = decodeURIComponent(w.split('?text=')[1] || '');
  ok(w.startsWith('https://wa.me/56912345678?text=') && t.startsWith('*Cierre de caja N° 1* · El Timonel · Caja 1') && t.includes('cerró Cristobal'), 'cierre WhatsApp: abre el chat del dueño con el resumen');
  ok(t.includes('*Total vendido: $4.990* (2 ventas)') && t.includes('• Efectivo: $3.000') && t.includes('• Débito: $1.990') && t.includes('debería haber $13.000, se contaron $12.500') &&
     t.includes('⚠️ Faltan $500') && t.includes('Queda en caja $10.000 · retiro $2.500') && t.includes('Nota: Faltó vuelto') || console.log(t), 'cierre WhatsApp: total, medios de pago, efectivo, si cuadró, retiro y nota');
  // Sin número: se elige el chat
  S.negocio.cierre_wsp = null; await page.evaluate(() => cargarSesion().then(() => enviarCierreWsp(Object.assign({}, window.__c || {}, { numero: 2, total: 0, ventas: 0, esperado: 0, contado: 0, diferencia: 0, deja: 0 }))));
  ok((await page.evaluate(() => window.__ultimoWsp)).startsWith('https://wa.me/?text=') && (await texto(page, '#toast')).includes('Elige el chat'), 'cierre WhatsApp: sin número guardado se elige el chat en WhatsApp');
  ok(errores.length === 0, 'cierre WhatsApp: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}
async function pruebaStock(browser) {
  const S = nuevoServidor();
  S.productos.push({ id: 'p5', cod: '7800000000017', nom: 'Hielo 2 kg', fam: '', uni: 'unidad', pre: 1500, stock: 0, min: 0, del: false, srv: 1004, origen: 'caja' });
  S.productos.find(p => p.id === 'p2').min = 5;   // Galletas: 4 de stock con mínimo 5 → bajo el mínimo
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  const entrar = async (nombre, clave) => {
    await page.click('#pinUsuarios button:has-text("' + nombre + '")');
    for (const d of clave) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto), #pVenta:not(.oculto)');
  };
  const stockDe = id => S.productos.find(p => p.id === id).stock, ultimo = () => S.movs[S.movs.length - 1];
  await entrar('Cristobal', '1234');
  ok(await page.isVisible('#iInv') && (await texto(page, '#iInv')).includes('Stock'), 'stock: con Inventario, el administrador tiene el botón Stock en el Inicio');
  await page.click('#iMenu'); ok(await page.isVisible('#mInv'), 'stock: también en el Menú (Administración)'); await page.click('#mInv');
  await page.waitForSelector('#sbLista');
  ok(await page.locator('#sbLista [data-sb]').count() === 4 && !(await texto(page, '#sbLista')).includes('Producto borrado'), 'stock: lista los productos (sin los borrados)');
  ok((await texto(page, '#sbFil')).includes('Sin stock 1') && (await texto(page, '#sbFil')).includes('Bajo el mínimo 2'), 'stock: filtros con cuántos hay sin stock y bajo el mínimo');
  ok(!(await page.isVisible('#sbPedido')), 'stock: la lista para el pedido solo aparece en "Bajo el mínimo"');
  await page.click('#sbFil [data-f="bajo"]');
  ok((await page.locator('#sbLista [data-sb]').count()) === 2 && (await texto(page, '#sbLista [data-sb] >> nth=0')).includes('Hielo') &&
     (await texto(page, '#sbLista [data-sb="p2"]')).includes('mín. 5'), 'stock: "Bajo el mínimo" (stock ≤ mínimo, como Inventario), del que tiene menos, con su mínimo');
  await foto(page, 'stock-0-bajo');
  await page.click('#sbPedido'); await page.waitForSelector('#pdCuerpo .pd-g');
  ok((await page.locator('#pdCuerpo .pd-g').count()) === 1 && (await texto(page, '#pdCuerpo .pd-g')).includes('Sin proveedor') && (await texto(page, '#pdCuerpo')).includes('solo se pide lo que está bajo el mínimo'),
     'stock: "Hacer el pedido" agrupa por proveedor (sin informe: lo que está bajo el mínimo)');
  await page.click('#pdTodo'); await page.waitForFunction(() => !!window.__ultimoTexto);
  const ped = await page.evaluate(() => window.__ultimoTexto);
  ok(ped.startsWith('Pedido · El Timonel · ') && ped.includes('• 1 unidad de Hielo 2 kg') && ped.includes('• 2 unidades de Galletas Agua') && ped.indexOf('Hielo') < ped.indexOf('Galletas'),
     'stock: "Compartir todo" arma el pedido (lo que falta para pasar el mínimo; en el PC lo copia)');
  ok((await texto(page, '#toast')).includes('Lista copiada'), 'stock: avisa que la lista quedó copiada');
  await page.click('#pdVolver'); await page.waitForSelector('#sbLista');
  await page.click('#sbFil [data-f="todos"]');
  await page.fill('#sbQ', 'galle'); ok((await page.locator('#sbLista [data-sb]').count()) === 1, 'stock: el buscador filtra');
  await foto(page, 'stock-1-lista');
  // Ingresar mercadería
  await page.click('#sbLista [data-sb="p2"]'); await page.waitForSelector('#msCant');
  await page.waitForFunction(() => /Stock: 4$/.test(document.getElementById('msHay').textContent));
  await page.click('#msOk'); ok((await texto(page, '#msAv')).includes('Escribe cuántas unidades llegaron'), 'stock: sin cantidad avisa');
  await page.fill('#msCant', '1,5'); await page.click('#msOk'); ok((await texto(page, '#msAv')).includes('unidades enteras'), 'stock: un producto por unidad no acepta decimales');
  await page.fill('#msCant', '12'); ok((await texto(page, '#msRes')) === 'Quedará en 16', 'stock: muestra en cuánto quedará');
  await page.fill('#msNota', 'factura 55'); await foto(page, 'stock-2-ingreso');
  await page.click('#msOk'); await page.waitForSelector('#sbLista');
  const m1 = ultimo();
  ok(m1 && m1.tipo === 'entrada' && m1.cant === 12 && m1.pid === 'p2' && m1.mot === 'Compra a proveedor' && m1.nota === 'factura 55' && m1.us === 'Cristobal' && m1.t > 0 && !!m1.id,
    'stock: ingresar mercadería = movimiento de entrada (como la app de Inventario)');
  ok(stockDe('p2') === 16 && (await texto(page, '#toast')).includes('＋ 12 Galletas Agua · stock 16'), 'stock: la base suma 4 + 12 = 16 y avisa');
  ok((await texto(page, '#sbLista [data-sb="p2"]')).includes('16'), 'stock: la lista muestra el stock nuevo');
  // Pistola en la lista: abre el producto; conteo con faltante
  await page.fill('#sbQ', ''); await page.focus('#sbQ'); await page.keyboard.type('7801234567890'); await page.keyboard.press('Enter');
  await page.waitForSelector('#msCant');
  ok((await texto(page, '.mv-cab h2')).includes('Bebida Cola'), 'stock: escanear el código en la lista abre ese producto');
  await page.click('#msModo [data-m="conteo"]'); await page.fill('#msReal', '7');
  ok((await texto(page, '#msRes')) === 'Faltan 3 · quedará en 7' && await page.isVisible('#msMotM'), 'stock: el conteo muestra la diferencia y pide el motivo si faltan');
  await page.selectOption('#msMotM', 'Dañado'); await foto(page, 'stock-3-conteo');
  await page.click('#msOk'); await page.waitForSelector('#sbLista');
  let m = ultimo();
  ok(m.tipo === 'merma' && m.cant === 3 && m.mot === 'Dañado' && m.nota === 'Conteo: había 10, se contaron 7' && stockDe('p1') === 7, 'stock: conteo con faltante = merma por la diferencia (10 → 7)');
  // Si se vendió mientras contaban, la diferencia se calcula con el stock de la nube al guardar
  await page.click('#sbLista [data-sb="p1"]'); await page.waitForSelector('#msCant'); await page.click('#msModo [data-m="conteo"]');
  S.productos.find(p => p.id === 'p1').stock = 9; await page.fill('#msReal', '6'); await page.click('#msOk'); await page.waitForSelector('#sbLista');
  m = ultimo(); ok(m.tipo === 'merma' && m.cant === 3 && stockDe('p1') === 6, 'stock: el conteo compara con el stock de la nube justo al guardar (9 → 6)');
  // Conteo con sobrante (kilos) y conteo que cuadra
  await page.click('#sbLista [data-sb="p3"]'); await page.waitForSelector('#msCant');
  ok((await texto(page, '#ventanaIn')).includes('¿Cuántos kilos llegaron?'), 'stock: por kilo pregunta en kilos');
  await page.click('#msModo [data-m="conteo"]'); await page.fill('#msReal', '2,5');
  ok((await texto(page, '#msRes')).startsWith('Sobran 0,5') && !(await page.isVisible('#msMotM')), 'stock: si sobran no pide motivo de pérdida');
  await page.click('#msOk'); await page.waitForSelector('#sbLista');
  m = ultimo(); ok(m.tipo === 'entrada' && m.cant === 0.5 && m.mot === 'Ajuste' && stockDe('p3') === 2.5, 'stock: conteo con sobrante = entrada "Ajuste" (2 → 2,5 kg)');
  const n = S.movs.length;
  await page.click('#sbLista [data-sb="p3"]'); await page.waitForSelector('#msCant'); await page.click('#msModo [data-m="conteo"]');
  await page.fill('#msReal', '2,5'); ok((await texto(page, '#msRes')) === 'Cuadra: no hay diferencia', 'stock: si cuadra lo dice');
  await page.click('#msOk'); await page.waitForSelector('#sbLista');
  ok(S.movs.length === n && (await texto(page, '#toast')).includes('no hay nada que corregir'), 'stock: si cuadra no guarda ningún movimiento');
  // Escanear otro producto con la ventana abierta cambia de producto (no lo toma como cantidad)
  await page.click('#sbLista [data-sb="p1"]'); await page.waitForSelector('#msCant');
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'msCant');
  await page.keyboard.type('7809876543210'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => /Galletas/.test(document.querySelector('.mv-cab h2').textContent));
  ok(S.movs.length === n, 'stock: escanear otro código en la cantidad abre ese producto (no suma 7.809.876.543.210)');
  // Sin internet
  S.caido = true; await page.fill('#msCant', '5'); await page.click('#msOk');
  await page.waitForFunction(() => /internet/.test(document.getElementById('msAv').textContent));
  ok((await texto(page, '#msAv')).includes('Necesitas internet para mover el stock') && S.movs.length === n, 'stock: sin internet avisa y no guarda');
  S.caido = false; await page.evaluate(() => cerrarVentana());
  // Stock por completar: tocar un producto abre el ingreso de mercadería
  await page.evaluate(() => abrirStockPendiente()); await page.waitForSelector('[data-sp="p5"]');
  ok((await texto(page, '.v-intro')).includes('ingresar su mercadería'), 'stock por completar: invita a ingresar la mercadería ahí mismo');
  await page.click('[data-sp="p5"]'); await page.waitForSelector('#msCant');
  await page.fill('#msCant', '20'); await page.click('#msOk'); await page.waitForSelector('#sbLista');
  ok(stockDe('p5') === 20, 'stock por completar: el ingreso suma el stock (0 → 20)');
  await page.evaluate(() => cerrarVentana());
  // Cambiar el mínimo (sin mover stock)
  await page.evaluate(() => abrirInvStock()); await page.click('#sbLista [data-sb="p1"]'); await page.waitForSelector('#msMin');
  const nMov = S.movs.length;
  await page.fill('#msMin', 'abc'); await page.click('#msOk'); ok((await texto(page, '#msAv')).includes('Revisa el mínimo'), 'mínimo: un texto que no es número avisa');
  await page.fill('#msMin', '12'); await page.click('#msOk'); await page.waitForSelector('#sbLista');
  const pm = S.patchesProducto.slice(-1)[0];
  ok(pm.id === 'p1' && pm.cuerpo.min === 12 && !('stock' in pm.cuerpo) && S.movs.length === nMov, 'mínimo: se guarda en el producto (solo el mínimo, sin movimiento de stock)');
  ok((await texto(page, '#toast')).includes('Mínimo de Bebida Cola 1,5 L: 12'), 'mínimo: avisa el mínimo nuevo');
  // Con mínimo y cantidad a la vez: guarda los dos
  await page.click('#sbLista [data-sb="p3"]'); await page.waitForSelector('#msMin');
  await page.fill('#msMin', '1'); await page.fill('#msCant', '0,5'); await page.click('#msOk'); await page.waitForSelector('#sbLista');
  ok(S.patchesProducto.slice(-1)[0].cuerpo.min === 1 && ultimo().cant === 0.5 && ultimo().pid === 'p3', 'mínimo: junto con un ingreso guarda los dos');
  await page.evaluate(() => cerrarVentana()); await page.evaluate(() => pintarInicio());
  ok((await texto(page, '#iInv')).includes('1 producto bajo el mínimo') && await page.evaluate(() => document.getElementById('iInv').classList.contains('aviso-i')),
     'Inicio: el botón Stock avisa "1 producto bajo el mínimo" (Bebida Cola: 6 con mínimo 12)');
  await foto(page, 'stock-4-inicio');
  await page.click('#iInv'); await page.waitForSelector('#sbLista');
  ok((await page.locator('#sbLista [data-sb]').count()) === 1 && await page.evaluate(() => invFiltro === 'bajo'), 'Inicio: tocarlo abre directo los que están bajo el mínimo');
  await page.click('#iMenu').catch(() => {}); await page.evaluate(() => cerrarVentana());
  // Vendedor: no lo ve
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); });
  await entrar('Ana', '5555');
  await page.click('#iMenu'); ok(!(await page.$('#iInv')) && !(await page.$('#mInv')), 'stock: un vendedor no ve el botón Stock');
  await page.evaluate(() => cerrarVentana());
  ok(await page.evaluate(() => { abrirInvStock(); return !document.getElementById('sbLista'); }), 'stock: un vendedor no puede abrirlo');
  ok(errores.length === 0, 'stock: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // Sin licencia de Inventario: oculto
  const S2 = nuevoServidor(); S2.sinInventario = true;
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p2 = await ctx2.newPage();
  await conectar(p2, S2); await p2.goto(URL_APP); await ingresar(p2);
  await p2.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p2.click('#pinTeclas button[data-k="' + d + '"]');
  await p2.click('#pinOk'); await p2.waitForSelector('#pInicio:not(.oculto)');
  await p2.click('#iMenu');
  ok(!(await p2.$('#iInv')) && !(await p2.$('#mInv')) && await p2.isVisible('#mProductos'), 'stock: sin la licencia de Inventario el botón no aparece (ni en el Inicio ni en el Menú)');
  await ctx2.close();
  // Celular con Inventario
  const ctx3 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p3 = await ctx3.newPage();
  await conectar(p3, nuevoServidor()); await p3.goto(URL_APP); await ingresar(p3);
  await p3.click('#pinUsuarios button:has-text("Cristobal")'); for (const d of '1234') await p3.click('#pinTeclas button[data-k="' + d + '"]');
  await p3.click('#pinOk'); await p3.waitForSelector('#pInicio:not(.oculto)');
  await p3.click('#iInv'); await p3.waitForSelector('#sbLista');
  ok(await p3.evaluate(() => document.getElementById('ventanaIn').scrollWidth <= document.getElementById('ventanaIn').clientWidth + 1), 'stock (celular): sin desborde');
  await foto(p3, 'cel-18-stock');
  await p3.click('#sbLista [data-sb="p2"]'); await p3.waitForSelector('#msCant'); await p3.click('#msModo [data-m="conteo"]'); await p3.fill('#msReal', '2');
  ok(await p3.evaluate(() => document.getElementById('ventanaIn').scrollWidth <= document.getElementById('ventanaIn').clientWidth + 1), 'stock (celular): el conteo sin desborde');
  await foto(p3, 'cel-19-stock-conteo');
  await ctx3.close();
}

// ---------- respaldo de datos (planilla Excel) ----------
function leerXlsx(archivo) {
  return JSON.parse(require('child_process').execFileSync('python3', [path.join(__dirname, 'leer_xlsx.py'), archivo]).toString());
}
async function pruebaRespaldo(browser) {
  // Datos de cada tabla (los sirve por partes de 1000 como PostgREST)
  const items = Array.from({ length: 2500 }, (_, i) => ({ negocio_id: 'n1', venta_id: 'v' + Math.floor(i / 2), n: i % 2, nom: 'Producto ' + i, cant: 1, subtotal: 990 }));
  const D = {
    productos: [{ negocio_id: 'n1', id: 'p1', cod: '7801234567890', nom: 'Café <Señor> & "Hijos"', pre: 1990, exento: false, del: false, srv: 1765900000000 },
                { negocio_id: 'n1', id: 'p2', cod: '0012', nom: 'Cigarros', pre: 4500, exento: true, del: false, srv: 1765900000001 }],
    ventas: [{ negocio_id: 'n1', id: 'v0', numero: 1, t: '2026-12-15T13:00:00+00:00', total: 1980, medio: 'efectivo', estado: 'ok', extra: { a: 1 } }],
    venta_items: items, familias: [{ negocio_id: 'n1', nombre: 'Bebidas', u: 1 }],
    negocios: [{ id: 'n1', nombre: 'El Timonel', logo: 'data:image/png;base64,' + 'A'.repeat(50000), zona: 'America/Santiago' }]
  };
  const S = nuevoServidor(), pedidos = [];
  const servir = async (page, opciones) => {
    await page.route(SB + '/rest/v1/**', async route => {
      const url = new URL(route.request().url()); if (!url.searchParams.has('offset')) return route.fallback();
      const tabla = url.pathname.split('/').pop(), desde = +url.searchParams.get('offset'), lim = +url.searchParams.get('limit');
      pedidos.push(tabla + '@' + desde + ' ' + url.searchParams.get('order'));
      if (opciones && opciones.caido) return route.abort('internetdisconnected');
      if (tabla === 'guia_config') return route.fulfill({ status: 403, contentType: 'application/json', body: '{"message":"permission denied"}' });
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify((D[tabla] || []).slice(desde, desde + lim)) });
    });
  };
  const entrar = async (page, nombre, clave) => {
    await page.click('#pinUsuarios button:has-text("' + nombre + '")');
    for (const d of clave) await page.click('#pinTeclas button[data-k="' + d + '"]');
    await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto), #pVenta:not(.oculto)');
  };
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await servir(page); await page.goto(URL_APP); await ingresar(page);
  await entrar(page, 'Cristobal', '1234');
  ok(await page.isVisible('#iRespaldo') && (await texto(page, '#iRespaldo')).includes('Hacer un respaldo'), 'respaldo: sin ninguno hecho, el Inicio (admin) invita a hacer el primero');
  ok(pedidos.length === 0, 'respaldo: la primera vez no se descarga solo (lo pide el administrador)');
  await page.click('#iMenu'); ok(await page.isVisible('#mRespaldo'), 'respaldo: en el Menú (Administración)');
  await page.click('#mRespaldo'); await page.waitForSelector('#rAhora');
  ok((await texto(page, '#rEst')).includes('Todavía no se ha hecho') && await page.inputValue('#rCada') === 'semana', 'respaldo: dice que no hay ninguno y parte "cada semana"');
  await foto(page, 'respaldo-1');
  const [desc] = await Promise.all([page.waitForEvent('download'), page.click('#rAhora')]);
  const archivo = path.join(require('os').tmpdir(), 'respaldo-prueba.xlsx'); await desc.saveAs(archivo);
  const hoy = await page.evaluate(() => hoyISO());
  ok(desc.suggestedFilename() === 'Respaldo-ElTimonel-' + hoy + '.xlsx', 'respaldo: archivo Respaldo-ElTimonel-AAAA-MM-DD.xlsx');
  await page.waitForFunction(() => /Listo/.test(document.getElementById('rAvance').textContent));
  await foto(page, 'respaldo-2');
  ok(pedidos.filter(p => p.startsWith('venta_items@')).join() === 'venta_items@0 venta_id,n,venta_items@1000 venta_id,n,venta_items@2000 venta_id,n',
    'respaldo: lee por partes de 1000 filas con un orden fijo (2.500 filas = 3 partes)');
  let x = null; try { x = leerXlsx(archivo); } catch (e) { console.log(String(e.stderr || e)); }
  ok(!!x, 'respaldo: la planilla se abre con un lector de Excel (openpyxl) y el ZIP está sano');
  if (x) {
    ok(x.hojas[0] === 'Resumen' && ['Productos', 'Ventas', 'Detalle de ventas', 'Usuarios', 'Cierres de caja', 'Ingresos y egresos', 'Clientes', 'Guías', 'Precios de guías', 'Negocio'].every(h => x.hojas.includes(h)),
      'respaldo: una hoja por cada tipo de dato, partiendo por el Resumen');
    ok(!x.hojas.includes('Datos de las guías'), 'respaldo: una tabla sin permiso se salta y no corta el respaldo');
    const res = x.datos.Resumen.map(f => f.join(' | ')).join('\n');
    ok(res.includes('Respaldo de | El Timonel\n') && res.includes('Detalle de ventas | 2500') && res.includes('Hecho por | Cristobal') && res.includes('No incluidas') && res.includes('Datos de las guías') && res.includes('Total de filas | 2508')
       || console.log(res), 'respaldo: el Resumen dice de quién, cuándo, quién lo hizo, filas por hoja y lo que no se incluyó');
    const pr = x.datos.Productos;
    ok(pr[0].join() === 'id,cod,nom,pre,exento,del,srv', 'respaldo: encabezados = columnas (sin negocio_id)');
    ok(pr[1][1] === '7801234567890' && pr[2][1] === '0012' && pr[1][2] === 'Café <Señor> & "Hijos"' && pr[1][3] === 1990 && pr[2][4] === true && pr[1][6] === 1765900000000,
      'respaldo: códigos como texto (con sus ceros), acentos y signos, números y Sí/No exactos');
    ok(x.datos['Detalle de ventas'].length === 2501 && x.datos['Detalle de ventas'][2500][2] === 'Producto 2499', 'respaldo: las 2.500 filas del detalle, sin saltos');
    ok(x.datos.Ventas[1].includes('{"a":1}'), 'respaldo: datos con estructura quedan como texto');
    ok(!x.datos.Negocio[0].includes('logo') && x.datos.Negocio[1].includes('El Timonel'), 'respaldo: el logo (imagen) no va en la planilla');
    const us = x.datos.Usuarios; ok(us.length === 1 + S.usuarios.length && !us[0].some(c => /^(h|pin|pase)$/.test(c)), 'respaldo: usuarios sin PIN ni pases');
    ok(x.negrita.Productos && x.fijo.Productos === 'A2', 'respaldo: encabezado en negrita y fijo al bajar');
    ok(x.comprimido, 'respaldo: la planilla va comprimida');
  }
  // Sin compresión (navegador antiguo): igual se abre
  const b64 = await page.evaluate(async () => { const CS = window.CompressionStream; window.CompressionStream = undefined;
    const b = await libroXLSX([{ nom: 'Prueba: [1]', cols: ['a', 'b'], filas: [{ a: 'ñandú', b: 2 }] }, { nom: 'Prueba: [1]', cols: [], filas: [] }]); window.CompressionStream = CS;
    return aBase64(new Uint8Array(await b.arrayBuffer())); });
  fs.writeFileSync(archivo, Buffer.from(b64, 'base64'));
  try { const y = leerXlsx(archivo); ok(!y.comprimido && y.hojas.join('|') === 'Prueba   1|Prueba   1 2' && y.datos[y.hojas[0]][1].join() === 'ñandú,2', 'respaldo: sin compresión también se abre; nombres de hoja limpios y sin repetir'); }
  catch (e) { ok(false, 'respaldo: sin compresión también se abre (' + String(e.stderr || e).slice(0, 300) + ')'); }
  await page.evaluate(() => cerrarVentana());
  ok(!(await page.isVisible('#iRespaldo')), 'respaldo: hecho el respaldo, el aviso sale del Inicio');
  await page.click('#iMenu'); ok((await texto(page, '#mRespaldo')).includes('Último: hoy'), 'respaldo: el Menú dice "Último: hoy"'); await page.evaluate(() => cerrarVentana());
  // Automático en el PC: a la semana se descarga solo al entrar un administrador
  await page.evaluate(() => { const r = respInfo(); r.t = Date.now() - 8 * 864e5; guardar(K_RESP, r); });
  await page.reload(); pedidos.length = 0;
  const auto = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
  await entrar(page, 'Cristobal', '1234');
  const d2 = await auto;
  ok(!!d2 && d2.suggestedFilename().endsWith('.xlsx'), 'respaldo automático (PC): pasada la semana se descarga solo al entrar el administrador');
  await page.waitForFunction(() => /Respaldo automático guardado/.test(document.getElementById('toast').textContent)).catch(() => {});
  ok((await texto(page, '#toast')).includes('Respaldo automático guardado en Descargas'), 'respaldo automático: avisa dónde quedó');
  await page.waitForFunction(() => !document.getElementById('iRespaldo')).catch(() => {});
  ok(await page.evaluate(() => Date.now() - respInfo().t < 60000) && !(await page.isVisible('#iRespaldo')), 'respaldo automático: queda anotado y no vuelve a pedirse');
  // Vendedor: no lo ve ni lo descarga
  await page.evaluate(() => { const r = respInfo(); r.t = Date.now() - 8 * 864e5; guardar(K_RESP, r); });
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); }); pedidos.length = 0;
  await entrar(page, 'Ana', '5555'); await page.waitForTimeout(300);
  await page.click('#iMenu');
  ok(!(await page.isVisible('#mRespaldo')) && !(await page.$('#iRespaldo')) && pedidos.length === 0, 'respaldo: un vendedor no lo ve y no se descarga con él');
  await page.evaluate(() => cerrarVentana());
  // Sin internet: avisa y no anota
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); });
  await page.evaluate(() => { const r = respInfo(); r.cada = 'nunca'; guardar(K_RESP, r); });
  await entrar(page, 'Cristobal', '1234');
  ok(!(await page.$('#iRespaldo')), 'respaldo: con "Solo cuando lo pida" no hay aviso ni descarga automática');
  await page.unrouteAll({ behavior: 'ignoreErrors' }); await conectar(page, S); await servir(page, { caido: true });
  await page.click('#iMenu'); await page.click('#mRespaldo'); await page.click('#rAhora');
  await page.waitForFunction(() => /internet/.test(document.getElementById('toast').textContent)).catch(() => {});
  ok((await texto(page, '#toast')).includes('Necesitas internet para hacer el respaldo') && await page.isEnabled('#rAhora'), 'respaldo: sin internet avisa y se puede reintentar');
  ok(errores.length === 0, 'respaldo: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // Celular / tablet: no se descarga solo; sale "Respaldo pendiente" en el Inicio
  const ctx3 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true });
  const p3 = await ctx3.newPage(); const err3 = []; p3.on('pageerror', e => err3.push(e.message));
  await conectar(p3, S); await servir(p3); await p3.goto(URL_APP); await ingresar(p3);
  await p3.evaluate(() => guardar(K_RESP, { cada: 'semana', t: Date.now() - 9 * 864e5, filas: 10, hojas: 3 }));
  pedidos.length = 0; await entrar(p3, 'Cristobal', '1234'); await p3.waitForTimeout(400);
  ok(pedidos.length === 0 && (await texto(p3, '#iRespaldo')).includes('Respaldo pendiente') && (await texto(p3, '#iRespaldo')).includes('Último: hace 9 días'),
    'respaldo (celular): no se descarga solo; el Inicio muestra "Respaldo pendiente · Último: hace 9 días"');
  await foto(p3, 'cel-16-respaldo-inicio');
  await p3.click('#iRespaldo'); await p3.waitForSelector('#rAhora');
  ok((await texto(p3, '.ed-sec')).includes('Respaldo pendiente') && (await texto(p3, '#rEst')).includes('hace 9 días'), 'respaldo (celular): explica el aviso del Inicio y cuándo fue el último');
  ok(await p3.evaluate(() => document.getElementById('ventanaIn').scrollWidth <= document.getElementById('ventanaIn').clientWidth + 1), 'respaldo (celular): sin desborde a lo ancho');
  await foto(p3, 'cel-17-respaldo');
  ok(err3.length === 0, 'respaldo (celular): sin errores de JavaScript' + (err3.length ? ': ' + err3.join(' | ') : ''));
  await ctx3.close();
}

async function pruebaInforme(browser) {
  const S = nuevoServidor(); S.cajas = [{ id: 'k2', nom: 'Caja 2', del: false }];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")');
  for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  ok(await page.isVisible('#iInforme'), 'informe: el administrador lo tiene en el Inicio');
  await page.click('#iInforme'); await page.waitForSelector('.inf-kpi');
  const hoy = await page.evaluate(() => hoyISO()), hace6 = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 6); return hoyISO(d); });
  let p = S.informes.slice(-1)[0];
  ok(p.desde === hace6 && p.hasta === hoy && p.us === 'adm1' && !!p.pase && !p.caja, 'informe: parte con los últimos 7 días, con el pase del administrador');
  const kpi = await texto(page, '.inf-kpi');
  ok(/Total vendido\$[\d.]+/.test(kpi) && kpi.includes('▲ 25 %') && kpi.includes('frente a los 7 días anteriores') && kpi.includes('Venta promedio') && kpi.includes('321'),
     'informe: total, comparación con los 7 días anteriores (▲ 25 %), ventas, promedio y unidades');
  ok((await texto(page, '#iCuerpo')).includes('Descuentos $1.500') && (await texto(page, '#iCuerpo')).includes('Anuladas: 1 ($990)'), 'informe: descuentos y anuladas');
  ok(await page.locator('.titulo:has-text("Ventas por día") + .inf-caja .gbar').count() === 5, 'informe: gráfico por día (7 días, 2 sin ventas = 5 barras)');
  ok((await texto(page, '.inf-pico')).includes('18:00 a 19:00'), 'informe: marca la hora con más ventas');
  await page.hover('.titulo:has-text("Ventas por día") + .inf-caja .ghit >> nth=0');
  ok(await page.isVisible('#iTip') && /: \$[\d.]+ · \d+ ventas/.test(await texto(page, '#iTip')), 'informe: al pasar sobre una barra muestra el día, el monto y las ventas');
  ok((await page.locator('.inf-tabla .fila').count()) === 7, 'informe: los números por día también en una lista');
  const cuerpo = await texto(page, '#iCuerpo');
  ok(cuerpo.includes('Efectivo') && cuerpo.includes('60 %') && cuerpo.includes('Cristobal') && cuerpo.includes('Caja 2') && cuerpo.includes('Bebidas'),
     'informe: medios de pago (%), vendedores, cajas y familias');
  ok((await page.locator('.inf-hb .hb:has(.inf-rk)').count()) === 10 && (await texto(page, '#iTodos')).includes('Ver los 14 productos'), 'informe: 10 productos más vendidos y "Ver los 14"');
  await page.click('#iTodos'); ok((await page.locator('.inf-hb .hb:has(.inf-rk)').count()) === 14, 'informe: ver todos los productos');
  await page.click('#iOrden button[data-o="unidades"]');
  ok((await texto(page, '.inf-hb .hb:has(.inf-rk) >> nth=0')).includes('Producto 14') && (await texto(page, '.inf-hb .hb:has(.inf-rk) >> nth=0')).includes('500 u.'),
     'informe: ordenar por unidades');
  await page.evaluate(() => { document.getElementById('ventanaIn').scrollTop = 0; }); await page.mouse.move(5, 5);
  await foto(page, 'informe-pc');
  await page.evaluate(() => document.querySelector('.titulo.inf-tp').scrollIntoView()); await foto(page, 'informe-pc-2');
  // Planilla
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#iCsv')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  ok(dl.suggestedFilename() === 'Informe-ventas-' + hace6 + '-a-' + hoy + '.csv' && csv.startsWith('\ufeff') && csv.includes('Total vendido;') && csv.includes('Producto;Código;Unidades;Total;Ventas') &&
     csv.includes('Vendedor;Ventas;Total;Descuentos') && csv.includes('Efectivo;10;'), 'informe: descarga la planilla (CSV para Excel) con todo el detalle');
  // Hoy: por hora
  await page.click('#iPer button[data-p="hoy"]'); await page.waitForFunction(() => /Ventas por hora/.test(document.getElementById('iCuerpo').textContent));
  p = S.informes.slice(-1)[0];
  ok(p.desde === hoy && p.hasta === hoy && (await texto(page, '#iCuerpo')).includes('Ventas por hora') && !(await texto(page, '#iCuerpo')).includes('Ventas por día')
     && (await texto(page, '.k-cmp')).includes('el día anterior'), 'informe: "Hoy" muestra las ventas por hora y compara con el día anterior');
  await page.click('#iPer button[data-p="mesant"]'); await page.waitForTimeout(150);
  p = S.informes.slice(-1)[0];
  ok(await page.evaluate(([a, b]) => { const h = new Date(), x = new Date(h.getFullYear(), h.getMonth() - 1, 1), y = new Date(h.getFullYear(), h.getMonth(), 0); return a === hoyISO(x) && b === hoyISO(y); }, [p.desde, p.hasta]),
     'informe: "Mes anterior" pide del 1 al último día del mes pasado');
  await page.click('#iPer button[data-p="otro"]');
  ok(await page.isVisible('#iDesde'), 'informe: "Elegir fechas" muestra Desde y Hasta');
  await page.fill('#iDesde', '2026-11-01'); await page.dispatchEvent('#iDesde', 'change');
  await page.fill('#iHasta', '2026-11-30'); await page.dispatchEvent('#iHasta', 'change'); await page.waitForTimeout(150);
  p = S.informes.slice(-1)[0];
  ok(p.desde === '2026-11-01' && p.hasta === '2026-11-30', 'informe: con fechas elegidas');
  await page.selectOption('#iCaja', 'k2'); await page.waitForTimeout(150);
  ok(S.informes.slice(-1)[0].caja === 'k2' && (await texto(page, '#iCuerpo')).includes('No hay ventas en este periodo'), 'informe: filtro por caja (sin ventas: lo dice)');
  S.caido = true; await page.selectOption('#iCaja', ''); await page.waitForTimeout(200);
  ok((await texto(page, '#iCuerpo')).includes('Necesitas internet'), 'informe: sin internet lo avisa');
  S.caido = false;
  await page.evaluate(() => cerrarVentana());
  // Menú → Informe de ventas
  await page.click('#iMenu'); ok(await page.isVisible('#mInforme'), 'informe: también en el Menú (Administración)'); await page.click('#mInforme');
  await page.waitForSelector('.inf-kpi'); await page.evaluate(() => cerrarVentana());
  // Celular
  await page.setViewportSize({ width: 390, height: 844 });
  { await page.click('#iInforme'); await page.waitForSelector('.inf-kpi');
    ok(await page.evaluate(() => document.getElementById('ventanaIn').scrollWidth <= document.getElementById('ventanaIn').clientWidth + 1), 'informe (celular): sin desborde a lo ancho');
    await page.click('#iPer button[data-p="30"]'); await page.waitForTimeout(200);
    await foto(page, 'cel-14-informe');
    await page.evaluate(() => document.querySelector('.titulo.inf-tp').scrollIntoView()); await foto(page, 'cel-15-informe'); await page.evaluate(() => cerrarVentana()); }
  // Vendedor: no lo ve
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); });
  await page.click('#pinUsuarios button:has-text("Ana")');
  for (const d of '5555') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  ok(!(await page.isVisible('#iInforme')), 'informe: un vendedor no lo tiene en el Inicio');
  await page.click('#iMenu'); ok(!(await page.isVisible('#mInforme')), 'informe: ni en el Menú');
  ok(!errores.length, 'informe: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Actualizar dentro de la app (APK con FileTransfer + FileOpener, simulados): baja el APK y abre el instalador de Android
async function pruebaActualizarSola(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => {
    window.__compilacionPrueba = 40; window.__ev = [];
    let oye = null;
    window.__falla = { bajar: 1, abrir: 0 };
    window.Capacitor = { isNativePlatform: () => true, Plugins: {
      Filesystem: { getUri: async o => ({ uri: 'file:///data/user/0/app/cache/' + o.path }), deleteFile: async () => { throw new Error('no existe'); } },
      FileTransfer: {
        addListener: async (n, f) => { oye = f; return { remove: () => { oye = null; window.__ev.push('quitar'); } }; },
        downloadFile: async o => {
          window.__ev.push('bajar ' + o.url + ' > ' + o.path + (o.progress ? ' con avance' : ''));
          if (window.__falla.bajar-- > 0) throw new Error('Network error');
          for (const b of [0, 14e6, 28e6]) { oye && oye({ type: 'download', url: o.url, bytes: b, contentLength: 28e6, lengthComputable: true }); await new Promise(r => setTimeout(r, 60)); }
          return { path: o.path };
        } },
      FileOpener: { openFile: async o => { window.__ev.push('abrir ' + o.path + ' ' + o.mimeType); if (window.__falla.abrir-- > 0) throw new Error('File cannot be opened.'); } }
    } };
  });
  await page.route('https://api.github.com/**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ body: 'Última versión (compilación 41).' }) }));
  await conectar(page, S); await page.goto(URL_APP);
  await page.waitForSelector('#avisoVer:not(.oculto)', { timeout: 10000 });
  ok((await texto(page, '#avOk')) === 'Actualizar ahora' && /se instala encima/.test(await texto(page, '#avTx')), 'actualizar sola: con los complementos el aviso dice "Actualizar ahora" (sin navegador)');
  await page.tap('#avOk');
  await page.waitForFunction(() => /Reintentar/.test(document.getElementById('avOk').textContent));
  ok(/No se pudo descargar/.test(await texto(page, '#avTx')) && await visible(page, '#avNav') && (await page.getAttribute('#avNav', 'href')).endsWith('/descargar/?app=caja'),
     'actualizar sola: sin internet avisa, deja reintentar y ofrece el navegador');
  await page.tap('#avOk');
  await page.waitForFunction(() => /Abrir instalador/.test(document.getElementById('avOk').textContent));
  const ev = await page.evaluate(() => window.__ev);
  ok(ev.includes('bajar https://github.com/cristobalncnc123-cmyk/EL_timonel/releases/download/caja-android/ElTimonel-Caja.apk > file:///data/user/0/app/cache/ElTimonel-Caja.apk con avance'),
     'actualizar sola: baja el APK publicado a la memoria de la app');
  ok(ev.includes('abrir file:///data/user/0/app/cache/ElTimonel-Caja.apk application/vnd.android.package-archive'), 'actualizar sola: abre el instalador de Android con el APK');
  ok(/Toca "Actualizar"/.test(await texto(page, '#avTx')) && !(await page.$('#avNav')) && ev.filter(x => x === 'quitar').length === 2, 'actualizar sola: explica el último paso y deja de escuchar el avance');
  await foto(page, 'version-actualizar-sola');
  await page.evaluate(() => { window.__falla.abrir = 1; window.__ev = []; });
  await page.tap('#avOk');
  await page.waitForFunction(() => /Reintentar/.test(document.getElementById('avOk').textContent));
  let ev2 = await page.evaluate(() => window.__ev);
  ok(!ev2.some(x => x.startsWith('bajar')) && /No se pudo abrir el instalador/.test(await texto(page, '#avTx')), 'actualizar sola: reabrir el instalador no vuelve a bajar el archivo; si falla lo dice');
  ok(errores.length === 0, 'actualizar sola: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Pantalla de ingreso (pedido del usuario, 2026-12-18): nombre de la app, soporte por WhatsApp con mensaje listo, instrucciones y versión
async function pruebaPantallaAncha(browser) {
  // Tablet y PC: tarjetas de productos en cuadrícula en tablet, una por fila en el celular y carro más ancho en pantallas grandes
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 800, height: 1280 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => pantalla('pVenta')); await page.waitForSelector('#zProductos .prod');
  const medir = () => page.evaluate(() => { const g = document.getElementById('zProductos'), p = g.querySelector('.prod');
    return { dir: getComputedStyle(p).flexDirection, cols: getComputedStyle(g).gridTemplateColumns.split(' ').length, carro: document.querySelector('.carro').getBoundingClientRect().width, scroll: document.documentElement.scrollWidth - innerWidth }; });
  const tab = await medir();
  ok(tab.dir === 'column' && tab.cols >= 3, 'pantalla ancha: en tablet vertical los productos son tarjetas en cuadrícula (' + tab.cols + ' columnas)');
  ok(tab.scroll <= 0, 'pantalla ancha: en tablet no se sale de la pantalla');
  await page.setViewportSize({ width: 390, height: 844 }); await esperar(150);
  const cel = await medir();
  ok(cel.dir === 'row' && cel.cols === 1, 'pantalla ancha: en el celular va un producto por fila');
  await page.setViewportSize({ width: 1920, height: 1080 }); await esperar(150);
  const pc = await medir();
  ok(pc.carro >= 430 && pc.scroll <= 0, 'pantalla ancha: en un PC grande el carro es más ancho (' + Math.round(pc.carro) + ' px)');
  ok(!errores.length, 'pantalla ancha: sin errores en la página');
  await ctx.close();
}
async function pruebaPantallasVacias(browser) {
  // Negocio nuevo sin productos ni botones: las pantallas vacías explican y ofrecen el siguiente paso
  const S = nuevoServidor(); S.productos = []; S.botones = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => pantalla('pVenta')); await page.waitForSelector('#zProductos .vx-ic');
  ok((await texto(page, '#zProductos')).includes('Aún no hay productos') && await page.isVisible('#pAgregar') && await page.isVisible('#pRapida'),
     'vacías: la venta sin productos lo explica con "Agregar productos" y "Venta rápida"');
  await foto(page, 'vacia-venta');
  await page.click('#pAgregar'); await page.waitForSelector('#ventana #gNom', { timeout: 5000 }).catch(() => {});
  ok(await page.isVisible('#ventana #gNom'), 'vacías: "Agregar productos" abre el producto nuevo');
  await page.evaluate(() => cerrarVentana());
  await page.fill('#q', 'zzz'); await page.waitForSelector('#zProductos .vx-t');
  ok((await texto(page, '#zProductos')).includes('No se encontró "zzz"'), 'vacías: buscar sin resultados lo dice con lo buscado');
  await page.click('#pRapida'); await page.waitForSelector('#ventana #vNom', { timeout: 5000 }).catch(() => {});
  ok(await page.isVisible('#ventana #vNom') && (await page.inputValue('#vNom')) === 'zzz', 'vacías: "Venta rápida sin producto" abre con el nombre buscado');
  await page.evaluate(() => cerrarVentana()); await page.fill('#q', '');
  await page.evaluate(() => abrirBotones()); await page.waitForSelector('#bPrimero');
  await page.click('#bPrimero'); await page.waitForSelector('#ventana #bNom', { timeout: 5000 }).catch(() => {});
  ok(await page.isVisible('#ventana #bNom'), 'vacías: Botones rápidos sin botones ofrece "Crear el primero" y lo abre');
  await page.evaluate(() => cerrarVentana());
  await page.evaluate(() => abrirProductos()); await page.waitForSelector('#gpPrimero');
  await page.click('#gpPrimero'); await page.waitForSelector('#ventana #gNom', { timeout: 5000 }).catch(() => {});
  ok(await page.isVisible('#ventana #gNom'), 'vacías: Productos sin productos ofrece "Nuevo producto" y lo abre');
  const ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(ancho <= 390, 'vacías: no se salen de la pantalla del celular (' + ancho + ' px)');
  ok(errores.length === 0, 'vacías: sin errores en la página ' + errores.join(' | '));
  await ctx.close();
}
async function pruebaPrimerosPasos(browser) {
  // Negocio nuevo: sin RUT ni dirección, sin productos y solo el administrador
  const S = nuevoServidor();
  S.negocio = { id: 'n1', nombre: 'Negocio Nuevo', zona: 'America/Santiago' };
  const prods = S.productos; S.productos = [];
  S.usuarios = S.usuarios.filter(u => u.id !== 'emp1');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await page.click('#pinUsuarios button:has-text("Cristobal")');
  for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  const pasos = () => page.evaluate(() => [...document.querySelectorAll('#iGuia [data-paso]')].map(b => b.dataset.paso + (b.classList.contains('hecho') ? ':ok' : '')));
  ok((await texto(page, '#iGuia')).includes('Primeros pasos') && (await texto(page, '#iGuia')).includes('0 de 4 listos'), 'primeros pasos: un negocio nuevo ve la tarjeta en el Inicio (0 de 4)');
  ok((await pasos()).join() === 'negocio,productos,vend,venta' && await page.isVisible('#iGuia .gp-paso.sig[data-paso="negocio"]'),
     'primeros pasos: datos del comprobante, productos, vendedores y venta de prueba; el siguiente va marcado');
  await foto(page, 'primeros-pasos');
  const ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(ancho <= 390, 'primeros pasos: en el celular no se sale de la pantalla (' + ancho + ' px)');
  // 1. Datos del comprobante: se abre desde el paso y queda listo al guardar
  await page.click('#iGuia [data-paso="negocio"]'); await page.waitForSelector('#n_rut');
  await page.fill('#n_rut', '77.130.858-9'); await page.fill('#n_direccion', 'Calle 1'); await page.click('#nGuardar');
  await page.waitForFunction(() => !document.getElementById('nGuardar'));
  await page.waitForFunction(() => /1 de 4/.test(document.getElementById('iGuia').textContent));
  ok((await pasos())[0] === 'negocio:ok', 'primeros pasos: al guardar los datos del comprobante el paso se marca solo');
  // 2. Productos: el paso abre la lista; con productos en la nube queda listo
  await page.click('#iGuia [data-paso="productos"]'); await page.waitForSelector('#gpNuevo');
  ok(true, 'primeros pasos: "Agrega tus productos" abre Productos');
  await page.evaluate(() => cerrarVentana());
  S.productos = prods; await page.evaluate(() => cargarDatos(true)); await page.evaluate(() => pintarInicio());
  ok((await pasos())[1] === 'productos:ok' && (await texto(page, '#iGuia [data-paso="productos"]')).includes('3 productos'), 'primeros pasos: con productos el paso dice cuántos hay');
  // 3. Vendedores: se puede saltar ("Atiendo solo yo")
  ok(await page.isVisible('#gpSaltar') && (await texto(page, '#gpSaltar')) === 'Atiendo solo yo', 'primeros pasos: el paso de vendedores se puede saltar');
  await page.click('#gpSaltar');
  ok((await pasos())[2] === 'vend:ok' && (await texto(page, '#iGuia')).includes('3 de 4'), 'primeros pasos: "Atiendo solo yo" deja el paso listo');
  // 4. Venta de prueba: abre la venta; al cobrar queda listo y sale "¡Todo listo!"
  await page.click('#iGuia [data-paso="venta"]'); await page.waitForSelector('#pVenta:not(.oculto)');
  await page.click('#zProductos .prod >> nth=0'); await page.click('#mVer'); await esperar(300); await page.click('#bCobrar'); await page.click('[data-b]'); await page.click('#cOk');
  await page.waitForFunction(() => document.querySelector('.ticket')); await page.evaluate(() => cerrarVentana());
  await page.click('#hInicio'); await page.waitForSelector('#pInicio:not(.oculto)');
  ok((await texto(page, '#iGuia')).includes('¡Todo listo!'), 'primeros pasos: después de la primera venta dice "¡Todo listo!"');
  await foto(page, 'primeros-pasos-listo');
  await page.click('#gpFin');
  ok((await texto(page, '#iGuia')) === '', 'primeros pasos: "Entendido" la quita del Inicio');
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)');
  await page.click('#pinUsuarios button:has-text("Cristobal")');
  for (const d of '1234') await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk'); await page.waitForSelector('#pInicio:not(.oculto)');
  ok((await texto(page, '#iGuia')) === '', 'primeros pasos: terminados, no vuelven a salir al abrir la app');
  // Menú → Primeros pasos los vuelve a mostrar; ocultar pide confirmación
  await page.click('#iMenu'); await page.click('#mGuia'); await page.waitForSelector('#iGuia .guia-ini');
  ok(true, 'primeros pasos: Menú → Primeros pasos los vuelve a mostrar');
  await page.evaluate(() => { guardarGuia({ venta: 0, salto: {} }); masVendidos = { t: 0, l: [] }; cola = []; pintarInicio(); });
  await page.click('#gpOcultar'); await page.click('#cfSi');
  ok((await texto(page, '#iGuia')) === '' && await page.evaluate(() => guiaEst().oculto === 1), 'primeros pasos: la ✕ los oculta (con confirmación)');
  // Un vendedor no los ve
  await page.evaluate(() => { guardarGuia({ oculto: 0 }); usuario = { id: 'x', nom: 'Ana', rol: 'empleado' }; pintarInicio(); });
  ok((await texto(page, '#iGuia')) === '', 'primeros pasos: un vendedor no los ve');
  ok(errores.length === 0, 'primeros pasos: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaIngresoSoporte(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await page.waitForSelector('#pLogin:not(.oculto)');
  ok((await texto(page, '#pLogin h1')) === 'Caja' && /El Timonel/i.test(await texto(page, '.ing-marca')), 'ingreso: muestra El Timonel y el nombre de la app (Caja)');
  const w = await page.getAttribute('#lSoporte .sop-wsp', 'href');
  ok(w.startsWith('https://wa.me/56932973931?text=') && decodeURIComponent(w.split('text=')[1]).includes('la Caja de El Timonel (Caja ' + VER_CAJA + ')'),
     'ingreso: el botón WhatsApp abre el chat de soporte con un mensaje que dice la app y la versión');
  ok((await page.getAttribute('#lSoporte .sop-ayuda', 'href')) === 'https://cristobalncnc123-cmyk.github.io/EL_timonel/ayuda/' &&
     (await page.getAttribute('#lSoporte .sop-wsp', 'target')) === '_blank', 'ingreso: Instrucciones abre la página de ayuda (fuera de la app)');
  ok((await texto(page, '#lSoporte .sop-ver')) === 'Caja ' + VER_CAJA && /eltimonel\.app@gmail\.com/.test(await texto(page, '#lSoporte')), 'ingreso: muestra la versión y el correo de soporte');
  ok(/WhatsApp/.test(await page.innerHTML('#bSoporte')), 'ingreso: la pantalla de bloqueo (sin licencia) también tiene el soporte');
  const ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(ancho <= 390, 'ingreso: en el celular no se sale de la pantalla (' + ancho + ' px)');
  await foto(page, 'ingreso-celular');
  ok(errores.length === 0, 'ingreso: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaVersion(browser) {
  // Web / programa de Windows: si la página publicada cambia, avisa para actualizar
  let S = nuevoServidor(), pagina = '<html>caja v1</html>', pedidas = 0;
  let ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  let page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__probarVersion = 'https://prueba.local/pos/index.html'; });
  await page.route('https://prueba.local/**', r => { pedidas++; r.fulfill({ status: 200, contentType: 'text/html', headers: { 'Access-Control-Allow-Origin': '*' }, body: pagina }); });
  await conectar(page, S); await page.goto(URL_APP);
  await page.waitForFunction(() => verBase != null, null, { timeout: 8000 });
  ok(pedidas === 1 && await page.isHidden('#avisoVer'), 'versión web: al abrir anota la versión publicada y no avisa');
  await page.evaluate(() => revisarVersion(true));
  ok(await page.isHidden('#avisoVer'), 'versión web: sin cambios no avisa');
  pagina = '<html>caja v2</html>';
  await page.evaluate(() => revisarVersion(true));
  await page.waitForSelector('#avisoVer:not(.oculto)');
  ok((await texto(page, '#avisoVer')).includes('Hay una versión nueva de la Caja') && (await texto(page, '#avOk')) === 'Actualizar', 'versión web: si se publicó otra versión avisa con "Actualizar"');
  await foto(page, 'version-web');
  await page.click('#avLuego');
  await page.evaluate(() => revisarVersion(true));
  ok(await page.isHidden('#avisoVer'), 'versión web: "Más tarde" lo oculta (no vuelve enseguida)');
  await page.evaluate(() => { localStorage.removeItem('pos.verdesc.v1'); return revisarVersion(true); });
  await page.waitForSelector('#avisoVer:not(.oculto)');
  await Promise.all([page.waitForEvent('load'), page.click('#avOk')]);
  ok(await page.isHidden('#avisoVer'), 'versión web: "Actualizar" recarga la Caja');
  const antes = pedidas; await page.evaluate(() => revisarVersion());
  ok(pedidas === antes + 1, 'versión web: después de recargar vuelve a revisar');
  await page.evaluate(() => revisarVersion());
  ok(pedidas === antes + 1, 'versión web: no revisa más de una vez cada 30 minutos');
  ok(errores.length === 0, 'versión web: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // App Android: compara su número de compilación con el de la descarga pública
  S = nuevoServidor(); let notas = 'Última versión (compilación 40). Instrucciones: …', api = 0;
  ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  page = await ctx.newPage(); errores.length = 0;
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__compilacionPrueba = 40; window.Capacitor = { isNativePlatform: () => true, Plugins: {} }; });
  await page.route('https://api.github.com/**', r => { api++; r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ body: notas }) }); });
  await conectar(page, S); await page.goto(URL_APP);
  await page.waitForFunction(() => verRevisada > 0, null, { timeout: 8000 }); await esperar(300);
  ok(api === 1 && await page.isHidden('#avisoVer'), 'versión APK: con la misma compilación no avisa');
  notas = 'Última versión (compilación 41). Instrucciones: …';
  await page.evaluate(() => revisarVersion(true));
  await page.waitForSelector('#avisoVer:not(.oculto)');
  ok((await texto(page, '#avOk')) === 'Descargar' && (await page.getAttribute('#avOk', 'href')) === 'https://cristobalncnc123-cmyk.github.io/EL_timonel/descargar/?app=caja',
     'versión APK: si hay una compilación más nueva avisa con "Descargar" (abre en el navegador la página de descarga con los pasos)');
  await foto(page, 'version-apk');
  await page.tap('#avLuego');
  notas = 'Última versión (compilación 42).';
  await page.evaluate(() => revisarVersion(true));
  ok(await visible(page, '#avisoVer'), 'versión APK: "Más tarde" vale para esa versión; si sale otra más nueva vuelve a avisar');
  // Menú → "Buscar actualizaciones" (pedido del usuario, 2026-12-22)
  await page.tap('#avLuego'); ok(await page.isHidden('#avisoVer'), 'buscar actualizaciones: "Más tarde" lo ocultó');
  await page.evaluate(() => buscarActualizaciones());
  await page.waitForSelector('#avisoVer:not(.oculto)');
  ok(!(await page.$('#baTx')), 'buscar actualizaciones: con una versión nueva vuelve a mostrar el aviso aunque se haya dicho "Más tarde" (y cierra la ventana)');
  await page.tap('#avLuego');
  notas = 'Última versión (compilación 40).';
  await page.evaluate(() => buscarActualizaciones());
  await page.waitForFunction(() => document.getElementById('baTx') && !/Buscando/.test(document.getElementById('baTx').textContent));
  ok((await texto(page, '#baTx')).includes('Tienes la última versión') && (await texto(page, '#baTx')).includes(await page.evaluate(() => VERSION)) && await page.isHidden('#avisoVer') && await page.isHidden('#baOtra'),
     'buscar actualizaciones: al día dice "Tienes la última versión" con el número de versión');
  await page.unroute('https://api.github.com/**');
  await page.route('https://api.github.com/**', r => r.abort());
  await page.evaluate(() => buscarActualizaciones());
  await page.waitForFunction(() => document.getElementById('baTx') && !/Buscando/.test(document.getElementById('baTx').textContent));
  ok((await texto(page, '#baTx')).includes('No se pudo revisar') && await visible(page, '#baOtra'), 'buscar actualizaciones: sin internet lo dice y ofrece Reintentar');
  await page.tap('#baCerrar');
  ok(errores.length === 0, 'versión APK: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch();
  if (OSCURO) { const nc = browser.newContext.bind(browser); browser.newContext = (o) => nc(Object.assign({ colorScheme: 'dark' }, o)); }
  try { await pruebaPC(browser); await pruebaCelular(browser); await pruebaPrimerUso(browser); await pruebaAppAndroid(browser); await pruebaOlvideClave(browser); await pruebaCierre(browser);
        await pruebaProductoNuevo(browser); await pruebaGestionProductos(browser); await pruebaTicket(browser); await pruebaMarca(browser); await pruebaDescuentoAutorizado(browser); await pruebaImpresion(browser); await pruebaDatosComprobante(browser); await pruebaLectorReglas(browser); await pruebaLectorNativo(browser); await pruebaLectorWeb(); await pruebaUsuarios(browser); await pruebaSeguridad(browser); await pruebaPinServidor(browser); await pruebaCajas(browser); await pruebaIVA(browser); await pruebaFamilias(browser); await pruebaSinFamilias(browser); await pruebaPacks(browser); await pruebaOtrosCodigos(browser); await pruebaCodigoBarras(browser); await pruebaWindows(browser); await pruebaSinInternet(browser); await pruebaInicio(browser); await pruebaMovimientos(browser); await pruebaBoleta(browser); await pruebaVersion(browser); await pruebaIngresoSoporte(browser); await pruebaPrimerosPasos(browser); await pruebaPantallasVacias(browser); await pruebaPantallaAncha(browser); await pruebaActualizarSola(browser); await pruebaInforme(browser); await pruebaRespaldo(browser); await pruebaStock(browser); await pruebaProveedores(browser); await pruebaCierreWsp(browser); await pruebaPrecioAutorizado(browser); await pruebaTodasCajas(browser); await pruebaEspera(browser); await pruebaPromociones(browser); await pruebaDevoluciones(browser); await pruebaDemo(browser); await pruebaFiado(browser); await pruebaFiadoSinRepetir(browser); await pruebaEtiquetas(browser); await pruebaMasVendidos(browser); await pruebaLetra(browser); await pruebaTema(browser); await pruebaCapi(browser); await pruebaCapiPreguntas(browser); await pruebaCapiEntiende(browser); await pruebaCapiFechas(browser); await pruebaCapiVoz(browser); await pruebaRetiroBodega(browser); await pruebaPagosProveedores(browser); await pruebaDiasLlegada(browser); await pruebaMedioOtros(browser); await pruebaPagoGuia(browser); await pruebaReglasAdmin(browser);
    await pruebaCapiExplica(browser);
    await pruebaCapiAprende(browser); await pruebaCapiGuias(browser); await pruebaCapiLento(browser); await pruebaVolverPin(browser); await pruebaEnlacesWindows(browser); }
  catch (e) { mal++; console.log('ERROR ' + (e.stack || e.message).split('\n').slice(0, 4).join(' | ')); }
  await browser.close();
  console.log('\n' + bien + ' bien, ' + mal + ' mal\n' + (mal ? 'HAY FALLAS' : 'TODO BIEN'));
  process.exit(mal ? 1 : 0);
})();
