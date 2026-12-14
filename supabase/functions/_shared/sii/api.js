// Conversación con el SII (API REST de boletas electrónicas) y cifrado de los secretos guardados.
// `f` es fetch (se pasa como parámetro para poder probar sin internet).
import { E, documento, leerXml, buscar, texto, aLatin1 } from './xml.js';
import { firmar } from './firma.js';
import { b64, deB64, utf8 } from './cripto.js';

// api/envio: boletas (API REST). dte: notas de crédito y demás documentos (servicios SOAP y DTEUpload).
export const HOSTS = {
  certificacion: { api: 'https://apicert.sii.cl', envio: 'https://pangal.sii.cl', dte: 'https://maullin.sii.cl' },
  produccion: { api: 'https://api.sii.cl', envio: 'https://rahue.sii.cl', dte: 'https://palena.sii.cl' },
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
  return revisarXml(t, que);
}
function revisarXml(t, que) {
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
  const r2 = await f(h.api + '/recursos/v1/boleta.electronica.token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/xml', Accept: 'application/xml', 'User-Agent': AGENTE },
    body: aLatin1(await semillaFirmada(semilla, cred)),
  });
  const token = texto(buscar(await respuestaXml(r2, 'el token'), 'TOKEN')).trim();
  if (!token) throw new Error('El SII no entregó el token');
  return token;
}

async function semillaFirmada(semilla, cred) {
  const g = E('getToken', [E('item', [E('Semilla', semilla)])]);
  await firmar(g, '', cred);
  return documento(g);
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

// ---- Canal de documentos tributarios (notas de crédito, facturas…): servicios SOAP + DTEUpload ----
const AGENTE_DTE = 'Mozilla/4.0 (compatible; PROG 1.0; Windows NT 5.0; YComp 5.0.2.4)';
const escXml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Llama un servicio SOAP del SII y devuelve el XML que viene dentro de <metodoReturn> (ya leído).
async function soap(url, metodo, params, que, f) {
  const cuerpo = Object.entries(params).map(([k, v]) => `<${k}>${escXml(v)}</${k}>`).join('');
  const r = await f(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""', 'User-Agent': AGENTE_DTE },
    body: '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">' +
      `<soapenv:Body><${metodo}>${cuerpo}</${metodo}></soapenv:Body></soapenv:Envelope>`,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`El SII no entregó ${que} (HTTP ${r.status})`);
  let x;
  try { x = leerXml(t); } catch (e) { throw new Error(`Respuesta del SII no válida al pedir ${que}`); }
  const ret = buscar(x, metodo + 'Return');
  if (!ret) {
    const falla = texto(buscar(x, 'faultstring')).trim();
    throw new Error(`El SII no entregó ${que}${falla ? ': ' + falla : ''}`);
  }
  return texto(ret).trim();
}

// Token para el canal de documentos: semilla (CrSeed) → semilla firmada (GetTokenFromSeed) → token.
export async function pedirTokenDte(ambiente, cred, f = fetch) {
  const h = hosts(ambiente).dte;
  const s = revisarXml(await soap(h + '/DTEWS/CrSeed.jws', 'getSeed', {}, 'la semilla', f), 'la semilla');
  const semilla = texto(buscar(s, 'SEMILLA')).trim();
  if (!semilla) throw new Error('El SII no entregó la semilla');
  const firmada = await semillaFirmada(semilla, cred);
  const t = revisarXml(await soap(h + '/DTEWS/GetTokenFromSeed.jws', 'getToken', { pszXml: firmada }, 'el token', f), 'el token');
  const token = texto(buscar(t, 'TOKEN')).trim();
  if (!token) throw new Error('El SII no entregó el token');
  return token;
}

// Errores del envío (STATUS de RECEPCIONDTE).
const STATUS_DTE = {
  1: 'quien envía no tiene permiso para enviar', 2: 'error en el tamaño del archivo', 3: 'el archivo llegó cortado',
  5: 'no autenticado', 6: 'la empresa no está autorizada para enviar documentos', 7: 'el archivo no cumple el esquema',
  8: 'error en la firma del archivo', 9: 'sistema del SII bloqueado',
};

// Sube un EnvioDTE (texto XML) → { trackid, estado: 'REC' }
export async function enviarDte(ambiente, { rutEnvia, rutEmisor, xml }, token, f = fetch) {
  const h = hosts(ambiente).dte;
  const s = partes(rutEnvia), c = partes(rutEmisor);
  const fd = new FormData();
  fd.append('rutSender', s.n);
  fd.append('dvSender', s.dv);
  fd.append('rutCompany', c.n);
  fd.append('dvCompany', c.dv);
  fd.append('archivo', new Blob([aLatin1(xml)], { type: 'text/xml' }), 'envio.xml');
  const r = await f(h + '/cgi_dte/UPL/DTEUpload', {
    method: 'POST', body: fd,
    headers: { Cookie: 'TOKEN=' + token, Accept: '*/*', 'User-Agent': AGENTE_DTE },
  });
  const t = await r.text();
  if (r.status === 401 || r.status === 403) { const e = new Error('El SII no aceptó el token'); e.token = true; throw e; }
  if (!r.ok) throw new Error(`El SII no aceptó el envío (HTTP ${r.status})`);
  let x;
  try { x = leerXml(t); } catch (e) { throw new Error('Respuesta del SII no válida al enviar: ' + t.slice(0, 200)); }
  const st = Number(texto(buscar(x, 'STATUS')).trim());
  const track = texto(buscar(x, 'TRACKID')).trim();
  if (st !== 0 || !track) {
    const e = new Error('El SII rechazó el envío: ' + (STATUS_DTE[st] || 'código ' + st));
    if (st === 5) e.token = true;
    throw e;
  }
  return { trackid: track, estado: 'REC' };
}

// Estado de un envío del canal de documentos (QueryEstUp).
// → { estado, glosa, informados, aceptados, rechazados, reparos }
export async function estadoDte(ambiente, rutEmisor, trackId, token, f = fetch) {
  const h = hosts(ambiente).dte;
  const c = partes(rutEmisor);
  const t = await soap(h + '/DTEWS/QueryEstUp.jws', 'getEstUp', { RutCompania: c.n, DvCompania: c.dv, TrackId: trackId, Token: token }, 'el estado del envío', f);
  let x;
  try { x = leerXml(t); } catch (e) { throw new Error('Respuesta del SII no válida al consultar el envío'); }
  const v = (n) => texto(buscar(x, n)).trim();
  const estado = v('ESTADO'), glosa = v('GLOSA');
  if (/^(001|002|003)$/.test(estado) || /token/i.test(glosa)) { const e = new Error('El SII no aceptó el token'); e.token = true; throw e; }
  if (/^-/.test(estado)) throw new Error(`El SII no pudo consultar el envío: ${estado} ${glosa}`.trim());
  const n = (k) => Number(v(k)) || 0;
  return { estado, glosa, informados: n('INFORMADOS'), aceptados: n('ACEPTADOS'), rechazados: n('RECHAZADOS'), reparos: n('REPAROS') };
}

// Resumen del estado de un envío del canal de documentos. Las notas de crédito se envían de a una, así que un
// rechazo o reparo es de ese documento (va sin tipo ni folio: se aplica a los documentos del envío).
export function resumirEstadoDte(d) {
  const estado = String(d.estado || '');
  const final = FINALES.includes(estado);
  let rechazados = [];
  if (final && estado === 'EPR') {
    if (d.rechazados > 0) rechazados = [{ estado: 'RCH', detalle: { descripcion: d.glosa || 'Rechazado por el SII' } }];
    else if (d.reparos > 0) rechazados = [{ estado: 'RPR', detalle: { descripcion: d.glosa || 'Aceptado con reparos' } }];
  }
  return { estado, final, rechazados };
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
