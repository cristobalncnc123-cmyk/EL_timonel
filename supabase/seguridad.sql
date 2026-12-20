-- =====================================================================
-- El Timonel · seguridad.sql — el PIN se comprueba en el servidor
--
-- Se aplica DESPUÉS de nucleo.sql y ANTES de pos.sql / guias.sql (sus funciones usan
-- pase_exigir). Se puede repetir sin daño.
--
-- Idea:
--  · usuario_entrar(id, pin) comprueba el PIN aquí (con límite de intentos) y entrega un
--    "pase": un texto al azar que la app guarda y envía en las acciones. El pase dura 7 días
--    (las ventas hechas sin internet se envían después) y se anula al cambiar el PIN o el
--    rol, al quitar al usuario o con usuario_salir.
--  · usuario_guardar crea / edita / quita usuarios: exige el pase de un administrador
--    (salvo el primer administrador de un negocio nuevo). El PIN se convierte aquí.
--  · usuario_lista entrega los usuarios SIN la huella del PIN (h).
--  · pase_exigir(us, pase, admin) lo usan las funciones de la Caja y Guías.
--
-- Modo transición (seguridad_ajustes.estricto = false): las llamadas SIN pase se siguen
-- aceptando como antes (para las apps aún no actualizadas). Con estricto = true se exige
-- el pase (ver seguridad_estricta.sql, se aplica cuando todos los equipos están al día).
-- =====================================================================

create table if not exists public.seguridad_ajustes (
  id       int primary key default 1 check (id = 1),
  estricto boolean not null default false
);
insert into public.seguridad_ajustes (id) values (1) on conflict (id) do nothing;

create table if not exists public.usuario_pases (
  pase_h     text primary key,                 -- sha256 del pase (el pase mismo no se guarda)
  negocio_id text not null,
  us_id      text not null,
  creado     timestamptz not null default now(),
  expira     timestamptz not null
);
create index if not exists usuario_pases_us on public.usuario_pases (negocio_id, us_id);

create table if not exists public.usuario_intentos (
  negocio_id   text not null,
  us_id        text not null,
  fallos       int not null default 0,
  espera_hasta timestamptz,
  primary key (negocio_id, us_id)
);

alter table public.seguridad_ajustes enable row level security;
alter table public.usuario_pases     enable row level security;
alter table public.usuario_intentos  enable row level security;
revoke all on public.seguridad_ajustes, public.usuario_pases, public.usuario_intentos from anon, authenticated;

-- Huella del PIN: igual que en las apps, sha256("id:pin") en hexadecimal.
create or replace function public.pin_hash(p_us text, p_pin text) returns text
language sql immutable set search_path = '' as $$
  select encode(pg_catalog.sha256(convert_to(coalesce(p_us, '') || ':' || coalesce(p_pin, ''), 'UTF8')), 'hex')
$$;

create or replace function public.pase_h(p_pase text) returns text
language sql immutable set search_path = '' as $$
  select encode(pg_catalog.sha256(convert_to(coalesce(p_pase, ''), 'UTF8')), 'hex')
$$;

-- Nombre comparable (igual que norm() de las apps: minúsculas y sin tildes)
create or replace function public.nom_norm(p text) returns text
language sql immutable set search_path = '' as $$
  select translate(lower(trim(coalesce(p, ''))), 'áéíóúüñàèìòùâêîôûäëïö', 'aeiouunaeiouaeiouaeio')
$$;

-- Límite de intentos (PIN y código de recuperación): tras 5 fallos, 30 s, el doble cada vez, máx. 5 min.
-- Devuelve los segundos de espera (0 si puede intentar).
create or replace function public.intento_espera(p_neg text, p_us text) returns int
language sql stable security definer set search_path = public as $$
  select coalesce((select greatest(ceil(extract(epoch from espera_hasta - now())), 0)::int
                     from usuario_intentos where negocio_id = p_neg and us_id = p_us and espera_hasta > now()), 0)
$$;
create or replace function public.intento_fallo(p_neg text, p_us text) returns int
language plpgsql security definer set search_path = public as $$
declare v_f int; v_seg int := 0;
begin
  insert into usuario_intentos as t (negocio_id, us_id, fallos) values (p_neg, p_us, 1)
  on conflict (negocio_id, us_id) do update set fallos = t.fallos + 1
  returning fallos into v_f;
  if v_f >= 5 then
    v_seg := least(30 * power(2, least(v_f - 5, 10)), 300)::int;
    update usuario_intentos set espera_hasta = now() + make_interval(secs => v_seg)
     where negocio_id = p_neg and us_id = p_us;
  end if;
  return v_seg;
end $$;

-- ---------------------------------------------------------------------
-- Entrar con el PIN → pase
--  Responde { ok: true, pase, expira (ms), usuario: {id, nom, rol} }
--  o        { ok: false, error, espera (s), quedan }
--  (no lanza error al fallar, para que el contador de intentos quede guardado)
-- ---------------------------------------------------------------------
create or replace function public.usuario_entrar(p_us text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg  text := public.mi_negocio();
  v_u    public.usuarios;
  v_seg  int;
  v_f    int;
  v_pase text;
  v_exp  timestamptz := now() + interval '7 days';
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  select * into v_u from usuarios
   where negocio_id = v_neg and id = p_us and not coalesce(del, false) and rol in ('admin', 'empleado');
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Ese usuario ya no existe. Actualiza la lista.');
  end if;
  v_seg := public.intento_espera(v_neg, p_us);
  if v_seg > 0 then
    return jsonb_build_object('ok', false, 'espera', v_seg, 'error', 'Demasiados intentos. Espera ' || v_seg || ' s.');
  end if;
  if coalesce(v_u.h, '') = '' or public.pin_hash(p_us, p_pin) <> v_u.h then
    v_seg := public.intento_fallo(v_neg, p_us);
    if v_seg > 0 then
      return jsonb_build_object('ok', false, 'espera', v_seg, 'error', 'PIN incorrecto. Demasiados intentos: espera ' || v_seg || ' s.');
    end if;
    select fallos into v_f from usuario_intentos where negocio_id = v_neg and us_id = p_us;
    return jsonb_build_object('ok', false, 'quedan', 5 - v_f, 'error', 'PIN incorrecto.');
  end if;
  delete from usuario_intentos where negocio_id = v_neg and us_id = p_us;
  delete from usuario_pases where expira < now();
  v_pase := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into usuario_pases (pase_h, negocio_id, us_id, expira) values (public.pase_h(v_pase), v_neg, p_us, v_exp);
  return jsonb_build_object('ok', true, 'pase', v_pase, 'expira', (extract(epoch from v_exp) * 1000)::bigint,
                            'usuario', jsonb_build_object('id', v_u.id, 'nom', v_u.nom, 'rol', v_u.rol));
end $$;

create or replace function public.usuario_salir(p_pase text) returns void
language sql security definer set search_path = public as $$
  delete from usuario_pases where pase_h = public.pase_h(p_pase) and negocio_id = public.mi_negocio()
$$;

-- Usuario dueño de un pase vigente (fila vacía si no hay)
create or replace function public.pase_usuario(p_pase text) returns public.usuarios
language sql stable security definer set search_path = public as $$
  select u.* from usuario_pases p
    join usuarios u on u.negocio_id = p.negocio_id and u.id = p.us_id
   where p.pase_h = public.pase_h(p_pase) and p.negocio_id = public.mi_negocio() and p.expira > now()
     and not coalesce(u.del, false) and u.rol in ('admin', 'empleado')
$$;

-- Quién hace la acción. Con pase: debe ser vigente y del mismo usuario. Sin pase: solo en modo
-- transición (como antes, se confía en el id que manda la app). p_admin: exige administrador.
create or replace function public.pase_exigir(p_us text, p_pase text, p_admin boolean default false)
returns public.usuarios
language plpgsql stable security definer set search_path = public as $$
declare
  v_neg text := public.mi_negocio();
  v_u   public.usuarios;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if nullif(p_pase, '') is not null then
    v_u := public.pase_usuario(p_pase);
    if v_u.id is null then
      raise exception 'Tu ingreso venció: vuelve a entrar con tu PIN.' using errcode = '42501';
    end if;
    if nullif(p_us, '') is not null and v_u.id <> p_us then
      raise exception 'El usuario no coincide con su PIN: vuelve a entrar.' using errcode = '42501';
    end if;
  else
    if (select estricto from seguridad_ajustes where id = 1) then
      raise exception 'Vuelve a entrar con tu PIN (si sigue pasando, actualiza la app).' using errcode = '42501';
    end if;
    select * into v_u from usuarios
     where negocio_id = v_neg and id = p_us and not coalesce(del, false) and rol in ('admin', 'empleado');
    if not found then
      raise exception 'Usuario no válido: vuelve a ingresar con tu PIN.' using errcode = '42501';
    end if;
  end if;
  if p_admin and v_u.rol <> 'admin' then
    raise exception 'Solo un administrador puede hacer esto.' using errcode = '42501';
  end if;
  return v_u;
end $$;

-- Lista de usuarios sin la huella del PIN. La fila de recuperación del Inventario sale como
-- { id: '__rec', rol: 'rec' } (solo para saber si existe).
create or replace function public.usuario_lista() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nom', nom, 'rol', rol, 'del', coalesce(del, false), 'u', u)
                            order by nom), '[]'::jsonb)
    from usuarios where negocio_id = public.mi_negocio()
$$;

-- ---------------------------------------------------------------------
-- Crear / editar / quitar un usuario
--  p = { pase, us (quien lo hace), id (vacío = nuevo), nom, rol: admin|empleado, pin (4 números), del }
--  Reglas: solo un administrador (con pase), salvo el primer administrador de un negocio sin
--  usuarios; nombres sin repetir; nadie se quita a sí mismo; siempre queda un administrador.
-- ---------------------------------------------------------------------
create or replace function public.usuario_guardar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg   text := public.mi_negocio();
  v_yo    public.usuarios;
  v_prev  public.usuarios;
  v_nuevo boolean;
  v_id    text := coalesce(nullif(trim(p->>'id'), ''), gen_random_uuid()::text);
  v_nom   text := nullif(trim(p->>'nom'), '');
  v_rol   text;
  v_pin   text := nullif(p->>'pin', '');
  v_del   boolean := coalesce((p->>'del')::boolean, false);
  v_h     text;
  v_r     public.usuarios;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if v_id = '__rec' then
    raise exception 'Ese usuario no se puede editar.' using errcode = '22023';
  end if;
  -- Demostración (demo.sql): los usuarios de muestra quedan como están, para que el siguiente visitante entre con sus PIN
  -- (to_jsonb: la columna demo la agrega demo.sql, que se aplica después)
  if v_id in ('demo-adm', 'demo-ped', 'demo-jav') then
    if coalesce((select (to_jsonb(n)->>'demo')::boolean from negocios n where n.id = v_neg), false) then
      raise exception 'En la demostración no se pueden cambiar Carolina, Pedro ni Javiera. Crea otro usuario para probar.' using errcode = '22023';
    end if;
  end if;
  if exists (select 1 from usuarios where negocio_id = v_neg and not coalesce(del, false) and rol in ('admin', 'empleado')) then
    v_yo := public.pase_exigir(p->>'us', p->>'pase', true);
  elsif coalesce(p->>'rol', '') <> 'admin' or v_del or v_pin is null then
    raise exception 'El primer usuario debe ser un administrador con PIN.' using errcode = '22023';
  end if;

  select * into v_prev from usuarios where negocio_id = v_neg and id = v_id for update;
  v_nuevo := not found;
  if not v_nuevo and v_prev.rol not in ('admin', 'empleado') then
    raise exception 'Ese usuario no se puede editar.' using errcode = '22023';
  end if;
  v_rol := coalesce(nullif(p->>'rol', ''), v_prev.rol, 'empleado');
  if v_rol not in ('admin', 'empleado') then
    raise exception 'Rol no válido.' using errcode = '22023';
  end if;
  v_nom := coalesce(v_nom, v_prev.nom);
  if v_nom is null then
    raise exception 'Escribe el nombre.' using errcode = '22023';
  end if;
  if length(v_nom) > 60 then
    raise exception 'El nombre es muy largo (máximo 60 letras).' using errcode = '22023';
  end if;
  if v_pin is not null then
    if v_pin !~ '^[0-9]{4}$' then
      raise exception 'El PIN debe tener 4 números.' using errcode = '22023';
    end if;
    v_h := public.pin_hash(v_id, v_pin);
  elsif v_nuevo then
    raise exception 'Falta el PIN.' using errcode = '22023';
  else
    v_h := v_prev.h;
  end if;
  if not v_del and exists (select 1 from usuarios where negocio_id = v_neg and id <> v_id and not coalesce(del, false)
                              and rol in ('admin', 'empleado') and public.nom_norm(nom) = public.nom_norm(v_nom)) then
    raise exception 'Ya existe un usuario con ese nombre.' using errcode = '23505';
  end if;
  if v_del and v_yo.id = v_id then
    raise exception 'No puedes quitarte a ti mismo.' using errcode = '22023';
  end if;
  if not v_nuevo and v_prev.rol = 'admin' and not coalesce(v_prev.del, false) and (v_del or v_rol <> 'admin')
     and not exists (select 1 from usuarios where negocio_id = v_neg and id <> v_id and rol = 'admin' and not coalesce(del, false)) then
    raise exception 'Debe quedar al menos un administrador.' using errcode = '22023';
  end if;

  insert into usuarios as t (negocio_id, id, nom, rol, h, del, u)
  values (v_neg, v_id, v_nom, v_rol, v_h, v_del, public.ahora_ms())
  on conflict (negocio_id, id) do update
     set nom = excluded.nom, rol = excluded.rol, h = excluded.h, del = excluded.del,
         u = greatest(coalesce(t.u, 0) + 1, excluded.u)
  returning * into v_r;

  -- Cambió el PIN, el rol o se quitó: sus pases dejan de valer (salvo el propio, si solo cambió su PIN o nombre)
  if not v_nuevo and (v_del or v_rol <> v_prev.rol or v_h is distinct from v_prev.h) and v_id is distinct from v_yo.id then
    delete from usuario_pases where negocio_id = v_neg and us_id = v_id;
  end if;
  if v_pin is not null then
    delete from usuario_intentos where negocio_id = v_neg and us_id = v_id;
  end if;
  return jsonb_build_object('id', v_r.id, 'nom', v_r.nom, 'rol', v_r.rol, 'del', coalesce(v_r.del, false), 'u', v_r.u);
end $$;

-- ---------------------------------------------------------------------
-- Código de recuperación (Inventario): un administrador que olvidó su PIN lo cambia con él.
--  usuario_codigo_nuevo(p = { pase, us }) → { codigo }  (solo administrador; el código se ve una vez)
--  usuario_recuperar(p_us, p_codigo, p_pin) → como usuario_entrar (y cambia el PIN)
-- ---------------------------------------------------------------------
create or replace function public.usuario_codigo_nuevo(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg  text := public.mi_negocio();
  v_yo   public.usuarios := public.pase_exigir(p->>'us', p->>'pase', true);
  v_a    text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_b    bytea := decode(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 'hex');
  v_c    text := '';
begin
  for i in 0..11 loop
    v_c := v_c || substr(v_a, (get_byte(v_b, i) % 32) + 1, 1);
  end loop;
  insert into usuarios as t (negocio_id, id, nom, rol, h, del, u)
  values (v_neg, '__rec', '(recuperación)', 'rec', public.pin_hash('__rec', v_c), false, public.ahora_ms())
  on conflict (negocio_id, id) do update set h = excluded.h, del = false, u = greatest(coalesce(t.u, 0) + 1, excluded.u);
  return jsonb_build_object('codigo', substr(v_c, 1, 4) || '-' || substr(v_c, 5, 4) || '-' || substr(v_c, 9, 4));
end $$;

create or replace function public.usuario_recuperar(p_us text, p_codigo text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := public.mi_negocio();
  v_rec public.usuarios;
  v_u   public.usuarios;
  v_seg int;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  select * into v_u from usuarios where negocio_id = v_neg and id = p_us and rol = 'admin' and not coalesce(del, false);
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Solo un administrador puede usar el código de recuperación.');
  end if;
  v_seg := public.intento_espera(v_neg, '__rec');
  if v_seg > 0 then
    return jsonb_build_object('ok', false, 'espera', v_seg, 'error', 'Demasiados intentos. Espera ' || v_seg || ' s.');
  end if;
  select * into v_rec from usuarios where negocio_id = v_neg and id = '__rec' and not coalesce(del, false);
  if not found or public.pin_hash('__rec', upper(regexp_replace(coalesce(p_codigo, ''), '[^A-Za-z0-9]', '', 'g'))) <> v_rec.h then
    v_seg := public.intento_fallo(v_neg, '__rec');
    return jsonb_build_object('ok', false, 'espera', v_seg,
      'error', case when v_seg > 0 then 'Código incorrecto. Demasiados intentos: espera ' || v_seg || ' s.' else 'Código incorrecto.' end);
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'error', 'El PIN debe tener 4 números.');
  end if;
  delete from usuario_intentos where negocio_id = v_neg and us_id in ('__rec', p_us);
  update usuarios set h = public.pin_hash(p_us, p_pin), u = greatest(coalesce(u, 0) + 1, public.ahora_ms())
   where negocio_id = v_neg and id = p_us;
  delete from usuario_pases where negocio_id = v_neg and us_id = p_us;
  return public.usuario_entrar(p_us, p_pin);
end $$;

-- Permisos: la app solo llama a estas funciones; las internas quedan cerradas.
revoke all on function public.intento_espera(text, text), public.intento_fallo(text, text),
                       public.pase_usuario(text), public.pase_exigir(text, text, boolean) from public, anon, authenticated;
revoke all on function public.usuario_entrar(text, text), public.usuario_salir(text), public.usuario_lista(),
                       public.usuario_guardar(jsonb), public.usuario_codigo_nuevo(jsonb),
                       public.usuario_recuperar(text, text, text) from public, anon;
grant execute on function public.usuario_entrar(text, text), public.usuario_salir(text), public.usuario_lista(),
                          public.usuario_guardar(jsonb), public.usuario_codigo_nuevo(jsonb),
                          public.usuario_recuperar(text, text, text) to authenticated;
