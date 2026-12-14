// Lee el certificado digital (.pfx / .p12) con node-forge (se pasa como parámetro:
// en Deno `import forge from 'npm:node-forge@1.3.1'`, en Node `import forge from 'node-forge'`).
import { credencial } from './cripto.js';

const bin = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return s; };
const bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

// Devuelve { pkcs8, certDer, nombre, rut, desde, hasta, cred }.
export async function leerPfx(pfx, clave, forge) {
  let p12;
  try {
    const asn = forge.asn1.fromDer(bin(pfx instanceof Uint8Array ? pfx : new Uint8Array(pfx)));
    p12 = forge.pkcs12.pkcs12FromAsn1(asn, false, String(clave ?? ''));
  } catch (e) {
    const m = String(e && e.message || e);
    if (/mac|password|Invalid|decrypt/i.test(m)) throw new Error('La contraseña del certificado no es correcta');
    throw new Error('El archivo no es un certificado .pfx válido');
  }
  const bolsas = (tipo) => p12.getBags({ bagType: tipo })[tipo] || [];
  const llaves = [...bolsas(forge.pki.oids.pkcs8ShroudedKeyBag), ...bolsas(forge.pki.oids.keyBag)].filter((b) => b.key);
  const certs = bolsas(forge.pki.oids.certBag).filter((b) => b.cert);
  if (!llaves.length) throw new Error('El certificado no trae la clave privada');
  const key = llaves[0].key;
  const cert = (certs.find((b) => b.cert.publicKey.n && b.cert.publicKey.n.equals(key.n)) || {}).cert;
  if (!cert) throw new Error('El certificado no corresponde a su clave privada');
  const pkcs8 = bytes(forge.asn1.toDer(forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(key))).getBytes());
  const certDer = bytes(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes());
  const campo = (n) => { const a = cert.subject.getField(n); return a ? String(a.value) : ''; };
  return {
    pkcs8, certDer,
    nombre: campo('CN'),
    rut: rutDelCert(cert, forge),
    correo: campo('E') || campo('emailAddress'),
    desde: cert.validity.notBefore.toISOString(),
    hasta: cert.validity.notAfter.toISOString(),
    cred: await credencial(pkcs8, certDer),
  };
}

// Los certificados chilenos traen el RUT del titular en "subjectAltName" (otherName 1.3.6.1.4.1.8321.1)
// o en el serialNumber del sujeto. Si no está, devuelve ''.
function rutDelCert(cert, forge) {
  const limpio = (t) => { const m = /(\d{1,8})-([\dkK])/.exec(String(t).replace(/\./g, '')); return m ? m[1] + '-' + m[2].toUpperCase() : ''; };
  try {
    const san = cert.getExtension('subjectAltName');
    if (san && san.value) {
      const asn = forge.asn1.fromDer(san.value);
      const hoja = (n) => (typeof n.value === 'string' ? n.value : n.value.map(hoja).find((x) => x) || '');
      const buscar = (n) => {
        if (!n || typeof n.value === 'string') return '';
        for (let i = 0; i < n.value.length; i++) {
          const h = n.value[i];
          if (h.type === forge.asn1.Type.OID && typeof h.value === 'string' && forge.asn1.derToOid(h.value) === '1.3.6.1.4.1.8321.1') {
            return limpio(n.value[i + 1] ? hoja(n.value[i + 1]) : '');
          }
          const r = buscar(h);
          if (r) return r;
        }
        return '';
      };
      const r = buscar(asn);
      if (r) return r;
    }
  } catch (e) { /* sin RUT en la extensión */ }
  const sn = cert.subject.getField({ name: 'serialNumber' }) || cert.subject.getField('serialNumber');
  return sn ? limpio(sn.value) : '';
}
