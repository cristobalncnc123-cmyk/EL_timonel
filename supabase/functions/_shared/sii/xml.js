// XML mínimo para los documentos del SII (sin dependencias; sirve en Deno y en Node).
// Un elemento es { n: nombre, a: [[atributo, valor], ...], h: [hijos], compacto }.
// Un hijo es otro elemento o un texto (string).
// Lo mismo se usa para escribir el archivo (xmlTexto) y para firmarlo (c14n, XML canónico
// inclusivo 1.0), así lo firmado y lo enviado son siempre iguales.

export const NS_SII = 'http://www.sii.cl/SiiDte';
export const NS_DS = 'http://www.w3.org/2000/09/xmldsig#';
export const NS_XSI = 'http://www.w3.org/2001/XMLSchema-instance';

// E('Folio', 12) · E('DTE', {version: '1.0'}, [hijos]) · E('Nombre', null, 'texto')
export function E(n, a, h) {
  if (h === undefined && (a === null || typeof a !== 'object' || Array.isArray(a))) { h = a; a = null; }
  const attrs = a ? Object.entries(a).filter(([, v]) => v !== undefined && v !== null) : [];
  let hijos = h === undefined || h === null ? [] : Array.isArray(h) ? h : [h];
  hijos = hijos.filter((x) => x !== undefined && x !== null && x !== false)
    .map((x) => (typeof x === 'object' ? x : String(x)));
  return { n, a: attrs.map(([k, v]) => [k, String(v)]), h: hijos };
}

// Deja solo caracteres que caben en ISO-8859-1 (el SII usa esa codificación) y quita los de control.
export function limpiar(s) {
  return String(s ?? '')
    .replace(/[‘’´`]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/[^\u0000-ÿ]/g, (c) => c.normalize('NFD').replace(/[^\u0000-ÿ]/g, '') || '?')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    .replace(/\s+/g, ' ').trim();
}

export function cortar(s, max) { return limpiar(s).slice(0, max).trim(); }

const ESC_TXT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const escTxt = (s) => s.replace(/[&<>"']/g, (c) => ESC_TXT[c]);

function conSaltos(el) {
  // Entre elementos hijos va un salto de línea (el archivo no queda en una sola línea larguísima).
  // Los elementos "compacto" (como el DD del timbre) van sin saltos.
  // Lo leído de un archivo (crudo) se escribe tal cual, con sus mismos espacios.
  const hayElem = el.h.some((x) => typeof x === 'object');
  if (!hayElem || el.compacto || el.crudo) return el.h;
  const out = [];
  for (const x of el.h) {
    if (typeof x === 'string' && /^\s*$/.test(x)) continue;
    out.push('\n', x);
  }
  out.push('\n');
  return out;
}

// Texto del XML (sin la declaración).
export function xmlTexto(el) {
  if (typeof el === 'string') return escTxt(el);
  let s = '<' + el.n;
  for (const [k, v] of el.a) s += ' ' + k + '="' + escTxt(v) + '"';
  const h = conSaltos(el);
  if (!h.length) return s + '/>';
  return s + '>' + h.map(xmlTexto).join('') + '</' + el.n + '>';
}

export function documento(el) {
  return '<?xml version="1.0" encoding="ISO-8859-1"?>\n' + xmlTexto(el);
}

// ---- XML canónico (C14N inclusivo 1.0, sin comentarios) ----
const c14nTxt = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');
const c14nAtr = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  .replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;');

function nsPropios(el) {
  const m = new Map();
  for (const [k, v] of el.a) {
    if (k === 'xmlns') m.set('', v);
    else if (k.startsWith('xmlns:')) m.set(k.slice(6), v);
  }
  return m;
}

// heredado: espacios de nombres de los ancestros (Map prefijo → uri, '' = por defecto).
export function c14n(el, heredado = new Map(), renderizado = new Map()) {
  if (typeof el === 'string') return c14nTxt(el);
  const alcance = new Map([...heredado, ...nsPropios(el)]);
  const ns = [];
  for (const [p, u] of alcance) {
    const ya = renderizado.has(p) ? renderizado.get(p) : (p === '' ? '' : undefined);
    if (ya !== u) ns.push([p, u]);
  }
  ns.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  const atr = el.a.filter(([k]) => k !== 'xmlns' && !k.startsWith('xmlns:')).map(([k, v]) => {
    const i = k.indexOf(':');
    const uri = i < 0 ? '' : alcance.get(k.slice(0, i)) ?? '';
    return [uri, i < 0 ? k : k.slice(i + 1), k, v];
  });
  atr.sort((x, y) => (x[0] !== y[0] ? (x[0] < y[0] ? -1 : 1) : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
  let s = '<' + el.n;
  for (const [p, u] of ns) s += (p ? ' xmlns:' + p : ' xmlns') + '="' + c14nAtr(u) + '"';
  for (const [, , k, v] of atr) s += ' ' + k + '="' + c14nAtr(v) + '"';
  s += '>';
  const rend = new Map(renderizado);
  for (const [p, u] of ns) rend.set(p, u);
  for (const h of conSaltos(el)) s += c14n(h, alcance, rend);
  return s + '</' + el.n + '>';
}

// Busca un elemento por su atributo ID y devuelve también los espacios de nombres que hereda.
export function buscarId(raiz, id, heredado = new Map()) {
  const alcance = new Map([...heredado, ...nsPropios(raiz)]);
  for (const h of raiz.h) {
    if (typeof h !== 'object') continue;
    if (h.a.some(([k, v]) => k === 'ID' && v === id)) return { el: h, heredado: alcance };
    const r = buscarId(h, id, alcance);
    if (r) return r;
  }
  return null;
}

// Espacios de nombres en el punto de un elemento (los de sus ancestros y los suyos).
export function alcanceDe(raiz, objetivo, heredado = new Map()) {
  const alcance = new Map([...heredado, ...nsPropios(raiz)]);
  if (raiz === objetivo) return alcance;
  for (const h of raiz.h) {
    if (typeof h !== 'object') continue;
    const r = alcanceDe(h, objetivo, alcance);
    if (r) return r;
  }
  return null;
}

// ---- Lector pequeño (para el CAF y las respuestas del SII) ----
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const desEsc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e]);

export function leerXml(txt) {
  let i = 0;
  const raiz = { n: '#', a: [], h: [] };
  const pila = [raiz];
  txt = String(txt);
  while (i < txt.length) {
    if (txt[i] !== '<') {
      const j = txt.indexOf('<', i);
      const t = txt.slice(i, j < 0 ? txt.length : j);
      pila[pila.length - 1].h.push(desEsc(t));
      i = j < 0 ? txt.length : j;
      continue;
    }
    if (txt.startsWith('<?', i)) { i = txt.indexOf('?>', i) + 2; continue; }
    if (txt.startsWith('<!--', i)) { i = txt.indexOf('-->', i) + 3; continue; }
    if (txt.startsWith('<![CDATA[', i)) {
      const j = txt.indexOf(']]>', i);
      pila[pila.length - 1].h.push(txt.slice(i + 9, j));
      i = j + 3; continue;
    }
    if (txt.startsWith('<!', i)) { i = txt.indexOf('>', i) + 1; continue; }
    if (txt[i + 1] === '/') {
      const j = txt.indexOf('>', i);
      const n = txt.slice(i + 2, j).trim();
      const el = pila.pop();
      if (!el || el.n !== n) throw new Error('XML mal formado: </' + n + '>');
      i = j + 1; continue;
    }
    const m = /^<([^\s/>]+)((?:\s+[^\s=]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/.exec(txt.slice(i));
    if (!m) throw new Error('XML mal formado cerca de: ' + txt.slice(i, i + 30));
    const el = { n: m[1], a: [], h: [], crudo: true };
    const re = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let a;
    while ((a = re.exec(m[2]))) el.a.push([a[1], desEsc(a[2] ?? a[3])]);
    pila[pila.length - 1].h.push(el);
    if (!m[3]) pila.push(el);
    i += m[0].length;
  }
  if (pila.length !== 1) throw new Error('XML incompleto');
  const el = raiz.h.find((x) => typeof x === 'object');
  if (!el) throw new Error('XML vacío');
  return el;
}

// Quita los textos que son solo espacios entre elementos.
export function sinEspacios(el) {
  if (typeof el === 'string') return el;
  const hayElem = el.h.some((x) => typeof x === 'object');
  const h = el.h.filter((x) => !(hayElem && typeof x === 'string' && /^\s*$/.test(x))).map(sinEspacios);
  return { ...el, h };
}

// Copia sin saltos de línea entre elementos (p. ej. el timbre para el código PDF417).
export function compactar(el) {
  if (typeof el === 'string') return el;
  const c = sinEspacios(el);
  return { ...c, h: c.h.map(compactar), compacto: true };
}

const local = (n) => n.slice(n.indexOf(':') + 1);
export function hijo(el, nombre) { return el && el.h.find((x) => typeof x === 'object' && local(x.n) === nombre); }
export function hijos(el, nombre) { return el ? el.h.filter((x) => typeof x === 'object' && local(x.n) === nombre) : []; }
export function texto(el) { return el ? el.h.map((x) => (typeof x === 'string' ? x : texto(x))).join('') : ''; }
export function attr(el, k) { const a = el && el.a.find(([n]) => n === k); return a ? a[1] : undefined; }
// Busca en profundidad el primer elemento con ese nombre (sin prefijo).
export function buscar(el, nombre) {
  if (!el || typeof el !== 'object') return null;
  if (local(el.n) === nombre) return el;
  for (const h of el.h) { const r = buscar(h, nombre); if (r) return r; }
  return null;
}

// ISO-8859-1 ↔ texto
export function aLatin1(s) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[i] = c < 256 ? c : 63; }
  return b;
}
export function deLatin1(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
