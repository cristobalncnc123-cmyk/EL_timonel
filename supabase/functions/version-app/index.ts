// @ts-nocheck  (la lógica está en manejar.js, en JavaScript simple, para probarla con Node)
// El Timonel · Edge Function "version-app": GitHub Actions avisa la compilación nueva del Inventario.
import { manejar } from './manejar.js';

Deno.serve((req) => manejar(req, Deno.env.toObject()).catch((e) => new Response(JSON.stringify({ error: 'Error interno: ' + (e && e.message) }), { status: 500 })));
