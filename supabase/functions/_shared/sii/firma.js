// Firma XML (XMLDSig) como la pide el SII: RSA-SHA1, SHA1, C14N inclusivo 1.0.
import { E, NS_DS, c14n, buscarId, alcanceDe } from './xml.js';
import { sha1, utf8, b64, b64Lineas, firmarBytes } from './cripto.js';

const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const RSA_SHA1 = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1';
const SHA1 = 'http://www.w3.org/2000/09/xmldsig#sha1';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';

// Firma dentro de `raiz` el elemento con ID = refId (o el documento entero si refId es '')
// y agrega <Signature> como último hijo de `padre` (por defecto la raíz).
// cred = { clave, modulo, exponente, cert } (ver cripto.credencial).
export async function firmar(raiz, refId, cred, padre = raiz) {
  let digerir, transformaciones = null;
  if (refId) {
    const r = buscarId(raiz, refId);
    if (!r) throw new Error('No encuentro el elemento ' + refId + ' para firmarlo');
    digerir = c14n(r.el, r.heredado);
  } else {
    // Firma "enveloped" de todo el documento (p. ej. la semilla del SII): la firma no entra en la huella.
    // La raíz va sin saltos de línea: así, al quitar la firma, queda igual a lo que se firmó.
    raiz.compacto = true;
    digerir = c14n(raiz);
    transformaciones = E('Transforms', [E('Transform', { Algorithm: ENVELOPED })]);
  }
  const huella = b64(await sha1(utf8(digerir)));
  const info = E('SignedInfo', [
    E('CanonicalizationMethod', { Algorithm: C14N }),
    E('SignatureMethod', { Algorithm: RSA_SHA1 }),
    E('Reference', { URI: refId ? '#' + refId : '' }, [
      transformaciones,
      E('DigestMethod', { Algorithm: SHA1 }),
      E('DigestValue', huella),
    ]),
  ]);
  const firma = E('Signature', { xmlns: NS_DS }, [
    info,
    E('SignatureValue', ''),
    E('KeyInfo', [
      E('KeyValue', [E('RSAKeyValue', [E('Modulus', b64Lineas(cred.modulo)), E('Exponent', cred.exponente)])]),
      E('X509Data', [E('X509Certificate', b64Lineas(cred.cert))]),
    ]),
  ]);
  padre.h.push(firma);
  const heredado = alcanceDe(raiz, padre);
  const canon = c14n(info, new Map([...heredado, ['', NS_DS]]));
  const valor = await firmarBytes(cred.clave, utf8(canon));
  firma.h[1] = E('SignatureValue', b64Lineas(b64(valor)));
  return firma;
}
