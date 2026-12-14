// Boleta electrónica (DTE 39 afecta y 41 exenta) según EnvioBOLETA_v11.xsd del SII.
// Arma el documento, el timbre (TED, firmado con la clave del CAF) y la firma del certificado.
import { E, NS_SII, NS_XSI, xmlTexto, documento, leerXml, sinEspacios, compactar, hijo, texto, buscar, cortar, limpiar, aLatin1 } from './xml.js';
import { clavePrivada, firmarBytes, verificarBytes, b64 } from './cripto.js';
import { firmar } from './firma.js';

export const RUT_SII = '60803000-K';
export const RUT_SIN_RECEPTOR = '66666666-6';

// ---- RUT ----
export function dvRut(num) {
  let s = 0, m = 2;
  for (const d of String(num).split('').reverse()) { s += Number(d) * m; m = m === 7 ? 2 : m + 1; }
  const r = 11 - (s % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
}
// "12.345.678-k" → "12345678-K"; lanza un error si el dígito verificador no calza.
export function rutNormal(rut) {
  const t = String(rut ?? '').toUpperCase().replace(/[^0-9K]/g, '');
  if (t.length < 2) throw new Error('RUT vacío o incompleto');
  const num = t.slice(0, -1).replace(/^0+/, ''), dv = t.slice(-1);
  if (!/^\d{1,8}$/.test(num)) throw new Error('RUT no válido: ' + rut);
  if (dvRut(num) !== dv) throw new Error('El dígito verificador del RUT ' + rut + ' no corresponde');
  return num + '-' + dv;
}

// ---- Fechas (hora de Chile) ----
export function ahoraChile(fecha = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(fecha).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}
const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(f);
const esMomento = (f) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(f);

// ---- CAF (folios autorizados que entrega el SII) ----
export function leerCAF(xmlTxt) {
  let raiz;
  try { raiz = sinEspacios(leerXml(xmlTxt)); } catch (e) { throw new Error('El archivo de folios (CAF) no es un XML válido'); }
  const caf = buscar(raiz, 'CAF');
  const da = caf && hijo(caf, 'DA');
  const rng = da && hijo(da, 'RNG');
  const rsask = buscar(raiz, 'RSASK');
  if (!caf || !da || !rng || !rsask) throw new Error('El archivo no parece un CAF del SII (faltan CAF, DA, RNG o RSASK)');
  const pk = hijo(da, 'RSAPK');
  return {
    caf,                                   // elemento CAF tal cual (va dentro del timbre)
    rut: rutNormal(texto(hijo(da, 'RE'))),
    razon: texto(hijo(da, 'RS')),
    tipo: Number(texto(hijo(da, 'TD'))),
    desde: Number(texto(hijo(rng, 'D'))),
    hasta: Number(texto(hijo(rng, 'H'))),
    fecha: texto(hijo(da, 'FA')),
    idk: texto(hijo(da, 'IDK')),
    modulo: pk ? texto(hijo(pk, 'M')).trim() : '',
    exponente: pk ? texto(hijo(pk, 'E')).trim() : '',
    rsask: texto(rsask).trim(),
  };
}

// ---- Montos ----
const entero = (n) => Math.round(Number(n) || 0);
function decimal(n) {
  const t = (Math.round(Number(n) * 1e6) / 1e6).toFixed(6).replace(/\.?0+$/, '');
  return t === '' || t === '-0' ? '0' : t;
}

// Reparte un descuento de la venta entre las líneas en proporción a su monto (el resto, a la última con monto).
export function repartirDescuento(montos, descuento) {
  const d = entero(descuento);
  const total = montos.reduce((a, x) => a + x, 0);
  if (d <= 0 || total <= 0) return montos.map(() => 0);
  if (d > total) throw new Error('El descuento es mayor que el total');
  const r = montos.map((m) => Math.floor((m * d) / total));
  let resto = d - r.reduce((a, x) => a + x, 0);
  for (let i = montos.length - 1; resto > 0 && i >= 0; i--) {
    const cabe = montos[i] - r[i];
    const p = Math.min(cabe, resto);
    r[i] += p; resto -= p;
  }
  return r;
}

// Líneas y totales. items: [{ nombre, cant, precio (con IVA), exento, codigo, unidad, descuento }]
export function calcular(tipo, items, descuentoVenta = 0) {
  if (!items || !items.length) throw new Error('La boleta no tiene productos');
  if (items.length > 1000) throw new Error('Una boleta admite hasta 1000 líneas');
  const brutos = items.map((it) => {
    const c = Number(it.cant), p = Number(it.precio);
    if (!(c > 0)) throw new Error('Cantidad no válida en ' + it.nombre);
    if (!(p >= 0)) throw new Error('Precio no válido en ' + it.nombre);
    const m = entero(c * p) - entero(it.descuento);
    if (m < 0) throw new Error('El descuento supera el monto en ' + it.nombre);
    return m;
  });
  const reparto = repartirDescuento(brutos, descuentoVenta);
  const lineas = items.map((it, i) => ({
    ...it,
    nombre: cortar(it.nombre, 80) || 'Producto',
    exento: tipo === 41 ? true : !!it.exento,
    descTotal: entero(it.descuento) + reparto[i],
    monto: brutos[i] - reparto[i],
  }));
  const exento = lineas.filter((l) => l.exento).reduce((a, l) => a + l.monto, 0);
  const afecto = lineas.filter((l) => !l.exento).reduce((a, l) => a + l.monto, 0);
  const neto = Math.round(afecto / 1.19);
  return { lineas, afecto, exento, neto, iva: afecto - neto, total: afecto + exento };
}

// ---- Timbre electrónico (TED): el DD se firma con la clave privada del CAF ----
const sinSignos = (s) => cortar(String(s).replace(/&/g, ' y ').replace(/[<>"']/g, ''), 40);
export async function timbre({ rutEm, tipo, folio, fecha, rutRec, razonRec, total, item1, caf, momento }) {
  const dd = compactar(E('DD', [
    E('RE', rutEm), E('TD', tipo), E('F', folio), E('FE', fecha), E('RR', rutRec),
    E('RSR', sinSignos(razonRec || 'Sin RUT') || 'Sin RUT'),
    E('MNT', total), E('IT1', sinSignos(item1) || 'Producto'),
    caf.caf, E('TSTED', momento),
  ]));
  const ddTxt = xmlTexto(dd);
  const claveCaf = await clavePrivada(caf.rsask);
  const frmt = b64(await firmarBytes(claveCaf, aLatin1(ddTxt)));
  if (caf.modulo && !(await verificarBytes(caf.modulo, caf.exponente, Uint8Array.from(atob(frmt), (x) => x.charCodeAt(0)), aLatin1(ddTxt)))) {
    throw new Error('La clave privada del CAF no corresponde a su clave pública');
  }
  return E('TED', { version: '1.0' }, [dd, E('FRMT', { algoritmo: 'SHA1withRSA' }, frmt)]);
}

// Revisa folio, fecha, hora y CAF comunes a todos los documentos.
function revisarBase(tipo, datos, caf, rutEm) {
  const folio = Number(datos.folio);
  if (!Number.isInteger(folio) || folio < 1) throw new Error('Folio no válido');
  if (!esFecha(datos.fecha)) throw new Error('Fecha de emisión no válida (AAAA-MM-DD)');
  const momento = datos.momento || ahoraChile();
  if (!esMomento(momento)) throw new Error('Hora de firma no válida');
  if (!caf) throw new Error('Faltan los folios (CAF)');
  if (caf.rut !== rutEm) throw new Error(`Los folios son del RUT ${caf.rut} y el documento es del RUT ${rutEm}`);
  if (caf.tipo !== tipo) throw new Error(`Los folios son del tipo ${caf.tipo} y el documento es del tipo ${tipo}`);
  if (folio < caf.desde || folio > caf.hasta) throw new Error(`El folio ${folio} no está en los folios autorizados (${caf.desde} a ${caf.hasta})`);
  return { folio, momento };
}

// ---- Boleta ----
// datos = { tipo: 39|41, folio, fecha 'AAAA-MM-DD', emisor: { rut, razon, giro, direccion, comuna, ciudad, sucursal },
//           receptor?: { rut, razon }, items, descuento, momento 'AAAA-MM-DDTHH:MM:SS' }
export async function armarBoleta(datos, cafLeido, cred) {
  const tipo = Number(datos.tipo || 39);
  if (tipo !== 39 && tipo !== 41) throw new Error('Tipo de boleta no válido (39 afecta o 41 exenta)');
  const em = datos.emisor || {};
  const rutEm = rutNormal(em.rut);
  const caf = cafLeido;
  const { folio, momento } = revisarBase(tipo, datos, caf, rutEm);
  const rec = datos.receptor || {};
  const rutRec = rec.rut ? rutNormal(rec.rut) : RUT_SIN_RECEPTOR;
  const c = calcular(tipo, datos.items, datos.descuento);

  const idDoc = E('IdDoc', [E('TipoDTE', tipo), E('Folio', folio), E('FchEmis', datos.fecha), E('IndServicio', 3)]);
  const emisor = E('Emisor', [
    E('RUTEmisor', rutEm),
    em.razon ? E('RznSocEmisor', cortar(em.razon, 100)) : null,
    em.giro ? E('GiroEmisor', cortar(em.giro, 80)) : null,
    em.sucursal ? E('CdgSIISucur', em.sucursal) : null,
    em.direccion ? E('DirOrigen', cortar(em.direccion, 70)) : null,
    em.comuna ? E('CmnaOrigen', cortar(em.comuna, 20)) : null,
    em.ciudad ? E('CiudadOrigen', cortar(em.ciudad, 20)) : null,
  ]);
  const receptor = E('Receptor', [
    E('RUTRecep', rutRec),
    rec.razon ? E('RznSocRecep', cortar(rec.razon, 100)) : null,
  ]);
  const totales = E('Totales', tipo === 39 ? [
    c.afecto > 0 ? E('MntNeto', c.neto) : null,
    c.exento > 0 ? E('MntExe', c.exento) : null,
    c.afecto > 0 ? E('IVA', c.iva) : null,
    E('MntTotal', c.total),
  ] : [E('MntExe', c.exento), E('MntTotal', c.total)]);
  const detalle = c.lineas.map((l, i) => E('Detalle', [
    E('NroLinDet', i + 1),
    l.codigo ? E('CdgItem', [E('TpoCodigo', 'INT1'), E('VlrCodigo', cortar(l.codigo, 35))]) : null,
    tipo === 39 && l.exento ? E('IndExe', 1) : null,
    E('NmbItem', l.nombre),
    E('QtyItem', decimal(l.cant)),
    l.unidad ? E('UnmdItem', cortar(l.unidad, 4)) : null,
    E('PrcItem', decimal(l.precio)),
    l.descTotal > 0 ? E('DescuentoMonto', l.descTotal) : null,
    E('MontoItem', l.monto),
  ]));

  const ted = await timbre({ rutEm, tipo, folio, fecha: datos.fecha, rutRec, razonRec: rec.razon, total: c.total, item1: c.lineas[0].nombre, caf, momento });

  const id = `T${tipo}F${folio}`;
  const doc = E('Documento', { ID: id }, [
    E('Encabezado', [idDoc, emisor, receptor, totales]),
    ...detalle,
    ted,
    E('TmstFirma', momento),
  ]);
  const dte = E('DTE', { xmlns: NS_SII, version: '1.0' }, [doc]);
  if (cred) await firmar(dte, id, cred);
  return {
    dte, id, tipo, folio, total: c.total, neto: c.neto, iva: c.iva, exento: c.exento,
    ted: xmlTexto(compactar(ted)),        // texto del timbre para el código PDF417 del ticket
    xml: documento(dte),
  };
}

// ---- Nota de crédito (DTE 61) que anula una boleta, según DTE_v10.xsd ----
// datos = { folio, fecha, momento, emisor: { rut, razon, giro, acteco, direccion, comuna, ciudad, sucursal },
//           ref: { tipo: 39|41, folio, fecha }, razon, items, descuento }  (los mismos productos y descuento de la boleta)
// Los precios van con IVA incluido (MntBruto = 1), igual que en la boleta, así los totales salen idénticos.
export const MAX_LINEAS_DTE = 60;
export async function armarNotaCredito(datos, cafLeido, cred) {
  const tipo = 61;
  const em = datos.emisor || {};
  const rutEm = rutNormal(em.rut);
  const caf = cafLeido;
  const { folio, momento } = revisarBase(tipo, datos, caf, rutEm);
  const ref = datos.ref || {};
  const tRef = Number(ref.tipo);
  if (![39, 41].includes(tRef)) throw new Error('La nota de crédito debe hacer referencia a una boleta (39 o 41)');
  if (!(Number(ref.folio) >= 1) || !esFecha(ref.fecha)) throw new Error('Faltan el folio o la fecha de la boleta que se anula');
  for (const [k, n] of [['razon', 'la razón social'], ['giro', 'el giro'], ['direccion', 'la dirección'], ['comuna', 'la comuna']]) {
    if (!limpiar(em[k])) throw new Error(`Para la nota de crédito falta ${n} de la empresa`);
  }
  const acteco = String(em.acteco ?? '').trim();
  if (!/^[1-9]\d{0,5}$/.test(acteco)) throw new Error('Para la nota de crédito falta el código de actividad económica (Acteco) de la empresa');

  const c = calcular(tRef, datos.items, datos.descuento);
  // Más de 60 líneas no caben en un DTE: se resumen en una línea afecta y una exenta.
  let lineas = c.lineas;
  if (lineas.length > MAX_LINEAS_DTE) {
    const glosa = `Anula boleta N° ${ref.folio}`;
    lineas = [
      c.afecto > 0 ? { nombre: glosa + ' (afecto)', cant: 1, precio: c.afecto, monto: c.afecto, exento: false, descTotal: 0 } : null,
      c.exento > 0 ? { nombre: glosa + ' (exento)', cant: 1, precio: c.exento, monto: c.exento, exento: true, descTotal: 0 } : null,
    ].filter(Boolean);
  }
  const todoExento = c.afecto === 0;
  const rutRec = RUT_SIN_RECEPTOR, razonRec = 'Cliente sin RUT';

  const idDoc = E('IdDoc', [E('TipoDTE', tipo), E('Folio', folio), E('FchEmis', datos.fecha), todoExento ? null : E('MntBruto', 1)]);
  const emisor = E('Emisor', [
    E('RUTEmisor', rutEm),
    E('RznSoc', cortar(em.razon, 100)),
    E('GiroEmis', cortar(em.giro, 80)),
    E('Acteco', acteco),
    em.sucursal ? E('CdgSIISucur', em.sucursal) : null,
    E('DirOrigen', cortar(em.direccion, 70)),
    E('CmnaOrigen', cortar(em.comuna, 20)),
    em.ciudad ? E('CiudadOrigen', cortar(em.ciudad, 20)) : null,
  ]);
  const receptor = E('Receptor', [
    E('RUTRecep', rutRec),
    E('RznSocRecep', razonRec),
    E('DirRecep', cortar(em.direccion, 70)),
    E('CmnaRecep', cortar(em.comuna, 20)),
  ]);
  const totales = E('Totales', [
    c.afecto > 0 ? E('MntNeto', c.neto) : null,
    c.exento > 0 ? E('MntExe', c.exento) : null,
    c.afecto > 0 ? E('TasaIVA', 19) : null,
    c.afecto > 0 ? E('IVA', c.iva) : null,
    E('MntTotal', c.total),
  ]);
  const detalle = lineas.map((l, i) => E('Detalle', [
    E('NroLinDet', i + 1),
    l.codigo ? E('CdgItem', [E('TpoCodigo', 'INT1'), E('VlrCodigo', cortar(l.codigo, 35))]) : null,
    l.exento ? E('IndExe', 1) : null,
    E('NmbItem', l.nombre),
    E('QtyItem', decimal(l.cant)),
    l.unidad ? E('UnmdItem', cortar(l.unidad, 4)) : null,
    E('PrcItem', decimal(l.precio)),
    l.descTotal > 0 ? E('DescuentoMonto', l.descTotal) : null,
    E('MontoItem', l.monto),
  ]));
  const referencia = E('Referencia', [
    E('NroLinRef', 1), E('TpoDocRef', tRef), E('FolioRef', Number(ref.folio)), E('FchRef', ref.fecha),
    E('CodRef', 1), E('RazonRef', cortar(datos.razon || 'Anula boleta', 90) || 'Anula boleta'),
  ]);
  const ted = await timbre({ rutEm, tipo, folio, fecha: datos.fecha, rutRec, razonRec, total: c.total, item1: lineas[0].nombre, caf, momento });

  const id = `T${tipo}F${folio}`;
  const doc = E('Documento', { ID: id }, [
    E('Encabezado', [idDoc, emisor, receptor, totales]),
    ...detalle,
    referencia,
    ted,
    E('TmstFirma', momento),
  ]);
  const dte = E('DTE', { xmlns: NS_SII, version: '1.0' }, [doc]);
  if (cred) await firmar(dte, id, cred);
  return {
    dte, id, tipo, folio, total: c.total, neto: c.neto, iva: c.iva, exento: c.exento,
    ted: xmlTexto(compactar(ted)),
    xml: documento(dte),
  };
}

// ---- Envío (EnvioBOLETA para boletas; EnvioDTE para notas de crédito y otros) ----
// datos = { rutEmisor, rutEnvia (dueño del certificado), fchResol 'AAAA-MM-DD', nroResol, momento }
// raiz: 'EnvioBOLETA' (boletas 39/41) o 'EnvioDTE' (notas de crédito, facturas…)
export async function armarEnvio(datos, boletas, cred, raiz = 'EnvioBOLETA') {
  if (!['EnvioBOLETA', 'EnvioDTE'].includes(raiz)) throw new Error('Tipo de envío no válido');
  if (!boletas || !boletas.length) throw new Error(raiz === 'EnvioBOLETA' ? 'No hay boletas para enviar' : 'No hay documentos para enviar');
  if (boletas.length > 500) throw new Error('Se envían hasta 500 documentos por vez');
  const esBol = (t) => t === 39 || t === 41;
  if (boletas.some((b) => esBol(Number(b.tipo)) !== (raiz === 'EnvioBOLETA'))) throw new Error(raiz === 'EnvioBOLETA' ? 'Un EnvioBOLETA solo lleva boletas' : 'Las boletas van en un EnvioBOLETA');
  if (!esFecha(datos.fchResol)) throw new Error('Falta la fecha de resolución del SII');
  const nro = Number(datos.nroResol);
  if (!Number.isInteger(nro) || nro < 0) throw new Error('Número de resolución no válido');
  const momento = datos.momento || ahoraChile();
  const porTipo = new Map();
  for (const b of boletas) porTipo.set(b.tipo, (porTipo.get(b.tipo) || 0) + 1);
  const caratula = E('Caratula', { version: '1.0' }, [
    E('RutEmisor', rutNormal(datos.rutEmisor)),
    E('RutEnvia', rutNormal(datos.rutEnvia)),
    E('RutReceptor', RUT_SII),
    E('FchResol', datos.fchResol),
    E('NroResol', nro),
    E('TmstFirmaEnv', momento),
    ...[...porTipo].sort((a, b) => a[0] - b[0]).map(([t, n]) => E('SubTotDTE', [E('TpoDTE', t), E('NroDTE', n)])),
  ]);
  const set = E('SetDTE', { ID: 'SetDoc' }, [caratula, ...boletas.map((b) => b.dte)]);
  const envio = E(raiz, {
    xmlns: NS_SII, 'xmlns:xsi': NS_XSI,
    'xsi:schemaLocation': 'http://www.sii.cl/SiiDte ' + (raiz === 'EnvioBOLETA' ? 'EnvioBOLETA_v11.xsd' : 'EnvioDTE_v10.xsd'), version: '1.0',
  }, [set]);
  await firmar(envio, 'SetDoc', cred);
  return documento(envio);
}

