// El Timonel · Edge Function "sii" (boleta electrónica). JavaScript simple: también se prueba con Node.
//
//   POST { accion: "estado", us, pase }                       → configuración (sin secretos), folios y documentos
//   POST { accion: "config", us, pase, datos: {rut_emisor, razon, giro, direccion, comuna, ciudad, sucursal, unidad,
//          fch_resol, nro_resol, ambiente, activo}, pfx (base64), clave, rut_cert }   (solo admin)
//   POST { accion: "folios", us, pase, xml }                  → sube un CAF (solo admin)
//   POST { accion: "emitir", us, pase, venta_id, enviar }     → boleta de esa venta: folio + timbre (y la envía)
//   POST { accion: "enviar", us, pase }                       → manda al SII las boletas firmadas pendientes
//   POST { accion: "consultar", us, pase, track_id? }         → revisa en el SII los envíos sin resultado
//   POST { accion: "anular", us, pase, venta_id }             → nota de crédito (61) que anula la boleta de una venta
//                                                                ya anulada en la Caja (solo admin), y la envía
// Las boletas van por la API de boletas; las notas de crédito por el canal de documentos (SOAP + DTEUpload),
// de a una por envío. "enviar" además emite solo las notas que falten (ventas anuladas con boleta).
//
// Quién: la sesión de la app (cuenta del negocio) + el pase del usuario (PIN), revisados con sii_quien().
// El certificado y los folios se guardan cifrados con el secreto SII_CLAVE; la clave secreta de Supabase
// solo se usa aquí, en el servidor.
import { leerPfx } from '../_shared/sii/pfx.js';
import { leerCAF, armarBoleta, armarNotaCredito, armarEnvio, rutNormal, ahoraChile } from '../_shared/sii/boleta.js';
import {
  pedirToken, enviarBoletas, estadoEnvio, resumirEstado, pedirTokenDte, enviarDte, estadoDte, resumirEstadoDte, cifrar, descifrar,
} from '../_shared/sii/api.js';
import { leerXml } from '../_shared/sii/xml.js';
import { clavePrivada, firmarBytes, verificarBytes, deB64 } from '../_shared/sii/cripto.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const TIPOS = [39, 41, 61];

function responder(status, datos) {
  return new Response(JSON.stringify(datos), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function claves(env) {
  let publica = '', secreta = '';
  try { publica = JSON.parse(env.SUPABASE_PUBLISHABLE_KEYS || '{}').default || ''; } catch (_) { /* nada */ }
  try { secreta = JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default || ''; } catch (_) { /* nada */ }
  publica = publica || env.SUPABASE_ANON_KEY || '';
  secreta = secreta || env.SUPABASE_SERVICE_ROLE_KEY || '';
  const cab = (k) => (k.startsWith('sb_') ? { apikey: k } : { apikey: k, Authorization: 'Bearer ' + k });
  return { publica, secreta, cabSecreta: cab(secreta) };
}

async function leer(r) {
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch (_) { return t; }
}

class Aviso extends Error { constructor(m, st = 400) { super(m); this.st = st; } }

export async function manejar(req, env, f = fetch, forge) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return responder(405, { error: 'Usa POST.' });
  const URLB = (env.SUPABASE_URL || '').replace(/\/$/, '');
  const { publica, secreta, cabSecreta } = claves(env);
  if (!URLB || !publica || !secreta) return responder(500, { error: 'La función no tiene la configuración de Supabase.' });
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token || token === publica) return responder(401, { error: 'Inicia sesión en la app.' });
  let b;
  try { b = (await req.json()) || {}; } catch (_) { return responder(400, { error: 'Datos inválidos.' }); }

  const llamar = async (nombre, cuerpo, comoServidor) => {
    const r = await f(URLB + '/rest/v1/rpc/' + nombre, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(comoServidor ? cabSecreta : { apikey: publica, Authorization: 'Bearer ' + token }) },
      body: JSON.stringify(cuerpo),
    });
    const d = await leer(r);
    if (r.status === 401 && !comoServidor) throw new Aviso('La sesión venció. Vuelve a entrar.', 401);
    if (!r.ok) throw new Aviso((d && (d.message || d.msg)) || 'Error de la base (' + r.status + ')', r.status === 403 ? 403 : 400);
    return d;
  };
  const srv = (nombre, p) => llamar(nombre, { p }, true);

  try {
    const accion = String(b.accion || '');
    const admin = accion === 'config' || accion === 'folios' || accion === 'anular';
    const quien = await llamar('sii_quien', { p: { us: b.us, pase: b.pase, admin } }, false);
    const neg = quien.negocio_id;
    const CLAVE = env.SII_CLAVE || '';

    const credencial = async (cfg) => {
      if (!cfg || !cfg.cert_cifrado) throw new Aviso('Falta subir el certificado digital.');
      const c = JSON.parse(await descifrar(CLAVE, cfg.cert_cifrado, 'cert:' + neg));
      return (await leerPfx(deB64(c.pfx), c.clave, forge)).cred;
    };
    // Cada canal tiene su propio token (se guarda como "<ambiente>" o "<ambiente>:dte").
    const tokenSii = async (cfg, cred, nuevo, dte) => {
      const amb = cfg.ambiente + (dte ? ':dte' : '');
      if (!nuevo) {
        const t = await srv('sii_srv_token', { negocio_id: neg, ambiente: amb });
        if (t) return t;
      }
      const t = await (dte ? pedirTokenDte : pedirToken)(cfg.ambiente, cred, f);
      await srv('sii_srv_token', { negocio_id: neg, ambiente: amb, token: t });
      return t;
    };
    const conToken = async (cfg, cred, fn, dte = false) => {
      try { return await fn(await tokenSii(cfg, cred, false, dte)); } catch (e) {
        if (!e.token) throw e;
        return fn(await tokenSii(cfg, cred, true, dte));
      }
    };
    const emisorDe = (cfg) => ({
      rut: cfg.rut_emisor, razon: cfg.razon, giro: cfg.giro, acteco: cfg.acteco, direccion: cfg.direccion,
      comuna: cfg.comuna, ciudad: cfg.ciudad, sucursal: cfg.sucursal,
    });
    const itemsDe = (v) => v.items.map((i) => ({ nombre: i.nom, cant: Number(i.cant), precio: Number(i.pre), exento: !!i.exento, codigo: i.cod || '' }));
    const salida = (doc) => ({ id: doc.id, tipo: doc.tipo, folio: doc.folio, fecha: doc.fecha, total: doc.total, ted: doc.ted, estado: doc.estado });

    // Boleta de una venta: reserva el folio (o usa el que ya tiene), la arma, la firma y la guarda.
    const emitirBoleta = async (ventaId, tipo) => {
      const r = await srv('sii_srv_reservar', { negocio_id: neg, venta_id: ventaId, us: quien.us, tipo: tipo || 39 });
      let doc = r.doc;
      if (doc.estado === 'reservado' || !doc.ted) {
        const cfg = r.config;
        const v = r.venta;
        const caf = leerCAF(await descifrar(CLAVE, r.caf_cifrado, 'caf:' + neg));
        const cred = await credencial(cfg);
        const bol = await armarBoleta({
          tipo: doc.tipo, folio: doc.folio, fecha: doc.fecha, momento: ahoraChile(),
          emisor: emisorDe(cfg), items: itemsDe(v), descuento: Number(v.descuento || 0),
        }, caf, cred);
        if (Math.round(Number(v.total)) !== bol.total) {
          throw new Aviso(`El total de la boleta ($${bol.total}) no cuadra con el de la venta ($${Math.round(Number(v.total))})`);
        }
        doc = await srv('sii_srv_firmado', { negocio_id: neg, id: doc.id, xml: bol.xml, ted: bol.ted, total: bol.total, fecha: doc.fecha });
      }
      return salida(doc);
    };

    // Nota de crédito que anula la boleta de una venta anulada. null si la venta no tenía boleta.
    const emitirNota = async (ventaId) => {
      let r = await srv('sii_srv_reservar_nc', { negocio_id: neg, venta_id: ventaId, us: quien.us });
      if (r.boleta_pendiente) {
        await emitirBoleta(ventaId, r.boleta.tipo);             // el folio de la boleta ya se usó: se termina primero
        r = await srv('sii_srv_reservar_nc', { negocio_id: neg, venta_id: ventaId, us: quien.us });
      }
      if (r.sin_boleta || !r.doc) return null;
      let doc = r.doc;
      if (doc.estado === 'reservado' || !doc.ted) {
        const cfg = r.config, v = r.venta, b = r.boleta;
        const caf = leerCAF(await descifrar(CLAVE, r.caf_cifrado, 'caf:' + neg));
        const cred = await credencial(cfg);
        const motivo = String(v.anul_mot || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
        const nc = await armarNotaCredito({
          folio: doc.folio, fecha: doc.fecha, momento: ahoraChile(), emisor: emisorDe(cfg),
          ref: { tipo: Number(b.tipo), folio: Number(b.folio), fecha: b.fecha },
          razon: 'Anula boleta' + (motivo ? ': ' + motivo : ''),
          items: itemsDe(v), descuento: Number(v.descuento || 0),
        }, caf, cred);
        if (Math.round(Number(b.total)) !== nc.total) {
          throw new Aviso(`El total de la nota de crédito ($${nc.total}) no cuadra con el de la boleta ($${Math.round(Number(b.total))})`);
        }
        doc = await srv('sii_srv_firmado', { negocio_id: neg, id: doc.id, xml: nc.xml, ted: nc.ted, total: nc.total, fecha: doc.fecha });
      }
      return { ...salida(doc), boleta: { tipo: Number(r.boleta.tipo), folio: Number(r.boleta.folio) } };
    };

    const enviar = async () => {
      const cfg = await srv('sii_srv_config', { negocio_id: neg });
      const out = { enviados: 0 };
      // 1) Notas de crédito que falten (ventas anuladas con boleta): se ponen al día solas.
      for (const vid of await srv('sii_srv_nc_faltantes', { negocio_id: neg, max: 20 })) {
        try { await emitirNota(vid); } catch (e) { out.notas_error = e.message; break; }
      }
      // 2) Boletas por la API de boletas, hasta 500 por envío.
      const pend = await srv('sii_srv_pendientes', { negocio_id: neg, max: 500 });
      const notas = await srv('sii_srv_pendientes', { negocio_id: neg, max: 20, tipos: [61] });
      if (!pend.length && !notas.length) return out;
      const cred = await credencial(cfg);
      const caratula = { rutEmisor: cfg.rut_emisor, rutEnvia: cfg.cert_rut, fchResol: cfg.fch_resol, nroResol: cfg.nro_resol };
      if (pend.length) {
        const xml = await armarEnvio(caratula, pend.map((d) => ({ tipo: d.tipo, dte: dteDe(d.xml) })), cred);
        const r = await conToken(cfg, cred, (t) => enviarBoletas(cfg.ambiente, { rutEnvia: cfg.cert_rut, rutEmisor: cfg.rut_emisor, xml }, t, f));
        await srv('sii_srv_enviado', { negocio_id: neg, track_id: String(r.trackid), estado: r.estado || 'REC', respuesta: r, ids: pend.map((d) => d.id) });
        Object.assign(out, { enviados: pend.length, track_id: String(r.trackid), estado: r.estado || 'REC' });
      }
      // 3) Notas de crédito por el canal de documentos, de a una (así el resultado de cada envío es de esa nota).
      if (notas.length) {
        out.notas = 0;
        try {
          for (const d of notas) {
            const xml = await armarEnvio(caratula, [{ tipo: d.tipo, dte: dteDe(d.xml) }], cred, 'EnvioDTE');
            const r = await conToken(cfg, cred, (t) => enviarDte(cfg.ambiente, { rutEnvia: cfg.cert_rut, rutEmisor: cfg.rut_emisor, xml }, t, f), true);
            await srv('sii_srv_enviado', { negocio_id: neg, track_id: String(r.trackid), estado: r.estado, respuesta: r, ids: [d.id], canal: 'dte' });
            out.notas++;
          }
        } catch (e) { out.notas_error = e.message; }
      }
      return out;
    };

    if (accion === 'estado') {
      return responder(200, await llamar('sii_estado', {}, false));
    }

    if (accion === 'config') {
      const d = b.datos || {};
      const p = { negocio_id: neg };
      for (const k of ['razon', 'giro', 'direccion', 'comuna', 'ciudad', 'sucursal', 'unidad', 'fch_resol', 'nro_resol', 'activo']) {
        if (k in d) p[k] = d[k];
      }
      if ('acteco' in d) {
        const a = String(d.acteco ?? '').trim();
        if (a && !/^[1-9]\d{0,5}$/.test(a)) throw new Aviso('El código de actividad económica son hasta 6 números (p. ej. 472101)');
        p.acteco = a;
      }
      if ('rut_emisor' in d) p.rut_emisor = rutNormal(d.rut_emisor);
      if ('ambiente' in d) {
        if (!['certificacion', 'produccion'].includes(d.ambiente)) throw new Aviso('Ambiente no válido');
        p.ambiente = d.ambiente;
      }
      if (b.pfx) {
        if (!forge) throw new Aviso('Falta node-forge en la función', 500);
        const pfxB = deB64(b.pfx);
        const c = await leerPfx(pfxB, b.clave, forge);
        if (new Date(c.hasta) < new Date()) throw new Aviso('El certificado venció el ' + c.hasta.slice(0, 10));
        const rutDado = b.rut_cert ? rutNormal(b.rut_cert) : '';
        if (rutDado && c.rut && rutDado !== c.rut) throw new Aviso(`El certificado es del RUT ${c.rut}, no del ${rutDado}`);
        const rut = rutDado || c.rut;
        if (!rut) throw new Aviso('Escribe el RUT del titular del certificado');
        p.cert_rut = rut;
        p.cert_nombre = c.nombre;
        p.cert_vence = c.hasta;
        p.cert_cifrado = await cifrar(CLAVE, JSON.stringify({ pfx: b.pfx, clave: String(b.clave ?? '') }), 'cert:' + neg);
      }
      return responder(200, await srv('sii_srv_config_guardar', p));
    }

    if (accion === 'folios') {
      const cfg = await srv('sii_srv_config', { negocio_id: neg });
      if (!cfg || !cfg.rut_emisor) throw new Aviso('Primero guarda el RUT del emisor.');
      const caf = leerCAF(String(b.xml || ''));
      if (caf.rut !== cfg.rut_emisor) throw new Aviso(`Estos folios son del RUT ${caf.rut} y el emisor es ${cfg.rut_emisor}`);
      if (!TIPOS.includes(caf.tipo)) throw new Aviso(`Por ahora solo se usan folios de boleta (39 o 41) y de nota de crédito (61); estos son del tipo ${caf.tipo}`);
      const k = await clavePrivada(caf.rsask);
      const prueba = new Uint8Array([1, 2, 3]);
      if (!(await verificarBytes(caf.modulo, caf.exponente, await firmarBytes(k, prueba), prueba))) {
        throw new Aviso('El archivo de folios está dañado (la clave no calza)');
      }
      const r = await srv('sii_srv_caf_guardar', {
        negocio_id: neg, ambiente: cfg.ambiente, tipo: caf.tipo, desde: caf.desde, hasta: caf.hasta, fecha: caf.fecha,
        caf_cifrado: await cifrar(CLAVE, String(b.xml), 'caf:' + neg),
      });
      return responder(200, { ...r, tipo: caf.tipo, desde: caf.desde, hasta: caf.hasta, estado: await llamar('sii_estado', {}, false) });
    }

    if (accion === 'emitir') {
      const out = await emitirBoleta(b.venta_id, b.tipo);
      if (b.enviar) {
        try { out.envio = await enviar(); } catch (e) { out.envio = { error: e.message }; }
      }
      return responder(200, out);
    }

    if (accion === 'anular') {
      const nota = await emitirNota(b.venta_id);
      if (!nota) return responder(200, { sin_boleta: true });
      const out = { ...nota };
      try { out.envio = await enviar(); } catch (e) { out.envio = { error: e.message }; }
      return responder(200, out);
    }

    if (accion === 'enviar') return responder(200, await enviar());

    if (accion === 'consultar') {
      const cfg = await srv('sii_srv_config', { negocio_id: neg });
      const tracks = await srv('sii_srv_por_revisar', { negocio_id: neg, track_id: b.track_id || null });
      const tracksDte = await srv('sii_srv_por_revisar', { negocio_id: neg, track_id: b.track_id || null, canal: 'dte' });
      if (!tracks.length && !tracksDte.length) return responder(200, { revisados: [] });
      const cred = await credencial(cfg);
      const revisados = [];
      const guardar = async (t, res, d, canal) => {
        await srv('sii_srv_resultado', { negocio_id: neg, track_id: t, estado: res.estado, final: res.final, rechazados: res.rechazados, respuesta: d });
        revisados.push({ track_id: t, canal, estado: res.estado, final: res.final, rechazados: res.rechazados.length });
      };
      for (const t of tracks) {
        const d = await conToken(cfg, cred, (tok) => estadoEnvio(cfg.ambiente, cfg.rut_emisor, t, tok, f));
        await guardar(t, resumirEstado(d), d, 'boleta');
      }
      for (const t of tracksDte) {
        const d = await conToken(cfg, cred, (tok) => estadoDte(cfg.ambiente, cfg.rut_emisor, t, tok, f), true);
        await guardar(t, resumirEstadoDte(d), d, 'dte');
      }
      return responder(200, { revisados });
    }

    return responder(400, { error: 'Acción desconocida.' });
  } catch (e) {
    if (e instanceof Aviso) return responder(e.st, { error: e.message });
    return responder(400, { error: e && e.message ? e.message : String(e) });
  }
}

// El DTE firmado (texto) vuelve a ser árbol para meterlo en el envío tal cual (leerXml respeta sus espacios).
function dteDe(xml) {
  return leerXml(String(xml));
}
