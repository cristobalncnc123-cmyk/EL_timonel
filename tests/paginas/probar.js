#!/usr/bin/env node
// Pruebas de las páginas públicas: presentación (presentacion/) e instrucciones (ayuda/), en Chromium.
// Uso (desde la raíz): node tests/paginas/probar.js     Con FOTOS=1 guarda capturas en tests/paginas/capturas/.
'use strict';
const path = require('path'), fs = require('fs');
const { chromium } = require('playwright');

const RAIZ = path.resolve(__dirname, '..', '..');
const FOTOS = process.env.FOTOS === '1';
const REL = 'https://github.com/cristobalncnc123-cmyk/EL_timonel/releases/download/';
let bien = 0, mal = 0;
function ok(c, n) { if (c) { bien++; console.log('OK    ' + n); } else { mal++; console.log('FALLA ' + n); } }
async function foto(page, n) { if (FOTOS) { fs.mkdirSync(path.join(__dirname, 'capturas'), { recursive: true }); await page.screenshot({ path: path.join(__dirname, 'capturas', n + '.png'), fullPage: true }); } }
const url = (rel) => 'file://' + path.join(RAIZ, rel);

// Cada descarga apunta a lo que publican los workflows (mismo tag y nombre de archivo).
function descargasDeWorkflows() {
  const out = {};
  for (const f of fs.readdirSync(path.join(RAIZ, '.github', 'workflows'))) {
    const t = fs.readFileSync(path.join(RAIZ, '.github', 'workflows', f), 'utf8');
    const m = /gh release upload (\S+) "([^"]+)"/.exec(t);
    if (m) out[m[1]] = m[1] + '/' + m[2];
  }
  return out;
}

async function revisarComun(page, nombre) {
  // Enlaces internos (#ancla) existen
  const anclas = await page.$$eval('a[href^="#"]', (as) => as.map((a) => a.getAttribute('href')).filter((h) => h.length > 1));
  const faltan = [];
  for (const h of anclas) if (!(await page.$(h))) faltan.push(h);
  ok(!faltan.length, nombre + ': todas las anclas existen' + (faltan.length ? ' (faltan ' + faltan.join(', ') + ')' : ''));
  // Enlaces relativos a otras páginas del sitio existen en el repositorio
  const rel = await page.$$eval('a[href^="../"]', (as) => [...new Set(as.map((a) => a.getAttribute('href')))]);
  const base = path.dirname(new URL(page.url()).pathname);
  const rotos = rel.filter((h) => { const r = h.split('#')[0].split('?')[0]; return !fs.existsSync(path.join(path.resolve(base, r), r.endsWith('/') ? 'index.html' : '')); });
  if (nombre === 'presentación') ok((await page.getAttribute('#demoCaja', 'href')) === '../pos/?demo=1' && (await page.getAttribute('#demoGuias', 'href')) === '../guias/?demo=1',
     'presentación: los botones "Probar la demo" abren la Caja y Guías en modo demostración');
  ok(rel.length > 0 && !rotos.length, nombre + ': enlaces a otras páginas existen (' + rel.join(' ') + ')' + (rotos.length ? ' ROTOS ' + rotos : ''));
  // Descargas
  const W = descargasDeWorkflows();
  const desc = await page.$$eval('[data-descarga]', (as) => as.map((a) => [a.dataset.descarga, a.href, a.dataset.archivo, a.getAttribute('href')]));
  ok(desc.length >= 4, nombre + ': tiene ' + desc.length + ' botones de descarga');
  ok(desc.every(([k, h, arch]) => W[k] && arch === 'https://github.com/cristobalncnc123-cmyk/EL_timonel/releases/download/' + W[k]),
    nombre + ': cada descarga coincide con lo que publica su workflow');
  ok(desc.every(([k, h, arch, rel]) => /-android$/.test(k) ? rel === '../descargar/?app=' + k.replace('-android', '') : h === arch),
    nombre + ': los APK abren la página de descarga (con qué hacer si se queda en "Descargando…"); Windows baja directo');
  // Nada de datos de clientes / otra marca
  const txt = await page.evaluate(() => document.documentElement.outerHTML);
  ok(!/gallardo/i.test(txt), nombre + ': no menciona otra marca');
  // el único correo permitido es el de contacto de El Timonel (presentación)
  ok(!/@gmail\.com|supabase\.co|service_role/i.test(txt.replace(/eltimonel\.app@gmail\.com/gi, '')), nombre + ': sin correos ni datos internos (salvo el contacto de El Timonel)');
}

async function sinDesborde(page, nombre) {
  const ancho = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(ancho <= 0, nombre + ': sin barra horizontal (sobra ' + ancho + ' px)');
}

(async () => {
  const nav = await chromium.launch();
  const W = descargasDeWorkflows();
  ok(['caja-android', 'caja-windows', 'guias-android', 'guias-windows'].every((k) => W[k]), 'los 4 workflows publican descarga pública');
  for (const f of fs.readdirSync(path.join(RAIZ, '.github', 'workflows'))) {
    const t = fs.readFileSync(path.join(RAIZ, '.github', 'workflows', f), 'utf8');
    if (/gh release upload/.test(t)) ok(/permissions:\s*\n\s*contents: write/.test(t) && /if: github.ref == 'refs\/heads\/main'/.test(t), f + ': permiso de escritura y solo desde main');
  }

  for (const [nombre, rel] of [['presentación', 'presentacion/index.html'], ['instrucciones', 'ayuda/index.html']]) {
    for (const [disp, vp] of [['PC', { width: 1280, height: 900 }], ['celular', { width: 360, height: 740 }]]) {
      const ctx = await nav.newContext({ viewport: vp });
      const page = await ctx.newPage();
      const errores = [];
      page.on('pageerror', (e) => errores.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error') errores.push(m.text()); });
      await page.goto(url(rel));
      ok(!errores.length, nombre + ' (' + disp + '): sin errores' + (errores.length ? ': ' + errores.join(' | ') : ''));
      await sinDesborde(page, nombre + ' (' + disp + ')');
      if (disp === 'PC') await revisarComun(page, nombre);
      await foto(page, nombre.replace(/[^a-z]/gi, '') + '-' + disp);
      await ctx.close();
    }
  }

  // Presentación: fotos de las apps (herramientas/capturas) que existen, con texto y tamaño, y se ven en grande al tocarlas
  {
    const page = await nav.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(url('presentacion/index.html'));
    const imgs = await page.$$eval('img:not(#zoom img)', (l) => l.map((i) => ({ src: i.getAttribute('src'), alt: i.getAttribute('alt'), w: i.getAttribute('width'), h: i.getAttribute('height'), hero: !!i.closest('.escena') })));
    ok(imgs.length >= 18 && imgs.every((i) => fs.existsSync(path.join(RAIZ, 'presentacion', i.src))), 'presentación: todas las fotos existen (' + imgs.length + ')');
    ok(imgs.every((i) => i.w && i.h) && imgs.filter((i) => !i.hero).every((i) => i.alt && i.alt.length > 5), 'presentación: cada foto tiene tamaño y descripción');
    const zooms = await page.$$eval('[data-zoom]', (l) => l.map((b) => b.dataset.zoom));
    ok(zooms.length >= 16 && ['caja', 'guias', 'inv'].every((a) => zooms.some((z) => z.includes(a + '-'))) && zooms.every((z) => fs.existsSync(path.join(RAIZ, 'presentacion', z))), 'presentación: galería de las 3 apps');
    // Capi en la presentación (pedido del usuario, 2026-12-26)
    const capi = await page.evaluate(() => ({ nav: !!document.querySelector('nav a[href="#capi"]'), h2: (document.querySelector('#capi h2') || {}).textContent || '',
      puntos: document.querySelectorAll('#capi .capi-hace .punto').length, zooms: [...document.querySelectorAll('#capi [data-zoom]')].map(b => b.dataset.zoom) }));
    ok(capi.nav && capi.h2.includes('Capi') && capi.puntos === 6 && capi.zooms.length === 3 && capi.zooms.every(z => z.includes('capi-')) && fs.existsSync(path.join(RAIZ, 'presentacion', 'img', 'capi-hola.webp')),
      'presentación: sección de Capi con su imagen, lo que hace y 3 fotos (' + capi.zooms.join(', ') + ')');
    await page.click('[data-zoom="img/guias-pdf.jpg"]');
    ok(await page.isVisible('#zoom') && (await page.getAttribute('#zoom img', 'src')) === 'img/guias-pdf.jpg' && /PDF/.test(await page.textContent('#zoom p')), 'presentación: tocar una foto la abre en grande');
    await page.click('#zoom'); ok(!(await page.isVisible('#zoom')), 'presentación: se cierra tocando');
    const pesos = fs.readdirSync(path.join(RAIZ, 'presentacion', 'img')).map((f) => fs.statSync(path.join(RAIZ, 'presentacion', 'img', f)).size);
    ok(Math.max(...pesos) < 400 * 1024, 'presentación: ninguna foto pesa más de 400 KB');
    await page.close();
  }

  // Presentación: con el contacto de El Timonel → botones correctos; vacío → aviso "muy pronto"
  {
    const page = await nav.newPage();
    await page.goto(url('presentacion/index.html'));
    ok((await page.$$('.app')).length === 3, 'presentación: muestra las 3 apps');
    const ws = await page.getAttribute('#cWhatsapp', 'href'), co = await page.getAttribute('#cCorreo', 'href');
    ok(await page.isVisible('#cWhatsapp') && ws.startsWith('https://wa.me/56932973931?text=Hola'), 'presentación: botón de WhatsApp con el número limpio y el mensaje');
    ok(await page.isVisible('#cCorreo') && co.startsWith('mailto:eltimonel.app@gmail.com?subject='), 'presentación: botón de correo');
    ok(!(await page.isVisible('#cPronto')), 'presentación: con contacto no sale "muy pronto"');
    // Sin datos de contacto (se cambia la constante antes de que corra el script)
    const html = fs.readFileSync(path.join(RAIZ, 'presentacion', 'index.html'), 'utf8')
      .replace(/const CONTACTO = \{[^}]*\};/, "const CONTACTO = { whatsapp: '', correo: '' };");
    ok(html.includes("const CONTACTO = { whatsapp: '', correo: '' };"), 'presentación: la constante CONTACTO se puede editar');
    const tmp = path.join(RAIZ, 'presentacion', '_prueba.html');
    fs.writeFileSync(tmp, html);
    try {
      await page.goto(url('presentacion/_prueba.html'));
      ok(await page.isVisible('#cPronto') && !(await page.isVisible('#cWhatsapp')) && !(await page.isVisible('#cCorreo')), 'presentación: sin contacto muestra "muy pronto" y oculta los botones');
    } finally { fs.unlinkSync(tmp); }
    await page.close();
  }

  // Instrucciones: el índice tiene una entrada por sección, numeradas en orden
  {
    const page = await nav.newPage();
    await page.goto(url('ayuda/index.html'));
    const ind = await page.$$eval('.indice a', (as) => as.map((a) => a.getAttribute('href')));
    const sec = await page.$$eval('main section', (ss) => ss.map((s) => '#' + s.id));
    ok(JSON.stringify(ind) === JSON.stringify(sec), 'instrucciones: el índice sigue el orden de las ' + sec.length + ' secciones');
    const nums = await page.$$eval('main h2 .n', (ns) => ns.map((n) => Number(n.textContent)));
    ok(nums.every((n, i) => n === i + 1), 'instrucciones: secciones numeradas 1..' + nums.length);
    // Los nombres de botones que cita existen en las apps
    const caja = fs.readFileSync(path.join(RAIZ, 'pos', 'index.html'), 'utf8');
    const guias = fs.readFileSync(path.join(RAIZ, 'guias', 'index.html'), 'utf8');
    for (const b of ["'Usuarios'", "'Datos del comprobante'", "'Productos'", "'Botones rápidos'", "'Cajas'", "'Impresora y cajón'",
      "'Cerrar sesión en todos los equipos'", 'Crear administrador', '¿Olvidaste la contraseña?', '＋ Descuento o nota', 'Usar en este equipo',
      'Ingreso de efectivo', 'Egreso de efectivo', 'Ventas del día', 'Cierre de caja', 'Vender', 'En espera', "'Tamaño de letra'", "'Fiado'", "'Etiquetas de precio'", "'Tema'"]) {
      ok(caja.includes(b), 'instrucciones: la Caja tiene "' + b + '"');
    }
    ok(guias.includes("'Datos de las guías'") && guias.includes("'Tema'"), 'instrucciones: Guías tiene "Datos de las guías" y "Tema"');
    await page.close();
  }

  // iPhone: Caja y Guías se pueden dejar en la pantalla de inicio con su ícono; las instrucciones lo explican
  for (const d of ['pos', 'guias']) {
    const html = fs.readFileSync(path.join(RAIZ, d, 'index.html'), 'utf8');
    const m = /<link rel="apple-touch-icon" href="([^"]+)">/.exec(html);
    const png = m && path.join(RAIZ, d, m[1]);
    const b = png && fs.existsSync(png) ? fs.readFileSync(png) : null;
    ok(b && b.readUInt32BE(16) === 180 && b.readUInt32BE(20) === 180, d + ': ícono de iPhone de 180×180');
    ok(/apple-mobile-web-app-title/.test(html) && fs.readFileSync(path.join(RAIZ, d, 'sw.js'), 'utf8').includes(m[1]), d + ': nombre en iPhone y el ícono queda guardado para sin internet');
  }
  {
    const page = await nav.newPage();
    await page.goto(url('ayuda/index.html#iphone'));
    const t = await page.textContent('#instalar');
    ok(/Agregar a pantalla de inicio/.test(t) && /Safari/.test(t), 'instrucciones: cómo dejar la app en el iPhone');
    ok(['Caja', 'Guías', 'Inventario'].every((a) => (t.split('iPad')[1] || '').includes(a)), 'instrucciones de iPhone mencionan las 3 apps');
    await page.close();
    const p2 = await nav.newPage();
    await p2.goto(url('presentacion/index.html'));
    ok((await p2.$$eval('.donde', (ds) => ds.map((d) => d.textContent))).filter((x) => /iPhone/.test(x)).length === 2, 'presentación: Caja y Guías dicen que funcionan en iPhone');
    await p2.close();
  }

  // Página de descarga (la abre el botón "Descargar" del aviso de versión nueva en el APK de la Caja y de Guías)
  {
    const pag = await nav.newPage({ viewport: { width: 390, height: 800 } });
    for (const [app, k, nom] of [['caja', 'caja-android', 'Descargar la Caja'], ['guias', 'guias-android', 'Descargar Guías']]) {
      await pag.goto(url('descargar/index.html') + '?app=' + app);
      ok(await pag.getAttribute('#dBtn', 'href') === REL + W[k], 'descargar (' + app + '): el botón baja lo que publica su workflow');
      ok((await pag.textContent('#dTxt')) === nom && (await pag.textContent('#dArch')) === W[k].split('/')[1], 'descargar (' + app + '): dice qué app y qué archivo buscar en Descargas');
      await sinDesborde(pag, 'descargar (' + app + ')');
      await foto(pag, 'descargar-' + app);
      ok(!(await pag.getAttribute('#dBtn', 'target')), 'descargar (' + app + '): el botón baja en la misma pestaña (una pestaña nueva podía abrirse en otro navegador)');
      ok(await pag.isHidden('#dBrave'), 'descargar (' + app + '): fuera de Brave no sale el aviso de Brave');
      const pb = await nav.newPage({ viewport: { width: 390, height: 800 } });
      await pb.addInitScript(() => { window.__probarBrave = 1; }); await pb.goto(url('descargar/index.html') + '?app=' + app);
      ok(await pb.isVisible('#dBrave') && (await pb.getAttribute('#dChrome', 'href')) === 'intent://github.com/cristobalncnc123-cmyk/EL_timonel/releases/download/' + W[k] + '#Intent;scheme=https;package=com.android.chrome;end'
         && /package=com\.android\.chrome;end$/.test(await pb.getAttribute('#dChrome', 'href')), 'descargar (' + app + '): en Brave ofrece bajar el APK directo con Chrome');
      await sinDesborde(pb, 'descargar en Brave (' + app + ')');
      if (app === 'guias') await foto(pb, 'descargar-brave');
      await pb.close();
    }
    const txt = await pag.evaluate(() => document.documentElement.outerHTML);
    ok(!/gallardo|@gmail\.com|supabase\.co/i.test(txt) && /Mis archivos/.test(txt) && fs.existsSync(path.join(RAIZ, 'ayuda', 'index.html')), 'descargar: explica cómo instalar, sin datos internos');
    for (const [f, app] of [['pos/index.html', 'caja'], ['guias/index.html', 'guias']])
      ok(fs.readFileSync(path.join(RAIZ, f), 'utf8').includes("https://cristobalncnc123-cmyk.github.io/EL_timonel/descargar/?app=" + app + "'"), f + ': el aviso de versión abre la página de descarga');
    await pag.close();
  }

  await nav.close();
  console.log('\n' + bien + ' bien, ' + mal + ' mal');
  process.exit(mal ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
