// Pruebas del núcleo de la boleta electrónica (supabase/functions/_shared/sii).
// Uso (desde la raíz): node tests/sii/probar.mjs
// Necesita: openssl, xmllint, xmlsec1, python3 con lxml, y `npm install` en tests/sii (node-forge).
// Todo es de PRUEBA: certificado autofirmado y CAF falso hechos aquí mismo con openssl.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import forge from 'node-forge';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const SII = path.resolve(AQUI, '../../supabase/functions/_shared/sii');
const imp = (f) => import(pathToFileURL(path.join(SII, f)));
const X = await imp('xml.js');
const C = await imp('cripto.js');
const B = await imp('boleta.js');
const { leerPfx } = await imp('pfx.js');

let bien = 0, mal = 0;
const ok = (c, n) => { if (c) { bien++; console.log('OK    ' + n); } else { mal++; console.log('FALLA ' + n); } };
const lanza = async (fn, re, n) => {
  try { await fn(); ok(false, n + ' (no dio error)'); } catch (e) { ok(re.test(e.message), n + ' → ' + e.message); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sii-'));
const T = (f) => path.join(TMP, f);
const ossl = (...a) => execFileSync('openssl', a, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

// ---------- Utilidades ----------
ok(B.dvRut('76192083') === '9' && B.dvRut('11111111') === '1' && B.dvRut('60803000') === 'K', 'dígito verificador');
ok(B.rutNormal('76.192.083-9') === '76192083-9' && B.rutNormal('60803000k') === '60803000-K', 'RUT normalizado');
await lanza(() => B.rutNormal('76.192.083-1'), /dígito verificador/, 'RUT con dígito malo');
ok(JSON.stringify(B.repartirDescuento([1000, 3000], 400)) === '[100,300]', 'descuento repartido en proporción');
ok(B.repartirDescuento([333, 333, 334], 100).reduce((a, x) => a + x, 0) === 100, 'el reparto suma exacto');
await lanza(() => B.repartirDescuento([100], 200), /mayor que el total/, 'descuento mayor que el total');
{
  const c = B.calcular(39, [{ nombre: 'Bebida', cant: 2, precio: 1190 }, { nombre: 'Cigarros', cant: 1, precio: 5000, exento: true }]);
  ok(c.afecto === 2380 && c.neto === 2000 && c.iva === 380 && c.exento === 5000 && c.total === 7380, 'totales con afecto y exento');
  const d = B.calcular(39, [{ nombre: 'A', cant: 1.5, precio: 1000 }], 0);
  ok(d.total === 1500, 'cantidad con decimales (1,5 × 1000)');
  const e = B.calcular(41, [{ nombre: 'A', cant: 1, precio: 1000 }]);
  ok(e.exento === 1000 && e.afecto === 0, 'boleta exenta: todo exento');
}
ok(X.limpiar('Café “Ñandú” — 2€\u0007') === 'Café "Ñandú" - 2?', 'texto limpio para ISO-8859-1');
ok(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(B.ahoraChile()), 'hora de Chile');
ok(B.ahoraChile(new Date('2026-07-01T16:00:00Z')) === '2026-07-01T12:00:00', 'hora de Chile en invierno (UTC−4)');

// C14N propio vs lxml con namespaces, atributos desordenados y signos
{
  const raiz = X.E('A', { xmlns: 'urn:a', 'xmlns:p': 'urn:p', z: '1', 'p:b': 'x', a: 'q"<&\t' }, [
    X.E('B', { ID: 'b1', c: '2' }, ['texto <&> "comillas" \'simple\'', X.E('C', null, '')]),
  ]);
  const arch = T('c14n.xml');
  fs.writeFileSync(arch, Buffer.from(X.aLatin1(X.documento(raiz))));
  const lx = execFileSync('python3', [path.join(AQUI, 'verificar.py'), 'c14n', arch, 'b1']).toString();
  const r = X.buscarId(raiz, 'b1');
  ok(X.c14n(r.el, r.heredado) === lx, 'XML canónico igual al de lxml');
}
{
  const leido = X.leerXml('<?xml version="1.0"?>\n<!-- c --><R a=\'1\'>\n  <S>x &amp; y &#65;</S><T/><![CDATA[<z>]]></R>');
  ok(X.texto(X.hijo(leido, 'S')) === 'x & y A' && X.attr(leido, 'a') === '1' && X.hijo(leido, 'T'), 'lector de XML');
}

// ---------- Certificado de prueba (.pfx) ----------
fs.writeFileSync(T('cert.cnf'), `[req]
distinguished_name=dn
x509_extensions=ext
prompt=no
[dn]
CN=JUAN PEREZ PRUEBA
emailAddress=prueba@example.com
[ext]
subjectAltName=otherName:1.3.6.1.4.1.8321.1;IA5STRING:11111111-1
`);
ossl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', T('cert.key'), '-out', T('cert.pem'), '-days', '30', '-config', T('cert.cnf'));
ossl('pkcs12', '-export', '-legacy', '-inkey', T('cert.key'), '-in', T('cert.pem'), '-out', T('legacy.pfx'), '-passout', 'pass:clave ñ1');
ossl('pkcs12', '-export', '-inkey', T('cert.key'), '-in', T('cert.pem'), '-out', T('nuevo.pfx'), '-passout', 'pass:otra');
ossl('x509', '-in', T('cert.pem'), '-pubkey', '-noout', '-out', T('cert.pub'));

const pfx = await leerPfx(fs.readFileSync(T('legacy.pfx')), 'clave ñ1', forge);
ok(pfx.nombre === 'JUAN PEREZ PRUEBA', 'pfx: nombre del titular');
ok(pfx.rut === '11111111-1', 'pfx: RUT del titular desde el certificado');
ok(pfx.correo === 'prueba@example.com', 'pfx: correo');
ok(new Date(pfx.hasta) > new Date(), 'pfx: fecha de vencimiento');
let pfx2 = null;
try { pfx2 = await leerPfx(fs.readFileSync(T('nuevo.pfx')), 'otra', forge); } catch (e) { console.log('   (pfx AES: ' + e.message + ')'); }
ok(pfx2 && pfx2.cred.modulo === pfx.cred.modulo, 'pfx con cifrado moderno (AES) también se lee');
await lanza(() => leerPfx(fs.readFileSync(T('legacy.pfx')), 'mala', forge), /contraseña/, 'pfx con contraseña mala');
await lanza(() => leerPfx(new Uint8Array([1, 2, 3]), 'x', forge), /no es un certificado/, 'archivo que no es pfx');
const cred = pfx.cred;

// ---------- CAF de prueba (clave RSA de 512 bits, como los del SII) ----------
const EMISOR = '76192083-9';
function hacerCAF(nombre, tipo, desde, hasta, rut = EMISOR) {
  ossl('genrsa', '-traditional', '-out', T(nombre + '.key'), '512');
  ossl('rsa', '-in', T(nombre + '.key'), '-pubout', '-out', T(nombre + '.pub'));
  const pem = fs.readFileSync(T(nombre + '.key'), 'utf8');
  const hex = ossl('rsa', '-in', T(nombre + '.key'), '-noout', '-modulus').trim().split('=')[1];
  const M = Buffer.from(hex, 'hex').toString('base64');
  return `<?xml version="1.0"?>
<AUTORIZACION>
<CAF version="1.0">
<DA>
<RE>${rut}</RE>
<RS>EL TIMONEL PRUEBA</RS>
<TD>${tipo}</TD>
<RNG><D>${desde}</D><H>${hasta}</H></RNG>
<FA>2026-12-01</FA>
<RSAPK><M>${M}</M><E>AQAB</E></RSAPK>
<IDK>100</IDK>
</DA>
<FRMA algoritmo="SHA1withRSA">ZmFsc28=</FRMA>
</CAF>
<RSASK>${pem.trim()}</RSASK>
<RSAPUBK>${fs.readFileSync(T(nombre + '.pub'), 'utf8').trim()}</RSAPUBK>
</AUTORIZACION>
`;
}
const caf39Txt = hacerCAF('caf39', 39, 1, 100);
fs.writeFileSync(T('caf39.xml'), caf39Txt);
const caf39 = B.leerCAF(caf39Txt);
const caf41 = B.leerCAF(hacerCAF('caf41', 41, 50, 60));
ok(caf39.rut === EMISOR && caf39.tipo === 39 && caf39.desde === 1 && caf39.hasta === 100 && /BEGIN RSA PRIVATE KEY/.test(caf39.rsask), 'CAF leído');
await lanza(() => B.leerCAF('<hola/>'), /no parece un CAF/, 'archivo que no es CAF');

const emisor = { rut: EMISOR, razon: 'El Timonel Prueba SpA', giro: 'Venta al por menor de bebidas & alimentos', direccion: 'Calle Uno 123', comuna: 'Ñuñoa', ciudad: 'Santiago' };
const MOM = '2026-12-14T10:30:00';
const venta = {
  tipo: 39, folio: 7, fecha: '2026-12-14', momento: MOM, emisor,
  items: [
    { nombre: 'Coca-Cola 3L', cant: 2, precio: 3290, codigo: '7801610323236', unidad: 'UN' },
    { nombre: 'Cigarros "Prueba" <20>', cant: 1, precio: 5000, exento: true },
    { nombre: 'Queso kg', cant: 0.75, precio: 8990 },
  ],
  descuento: 500,
};
const b1 = await B.armarBoleta(venta, caf39, cred);
const b2 = await B.armarBoleta({ ...venta, folio: 8, items: [{ nombre: 'Pan & leche', cant: 1, precio: 1500 }], descuento: 0 }, caf39, cred);
const b3 = await B.armarBoleta({ ...venta, tipo: 41, folio: 50, items: [{ nombre: 'Libro', cant: 1, precio: 10000 }], descuento: 0 }, caf41, cred);
{
  const montos = 2 * 3290 + 5000 + Math.round(0.75 * 8990);
  ok(b1.total === montos - 500, 'total de la boleta con descuento: $' + b1.total);
  ok(b1.exento > 0 && b1.neto + b1.iva + b1.exento === b1.total, 'neto + IVA + exento = total');
  ok(b1.ted.startsWith('<TED version="1.0"><DD><RE>' + EMISOR + '</RE><TD>39</TD><F>7</F>') && !b1.ted.includes('\n'), 'texto del timbre para el PDF417 (sin saltos)');
  ok(b1.xml.startsWith('<?xml version="1.0" encoding="ISO-8859-1"?>'), 'declaración ISO-8859-1');
  ok(/<DTE xmlns="http:\/\/www.sii.cl\/SiiDte" version="1.0">/.test(b1.xml) && /<Documento ID="T39F7">/.test(b1.xml), 'DTE con su ID');
  ok(/<IndExe>1<\/IndExe>\n<NmbItem>Cigarros &quot;Prueba&quot; &lt;20&gt;<\/NmbItem>/.test(b1.xml), 'producto exento marcado y signos escapados');
  ok(/<RSR>Sin RUT<\/RSR>/.test(b1.ted) && /<IT1>Coca-Cola 3L<\/IT1>/.test(b1.ted), 'datos del timbre (RSR, IT1)');
  ok(/<IT1>Pan y leche<\/IT1>/.test(b2.ted), 'timbre sin signos especiales');
  ok(/<CmnaOrigen>Ñuñoa<\/CmnaOrigen>/.test(b1.xml), 'tildes y ñ se mantienen');
  ok(/<TipoDTE>41<\/TipoDTE>/.test(b3.xml) && /<MntExe>10000<\/MntExe>\n<MntTotal>10000<\/MntTotal>/.test(b3.xml) && !/<IndExe>/.test(b3.xml), 'boleta exenta (41)');
}

// Errores de datos
await lanza(() => B.armarBoleta({ ...venta, folio: 101 }, caf39, cred), /no está en los folios/, 'folio fuera del CAF');
await lanza(() => B.armarBoleta({ ...venta, tipo: 41, folio: 55 }, caf39, cred), /tipo 39/, 'CAF de otro tipo');
await lanza(() => B.armarBoleta({ ...venta, emisor: { ...emisor, rut: '11111111-1' } }, caf39, cred), /RUT/, 'CAF de otro RUT');
await lanza(() => B.armarBoleta({ ...venta, items: [] }, caf39, cred), /no tiene productos/, 'boleta sin productos');
await lanza(() => B.armarBoleta({ ...venta, fecha: '14-12-2026' }, caf39, cred), /Fecha/, 'fecha mal escrita');
{
  const malo = { ...caf39, rsask: fs.readFileSync(T('caf41.key'), 'utf8') };
  await lanza(() => B.armarBoleta(venta, malo, cred), /no corresponde/, 'clave del CAF que no calza');
}

// ---------- Revisión independiente ----------
const XSD = path.join(AQUI, 'xsd/EnvioBOLETA_v11.xsd');
fs.writeFileSync(T('boleta.xml'), Buffer.from(X.aLatin1(b1.xml)));
fs.writeFileSync(T('exenta.xml'), Buffer.from(X.aLatin1(b3.xml)));
const xmlsec = (archivo, extra = []) => spawnSync('xmlsec1', ['--verify', '--id-attr:ID', 'Documento', '--id-attr:ID', 'SetDTE', '--pubkey-pem', T('cert.pub'), ...extra, archivo], { encoding: 'utf8' });
for (const f of ['boleta.xml', 'exenta.xml']) {
  const r = xmlsec(T(f));
  ok(r.status === 0, 'firma del DTE verificada por xmlsec1 (' + f + ')' + (r.status ? '\n' + r.stderr.slice(-400) : ''));
}
{
  // Si alguien cambia un monto, la firma deja de valer
  fs.writeFileSync(T('cambiada.xml'), Buffer.from(X.aLatin1(b1.xml.replace(`<MntTotal>${b1.total}</MntTotal>`, `<MntTotal>${b1.total + 1}</MntTotal>`))));
  ok(xmlsec(T('cambiada.xml')).status !== 0, 'un monto cambiado invalida la firma');
}

const envio = await B.armarEnvio({ rutEmisor: EMISOR, rutEnvia: pfx.rut, fchResol: '2026-12-01', nroResol: 0, momento: MOM }, [b1, b2, b3], cred);
fs.writeFileSync(T('envio.xml'), Buffer.from(X.aLatin1(envio)));
{
  const r = spawnSync('xmllint', ['--noout', '--schema', XSD, T('envio.xml')], { encoding: 'utf8' });
  ok(r.status === 0, 'el envío cumple el esquema EnvioBOLETA_v11.xsd del SII' + (r.status ? '\n' + r.stderr.slice(-800) : ''));
  ok(/<SubTotDTE>\n<TpoDTE>39<\/TpoDTE>\n<NroDTE>2<\/NroDTE>\n<\/SubTotDTE>\n<SubTotDTE>\n<TpoDTE>41<\/TpoDTE>\n<NroDTE>1<\/NroDTE>/.test(envio), 'carátula con subtotales por tipo');
  ok(/<RutReceptor>60803000-K<\/RutReceptor>/.test(envio) && /<RutEnvia>11111111-1<\/RutEnvia>/.test(envio), 'carátula: receptor SII y quien envía');
  const s = xmlsec(T('envio.xml'), ['--node-xpath', "/*/*[local-name()='Signature']"]);
  ok(s.status === 0, 'firma del envío (SetDTE) verificada por xmlsec1' + (s.status ? '\n' + s.stderr.slice(-400) : ''));
  const lineas = envio.split('\n');
  ok(Math.max(...lineas.map((l) => l.length)) < 4000, 'sin líneas larguísimas (máx ' + Math.max(...lineas.map((l) => l.length)) + ')');
}
{
  // El DTE dentro del envío es igual al firmado (se firma solo con xmlns del SII, como lo verifica el SII).
  const dentro = envio.slice(envio.indexOf('<DTE '), envio.lastIndexOf('</DTE>') + 6).split('</DTE>')[0] + '</DTE>';
  ok(b1.xml.endsWith(dentro), 'el DTE va igual dentro del envío');
}
{
  const r = execFileSync('python3', [path.join(AQUI, 'verificar.py'), 'ted', T('envio.xml'), T('caf39.pub')]).toString().trim().split(' ');
  ok(r[0] === '3' && r[1] === '1', 'timbres verificados con openssl: 2 de folios 39 bien, el de 41 no calza con la clave 39');
  const r2 = execFileSync('python3', [path.join(AQUI, 'verificar.py'), 'ted', T('exenta.xml'), T('caf41.pub')]).toString().trim();
  ok(r2 === '1 0', 'timbre de la boleta exenta verificado con openssl');
}
await lanza(() => B.armarEnvio({ rutEmisor: EMISOR, rutEnvia: pfx.rut, fchResol: '', nroResol: 0 }, [b1], cred), /resolución/, 'envío sin fecha de resolución');
await lanza(() => B.armarEnvio({ rutEmisor: EMISOR, rutEnvia: pfx.rut, fchResol: '2026-12-01', nroResol: 0 }, [], cred), /No hay boletas/, 'envío vacío');

// ---------- Nota de crédito (61) que anula una boleta ----------
const caf61Txt = hacerCAF('caf61', 61, 1, 50);
const caf61 = B.leerCAF(caf61Txt);
const emisorNC = { ...emisor, acteco: '472101' };
const datosNC = { folio: 3, fecha: '2026-12-15', momento: MOM, emisor: emisorNC, ref: { tipo: 39, folio: 7, fecha: '2026-12-14' },
  razon: 'Cliente devolvió todo', items: venta.items, descuento: venta.descuento };
const nc1 = await B.armarNotaCredito(datosNC, caf61, cred);
const nc2 = await B.armarNotaCredito({ ...datosNC, folio: 4, ref: { tipo: 41, folio: 50, fecha: '2026-12-14' }, items: [{ nombre: 'Libro', cant: 1, precio: 10000 }], descuento: 0 }, caf61, cred);
const muchos = Array.from({ length: 75 }, (_, i) => ({ nombre: 'Producto ' + i, cant: 1, precio: 1000 + i, exento: i % 10 === 0 }));
const nc3 = await B.armarNotaCredito({ ...datosNC, folio: 5, items: muchos, descuento: 0 }, caf61, cred);
{
  ok(nc1.total === b1.total && nc1.neto === b1.neto && nc1.iva === b1.iva && nc1.exento === b1.exento, 'nota de crédito: mismos totales que la boleta ($' + nc1.total + ')');
  ok(/<TipoDTE>61<\/TipoDTE>/.test(nc1.xml) && /<Documento ID="T61F3">/.test(nc1.xml), 'nota de crédito: tipo 61 con su ID');
  ok(/<Referencia>\n<NroLinRef>1<\/NroLinRef>\n<TpoDocRef>39<\/TpoDocRef>\n<FolioRef>7<\/FolioRef>\n<FchRef>2026-12-14<\/FchRef>\n<CodRef>1<\/CodRef>\n<RazonRef>Cliente devolvió todo<\/RazonRef>/.test(nc1.xml), 'nota de crédito: referencia a la boleta 7 (anula)');
  ok(/<MntBruto>1<\/MntBruto>/.test(nc1.xml) && /<TasaIVA>19<\/TasaIVA>/.test(nc1.xml) && /<Acteco>472101<\/Acteco>/.test(nc1.xml), 'nota de crédito: montos con IVA, tasa y actividad');
  ok(/<TD>61<\/TD><F>3<\/F>/.test(nc1.ted) && /<RR>66666666-6<\/RR>/.test(nc1.ted), 'nota de crédito: timbre');
  ok(!/<MntBruto>/.test(nc2.xml) && /<MntExe>10000<\/MntExe>\n<MntTotal>10000<\/MntTotal>/.test(nc2.xml) && /<IndExe>1<\/IndExe>/.test(nc2.xml), 'nota de crédito de una boleta exenta (41)');
  const c3 = B.calcular(39, muchos);
  ok((nc3.xml.match(/<Detalle>/g) || []).length === 2 && nc3.total === c3.total && nc3.exento === c3.exento, 'más de 60 productos: se resume en 2 líneas con el mismo total');
}
await lanza(() => B.armarNotaCredito({ ...datosNC, emisor: emisor }, caf61, cred), /Acteco/, 'nota de crédito sin código de actividad');
await lanza(() => B.armarNotaCredito({ ...datosNC, emisor: { ...emisorNC, giro: '' } }, caf61, cred), /giro/, 'nota de crédito sin giro');
await lanza(() => B.armarNotaCredito({ ...datosNC, ref: { tipo: 33, folio: 1, fecha: '2026-12-14' } }, caf61, cred), /boleta/, 'nota de crédito que no apunta a una boleta');
await lanza(() => B.armarNotaCredito(datosNC, caf39, cred), /tipo 39/, 'nota de crédito con folios de boleta');
await lanza(() => B.armarEnvio({ rutEmisor: EMISOR, rutEnvia: pfx.rut, fchResol: '2026-12-01', nroResol: 0 }, [b1, nc1], cred), /solo lleva boletas/, 'EnvioBOLETA no acepta notas de crédito');
await lanza(() => B.armarEnvio({ rutEmisor: EMISOR, rutEnvia: pfx.rut, fchResol: '2026-12-01', nroResol: 0 }, [b1], cred, 'EnvioDTE'), /EnvioBOLETA/, 'EnvioDTE no acepta boletas');
{
  const envioNC = await B.armarEnvio({ rutEmisor: EMISOR, rutEnvia: pfx.rut, fchResol: '2026-12-01', nroResol: 0, momento: MOM }, [nc1, nc2, nc3], cred, 'EnvioDTE');
  fs.writeFileSync(T('envio_nc.xml'), Buffer.from(X.aLatin1(envioNC)));
  fs.writeFileSync(T('nc.xml'), Buffer.from(X.aLatin1(nc1.xml)));
  const r = spawnSync('xmllint', ['--noout', '--schema', path.join(AQUI, 'xsd/EnvioDTE_v10.xsd'), T('envio_nc.xml')], { encoding: 'utf8' });
  ok(r.status === 0, 'el envío de notas de crédito cumple el esquema EnvioDTE_v10.xsd del SII' + (r.status ? '\n' + r.stderr.slice(-1200) : ''));
  ok(/^<\?xml[^>]*\?>\n<EnvioDTE xmlns="http:\/\/www.sii.cl\/SiiDte" xmlns:xsi="[^"]+" xsi:schemaLocation="http:\/\/www.sii.cl\/SiiDte EnvioDTE_v10.xsd"/.test(envioNC), 'raíz EnvioDTE');
  ok(xmlsec(T('nc.xml')).status === 0, 'firma de la nota de crédito verificada por xmlsec1');
  const s2 = xmlsec(T('envio_nc.xml'), ['--node-xpath', "/*/*[local-name()='Signature']"]);
  ok(s2.status === 0, 'firma del envío de notas de crédito verificada por xmlsec1' + (s2.status ? '\n' + s2.stderr.slice(-400) : ''));
  const t = execFileSync('python3', [path.join(AQUI, 'verificar.py'), 'ted', T('envio_nc.xml'), T('caf61.pub')]).toString().trim();
  ok(t === '3 0', 'timbres de las notas de crédito verificados con openssl');
}

// La misma boleta armada en Deno (motor de las funciones de Supabase) debe salir idéntica
{
  const deno = process.env.DENO || 'deno';
  fs.writeFileSync(T('venta.json'), JSON.stringify(venta));
  const r = spawnSync(deno, ['run', '--quiet', '--allow-read', '--allow-env', '--allow-net=registry.npmjs.org', path.join(AQUI, 'en_deno.js'), TMP], { encoding: 'utf8' });
  if (r.error) console.log('   (sin Deno: se salta la prueba en Deno; usa DENO=/ruta/deno)');
  else ok(r.status === 0 && r.stdout.trim() === b1.xml.trim(), 'en Deno sale la misma boleta, byte a byte' + (r.status ? '\n' + r.stderr.slice(-600) : ''));
}

// Firma "enveloped" (la usa el SII para pedir el token con la semilla)
{
  const { firmar } = await imp('firma.js');
  const g = X.E('getToken', [X.E('item', [X.E('Semilla', '012345678901')])]);
  await firmar(g, '', cred);
  fs.writeFileSync(T('token.xml'), Buffer.from(X.aLatin1(X.documento(g))));
  const r = spawnSync('xmlsec1', ['--verify', '--pubkey-pem', T('cert.pub'), T('token.xml')], { encoding: 'utf8' });
  ok(r.status === 0, 'firma de la semilla (documento completo) verificada por xmlsec1' + (r.status ? '\n' + r.stderr.slice(-400) : ''));
}

if (!process.env.SII_DEJAR) fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${bien} bien, ${mal} mal`);
process.exit(mal ? 1 : 0);
