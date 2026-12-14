// Prueba completa de la Edge Function "sii" con la base real (PostgreSQL local con los scripts de supabase/)
// y un SII simulado que revisa de verdad lo que recibe (esquema del SII y firmas con xmlsec1).
// Uso (desde la raíz): node tests/sii/servidor.mjs   (necesita lo mismo que probar.mjs y PostgreSQL, como tests/sql)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import forge from 'node-forge';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '../..');
const { manejar } = await import(pathToFileURL(path.join(RAIZ, 'supabase/functions/sii/manejar.js')));

let bien = 0, mal = 0;
const ok = (c, n) => { if (c) { bien++; console.log('OK    ' + n); } else { mal++; console.log('FALLA ' + n); } };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'siifn-'));
const T = (f) => path.join(TMP, f);
const ossl = (...a) => execFileSync('openssl', a, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

// ---------- Base de datos de prueba ----------
const BASE = 'timonel_prueba_sii_fn';
const psql = (args, entrada) => spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args], { input: entrada, encoding: 'utf8' });
psql(['-d', 'postgres', '-c', 'drop database if exists ' + BASE]);
psql(['-d', 'postgres', '-c', 'create database ' + BASE]);
for (const f of ['tests/sql/supabase-simulado.sql', 'supabase/nucleo.sql', 'supabase/seguridad.sql', 'supabase/pos.sql', 'supabase/sii.sql']) {
  const r = psql(['-d', BASE, '-f', path.join(RAIZ, f)]);
  if (r.status !== 0) { console.log('No se pudo preparar la base: ' + f + '\n' + r.stderr); process.exit(1); }
}
const sql = (q) => { const r = psql(['-d', BASE, '-At', '-c', q]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
sql(`insert into auth.users (email) values ('caja@prueba.cl')`);
sql(`select admin_alta_negocio('Emisor', 'caja@prueba.cl', array['pos'])`);
const NEG = sql(`select id from negocios`);
const UID = sql(`select id from auth.users`);
sql(`insert into usuarios (negocio_id, id, nom, rol, h, u) values ('${NEG}', 'adm', 'Ana', 'admin', pin_hash('adm', '1234'), 1),
     ('${NEG}', 'ven', 'Vero', 'empleado', pin_hash('ven', '5555'), 1)`);
const comoApp = (q) => sql(`set role authenticated; select set_config('request.jwt.claim.sub', '${UID}', false); ${q}`).split('\n').pop();
const PA = comoApp(`select usuario_entrar('adm', '1234')->>'pase'`);
const PV = comoApp(`select usuario_entrar('ven', '5555')->>'pase'`);

// ---------- Certificado y CAF de prueba ----------
fs.writeFileSync(T('cert.cnf'), `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=JUAN PEREZ PRUEBA\n[ext]\nsubjectAltName=otherName:1.3.6.1.4.1.8321.1;IA5STRING:11111111-1\n`);
ossl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', T('cert.key'), '-out', T('cert.pem'), '-days', '30', '-config', T('cert.cnf'));
ossl('pkcs12', '-export', '-legacy', '-inkey', T('cert.key'), '-in', T('cert.pem'), '-out', T('c.pfx'), '-passout', 'pass:secreta');
ossl('x509', '-in', T('cert.pem'), '-pubkey', '-noout', '-out', T('cert.pub'));
const PFX = fs.readFileSync(T('c.pfx')).toString('base64');
const EMISOR = '76192083-9';
function hacerCAF(nombre, tipo, desde, hasta, rut = EMISOR) {
  ossl('genrsa', '-traditional', '-out', T(nombre + '.key'), '512');
  ossl('rsa', '-in', T(nombre + '.key'), '-pubout', '-out', T(nombre + '.pub'));
  const hex = ossl('rsa', '-in', T(nombre + '.key'), '-noout', '-modulus').trim().split('=')[1];
  return `<?xml version="1.0"?>\n<AUTORIZACION><CAF version="1.0"><DA><RE>${rut}</RE><RS>EMISOR</RS><TD>${tipo}</TD><RNG><D>${desde}</D><H>${hasta}</H></RNG>` +
    `<FA>2026-12-01</FA><RSAPK><M>${Buffer.from(hex, 'hex').toString('base64')}</M><E>AQAB</E></RSAPK><IDK>100</IDK></DA>` +
    `<FRMA algoritmo="SHA1withRSA">ZmFsc28=</FRMA></CAF><RSASK>${fs.readFileSync(T(nombre + '.key'), 'utf8').trim()}</RSASK></AUTORIZACION>\n`;
}

// ---------- Supabase + SII simulados ----------
const URLB = 'https://x.supabase.co';
const ENV = { SUPABASE_URL: URLB, SUPABASE_PUBLISHABLE_KEYS: '{"default":"sb_publishable_P"}', SUPABASE_SECRET_KEYS: '{"default":"sb_secret_S"}',
              SII_CLAVE: crypto.randomBytes(32).toString('base64') };
const SII = { semillas: 0, tokens: 0, envios: [], token: null, rechazar401: 0, rechazo: null, problemas: [],
              dte: { semillas: 0, tokens: 0, token: null, envios: [], reparo: false, vencerToken: 0 } };
const XSD_DTE = path.join(AQUI, 'xsd/EnvioDTE_v10.xsd');
const escX = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const desX = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const soapResp = (metodo, inner) => resp(200, '<?xml version="1.0" encoding="utf-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body>' +
  `<ns1:${metodo}Response soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/" xmlns:ns1="http://DefaultNamespace"><${metodo}Return xsi:type="xsd:string">${escX(inner)}</${metodo}Return></ns1:${metodo}Response></soapenv:Body></soapenv:Envelope>`, 'text/xml');
const XSD = path.join(AQUI, 'xsd/EnvioBOLETA_v11.xsd');
const resp = (st, cuerpo, tipo = 'application/json') => new Response(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo), { status: st, headers: { 'Content-Type': tipo } });
const xmlsec = (archivo, extra = []) => spawnSync('xmlsec1', ['--verify', '--id-attr:ID', 'Documento', '--id-attr:ID', 'SetDTE', '--pubkey-pem', T('cert.pub'), ...extra, archivo], { encoding: 'utf8' });

async function falso(url, o = {}) {
  const h = o.headers || {};
  if (url.startsWith(URLB + '/rest/v1/rpc/')) {
    const fn = url.slice((URLB + '/rest/v1/rpc/').length);
    const cuerpo = JSON.parse(o.body || '{}');
    let rol;
    if (h.apikey === 'sb_secret_S') rol = 'service_role';
    else if (h.apikey === 'sb_publishable_P' && h.Authorization === 'Bearer tok-app') rol = 'authenticated';
    else return resp(401, { message: 'JWT inválido' });
    const args = 'p' in cuerpo ? ['-v', 'p=' + JSON.stringify(cuerpo.p)] : [];
    const llamada = 'p' in cuerpo ? `public.${fn}(:'p'::jsonb)` : `public.${fn}()`;
    const r = psql(['-d', BASE, '-At', ...args],
      `set role ${rol}; select set_config('request.jwt.claim.sub', '${UID}', false) \\g /dev/null\nselect coalesce(to_jsonb(${llamada}), 'null'::jsonb);`);
    if (r.status !== 0) return resp(400, { message: (r.stderr.match(/ERROR:\s+(.*)/) || [, r.stderr])[1] });
    return resp(200, r.stdout.trim());
  }
  if (url === 'https://apicert.sii.cl/recursos/v1/boleta.electronica.semilla') {
    SII.semillas++;
    SII.semilla = String(100000000000 + SII.semillas);
    return resp(200, `<?xml version="1.0" encoding="UTF-8"?><SII:RESPUESTA xmlns:SII="http://www.sii.cl/XMLSchema"><SII:RESP_BODY><SEMILLA>${SII.semilla}</SEMILLA></SII:RESP_BODY><SII:RESP_HDR><ESTADO>00</ESTADO></SII:RESP_HDR></SII:RESPUESTA>`, 'application/xml');
  }
  if (url === 'https://apicert.sii.cl/recursos/v1/boleta.electronica.token') {
    fs.writeFileSync(T('token.xml'), Buffer.from(o.body));
    const v = xmlsec(T('token.xml'));
    const txt = Buffer.from(o.body).toString('latin1');
    if (v.status !== 0 || !txt.includes(`<Semilla>${SII.semilla}</Semilla>`)) {
      SII.problemas.push('token: firma o semilla mal');
      return resp(200, '<SII:RESPUESTA xmlns:SII="http://www.sii.cl/XMLSchema"><SII:RESP_HDR><ESTADO>10</ESTADO><GLOSA>Firma</GLOSA></SII:RESP_HDR></SII:RESPUESTA>', 'application/xml');
    }
    SII.tokens++;
    SII.token = 'TK' + SII.tokens;
    return resp(200, `<SII:RESPUESTA xmlns:SII="http://www.sii.cl/XMLSchema"><SII:RESP_BODY><TOKEN>${SII.token}</TOKEN></SII:RESP_BODY><SII:RESP_HDR><ESTADO>00</ESTADO></SII:RESP_HDR></SII:RESPUESTA>`, 'application/xml');
  }
  // ---- Canal de documentos (maullin): SOAP + DTEUpload ----
  const D = SII.dte;
  if (url === 'https://maullin.sii.cl/DTEWS/CrSeed.jws') {
    if (!/<getSeed\/?>|<getSeed><\/getSeed>/.test(o.body)) SII.problemas.push('getSeed mal pedido');
    D.semillas++; D.semilla = String(200000000000 + D.semillas);
    return soapResp('getSeed', `<?xml version="1.0" encoding="UTF-8"?><SII:RESPUESTA xmlns:SII="http://www.sii.cl/XMLSchema"><SII:RESP_BODY><SEMILLA>${D.semilla}</SEMILLA></SII:RESP_BODY><SII:RESP_HDR><ESTADO>00</ESTADO></SII:RESP_HDR></SII:RESPUESTA>`);
  }
  if (url === 'https://maullin.sii.cl/DTEWS/GetTokenFromSeed.jws') {
    const m = /<pszXml>([\s\S]*)<\/pszXml>/.exec(o.body);
    const firmado = m ? desX(m[1]) : '';
    fs.writeFileSync(T('token_dte.xml'), Buffer.from(firmado, 'latin1'));
    if (!m || xmlsec(T('token_dte.xml')).status !== 0 || !firmado.includes(`<Semilla>${D.semilla}</Semilla>`)) {
      SII.problemas.push('token DTE: firma o semilla mal');
      return soapResp('getToken', '<SII:RESPUESTA xmlns:SII="http://www.sii.cl/XMLSchema"><SII:RESP_HDR><ESTADO>08</ESTADO><GLOSA>Firma</GLOSA></SII:RESP_HDR></SII:RESPUESTA>');
    }
    D.tokens++; D.token = 'DT' + D.tokens;
    return soapResp('getToken', `<SII:RESPUESTA xmlns:SII="http://www.sii.cl/XMLSchema"><SII:RESP_BODY><TOKEN>${D.token}</TOKEN></SII:RESP_BODY><SII:RESP_HDR><ESTADO>00</ESTADO></SII:RESP_HDR></SII:RESPUESTA>`);
  }
  if (url === 'https://maullin.sii.cl/cgi_dte/UPL/DTEUpload') {
    const recep = (st, track) => resp(200, `<?xml version="1.0"?><RECEPCIONDTE><RUTSENDER>11111111-1</RUTSENDER><RUTCOMPANY>${EMISOR}</RUTCOMPANY><FILE>envio.xml</FILE><TIMESTAMP>2026-12-15 10:00:00</TIMESTAMP><STATUS>${st}</STATUS>${track ? '<TRACKID>' + track + '</TRACKID>' : ''}</RECEPCIONDTE>`, 'text/html');
    if (D.vencerToken > 0) { D.vencerToken--; return recep(5); }
    if (h.Cookie !== 'TOKEN=' + D.token) return recep(5);
    const fd = await new Request('http://x', { method: 'POST', body: o.body }).formData();
    const bytes = Buffer.from(await fd.get('archivo').arrayBuffer());
    const n = D.envios.length + 1;
    fs.writeFileSync(T(`dteenv${n}.xml`), bytes);
    const txt = bytes.toString('latin1');
    const esquema = spawnSync('xmllint', ['--noout', '--schema', XSD_DTE, T(`dteenv${n}.xml`)], { encoding: 'utf8' });
    const firmaSet = xmlsec(T(`dteenv${n}.xml`), ['--node-xpath', "/*/*[local-name()='Signature']"]);
    const dtes = [...txt.matchAll(/<DTE[ >][\s\S]*?<\/DTE>/g)].map((x) => x[0]);
    let dtesOk = 0;
    dtes.forEach((d, i) => { fs.writeFileSync(T(`ncdte${n}_${i}.xml`), Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?>\n' + d, 'latin1')); if (xmlsec(T(`ncdte${n}_${i}.xml`)).status === 0) dtesOk++; });
    const campos = { rutSender: fd.get('rutSender'), dvSender: fd.get('dvSender'), rutCompany: fd.get('rutCompany'), dvCompany: fd.get('dvCompany') };
    D.envios.push({ esquema: esquema.status === 0 ? '' : esquema.stderr.slice(-800), firmaSet: firmaSet.status === 0, dtes: dtes.length, dtesOk, campos, txt });
    return recep(0, 5000 + n);
  }
  if (url === 'https://maullin.sii.cl/DTEWS/QueryEstUp.jws') {
    const v = (k) => (new RegExp(`<${k}>([^<]*)</${k}>`).exec(o.body) || [])[1];
    if (v('Token') !== D.token) return soapResp('getEstUp', '<SII:RESPUESTA xmlns:SII="http://www.sii.cl/XMLSchema"><SII:RESP_HDR><ESTADO>001</ESTADO><GLOSA>TOKEN NO EXISTE</GLOSA></SII:RESP_HDR></SII:RESPUESTA>');
    if (v('RutCompania') !== '76192083' || v('DvCompania') !== '9') SII.problemas.push('getEstUp: RUT mal');
    const rep = D.reparo ? 1 : 0;
    return soapResp('getEstUp', `<SII:RESPUESTA xmlns:SII="http://www.sii.cl/XMLSchema"><SII:RESP_HDR><TRACKID>${v('TrackId')}</TRACKID><ESTADO>EPR</ESTADO><GLOSA>Envio Procesado</GLOSA><NUM_ATENCION>1</NUM_ATENCION></SII:RESP_HDR>` +
      `<SII:RESP_BODY><TIPO_DOCTO>61</TIPO_DOCTO><INFORMADOS>1</INFORMADOS><ACEPTADOS>${1 - rep}</ACEPTADOS><RECHAZADOS>0</RECHAZADOS><REPAROS>${rep}</REPAROS></SII:RESP_BODY></SII:RESPUESTA>`);
  }
  const tokOk = () => h.Cookie === 'TOKEN=' + SII.token;
  if (url === 'https://pangal.sii.cl/recursos/v1/boleta.electronica.envio') {
    if (SII.rechazar401 > 0) { SII.rechazar401--; return resp(401, 'no autorizado', 'text/plain'); }
    if (!tokOk()) return resp(401, 'token', 'text/plain');
    const fd = await new Request('http://x', { method: 'POST', body: o.body }).formData();
    const arch = fd.get('archivo');
    const bytes = Buffer.from(await arch.arrayBuffer());
    const n = SII.envios.length + 1;
    fs.writeFileSync(T(`envio${n}.xml`), bytes);
    const txt = bytes.toString('latin1');
    const esquema = spawnSync('xmllint', ['--noout', '--schema', XSD, T(`envio${n}.xml`)], { encoding: 'utf8' });
    const firmaSet = xmlsec(T(`envio${n}.xml`), ['--node-xpath', "/*/*[local-name()='Signature']"]);
    // Cada DTE se verifica por separado (como lo hace el SII), con solo el xmlns del SII.
    const dtes = [...txt.matchAll(/<DTE[ >][\s\S]*?<\/DTE>/g)].map((m) => m[0].replace(/^<DTE version="1.0">/, '<DTE xmlns="http://www.sii.cl/SiiDte" version="1.0">'));
    let dtesOk = 0;
    dtes.forEach((d, i) => { fs.writeFileSync(T(`dte${n}_${i}.xml`), Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?>\n' + d, 'latin1')); if (xmlsec(T(`dte${n}_${i}.xml`)).status === 0) dtesOk++; });
    const campos = { rutSender: fd.get('rutSender'), dvSender: fd.get('dvSender'), rutCompany: fd.get('rutCompany'), dvCompany: fd.get('dvCompany') };
    SII.envios.push({ esquema: esquema.status === 0 ? '' : esquema.stderr.slice(-500), firmaSet: firmaSet.status === 0, dtes: dtes.length, dtesOk, campos, txt });
    return resp(200, { rut_emisor: EMISOR, rut_envia: '11111111-1', trackid: 9000 + n, fecha_recepcion: '2026-12-14 10:00:00', estado: 'REC', file: 'envio.xml' });
  }
  const m = /^https:\/\/apicert\.sii\.cl\/recursos\/v1\/boleta\.electronica\.envio\/(\d+-[\dK])-(\d+)$/.exec(url);
  if (m) {
    if (!tokOk()) return resp(401, 'token', 'text/plain');
    const e = SII.envios[Number(m[2]) - 9001];
    const folios = [...e.txt.matchAll(/<Folio>(\d+)<\/Folio>/g)].map((x) => Number(x[1]));
    const rech = SII.rechazo && folios.includes(SII.rechazo) ? [{ tipo: 39, folio: SII.rechazo, estado: 'RCH', descripcion: 'Rechazado', error: [{ descripcion: 'Error de prueba' }] }] : [];
    return resp(200, { rut_emisor: m[1], trackid: Number(m[2]), estado: 'EPR', estadistica: [{ tipo: 39, informados: folios.length, aceptados: folios.length - rech.length, rechazados: rech.length, reparos: 0 }], detalle_rep_rech: rech });
  }
  return resp(404, 'no existe: ' + url, 'text/plain');
}

const pedir = async (cuerpo, env = ENV, tok = 'tok-app') => {
  const req = new Request('https://fn/sii', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const r = await manejar(req, env, falso, forge);
  return { st: r.status, d: await r.json() };
};
sql(`update seguridad_ajustes set estricto = true`); // como en Supabase (etapa 4 aplicada)
const adm = { us: 'adm', pase: PA }, ven = { us: 'ven', pase: PV };
let D_ANTES = 0;

// ---------- Pruebas ----------
{
  const r = await pedir({ accion: 'estado', ...ven }, ENV, 'otro');
  ok(r.st === 401, 'sin sesión válida no entra (' + r.st + ')');
  const e = await pedir({ accion: 'estado', ...ven });
  ok(e.st === 200 && e.d.config === null, 'estado al comienzo: sin configurar');
  const v = await pedir({ accion: 'config', ...ven, datos: { rut_emisor: EMISOR } });
  ok(v.st >= 400 && /administrador/.test(v.d.error), 'un vendedor no configura: ' + v.d.error);
  const sinPase = await pedir({ accion: 'config', us: 'adm', datos: { rut_emisor: EMISOR } });
  ok(sinPase.st >= 400, 'sin pase no configura: ' + sinPase.d.error);
}
const datos = { rut_emisor: '76.192.083-9', razon: 'Emisor de Prueba SpA', giro: 'Venta de bebidas', direccion: 'Calle 1', comuna: 'Santiago', ciudad: 'Santiago', unidad: 'Santiago Centro', fch_resol: '2026-12-01', nro_resol: 0 };
{
  const m = await pedir({ accion: 'config', ...adm, datos, pfx: PFX, clave: 'mala' });
  ok(m.st === 400 && /contraseña/.test(m.d.error), 'certificado con contraseña mala: ' + m.d.error);
  const r2 = await pedir({ accion: 'config', ...adm, datos, pfx: PFX, clave: 'secreta', rut_cert: '22222222-2' });
  ok(r2.st === 400 && /11111111-1/.test(r2.d.error), 'RUT distinto al del certificado: ' + r2.d.error);
  const r = await pedir({ accion: 'config', ...adm, datos, pfx: PFX, clave: 'secreta', rut_cert: '11.111.111-1' });
  ok(r.st === 200 && r.d.config.tiene_cert && r.d.config.cert_rut === '11111111-1' && r.d.config.rut_emisor === EMISOR
     && r.d.config.cert_nombre === 'JUAN PEREZ PRUEBA' && r.d.config.unidad === 'SANTIAGO CENTRO' && !('cert_cifrado' in r.d.config), 'certificado y datos del emisor guardados (sin devolver el secreto)');
  const guardado = sql(`select cert_cifrado from sii_config`);
  ok(guardado.startsWith('v1:') && !guardado.includes(PFX.slice(0, 40)) && !guardado.includes('secreta'), 'el certificado y su contraseña quedan cifrados en la base');
}
{
  const otro = await pedir({ accion: 'folios', ...adm, xml: hacerCAF('otro', 39, 1, 5, '11111111-1') });
  ok(otro.st === 400 && /RUT 11111111-1/.test(otro.d.error), 'folios de otro RUT: ' + otro.d.error);
  const fac = await pedir({ accion: 'folios', ...adm, xml: hacerCAF('fac', 33, 1, 5) });
  ok(fac.st === 400 && /tipo 33/.test(fac.d.error), 'folios de factura (aún no): ' + fac.d.error);
  const basura = await pedir({ accion: 'folios', ...adm, xml: 'hola' });
  ok(basura.st === 400, 'archivo que no es CAF: ' + basura.d.error);
  const r = await pedir({ accion: 'folios', ...adm, xml: hacerCAF('caf', 39, 1, 3) });
  ok(r.st === 200 && r.d.desde === 1 && r.d.hasta === 3 && r.d.estado.folios.length === 1, 'folios 1 a 3 subidos');
  ok(!sql(`select caf_cifrado from sii_caf`).includes('RSA PRIVATE'), 'la clave de los folios queda cifrada');
}
// Ventas de la Caja
comoApp(`select pos_cobrar('{"id":"v1","us":"ven","descuento":500,"items":[{"nom":"Coca-Cola 3L","pre":3290,"cant":2},{"nom":"Cigarros","pre":5000,"cant":1}]}')`);
sql(`update venta_items set exento = true where venta_id = 'v1' and nom = 'Cigarros'`);
comoApp(`select pos_cobrar('{"id":"v2","us":"ven","items":[{"nom":"Pan & queso","pre":1500,"cant":1}]}')`);
comoApp(`select pos_cobrar('{"id":"v3","us":"ven","items":[{"nom":"Leche","pre":990,"cant":3}]}')`);
{
  const r = await pedir({ accion: 'emitir', ...ven, venta_id: 'v1' });
  ok(r.st === 200 && r.d.folio === 1 && r.d.tipo === 39 && Number(r.d.total) === 11080 && r.d.estado === 'firmado', 'boleta de la venta v1: folio 1, $11.080, firmada' + (r.st !== 200 ? ' → ' + r.d.error : ''));
  ok(/^<TED version="1.0"><DD><RE>76192083-9<\/RE><TD>39<\/TD><F>1<\/F>/.test(r.d.ted || ''), 'devuelve el timbre para imprimir');
  const r2 = await pedir({ accion: 'emitir', ...ven, venta_id: 'v1' });
  ok(r2.st === 200 && r2.d.folio === 1 && sql(`select count(*) from sii_documentos`) === '1', 'pedir de nuevo la misma boleta no gasta otro folio');
  const x = await pedir({ accion: 'emitir', ...ven, venta_id: 'no-existe' });
  ok(x.st === 400 && /No encuentro la venta/.test(x.d.error), 'venta que no existe: ' + x.d.error);
}
{
  const r = await pedir({ accion: 'emitir', ...ven, venta_id: 'v2', enviar: true });
  ok(r.st === 200 && r.d.folio === 2 && r.d.envio && r.d.envio.enviados === 2 && r.d.envio.track_id === '9001', 'boleta v2 y envío de las 2 pendientes (track 9001)' + JSON.stringify(r.d.envio || r.d));
  const e = SII.envios[0] || {};
  ok(e.esquema === '', 'el SII simulado acepta el esquema del envío ' + (e.esquema || ''));
  ok(e.firmaSet, 'el SII simulado verifica la firma del envío');
  ok(e.dtes === 2 && e.dtesOk === 2, `el SII simulado verifica la firma de cada boleta (${e.dtesOk}/${e.dtes})`);
  ok(e.campos && e.campos.rutSender === '11111111' && e.campos.dvSender === '1' && e.campos.rutCompany === '76192083' && e.campos.dvCompany === '9', 'campos del formulario de envío (RUT de quien envía y de la empresa)');
  ok(SII.semillas === 1 && SII.tokens === 1, 'pidió un token al SII con la semilla firmada');
  ok(sql(`select string_agg(estado, ',' order by folio) from sii_documentos`) === 'enviado,enviado', 'las dos quedan "enviado"');
  const r2 = await pedir({ accion: 'enviar', ...ven });
  ok(r2.st === 200 && r2.d.enviados === 0, 'sin pendientes no envía nada');
}
{
  SII.rechazo = 2;
  const r = await pedir({ accion: 'consultar', ...ven });
  ok(r.st === 200 && r.d.revisados.length === 1 && r.d.revisados[0].estado === 'EPR' && r.d.revisados[0].rechazados === 1, 'consulta del envío: procesado con 1 rechazo');
  ok(sql(`select string_agg(estado, ',' order by folio) from sii_documentos`) === 'aceptado,rechazado', 'folio 1 aceptado y folio 2 rechazado');
  ok(SII.semillas === 1, 'reutiliza el token guardado (no pide otra semilla)');
  const r2 = await pedir({ accion: 'consultar', ...ven });
  ok(r2.st === 200 && r2.d.revisados.length === 0, 'un envío ya resuelto no se vuelve a consultar');
}
{
  SII.rechazar401 = 1;
  const r = await pedir({ accion: 'emitir', ...ven, venta_id: 'v3', enviar: true });
  ok(r.st === 200 && r.d.folio === 3 && r.d.envio.enviados === 1 && SII.tokens === 2, 'si el SII no acepta el token, pide uno nuevo y reintenta');
  comoApp(`select pos_cobrar('{"id":"v4","us":"ven","items":[{"nom":"Agua","pre":800,"cant":1}]}')`);
  const r2 = await pedir({ accion: 'emitir', ...ven, venta_id: 'v4' });
  ok(r2.st === 400 && /Se acabaron los folios/.test(r2.d.error), 'sin folios avisa: ' + r2.d.error);
  sql(`delete from sii_documentos where venta_id = 'v4'`);
}
{
  const r = await pedir({ accion: 'folios', ...adm, xml: hacerCAF('caf2', 39, 4, 10) });
  ok(r.st === 200, 'sube más folios');
  const malo = await pedir({ accion: 'emitir', ...ven, venta_id: 'v4' }, { ...ENV, SII_CLAVE: crypto.randomBytes(32).toString('base64') });
  ok(malo.st === 400 && /descifrar/.test(malo.d.error), 'con otra clave de cifrado no se puede usar el certificado: ' + malo.d.error);
  const sinClave = await pedir({ accion: 'emitir', ...ven, venta_id: 'v4' }, { ...ENV, SII_CLAVE: '' });
  ok(sinClave.st === 400 && /Falta la clave de cifrado SII_CLAVE/.test(sinClave.d.error), 'sin la clave SII_CLAVE avisa: ' + sinClave.d.error);
  const corta = await pedir({ accion: 'emitir', ...ven, venta_id: 'v4' }, { ...ENV, SII_CLAVE: 'muy corta' });
  ok(corta.st === 400 && /24 caracteres/.test(corta.d.error), 'una frase corta como clave no sirve: ' + corta.d.error);
  const r2 = await pedir({ accion: 'emitir', ...ven, venta_id: 'v4' });
  ok(r2.st === 200 && r2.d.folio === 4, 'la reserva que falló se completa después con el mismo folio (4)');
  comoApp(`select pos_anular('v4', 'adm', 'prueba', '${PA}')`);
  comoApp(`select pos_cobrar('{"id":"v5","us":"ven","items":[{"nom":"Agua","pre":800,"cant":1}]}')`);
  comoApp(`select pos_anular('v5', 'adm', 'prueba', '${PA}')`);
  const r3 = await pedir({ accion: 'emitir', ...ven, venta_id: 'v5' });
  ok(r3.st === 400 && /anulada/.test(r3.d.error), 'venta anulada no lleva boleta: ' + r3.d.error);
}
{
  const e = await pedir({ accion: 'estado', ...ven });
  ok(e.st === 200 && e.d.folios.length === 2 && e.d.documentos.aceptado === 1 && e.d.documentos.rechazado === 1 && e.d.documentos.enviado === 1 && e.d.documentos.firmado === 1,
     'estado: folios y documentos por estado ' + JSON.stringify(e.d.documentos));
  const desc = await pedir({ accion: 'nada', ...ven });
  ok(desc.st === 400, 'acción desconocida');
}
{
  // La clave también puede ser una frase larga (se convierte con SHA-256)
  const A = await import(pathToFileURL(path.join(RAIZ, 'supabase/functions/_shared/sii/api.js')));
  const FRASE = 'el timonel guarda bien sus certificados 2026';
  const c = await A.cifrar(FRASE, 'hola ñandú', 'cert:x');
  ok(await A.descifrar(FRASE, c, 'cert:x') === 'hola ñandú', 'con una frase larga como SII_CLAVE se cifra y descifra');
  let otro = ''; try { await A.descifrar(FRASE, c, 'cert:y'); } catch (e) { otro = e.message; }
  ok(/descifrar/.test(otro), 'lo cifrado para un negocio no sirve para otro');
}

{
  // ---------- Nota de crédito (61) al anular ----------
  const vend = await pedir({ accion: 'anular', ...ven, venta_id: 'v3' });
  ok(vend.st >= 400 && /administrador/.test(vend.d.error), 'un vendedor no emite notas de crédito: ' + vend.d.error);
  const vig = await pedir({ accion: 'anular', ...adm, venta_id: 'v3' });
  ok(vig.st === 400 && /no está anulada/.test(vig.d.error), 'una venta vigente no lleva nota de crédito: ' + vig.d.error);
  comoApp(`select pos_anular('v3', 'adm', 'cliente devolvió (Ana)', '${PA}')`);
  const sinFolios = await pedir({ accion: 'anular', ...adm, venta_id: 'v3' });
  ok(sinFolios.st === 400 && /folios de nota de crédito/.test(sinFolios.d.error), 'sin folios de nota de crédito avisa: ' + sinFolios.d.error);
  sql(`delete from sii_documentos where tipo = 61`);
  const f61 = await pedir({ accion: 'folios', ...adm, xml: hacerCAF('caf61', 61, 1, 10) });
  ok(f61.st === 200 && f61.d.tipo === 61, 'sube folios de nota de crédito (61)');
  const sinAct = await pedir({ accion: 'anular', ...adm, venta_id: 'v3' });
  ok(sinAct.st === 400 && /Acteco/.test(sinAct.d.error), 'sin código de actividad avisa: ' + sinAct.d.error);
  sql(`delete from sii_documentos where tipo = 61`);
  const actMal = await pedir({ accion: 'config', ...adm, datos: { acteco: '12ab' } });
  ok(actMal.st === 400 && /actividad/.test(actMal.d.error), 'código de actividad mal escrito: ' + actMal.d.error);
  const act = await pedir({ accion: 'config', ...adm, datos: { acteco: '472101' } });
  ok(act.st === 200 && act.d.config.acteco === 472101, 'código de actividad guardado');

  D_ANTES = SII.envios.length;
  const r = await pedir({ accion: 'anular', ...adm, venta_id: 'v3' });
  ok(r.st === 200 && r.d.tipo === 61 && r.d.folio === 1 && r.d.boleta.folio === 3 && Number(r.d.total) === 2970 && r.d.estado === 'firmado',
     'nota de crédito 1 que anula la boleta 3 ($2.970)' + (r.st !== 200 ? ' → ' + r.d.error : ''));
  // "enviar" también puso al día la nota de v4 (anulada antes, con boleta) y la mandó
  ok(r.d.envio && r.d.envio.notas === 2 && !r.d.envio.notas_error, 'se enviaron las 2 notas por el canal de documentos (también la de v4, que faltaba) ' + JSON.stringify(r.d.envio));
  ok(sql(`select string_agg(folio || ':' || estado || ':' || coalesce(track_id, ''), ',' order by folio) from sii_documentos where tipo = 61`) === '1:enviado:5001,2:enviado:5002',
     'notas 1 y 2 enviadas, cada una en su envío');
  ok(sql(`select count(*) from sii_documentos n join sii_documentos b on b.id = n.ref_id where n.tipo = 61 and b.venta_id = n.venta_id`) === '2', 'cada nota apunta a la boleta de su venta');
  const e1 = SII.dte.envios[0] || {};
  ok(e1.esquema === '', 'el SII simulado acepta el esquema EnvioDTE ' + (e1.esquema || ''));
  ok(e1.firmaSet && e1.dtes === 1 && e1.dtesOk === 1, 'firmas del envío y de la nota verificadas por el SII simulado');
  ok(/<TpoDocRef>39<\/TpoDocRef>\n<FolioRef>3<\/FolioRef>/.test(e1.txt) && /<RazonRef>Anula boleta: cliente devolvió<\/RazonRef>/.test(e1.txt), 'referencia a la boleta 3 con el motivo');
  ok(e1.campos.rutSender === '11111111' && e1.campos.rutCompany === '76192083' && e1.campos.dvCompany === '9', 'campos del envío de la nota');
  ok(SII.dte.semillas === 1 && SII.dte.tokens === 1, 'un token del canal de documentos (aparte del de boletas)');
  ok(SII.envios.length === D_ANTES + 1 && /<Folio>4<\/Folio>/.test(SII.envios[D_ANTES].txt) && (SII.envios[D_ANTES].txt.match(/<Folio>/g) || []).length === 1,
     'la boleta 4 (firmada y aún sin enviar) también se envió, antes que su nota');
  const r2 = await pedir({ accion: 'anular', ...adm, venta_id: 'v3' });
  ok(r2.st === 200 && r2.d.folio === 1 && sql(`select count(*) from sii_documentos where tipo = 61`) === '2', 'pedirla de nuevo no gasta otro folio');
  const r3 = await pedir({ accion: 'anular', ...adm, venta_id: 'v5' });
  ok(r3.st === 200 && r3.d.sin_boleta, 'venta anulada que no tenía boleta: no lleva nota');

  SII.dte.reparo = true;
  const c = await pedir({ accion: 'consultar', ...ven });
  const dte = (c.d.revisados || []).filter((x) => x.canal === 'dte');
  ok(c.st === 200 && dte.length === 2 && dte.every((x) => x.estado === 'EPR' && x.final), 'consulta de las notas en el canal de documentos (EPR)' + (c.st !== 200 ? ' → ' + c.d.error : ''));
  ok(sql(`select string_agg(estado, ',' order by folio) from sii_documentos where tipo = 61`) === 'reparo,reparo', 'notas con reparo quedan marcadas');

  // token del canal de documentos vencido: pide otro y reintenta
  comoApp(`select pos_cobrar('{"id":"v6","us":"ven","items":[{"nom":"Jugo","pre":1200,"cant":1}]}')`);
  await pedir({ accion: 'emitir', ...ven, venta_id: 'v6' });
  comoApp(`select pos_anular('v6', 'adm', 'error', '${PA}')`);
  SII.dte.vencerToken = 1;
  const r4 = await pedir({ accion: 'anular', ...adm, venta_id: 'v6' });
  ok(r4.st === 200 && r4.d.folio === 3 && r4.d.envio.notas === 1 && SII.dte.tokens === 2, 'si el SII no acepta el token de documentos, pide otro y reintenta ' + JSON.stringify(r4.d.envio || r4.d));
  ok(sql(`select estado from sii_documentos where venta_id = 'v6' and tipo = 39`) === 'enviado', 'la boleta de v6 (anulada después) igual se envió');
  const est = await pedir({ accion: 'estado', ...ven });
  ok(est.d.notas && est.d.notas.reparo === 2 && est.d.notas.enviado === 1 && est.d.folios.some((x) => x.tipo === 61 && Number(x.usados) === 3), 'estado: notas de crédito y sus folios ' + JSON.stringify(est.d.notas));
}
ok(!SII.problemas.length, 'el SII simulado no encontró problemas ' + SII.problemas.join('; '));

psql(['-d', 'postgres', '-c', 'drop database if exists ' + BASE]);
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${bien} bien, ${mal} mal`);
process.exit(mal ? 1 : 0);
