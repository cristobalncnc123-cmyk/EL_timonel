// Ayudantes comunes de las fotos de la presentación
fs.mkdirSync(SALIDA, { recursive: true });
const sacar = async (page, nombre, op) => {
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}#toast,.toast{display:none!important}' });
  await new Promise(r => setTimeout(r, 250));
  await page.screenshot(Object.assign({ path: path.join(SALIDA, nombre + '.jpg'), type: 'jpeg', quality: 86 }, op || {}));
  console.log('foto ' + nombre);
};
const PC = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.25 };
const CEL = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
