// Firma y huellas con WebCrypto (Deno, Node 20+ y navegadores). Sin dependencias.
const sutil = () => globalThis.crypto.subtle;

export function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
export function deB64(t) {
  const s = atob(String(t).replace(/[^A-Za-z0-9+/=]/g, ''));
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}
const b64url = (t) => t.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((t.length + 3) % 4);
// Base64 en líneas de 76 caracteres (como lo escribe el SII).
export function b64Lineas(t) { return t.replace(/(.{76})(?=.)/g, '$1\n'); }

export function utf8(s) { return new TextEncoder().encode(s); }

export async function sha1(bytes) { return new Uint8Array(await sutil().digest('SHA-1', bytes)); }

export function pemADer(pem) {
  return deB64(String(pem).replace(/-----[^-]+-----/g, ''));
}

// ---- DER mínimo para envolver una clave PKCS#1 ("BEGIN RSA PRIVATE KEY") en PKCS#8 ----
function largo(n) {
  if (n < 0x80) return [n];
  const b = [];
  while (n > 0) { b.unshift(n & 0xff); n >>= 8; }
  return [0x80 | b.length, ...b];
}
function der(tag, contenido) {
  const out = new Uint8Array(1 + largo(contenido.length).length + contenido.length);
  const l = largo(contenido.length);
  out[0] = tag; out.set(l, 1); out.set(contenido, 1 + l.length);
  return out;
}
const juntar = (...p) => { const n = p.reduce((a, x) => a + x.length, 0); const o = new Uint8Array(n); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const RSA_ALG = new Uint8Array([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
export function pkcs1APkcs8(pkcs1) {
  return der(0x30, juntar(new Uint8Array([0x02, 0x01, 0x00]), RSA_ALG, der(0x04, pkcs1)));
}

const ALG = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' };

// Clave privada RSA desde PEM (PKCS#1 o PKCS#8) o desde bytes PKCS#8.
export async function clavePrivada(pemOBytes) {
  let der8;
  if (typeof pemOBytes === 'string') {
    const d = pemADer(pemOBytes);
    der8 = /BEGIN RSA PRIVATE KEY/.test(pemOBytes) ? pkcs1APkcs8(d) : d;
  } else der8 = pemOBytes;
  return sutil().importKey('pkcs8', der8, ALG, true, ['sign']);
}

export async function firmarBytes(clave, bytes) {
  return new Uint8Array(await sutil().sign(ALG, clave, bytes));
}

export async function verificarBytes(moduloB64, exponenteB64, firma, bytes) {
  const n = deB64(moduloB64), e = deB64(exponenteB64);
  const aUrl = (b) => b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const pub = await sutil().importKey('jwk', { kty: 'RSA', n: aUrl(n), e: aUrl(e), alg: 'RS1', ext: true }, ALG, false, ['verify']);
  return sutil().verify(ALG, pub, firma, bytes);
}

// Módulo y exponente públicos (en base64) de una clave privada.
export async function partesPublicas(clave) {
  const j = await sutil().exportKey('jwk', clave);
  const limpiar = (t) => b64(deB64(b64url(t)));
  return { modulo: limpiar(j.n), exponente: limpiar(j.e) };
}

// Credencial para firmar XML: clave privada (PKCS#8) + certificado (DER).
export async function credencial(pkcs8, certDer) {
  const clave = await clavePrivada(pkcs8);
  const { modulo, exponente } = await partesPublicas(clave);
  return { clave, modulo, exponente, cert: b64(certDer) };
}
