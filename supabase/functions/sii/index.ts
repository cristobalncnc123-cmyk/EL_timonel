// @ts-nocheck  (la lógica está en manejar.js, en JavaScript simple, para probarla con Node)
// El Timonel · Edge Function "sii": boleta electrónica (certificado, folios, emitir, enviar y consultar).
import forge from 'npm:node-forge@1.3.1';
import { manejar } from './manejar.js';

Deno.serve((req) => manejar(req, Deno.env.toObject(), fetch, forge));
