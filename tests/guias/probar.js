#!/usr/bin/env node
// Pruebas de la app de Guías (guias/index.html) en Chromium sin pantalla.
// Uso (desde la raíz):  node tests/guias/probar.js        (necesita Playwright)
// Supabase se reemplaza por uno simulado (rutas de red interceptadas) que imita PostgREST
// y las funciones guia_guardar, guia_anular, guia_pago, guia_cliente, guia_lista y guia_informe.
// Con FOTOS=1 guarda capturas en tests/guias/capturas/.
'use strict';
const path = require('path'), fs = require('fs'), crypto = require('crypto');
const VER_GUIAS = (require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'guias', 'index.html'), 'utf8').match(/const VERSION = '([^']+)'/) || [])[1];
const hoyLocal = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const { chromium } = require('playwright');

const RAIZ = path.resolve(__dirname, '..', '..');
const URL_APP = 'file://' + path.join(RAIZ, 'guias', 'index.html');
const SB = 'https://gljfxzqadxgyqexvbtcz.supabase.co';
const FOTOS = process.env.FOTOS === '1';
const OSCURO = process.env.OSCURO === '1';   // OSCURO=1: el teléfono/PC en modo oscuro (fotos en capturas-oscuro/)
const CAPT = OSCURO ? 'capturas-oscuro' : 'capturas';
const sha = t => crypto.createHash('sha256').update(t).digest('hex');

let bien = 0, mal = 0;
function ok(cond, nombre) { if (cond) { bien++; console.log('OK    ' + nombre); } else { mal++; console.log('FALLA ' + nombre); } }

// ---------- Supabase simulado ----------
function nuevoServidor() {
  return {
    caido: false, modulos: ['inventario', 'guias'], clave: 'clave123',
    negocio: { id: 'n1', nombre: 'Distribuidora Prueba', rut: '76.000.000-0', zona: 'America/Santiago', direccion: 'Calle 1', telefono: '22223333' },
    usuarios: [
      { id: 'adm1', nom: 'Cristobal', rol: 'admin', h: sha('adm1:1234'), del: false },
      { id: 'ven1', nom: 'Herbet', rol: 'empleado', h: sha('ven1:5555'), del: false },
      { id: '__rec', nom: '', rol: 'rec', h: sha('x'), del: false }
    ],
    productos: [
      { id: 'pc', cod: '780001', nom: 'Coca Cola 1,5 L', stock: 60, min: 6, uni: 'unidad', del: false },
      { id: 'pf', cod: '780002', nom: 'Fanta 1,5 L', stock: 12, min: 12, uni: 'unidad', del: false }
    ],
    precios: [
      { lista: 'mayorista', cod: '101', nom: 'Coca Cola 1,5 L x6', pre: 9000, pu: 1500, pack: 6, pid: 'pc', del: false },
      { lista: 'mayorista', cod: '102', nom: 'Fanta 1,5 L x6', pre: 8400, pu: 1400, pack: 6, pid: 'pf', del: false },
      { lista: 'oferta', cod: '101', nom: 'Coca Cola 1,5 L x6 oferta', pre: 8000, pu: null, pack: 6, pid: null, del: false },
      { lista: 'retorno', cod: 'R1', nom: 'Envase retornable', pre: -300, pu: null, pack: 1, pid: null, del: false },
      { lista: 'consignacion', cod: 'C1', nom: 'Coca Cola consignación x6', pre: 9500, pu: null, pack: 6, pid: null, del: false },
      { lista: 'mayorista', cod: '999', nom: 'Producto borrado', pre: 1, pu: null, pack: 1, pid: null, del: true }
    ],
    clientes: [
      { id: 'c1', cod: 1, rut: '12.345.678-5', nom: 'Almacén Don Pepe', dir: 'Los Aromos 123', tel: '911112222', pago: 'Crédito', del: false },
      { id: 'c2', cod: 2, rut: '', nom: 'Minimarket Sol', dir: 'Av. Sol 50', tel: '', pago: 'Efectivo', del: false }
    ],
    config: null, guias: [], log: [], auditoria: [], llamadas: {}, num: { despacho: 0, consignacion: 0 }
  };
}

function guardarGuia(S, p) {
  const u = S.usuarios.find(x => x.id === p.us);
  const ex = S.guias.find(g => g.id === p.id);
  if (ex && !p.editar) return Object.assign({}, ex.res, { repetida: true });
  if (p.editar) {
    if (u.rol !== 'admin' && ex.us !== u.id) throw { st: 403, d: { code: '42501', message: 'No tienes permiso para editar esta guía.' } };
  }
  const keep = {};
  if (ex) ex.guia_items.forEach(i => { keep[i.lista + '|' + i.cod] = i.pre; });
  const items = [];
  for (const it of p.items) {
    const pr = S.precios.find(x => x.lista === it.lista && x.cod === it.cod);
    if (!pr) throw { st: 400, d: { code: '22023', message: 'Producto no encontrado: ' + it.cod + '.' } };
    const k = it.lista + '|' + it.cod, pre = keep[k] != null ? keep[k] : pr.pre, ya = items.find(x => x.k === k);
    const prod = pr.pid && S.productos.find(x => x.id === pr.pid);
    const exento = prod && prod.exento != null ? !!prod.exento : !!pr.exento;   // como guia_guardar: manda el producto
    if (ya) ya.cant += it.cant; else items.push({ k, lista: it.lista, cod: it.cod, nom: pr.nom, cant: it.cant, pre, pid: pr.pid, pack: pr.pack, exento });
  }
  const sub = items.reduce((s, i) => s + Math.round(i.cant * i.pre), 0), abono = p.tipo === 'consignacion' ? p.abono || 0 : 0;
  if (sub < 0) throw { st: 400, d: { code: '22023', message: 'El total de la guía no puede quedar negativo.' } };
  const exsub = items.filter(i => i.exento).reduce((s, i) => s + Math.round(i.cant * i.pre), 0);
  const exento = sub > 0 ? Math.min(Math.max(Math.round(exsub * (sub - abono) / sub), 0), sub - abono) : 0;
  const c = p.cliente.id ? S.clientes.find(x => x.id === p.cliente.id) : p.cliente;
  const alertas = [];
  const mover = (lista, signo) => lista.filter(i => i.pid && i.lista === 'mayorista').forEach(i => {
    const pr = S.productos.find(x => x.id === i.pid); pr.stock += signo * i.cant * i.pack;
    if (signo < 0 && pr.stock <= pr.min) alertas.push({ pid: pr.id, nom: pr.nom, stock: pr.stock, min: pr.min });
  });
  const g = ex || { id: p.id, tipo: p.tipo, numero: ++S.num[p.tipo], fecha: '2026-12-09', t: new Date().toISOString(), estado: 'activa',
                    pago: p.tipo === 'consignacion' ? 'pendiente' : null, us: u.id, us_nom: u.nom, inv: S.modulos.includes('inventario') };
  if (ex) { mover(ex.guia_items, 1); g.edit_t = new Date().toISOString(); g.edit_us_nom = u.nom; }
  Object.assign(g, { cli_id: p.cliente.id || null, cli_cod: String(c.cod || ''), cli_nom: c.nom, cli_rut: c.rut || '', cli_dir: c.dir || '', cli_tel: c.tel || '', cli_pago: c.pago || '',
                     doc: p.doc, subtotal: sub, abono, total: sub - abono, exento,
                     guia_items: items.map((i, n) => ({ guia_id: p.id, n: n + 1, lista: i.lista, cod: i.cod, nom: i.nom, cant: i.cant, pre: i.pre, total: Math.round(i.cant * i.pre), pid: i.pid, pack: i.pack, exento: i.exento })) });
  if (g.inv) mover(g.guia_items, -1);
  g.res = { id: g.id, numero: g.numero, tipo: g.tipo, subtotal: sub, abono, total: sub - abono, exento, inv: g.inv, repetida: false, alertas };
  if (!ex) S.guias.push(g);
  return g.res;
}

async function conectar(page, S) {
  // Capi no avisa al entrar en las pruebas antiguas (su globo taparía botones); pruebaCapiAvisos pone __capiConAvisos antes
  await page.addInitScript(() => { if (!window.__capiConAvisos) window.__capiSinAvisos = 1; });
  await page.route(SB + '/**', async route => {
    const req = route.request(), url = new URL(req.url()), ruta = url.pathname, m = req.method(), q = k => url.searchParams.get(k);
    const json = (d, st) => route.fulfill({ status: st || 200, contentType: 'application/json', body: d == null ? '' : JSON.stringify(d) });
    if (S.caido) return route.abort('internetdisconnected');
    if (ruta === '/auth/v1/logout') { S.salidas = (S.salidas || []).concat([url.search]); return json(null, 204); }
    if (ruta === '/auth/v1/token') {
      const b = JSON.parse(req.postData() || '{}');
      if (url.searchParams.get('grant_type') === 'password' && (b.email !== 'negocio@prueba.cl' || b.password !== S.clave))
        return json({ error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
      return json({ access_token: 'at-ok', refresh_token: 'rt-ok', expires_in: 3600, user: { email: 'negocio@prueba.cl' } });
    }
    if (ruta === '/functions/v1/demo-entrar') {
      S.demoEntradas = (S.demoEntradas || 0) + 1;
      if (S.sinDemo) return json({ error: 'La demostración no está disponible por ahora.' }, 404);
      return json({ access_token: 'at-ok', refresh_token: 'rt-ok', expires_in: 3600, user: { email: 'demo@eltimonel.cl' } });
    }
    if (ruta === '/auth/v1/recover') { S.recover = Object.assign({ redirect_to: q('redirect_to') }, JSON.parse(req.postData() || '{}')); return json({}); }
    if (req.headers()['authorization'] !== 'Bearer at-ok') return json({ message: 'JWT expired' }, 401);
    const cuerpo = req.postData() ? JSON.parse(req.postData()) : null;
    const fn = ruta.startsWith('/rest/v1/rpc/') ? ruta.slice(13) : null;
    if (fn) { S.llamadas[fn] = (S.llamadas[fn] || []).concat([cuerpo]); }
    const p = cuerpo && cuerpo.p;
    // Seguridad (seguridad.sql): PIN en el servidor → pase; S.estricto = etapa 4 (sin pase no se acepta)
    S.pases = S.pases || {};
    const dePase = pase => pase && S.pases[pase] ? S.usuarios.find(u => u.id === S.pases[pase] && !u.del) || null : null;
    const prohibido = msg => { throw { st: 403, d: { code: '42501', message: msg } }; };
    const exigir = (us, pase, admin) => {   // como pase_exigir
      let u;
      if (pase) { u = dePase(pase) || prohibido('Tu ingreso venció: vuelve a entrar con tu PIN.'); if (us && u.id !== us) prohibido('El usuario no coincide con su PIN: vuelve a entrar.'); }
      else { if (S.estricto) prohibido('Vuelve a entrar con tu PIN (si sigue pasando, actualiza la app).'); u = S.usuarios.find(x => x.id === us && !x.del) || prohibido('Usuario no válido.'); }
      if (admin && u.rol !== 'admin') prohibido('Solo un administrador puede hacer esto.');
      return u;
    };
    const quien = () => { S.pasesRecibidos = (S.pasesRecibidos || []).concat([p.pase || null]); return exigir(p.us, p.pase, false); };
    const malo = (msg, st) => { throw { st: st || 400, d: { code: '22023', message: msg } }; };
    try {
      if (fn === 'usuario_entrar') {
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
      if (fn === 'usuario_lista') return json(S.usuarios.map(u => ({ id: u.id, nom: u.nom, rol: u.rol, del: !!u.del, u: u.u || 0 })));
      if (fn === 'usuario_guardar') {
        const vivos = S.usuarios.filter(u => !u.del && ['admin', 'empleado'].includes(u.rol));
        let yo = null;
        if (vivos.length) yo = exigir(p.us, p.pase, true);
        else if (p.rol !== 'admin' || !p.pin) malo('El primer usuario debe ser un administrador con PIN.');
        const id = p.id || 'u' + Date.now(), prev = S.usuarios.find(u => u.id === id), rolAntes = prev && prev.rol;
        if (p.pin && !/^\d{4}$/.test(p.pin)) malo('El PIN debe tener 4 números.');
        if (!prev && !p.pin) malo('Falta el PIN.');
        const nom = p.nom || (prev && prev.nom);
        if (!p.del && vivos.some(u => u.id !== id && u.nom.toLowerCase() === String(nom).toLowerCase())) malo('Ya existe un usuario con ese nombre.', 409);
        if (p.del && yo && yo.id === id) malo('No puedes quitarte a ti mismo.');
        if (prev && prev.rol === 'admin' && (p.del || p.rol !== 'admin') && !vivos.some(u => u.id !== id && u.rol === 'admin')) malo('Debe quedar al menos un administrador.');
        const fila = { id, nom, rol: p.rol || rolAntes, h: p.pin ? sha(id + ':' + p.pin) : prev.h, del: !!p.del, u: Math.max(Date.now(), ((prev && prev.u) || 0) + 1) };
        S.subidasUs = (S.subidasUs || []).concat([Object.assign({ pase: p.pase || null }, fila)]);
        if (prev) Object.assign(prev, fila); else S.usuarios.push(fila);
        if (prev && (!yo || yo.id !== id) && (p.del || p.pin || fila.rol !== rolAntes)) for (const k of Object.keys(S.pases)) if (S.pases[k] === id) delete S.pases[k];
        return json({ id, nom: fila.nom, rol: fila.rol, del: fila.del, u: fila.u });
      }
      if (fn === 'mi_sesion') return json({ negocio: S.negocio, modulos: S.modulos });
      if (fn === 'guia_guardar') { quien(); return json(guardarGuia(S, p)); }
      if (fn === 'guia_anular') {
        if (quien().rol !== 'admin') return json({ code: '42501', message: 'Solo un administrador puede anular guías.' }, 403);
        const g = S.guias.find(x => x.id === p.id); g.estado = 'anulada'; g.anul_mot = p.mot || null; g.anul_us_nom = quien().nom; g.anul_t = new Date().toISOString();
        if (g.inv) g.guia_items.filter(i => i.pid && i.lista === 'mayorista').forEach(i => { S.productos.find(x => x.id === i.pid).stock += i.cant * i.pack; });
        return json({ id: g.id, numero: g.numero, estado: 'anulada' });
      }
      if (fn === 'guia_pago') {
        const g = S.guias.find(x => x.id === p.id); g.pago = p.pagada ? 'pagada' : 'pendiente'; g.pago_fecha = p.pagada ? '2026-12-09' : null;
        return json({ id: g.id, pago: g.pago, pago_fecha: g.pago_fecha });
      }
      if (fn === 'guia_cliente') {
        let c = p.id ? S.clientes.find(x => x.id === p.id) : null;
        if (c && p.del) { c.del = true; return json({ id: c.id, del: true }); }
        const otro = S.clientes.find(x => !x.del && x.id !== (c && c.id) && x.nom.toLowerCase() === String(p.nom).toLowerCase());
        if (otro && !(c && quien().rol !== 'admin')) return json({ code: '23505', message: 'Ya existe un cliente con ese nombre (código ' + otro.cod + ').' }, 409);
        if (!c) { c = { id: 'c' + (S.clientes.length + 1), cod: Math.max(0, ...S.clientes.map(x => x.cod)) + 1, del: false }; S.clientes.push(c); }
        if (quien().rol === 'admin' || !p.id) Object.assign(c, { nom: p.nom, rut: p.rut, pago: p.pago });
        Object.assign(c, { dir: p.dir, tel: p.tel });
        return json(c);
      }
      if (fn === 'guia_lista') {
        if (quien().rol !== 'admin') return json({ code: '42501', message: 'Solo un administrador puede cambiar las listas de precios.' }, 403);
        let r = S.precios.find(x => x.lista === p.lista && x.cod === p.cod);
        if (p.del) { r.del = true; return json({ lista: p.lista, cod: p.cod, del: true }); }
        const pack = p.pack || 1, pre = p.pu != null ? p.pu * pack : p.pre;
        if (r && !r.del && r.pre !== pre) {
          const pct = r.pre > 0 ? Math.abs(pre - r.pre) / r.pre * 100 : 100;
          if (pct > 30 && !p.confirmar) return json({ code: 'P0001', hint: 'confirmar', message: 'El cambio de precio es de ' + Math.round(pct) + '%. Confírmalo para continuar.' }, 400);
          S.log.push({ t: new Date().toISOString(), us_nom: quien().nom, lista: p.lista, cod: p.cod, antes: r.pre, despues: pre });
        }
        if (!r) { r = { lista: p.lista, cod: p.cod }; S.precios.push(r); }
        Object.assign(r, { nom: p.nom, pre, pu: p.pu != null ? p.pu : null, pack, pid: p.pid || null, exento: p.exento != null ? !!p.exento : !!r.exento, del: false });
        return json(r);
      }
      if (fn === 'guia_informe') {
        S.informe = cuerpo;
        return json({ desde: cuerpo.p_desde, hasta: cuerpo.p_hasta, guias: 2, unidades: 30, omitidas: 1,
                      filas: [{ nom: 'Coca Cola 1,5 L x6', unidades: 18, codigos: '101', detalle: [{ pack: 6, cant: 3 }] },
                              { nom: 'Fanta; "light"', unidades: 12, codigos: '102', detalle: [{ pack: 6, cant: 2 }] }] });
      }
    } catch (e) { if (e && e.d) return json(e.d, e.st); throw e; }
    if (ruta === '/rest/v1/usuarios' && m === 'GET') return S.sinHuella ? json({ code: '42501', message: 'permission denied for table usuarios' }, 403) : json(S.usuarios);
    if (ruta === '/rest/v1/usuarios' && m === 'POST') {
      for (const f of [].concat(cuerpo)) {
        S.subidasUs = (S.subidasUs || []).concat([f]);
        const i = S.usuarios.findIndex(x => x.id === f.id);
        if (i < 0) S.usuarios.push(f);
        else if ((f.u || 0) > (S.usuarios[i].u || 0)) S.usuarios[i] = Object.assign({}, S.usuarios[i], f); // como tm_sello
      }
      return json(null, 201);
    }
    if (ruta === '/rest/v1/guia_precios') return json(S.precios.filter(x => !x.del).map(({ del, ...x }) => x));
    if (ruta === '/rest/v1/clientes') return json(S.clientes.filter(x => !x.del));
    if (ruta === '/rest/v1/movimientos' && m === 'POST') {   // como el trigger inv_mov_stock; on_conflict=id + ignore-duplicates
      if (S.sinRedMovs) return route.abort('internetdisconnected');
      for (const mv of [].concat(JSON.parse(req.postData() || '[]'))) {
        if ((S.movs || []).some(x => x.id === mv.id)) continue;
        S.movs = (S.movs || []).concat([mv]); const p = S.productos.find(x => x.id === mv.pid);
        if (p) p.stock = Math.round(((Number(p.stock) || 0) + (mv.tipo === 'entrada' ? 1 : -1) * mv.cant) * 1000) / 1000;
      }
      return json(null, 201);
    }
    if (ruta === '/rest/v1/productos') { S.pidioProductos = true; return json(S.productos.filter(x => !x.del)); }
    if (ruta === '/rest/v1/negocios' && m === 'PATCH') { S.patchesNegocio = (S.patchesNegocio || 0) + 1; Object.assign(S.negocio, JSON.parse(req.postData() || '{}')); return json([S.negocio]); }
    if (ruta === '/rest/v1/guia_config' && m === 'GET') return json(S.config ? [S.config] : []);
    if (ruta === '/rest/v1/guia_config' && m === 'POST') {
      S.upsertConfig = { cuerpo, prefer: req.headers()['prefer'], conflicto: q('on_conflict') };
      S.config = Object.assign({ negocio_id: 'n1' }, S.config || {}, cuerpo); return json([S.config], 201);
    }
    if (ruta === '/rest/v1/guias') {
      S.consultasGuias = (S.consultasGuias || []).concat([url.search]);
      let r = S.guias.slice().reverse();
      if (q('id')) r = r.filter(g => g.id === q('id').slice(3));
      if (q('cli_id')) r = r.filter(g => g.cli_id === q('cli_id').slice(3));
      if (q('cli_nom')) r = r.filter(g => g.cli_nom === q('cli_nom').slice(3));
      if (q('us')) r = r.filter(g => g.us === q('us').slice(3));
      if (q('numero')) r = r.filter(g => String(g.numero) === q('numero').slice(3));
      for (const k of ['tipo', 'estado', 'pago']) if (q(k)) r = r.filter(g => g[k] === q(k).slice(3));
      if (q('cli_rut')) { const vs = q('cli_rut').replace(/^in\.\(|\)$/g, '').split(',').map(v => v.replace(/^"|"$/g, '')); r = r.filter(g => vs.includes(g.cli_rut)); }
      for (const f of url.searchParams.getAll('fecha')) { const [op, v] = [f.slice(0, 3), f.slice(4)], d = g => String(g.fecha || '').slice(0, 10);
        r = r.filter(g => op === 'gte' ? d(g) >= v : op === 'lte' ? d(g) <= v : op === 'eq.' || f.startsWith('eq.') ? d(g) === f.slice(3) : true); }
      if (q('limit')) r = r.slice(0, +q('limit'));
      const conItems = (q('select') || '').includes('guia_items');
      return json(r.map(({ res, guia_items, ...g }) => conItems ? Object.assign({}, g, { guia_items: guia_items.slice().reverse() }) : g));
    }
    if (ruta === '/rest/v1/guia_precios_log') return json(S.log.filter(x => x.cod === q('cod').slice(3)).reverse());
    if (ruta === '/rest/v1/auditoria') return json([{ t: new Date().toISOString(), us_nom: 'Cristobal', accion: 'GUIA_CREADA', detalle: 'Guía de Despacho N° 1 total 9000', app: 'guias' }]);
    return json({ message: 'ruta no simulada: ' + m + ' ' + ruta }, 404);
  });
}

const visible = async (page, sel) => page.locator(sel).first().isVisible();
const texto = async (page, sel) => (await page.locator(sel).first().textContent()) || '';
const foto = async (page, nombre) => { if (FOTOS) { fs.mkdirSync(path.join(__dirname, CAPT), { recursive: true }); await page.screenshot({ path: path.join(__dirname, CAPT, nombre + '.png'), fullPage: true }); } };
const esperar = ms => new Promise(r => setTimeout(r, ms));

async function ingresar(page) {
  await page.fill('#lCorreo', 'negocio@prueba.cl'); await page.fill('#lClave', 'clave123'); await page.click('#fLogin button');
  await page.waitForSelector('#pPin:not(.oculto)');
}
async function pin(page, nombre, clave) {
  await page.click('#pinUsuarios button:has-text("' + nombre + '")');
  for (const d of clave) await page.click('#pinTeclas button[data-k="' + d + '"]');
  await page.click('#pinOk');
  // El PIN se comprueba en el servidor: espera la respuesta
  await page.waitForFunction(() => document.getElementById('pPin').classList.contains('oculto') || (document.getElementById('pinAviso').textContent.trim() && document.getElementById('pinAviso').textContent.trim() !== 'Comprobando…'), null, { timeout: 8000 }).catch(() => {});
}
async function agregar(page, buscar, cant) {
  await page.fill('#nQ', buscar); await page.press('#nQ', 'Enter');
  await page.waitForSelector('#qCant');
  await page.fill('#qCant', String(cant)); await page.press('#qCant', 'Enter');
  await page.waitForSelector('#qCant', { state: 'detached' });
}
// PDF de varias páginas bien formado: devuelve el número de páginas o 0
function paginasPDF(b) {
  const s = b.toString('latin1'), m = s.match(/startxref\n(\d+)\n%%EOF\n$/);
  if (!s.startsWith('%PDF-1.4') || !m) return 0;
  const x = s.slice(+m[1]).split('\n'), n = +x[1].split(' ')[1];
  const offs = x.slice(3, 3 + n - 1).map(l => +l.slice(0, 10));
  if (!offs.every((o, i) => s.slice(o).startsWith((i + 1) + ' 0 obj'))) return 0;
  if (!/\/MediaBox \[0 0 612 792\]/.test(s)) return 0;
  const c = s.match(/\/Count (\d+)/);
  return c ? +c[1] : 0;
}

async function prueba(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.print = () => { window.__impreso = (window.__impreso || 0) + 1; }; });
  await conectar(page, S); await page.goto(URL_APP);

  // Ingreso
  ok(await visible(page, '#pLogin'), 'sin sesión se pide la cuenta del negocio');
  await page.click('#lOlvide'); await page.fill('#oCorreo', 'negocio@prueba.cl'); await page.click('#oEnviar');
  await page.waitForFunction(() => document.querySelector('.ventana h2').textContent.includes('Revisa'));
  ok(S.recover && S.recover.redirect_to === 'https://cristobalncnc123-cmyk.github.io/EL_timonel/guias/', 'olvidé la contraseña: el enlace vuelve a la web de Guías');
  await page.click('.ventana .botones button');
  await ingresar(page);
  ok(!(await page.evaluate(() => localStorage.getItem('guias.ses.v1'))).includes('clave123'), 'la contraseña no se guarda en el equipo');
  const nombres = await page.locator('#pinUsuarios button').allTextContents();
  ok(nombres.length === 2, 'muestra los usuarios del negocio (sin la fila de recuperación)');
  await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pApp:not(.oculto)');
  ok((await texto(page, '#hNeg')).includes('Distribuidora Prueba · Guías'), 'entra a la app con el nombre del negocio');
  ok(S.pidioProductos, 'con licencia de inventario baja los productos para mostrar el stock');

  // Inicio con botones grandes
  ok(await visible(page, '.inicio') && (await texto(page, '.hola')).includes('Hola, Cristobal'), 'al entrar muestra el Inicio con saludo');
  const botonesAdm = await page.locator('.inicio button:not(#iRespaldo)').count();   // + "Hacer un respaldo" mientras no haya uno
  ok(!(await visible(page, '#tabs')), 'en Inicio no se repite la barra de pestañas');
  ok(botonesAdm === 12 && await visible(page, '#iRetiro') && await visible(page, '#iAjustes') && await visible(page, '#iAuditoria') && await visible(page, '#iUsuarios'), 'admin: 12 botones (con Cobranza, Retiro de bodega, Usuarios, Datos de las guías y Auditoría)');
  await page.click('#iCatalogo');
  ok((await texto(page, '#toast')).includes('Datos de las guías'), 'Catálogo sin enlace avisa dónde agregarlo');
  await page.click('#iClientes'); ok(await visible(page, '#tabs button.sel[data-t="clientes"]'), 'botón Clientes abre Clientes');
  await page.click('#tabs button[data-t="inicio"]'); ok(await visible(page, '.inicio'), 'la pestaña Inicio vuelve a los botones');
  await page.click('#iNueva');

  // Validaciones antes de guardar
  await page.click('#nGuardar');
  ok((await texto(page, '#toast')).includes('Factura o Boleta'), 'sin Factura/Boleta no deja guardar');
  await page.click('#nDoc button[data-v="Factura"]');
  await page.click('#nGuardar');
  ok((await texto(page, '#toast')).includes('cliente'), 'sin cliente no deja guardar');

  // Cliente
  await page.click('#nElegir');
  await page.fill('#ecQ', 'pepe');
  ok((await page.locator('#ecLista button').count()) === 1, 'buscar cliente por nombre');
  await page.fill('#ecQ', '12345678');
  ok((await page.locator('#ecLista button').count()) === 1, 'buscar cliente por RUT sin puntos');
  await page.click('#ecLista button');
  ok((await texto(page, '#nCli')).includes('1 - Almacén Don Pepe'), 'el cliente elegido queda en la guía');

  // Productos
  await page.fill('#nQ', 'coca');
  const res = await page.locator('#nRes button').allTextContents();
  ok(res.length === 2 && !res.join().includes('consignación'), 'en Guía de Despacho busca solo en mayorista, oferta y retorno');
  ok(res.join().includes('Stock: 60 u.') && res.join().includes('10 de 6'), 'muestra el stock del inventario en unidades y en packs');
  await page.click('#nListas button[data-v="oferta"]');
  ok((await page.locator('#nRes button').count()) === 1, 'filtro por lista (Oferta)');
  await page.click('#nListas button[data-v="todas"]');
  await page.fill('#nQ', '101'); await page.press('#nQ', 'Enter');
  ok(!(await visible(page, '#qCant')) && (await page.locator('#nRes button').count()) === 2, 'código repetido en dos listas: Enter no adivina (hay que elegir)');
  await page.click('#nListas button[data-v="mayorista"]');
  await agregar(page, '101', 3);
  await page.fill('#nQ', 'fanta'); await page.press('#nQ', 'Enter'); await page.fill('#qCant', '3');
  ok((await texto(page, '#qSt')).includes('Supera el stock'), 'avisa si la cantidad supera el stock (3 × 6 > 12)');
  await page.fill('#qCant', '1'); await page.press('#qCant', 'Enter');
  await page.click('#nListas button[data-v="todas"]');
  await agregar(page, 'R1', 2);
  await page.click('#nListas button[data-v="mayorista"]');
  await agregar(page, '101', 1);   // mayorista de nuevo: se suma
  ok((await page.locator('#nItems .item').count()) === 3, 'producto repetido se suma en la misma línea');
  const total1 = 4 * 9000 + 8400 - 600;
  ok((await texto(page, '#nbTot')) === '$' + total1.toLocaleString('es-CL'), 'total de la guía con línea negativa (retorno) = ' + total1);
  ok((await texto(page, '#nItems')).includes('-$600') && (await texto(page, '#nItems')).includes('-$300'), 'montos negativos se muestran como -$300');
  ok((await texto(page, '#nTot')).includes('3 productos · 7 unidades'), 'resumen "N productos · N unidades"');
  ok(JSON.parse(await page.evaluate(() => localStorage.getItem('guias.bor.v1'))).items.length === 3, 'la guía en curso se guarda en el equipo');
  await page.click('#tabs button[data-t="inicio"]');
  ok((await texto(page, '#iNueva')).includes('3 productos en la guía'), 'Inicio: el botón grande muestra la guía en curso');
  await page.click('#iNueva');
  await foto(page, '1-nueva');

  // Sin internet: no se pierde ni se duplica
  S.caido = true;
  await page.click('#nGuardar');
  await page.waitForFunction(() => document.querySelector('.ventana h2') && document.querySelector('.ventana h2').textContent.includes('No se guardó'));
  ok((await texto(page, '.ventana')).includes('no se duplicará'), 'sin internet: avisa y la guía sigue en pantalla');
  await page.evaluate(() => cerrarVentana()); S.caido = false;
  const idBor = await page.evaluate(() => bor.id);
  await page.click('#nGuardar');
  await page.waitForFunction(() => document.querySelector('#gPdf'));
  const p1 = S.llamadas.guia_guardar.slice(-1)[0].p;
  ok(p1.id === idBor && p1.tipo === 'despacho' && p1.doc === 'Factura' && p1.us === 'adm1' && p1.cliente.id === 'c1' && p1.items.length === 3,
     'la guía llega a la base con id, tipo, documento, usuario, cliente y productos');
  ok(p1.items.every(i => Object.keys(i).sort().join() === 'cant,cod,lista'), 'la app no envía precios: los pone la base');
  ok((await texto(page, '.ventana h2')) === 'Guía de Despacho N° 1', 'muestra la Guía de Despacho N° 1');
  ok(S.productos.find(x => x.id === 'pf').stock === 6 && S.productos.find(x => x.id === 'pc').stock === 36, 'el stock se descuenta en unidades (packs × unidades)');
  ok((await texto(page, '.ventana')).includes('Stock bajo') && (await texto(page, '.ventana')).includes('Fanta'), 'avisa stock bajo');
  ok((await page.locator('.hojas img').count()) === 1, 'vista previa de 1 página carta');
  await foto(page, '2-guia');
  let [baja] = await Promise.all([page.waitForEvent('download'), page.click('#gPdf')]);
  const pdf1 = fs.readFileSync(await baja.path());
  ok(baja.suggestedFilename() === 'Guia-Despacho-1.pdf' && paginasPDF(pdf1) === 1, 'PC: descarga Guia-Despacho-1.pdf (PDF carta válido, 1 página)');
  if (FOTOS) fs.writeFileSync(path.join(__dirname, CAPT, 'guia.pdf'), pdf1);
  ok(await visible(page, '#gImp') && await visible(page, '#gEditar') && await visible(page, '#gAnular'), 'admin: imprimir, editar y anular');
  ok((await page.evaluate(() => JSON.parse(localStorage.getItem('guias.bor.v1')).items.length)) === 0, 'después de guardar la guía en curso queda vacía');
  await page.click('#gImp');
  await page.waitForFunction(() => document.querySelectorAll('#impresion img').length === 1 && window.__impreso === 1);
  ok(true, 'imprimir arma las páginas carta para la impresora');

  // Paginación por espacio real: la hoja se llena y el pie (totales, QR y firma) nunca queda solo
  const pags = await page.evaluate(() => [1, 17, 18, 26, 27, 40, 61].map(n => paginar(n).map(p => (p.hasta - p.desde) + (p.pie ? 'p' : '')).join(',')));
  ok(pags.join(' | ') === '1p | 17p | 17,1p | 25,1p | 26,1p | 26,14p | 26,34,1p', 'paginación que aprovecha la hoja: ' + pags.join(' | '));
  const sinQR = await page.evaluate(() => [21, 22].map(n => paginar(n, altoPie(false, '')).length).join());
  ok(sinQR === '1,2', 'sin catálogo caben 21 productos con el pie en la primera hoja');
  const cabe = await page.evaluate(() => [[false, 'https://catalogo.ejemplo.cl/productos'], [true, 'https://catalogo.ejemplo.cl/productos'], [true, '']].every(([ab, cat]) => {
    const pie = altoPie(ab, cat);
    return [1, 5, 17, 30, 60, 100].every(n => paginar(n, pie).every((pg, k, t) => {
      const fin = (k ? YN : Y1) + (pg.hasta - pg.desde) * FILA + (pg.pie ? pie : 0);
      return fin <= FONDO && (pg.hasta > pg.desde) && (pg.pie === (k === t.length - 1));
    }));
  }));
  ok(cabe, 'ninguna hoja se pasa del borde y toda hoja lleva productos');

  // Editar (admin) conservando precios
  await page.click('#gEditar');
  await page.waitForSelector('.editando');
  ok((await texto(page, '.editando')).includes('Editando Guía de Despacho N° 1'), 'editar carga la guía en la pestaña Nueva');
  ok(await page.locator('#nTipo button[disabled]').count() === 2, 'al editar no se puede cambiar el tipo');
  S.precios.find(x => x.lista === 'mayorista' && x.cod === '101').pre = 9900;   // subió el precio
  await page.click('#nItems .item .nom >> nth=0');
  await page.fill('#qCant', '2'); await page.press('#qCant', 'Enter');
  await page.click('#nGuardar');
  await page.waitForFunction(() => document.querySelector('#gPdf'));
  const p2 = S.llamadas.guia_guardar.slice(-1)[0].p;
  ok(p2.editar === true && p2.id === p1.id, 'la edición se envía con el mismo id');
  ok(S.guias[0].total === 2 * 9000 + 8400 - 600 && S.guias[0].numero === 1, 'la edición conserva el precio original y el número');
  ok(S.productos.find(x => x.id === 'pc').stock === 48, 'la edición ajusta el stock por la diferencia');
  await page.evaluate(() => cerrarVentana());

  // Consignación con abono
  await page.click('#nTipo button[data-v="consignacion"]');
  await page.click('#nDoc button[data-v="Boleta"]');
  await page.click('#nElegir'); await page.click('#ecMano');
  await page.fill('#cmNom', 'Cliente de paso'); await page.fill('#cmRut', '11.111.111-2'); await page.click('#cmOk');
  ok((await texto(page, '#cmAv')).includes('RUT no es válido'), 'RUT con dígito verificador malo: avisa');
  await page.fill('#cmRut', '111111111'); await page.click('#cmOk');
  ok((await texto(page, '#nCli')).includes('Cliente de paso') && (await texto(page, '#nCli')).includes('11.111.111-1') && (await texto(page, '#nCli')).includes('sin guardar'),
     'cliente escrito a mano (RUT con formato) sin guardarlo');
  await page.fill('#nQ', 'coca');
  ok((await page.locator('#nRes button').count()) === 1 && (await texto(page, '#nRes')).includes('consignación'), 'en Consignación busca en la lista consignación');
  await agregar(page, 'C1', 2);
  await page.fill('#nAbono', '5.000');
  ok((await texto(page, '#nTot')).includes('Abono') && (await texto(page, '#nbTot')) === '$14.000', 'abono: total = subtotal − abono');
  await page.fill('#nAbono', '50000');
  ok((await texto(page, '#nTot')).includes('no puede ser mayor'), 'abono mayor que el subtotal: avisa');
  await page.fill('#nAbono', '5000');
  await page.click('#nGuardar');
  await page.waitForFunction(() => document.querySelector('#gPdf'));
  const p3 = S.llamadas.guia_guardar.slice(-1)[0].p;
  ok(p3.tipo === 'consignacion' && p3.abono === 5000 && !p3.cliente.id && p3.cliente.nom === 'Cliente de paso', 'consignación con abono y cliente escrito a mano');
  ok((await texto(page, '.ventana h2')) === 'Consignación N° 1' && (await texto(page, '.ventana')).includes('Pendiente de pago'), 'Consignación N° 1 (correlativo propio), pendiente de pago');
  await page.click('#gPago');
  await page.waitForFunction(() => document.querySelector('.ventana') && document.querySelector('.ventana').textContent.includes('✅ Pagada'));
  ok(S.guias[1].pago === 'pagada', 'admin marca la consignación como pagada');
  ok(!(await visible(page, '#gEditar')), 'una consignación pagada no se edita');
  await page.evaluate(() => cerrarVentana());

  // Cambiar el tipo con productos que no aplican
  await page.click('#nTipo button[data-v="despacho"]');
  await page.click('#nTipo button[data-v="consignacion"]');
  await page.fill('#nQ', 'R1'); await page.press('#nQ', 'Enter'); await page.press('#qCant', 'Enter');
  await page.fill('#nQ', 'C1'); await page.press('#nQ', 'Enter'); await page.press('#qCant', 'Enter');
  await page.click('#nTipo button[data-v="despacho"]');
  ok((await texto(page, '.ventana')).includes('se quitarán 1 producto'), 'cambiar de tipo avisa qué productos se quitan');
  await page.click('#cfSi');
  ok((await page.locator('#nItems .item').count()) === 1 && (await texto(page, '#nItems')).includes('Envase'), 'se queda solo con el retorno (aplica a los dos tipos)');
  await page.click('#nDescartar'); await page.click('#cfSi');

  // Historial (admin ve todas)
  await page.click('#tabs button[data-t="historial"]');
  await page.waitForFunction(() => document.querySelectorAll('#hLista button[data-id]').length === 2);
  ok(!S.consultasGuias.slice(-1)[0].includes('us=eq'), 'admin ve el historial de todos');
  await page.selectOption('#hEst', 'pagada');
  ok((await page.locator('#hLista button[data-id]').count()) === 1, 'filtro: consignaciones pagadas');
  await page.selectOption('#hEst', '');
  ok(!(await page.isVisible('#hLimpiar')), 'sin filtros no aparece "Limpiar filtros"');
  await page.selectOption('#hDoc', 'Factura');
  const nFact = S.guias.filter(g => g.doc === 'Factura').length;
  ok((await page.locator('#hLista button[data-id]').count()) === nFact, 'filtro: solo Factura');
  await page.selectOption('#hDoc', '');
  await page.fill('#hDesde', '2026-12-10');
  ok((await page.locator('#hLista button[data-id]').count()) === 0, 'filtro por fecha: desde mañana no hay guías');
  await page.fill('#hHasta', '2026-12-09'); await page.fill('#hDesde', '2026-12-09');
  ok((await page.locator('#hLista button[data-id]').count()) === 2, 'filtro por fecha: hoy están las 2');
  await page.selectOption('#hEst', 'pagada'); await page.click('#hLimpiar');
  ok((await page.locator('#hLista button[data-id]').count()) === 2 && (await page.inputValue('#hDesde')) === '' && (await page.inputValue('#hEst')) === '', '"Limpiar filtros" deja todo como al principio');
  await page.click('#hLista button:has-text("Guía de Despacho N° 1")');
  await page.waitForSelector('#gAnular');
  await page.click('#gAnular'); await page.fill('#anMot', 'Cliente no recibió'); await page.click('#anOk');
  await page.waitForFunction(() => document.querySelector('.ventana .estado.mal'));
  ok(S.llamadas.guia_anular[0].p.mot === 'Cliente no recibió' && S.guias[0].estado === 'anulada', 'admin anula con motivo');
  ok(S.productos.find(x => x.id === 'pc').stock === 60 && S.productos.find(x => x.id === 'pf').stock === 12, 'anular devuelve el stock');
  ok(!(await visible(page, '#gEditar')) && !(await visible(page, '#gAnular')), 'una guía anulada no se edita ni se anula de nuevo');
  [baja] = await Promise.all([page.waitForEvent('download'), page.click('#gPdf')]);
  ok(baja.suggestedFilename() === 'Guia-Despacho-1-ANULADA.pdf', 'el PDF de una anulada lo dice en el nombre');
  await page.evaluate(() => cerrarVentana());

  // Muchos productos → varias páginas
  const muchos = [];
  for (let i = 0; i < 30; i++) { const cod = 'M' + i; S.precios.push({ lista: 'mayorista', cod, nom: 'Producto de prueba número ' + i + ' con un nombre bastante largo para cortar', pre: 1000 + i, pu: null, pack: 1, pid: null, del: false }); muchos.push({ lista: 'mayorista', cod, cant: 1 }); }
  const gm = guardarGuia(S, { id: 'g-muchos', tipo: 'despacho', doc: 'Boleta', us: 'adm1', abono: 0, cliente: { id: 'c2' }, items: muchos });
  await page.evaluate(id => abrirGuia(id), gm.id);
  await page.waitForSelector('#gPdf');
  ok((await page.locator('.hojas img').count()) === 2, '30 productos: 2 páginas carta');
  [baja] = await Promise.all([page.waitForEvent('download'), page.click('#gPdf')]);
  ok(paginasPDF(fs.readFileSync(await baja.path())) === 2, 'PDF de 2 páginas válido');
  await foto(page, '3-dos-paginas');
  await page.evaluate(() => cerrarVentana());

  // Clientes
  await page.click('#tabs button[data-t="clientes"]');
  ok((await page.locator('#clLista button').count()) === 2, 'lista de clientes');
  await page.click('#clNuevo'); await page.fill('#fcNom', 'almacén don pepe'); await page.click('#fcOk');
  await page.waitForFunction(() => document.getElementById('fcAv') && document.getElementById('fcAv').textContent);
  ok((await texto(page, '#fcAv')).includes('Ya existe un cliente'), 'no deja repetir el nombre del cliente');
  await page.fill('#fcNom', 'Botillería Luna'); await page.fill('#fcRut', '76.543.210-3'); await page.click('#fcOk');
  await page.waitForFunction(() => document.querySelectorAll('#clLista button').length === 3);
  ok((await texto(page, '#clLista')).includes('3 - Botillería Luna'), 'cliente nuevo con código correlativo');
  await page.click('#clLista button:has-text("Botillería")'); await page.click('#fcGuia');
  ok((await texto(page, '#nCli')).includes('Botillería Luna'), 'desde el cliente se empieza una guía nueva');
  await page.click('#nDescartar'); await page.click('#cfSi');

  // Precios (admin)
  await page.click('#tabs button[data-t="precios"]');
  await page.fill('#prQ', '102'); await page.click('#prL button');
  ok(await page.isChecked('#fpUnit') && (await page.inputValue('#fpPu')) === '1400', 'precio por unitario × pack');
  await page.fill('#fpPu', '2000');
  ok((await texto(page, '#fpCalc')).includes('$12.000') && (await texto(page, '#fpCalc')).includes('antes $8.400'), 'calcula el precio del pack y muestra el anterior');
  let dialogo = '';
  page.once('dialog', d => { dialogo = d.message(); d.dismiss(); });
  await page.click('#fpOk');
  await page.waitForFunction(() => document.getElementById('fpAv').textContent);
  ok(dialogo.includes('43%') && (await texto(page, '#fpAv')).includes('No se guardó'), 'cambio de más de 30 %: pide confirmar (y si no, no guarda)');
  page.once('dialog', d => d.accept());
  await page.click('#fpOk');
  await page.waitForFunction(() => !document.getElementById('fpOk'));
  const l = S.llamadas.guia_lista.slice(-1)[0].p;
  ok(l.confirmar === true && l.pu === 2000 && l.pack === 6 && l.pid === 'pf', 'confirmado: se guarda con unitario, pack y producto del inventario');
  ok((await texto(page, '#prL')).includes('$12.000'), 'la lista muestra el precio nuevo');
  await page.click('#prL button:has-text("Fanta")'); await page.click('#fpHist');
  await page.waitForFunction(() => document.querySelector('.ventana table'));
  ok((await texto(page, '.ventana table')).includes('$8.400') && (await texto(page, '.ventana table')).includes('$12.000'), 'historial de cambios de precio');
  await page.evaluate(() => cerrarVentana());
  await page.fill('#prQ', '');
  await page.click('#prNuevo'); await page.selectOption('#fpLista', 'oferta'); await page.fill('#fpCod', 'O9'); await page.fill('#fpNom', 'Pack fiesta');
  await page.uncheck('#fpUnit'); await page.fill('#fpPre', '15.990'); await page.click('#fpOk');
  await page.waitForFunction(() => !document.getElementById('fpOk'));
  ok(S.precios.find(x => x.cod === 'O9').pre === 15990, 'precio nuevo directo (sin unitario)');

  // Enlazar precios con productos del inventario
  ok((await texto(page, '#prSin')).includes('Sin enlazar (3)'), 'enlazar: cuenta los precios sin producto (sin contar Retorno)');
  ok((await texto(page, '#prAuto')).includes('(1)'), 'enlazar: propone 1 automático (mismo código y pack que uno enlazado)');
  await page.click('#prSin');
  ok((await page.locator('#prL button').count()) === 3 && (await texto(page, '#prCuenta')).includes('sin enlazar'), 'filtro "Sin enlazar" muestra solo esos');
  await page.click('#prAuto');
  ok((await texto(page, '#eaL')).includes('Coca Cola 1,5 L x6 oferta') && (await texto(page, '#eaL')).includes('Coca Cola 1,5 L'), 'automático: muestra el código y el producto');
  await foto(page, '7-enlazar-auto');
  await page.click('#eaOk'); await page.waitForFunction(() => !document.getElementById('eaOk'));
  const of = S.precios.find(x => x.lista === 'oferta' && x.cod === '101');
  ok(of.pid === 'pc' && of.pre === 8000 && of.pu === null && of.pack === 6, 'automático: enlaza sin cambiar el precio ni el pack');
  ok((await texto(page, '#prSin')).includes('Sin enlazar (2)') && (await page.locator('#prAuto.oculto').count()) === 1, 'después quedan 2 sin enlazar y no hay más automáticos');
  await page.click('#prL button:has-text("consignación")');
  ok((await visible(page, '#fpSug')) && (await texto(page, '#fpSug')).includes('Coca Cola 1,5 L'), 'sugiere el producto por el nombre');
  await foto(page, '8-enlazar-sugerencia');
  await page.fill('#fpPidQ', 'fanta');
  ok((await page.locator('#fpPid option').count()) === 2 && (await page.inputValue('#fpPid')) === 'pf', 'buscar producto: filtra la lista y elige el único que coincide');
  await page.click('#fpSug');
  ok((await page.inputValue('#fpPid')) === 'pc', 'tocar la sugerencia elige el producto');
  await page.click('#fpOk'); await page.waitForFunction(() => !document.getElementById('fpOk'));
  ok(S.precios.find(x => x.cod === 'C1').pid === 'pc', 'se guarda el enlace');
  await page.click('#prSin');
  await page.click('#prNuevo'); await page.selectOption('#fpLista', 'oferta'); await page.fill('#fpCod', '202'); await page.fill('#fpNom', 'Fanta 1,5 L x6');
  await page.fill('#fpPack', '6'); await page.uncheck('#fpUnit'); await page.fill('#fpPre', '8.000'); await page.click('#fpOk');
  await page.waitForFunction(() => !document.getElementById('fpOk'));
  await page.fill('#prQ', '102'); await page.click('#prL button:has-text("Mayorista")');
  ok((await visible(page, '#fpOtrasZ')) && (await texto(page, '#fpOtrasTxt')).includes('202'), 'ofrece enlazar el mismo producto en las otras listas (mismo nombre)');
  const antes = S.llamadas.guia_lista.length;
  await page.click('#fpOk'); await page.waitForFunction(() => !document.getElementById('fpOk'));
  ok(S.precios.find(x => x.lista === 'oferta' && x.cod === '202').pid === 'pf' && S.llamadas.guia_lista.length === antes + 2, 'al guardar enlaza también la otra lista');
  ok((await texto(page, '#toast')).includes('enlazado en 1 más'), 'avisa cuántos más enlazó');
  await page.fill('#prQ', '');

  // Informe
  await page.click('#tabs button[data-t="informe"]');
  await page.fill('#ifDesde', '2026-01-01'); await page.fill('#ifHasta', '2026-12-09'); await page.click('#ifVer');
  ok((await texto(page, '#toast')).includes('93 días') && !S.informe, 'informe: no deja pedir más de 93 días');
  await page.fill('#ifDesde', '2026-12-01'); await page.click('#ifVer');
  await page.waitForSelector('#ifR table');
  ok(S.informe.p_desde === '2026-12-01' && S.informe.p_hasta === '2026-12-09', 'informe con las fechas elegidas');
  ok((await texto(page, '#ifR')).includes('3 × 6') && (await texto(page, '#ifR')).includes('1 línea(s)'), 'informe con detalle por pack y líneas omitidas');
  await page.evaluate(() => { window.__copiado = null; navigator.clipboard.writeText = t => { window.__copiado = t; return Promise.resolve(); }; });
  await page.click('#ifCopiar');
  const copiado = await page.evaluate(() => window.__copiado);
  ok(copiado && copiado.split('\n').length === 2 && /\t\d+$/.test(copiado.split('\n')[0]), 'copiar lista: producto y unidades separados por tabulación');
  await page.click('#if7');
  await page.waitForFunction(() => document.getElementById('ifDesde').value !== '2026-12-01');
  ok(S.informe.p_hasta === hoyLocal() && (new Date(S.informe.p_hasta) - new Date(S.informe.p_desde)) / 86400000 === 7, 'botón 7 días pide el rango correcto');
  await page.click('#ifHoy');
  await page.waitForFunction(() => document.getElementById('ifDesde').value === document.getElementById('ifHasta').value);
  ok(S.informe.p_desde === hoyLocal() && S.informe.p_hasta === hoyLocal(), 'botón Hoy');
  [baja] = await Promise.all([page.waitForEvent('download'), page.click('#ifCsv')]);
  const csv = fs.readFileSync(await baja.path(), 'utf8');
  ok(csv.includes('Producto;Códigos;Unidades;Detalle') && csv.includes('"Fanta; ""light"""'), 'planilla CSV (con ; y comillas bien escapadas)');

  // Menú con el diseño de la Caja (Guías 1.13): cabecera con la inicial, secciones e íconos
  await page.click('#hMenu'); await page.waitForSelector('.menu-cab');
  ok((await texto(page, '.menu-cab .ini')) === 'C' && (await page.locator('.ventana button.mi svg.ico').count()) >= 9 && (await texto(page, '.ventana')).includes('Administración')
     && (await page.getAttribute('#hUsuario', 'data-ini')) === 'C', 'menú: diseño de la Caja (inicial, secciones e íconos) y usuario con su inicial');
  await foto(page, '9-menu');
  await page.click('.menu-cab .ib');
  // Ajustes del documento
  await page.click('#hMenu'); await page.click('#mAjustes');
  ok((await page.getAttribute('#ajNom', 'placeholder')) === 'Distribuidora Prueba', 'ajustes: lo vacío se toma del negocio');
  await page.fill('#ajNom', 'Comercial Ejemplo SpA'); await page.fill('#ajCat', 'canva.com/x'); await page.click('#ajOk');
  ok((await texto(page, '#ajAv')).includes('https'), 'el catálogo debe ser un enlace https');
  await page.fill('#ajCat', 'https://www.canva.com/catalogo'); await page.fill('#ajMin', '90'); await page.click('#ajOk');
  await page.waitForFunction(() => !document.getElementById('ajOk'));
  ok(S.upsertConfig && S.upsertConfig.conflicto === 'negocio_id' && /merge-duplicates/.test(S.upsertConfig.prefer) && !('negocio_id' in S.upsertConfig.cuerpo) && S.upsertConfig.cuerpo.edit_min === 90,
     'ajustes: se guardan (upsert sin negocio_id)');
  await page.evaluate(id => abrirGuia(id), p3.id);
  await page.waitForSelector('#gPdf');
  ok(await page.evaluate(() => emisor().nombre === 'Comercial Ejemplo SpA' && emisor().rut === '76.000.000-0'), 'el encabezado usa los datos de las guías y completa con los del negocio');
  // QR del catálogo en la guía: se lee con un lector real (ZXing, el mismo de la Caja)
  await page.addScriptTag({ path: path.join(RAIZ, 'pos', 'zxing.min.js') });
  const leido = await page.evaluate(async id => {
    const g = (hist || []).find(x => x.id === id) || guiaAbierta;
    const cv = (await paginasGuia(g)).slice(-1)[0];
    const lee = c => { try { return new ZXing.QRCodeReader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(c)))).getText(); } catch (e) { return 'ERROR ' + e; } };
    // recorta la zona del pie a la izquierda (bajo la tabla), donde va el QR, como lo vería la cámara del celular
    const pg = paginar((g.guia_items || []).length, altoPie(Number(g.abono), emisor().catalogo, filasGuia(g).length)).slice(-1)[0], n = pg.hasta - pg.desde, y0 = Math.round(((pg.desde ? YN : Y1) + n * FILA) * PT), r = document.createElement('canvas');
    r.width = Math.round(300 * PT); r.height = Math.round(130 * PT);
    r.getContext('2d').drawImage(cv, 0, y0, r.width, r.height, 0, 0, r.width, r.height);
    return lee(r);
  }, p3.id);
  ok(leido === 'https://www.canva.com/catalogo', 'la guía impresa trae el QR del catálogo y se puede leer' + (leido === 'https://www.canva.com/catalogo' ? '' : ': ' + leido));
  // el QR es idéntico, cuadro por cuadro, al que genera ZXing (con la misma máscara), en las 40 versiones
  const qrs = await page.evaluate(() => {
    const L = [1, 14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666, 711, 779, 857, 911, 997,
               1059, 1125, 1190, 1264, 1370, 1452, 1538, 1628, 1722, 1809, 1911, 1989, 2099, 2213];
    const ts = L.map(n => 'h'.repeat(n)).concat(['https://canva.link/uwonf9jsf0hobwp',
      'https://www.canva.com/design/DAFxyz123/view?utm_content=abc&utm_campaign=designshare&utm_medium=link']);
    return ts.filter(t => {
      const z = ZXing.QRCodeEncoder.encode(t, ZXing.QRCodeDecoderErrorCorrectionLevel.M, new Map()), mt = z.getMatrix(), n = mt.getWidth(), mio = qr(t, z.getMaskPattern(), z.getVersion().getVersionNumber());
      if (!mio || mio.length !== n) return true;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if ((mt.get(x, y) === 1) !== mio[y][x]) return true;
      return false;
    }).map(t => t.length);
  });
  ok(qrs.length === 0 && await page.evaluate(() => qr('h'.repeat(14)).length === 21 && qr('h'.repeat(15)).length === 25), 'QR: igual al de ZXing en las 40 versiones (corrección M) y usa el tamaño mínimo' + (qrs.length ? ': distintos ' + qrs.join(',') : ''));
  ok(await page.evaluate(() => qr('x'.repeat(2400)) === null), 'QR: un texto demasiado largo no rompe la guía (sale solo el enlace)');
  await page.evaluate(() => cerrarVentana());
  await page.click('#hMenu'); await page.click('#mCatalogo');
  ok((await texto(page, '.ventana')).includes('https://www.canva.com/catalogo'), 'catálogo: muestra el enlace');
  await page.evaluate(() => cerrarVentana());
  await page.click('#hMenu'); await page.click('#mAuditoria');
  await page.waitForFunction(() => document.querySelector('.ventana table'));
  ok((await texto(page, '.ventana table')).includes('guia creada'), 'auditoría');
  await page.evaluate(() => cerrarVentana());

  // Vendedor
  await page.click('#hMenu'); await page.click('#mUsuario');
  await pin(page, 'Herbet', '5555');
  await page.waitForSelector('#pApp:not(.oculto)');
  ok((await page.locator('.inicio button').count()) === 9 && await visible(page, '#iCobranza') && await visible(page, '#iRetiro') && !(await visible(page, '#iAjustes')) && !(await visible(page, '#iUsuarios')) && (await texto(page, '#iHistorial')).includes('Tus guías'),
     'vendedor: Inicio con Cobranza y Retiro de bodega, sin Usuarios, Datos de las guías ni Auditoría');
  await page.click('#iNueva');
  await page.click('#nDoc button[data-v="Factura"]');
  await page.click('#nElegir'); await page.click('#ecLista button >> nth=1');
  await agregar(page, '102', 1);
  await page.click('#nGuardar');
  await page.waitForFunction(() => document.querySelector('#gPdf'));
  ok(await visible(page, '#gEditar') && !(await visible(page, '#gAnular')) && !(await visible(page, '#gPago')), 'vendedor: puede editar su guía reciente, no anular');
  await page.evaluate(() => cerrarVentana());
  await page.click('#tabs button[data-t="historial"]');
  await page.waitForFunction(() => document.querySelectorAll('#hLista button[data-id]').length >= 1);
  ok(S.consultasGuias.slice(-1)[0].includes('us=eq.ven1') && (await page.locator('#hLista button[data-id]').count()) === 1, 'vendedor: el historial muestra solo sus guías');
  // Guía de otro: no la puede editar
  await page.evaluate(id => abrirGuia(id), gm.id);
  await page.waitForSelector('#gPdf');
  ok(!(await visible(page, '#gEditar')), 'vendedor: no edita guías de otros');
  await page.evaluate(() => cerrarVentana());
  // Guía propia vieja: pasó el plazo
  const propia = S.guias.find(g => g.us === 'ven1'); propia.t = new Date(Date.now() - 3 * 3600000).toISOString();
  await page.evaluate(id => abrirGuia(id), propia.id);
  await page.waitForSelector('#gPdf');
  ok(!(await visible(page, '#gEditar')), 'vendedor: pasado el plazo (90 min) ya no edita');
  await page.evaluate(() => cerrarVentana());
  await page.click('#tabs button[data-t="clientes"]');
  await page.click('#clLista button >> nth=0');
  ok(await page.isDisabled('#fcNom') && await page.isDisabled('#fcRut') && !(await page.isDisabled('#fcDir')) && !(await visible(page, '#fcBorrar')),
     'vendedor: en un cliente solo cambia dirección y teléfono');
  await page.fill('#fcTel', '977778888'); await page.click('#fcOk');
  await page.waitForFunction(() => !document.getElementById('fcOk'));
  ok(S.clientes[0].tel === '977778888', 'vendedor actualiza el teléfono');
  await page.click('#tabs button[data-t="precios"]');
  ok(!(await visible(page, '#prNuevo')), 'vendedor: ve los precios pero no los cambia');
  await page.click('#prL button >> nth=0');
  ok(!(await visible(page, '#fpOk')) && (await texto(page, '.ventana')).includes('Cambios de precio'), 'vendedor: al tocar un precio ve su historial');
  await page.evaluate(() => cerrarVentana());
  await page.click('#hMenu');
  ok(!(await visible(page, '#mAjustes')) && !(await visible(page, '#mSalir')), 'vendedor: sin ajustes ni cierre de sesión del negocio');
  await page.evaluate(() => cerrarVentana());
  await foto(page, '4-vendedor');

  ok(!errores.length, 'sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaSinLicencia(browser) {
  const S = nuevoServidor(); S.modulos = ['pos'];
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await conectar(page, S); await page.goto(URL_APP);
  await page.fill('#lCorreo', 'negocio@prueba.cl'); await page.fill('#lClave', 'clave123'); await page.click('#fLogin button');
  await page.waitForSelector('#pBloqueo:not(.oculto)');
  ok((await texto(page, '#bloqueoTxt')).includes('licencia de Guías'), 'sin licencia de Guías: bloquea y lo explica');
  await ctx.close();
}

async function pruebaSinInventario(browser) {
  const S = nuevoServidor(); S.modulos = ['guias'];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true }); const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pApp:not(.oculto)');
  await foto(page, '6-inicio-celular');
  await page.click('#iNueva');
  ok(!S.pidioProductos, 'sin inventario no pide productos');
  await page.fill('#nQ', 'coca');
  ok(!(await texto(page, '#nRes')).includes('Stock'), 'sin inventario no muestra stock');
  await page.click('#tabs button[data-t="precios"]'); await page.click('#prL button >> nth=0');
  ok(!(await visible(page, '#fpPid')), 'sin inventario no ofrece enlazar productos');
  await page.evaluate(() => cerrarVentana());
  await foto(page, '5-celular');
  ok(!errores.length, 'celular: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaUsuarios(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pApp:not(.oculto)');
  const av = () => texto(page, '#usAv');
  await page.click('#iUsuarios');
  await page.waitForSelector('#usL');
  await foto(page, '7-usuarios');
  const lista = await texto(page, '#usL');
  ok(lista.includes('Cristobal') && lista.includes('Herbet') && lista.includes('Vendedor') && lista.includes('Administrador'), 'usuarios: lista con roles');
  ok((await page.locator('#usL button[data-a="del"]').count()) === 1, 'usuarios: no puedes quitarte a ti mismo');
  // validaciones
  await page.fill('#usNom', 'herbet'); await page.fill('#usPin', '1111'); await page.fill('#usPin2', '1111'); await page.click('#usCrear');
  ok((await av()).includes('Ya existe'), 'usuarios: no repite nombres');
  await page.fill('#usNom', 'Pedro'); await page.fill('#usPin', '12'); await page.fill('#usPin2', '12'); await page.click('#usCrear');
  ok((await av()).includes('4 números'), 'usuarios: el PIN debe tener 4 números');
  await page.fill('#usPin', '2468'); await page.fill('#usPin2', '2469'); await page.click('#usCrear');
  ok((await av()).includes('no coinciden'), 'usuarios: los PIN deben coincidir');
  // crear vendedor
  await page.fill('#usPin2', '2468'); await page.click('#usCrear');
  await page.waitForFunction(() => document.querySelector('#usL').textContent.includes('Pedro'));
  const pedro = S.usuarios.find(u => u.nom === 'Pedro');
  ok(pedro && pedro.rol === 'empleado' && pedro.h === sha(pedro.id + ':2468') && pedro.del === false && pedro.u > 0, 'usuarios: crea un vendedor con PIN cifrado');
  // crear administrador
  await page.fill('#usNom', 'Ana'); await page.click('#usRol button[data-v="admin"]');
  await page.fill('#usPin', '1357'); await page.fill('#usPin2', '1357'); await page.click('#usCrear');
  await page.waitForFunction(() => document.querySelector('#usL').textContent.includes('Ana'));
  ok(S.usuarios.find(u => u.nom === 'Ana').rol === 'admin', 'usuarios: crea un administrador');
  // cambiar rol de Pedro a admin y de vuelta
  const btn = (a, id) => page.click('#usL button[data-a="' + a + '"][data-id="' + id + '"]');
  await btn('rol', pedro.id); await page.click('#cfSi');
  await page.waitForFunction(id => document.querySelector('#usL button[data-a="rol"][data-id="' + id + '"]')?.textContent.includes('vendedor'), pedro.id);
  ok(S.usuarios.find(u => u.id === pedro.id).rol === 'admin', 'usuarios: cambia el rol a administrador');
  // cambiar PIN de Pedro
  await btn('pin', pedro.id); await page.fill('#uePin', '9999'); await page.fill('#uePin2', '9999'); await page.click('#ueOk');
  await page.waitForSelector('#usL');
  ok(S.usuarios.find(u => u.id === pedro.id).h === sha(pedro.id + ':9999'), 'usuarios: cambia el PIN');
  // cambiar nombre
  await btn('nom', pedro.id); await page.fill('#ueNom', 'ana'); await page.click('#ueOk');
  ok((await texto(page, '#ueAv')).includes('Ya existe'), 'usuarios: al renombrar no repite nombres');
  await page.fill('#ueNom', 'Pedro Soto'); await page.click('#ueOk');
  await page.waitForSelector('#usL');
  ok(S.usuarios.find(u => u.id === pedro.id).nom === 'Pedro Soto', 'usuarios: cambia el nombre');
  // quitar a Ana
  const ana = S.usuarios.find(u => u.nom === 'Ana'), uAntes = ana.u;
  await btn('del', ana.id); await page.click('#cfSi');
  await page.waitForFunction(() => document.querySelector('#usL') && !document.querySelector('#usL').textContent.includes('Ana'));
  const anaS = S.usuarios.find(u => u.id === ana.id);
  ok(anaS.del === true && anaS.u > uAntes, 'usuarios: quitar envía del=true con u mayor');
  // el nuevo usuario aparece en la pantalla de PIN y entra
  await page.evaluate(() => cerrarVentana());
  await page.click('#hMenu'); await page.click('#mUsuario');
  const nombres = await texto(page, '#pinUsuarios');
  ok(nombres.includes('Pedro Soto') && !nombres.includes('Ana') && nombres.includes('Vendedor'), 'PIN: muestra el nuevo usuario, no el quitado, y dice "Vendedor"');
  await pin(page, 'Pedro Soto', '9999');
  await page.waitForSelector('#pApp:not(.oculto)');
  ok(await visible(page, '#iUsuarios'), 'el nuevo administrador entra con su PIN y ve Usuarios');
  // debe quedar un administrador: con Pedro, bajar a Cristobal funciona; luego Pedro no puede bajarse a sí mismo
  await page.click('#iUsuarios'); await page.waitForSelector('#usL');
  await btn('rol', 'adm1'); await page.click('#cfSi');
  await page.waitForFunction(() => document.querySelector('#usL button[data-a="rol"][data-id="adm1"]')?.textContent.includes('admin'));
  const subidas = S.subidasUs.length;
  await btn('rol', pedro.id);
  ok((await av()).includes('al menos un administrador') && S.subidasUs.length === subidas, 'usuarios: debe quedar al menos un administrador');
  ok(!(await visible(page, '#cfSi')), 'usuarios: no pide confirmar si no se puede');
  // con otro admin, Pedro se baja a sí mismo a vendedor
  await btn('rol', 'adm1'); await page.click('#cfSi');
  await page.waitForFunction(() => document.querySelector('#usL button[data-a="rol"][data-id="adm1"]')?.textContent.includes('vendedor'));
  await btn('rol', pedro.id); await page.click('#cfSi');
  await page.waitForFunction(() => !document.querySelector('#iUsuarios'));
  ok(JSON.parse(await page.evaluate(() => localStorage.getItem('guias.usr.v1'))).rol === 'empleado' && !(await visible(page, '#usL')),
     'usuarios: al bajarte a vendedor se actualiza tu sesión y desaparece Usuarios');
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
  for (let i = 1; i <= 4; i++) { await pin(page, 'Herbet', '0000'); await page.click('#pinVolver'); }
  await pin(page, 'Herbet', '0000');
  ok((await texto(page, '#pinAviso')).includes('espera'), 'PIN: al 5º intento malo pide esperar');
  await page.click('#pinVolver'); await pin(page, 'Herbet', '5555');
  ok((await texto(page, '#pinAviso')).includes('Demasiados intentos') && !(await visible(page, '#pApp')), 'PIN: mientras espera, ni el PIN correcto entra');
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)');
  await pin(page, 'Herbet', '5555');
  ok((await texto(page, '#pinAviso')).includes('Demasiados intentos'), 'PIN: recargar la página no borra la espera');
  ok((S.fallos || {}).ven1 === 5, 'PIN: los intentos los cuenta el servidor');
  S.fallos = {};   // pasó la espera en el servidor
  await page.evaluate(() => { const k = Object.keys(localStorage).find(x => x.endsWith('.pinf.v1')); const f = JSON.parse(localStorage.getItem(k)); f.hasta = Date.now() - 1; localStorage.setItem(k, JSON.stringify(f)); });
  await page.click('#pinVolver'); await pin(page, 'Herbet', '5555');
  await page.waitForSelector('#pApp:not(.oculto)');
  ok(await page.evaluate(() => !Object.keys(localStorage).some(x => x.endsWith('.pinf.v1'))), 'PIN: pasada la espera entra con el PIN correcto y se reinicia el contador');
  await page.click('#hMenu');
  ok(!(await page.locator('#mTodos').count()), 'un vendedor no ve "Cerrar sesión en todos los equipos"');
  await page.click('#mUsuario'); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pApp:not(.oculto)');
  await page.click('#hMenu'); await page.click('#mTodos'); await page.click('#cfSi');
  await page.waitForSelector('#pLogin:not(.oculto)');
  const salidas = S.salidas || [];
  ok(salidas.some(q => q.includes('scope=global')) && (await texto(page, '#lAviso')).includes('todos los equipos'), 'cerrar en todos: pide a Supabase cerrar todas las sesiones y vuelve al ingreso');
  ok(!errores.length, 'seguridad: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Etapa 3 de seguridad: PIN comprobado en el servidor y pase en cada acción (S.estricto: la base no acepta nada sin pase)
async function pruebaPinServidor(browser) {
  const S = nuevoServidor(); S.estricto = true;
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '0000');
  ok((await texto(page, '#pinAviso')).includes('Quedan 4') && S.fallos.adm1 === 1, 'PIN seguro: el servidor comprueba el PIN y cuenta el intento');
  await page.click('#pinVolver'); await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pApp:not(.oculto)');
  ok(await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('guias.pases.v1')); return !!(p.adm1 && p.adm1.pase); }), 'PIN seguro: guarda el pase del servidor');
  await page.click('#iNueva');
  await page.click('#nDoc button[data-v="Factura"]');
  await page.click('#nElegir'); await page.fill('#ecQ', 'pepe'); await page.click('#ecLista button');
  await page.click('#nListas button[data-v="mayorista"]');
  await agregar(page, '101', 1);
  await page.click('#nGuardar'); await page.waitForSelector('#gAnular');
  ok(S.guias.length === 1 && S.pases[S.pasesRecibidos.slice(-1)[0]] === 'adm1', 'modo estricto: la guía se guarda con el pase');
  await page.click('#gAnular'); await page.fill('#anMot', 'Prueba'); await page.click('#anOk');
  await page.waitForFunction(() => document.querySelector('.ventana .estado.mal'));
  ok(S.guias[0].estado === 'anulada' && S.pases[S.llamadas.guia_anular[0].p.pase] === 'adm1', 'modo estricto: anular va con el pase del administrador');
  await page.evaluate(() => cerrarVentana());
  await page.click('#hMenu'); await page.click('#mUsuarios'); await page.waitForSelector('#usL');
  await page.fill('#usNom', 'Pedro'); await page.fill('#usPin', '2468'); await page.fill('#usPin2', '2468'); await page.click('#usCrear');
  await page.waitForFunction(() => document.querySelector('#usL') && document.querySelector('#usL').textContent.includes('Pedro'));
  const pe = S.usuarios.find(u => u.nom === 'Pedro');
  ok(pe && pe.h === sha(pe.id + ':2468') && S.pases[S.subidasUs.slice(-1)[0].pase] === 'adm1', 'modo estricto: crear usuario con usuario_guardar y el pase del administrador');
  await page.evaluate(() => cerrarVentana());
  await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('guias.pases.v1')); p.adm1.expira = Date.now() - 1000; localStorage.setItem('guias.pases.v1', JSON.stringify(p)); });
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)');
  ok(true, 'pase vencido: al abrir Guías pide el PIN otra vez');
  ok(!errores.length, 'PIN seguro: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // Base sin la huella del PIN (etapa 4): lista con usuario_lista; sin internet solo entra quien ya entró en el equipo
  const S2 = nuevoServidor(); S2.sinHuella = true;
  const c2 = await browser.newContext(); const p2 = await c2.newPage();
  await conectar(p2, S2); await p2.goto(URL_APP);
  await ingresar(p2); await pin(p2, 'Cristobal', '1234'); await p2.waitForSelector('#pApp:not(.oculto)');
  ok(await p2.evaluate(() => usuarios.length > 0 && !usuarios.some(u => u.h)), 'sin huella: la lista viene sin la huella del PIN');
  S2.caido = true;
  await p2.click('#hMenu'); await p2.click('#mUsuario'); await pin(p2, 'Herbet', '5555');
  ok((await texto(p2, '#pinAviso')).includes('todavía no ha entrado'), 'sin huella y sin internet: quien nunca entró debe conectarse');
  await p2.click('#pinVolver'); await pin(p2, 'Cristobal', '1234'); await p2.waitForSelector('#pApp:not(.oculto)');
  ok(true, 'sin huella y sin internet: quien ya entró en el equipo puede entrar');
  await c2.close();
}

// Versión web sin internet (guias/sw.js) y programa de Windows (apps/guias-windows)
async function pruebaSinInternet(browser) {
  const http = require('http');
  const tipos = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
  const srv = http.createServer((q, r) => {
    let f = decodeURIComponent(q.url.split('?')[0]).replace(/^\/guias\//, '');
    if (!f || f.endsWith('/')) f += 'index.html';
    const ruta = path.join(RAIZ, 'guias', f);
    if (!ruta.startsWith(path.join(RAIZ, 'guias')) || !fs.existsSync(ruta)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'Content-Type': tipos[path.extname(ruta)] || 'application/octet-stream' }); r.end(fs.readFileSync(ruta));
  });
  await new Promise(res => srv.listen(0, '127.0.0.1', res));
  const base = 'http://127.0.0.1:' + srv.address().port + '/guias/';
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await ctx.route(SB + '/**', r => r.abort());
  await page.goto(base);
  ok(!(await page.evaluate(() => navigator.serviceWorker.getRegistrations().then(l => l.length))), 'sin internet: el trabajador solo se registra en https');
  await page.evaluate(() => navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready));
  await page.reload(); await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForTimeout(300);
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('#pLogin:not(.oculto)', { timeout: 8000 }).catch(() => {});
  const ver = await page.evaluate(() => typeof VERSION === 'string' ? VERSION : '');
  ok(/^1\.\d+$/.test(ver) && await visible(page, '#pLogin'), 'sin internet: Guías abre con la copia guardada (versión ' + ver + ')');
  ok(await page.evaluate(() => fetch('https://gljfxzqadxgyqexvbtcz.supabase.co/rest/v1/x').then(() => false).catch(() => true)), 'sin internet: Supabase no se sirve desde la copia');
  await ctx.setOffline(false);
  ok(!errores.length, 'sin internet: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close(); srv.close();
  // Programa de Windows: abre la web de Guías (no la Caja) y no pide permisos de más
  const W = path.join(RAIZ, 'apps', 'guias-windows');
  const ini = fs.readFileSync(path.join(W, 'www', 'index.html'), 'utf8');
  const conf = JSON.parse(fs.readFileSync(path.join(W, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const cap = JSON.parse(fs.readFileSync(path.join(W, 'src-tauri', 'capabilities', 'guias.json'), 'utf8'));
  ok(ini.includes("'https://cristobalncnc123-cmyk.github.io/EL_timonel/guias/'") && !/caja/i.test(ini), 'Windows: el programa abre la web de Guías');
  ok(conf.identifier !== 'app.eltimonel.caja' && conf.app.windows[0].title.includes('Guías') && conf.bundle.icon.includes('icons/icon.ico') &&
     fs.existsSync(path.join(W, 'src-tauri', 'icons', 'icon.ico')), 'Windows: nombre, identificador e ícono propios de Guías');
  ok(!cap.remote && cap.permissions.join() === 'core:default', 'Windows: la página web no recibe permisos especiales');
}

// IVA exento (precios brutos): Factura muestra Neto / IVA 19 % / Exento; Boleta solo el total
// Respaldo de datos (Guías 1.12): planilla Excel con todo, como la Caja
function leerXlsx(archivo) {
  return JSON.parse(require('child_process').execFileSync('python3', [path.join(RAIZ, 'tests', 'pos', 'leer_xlsx.py'), archivo]).toString());
}

// Tema (Guías 1.14, pedido del usuario): Automático (como el equipo) / Claro / Oscuro
// Volver a pedir el PIN (Guías 1.24, pedido del usuario): al abrir siempre (aunque el pase siga vigente), y al volver después de más de 1 minuto fuera
async function pruebaVolverPin(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pApp:not(.oculto)');
  await page.evaluate(() => { bor.obs = 'guía a medias'; guardarBorrador(); });
  const salirYVolver = seg => page.evaluate(seg => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    ocultaDesde = Date.now() - seg * 1000;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  }, seg);
  const enPin = () => page.evaluate(() => !document.getElementById('pPin').classList.contains('oculto') && usuario === null && localStorage.getItem(K.usr) === null);
  await salirYVolver(20);
  ok(!(await enPin()) && await page.isVisible('#pApp'), 'volver: después de 20 segundos fuera se sigue sin pedir el PIN');
  await salirYVolver(90);
  ok(await enPin(), 'volver: después de más de 1 minuto fuera pide el PIN otra vez');
  ok(await page.evaluate(() => JSON.parse(localStorage.getItem(K.bor)).obs === 'guía a medias'), 'volver: la guía a medias queda en el borrador');
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pApp:not(.oculto)');
  await page.evaluate(() => { const e = new Event('pageshow'); Object.defineProperty(e, 'persisted', { value: true }); window.dispatchEvent(e); });
  ok(await enPin(), 'volver: si el navegador la restaura de su memoria pide el PIN');
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pApp:not(.oculto)');
  await page.evaluate(() => { ultimoLatido = Date.now() - 120000; });
  await page.waitForTimeout(5600);
  ok(await enPin(), 'volver: si el equipo estuvo dormido pide el PIN');
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pApp:not(.oculto)');
  ok(await page.evaluate(() => !!paseDe(usuario.id)), 'volver: el pase sigue vigente');
  await page.reload(); await page.waitForSelector('#pPin:not(.oculto)');
  ok(await enPin(), 'volver: al abrir la app de nuevo pide el PIN aunque el pase siga vigente');
  ok(!errores.length, 'volver: sin errores' + (errores.length ? ': ' + errores.join(' | ') : ''));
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
// Autocompletar por RUT (Guías 1.26, pedido del usuario): con un RUT conocido se llenan solos los datos del cliente
async function pruebaRut(browser) {
  const S = nuevoServidor();
  S.guias.push({ id: 'gx', tipo: 'despacho', numero: 7, fecha: '2026-12-01', t: '2026-12-01T10:00:00Z', cli_nom: 'Ferretería Antigua', cli_cod: '', cli_rut: '11111111-1',
    cli_dir: 'Calle Uno 1', cli_tel: '922223333', cli_pago: 'Efectivo', total: 1000, estado: 'activa', pago: null, us: 'adm1', us_nom: 'Cristobal', doc: 'Boleta' });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pApp:not(.oculto)');
  await page.evaluate(() => irA('nueva')); await page.click('#nElegir'); await page.click('#ecMano');
  // un RUT guardado: se llenan nombre, dirección, teléfono y pago, y ofrece usar el cliente guardado
  await page.fill('#cmRut', '12345678-5'); await page.waitForSelector('#cmSug .rut-sug');
  ok((await page.textContent('#cmSug')).includes('1 - Almacén Don Pepe') && await page.inputValue('#cmNom') === 'Almacén Don Pepe' && await page.inputValue('#cmDir') === 'Los Aromos 123' &&
    await page.inputValue('#cmTel') === '911112222' && await page.inputValue('#cmPago') === 'Crédito', 'rut: con un RUT guardado se llenan solos nombre, dirección, teléfono y pago');
  await page.click('#cmSugUsar');
  ok(await page.evaluate(() => bor.cliente && bor.cliente.id === 'c1') && (await page.textContent('#nCli')).includes('Almacén Don Pepe'), 'rut: "Usar este cliente" pone el cliente guardado en la guía');
  // lo que ya estaba escrito no se borra
  await page.click('#nCambiarCli'); await page.click('#ecMano');
  await page.fill('#cmNom', 'Don Pepe sucursal 2'); await page.fill('#cmRut', '12.345.678-5'); await page.waitForSelector('#cmSug .rut-sug');
  ok(await page.inputValue('#cmNom') === 'Don Pepe sucursal 2' && await page.inputValue('#cmDir') === 'Los Aromos 123', 'rut: no cambia lo que ya escribiste (otra sucursal), llena el resto');
  // un RUT mal escrito no busca
  await page.fill('#cmRut', '12345678-9'); await page.waitForTimeout(300);
  ok(!(await page.$('#cmSug .rut-sug')), 'rut: un RUT inválido no muestra nada');
  await page.click('#ventanaIn button:has-text("Cancelar")');
  // un RUT de una guía anterior (cliente sin guardar): se llena con esa guía
  await page.click('#nCambiarCli'); await page.click('#ecNuevo');
  await page.fill('#fcNom', ''); await page.fill('#fcRut', '11.111.111-1'); await page.waitForSelector('#fcSug .rut-sug');
  ok((await page.textContent('#fcSug')).includes('Guía de Despacho N° 7') && await page.inputValue('#fcNom') === 'Ferretería Antigua' && await page.inputValue('#fcDir') === 'Calle Uno 1',
    'rut: si no está guardado, toma los datos de la guía más reciente con ese RUT');
  ok(S.consultasGuias.some(x => x.includes('cli_rut=in.')), 'rut: busca el RUT en la nube con y sin puntos');
  await page.click('#fcOk'); await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(S.clientes.some(c => c.nom === 'Ferretería Antigua' && c.dir === 'Calle Uno 1') && await page.evaluate(() => bor.cliente && bor.cliente.nom === 'Ferretería Antigua'), 'rut: guardar el cliente nuevo con esos datos y usarlo en la guía');
  // elegir cliente: RUT + Enter
  await page.click('#nCambiarCli'); await page.fill('#ecQ', '12345678-5'); await page.press('#ecQ', 'Enter');
  ok(await page.evaluate(() => bor.cliente && bor.cliente.id === 'c1'), 'rut: en Elegir cliente, el RUT + Enter lo elige');
  // en Clientes: "Cliente nuevo" con un RUT guardado ofrece abrir ese cliente
  await page.evaluate(() => irA('clientes')); await page.click('#clNuevo');
  await page.fill('#fcRut', '123456785'); await page.waitForSelector('#fcSug .rut-sug'); await page.click('#fcSugUsar');
  ok((await page.textContent('#ventanaIn h2')).includes('Cliente 1'), 'rut: en Clientes abre la ficha del cliente que ya existe');
  ok(!errores.length, 'rut: sin errores' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}
async function pruebaTema(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pApp:not(.oculto)');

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
  await page.reload(); await page.waitForFunction(() => document.documentElement.dataset.tema);
  ok(await tema() === 'oscuro', 'tema: lo elegido con la versión anterior se mantiene');
  ok(!errores.length || console.log(errores), 'tema: sin errores en la página');
  await ctx.close();
}

async function pruebaRespaldo(browser) {
  const items = Array.from({ length: 1200 }, (_, i) => ({ negocio_id: 'n1', guia_id: 'g' + Math.floor(i / 3), n: i % 3, cod: '101', nom: 'Coca Cola 1,5 L x6', cant: 2, pre: 9000 }));
  const D = {
    guias: Array.from({ length: 400 }, (_, i) => ({ negocio_id: 'n1', id: 'g' + i, numero: i + 1, tipo: 'despacho', doc: 'Factura', cliente: 'Almacén "Don José" & Cía', total: 54000, fecha: '2026-12-15' })),
    guia_items: items, clientes: [{ negocio_id: 'n1', id: 'c1', nom: 'Almacén Doña Rosa', rut: '07.654.321-K', cod: '0012' }],
    guia_precios: [{ negocio_id: 'n1', lista: 'mayorista', cod: '101', nom: 'Coca Cola 1,5 L x6', pre: 9000, pack: 6, exento: false }],
    negocios: [{ id: 'n1', nombre: 'Distribuidora Prueba', logo: 'data:image/png;base64,' + 'A'.repeat(30000) }]
  };
  const S = nuevoServidor(), pedidos = [];
  const servir = async (page, opciones) => {
    await page.route(SB + '/rest/v1/**', async route => {
      const url = new URL(route.request().url());   // solo las lecturas del respaldo (orden por columnas, sin .asc/.desc)
      if (!url.searchParams.has('offset') || /\./.test(url.searchParams.get('order') || '')) return route.fallback();
      const tabla = url.pathname.split('/').pop(), desde = +url.searchParams.get('offset'), lim = +url.searchParams.get('limit');
      pedidos.push(tabla + '@' + desde + ' ' + url.searchParams.get('order'));
      if (opciones && opciones.caido) return route.abort('internetdisconnected');
      if (['ventas', 'venta_items', 'pos_cierres', 'caja_movs', 'pos_cajas', 'pos_botones'].includes(tabla)) return route.fulfill({ status: 403, contentType: 'application/json', body: '{"message":"permission denied"}' });
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify((D[tabla] || []).slice(desde, desde + lim)) });
    });
  };
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await servir(page); await page.goto(URL_APP); await ingresar(page);
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pApp:not(.oculto)');
  ok(await visible(page, '#iRespaldo') && (await texto(page, '#iRespaldo')).includes('Hacer un respaldo'), 'respaldo: sin ninguno hecho, el Inicio (admin) invita a hacer el primero');
  ok(pedidos.length === 0, 'respaldo: la primera vez no se descarga solo');
  await page.click('#hMenu'); ok(await visible(page, '#mRespaldo'), 'respaldo: en el Menú');
  await page.click('#mRespaldo'); await page.waitForSelector('#rAhora');
  ok((await texto(page, '#rEst')).includes('Todavía no se ha hecho') && await page.inputValue('#rCada') === 'semana', 'respaldo: dice que no hay ninguno y parte "cada semana"');
  await foto(page, 'respaldo');
  const [desc] = await Promise.all([page.waitForEvent('download'), page.click('#rAhora')]);
  const archivo = path.join(require('os').tmpdir(), 'respaldo-guias.xlsx'); await desc.saveAs(archivo);
  const hoy = await page.evaluate(() => hoyISO());
  ok(desc.suggestedFilename() === 'Respaldo-ElTimonel-' + hoy + '.xlsx', 'respaldo: archivo Respaldo-ElTimonel-AAAA-MM-DD.xlsx');
  await page.waitForFunction(() => /Listo/.test(document.getElementById('rAvance').textContent));
  ok(pedidos.filter(p => p.startsWith('guia_items@')).join() === 'guia_items@0 guia_id,n,guia_items@1000 guia_id,n', 'respaldo: lee por partes de 1000 filas con orden fijo');
  let x = null; try { x = leerXlsx(archivo); } catch (e) { console.log(String(e.stderr || e)); }
  ok(!!x, 'respaldo: la planilla se abre con un lector de Excel (openpyxl)');
  if (x) {
    ok(x.hojas[0] === 'Resumen' && x.hojas[1] === 'Guías' && ['Detalle de guías', 'Clientes', 'Precios de guías', 'Usuarios', 'Productos', 'Negocio'].every(h => x.hojas.includes(h)),
       'respaldo: Resumen y luego las guías, clientes, precios, usuarios y productos');
    ok(!x.hojas.includes('Ventas'), 'respaldo: lo que este negocio no tiene (Caja) se salta sin cortar el respaldo');
    const res = x.datos.Resumen.map(f => f.join(' | ')).join('\n');
    ok(res.includes('Respaldo de | Distribuidora Prueba\n') && res.includes('Hecho por | Cristobal') && res.includes('Guías El Timonel versión') && res.includes('Detalle de guías | 1200') && res.includes('No incluidas') || console.log(res),
       'respaldo: el Resumen dice de quién, quién lo hizo, filas por hoja y lo que no se incluyó');
    ok(x.datos['Detalle de guías'].length === 1201, 'respaldo: todas las filas del detalle');
    const cl = x.datos.Clientes; ok(cl[1].includes('07.654.321-K') && cl[1].includes('0012'), 'respaldo: RUT y códigos como texto (con sus ceros)');
    ok(x.datos.Guías[1].includes('Almacén "Don José" & Cía'), 'respaldo: acentos y signos');
    ok(!x.datos.Negocio[0].includes('logo'), 'respaldo: el logo no va en la planilla');
    ok(!x.datos.Usuarios[0].some(c => /^(h|pin|pase)$/.test(c)), 'respaldo: usuarios sin PIN ni pases');
    ok(x.negrita.Guías && x.fijo.Guías === 'A2' && x.comprimido, 'respaldo: encabezado en negrita y fijo, comprimida');
  }
  await page.evaluate(() => cerrarVentana()); await page.click('#tabs button[data-t="inicio"]').catch(() => page.evaluate(() => irA('inicio')));
  ok(!(await page.$('#iRespaldo')), 'respaldo: hecho el respaldo, el aviso sale del Inicio');
  // Automático en el PC: pasada la semana se descarga solo al entrar un administrador
  await page.evaluate(() => { const r = respInfo(); r.t = Date.now() - 8 * 864e5; guardar(K_RESP, r); });
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); }); pedidos.length = 0;
  const auto = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
  await pin(page, 'Cristobal', '1234');
  const d2 = await auto;
  ok(!!d2 && d2.suggestedFilename().endsWith('.xlsx'), 'respaldo automático (PC): pasada la semana se descarga solo al entrar el administrador');
  await page.waitForFunction(() => /Respaldo automático guardado/.test(document.getElementById('toast').textContent)).catch(() => {});
  ok(await page.evaluate(() => Date.now() - respInfo().t < 60000), 'respaldo automático: queda anotado');
  // Vendedor: no lo ve ni lo descarga
  await page.evaluate(() => { const r = respInfo(); r.t = Date.now() - 8 * 864e5; guardar(K_RESP, r); });
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); mostrarPin(); }); pedidos.length = 0;
  await pin(page, 'Herbet', '5555'); await page.waitForSelector('#pApp:not(.oculto)'); await esperar(300);
  await page.click('#hMenu');
  ok(!(await page.$('#mRespaldo')) && !(await page.$('#iRespaldo')) && pedidos.length === 0, 'respaldo: un vendedor no lo ve y no se descarga con él');
  await page.evaluate(() => cerrarVentana());
  // Sin internet: avisa
  await page.evaluate(() => { usuario = null; localStorage.removeItem(K.usr); const r = respInfo(); r.cada = 'nunca'; guardar(K_RESP, r); mostrarPin(); });
  await pin(page, 'Cristobal', '1234'); await page.waitForSelector('#pApp:not(.oculto)');
  ok(!(await page.$('#iRespaldo')), 'respaldo: con "Solo cuando lo pida" no hay aviso');
  await page.unrouteAll({ behavior: 'ignoreErrors' }); await conectar(page, S); await servir(page, { caido: true });
  await page.click('#hMenu'); await page.click('#mRespaldo'); await page.click('#rAhora');
  await page.waitForFunction(() => /internet/.test(document.getElementById('toast').textContent)).catch(() => {});
  ok((await texto(page, '#toast')).includes('Necesitas internet para hacer el respaldo') && await page.isEnabled('#rAhora'), 'respaldo: sin internet avisa y se puede reintentar');
  ok(errores.length === 0, 'respaldo: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Marca (Guías 1.22, pedido del usuario): color y mensaje de temporada del negocio (los comparte con la Caja), en la app y en el PDF
async function pruebaMarca(browser) {
  const S = nuevoServidor();
  Object.assign(S.negocio, { color: null, temp_msg: null, temp_desde: null, temp_hasta: null });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pApp:not(.oculto)');
  const acc = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--acc').trim());
  ok(await acc() === '#0f766e', 'marca: sin color propio Guías usa su turquesa');
  await page.click('#iAjustes'); await page.waitForSelector('#mcCols');
  await page.click('#mcCols [data-c="#15803d"]'); await page.click('#mcPres [data-p="2"]');
  ok(/aniversario/.test(await page.inputValue('#mcMsg')), 'marca: en Datos de las guías se elige el color y el mensaje');
  await page.fill('#mcDesde', '2026-12-01'); await page.fill('#mcHasta', '2026-12-31');   // la guía de prueba es del 09-12-2026
  await foto(page, '30-marca');
  await page.click('#ajOk'); await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(S.negocio.color === '#15803d' && /aniversario/.test(S.negocio.temp_msg) && S.patchesNegocio === 1, 'marca: se guardan en el negocio (los ve también la Caja)');
  ok(await acc() === '#15803d', 'marca: la app toma el color');
  await page.click('#iAjustes'); await page.waitForSelector('#mcCols'); await page.click('#ajOk');
  await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(S.patchesNegocio === 1, 'marca: guardar sin cambios no vuelve a escribir el negocio');
  // Guía: el PDF lleva el nombre con el color y el mensaje abajo
  await page.click('#iNueva');
  await page.click('#nDoc button[data-v="Boleta"]');
  await page.click('#nElegir'); await page.click('#ecLista button >> nth=0');
  await page.click('#nListas button[data-v="mayorista"]');
  await agregar(page, '101', 1);
  await page.click('#nGuardar'); await page.waitForFunction(() => document.querySelector('#gPdf'));
  const px = await page.evaluate(async () => {
    const cv = (await paginasGuia(guiaAbierta))[0], x = cv.getContext('2d'), k = cv.width / 612;
    const verde = (y0, y1) => { const d = x.getImageData(0, Math.round(y0 * k), cv.width, Math.round((y1 - y0) * k)).data; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 90 && d[i + 1] > 90 && d[i + 2] < 100 && d[i + 1] - d[i] > 40) n++; return n; };
    return { nombre: verde(36, 56), pie: verde(760, 778) };
  });
  ok(px.nombre > 200 && px.pie > 200 || console.log(px), 'marca: en el PDF el nombre y el mensaje de temporada van con el color');
  await foto(page, '31-marca-guia');
  ok(await page.evaluate(() => temporada(guiaAbierta.fecha) !== '' && temporada('2000-01-01') === ''), 'marca: el mensaje sale solo en las fechas elegidas');
  ok(errores.length === 0, 'marca: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

async function pruebaExento(browser) {
  const S = nuevoServidor();
  S.productos.find(x => x.id === 'pf').exento = true;                     // Fanta exenta (lo marcó la Caja o el Inventario)
  S.productos.find(x => x.id === 'pc').exento = false;
  S.precios.push({ lista: 'mayorista', cod: 'C9', nom: 'Cigarros', pre: 5000, pu: null, pack: 1, pid: null, exento: true, del: false });
  S.precios.find(x => x.lista === 'mayorista' && x.cod === '101').exento = true;   // enlazado a un producto afecto: manda el producto
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const page = await ctx.newPage();
  const errores = []; page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP);
  await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#pApp:not(.oculto)');
  await page.click('#iNueva');
  await page.click('#nDoc button[data-v="Factura"]');
  await page.click('#nElegir'); await page.click('#ecLista button >> nth=0');
  await page.click('#nListas button[data-v="mayorista"]');
  await agregar(page, '101', 1); await agregar(page, '102', 1); await agregar(page, 'C9', 1);
  const it = await texto(page, '#nItems'), tot = await texto(page, '#nTot');
  ok((it.match(/\(E\) Exento/g) || []).length === 2, 'los productos exentos se marcan (E) en la guía (2 de 3)');
  // 9.000 afecto (bruto) + 8.400 + 5.000 exentos: neto = round(9.000 / 1,19) = 7.563, IVA = 1.437
  ok(tot.includes('Neto$7.563') && tot.includes('IVA 19 %$1.437') && tot.includes('Exento$13.400') && tot.includes('Total$22.400'),
     'Factura: Neto, IVA 19 % (incluido en el precio) y Exento' + (tot.includes('Neto$7.563') ? '' : ': ' + tot));
  ok(tot.includes('Precios con IVA incluido'), 'Factura: aclara que los precios son con IVA');
  await page.click('#nDoc button[data-v="Boleta"]');
  ok(!(await texto(page, '#nTot')).includes('Neto'), 'Boleta: solo el total, sin desglose');
  await page.click('#nDoc button[data-v="Factura"]');
  await foto(page, '13-factura-iva');
  await page.click('#nGuardar');
  await page.waitForFunction(() => document.querySelector('#gPdf'));
  const g = S.guias.slice(-1)[0];
  ok(g.exento === 13400 && g.guia_items.map(i => i.exento).join() === 'false,true,true', 'la base guarda el exento de la guía y de cada línea');
  const f = await page.evaluate(() => filasGuia(guiaAbierta).map(x => x.join(' ')).join(' | '));
  ok(f === 'Neto $7.563 | IVA 19 % $1.437 | Exento $13.400 | TOTAL $22.400', 'PDF de la Factura con el desglose: ' + f);
  ok(await page.evaluate(() => { const g = guiaAbierta, pie = altoPie(0, emisor().catalogo, filasGuia(g).length); return pie > altoPie(0, emisor().catalogo) && paginar(20, pie).every(p => p.hasta > p.desde); }),
     'el pie de la Factura es más alto y ninguna hoja queda sin productos');
  await foto(page, '14-factura-pdf');
  const fb = await page.evaluate(() => filasTotales('Boleta', 1000, 0, 1000, 500).map(x => x[0]).join());
  ok(fb === 'TOTAL', 'PDF de Boleta: solo TOTAL');
  const fa = await page.evaluate(() => filasTotales('Factura', 20650, 6650, 14000, 12000).map(x => x.join(' ')).join(' | '));
  ok(fa === 'Subtotal $20.650 | Abono −$6.650 | Neto $1.681 | IVA 19 % $319 | Exento $12.000 | TOTAL $14.000', 'consignación con abono: desglose del total ' + fa);
  await page.evaluate(() => cerrarVentana());
  // Precios: casilla Exento de IVA
  await page.click('#tabs button[data-t="precios"]');
  const abrir = async (lista, cod) => { await page.evaluate(([l, c]) => formPrecio(precios.find(x => x.lista === l && x.cod === c)), [lista, cod]); await page.waitForSelector('#fpEx'); };
  await abrir('mayorista', 'C9');
  ok(await page.evaluate(() => $('fpEx').checked && !$('fpEx').disabled), 'precio sin producto: la casilla Exento se puede marcar');
  await page.evaluate(() => cerrarVentana());
  await abrir('mayorista', '102');
  ok(await page.evaluate(() => $('fpEx').checked && $('fpEx').disabled && $('fpExNota').textContent.includes('Fanta')), 'enlazado: el exento lo define el producto (casilla fija)');
  await page.selectOption('#fpPid', '');
  ok(await page.evaluate(() => !$('fpEx').disabled), 'al desenlazar se puede cambiar');
  await page.evaluate(() => cerrarVentana());
  await abrir('oferta', '101');
  await page.check('#fpEx'); await page.click('#fpOk');
  await page.waitForFunction(() => document.getElementById('ventana').classList.contains('oculto'));
  ok(S.llamadas.guia_lista.slice(-1)[0].p.exento === true && S.precios.find(x => x.lista === 'oferta' && x.cod === '101').exento === true, 'guardar el precio envía Exento de IVA');
  ok((await texto(page, '#prL')).includes('Exento de IVA'), 'la lista de precios muestra cuáles son exentos');
  ok(!errores.length, 'IVA: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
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
  ok(/No se pudo descargar/.test(await texto(page, '#avTx')) && await visible(page, '#avNav') && (await page.getAttribute('#avNav', 'href')).endsWith('/descargar/?app=guias'),
     'actualizar sola: sin internet avisa, deja reintentar y ofrece el navegador');
  await page.tap('#avOk');
  await page.waitForFunction(() => /Abrir instalador/.test(document.getElementById('avOk').textContent));
  const ev = await page.evaluate(() => window.__ev);
  ok(ev.includes('bajar https://github.com/cristobalncnc123-cmyk/EL_timonel/releases/download/guias-android/ElTimonel-Guias.apk > file:///data/user/0/app/cache/ElTimonel-Guias.apk con avance'),
     'actualizar sola: baja el APK publicado a la memoria de la app');
  ok(ev.includes('abrir file:///data/user/0/app/cache/ElTimonel-Guias.apk application/vnd.android.package-archive'), 'actualizar sola: abre el instalador de Android con el APK');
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
// Demostración (igual que la Caja): ?demo=1, días que quedan y bloqueo a los 15 días
async function pruebaDemo(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP + '?demo=1');
  await page.waitForSelector('#pPin:not(.oculto)');
  ok(S.demoEntradas === 1 && await page.evaluate(() => esDemo()) && (await texto(page, '#pinDemo')).includes('quedan 15 días'), 'demo guías: ?demo=1 entra sola y avisa los días');
  await pin(page, 'Cristobal', '1234');
  await page.click('#hMenu'); await page.waitForSelector('.menu-cab');
  ok(!(await page.isVisible('#mTodos')) && (await texto(page, '#mSalir')).includes('Salir de la demostración'), 'demo guías: sin "cerrar sesión en todos los equipos"');
  await page.evaluate(() => guardar(K.demo, { ini: Date.now() - 15 * 864e5 - 1000 }));
  await page.goto(URL_APP + '?demo=1'); await page.waitForSelector('#pBloqueo:not(.oculto)');
  ok((await texto(page, '#bloqueoTit')) === 'Tu prueba terminó' && (await page.getAttribute('#demoWsp', 'href')).includes('wa.me/56932973931') && S.demoEntradas === 1,
     'demo guías: a los 15 días se bloquea, ofrece contratar y no vuelve a entrar');
  await page.click('#demoCuenta'); await page.waitForSelector('#pLogin:not(.oculto)');
  await ingresar(page); await page.goto(URL_APP + '?demo=1'); await page.waitForSelector('#pPin:not(.oculto)');
  ok(await page.evaluate(() => !esDemo()) && S.demoEntradas === 1, 'demo guías: una cuenta real abierta no se cambia por la demo');
  ok(!errores.length || console.log(errores), 'demo guías: sin errores en la página');
  await ctx.close();
}

async function pruebaCobranza(browser) {
  // Cobranza de consignaciones (Guías 1.20): pendientes por cliente, más de 30 días, marcar pagada y estado de cuenta por WhatsApp
  const S = nuevoServidor();
  const hoy = new Date(), f = n => { const d = new Date(hoy); d.setDate(d.getDate() - n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const base = { tipo: 'consignacion', estado: 'activa', t: new Date().toISOString(), doc: 'Factura', guia_items: [], subtotal: 0, abono: 0, exento: 0, us: 'adm1', us_nom: 'Cristobal' };
  S.guias.push(Object.assign({}, base, { id: 'g1', numero: 1, fecha: f(45), cli_id: 'c1', cli_nom: 'Almacén Don Pepe', cli_tel: '911112222', total: 30000, pago: 'pendiente' }),
    Object.assign({}, base, { id: 'g2', numero: 2, fecha: f(5), cli_id: 'c1', cli_nom: 'Almacén Don Pepe', cli_tel: '911112222', total: 20000, pago: 'pendiente' }),
    Object.assign({}, base, { id: 'g3', numero: 3, fecha: f(10), cli_id: 'c2', cli_nom: 'Minimarket Sol', cli_tel: '', total: 15000, pago: 'pendiente', us: 'ven1', us_nom: 'Herbet' }),
    Object.assign({}, base, { id: 'g4', numero: 4, fecha: f(60), cli_id: 'c2', cli_nom: 'Minimarket Sol', total: 99000, pago: 'pagada' }),
    Object.assign({}, base, { id: 'g5', numero: 5, fecha: f(70), cli_id: 'c2', cli_nom: 'Minimarket Sol', total: 88000, pago: 'pendiente', estado: 'anulada' }),
    Object.assign({}, base, { id: 'g6', numero: 1, tipo: 'despacho', fecha: f(80), cli_id: 'c1', cli_nom: 'Almacén Don Pepe', total: 77000, pago: null }));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__abiertas = []; window.open = u => { window.__abiertas.push(u); return null; }; });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => irA('inicio')); await page.click('#iCobranza'); await page.waitForSelector('#coLista');
  ok((await texto(page, '#coTot')) === '$65.000', 'cobranza: suma solo las consignaciones activas pendientes ($65.000)');
  ok((await texto(page, '#coViejo')) === '45 días', 'cobranza: "La más antigua" es la de más días (45)');
  const filas = await page.$$eval('#coLista button[data-k]', b => b.map(x => x.textContent));
  ok(filas.length === 2 && filas[0].includes('Almacén Don Pepe') && filas[0].includes('2 consignaciones') && filas[0].includes('$50.000') && filas[0].includes('hace 45 días'),
    'cobranza: agrupa por cliente, el que más debe primero, con la más antigua');
  ok(filas[0].includes('Más de 30 días') && !filas[1].includes('Más de 30 días'), 'cobranza: marca a quien tiene algo con más de 30 días');
  await page.click('#coFil [data-v="1"]');
  ok((await page.$$('#coLista button[data-k]')).length === 1, 'cobranza: el filtro "Más de 30 días" deja solo esos clientes');
  await page.click('#coFil [data-v="0"]');
  await page.click('#coLista button[data-k="c1"]'); await page.waitForSelector('#coGuias');
  ok((await texto(page, '#coDebe')) === '$50.000' && (await page.$$('#coGuias .cob-g')).length === 2, 'cobranza: el cliente muestra lo que debe y sus consignaciones');
  await page.click('#coWsp');
  const m = decodeURIComponent(((await page.evaluate(() => __abiertas[0])) || '').split('text=')[1] || '');
  ok((await page.evaluate(() => __abiertas[0])).startsWith('https://wa.me/56911112222?text=') && m.includes('N° 1 del') && m.includes('$30.000') && m.includes('Total: $50.000'),
    'cobranza: el estado de cuenta por WhatsApp va al teléfono del cliente con cada consignación y el total');
  await page.click('#coGuias [data-pag="g1"]'); await page.waitForSelector('#cfSi'); await page.click('#cfSi');
  await page.waitForFunction(() => document.getElementById('coDebe') && document.getElementById('coDebe').textContent === '$20.000');
  ok(S.guias.find(g => g.id === 'g1').pago === 'pagada' && S.llamadas.guia_pago.slice(-1)[0].p.pagada === true, 'cobranza: "Pagada" marca la consignación en la base y la saca de la lista');
  await page.click('#coVolver');
  ok((await texto(page, '#coTot')) === '$35.000', 'cobranza: "Volver" muestra el total actualizado');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'cobranza: no se sale de la pantalla');
  await page.evaluate(() => cerrarVentana());
  // Vendedor (Guías 1.37): ve TODAS las consignaciones por pagar, también las que hizo otro, pero sin "Pagada"
  await page.evaluate(() => { usuario = null; mostrarPin(); }); await pin(page, 'Herbet', '5555');
  await page.evaluate(() => abrirCobranza()); await page.waitForSelector('#coLista');
  ok(!S.consultasGuias.slice(-1)[0].includes('us=eq') && (await texto(page, '#coTot')) === '$35.000' && (await texto(page, '#coLista')).includes('Almacén Don Pepe') && (await texto(page, '.v-intro')).includes('de todos los vendedores'),
    'cobranza: el vendedor ve todas las consignaciones por pagar, también las de otros (' + (await texto(page, '#coTot')) + ')');
  await page.click('#coLista button[data-k]:has-text("Almacén Don Pepe")'); await page.waitForSelector('#coGuias');
  ok(!(await page.$('#coGuias [data-pag]')) && (await texto(page, '#coGuias')).includes('Cristobal'), 'cobranza: el vendedor ve la de otro (con su nombre) y no la marca pagada');
  await page.click('#coVolver'); await page.waitForSelector('#coLista');
  await page.click('#coLista button[data-k]:has-text("Minimarket Sol")'); await page.waitForSelector('#coGuias');
  ok(!(await page.$('#coGuias [data-pag]')) && /no tiene un teléfono/.test(await texto(page, '.ventana')), 'cobranza: el vendedor no marca pagos; avisa si el cliente no tiene teléfono');
  // En el celular el botón "Pagada" queda dentro de la ventana
  await page.evaluate(() => { cerrarVentana(); usuario = null; mostrarPin(); }); await pin(page, 'Cristobal', '1234');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => abrirCobranza('c1')); await page.waitForSelector('#coGuias [data-pag]');
  const dentro = await page.evaluate(() => { const v = document.getElementById('ventanaIn').getBoundingClientRect();
    return [...document.querySelectorAll('#coGuias button')].every(b => { const r = b.getBoundingClientRect(); return r.right <= v.right + 1 && r.left >= v.left - 1; }); });
  ok(dentro, 'cobranza: en el celular los botones "Pagada" quedan dentro de la ventana');
  ok(!errores.length, 'cobranza: sin errores en la página');
  await ctx.close();
}
async function pruebaWhatsapp(browser) {
  // Enviar la guía por WhatsApp (Guías 1.19): PC abre el chat del cliente con el mensaje y baja el PDF; celular comparte el PDF con el mensaje
  const S = nuevoServidor();
  const hacer = async (page, cli) => {
    await page.evaluate(() => irA('nueva')); await page.click('#nDoc button[data-v="Factura"]');
    await page.click('#nElegir'); await page.fill('#ecQ', cli); await page.click('#ecLista button[data-i]');
    await page.click('#nListas button[data-v="mayorista"]'); await agregar(page, '101', 2); await page.click('#nGuardar'); await page.waitForSelector('#gWsp');
  };
  let ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  let page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__abiertas = []; window.open = (u) => { window.__abiertas.push(u); return null; }; });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  ok(await page.evaluate(() => [telWsp('9 1111 2222'), telWsp('+56 9 1111 2222'), telWsp('0056911112222'), telWsp('11112222'), telWsp('123'), telWsp('')].join()) === '56911112222,56911112222,56911112222,56911112222,,',
    'whatsapp: el teléfono se pasa al formato internacional de Chile');
  await hacer(page, 'Pepe');
  ok((await texto(page, '#gWsp')).includes('Enviar por WhatsApp') && await page.evaluate(() => !!document.querySelector('#gWsp svg.ico')), 'whatsapp: la guía tiene el botón "Enviar por WhatsApp" con su ícono');
  const [baja] = await Promise.all([page.waitForEvent('download'), page.click('#gWsp')]);
  ok(baja.suggestedFilename() === 'Guia-Despacho-1.pdf', 'whatsapp PC: se descarga el PDF de la guía');
  const u = await page.evaluate(() => __abiertas[0] || '');
  const m = decodeURIComponent(u.split('text=')[1] || '');
  ok(u.startsWith('https://wa.me/56911112222?text='), 'whatsapp PC: abre el chat del teléfono del cliente');
  ok(/^Hola Almacén Don Pepe, te envío la Guía de Despacho N° 1 del \d\d-\d\d-\d{4} por \$18\.000\./.test(m), 'whatsapp: el mensaje saluda al cliente con el N°, la fecha y el total');
  ok((await texto(page, '#toast')).includes('Arrastra el PDF'), 'whatsapp PC: explica que hay que arrastrar el PDF al chat');
  ok((await texto(page, '#gWsp')).includes('Enviar por WhatsApp') && await page.evaluate(() => !!document.querySelector('#gWsp svg.ico')), 'whatsapp: el botón vuelve con su ícono después de enviar');
  // Cliente sin teléfono: abre WhatsApp para elegir el chat
  await page.evaluate(() => cerrarVentana()); await hacer(page, 'Sol');
  await Promise.all([page.waitForEvent('download'), page.click('#gWsp')]);
  ok((await page.evaluate(() => __abiertas[1] || '')).startsWith('https://wa.me/?text=') && (await texto(page, '#toast')).includes('no tiene un teléfono'), 'whatsapp PC: sin teléfono abre WhatsApp para elegir el chat y lo avisa');
  ok(!errores.length, 'whatsapp PC: sin errores en la página');
  await ctx.close();
  // Celular: se comparte el PDF con el mensaje
  ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page = await ctx.newPage();
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__comp = []; navigator.canShare = () => true; navigator.share = async d => { window.__comp.push({ n: d.files && d.files[0] && d.files[0].name, t: d.text || '' }); }; });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await hacer(page, 'Pepe');
  await page.click('#gWsp'); await page.waitForFunction(() => __comp.length > 0);
  const c = await page.evaluate(() => __comp[0]);
  ok(/^Guia-Despacho-\d+\.pdf$/.test(c.n) && /^Hola Almacén Don Pepe, te envío la Guía de Despacho N° \d+/.test(c.t), 'whatsapp celular: comparte el PDF con el mensaje escrito');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'whatsapp celular: los botones no se salen de la pantalla');
  ok(!errores.length, 'whatsapp celular: sin errores en la página');
  await ctx.close();
}
async function pruebaPantallaAncha(browser) {
  // Tablet y PC: Usuarios con el diseño de tarjetas y botones con íconos (sin emojis)
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => abrirUsuarios()); await page.waitForSelector('#ventana .lista.tarj .item.us');
  const u = await page.evaluate(() => ({ n: document.querySelectorAll('#ventana .item.us').length, yo: document.querySelectorAll('#ventana .item.us.yo').length,
    ini: document.querySelectorAll('#ventana .item.us i.ini').length, tu: [...document.querySelectorAll('#ventana .pill')].some(x => /tú/.test(x.textContent)), cab: !!document.querySelector('#ventana .v-cab svg.ico') }));
  ok(u.n >= 2 && u.yo === 1 && u.ini === u.n && u.tu && u.cab, 'pantalla ancha: Usuarios muestra tarjetas con inicial y marca "tú"');
  ok(await page.isVisible('#ventana .dos-col'), 'pantalla ancha: el PIN y su repetición van lado a lado');
  await page.evaluate(() => { cerrarVentana(); irA('inicio'); });
  const emo = await page.evaluate(() => /[\u{1F300}-\u{1FAFF}\u{2700}-\u{27BF}]/u.test([...document.querySelectorAll('#pApp button')].map(x => x.textContent).join(' ')));
  ok(!emo, 'pantalla ancha: los botones de la app no usan emojis');
  for (const vp of [{ width: 800, height: 1280 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(vp); await page.waitForTimeout(150);
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'pantalla ancha: a ' + vp.width + ' px no se sale de la pantalla');
  }
  ok(!errores.length, 'pantalla ancha: sin errores en la página');
  await ctx.close();
}
async function pruebaPantallasVacias(browser) {
  // Negocio nuevo: sin precios, clientes ni guías. Cada pantalla vacía explica y ofrece el siguiente paso
  const S = nuevoServidor(); S.precios = []; S.clientes = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => irA('precios')); await page.waitForSelector('#prL .vx-ic');
  ok((await texto(page, '#prL')).includes('Aún no hay precios'), 'vacías: Precios sin datos lo explica con ícono');
  await foto(page, 'vacia-precios');
  await page.click('#prPrimero'); await page.waitForSelector('#ventana #fpNom', { timeout: 5000 }).catch(() => {});
  ok(await page.isVisible('#ventana #fpNom'), 'vacías: "Agregar el primero" abre el formulario del precio');
  await page.evaluate(() => cerrarVentana());
  await page.evaluate(() => irA('clientes')); await page.waitForSelector('#clPrimero');
  ok((await texto(page, '#clLista')).includes('Aún no hay clientes'), 'vacías: Clientes sin datos lo explica');
  await page.click('#clPrimero'); await page.waitForSelector('#ventana #fcNom', { timeout: 5000 }).catch(() => {});
  ok(await page.isVisible('#ventana #fcNom'), 'vacías: "Agregar el primero" abre el cliente nuevo');
  await page.evaluate(() => cerrarVentana());
  await page.evaluate(() => irA('historial')); await page.waitForSelector('#hHacer');
  ok((await texto(page, '#hLista')).includes('Aún no hay guías'), 'vacías: Historial sin guías lo explica');
  await foto(page, 'vacia-historial');
  await page.click('#hHacer');
  ok(await page.evaluate(() => tab === 'nueva'), 'vacías: "Hacer una guía" abre Nueva guía');
  await page.waitForSelector('#nIrPrecios');
  ok((await texto(page, '#nRes')).includes('Aún no hay precios'), 'vacías: Nueva guía sin precios avisa');
  await page.click('#nIrPrecios');
  ok(await page.evaluate(() => tab === 'precios'), 'vacías: "Ir a Precios" abre Precios');
  const ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(ancho <= 390, 'vacías: no se salen de la pantalla del celular (' + ancho + ' px)');
  ok(errores.length === 0, 'vacías: sin errores en la página ' + errores.join(' | '));
  await ctx.close();
}
async function pruebaPrimerosPasos(browser) {
  // Negocio nuevo: sin RUT, sin precios ni clientes y solo el administrador
  const S = nuevoServidor();
  S.negocio = { id: 'n1', nombre: 'Distribuidora Nueva', zona: 'America/Santiago' };
  const pre = S.precios, cli = S.clientes; S.precios = []; S.clientes = [];
  S.usuarios = S.usuarios.filter(u => u.id !== 'ven1');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.waitForSelector('#iGuia .guia-ini');
  const pasos = () => page.evaluate(() => [...document.querySelectorAll('#iGuia [data-paso]')].map(b => b.dataset.paso + (b.classList.contains('hecho') ? ':ok' : '')));
  ok((await texto(page, '#iGuia')).includes('0 de 5 listos') && (await pasos()).join() === 'datos,precios,clientes,vend,guia',
     'primeros pasos: un negocio nuevo ve datos de las guías, precios, clientes, vendedores y primera guía (0 de 5)');
  await foto(page, 'primeros-pasos');
  const ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(ancho <= 390, 'primeros pasos: en el celular no se sale de la pantalla (' + ancho + ' px)');
  // Datos de las guías: se abre desde el paso y queda listo al guardar
  await page.click('#iGuia [data-paso="datos"]'); await page.waitForSelector('#ajRut');
  await page.fill('#ajRut', '77.130.858-9'); await page.click('#ajOk');
  await page.waitForFunction(() => /1 de 5/.test(document.getElementById('iGuia').textContent));
  ok((await pasos())[0] === 'datos:ok', 'primeros pasos: al guardar los datos de las guías el paso se marca solo');
  // Precios y clientes: el paso abre su pestaña; con datos en la nube quedan listos
  await page.click('#iGuia [data-paso="precios"]');
  ok(await page.evaluate(() => tab === 'precios'), 'primeros pasos: "Agrega tus precios" abre Precios');
  await page.evaluate(() => irA('inicio'));
  S.precios = pre; S.clientes = cli; await page.evaluate(() => cargarDatos()); await page.evaluate(() => irA('inicio'));
  const p2 = await pasos();
  ok(p2[1] === 'precios:ok' && p2[2] === 'clientes:ok' && (await texto(page, '#iGuia [data-paso="precios"]')).includes('4 precios'),
     'primeros pasos: con precios y clientes quedan listos (sin contar los retornos)');
  await page.click('#iGuia [data-paso="clientes"]');
  ok(await page.evaluate(() => tab === 'clientes'), 'primeros pasos: "Agrega tus clientes" abre Clientes');
  await page.evaluate(() => irA('inicio'));
  // Vendedores: se puede saltar
  await page.click('#gpSaltar');
  ok((await pasos())[3] === 'vend:ok' && (await texto(page, '#iGuia')).includes('4 de 5'), 'primeros pasos: "Lo hago solo yo" deja listo el paso de vendedores');
  // Primera guía: el paso abre Nueva guía; al guardar una guía queda listo
  await page.click('#iGuia [data-paso="guia"]');
  ok(await page.evaluate(() => tab === 'nueva'), 'primeros pasos: "Haz tu primera guía" abre Nueva guía');
  await page.evaluate(() => { guardarPasos({ guia: Date.now() }); irA('inicio'); });
  ok((await texto(page, '#iGuia')).includes('¡Todo listo!'), 'primeros pasos: con la primera guía dice "¡Todo listo!"');
  await page.click('#gpFin');
  ok((await texto(page, '#iGuia')) === '', 'primeros pasos: "Entendido" la quita del Inicio');
  // Equipo nuevo de un negocio que ya tiene guías: se marca solo al revisar la nube
  await page.evaluate(() => { guardarPasos({ guia: 0, fin: 0 }); pasosRevisado = false; hist = null; });
  S.guias.push({ id: 'g0', numero: 1, tipo: 'despacho', us: 'adm1', total: 1000, t: '2026-12-01', del: false });
  await page.evaluate(() => irA('inicio'));
  await page.waitForFunction(() => /¡Todo listo!/.test(document.getElementById('iGuia').textContent), null, { timeout: 5000 }).catch(() => {});
  ok((await texto(page, '#iGuia')).includes('¡Todo listo!'), 'primeros pasos: si el negocio ya tiene guías en la nube, el último paso se marca solo');
  // Menú → Primeros pasos los vuelve a mostrar; la ✕ los oculta
  await page.evaluate(() => { guardarPasos({ guia: 0, fin: 0, oculto: 1 }); pasosRevisado = true; });
  await page.evaluate(() => irA('inicio'));
  ok((await texto(page, '#iGuia')) === '', 'primeros pasos: ocultos no salen');
  await page.click('#hMenu'); await page.click('#mGuia'); await page.waitForSelector('#iGuia .guia-ini');
  ok(true, 'primeros pasos: Menú → Primeros pasos los vuelve a mostrar');
  await page.click('#gpOcultar'); await page.click('#cfSi');
  ok((await texto(page, '#iGuia')) === '' && await page.evaluate(() => pasosEst().oculto === 1), 'primeros pasos: la ✕ los oculta (con confirmación)');
  // Un vendedor no los ve
  await page.evaluate(() => { guardarPasos({ oculto: 0 }); usuario = { id: 'x', nom: 'Herbet', rol: 'empleado' }; irA('inicio'); });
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
  ok((await texto(page, '#pLogin h1')) === 'Guías' && /El Timonel/i.test(await texto(page, '.ing-marca')), 'ingreso: muestra El Timonel y el nombre de la app (Guías)');
  const w = await page.getAttribute('#lSoporte .sop-wsp', 'href');
  ok(w.startsWith('https://wa.me/56932973931?text=') && decodeURIComponent(w.split('text=')[1]).includes('Guías de El Timonel (Guías ' + VER_GUIAS + ')'),
     'ingreso: el botón WhatsApp abre el chat de soporte con un mensaje que dice la app y la versión');
  ok((await page.getAttribute('#lSoporte .sop-ayuda', 'href')) === 'https://cristobalncnc123-cmyk.github.io/EL_timonel/ayuda/' &&
     (await page.getAttribute('#lSoporte .sop-wsp', 'target')) === '_blank', 'ingreso: Instrucciones abre la página de ayuda (fuera de la app)');
  ok((await texto(page, '#lSoporte .sop-ver')) === 'Guías ' + VER_GUIAS && /eltimonel\.app@gmail\.com/.test(await texto(page, '#lSoporte')), 'ingreso: muestra la versión y el correo de soporte');
  ok(/WhatsApp/.test(await page.innerHTML('#bSoporte')), 'ingreso: la pantalla de bloqueo (sin licencia) también tiene el soporte');
  const ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(ancho <= 390, 'ingreso: en el celular no se sale de la pantalla (' + ancho + ' px)');
  await foto(page, 'ingreso-celular');
  ok(errores.length === 0, 'ingreso: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

// Capi aprende lo que no sabe y da un consejo del día (Guías 1.31)
// Lo que suele llevar cada cliente (pedido del usuario, 2026-12-26)
async function pruebaHabituales(browser) {
  const S = nuevoServidor();
  const it = (n, lista, cod, nom, cant, pre) => ({ n, lista, cod, nom, cant, pre, total: cant * pre, pack: 6, pid: null, exento: false });
  const g = (id, numero, fecha, estado, items) => ({ id, tipo: 'despacho', numero, fecha, t: fecha + 'T10:00:00Z', estado, doc: 'Factura', cli_id: 'c1', cli_nom: 'Almacén Don Pepe', total: 1, pago: 'pagada', us: 'adm1', us_nom: 'Cristobal', guia_items: items });
  S.guias.push(g('h1', 1, '2026-12-01', 'activa', [it(1, 'mayorista', '101', 'Coca Cola 1,5 L x6', 2, 9000), it(2, 'mayorista', '102', 'Fanta 1,5 L x6', 1, 8400)]),
    g('h2', 2, '2026-12-08', 'activa', [it(1, 'mayorista', '101', 'Coca Cola 1,5 L x6', 3, 9000), it(2, 'retorno', 'R1', 'Envase retornable', 4, -300)]),
    g('h3', 3, '2026-12-15', 'activa', [it(1, 'mayorista', '101', 'Coca Cola 1,5 L x6', 2, 9000), it(2, 'mayorista', '102', 'Fanta 1,5 L x6', 2, 8400)]),
    g('h4', 4, '2026-12-20', 'anulada', [it(1, 'mayorista', '102', 'Fanta 1,5 L x6', 50, 8400), it(2, 'mayorista', '999', 'Producto borrado', 9, 1)]));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { localStorage.setItem('guias.capi.v1', JSON.stringify({ hola: 1 })); });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => { irA('nueva'); usarCliente(clientes.find(c => c.id === 'c1')); });
  await page.waitForSelector('#nHab .habit', { timeout: 8000 });
  let t = await texto(page, '#nHab');
  ok(t.includes('Suele llevar') && t.includes('últimas 3 guías') && t.includes('Coca Cola') && t.includes('3 de 3') && t.includes('Fanta') && t.includes('2 de 3') && !t.includes('Envase') && !t.includes('50'),
    'habituales: en Nueva guía muestra lo que repite en sus guías activas, sin contar las anuladas (' + t.replace(/\s+/g, ' ').slice(0, 120) + ')');
  ok(t.indexOf('Coca Cola') < t.indexOf('Fanta') && t.includes('~2'), 'habituales: primero lo que lleva más veces, con su cantidad de siempre');
  await foto(page, 'habit-1-nueva');
  await page.click('#nHab button[data-h="1"]'); await page.waitForSelector('#qCant');
  ok((await page.inputValue('#qCant')) === '2', 'habituales: al tocar uno pide la cantidad con la de siempre ya escrita');
  await page.click('#qOk');
  t = await texto(page, '#nHab');
  ok(t.includes('✓ Fanta') && (await page.evaluate(() => bor.items.length)) === 1, 'habituales: el que ya está en la guía queda marcado');
  ok(!(await page.$('#nHabTodo')), 'habituales: si falta uno solo no ofrece "agregar todos"');
  await page.evaluate(() => { bor.items = []; guardarBorrador(); pintarItems(); });
  await page.click('#nHabTodo');
  const items = await page.evaluate(() => bor.items.map(i => i.cod + ':' + i.cant + ':' + i.pre).join(','));
  ok(items === '101:2:9000,102:2:8400', 'habituales: "agregar todos" los pone con su cantidad y el precio de hoy (' + items + ')');
  // Capi
  await page.evaluate(() => irA('inicio'));
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r');
    await page.waitForFunction(() => !document.querySelector('#capiResp .capi-pens'), null, { timeout: 8000 }); return texto(page, '#capiResp .capi-r'); };
  let r = await preguntar('¿Qué lleva Don Pepe?');
  ok(r.includes('Almacén Don Pepe') && r.includes('suele llevar') && r.includes('Coca Cola') && r.includes('Fanta') && r.includes('15-12-2026'), 'capi habituales: "¿qué lleva Don Pepe?" dice lo que suele llevar y su última guía');
  r = await preguntar('que suele pedir almasen don pepe');
  ok(r.includes('Coca Cola'), 'capi habituales: entiende con faltas');
  r = await preguntar('que compra minimarket sol');
  ok(r.includes('todavía no tiene guías'), 'capi habituales: cliente sin guías');
  await foto(page, 'habit-2-capi');
  // Sin internet: usa lo último guardado
  await page.evaluate(() => capiCerrar());
  await page.route('**/rest/v1/guias?*', route => route.abort());
  await page.evaluate(() => { irA('nueva'); habitMem = { k: '', d: null }; usarCliente(clientes.find(c => c.id === 'c2')); usarCliente(clientes.find(c => c.id === 'c1')); });
  await page.waitForSelector('#nHab .habit', { timeout: 8000 });
  ok((await texto(page, '#nHab')).includes('sin internet'), 'habituales: sin internet muestra lo último guardado');
  ok(errores.length === 0, 'habituales: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}
// Capi entiende las fechas: guías de otros días (pedido del usuario, 2026-12-26)
async function pruebaRetiroBodega(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Herbet', '5555');   // vendedor: para cualquier usuario
  await page.evaluate(() => irA('inicio'));
  await page.waitForSelector('#iRetiro');
  await page.click('#iRetiro'); await page.waitForSelector('#rtQ');
  ok((await page.textContent('.v-intro')).includes('se descuenta del stock'), 'retiro: con Inventario usa sus productos y descuenta stock');
  await page.fill('#rtQ', '780001'); await page.press('#rtQ', 'Enter');
  await page.fill('#rtQ', '780001'); await page.press('#rtQ', 'Enter');
  await page.fill('#rtQ', 'fanta'); await page.click('#rtRes [data-ra="pf"]');
  await page.fill('[data-rc="0"]', '15'); await page.dispatchEvent('[data-rc="0"]', 'change');
  ok(await page.inputValue('[data-rc="1"]') === '2' && (await page.textContent('#rtLista')).includes('quedaría en -3'), 'retiro: escanear suma, la cantidad se cambia y avisa si el stock queda negativo');
  await page.fill('#rtNota', 'Almacén Don Pepe');
  await page.evaluate(() => cerrarVentana()); await page.click('#iRetiro'); await page.waitForSelector('#rtQ');
  ok(await page.locator('#rtLista .rt-l').count() === 2 && await page.inputValue('#rtNota') === 'Almacén Don Pepe', 'retiro: al cerrar y volver sigue lo que estabas armando');
  await page.click('#rtOk'); await page.waitForSelector('#rtImg');
  ok((await page.textContent('#ventanaIn h2')).includes('Retiro N° 0001 registrado'), 'retiro: queda registrado con su número');
  await page.waitForTimeout(400);
  const st = id => S.productos.find(p => p.id === id).stock;
  const mv = (S.movs || []).filter(m => m.mot === 'Retiro de bodega');
  ok(st('pc') === 58 && st('pf') === -3 && mv.length === 2 && mv.every(m => m.tipo === 'salida' && m.us === 'Herbet' && m.nota.startsWith('Retiro N° 0001 · Guías · Almacén Don Pepe')),
     'retiro: una salida por producto en la nube (60 → 58, 12 → −3) con quién y la nota');
  const r = await page.evaluate(() => JSON.parse(localStorage.getItem('guias.retiros.v1')).l[0]);
  ok(!JSON.stringify(r).includes('9000') && r.items.length === 2, 'retiro: el comprobante no lleva precios');
  await page.addScriptTag({ path: path.join(RAIZ, 'pos', 'zxing.min.js') });
  const leidos = await page.evaluate(() => { const r = JSON.parse(localStorage.getItem('guias.retiros.v1')).l[0];
    return r.items.map(i => { const c = retCanvas({ n: 1, t: Date.now(), items: [i] }, 3);
      try { return new ZXing.MultiFormatReader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(c)))).getText(); } catch (e) { return 'ERROR'; } }).sort(); });
  ok(leidos.join() === '780001,780002', 'retiro: los códigos de barras del comprobante se leen con un lector (' + leidos.join(', ') + ')');
  await foto(page, 'retiro-bodega');
  // Sin internet: sale igual y se descuenta al volver, una sola vez
  S.sinRedMovs = true;
  await page.click('#rtNuevo'); await page.waitForSelector('#rtQ');
  ok(await page.locator('#rtLista .rt-l').count() === 0, 'retiro: el nuevo retiro parte vacío');
  await page.fill('#rtQ', '780002'); await page.press('#rtQ', 'Enter'); await page.click('#rtOk');
  await page.waitForSelector('#rtPend');
  ok(st('pf') === -3, 'retiro sin internet: sale el comprobante y el stock queda por descontar');
  S.sinRedMovs = false;
  await page.evaluate(() => enviarRetiros()); await page.waitForTimeout(300);
  await page.evaluate(() => enviarRetiros()); await page.waitForTimeout(300);
  ok(st('pf') === -4 && (S.movs || []).filter(m => m.mot === 'Retiro de bodega').length === 3 && await page.evaluate(() => retCola.length === 0), 'retiro: al volver internet se descuenta una sola vez');
  await page.click('#rtNuevo'); await page.waitForSelector('#rtHist');
  await page.click('#rtHist summary'); await page.click('[data-rh="1"]');
  ok((await page.textContent('#ventanaIn h2')).includes('N° 0001'), 'retiro: se puede volver a ver un retiro anterior');
  ok((await page.evaluate(() => { const x = capiResponder('¿para qué sirve el retiro de bodega?'); return x && x.html; })).includes('sin precios'), 'retiro: Capi explica para qué sirve');
  ok(errores.length === 0, 'retiro: sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
  // Sin la licencia de Inventario: productos de la lista de precios, solo comprobante
  const S2 = nuevoServidor(); S2.modulos = ['guias'];
  const c2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const p2 = await c2.newPage();
  await conectar(p2, S2); await p2.goto(URL_APP); await ingresar(p2); await pin(p2, 'Cristobal', '1234');
  await p2.evaluate(() => irA('inicio')); await p2.click('#iRetiro'); await p2.waitForSelector('#rtQ');
  ok((await p2.textContent('.v-intro')).includes('solo sale el comprobante'), 'retiro sin Inventario: avisa que solo sale el comprobante');
  await p2.fill('#rtQ', 'coca'); 
  const op = await p2.locator('#rtRes [data-ra]').allTextContents();
  ok(!op.some(x => x.includes('Envase')) && op.length === 2, 'retiro sin Inventario: busca en la lista de precios (sin Retorno, sin repetir el código)');
  await p2.fill('#rtQ', '101'); await p2.press('#rtQ', 'Enter'); await p2.click('#rtOk'); await p2.waitForSelector('#rtImg'); await p2.waitForTimeout(300);
  ok(!(S2.movs || []).length && await p2.evaluate(() => retCola.length === 0), 'retiro sin Inventario: no manda movimientos de stock');
  await c2.close();
}
async function pruebaCapiVoz(browser) {
  // Voz del navegador simulada (igual que tests/pos): anota lo que dice y sigue "hablando" hasta __vozFin() o cancel()
  const vozSim = () => { window.__dichos = []; let actual = null;
    window.SpeechSynthesisUtterance = function (t) { this.text = t; };
    const voces = [{ name: 'Google español de Estados Unidos', lang: 'es-US' }, { name: 'Google español', lang: 'es-ES' }, { name: 'Samantha', lang: 'en-US' }];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => voces, addEventListener() {}, speak(u) { actual = u; window.__dichos.push({ text: u.text, rate: u.rate, voz: u.voice && u.voice.name }); },
      cancel() { if (actual) { const u = actual; actual = null; u.onend && u.onend(); } } } });
    window.__vozFin = () => { if (actual) { const u = actual; actual = null; u.onend(); } }; };
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { localStorage.setItem('guias.capi.v1', JSON.stringify({ hola: 1 })); });
  await page.addInitScript(vozSim);
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => irA('inicio'));
  await page.waitForSelector('#capiBot .capi-cara svg.capi-vivo');
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('#capiBot .cv-oa')).animationName === 'cvPa'), 'capi voz: Capi animado en el botón (parpadea)');
  ok((await page.evaluate(() => capiTextoVoz('<b>Total:</b> $12.500 💵 · N° 15'))) === 'Total: 12.500 pesos número 15', 'capi voz: mismo texto para la voz que la Caja');
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  await page.fill('#capiQ', '¿qué es una consignación?'); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-oir');
  ok((await page.evaluate(() => window.__dichos.length)) === 0 && await page.isVisible('#capiResp .capi-r .capi-cara'), 'capi voz: la respuesta con Capi animado y sin hablar sola');
  await page.click('#capiResp .capi-oir');
  const d1 = await page.evaluate(() => window.__dichos[0]);
  ok(d1 && /consignaci/i.test(d1.text) && !/</.test(d1.text) && d1.voz === 'Google español de Estados Unidos', 'capi voz: "Escuchar" lee la respuesta en español (' + (d1 && d1.text.slice(0, 60)) + ')');
  ok(await page.evaluate(() => document.querySelector('#capiResp .capi-cara').classList.contains('hablando') && document.querySelector('#capiResp .capi-oir span').textContent === 'Callar'), 'capi voz: mueve la boca y el botón dice Callar');
  await foto(page, 'capi-5-voz');
  await page.evaluate(() => window.__vozFin());
  ok(await page.evaluate(() => !document.querySelector('.capi-cara.hablando')), 'capi voz: al terminar cierra la boca');
  await page.keyboard.press('Escape');
  // Ajustes
  await page.click('#hMenu'); await page.click('#mCapiVoz'); await page.waitForSelector('#cvVel');
  ok((await page.$$eval('#cvVoz option', o => o.length)) === 2, 'capi voz: Menú → Voz de Capi con las voces en español');
  await page.click('#cvVel [data-v="rapida"]'); await page.check('#cvGuia'); await page.click('#cvProbar');
  ok((await page.evaluate(() => window.__dichos.slice(-1)[0].rate)) === 1.25, 'capi voz: "Probar la voz" con la velocidad elegida');
  const cfg = await page.evaluate(() => JSON.parse(localStorage.getItem('guias.capi.v1')));
  ok(cfg.voz && cfg.voz.guia === true && cfg.voz.vel === 'rapida' && cfg.hola === 1, 'capi voz: se guarda en guias.capi.v1 sin perder lo demás');
  await page.evaluate(() => cerrarVentana());
  // Guía leída en voz alta
  await page.evaluate(() => capiGuiaIniciar('guia'));
  await page.waitForSelector('#capiGuia:not(.oculto) .capi-gvoz.on');
  ok((await page.evaluate(() => window.__dichos.slice(-1)[0].text)).startsWith('¿Es despacho'), 'capi voz: lee el paso de la guía');
  await page.click('#capiGuia [data-cg="voz"]');
  ok(await page.evaluate(() => !capiHabla && !capiVozCfg().guia), 'capi voz: el parlante de la guía lo apaga');
  await page.click('#capiGuia [data-cg="fin"]');
  ok(errores.length === 0, 'capi voz: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
  // APK: voz de Android
  const ctx2 = await browser.newContext({ viewport: { width: 400, height: 820 }, isMobile: true, hasTouch: true });
  const p2 = await ctx2.newPage(); const err2 = [];
  p2.on('pageerror', e => err2.push(e.message));
  await p2.addInitScript(() => { localStorage.setItem('guias.capi.v1', JSON.stringify({ hola: 1 })); window.__tts = [];
    window.Capacitor = { isNativePlatform: () => true, Plugins: { TextToSpeech: {
      isLanguageSupported: ({ lang }) => Promise.resolve({ supported: lang === 'es-CL' }),
      speak: o => { window.__tts.push(o); return Promise.resolve(); }, stop: () => Promise.resolve() } } }; });
  await conectar(p2, S); await p2.goto(URL_APP); await ingresar(p2); await pin(p2, 'Cristobal', '1234');
  await p2.evaluate(() => irA('inicio'));
  await p2.click('#capiBot'); await p2.waitForSelector('#capiQ');
  await p2.fill('#capiQ', '¿qué es una consignación?'); await p2.press('#capiQ', 'Enter'); await p2.waitForSelector('#capiResp .capi-oir');
  await p2.click('#capiResp .capi-oir'); await p2.waitForFunction(() => window.__tts.length > 0);
  ok((await p2.evaluate(() => window.__tts[0].lang)) === 'es-CL', 'capi voz APK: habla con la voz de Android (es-CL)');
  ok(err2.length === 0, 'capi voz APK: sin errores' + (err2.length ? ' (' + err2.join(' | ') + ')' : ''));
  await ctx2.close();
}
async function pruebaCapiFechas(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { localStorage.setItem('guias.capi.v1', JSON.stringify({ hola: 1 })); });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  const F = await page.evaluate(() => [1, 8, 0].map(n => capiISO(capiMas(new Date(), -n))));   // ayer, el mismo día de la semana anterior, hoy
  const g = (id, n, fecha, tipo, cli, total, us, estado) => ({ id, tipo, numero: n, fecha, t: fecha + 'T12:00:00Z', estado: estado || 'activa', doc: 'Factura', cli_nom: cli, total, pago: tipo === 'consignacion' ? 'pendiente' : 'pagada', us: us || 'adm1', us_nom: 'Cristobal', guia_items: [] });
  S.guias.push(g('a1', 1, F[0], 'despacho', 'Almacén Don Pepe', 30000), g('a2', 2, F[0], 'consignacion', 'Minimarket Sol', 12000), g('a3', 3, F[0], 'despacho', 'Almacén Don Pepe', 8000, 'ven1'),
    g('a4', 4, F[0], 'despacho', 'Anulada SA', 99000, 'adm1', 'anulada'), g('b1', 5, F[1], 'despacho', 'Almacén Don Pepe', 25000), g('h1', 6, F[2], 'despacho', 'Minimarket Sol', 5000));
  await page.evaluate(() => irA('inicio'));
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r');
    await page.waitForFunction(() => !document.querySelector('#capiResp .capi-pens'), null, { timeout: 8000 }); return texto(page, '#capiResp .capi-r'); };
  let r = await preguntar('¿Cuánto despaché ayer?');
  ok(r.includes('Ayer hubo') && r.includes('3 guías') && r.includes('$50.000') && !r.includes('99.000') && r.includes('▲ 100 % más') && r.includes('Consignación: 1'),
    'capi fechas guías: "¿cuánto despaché ayer?" da las guías, sin anuladas, y compara con la semana anterior (' + r.replace(/\s+/g, ' ').slice(0, 140) + ')');
  ok(r.includes('Los clientes con más') && r.indexOf('Almacén Don Pepe') < r.indexOf('Minimarket Sol'), 'capi fechas guías: dice los clientes con más');
  ok(S.consultasGuias.some(x => x.includes('fecha=gte.' + F[0]) && x.includes('fecha=lte.' + F[0])), 'capi fechas guías: pide solo ese periodo');
  await foto(page, 'capi-4-fechas');
  r = await preguntar('guias de hoy');
  ok(r.includes('Hoy') && r.includes('$5.000'), 'capi fechas guías: hoy sigue como antes');
  r = await preguntar('¿Qué lleva Don Pepe?');
  ok(r.includes('suele llevar') || r.includes('no repite') || r.includes('Almacén Don Pepe'), 'capi fechas guías: "qué lleva" no se confunde con fechas');
  await page.evaluate(() => { capiCerrar(); usuario = null; mostrarPin(); });
  await pin(page, 'Herbet', '5555'); await page.evaluate(() => irA('inicio'));
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  r = await preguntar('cuantas guias hice ayer');
  ok(r.includes('1 guía') && r.includes('$8.000') && r.includes('tuyas') && S.consultasGuias.slice(-1)[0].includes('us=eq.ven1'), 'capi fechas guías: el vendedor ve solo las suyas');
  ok(errores.length === 0, 'capi fechas guías: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}
// Las guías de un cliente (Guías 1.36): "guías de Don Pepe de noviembre" → lista, totales, abrir una y bajar todas en un PDF
async function pruebaCapiGuiasCliente(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { localStorage.setItem('guias.capi.v1', JSON.stringify({ hola: 1 })); });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  const M = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const hoy = new Date(), pm = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 10), iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const mes = M[pm.getMonth()], dPm = iso(pm), dPm2 = iso(new Date(pm.getFullYear(), pm.getMonth(), 20)), dHoy = iso(hoy);
  const it = [{ n: 1, lista: 'mayorista', cod: '101', nom: 'Bebida 3L', cant: 2, pu: 1500, pack: 6, precio: 9000, subtotal: 18000, exento: false }];
  const base = { estado: 'activa', t: new Date().toISOString(), doc: 'Factura', guia_items: it, subtotal: 18000, abono: 0, exento: 0, us: 'adm1', us_nom: 'Cristobal', cli_rut: '12.345.678-5', cli_dir: 'Los Aromos 123', cli_tel: '911112222', cli_pago: 'Crédito', cli_cod: '1' };
  const g = (id, numero, fecha, tipo, cli_id, cli_nom, total, x) => Object.assign({}, base, { id, numero, fecha, tipo, cli_id, cli_nom, total, pago: tipo === 'consignacion' ? 'pendiente' : null }, x || {});
  S.guias.push(g('p1', 11, dPm, 'despacho', 'c1', 'Almacén Don Pepe', 18000), g('p2', 12, dPm2, 'consignacion', 'c1', 'Almacén Don Pepe', 18000),
    g('p3', 13, dPm2, 'despacho', 'c1', 'Almacén Don Pepe', 18000, { estado: 'anulada' }), g('p4', 14, dHoy, 'despacho', 'c1', 'Almacén Don Pepe', 18000),
    g('s1', 15, dPm, 'despacho', 'c2', 'Minimarket Sol', 18000, { us: 'ven1', us_nom: 'Herbet' }));
  await page.evaluate(() => irA('inicio'));
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r');
    await page.waitForFunction(() => !document.querySelector('#capiResp .capi-pens'), null, { timeout: 8000 }); return texto(page, '#capiResp .capi-r'); };
  let r = await preguntar('dame las guías de Don Pepe de ' + mes);
  ok(r.includes('Almacén Don Pepe') && r.includes(mes) && r.includes('2 guías') && r.includes('$36.000') && r.includes('y 1 anulada') && r.includes('N° 11') && r.includes('N° 12') && !r.includes('N° 14') && !r.includes('N° 15'),
    'capi guías del cliente: las de ese mes, con el total sin las anuladas (' + r.replace(/\s+/g, ' ').slice(0, 160) + ')');
  ok(r.includes('por pagar') && r.includes('Despacho: 1') && r.includes('Consignación: 1'), 'capi guías del cliente: separa despacho y consignación y avisa lo por pagar');
  const qy = S.consultasGuias.slice(-1)[0];
  ok(qy.includes('cli_id=eq.c1') && qy.includes('fecha=gte.') && qy.includes('fecha=lte.') && !qy.includes('us=eq'), 'capi guías del cliente: pide solo las de ese cliente y ese mes');
  await foto(page, 'capi-6-guias-cliente');
  // abrir una
  await page.click('#capiResp [data-capi-rb]:has-text("Abrir N° 12")');
  await page.waitForFunction(() => /N° 12/.test(document.querySelector('#ventana h2') ? document.querySelector('#ventana h2').textContent : ''), null, { timeout: 8000 });
  ok(true, 'capi guías del cliente: "Abrir N° 12" abre esa guía');
  await page.evaluate(() => cerrarVentana());
  // todas en un PDF
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  await preguntar('guias de almasen don pepe de ' + mes);
  ok((await texto(page, '#capiResp .capi-r')).includes('N° 11'), 'capi guías del cliente: entiende el nombre mal escrito');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#capiResp [data-capi-rb]:has-text("PDF")')]);
  const pdf = fs.readFileSync(await dl.path()).toString('latin1');
  ok(dl.suggestedFilename().startsWith('Guias-almacen-don-pepe-') && (pdf.match(/\/Type \/Page\b/g) || []).length === 2, 'capi guías del cliente: baja las 2 guías en un solo PDF (' + dl.suggestedFilename() + ')');
  await page.evaluate(() => cerrarVentana());
  // sin mes: las últimas; y lo de antes sigue igual
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  r = await preguntar('guías de Minimarket Sol');
  ok(r.includes('Las últimas guías') && r.includes('N° 15') && r.includes('1 guía'), 'capi guías del cliente: sin fecha da las últimas');
  r = await preguntar('guias de ' + mes);
  ok(r.includes('Guías de ' + mes) && r.includes('Los clientes con más'), 'capi guías del cliente: "guías de ' + mes + '" sigue siendo el resumen del mes');
  r = await preguntar('como hago una guia');
  ok(r.includes('Para hacer una guía'), 'capi guías del cliente: "cómo hago una guía" sigue igual');
  // el vendedor: solo las suyas
  await page.evaluate(() => { capiCerrar(); usuario = null; mostrarPin(); });
  await pin(page, 'Herbet', '5555'); await page.evaluate(() => irA('inicio'));
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  r = await preguntar('guías de Don Pepe de ' + mes);
  ok(r.includes('No hay guías tuyas') && S.consultasGuias.slice(-1)[0].includes('us=eq.ven1'), 'capi guías del cliente: el vendedor ve solo las suyas');
  ok(errores.length === 0, 'capi guías del cliente: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}
async function pruebaCapiAprende(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__capiConAvisos = 1; if (!localStorage.getItem('guias.capi.v1')) localStorage.setItem('guias.capi.v1', JSON.stringify({ hola: 1 })); });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Herbet', '5555');
  await page.evaluate(() => irA('inicio'));
  await page.waitForSelector('#capiAviso:not(.oculto)', { timeout: 15000 }).catch(() => {});
  const av = await texto(page, '#capiAviso');
  ok(av.includes('Consejo de Capi') && !av.includes('Datos de las guías'), 'capi consejo: al vendedor sin avisos le da un consejo (' + av.slice(0, 80) + ')');
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r'); return texto(page, '#capiResp .capi-r'); };
  await page.evaluate(() => capiAvisoCerrar()); await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  let r = await preguntar('donde compro las bolsas plasticas');
  ok(r.includes('La anoté'), 'capi aprende: lo que no sabe lo anota');
  r = await preguntar('dame un truco');
  ok(r.includes('💡'), 'capi consejo: "dame un truco" da un consejo');
  await page.evaluate(() => { capiCerrar(); usuario = null; mostrarPin(); });
  await pin(page, 'Cristobal', '1234'); await page.evaluate(() => { irA('inicio'); capiAvisoCerrar(); });
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  r = await preguntar('que no sabes');
  const href = await page.getAttribute('#capiResp a[data-capi-nose]', 'href');
  ok(r.includes('bolsas plasticas') && decodeURIComponent(href).includes('Guías 1.') && href.includes('wa.me/56932973931'), 'capi aprende: el administrador ve la lista y la manda a soporte');
  ok(errores.length === 0, 'capi aprende: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}

// Capi explica el programa (Guías 1.30, pedido del usuario: "que responda más preguntas del programa y su uso")
async function pruebaCapiExplica(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => localStorage.setItem('guias.capi.v1', JSON.stringify({ hola: 1 })));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => irA('inicio'));
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r'); return texto(page, '#capiResp .capi-r'); };
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  let r = await preguntar('para que sirve la cobranza');
  ok(r.includes('Cobranza') && r.includes('consignaciones que todavía no se pagan') && r.includes('Más de 30 días'), 'capi explica: para qué sirve la cobranza (' + r.slice(0, 60) + ')');
  ok(await page.isVisible('#capiResp button:has-text("Abrir Cobranza")'), 'capi explica: con botón para abrirla');
  r = await preguntar('que es el katalogo');
  ok(r.includes('Catálogo') && r.includes('código QR'), 'capi explica: con faltas ("katalogo")');
  r = await preguntar('donde esta la auditoria');
  ok(r.includes('Auditoría') && r.includes('quién hizo qué'), 'capi explica: dónde está la auditoría');
  r = await preguntar('que puedes hacer');
  ok(r.includes('Te explico') && await page.locator('#capiResp [data-capi-q]').count() >= 20, 'capi explica: muestra todas las partes de Guías');
  r = await preguntar('¿Quién me debe?');
  ok(!r.includes('Te explico'), 'capi explica: las preguntas de datos siguen con datos');
  await page.evaluate(() => { capiCerrar(); usuario = null; mostrarPin(); });
  await pin(page, 'Herbet', '5555'); await page.evaluate(() => irA('inicio'));
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  r = await preguntar('para que sirve la auditoria');
  ok(r.includes('lo usa un administrador') && !(await page.isVisible('#capiResp button:has-text("Abrir")')), 'capi explica: al vendedor, lo de administrador sin botón');
  ok(errores.length === 0, 'capi explica: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}

// Capi entiende más y avisa al entrar (Guías 1.29): faltas de ortografía, datos del día (guías de hoy, quién debe) y "Capi te avisa"
async function pruebaCapiEntiende(browser) {
  const S = nuevoServidor();
  const hoy = new Date(), f = n => { const d = new Date(hoy); d.setDate(d.getDate() - n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const base = { estado: 'activa', t: new Date().toISOString(), doc: 'Factura', guia_items: [], subtotal: 0, abono: 0, exento: 0, us: 'adm1', us_nom: 'Cristobal' };
  S.guias.push(Object.assign({}, base, { id: 'g1', numero: 1, tipo: 'consignacion', fecha: f(45), cli_id: 'c1', cli_nom: 'Almacén Don Pepe', total: 30000, pago: 'pendiente' }),
    Object.assign({}, base, { id: 'g2', numero: 2, tipo: 'consignacion', fecha: f(3), cli_id: 'c2', cli_nom: 'Minimarket Sol', total: 12000, pago: 'pendiente' }),
    Object.assign({}, base, { id: 'g3', numero: 1, tipo: 'despacho', fecha: f(0), cli_id: 'c1', cli_nom: 'Almacén Don Pepe', total: 9000, pago: null }),
    Object.assign({}, base, { id: 'g4', numero: 3, tipo: 'consignacion', fecha: f(0), cli_id: 'c2', cli_nom: 'Minimarket Sol', total: 5000, pago: 'pagada' }));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__capiConAvisos = 1; localStorage.setItem('guias.capi.v1', JSON.stringify({ hola: 1 })); });
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => irA('inicio'));
  await page.waitForSelector('#capiAviso:not(.oculto)', { timeout: 15000 }).catch(() => {});
  const av = await texto(page, '#capiAviso');
  ok(av.includes('Capi te avisa') && av.includes('1 consignación de más de 30 días') && av.includes('$30.000') && av.includes('Don Pepe'), 'capi avisa: al entrar, las consignaciones de más de 30 días (' + av.slice(0, 90) + ')');
  await page.click('#capiAviso button:has-text("Ver cobranza")'); await page.waitForSelector('#coLista');
  ok(await page.evaluate(() => cobrMas30) && await page.isHidden('#capiAviso'), 'capi avisa: "Ver cobranza" abre la cobranza en "Más de 30 días"');
  await page.evaluate(() => { cobrMas30 = false; cerrarVentana(); });
  const preguntar = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); await page.waitForSelector('#capiResp .capi-r');
    await page.waitForFunction(() => !document.querySelector('#capiResp .capi-pens'), null, { timeout: 8000 }).catch(() => {}); return texto(page, '#capiResp .capi-r'); };
  await page.click('#capiBot'); await page.waitForSelector('#capiQ');
  let r = await preguntar('kuanto bale la fanta');
  ok(r.includes('Fanta 1,5 L x6') && r.includes('$8.400'), 'capi entiende: "kuanto bale la fanta" = precio de la Fanta (' + r.slice(0, 70) + ')');
  r = await preguntar('precio de la cocacola');
  ok(r.includes('Coca Cola 1,5 L x6'), 'capi entiende: "cocacola" junto = Coca Cola');
  r = await preguntar('datos de almasen don pepe');
  ok(r.includes('Almacén Don Pepe') && r.includes('Los Aromos 123'), 'capi entiende: "almasen" = Almacén (datos del cliente)');
  r = await preguntar('diferensia entre consignasion y despacho');
  ok(r.includes('Cobranza') && r.includes('Despacho'), 'capi entiende: consignación y despacho mal escritos');
  r = await preguntar('quien me debe');
  ok(r.includes('$42.000') && r.indexOf('Don Pepe') < r.indexOf('Minimarket') && r.includes('hace 45 días'), 'capi datos: quién debe por consignaciones, el que más debe primero (' + r.slice(0, 80) + ')');
  r = await preguntar('cuantas guias hice hoy');
  ok(r.includes('2 guías') && r.includes('$14.000') && r.includes('Despacho: 1') && r.includes('Consignación: 1'), 'capi datos: las guías de hoy por tipo (' + r.slice(0, 80) + ')');
  await foto(page, 'capi-3-datos');
  S.caido = true;
  r = await preguntar('quien me debe');
  ok(r.includes('Sin internet'), 'capi datos: sin internet lo dice');
  S.caido = false;
  ok(errores.length === 0, 'capi entiende: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
  await ctx.close();
}

// Capi, el ayudante (Guías 1.28): botón, preguntas, guía paso a paso de una guía, "¿Te ayudo?", latido al no encontrar y silenciar
async function pruebaCapi(browser) {
  const S = nuevoServidor();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page);
  ok(await page.isHidden('#capiBot') && await page.isHidden('#capiCab'), 'capi: no aparece antes del PIN');
  await pin(page, 'Cristobal', '1234');
  await page.evaluate(() => irA('inicio'));
  ok(await page.isVisible('#capiBot') && await page.isHidden('#capiCab'), 'capi: en el Inicio flota abajo a la derecha');
  ok(await page.isVisible('#capiBurb') && (await texto(page, '#capiBurb')).includes('soy Capi'), 'capi: saluda una vez');
  await page.click('#capiBot');
  ok((await texto(page, '#capiPanel')).includes('Estás en el Inicio'), 'capi: explica el Inicio');
  const preg = async q => { await page.fill('#capiQ', q); await page.press('#capiQ', 'Enter'); return texto(page, '#capiResp'); };
  let r = await preg('¿cuánto cuesta la coca cola?');
  ok(r.includes('Coca Cola 1,5 L x6') && r.includes('$9.000') && r.includes('stock 60'), 'capi: responde el precio por lista y el stock');
  ok(await page.inputValue('#capiQ') === '', 'capi: la pregunta se borra al enviarla');
  r = await preg('datos de don pepe');
  ok(r.includes('Almacén Don Pepe') && r.includes('Los Aromos 123'), 'capi: responde los datos de un cliente');
  r = await preg('diferencia entre consignación y despacho');
  ok(r.includes('Cobranza'), 'capi: explica consignación y despacho');
  r = await preg('xyzzy qwerty');
  ok(r.includes('Todavía no sé'), 'capi: si no entiende, lo dice');
  await foto(page, 'capi-1-pregunta');
  // Guía paso a paso: hacer una guía
  await page.click('#capiPanel .capi-guiame');
  await page.waitForSelector('#capiFoco:not(.oculto)');
  ok(await page.evaluate(() => tab === 'nueva') && (await texto(page, '#capiGuia')).includes('paso 1 de'), 'capi guía: abre Nueva guía y marca el primer paso');
  ok(await page.isVisible('#capiCab') && await page.isHidden('#capiBot'), 'capi: fuera del Inicio va chico en la cabecera (no tapa "Guardar guía")');
  await page.click('#capiGuia [data-cg="sig"]');
  await page.click('#nDoc button[data-v="Factura"]');
  await page.waitForFunction(() => capiG && capiG.i === 2, null, { timeout: 3000 }).catch(() => {});
  ok(await page.evaluate(() => capiG && capiG.i === 2), 'capi guía: al elegir Factura pasa al cliente');
  await page.click('#nElegir'); await page.waitForSelector('#ecQ'); await page.waitForTimeout(400);
  ok(await page.isHidden('#capiGuia'), 'capi guía: mientras eliges el cliente no estorba');
  await page.click('#ecLista button:has-text("Don Pepe")');
  await page.waitForFunction(() => capiG && capiG.i === 3, null, { timeout: 3000 }).catch(() => {});
  ok(await page.evaluate(() => capiG && capiG.i === 3) && await page.isVisible('#capiGuia'), 'capi guía: con el cliente elegido pasa a los productos');
  await agregar(page, '102', 1);
  await page.waitForFunction(() => capiG && capiG.i === 4, null, { timeout: 3000 }).catch(() => {});
  ok(await page.evaluate(() => capiG && capiG.i === 4), 'capi guía: con un producto agregado muestra la lista');
  await page.click('#capiGuia [data-cg="sig"]');
  ok(await page.evaluate(() => capiG && capiG.i === 6), 'capi guía: en un despacho se salta el abono y llega a "Guardar guía"');
  await page.click('#nGuardar');
  await page.waitForFunction(() => !capiG, null, { timeout: 4000 }).catch(() => {});
  ok(S.guias.length === 1 && (await texto(page, '#capiGuia')).includes('Muy bien'), 'capi guía: la guía quedó guardada y dice "¡Muy bien, capitán!"');
  await page.waitForSelector('#gPdf');
  ok(await page.isVisible('#ventanaIn .capi-mini'), 'capi: en la guía abierta va chico en el título');
  await page.evaluate(() => cerrarVentana());
  // "¿Te ayudo?" en la ficha del cliente
  await page.evaluate(() => { capiEscala = 0.0001; irA('clientes'); }); await page.click('#clNuevo'); await page.waitForSelector('#fcNom');
  await page.evaluate(() => capiLentoTick());
  ok(await page.isHidden('#capiSug'), 'capi demora: si no está haciendo nada, no interrumpe');
  await page.click('#fcRut'); await page.keyboard.type('1'); await page.click('#fcNom');
  await page.evaluate(() => capiLentoTick());
  ok(await page.isVisible('#capiSug') && (await texto(page, '#capiSug')).includes('ficha del cliente'), 'capi demora: después de un rato intentando, ofrece ayuda');
  await page.click('#capiSug [data-cs="g"]');
  ok(await page.evaluate(() => capiG && capiG.id === 'cliente' && capiG.i === 1) && await page.inputValue('#fcRut') === '1', '"Guíame" sigue en la misma ficha sin borrar lo escrito');
  await page.evaluate(() => { capiGuiaFin(true); cerrarVentana(); });
  // Buscar sin encontrar dos veces: late a Capi sin quitar el cursor
  await page.evaluate(() => irA('nueva'));
  await page.fill('#nQ', 'zzqq'); await page.waitForTimeout(1500); await page.fill('#nQ', 'xxyy'); await page.waitForTimeout(1500);
  ok(await page.evaluate(() => document.getElementById('capiCab').classList.contains('capi-pulso') && document.activeElement.id === 'nQ') && await page.isHidden('#capiPanel'),
    'capi: dos búsquedas sin resultado lo hacen latir, sin abrirse ni quitar el cursor');
  await page.click('#capiCab');
  ok((await texto(page, '#capiPanel')).includes('¿No encuentras un producto?'), 'capi: al tocarlo ayuda a encontrar el producto');
  await page.keyboard.press('Escape');
  ok(await page.isHidden('#capiPanel'), 'capi: Escape lo cierra');
  // Silenciar en el Menú
  await page.click('#hMenu'); await page.click('#mCapi');
  ok(await page.evaluate(() => capiSilencio()) && await page.isHidden('#capiCab'), 'capi: en el Menú se silencia');
  await page.click('#mCapi'); await page.evaluate(() => cerrarVentana());
  ok(await page.evaluate(() => !capiSilencio()) && await page.isVisible('#capiCab'), 'capi: y se vuelve a activar');
  ok(await page.evaluate(() => { const u = usuario; usuario = Object.assign({}, u, { rol: 'empleado' }); const r = !capiGuiaPuede('precio') && capiGuiaPuede('guia') && capiGuiaPuede('cliente'); usuario = u; return r; }), 'capi: la guía de precios solo para el administrador');
  await ctx.close();
  // Celular
  const c2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p2 = await c2.newPage(); p2.on('pageerror', e => errores.push(e.message));
  await conectar(p2, nuevoServidor()); await p2.goto(URL_APP); await ingresar(p2); await pin(p2, 'Cristobal', '1234');
  await p2.evaluate(() => irA('inicio')); await p2.waitForTimeout(300);
  await foto(p2, 'capi-2-cel-inicio');
  await p2.evaluate(() => irA('nueva'));
  const tapa = await p2.evaluate(() => { const a = document.getElementById('capiCab').getBoundingClientRect(), b = document.getElementById('nGuardar').getBoundingClientRect(); return a.top < b.bottom && b.top < a.bottom && a.left < b.right && b.left < a.right; });
  ok(!tapa && await p2.isHidden('#capiBot'), 'capi celular: en Nueva guía no tapa "Guardar guía"');
  await c2.close();
  ok(errores.length === 0, 'capi: sin errores' + (errores.length ? ' (' + errores.join(' | ') + ')' : ''));
}

async function pruebaVersion(browser) {
  // Web / programa de Windows: si la página publicada cambia, avisa para actualizar
  let S = nuevoServidor(), pagina = '<html>caja v1</html>', pedidas = 0;
  let ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  let page = await ctx.newPage(); const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.addInitScript(() => { window.__probarVersion = 'https://prueba.local/guias/index.html'; });
  await page.route('https://prueba.local/**', r => { pedidas++; r.fulfill({ status: 200, contentType: 'text/html', headers: { 'Access-Control-Allow-Origin': '*' }, body: pagina }); });
  await conectar(page, S); await page.goto(URL_APP);
  await page.waitForFunction(() => verBase != null, null, { timeout: 8000 });
  ok(pedidas === 1 && await page.isHidden('#avisoVer'), 'versión web: al abrir anota la versión publicada y no avisa');
  await page.evaluate(() => revisarVersion(true));
  ok(await page.isHidden('#avisoVer'), 'versión web: sin cambios no avisa');
  pagina = '<html>caja v2</html>';
  await page.evaluate(() => revisarVersion(true));
  await page.waitForSelector('#avisoVer:not(.oculto)');
  ok((await texto(page, '#avisoVer')).includes('Hay una versión nueva de Guías') && (await texto(page, '#avOk')) === 'Actualizar', 'versión web: si se publicó otra versión avisa con "Actualizar"');
  await foto(page, 'version-web');
  await page.click('#avLuego');
  await page.evaluate(() => revisarVersion(true));
  ok(await page.isHidden('#avisoVer'), 'versión web: "Más tarde" lo oculta (no vuelve enseguida)');
  await page.evaluate(() => { localStorage.removeItem('guias.verdesc.v1'); return revisarVersion(true); });
  await page.waitForSelector('#avisoVer:not(.oculto)');
  await Promise.all([page.waitForEvent('load'), page.click('#avOk')]);
  ok(await page.isHidden('#avisoVer'), 'versión web: "Actualizar" recarga Guías');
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
  ok((await texto(page, '#avOk')) === 'Descargar' && (await page.getAttribute('#avOk', 'href')) === 'https://cristobalncnc123-cmyk.github.io/EL_timonel/descargar/?app=guias',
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
  ok((await texto(page, '#baTx')).includes('Tienes la última versión') && (await texto(page, '#baTx')).includes(VER_GUIAS) && await page.isHidden('#avisoVer') && await page.isHidden('#baOtra'),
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
  try {
    await prueba(browser);
    await pruebaSinLicencia(browser);
    await pruebaSinInventario(browser);
    await pruebaUsuarios(browser);
    await pruebaPinServidor(browser);
    await pruebaSeguridad(browser);
    await pruebaSinInternet(browser);
    await pruebaVersion(browser); await pruebaIngresoSoporte(browser); await pruebaPrimerosPasos(browser); await pruebaPantallasVacias(browser); await pruebaPantallaAncha(browser); await pruebaWhatsapp(browser); await pruebaCobranza(browser); await pruebaDemo(browser); await pruebaActualizarSola(browser);
    await pruebaExento(browser);
    await pruebaMarca(browser);
    await pruebaRespaldo(browser);
    await pruebaTema(browser);
    await pruebaVolverPin(browser);
    await pruebaEnlacesWindows(browser);
    await pruebaRut(browser);
    await pruebaCapi(browser);
    await pruebaCapiEntiende(browser);
    await pruebaCapiExplica(browser);
    await pruebaCapiAprende(browser);
    await pruebaHabituales(browser);
    await pruebaCapiFechas(browser);
    await pruebaCapiGuiasCliente(browser);
    await pruebaCapiVoz(browser);
    await pruebaRetiroBodega(browser);
  } catch (e) { mal++; console.log('FALLA (error) ' + (e && e.stack || e)); }
  await browser.close();
  console.log('\n' + bien + ' bien, ' + mal + ' mal');
  process.exit(mal ? 1 : 0);
})();
