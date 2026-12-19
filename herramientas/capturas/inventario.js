// Fotos del Inventario con los datos de "Almacén Demo" (se corre con el repositorio privado del Inventario)
const PRODS = [
  ['Bebida Cola 1,5 L', 'Bebidas', 1990, 1250, 8], ['Agua Mineral 1,6 L', 'Bebidas', 1100, 620, 24], ['Jugo Naranja 1 L', 'Bebidas', 1290, 780, 2], ['Bebida Limón 3 L', 'Bebidas', 2790, 1800, 14],
  ['Leche Entera 1 L', 'Lácteos', 1150, 820, 28], ['Yogur Frutilla', 'Lácteos', 450, 260, 3], ['Mantequilla 250 g', 'Lácteos', 2490, 1700, 9],
  ['Arroz Grado 1 1 kg', 'Abarrotes', 1590, 1050, 18], ['Fideos Spaghetti 400 g', 'Abarrotes', 890, 520, 23], ['Aceite Maravilla 1 L', 'Abarrotes', 2990, 2150, 2], ['Azúcar 1 kg', 'Abarrotes', 1290, 900, 33],
  ['Café Instantáneo 170 g', 'Abarrotes', 5490, 3900, 7], ['Papas Fritas 180 g', 'Snacks', 1990, 1200, 18], ['Galletas de Agua', 'Snacks', 990, 600, 4], ['Chocolate 100 g', 'Snacks', 1350, 800, 26],
  ['Detergente 1 L', 'Limpieza', 3490, 2400, 11], ['Papel Higiénico 4 rollos', 'Limpieza', 2590, 1750, 15], ['Cloro 1 L', 'Limpieza', 990, 580, 1]
];
async function abrirFoto(browser, S) {
  const ctx = await browser.newContext({ viewport: { width: 400, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('error en la página: ' + e.message));
  page.on('dialog', d => d.accept());
  await conectar(page, S);
  const previo = telefonoConectado(); const sb = JSON.parse(previo['inventario.sb.v1']); sb.negNom = 'Almacén Demo'; previo['inventario.sb.v1'] = JSON.stringify(sb);
  previo['inventario.v1'] = '[]'; previo['inventario.users.v1'] = JSON.stringify([{ id: 'adm1', nom: 'Carolina', rol: 'admin', h: sha('adm1:1234'), u: 1000, sbv: 1000 }]);
  previo['inventario.pasos.v1'] = JSON.stringify({ oculto: 1 });
  await page.addInitScript(p => { if (!sessionStorage.getItem('ya')) { sessionStorage.setItem('ya', '1'); localStorage.clear(); for (const k in p) localStorage.setItem(k, p[k]); } }, previo);
  await page.goto(URL_APP); await espera(1700);
  return { ctx, page };
}
(async () => {
  const browser = await chromium.launch();
  try {
    const S = nuevoServidor();
    S.negocios.n1.nombre = 'Almacén Demo';
    S.productos = S.productos.filter(p => p.negocio_id !== 'n1'); S.familias = S.familias.filter(f => f.negocio_id !== 'n1');
    S.usuarios.find(u => u.id === 'adm1').nom = 'Carolina';
    PRODS.forEach((p, i) => S.fila('productos', { negocio_id: 'n1', id: 'p' + (i + 1), cod: '78' + String(10000000000 + i * 7919).slice(-11), nom: p[0], fam: p[1], pre: p[2], costo: p[3], stock: p[4], min: 5,
      prov: i % 2 ? 'Distribuidora Sur' : 'Comercial Norte', u: 1000, del: false, foto: '' }));
    ['Abarrotes', 'Bebidas', 'Lácteos', 'Limpieza', 'Snacks'].forEach(f => S.fila('familias', { negocio_id: 'n1', nombre: f, u: 1000, del: false }));
    const ahora = Date.now(), H = 3600e3;
    [['p1', 'entrada', 24, 'compra', 'Carolina', 50], ['p8', 'entrada', 30, 'compra', 'Carolina', 49], ['p1', 'salida', 2, 'venta', 'Caja', 30], ['p5', 'salida', 3, 'venta', 'Caja', 26],
     ['p6', 'merma', 2, 'vencido', 'Pedro', 20], ['p13', 'salida', 1, 'venta', 'Caja', 6], ['p2', 'entrada', 12, 'compra', 'Pedro', 4], ['p5', 'salida', 1, 'venta', 'Caja', 2], ['p14', 'merma', 1, 'dañado', 'Javiera', 1]]
      .forEach((m, i) => { const p = S.productos.find(x => x.negocio_id === 'n1' && x.id === m[0]);
        S.fila('movimientos', { negocio_id: 'n1', id: 'm' + i, t: ahora - m[5] * H, pid: p.id, nom: p.nom, cod: p.cod, pre: p.pre, tipo: m[1], cant: m[2], mot: m[3], nota: '', us: m[4] }); });
    const { ctx, page } = await abrirFoto(browser, S);
    await page.route(SB + '/rest/v1/rpc/inv_informe', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ahora, dias: 30,
      productos: S.productos.filter(p => p.negocio_id === 'n1').map((p, i) => ({ pid: p.id, pri: ahora - 120 * 864e5, ult: i === 16 ? ahora - 60 * 864e5 : ahora - (i % 4) * 864e5, vendido: i === 16 ? 0 : 6 + (i * 13) % 40 })) }) }));
    await pinCristobal(page); await sincronizar(page);
    await page.click('#nvHome').catch(() => {}); await espera(300);
    await sacar(page, 'inv-cel-inicio');
    await page.evaluate(() => goList('Bebidas')); await espera(300); await sacar(page, 'inv-cel-lista');
    await page.evaluate(() => goMov()); await espera(300); await sacar(page, 'inv-cel-movimientos');
    await page.evaluate(() => { goHome(); openInf(); }); await page.waitForSelector('#ovInf.on'); await espera(800); await sacar(page, 'inv-cel-informe');
    await ctx.close();
  } catch (e) { console.log('ERROR ' + (e.stack || e)); process.exitCode = 1; }
  await browser.close();
})();
