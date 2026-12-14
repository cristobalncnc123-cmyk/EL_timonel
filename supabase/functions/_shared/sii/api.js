// Conversación con el SII (API REST de boletas electrónicas) y cifrado de los secretos guardados.
// `f` es fetch (se pasa como parámetro para poder probar sin internet).
import { E, documento, leerXml, buscar, texto, aLatin1 } from './xml.js';
import { firmar } from './firma.js';
import { b64, deB64, utf8 } from './cripto.js';

export const HOSTS = {
  certificacion: { api: 'https://apicert.sii.cl', envio: 'https://pangal.sii.cl' },
  produccion: { api: 'https://api.sii.cl', envio: 'https://rahue.sii.cl' },
};
const AGENTE = 'Mozilla/4.0 ( compatible; PROG 1.0; Windows NT)';

function hosts(ambiente) {
  const h = HOSTS[ambiente];
  if (!h) throw new Error('Ambiente del SII no válido: ' + ambiente);
  return h;
}

async function respuestaXml(r, que) {
  const t = await r.text();
  if (!r.ok) throw new Error(`El SII no entregó ${que} (HTTP ${r.status})`);
  let x;
  try { x = leerXml(t); } catch (e) { throw new Error(`Respuesta del SII no válida al pedir ${que}`); }
  const estado = texto(buscar(x, 'ESTADO')).trim();
  if (estado && estado !== '00') {
    const glosa = texto(buscar(x, 'GLOSA')).trim();
    throw new Error(`El SII rechazó ${que}: ${estado}${glosa ? ' ' + glosa : ''}`);
  }
  return x;
}

// Token: semilla → semilla firmada con el certificado → token.
export async function pedirToken(ambiente, cred, f = fetch) {
  const h = hosts(ambiente);
  const r1 = await f(h.api + '/recursos/v1/boleta.electronica.semilla', { headers: { Accept: 'application/xml', 'User-Agent': AGENTE } });
  const semilla = texto(buscar(await respuestaXml(r1, 'la semilla'), 'SEMILLA')).trim();
  if (!semilla) throw new Error('El SII no entregó la semilla');
  const g = E('getToken', [E('item', [E('Semilla', semilla)])]);
  await firmar(g, '', cred);
  const r2 = await f(h.api + '/recursos/v1/boleta.electronica.token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/xml', Accept: 'application/xml', 'User-Agent': AGENTE },
    body: aLatin1(documento(g)),
  });
  const token = texto(buscar(await respuestaXml(r2, 'el token'), 'TOKEN')).trim();
  if (!token) throw new Error('El SII no entregó el token');
  return token;
}

async function respuestaJson(r, que) {
  const t = await r.text();
  let d = null;
  try { d = t ? JSON.parse(t) : null; } catch (e) { /* no es JSON */ }
  if (r.status === 401 || r.status === 403) { const e = new Error('El SII no aceptó el token'); e.token = true; throw e; }
  if (!r.ok || !d) throw new Error(`El SII no aceptó ${que} (HTTP ${r.status})${t ? ': ' + t.slice(0, 200) : ''}`);
  return d;
}

const partes = (rut) => { const [n, dv] = String(rut).split('-'); return { n, dv }; };

// Sube un EnvioBOLETA (texto XML) → { trackid, estado, ... }
export async function enviarBoletas(ambiente, { rutEnvia, rutEmisor, xml }, token, f = fetch) {
  const h = hosts(ambiente);
  const s = partes(rutEnvia), c = partes(rutEmisor);
  const fd = new FormData();
  fd.append('rutSender', s.n);
  fd.append('dvSender', s.dv);
  fd.append('rutCompany', c.n);
  fd.append('dvCompany', c.dv);
  fd.append('archivo', new Blob([aLatin1(xml)], { type: 'application/xml' }), 'envio.xml');
  const r = await f(h.envio + '/recursos/v1/boleta.electronica.envio', {
    method: 'POST', body: fd,
    headers: { Cookie: 'TOKEN=' + token, Accept: 'application/json', 'User-Agent': AGENTE },
  });
  const d = await respuestaJson(r, 'el envío');
  if (!d.trackid) throw new Error('El SII no entregó el número de seguimiento: ' + JSON.stringify(d).slice(0, 200));
  return d;
}

// Estado de un envío → respuesta del SII (estado, estadistica, detalle_rep_rech)
export async function estadoEnvio(ambiente, rutEmisor, trackId, token, f = fetch) {
  const h = hosts(ambiente);
  const r = await f(`${h.api}/recursos/v1/boleta.electronica.envio/${rutEmisor}-${trackId}`, {
    headers: { Cookie: 'TOKEN=' + token, Accept: 'application/json', 'User-Agent': AGENTE },
  });
  return respuestaJson(r, 'la consulta del envío');
}

// Estados de un envío que ya no cambian. EPR = procesado; los demás = rechazado entero.
export const FINALES = ['EPR', 'RCH', 'RCT', 'RFR', 'RSC', 'RCO'];
// Resumen para guardar: rechazados/reparos por documento.
export function resumirEstado(d) {
  const estado = String(d.estado || '');
  const rechazados = (d.detalle_rep_rech || []).map((x) => ({
    tipo: Number(x.tipo), folio: Number(x.folio), estado: x.estado,
    detalle: { descripcion: x.descripcion, error: x.error },
  }));
  return { estado, final: FINALES.includes(estado), rechazados };
}

// ---- Cifrado de secretos (AES-GCM, clave en el secreto SII_CLAVE de la función) ----
// SII_CLAVE: 32 bytes en base64, o una frase larga (24 caracteres o más) que se convierte en clave con SHA-256.
async function claveAes(secreto) {
  secreto = String(secreto || '').trim();
  let k = /^[A-Za-z0-9+/]{43}=$/.test(secreto) ? deB64(secreto) : null;
  if (!k || k.length !== 32) {
    if (secreto.length < 24) throw new Error('Falta la clave de cifrado SII_CLAVE (una frase de 24 caracteres o más) en los secretos de la función');
    k = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(secreto)));
  }
  return crypto.subtle.importKey('raw', k, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
// `para` amarra el texto cifrado a su negocio y uso (no se puede copiar a otro).
export async function cifrar(claveB64, texto, para) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(para) }, await claveAes(claveB64), utf8(texto));
  return 'v1:' + b64(iv) + ':' + b64(new Uint8Array(c));
}
export async function descifrar(claveB64, cifrado, para) {
  const [v, iv, c] = String(cifrado || '').split(':');
  if (v !== 'v1' || !iv || !c) throw new Error('Dato cifrado no válido');
  const k = await claveAes(claveB64);
  try {
    const t = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deB64(iv), additionalData: utf8(para) }, k, deB64(c));
    return new TextDecoder().decode(t);
  } catch (e) {
    throw new Error('No se pudo descifrar (¿cambió la clave SII_CLAVE?): vuelve a subir el certificado o los folios');
  }
}
