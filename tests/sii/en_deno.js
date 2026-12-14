// Arma la misma boleta en Deno (el motor de las funciones de Supabase) para comparar con Node.
// Uso: deno run --allow-read en_deno.js <carpeta con legacy.pfx, caf39.xml y venta.json>
import forge from 'npm:node-forge@1.3.1';
import { leerPfx } from '../../supabase/functions/_shared/sii/pfx.js';
import { leerCAF, armarBoleta } from '../../supabase/functions/_shared/sii/boleta.js';

const dir = Deno.args[0];
const pfx = await leerPfx(await Deno.readFile(dir + '/legacy.pfx'), 'clave ñ1', forge);
const caf = leerCAF(await Deno.readTextFile(dir + '/caf39.xml'));
const venta = JSON.parse(await Deno.readTextFile(dir + '/venta.json'));
const b = await armarBoleta(venta, caf, pfx.cred);
console.log(b.xml);
