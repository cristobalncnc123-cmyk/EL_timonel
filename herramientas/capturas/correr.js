// Fotos para la página de presentación (presentacion/img/), con datos de ejemplo de "Almacén Demo".
// Usa el Supabase simulado de las pruebas: toma tests/<app>/probar.js sin su lista de pruebas y le agrega herramientas/capturas/<app>.js.
// Uso: node herramientas/capturas/correr.js caja|guias      (Inventario: node herramientas/capturas/correr.js inventario /ruta/al/repo/inventario)
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const app = process.argv[2], raiz = path.resolve(__dirname, '..', '..');
const prueba = { caja: path.join(raiz, 'tests', 'pos', 'probar.js'), guias: path.join(raiz, 'tests', 'guias', 'probar.js'),
  inventario: path.join(process.argv[3] || path.join(raiz, '..', 'inventario'), 'tests', 'probar.js') }[app];
if (!prueba) { console.log('Uso: node herramientas/capturas/correr.js caja|guias|inventario [repo inventario]'); process.exit(1); }
let s = fs.readFileSync(prueba, 'utf8');
s = s.slice(0, s.lastIndexOf('\n(async () => {'));
s = s.replace(/__dirname/g, JSON.stringify(path.dirname(prueba)));
s += '\nconst SALIDA = ' + JSON.stringify(path.join(raiz, 'presentacion', 'img')) + ';\n' + fs.readFileSync(path.join(__dirname, 'comun.js'), 'utf8') +
     '\n' + fs.readFileSync(path.join(__dirname, app + '.js'), 'utf8');
const tmp = path.join(os.tmpdir(), 'capturas-' + app + '.js'); fs.writeFileSync(tmp, s);
execFileSync(process.execPath, [tmp], { stdio: 'inherit', cwd: path.dirname(prueba) });
