// Fotos de la Caja con los datos de "Almacén Demo"
const PRODS = [
  ['Bebida Cola 1,5 L', 'Bebidas', 1990], ['Agua Mineral 1,6 L', 'Bebidas', 1100], ['Jugo Naranja 1 L', 'Bebidas', 1290], ['Bebida Limón 3 L', 'Bebidas', 2790],
  ['Leche Entera 1 L', 'Lácteos', 1150], ['Yogur Frutilla', 'Lácteos', 450], ['Queso Gauda', 'Lácteos', 9800, 'kilo'], ['Mantequilla 250 g', 'Lácteos', 2490],
  ['Arroz Grado 1 1 kg', 'Abarrotes', 1590], ['Fideos Spaghetti 400 g', 'Abarrotes', 890], ['Aceite Maravilla 1 L', 'Abarrotes', 2990], ['Azúcar 1 kg', 'Abarrotes', 1290],
  ['Café Instantáneo 170 g', 'Abarrotes', 5490], ['Té 100 bolsitas', 'Abarrotes', 2790], ['Papas Fritas 180 g', 'Snacks', 1990], ['Galletas de Agua', 'Snacks', 990],
  ['Chocolate 100 g', 'Snacks', 1350], ['Maní Salado 200 g', 'Snacks', 1490], ['Detergente 1 L', 'Limpieza', 3490], ['Papel Higiénico 4 rollos', 'Limpieza', 2590],
  ['Lavaloza 500 ml', 'Limpieza', 1690], ['Cloro 1 L', 'Limpieza', 990]
];
function servidorDemo() {
  const S = nuevoServidor();
  S.negocio = { id: 'n1', nombre: 'Almacén Demo', rut: '76.543.210-K', dir: 'Av. Los Aromos 1234, Temuco', pie: '¡Gracias por su compra!', zona: 'America/Santiago' };
  S.productos = PRODS.map((p, i) => ({ id: 'd' + i, cod: '78' + String(10000000000 + i * 7919).slice(-11), nom: p[0], fam: p[1], marca: '', uni: p[3] || 'unidad', pre: p[2],
    stock: i % 7 === 3 ? 2 : 8 + (i * 5) % 30, min: 3, del: false, srv: 1000 + i }));
  S.usuarios = [
    { id: 'adm1', nom: 'Carolina', rol: 'admin', h: sha('adm1:1234'), del: false },
    { id: 'emp1', nom: 'Pedro', rol: 'empleado', h: sha('emp1:5555'), del: false },
    { id: 'emp2', nom: 'Javiera', rol: 'empleado', h: sha('emp2:2222'), del: false },
    { id: '__rec', nom: '', rol: 'rec', h: sha('x'), del: false }];
  S.botones = [['Pan', 2400, 'kilo', '#d97706'], ['Hallulla', 2600, 'kilo', '#b45309'], ['Bolsa', 50, 'unidad', '#0f766e'], ['Hielo', 1500, 'unidad', '#2563eb']]
    .map((b, i) => ({ id: 'b' + i, nom: b[0], pre: b[1], uni: b[2], pid: null, color: b[3], orden: i, del: false }));
  S.masVendidos = ['d0', 'd4', 'd8', 'd14', 'd9'];
  const venta = (id, medio, total, hace, us) => ({ id, p: { medio, items: [], us_nom: us }, res: { total, t: new Date(Date.now() - hace * 60e3).toISOString() }, estado: 'ok' });
  [['efectivo', 12480, 300, 'Pedro'], ['debito', 8970, 280, 'Pedro'], ['efectivo', 3290, 250, 'Javiera'], ['credito', 21450, 220, 'Carolina'], ['efectivo', 5680, 190, 'Pedro'],
   ['transferencia', 15900, 160, 'Javiera'], ['efectivo', 2980, 130, 'Pedro'], ['debito', 7350, 100, 'Javiera'], ['efectivo', 9860, 60, 'Pedro'], ['debito', 4590, 30, 'Carolina']]
    .forEach((v, i) => S.ventas.push(venta('v' + i, v[0], v[1], v[2], v[3])));
  return S;
}
async function entrar(browser, op, antes) {
  const S = servidorDemo();
  const ctx = await browser.newContext(op); const page = await ctx.newPage();
  page.on('pageerror', e => console.log('error en la página: ' + e.message));
  await conectar(page, S);
  if (antes) await page.addInitScript(antes);
  await page.route(SB + '/rest/v1/rpc/pos_informe', route => {
    const p = JSON.parse(route.request().postData() || '{}').p || {};
    const d0 = new Date(p.desde + 'T12:00:00'), d1 = new Date(p.hasta + 'T12:00:00'), dias = Math.round((d1 - d0) / 864e5) + 1, pd = [];
    for (let i = 0; i < dias; i++) { const d = new Date(d0); d.setDate(d.getDate() + i); const dom = d.getDay() === 0, sab = d.getDay() === 6;
      const v = Math.round((dom ? 14 : sab ? 31 : 22) + 6 * Math.sin(i * 1.7)); pd.push({ d: d.toISOString().slice(0, 10), ventas: v, total: v * (5200 + (i * 383) % 1900) }); }
    const total = pd.reduce((a, x) => a + x.total, 0), ventas = pd.reduce((a, x) => a + x.ventas, 0);
    const hora = [0, 0, 0, 0, 0, 0, 0, 0, 4, 9, 12, 14, 19, 22, 13, 10, 11, 15, 24, 27, 18, 9, 0, 0], sh = hora.reduce((a, x) => a + x, 0);
    const pesos = [0.11, 0.09, 0.085, 0.07, 0.06, 0.055, 0.05, 0.045, 0.04, 0.035, 0.03, 0.028];
    const prods = pesos.map((w, i) => { const pr = S.productos[[0, 4, 8, 14, 9, 10, 1, 16, 5, 19, 12, 2][i]]; return { pid: pr.id, nom: pr.nom, cod: pr.cod, total: Math.round(total * w), unidades: Math.round(total * w / pr.pre), ventas: Math.round(ventas * w * 3) }; });
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      desde: p.desde, hasta: p.hasta, dias, caja: null,
      totales: { ventas, total, unidades: Math.round(total / 1650), descuento: 12400, exento: 0, anuladas: 3, anulado_total: 8970 },
      anterior: { desde: p.desde, hasta: p.hasta, ventas: Math.round(ventas * 0.9), total: Math.round(total / 1.12) },
      por_dia: pd, por_hora: hora.map((x, h) => ({ h, ventas: Math.round(ventas * x / sh), total: Math.round(total * x / sh) })),
      por_medio: [{ medio: 'efectivo', ventas: Math.round(ventas * .46), total: Math.round(total * .42) }, { medio: 'debito', ventas: Math.round(ventas * .34), total: Math.round(total * .36) },
        { medio: 'credito', ventas: Math.round(ventas * .1), total: Math.round(total * .13) }, { medio: 'transferencia', ventas: Math.round(ventas * .1), total: total - Math.round(total * .42) - Math.round(total * .36) - Math.round(total * .13) }],
      por_vendedor: [{ us: 'emp1', nom: 'Pedro', ventas: Math.round(ventas * .48), total: Math.round(total * .47), descuento: 0 }, { us: 'emp2', nom: 'Javiera', ventas: Math.round(ventas * .37), total: Math.round(total * .38), descuento: 0 },
        { us: 'adm1', nom: 'Carolina', ventas: Math.round(ventas * .15), total: total - Math.round(total * .47) - Math.round(total * .38), descuento: 12400 }],
      por_caja: [], productos: prods, productos_n: 32,
      por_familia: [['Abarrotes', .34], ['Bebidas', .24], ['Lácteos', .18], ['Snacks', .14], ['Limpieza', .1]].map(f => ({ fam: f[0], total: Math.round(total * f[1]), unidades: Math.round(total * f[1] / 1500) }))
    }) });
  });
  await page.goto(URL_APP); await ingresar(page); await pin(page, 'Carolina', '1234');
  return { S, ctx, page };
}
async function carro(page) {
  for (const [q, n] of [['bebida cola', 2], ['leche', 3], ['arroz', 1], ['papas', 1], ['queso', 0]]) {
    await page.fill('#q', q);
    if (n) for (let i = 0; i < n; i++) await page.click('#zProductos .prod');
    else { await page.click('#zProductos .prod'); if (await page.$('#aModo')) await page.click('#aModo [data-md="kg"]'); await page.fill('#aCant', '0,35'); await page.press('#aCant', 'Enter'); }
  }
  await page.fill('#q', '');
}
(async () => {
  const browser = await chromium.launch();
  try {
    // 1. Venta en el PC
    let { ctx, page } = await entrar(browser, PC);
    await page.evaluate(() => pantalla('pVenta'));
    await carro(page); await sacar(page, 'caja-pc-venta');
    await page.click('#bCobrar'); await page.fill('#cRec', '20000');
    await page.click('#cOk'); await page.waitForSelector('#tNueva'); await sacar(page, 'caja-pc-comprobante');
    await page.click('#tNueva');
    // 2. Informe de ventas (últimos 30 días)
    await page.evaluate(() => abrirInforme()); await page.waitForSelector('.inf-kpi');
    const b30 = page.locator('[data-per="30"], [data-p="30"]').first(); if (await b30.count()) { await b30.click(); }
    await page.waitForTimeout(600); await sacar(page, 'caja-pc-informe');
    await ctx.close();
    // 3. Celular: Inicio, venta, cobro y cierre
    ({ ctx, page } = await entrar(browser, CEL));
    await page.evaluate(() => { localStorage.setItem('pos.guia.v1', JSON.stringify({ oculto: 1 })); pantalla('pInicio'); pintarInicio(); });
    await sacar(page, 'caja-cel-inicio');
    await page.evaluate(() => pantalla('pVenta')); await carro(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('#mVer').catch(() => {}); await page.waitForTimeout(300); await sacar(page, 'caja-cel-venta');
    await page.click('#bCobrar'); await page.fill('#cRec', '20000'); await sacar(page, 'caja-cel-cobro');
    await page.click('#cOk'); await page.waitForSelector('#tNueva'); await page.click('#tNueva');
    await page.click('#hMenu'); await page.click('#mCierre'); await page.waitForSelector('#kFondo');
    await page.fill('#kFondo', '30.000');
    const dev = await page.evaluate(() => { const m = document.getElementById('kCuadre').textContent.match(/debería haber \$([\d.]+)/); return m ? Number(m[1].replace(/\./g, '')) : 0; });
    await page.fill('#kCont', String(dev)); await page.fill('#kDeja', '30000'); await page.evaluate(() => document.getElementById('kCuadre').scrollIntoView({ block: 'center' }));
    await sacar(page, 'caja-cel-cierre');
    await ctx.close();
    // 4. Capi (pedido del usuario, 2026-12-26: "agregar a Capi en la presentación")
    const capiPreg = async (pg, q) => { await pg.fill('#capiQ', q); await pg.press('#capiQ', 'Enter'); await pg.waitForSelector('#capiResp .capi-r');
      await pg.waitForFunction(() => !document.querySelector('#capiResp .capi-pens'), null, { timeout: 8000 }).catch(() => {}); await pg.evaluate(() => { document.activeElement.blur(); document.getElementById('capiPanel').scrollTop = 0; }); };
    ({ ctx, page } = await entrar(browser, PC, () => { localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })); localStorage.setItem('pos.guia.v1', JSON.stringify({ oculto: 1 })); }));
    await page.evaluate(() => { pantalla('pInicio'); pintarInicio(); });
    await page.click('#capiBot'); await page.waitForSelector('#capiQ'); await capiPreg(page, '¿Cuánto vendí hoy?');
    await page.evaluate(() => document.getElementById('capiResp').scrollIntoView({ block: 'start' }));
    await sacar(page, 'capi-pc-datos');
    await ctx.close();
    ({ ctx, page } = await entrar(browser, CEL, () => { localStorage.setItem('pos.capi.v1', JSON.stringify({ hola: 1 })); localStorage.setItem('pos.guia.v1', JSON.stringify({ oculto: 1 })); }));
    await page.evaluate(() => { pantalla('pInicio'); pintarInicio(); });
    await page.click('#capiBot'); await page.waitForSelector('#capiQ'); await capiPreg(page, 'para ke sirben los botones rapidos');
    await page.evaluate(() => document.getElementById('capiResp').scrollIntoView({ block: 'start' }));
    await sacar(page, 'capi-cel-explica');
    await page.evaluate(() => capiCerrar());
    await page.evaluate(() => { window.__capiSinAvisos = 0; capiGuardar({ consD: '', cons: [] }); capiAvisoAlEntrar(''); capiAvisoMostrar([{ k: 'consejo', tx: CAPI_CONSEJOS[1].tx, consejo: CAPI_CONSEJOS[1] }]); });
    await sacar(page, 'capi-cel-consejo');
    await ctx.close();
  } catch (e) { console.log('ERROR ' + (e.stack || e)); process.exitCode = 1; }
  await browser.close();
})();
