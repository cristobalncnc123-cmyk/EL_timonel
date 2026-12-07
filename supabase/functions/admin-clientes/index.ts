// @ts-nocheck  (JavaScript simple: también se prueba con Node)
// El Timonel · Edge Function "admin-clientes"
// La usa SOLO el panel de administración (admin/index.html).
//
//   POST { accion: "crear", nombre, correo, clave, modulos: ["pos", ...], vence: "2027-12-31" | null }
//        → crea la cuenta del cliente (correo + contraseña, ya confirmada) y su negocio con las apps.
//   POST { accion: "clave", user_id, clave }
//        → cambia la contraseña de una cuenta de cliente.
//
// Quién puede: quien mande una sesión de una cuenta que esté en plataforma_admins
// (se revisa con es_operador() usando ESA sesión). La clave secreta de Supabase
// solo se usa aquí, en el servidor, para crear cuentas y cambiar contraseñas:
// nunca llega al navegador. Está escrita en JavaScript simple para poder probarla con Node.

const MODULOS = ['inventario', 'pos', 'guias'];
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function responder(status, datos) {
  return new Response(JSON.stringify(datos), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function claves(env) {
  let publica = '', secreta = '';
  try { publica = JSON.parse(env.SUPABASE_PUBLISHABLE_KEYS || '{}').default || ''; } catch (_) { /* nada */ }
  try { secreta = JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default || ''; } catch (_) { /* nada */ }
  publica = publica || env.SUPABASE_ANON_KEY || '';
  secreta = secreta || env.SUPABASE_SERVICE_ROLE_KEY || '';
  // Las claves nuevas (sb_...) van solo en "apikey"; las antiguas (JWT) también en Authorization.
  const cab = (k) => (k.startsWith('sb_') ? { apikey: k } : { apikey: k, Authorization: 'Bearer ' + k });
  return { publica, secreta, cabSecreta: cab(secreta) };
}

async function leer(r) {
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch (_) { return t; }
}

function mensajeAuth(d) {
  const c = (d && (d.error_code || d.code)) || '';
  const m = (d && (d.msg || d.message || d.error_description || d.error)) || '';
  if (c === 'email_exists' || /already been registered|already exists/i.test(m)) return 'existe';
  if (c === 'weak_password' || /password/i.test(m)) return 'La contraseña es muy débil: usa al menos 8 caracteres, con letras y números.';
  if (c === 'email_address_invalid' || /email/i.test(m)) return 'El correo no es válido.';
  return 'Supabase no aceptó la cuenta' + (m ? ': ' + m : '.');
}

export async function manejar(req, env, f = fetch) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return responder(405, { error: 'Usa POST.' });

  const URLB = (env.SUPABASE_URL || '').replace(/\/$/, '');
  const { publica, secreta, cabSecreta } = claves(env);
  if (!URLB || !publica || !secreta) return responder(500, { error: 'La función no tiene la configuración de Supabase.' });

  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token || token === publica) return responder(401, { error: 'Inicia sesión en el panel.' });

  // Llama a una función SQL con la sesión del operador (respeta los permisos de la base).
  const rpc = async (nombre, cuerpo) => {
    const r = await f(URLB + '/rest/v1/rpc/' + nombre, {
      method: 'POST',
      headers: { apikey: publica, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo || {}),
    });
    return { ok: r.ok, status: r.status, datos: await leer(r) };
  };

  const op = await rpc('es_operador');
  if (op.status === 401) return responder(401, { error: 'La sesión venció. Vuelve a entrar.' });
  if (!op.ok || op.datos !== true) return responder(403, { error: 'Esta cuenta no es administradora de El Timonel.' });

  let b;
  try { b = await req.json(); } catch (_) { return responder(400, { error: 'Datos inválidos.' }); }
  b = b || {};
  const clave = String(b.clave || '');
  const claveMala = clave.length < 8 ? 'La contraseña debe tener al menos 8 caracteres.' : '';

  if (b.accion === 'crear') {
    const nombre = String(b.nombre || '').trim();
    const correo = String(b.correo || '').trim().toLowerCase();
    const modulos = Array.isArray(b.modulos) ? [...new Set(b.modulos.map(String))] : [];
    const vence = b.vence ? String(b.vence) : null;
    if (!nombre) return responder(400, { error: 'Falta el nombre del negocio.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return responder(400, { error: 'El correo no es válido.' });
    if (claveMala) return responder(400, { error: claveMala });
    if (!modulos.length || modulos.some((m) => !MODULOS.includes(m))) return responder(400, { error: 'Elige al menos una app.' });
    if (vence && !/^\d{4}-\d{2}-\d{2}$/.test(vence)) return responder(400, { error: 'La fecha de vencimiento no es válida.' });

    // 1) La cuenta (correo + contraseña), ya confirmada: el cliente entra de inmediato.
    const r = await f(URLB + '/auth/v1/admin/users', {
      method: 'POST',
      headers: { ...cabSecreta, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: correo, password: clave, email_confirm: true, user_metadata: { negocio: nombre } }),
    });
    const u = await leer(r);
    let nueva = null;
    if (r.ok) {
      nueva = (u && (u.id || (u.user && u.user.id))) || null;
    } else {
      const m = mensajeAuth(u);
      if (m !== 'existe') return responder(400, { error: m });
      // La cuenta ya existía (p. ej. creada a mano): se usa tal cual, SIN cambiar su contraseña.
    }

    // 2) El negocio y sus apps, con la sesión del operador.
    const alta = await rpc('op_alta', { p_nombre: nombre, p_correo: correo, p_modulos: modulos, p_vence: vence });
    if (!alta.ok) {
      if (nueva) {  // deshacer: no dejar una cuenta suelta
        await f(URLB + '/auth/v1/admin/users/' + encodeURIComponent(nueva), { method: 'DELETE', headers: cabSecreta }).catch(() => {});
      }
      return responder(400, { error: (alta.datos && alta.datos.message) || 'No se pudo crear el negocio.' });
    }
    return responder(200, { ok: true, negocio_id: alta.datos, cuenta_nueva: !!nueva, correo });
  }

  if (b.accion === 'clave') {
    const id = String(b.user_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return responder(400, { error: 'Falta la cuenta.' });
    if (claveMala) return responder(400, { error: claveMala });
    const c = await rpc('op_cuenta_cliente', { p_user: id });
    if (!c.ok || c.datos !== true) return responder(403, { error: 'Solo se puede cambiar la contraseña de cuentas de clientes.' });
    const r = await f(URLB + '/auth/v1/admin/users/' + encodeURIComponent(id), {
      method: 'PUT',
      headers: { ...cabSecreta, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: clave }),
    });
    if (!r.ok) {
      const m = mensajeAuth(await leer(r));
      return responder(400, { error: m === 'existe' ? 'No se pudo cambiar la contraseña.' : m });
    }
    return responder(200, { ok: true });
  }

  return responder(400, { error: 'Acción desconocida.' });
}

if (typeof Deno !== 'undefined') {
  Deno.serve((req) => manejar(req, Deno.env.toObject()).catch((e) => responder(500, { error: 'Error interno: ' + (e && e.message) })));
}
