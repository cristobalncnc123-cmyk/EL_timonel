// Fotos de Guías con los datos de "Almacén Demo"
function servidorDemo() {
  const S = nuevoServidor();
  S.negocio = { id: 'n1', nombre: 'Almacén Demo', rut: '76.543.210-K', zona: 'America/Santiago', direccion: 'Av. Los Aromos 1234, Temuco', telefono: '+56 9 3297 3931' };
  S.config = { negocio_id: 'n1', nombre: 'Almacén Demo', rut: '76.543.210-K', giro: 'Venta al por mayor de alimentos y bebidas', direccion: 'Av. Los Aromos 1234, Temuco',
               telefono: '+56 9 3297 3931', correo: 'eltimonel.app@gmail.com', catalogo: 'https://cristobalncnc123-cmyk.github.io/EL_timonel/presentacion/' };
  S.usuarios = [
    { id: 'adm1', nom: 'Carolina', rol: 'admin', h: sha('adm1:1234'), del: false },
    { id: 'ven1', nom: 'Pedro', rol: 'empleado', h: sha('ven1:5555'), del: false },
    { id: '__rec', nom: '', rol: 'rec', h: sha('x'), del: false }];
  const P = [['Bebida Cola 1,5 L', 1290, 6], ['Bebida Naranja 1,5 L', 1190, 6], ['Agua Mineral 1,6 L', 690, 6], ['Jugo Naranja 1 L', 890, 12], ['Leche Entera 1 L', 890, 12],
             ['Arroz Grado 1 1 kg', 1150, 10], ['Fideos Spaghetti 400 g', 590, 20], ['Aceite Maravilla 1 L', 2290, 12], ['Azúcar 1 kg', 990, 10], ['Galletas de Agua', 690, 24],
             ['Papas Fritas 180 g', 1490, 12], ['Detergente 1 L', 2590, 12]];
  S.productos = P.map((p, i) => ({ id: 'p' + i, cod: '7800' + (100 + i), nom: p[0], stock: 40 + (i * 37) % 200, min: 12, uni: 'unidad', del: false }));
  S.precios = [].concat(...P.map((p, i) => [
    { lista: 'mayorista', cod: String(101 + i), nom: p[0] + ' x' + p[2], pre: p[1] * p[2], pu: p[1], pack: p[2], pid: 'p' + i, del: false },
    i % 3 === 0 ? { lista: 'oferta', cod: String(101 + i), nom: p[0] + ' x' + p[2] + ' oferta', pre: Math.round(p[1] * p[2] * 0.92 / 10) * 10, pu: null, pack: p[2], pid: 'p' + i, del: false } : null,
    i < 5 ? { lista: 'consignacion', cod: 'C' + (i + 1), nom: p[0] + ' consignación x' + p[2], pre: Math.round(p[1] * p[2] * 1.05 / 10) * 10, pu: null, pack: p[2], pid: 'p' + i, del: false } : null
  ].filter(Boolean)));
  S.precios.push({ lista: 'retorno', cod: 'R1', nom: 'Envase retornable', pre: -300, pu: null, pack: 1, pid: null, del: false });
  S.clientes = [['Minimarket Los Robles', '12.345.678-5', 'Los Robles 455, Temuco', 'Crédito 30 días'], ['Almacén La Esquina', '9.876.543-3', 'Pedro de Valdivia 120, Padre Las Casas', 'Efectivo'],
                ['Botillería El Puerto', '15.111.222-K', 'Av. Alemania 980, Temuco', 'Transferencia'], ['Kiosko San Martín', '', 'San Martín 77, Temuco', 'Efectivo'],
                ['Supermercado Del Valle', '77.222.333-1', 'Camino a Labranza km 3', 'Crédito 30 días'], ['Restorán Las Vegas', '10.333.444-8', 'Bulnes 410, Temuco', 'Transferencia']]
    .map((c, i) => ({ id: 'c' + i, cod: i + 1, rut: c[1], nom: c[0], dir: c[2], tel: '9' + (31000000 + i * 1234567), pago: c[3], del: false }));
  return S;
}
async function entrar(browser, op) {
  const S = servidorDemo(); const ctx = await browser.newContext(op); const page = await ctx.newPage();
  page.on('pageerror', e => console.log('error en la página: ' + e.message));
  await conectar(page, S); await page.goto(URL_APP); await ingresar(page); await pin(page, 'Carolina', '1234');
  await page.evaluate(() => { localStorage.setItem('guias.pasos.v1', JSON.stringify({ oculto: 1 })); });
  return { S, ctx, page };
}
async function hacerGuia(page, cli, doc, items, guardar) {
  await page.evaluate(() => irA('nueva'));
  await page.click('#nDoc button[data-v="' + doc + '"]');
  await page.click('#nElegir'); await page.fill('#ecQ', cli); await page.click('#ecLista button[data-i]');
  await page.click('#nListas button[data-v="mayorista"]');
  for (const [c, n] of items) await agregar(page, c, n);
  if (!guardar) return;
  await page.click('#nGuardar'); await page.waitForSelector('#gPdf');
}
(async () => {
  const browser = await chromium.launch();
  try {
    let { ctx, page } = await entrar(browser, PC);
    const G = [['Robles', 'Factura', [['101', 4], ['105', 3], ['106', 2], ['108', 2], ['110', 1]]], ['Esquina', 'Boleta', [['101', 2], ['103', 1], ['107', 2]]],
               ['Puerto', 'Factura', [['101', 6], ['102', 4], ['103', 3]]], ['Valle', 'Factura', [['104', 5], ['105', 5], ['109', 4], ['112', 2]]]];
    for (const g of G) { await hacerGuia(page, g[0], g[1], g[2], true); await page.evaluate(() => cerrarVentana()); }
    // La guía en PDF (primera hoja tal cual se imprime)
    await hacerGuia(page, 'Robles', 'Factura', [['101', 5], ['102', 3], ['104', 2], ['105', 4], ['106', 3], ['108', 2], ['110', 2], ['111', 1]], false);
    await sacar(page, 'guias-pc-nueva');
    await page.click('#nGuardar'); await page.waitForSelector('.hojas img');
    // la hoja tal cual (sin el espacio en blanco de abajo), en JPEG
    const src = await page.evaluate(() => { const im = document.querySelector('.hojas img'), c = document.createElement('canvas');
      c.width = im.naturalWidth; c.height = Math.round(im.naturalHeight * 0.8); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(im, 0, 0); return c.toDataURL('image/jpeg', 0.88); });
    fs.writeFileSync(path.join(SALIDA, 'guias-pdf.jpg'), Buffer.from(src.split(',')[1], 'base64')); console.log('foto guias-pdf');
    await page.evaluate(() => cerrarVentana());
    await page.evaluate(() => irA('historial')); await page.waitForSelector('#hLista button[data-id]'); await sacar(page, 'guias-pc-historial');
    await ctx.close();
    ({ ctx, page } = await entrar(browser, CEL));
    await page.evaluate(() => irA('inicio')); await sacar(page, 'guias-cel-inicio');
    await hacerGuia(page, 'Robles', 'Factura', [['101', 4], ['105', 3], ['106', 2]], false);
    await page.evaluate(() => window.scrollTo(0, 0)); await sacar(page, 'guias-cel-nueva');
    await ctx.close();
  } catch (e) { console.log('ERROR ' + (e.stack || e)); process.exitCode = 1; }
  await browser.close();
})();
