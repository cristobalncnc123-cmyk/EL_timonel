-- =====================================================================
--  El Timonel · NÚCLEO
--  Base común para las apps Inventario, Punto de Venta y Guías.
--
--  Qué hace:
--    · Crea "negocios", "miembros" (qué cuenta pertenece a qué negocio)
--      y "licencias" (qué apps tiene contratadas cada negocio).
--    · Agrega negocio_id a productos, usuarios, familias y movimientos,
--      y asigna los datos que ya existen al negocio inicial.
--    · Cambia la seguridad (RLS): cada negocio ve SOLO sus datos.
--
--  Cómo se usa: Supabase → SQL Editor → pegar todo → Run.
--  Se puede ejecutar varias veces: no duplica ni borra nada.
--  Si algo falla, no se aplica nada (todo va en una sola transacción).
-- =====================================================================

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 1. Tablas del núcleo
-- ---------------------------------------------------------------------

create table if not exists public.negocios (
  id         text primary key default gen_random_uuid()::text,
  nombre     text not null,
  rut        text,
  giro       text,
  direccion  text,
  comuna     text,
  telefono   text,
  correo     text,
  pie        text,                                   -- texto al pie del comprobante
  zona       text not null default 'America/Santiago', -- zona horaria para "el día"
  u          bigint not null default 0,
  del        boolean not null default false,
  creado     timestamptz not null default now(),
  srv        bigint not null default 0                -- hora del servidor en milisegundos
);

-- Una cuenta de Supabase (Authentication → Users) pertenece a un negocio.
create table if not exists public.miembros (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  negocio_id text not null references public.negocios(id),
  creado     timestamptz not null default now()
);

-- Qué apps tiene contratadas cada negocio. Solo tú (desde el SQL Editor)
-- puedes cambiarlas; las apps solo las leen.
create table if not exists public.licencias (
  negocio_id text not null references public.negocios(id),
  modulo     text not null check (modulo in ('inventario', 'pos', 'guias')),
  desde      date not null default current_date,
  vence      date,                                   -- vacío = no vence
  activa     boolean not null default true,
  nota       text,
  primary key (negocio_id, modulo)
);

-- ---------------------------------------------------------------------
-- 2. Tablas compartidas (ya existen si usas la app de inventario;
--    si no existen, se crean). Luego se asegura que tengan las columnas
--    que el núcleo necesita, sin cambiar las que ya están.
-- ---------------------------------------------------------------------

create table if not exists public.productos (
  id text primary key, cod text default '', nom text default '', fam text default '',
  marca text default '', uni text default 'unidad', prov text default '',
  pre numeric default 0, stock numeric default 0, min numeric default 0,
  venc text default '', foto text default '',
  u bigint default 0, del boolean default false, srv bigint default 0
);
create table if not exists public.usuarios (
  id text primary key, nom text default '', rol text default 'empleado', h text default '',
  u bigint default 0, del boolean default false, srv bigint default 0
);
create table if not exists public.familias (
  nombre text primary key,
  u bigint default 0, del boolean default false, srv bigint default 0
);
create table if not exists public.movimientos (
  id text primary key, t bigint default 0, pid text default '', nom text default '',
  cod text default '', pre numeric default 0, tipo text default '', cant numeric default 0,
  mot text default '', nota text default '', us text default '',
  srv bigint default 0
);

do $$
declare
  tb text;
begin
  foreach tb in array array['productos', 'usuarios', 'familias', 'movimientos'] loop
    execute format('alter table public.%I add column if not exists negocio_id text references public.negocios(id)', tb);
    execute format('alter table public.%I add column if not exists srv bigint default 0', tb);
    execute format('create index if not exists %I on public.%I (negocio_id, srv)', tb || '_negocio_srv', tb);
    if tb <> 'movimientos' then
      execute format('alter table public.%I add column if not exists u bigint', tb);
      execute format('alter table public.%I add column if not exists del boolean default false', tb);
    end if;
  end loop;
  alter table public.productos add column if not exists stock numeric;
  alter table public.productos add column if not exists min numeric;
  -- 'caja' = creado desde la Caja (venta rápida): se avisa hasta que le ingresen stock
  alter table public.productos add column if not exists origen text not null default '';
  -- Logo del comprobante (imagen chica en data URL, la achica la Caja antes de subirla)
  alter table public.negocios add column if not exists logo text;
  if not exists (select 1 from pg_constraint where conname = 'negocios_logo_largo') then
    alter table public.negocios add constraint negocios_logo_largo
      check (logo is null or (length(logo) <= 300000 and logo like 'data:image/%'));
  end if;
  -- Marca (Caja 1.43 y Guías 1.22): color propio ('#rrggbb') y mensaje de temporada con sus fechas (sin fechas sale siempre)
  alter table public.negocios add column if not exists color text;
  alter table public.negocios add column if not exists temp_msg text;
  alter table public.negocios add column if not exists temp_desde date;
  alter table public.negocios add column if not exists temp_hasta date;
  if not exists (select 1 from pg_constraint where conname = 'negocios_color_ok') then
    alter table public.negocios add constraint negocios_color_ok check (color is null or color ~ '^#[0-9a-f]{6}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'negocios_temp_ok') then
    alter table public.negocios add constraint negocios_temp_ok
      check ((temp_msg is null or length(temp_msg) <= 160) and (temp_desde is null or temp_hasta is null or temp_hasta >= temp_desde));
  end if;
  -- Resumen del cierre por WhatsApp (Caja 1.44): número del dueño, solo dígitos con el código del país (56912345678)
  alter table public.negocios add column if not exists cierre_wsp text;
  if not exists (select 1 from pg_constraint where conname = 'negocios_cierre_wsp_ok') then
    alter table public.negocios add constraint negocios_cierre_wsp_ok check (cierre_wsp is null or cierre_wsp ~ '^[0-9]{8,15}$');
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 3. Funciones que usan las apps
-- ---------------------------------------------------------------------

-- Negocio de la cuenta que inició sesión (null si la cuenta no tiene negocio).
create or replace function public.mi_negocio() returns text
language sql stable security definer set search_path = public as $$
  select negocio_id from public.miembros where user_id = auth.uid()
$$;

-- ¿El negocio de esta cuenta tiene activa la app indicada?
create or replace function public.tiene_modulo(p_modulo text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.licencias l
    join public.negocios n on n.id = l.negocio_id
    where l.negocio_id = public.mi_negocio()
      and l.modulo = p_modulo
      and l.activa
      and (l.vence is null or l.vence >= (now() at time zone n.zona)::date)
  )
$$;

-- Lo que una app pide al iniciar sesión: datos del negocio y apps activas.
create or replace function public.mi_sesion() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when n.id is null then null else jsonb_build_object(
    'negocio', to_jsonb(n) - 'u' - 'del' - 'srv',
    'modulos', coalesce((
      select jsonb_agg(m order by m)
      from unnest(array['inventario', 'pos', 'guias']) m
      where public.tiene_modulo(m)
    ), '[]'::jsonb)
  ) end
  from (select 1) x
  left join public.negocios n on n.id = public.mi_negocio()
$$;

-- Hora actual en milisegundos (como la usan las apps en u, t y srv).
create or replace function public.ahora_ms() returns bigint
language sql volatile set search_path = public as $$ select (extract(epoch from clock_timestamp()) * 1000)::bigint $$;

-- Hora del servidor (srv, en milisegundos) y regla "gana el cambio más
-- reciente" (campo u). Hace lo mismo que tm_sello y solo se instala en
-- tablas que no tengan ya su propio sello.
create or replace function public.nucleo_sello() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.u is not null and old.u is not null and new.u <= old.u then
    return null;               -- cambio más antiguo que lo guardado: se ignora
  end if;
  new.srv := public.ahora_ms();
  return new;
end $$;

-- Arreglo de tm_sello (el sello que ya usaba la app): la versión anterior
-- leía new.u también en "movimientos", que no tiene esa columna, y por eso
-- ningún movimiento se podía guardar en Supabase. Hace lo mismo que antes.
create or replace function public.tm_sello() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and tg_table_name <> 'movimientos' then
    if new.u <= old.u then
      return null;
    end if;
  end if;
  new.srv := public.ahora_ms();
  return new;
end $$;

create or replace function public.nucleo_sello_srv() returns trigger
language plpgsql set search_path = public as $$
begin
  new.srv := public.ahora_ms();
  return new;
end $$;

do $$
declare
  tb text;
begin
  foreach tb in array array['negocios', 'productos', 'usuarios', 'familias'] loop
    if not exists (
      select 1 from pg_trigger
      where tgrelid = ('public.' || tb)::regclass and not tgisinternal
        and tgname in ('tm_sello', 'nucleo_sello')
    ) then
      execute format('create trigger nucleo_sello before insert or update on public.%I
                      for each row execute function public.nucleo_sello()', tb);
    end if;
  end loop;
  if not exists (
    select 1 from pg_trigger
    where tgrelid = 'public.movimientos'::regclass and not tgisinternal
      and tgname in ('tm_sello', 'nucleo_sello')
  ) then
    create trigger nucleo_sello before insert or update on public.movimientos
      for each row execute function public.nucleo_sello_srv();
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 4. Datos que ya existían: se asignan al negocio inicial.
--    ►► Solo si en Authentication → Users hay MÁS DE UNA cuenta, escribe
--       abajo el correo de la cuenta del negocio (v_correo). Con una sola
--       cuenta no hay que tocar nada.
-- ---------------------------------------------------------------------

do $$
declare
  v_nombre  text := 'El Timonel';
  v_correo  text := '';
  v_negocio text;
  v_usuario uuid;
  v_hay     boolean;
begin
  select exists (select 1 from public.productos   where negocio_id is null)
      or exists (select 1 from public.usuarios    where negocio_id is null)
      or exists (select 1 from public.familias    where negocio_id is null)
      or exists (select 1 from public.movimientos where negocio_id is null)
      or (not exists (select 1 from public.miembros) and exists (select 1 from auth.users))
    into v_hay;
  if not v_hay then
    return;
  end if;

  -- La cuenta del negocio
  if v_correo <> '' then
    select id into v_usuario from auth.users where lower(email) = lower(v_correo);
    if v_usuario is null then
      raise exception 'No existe una cuenta con el correo %. Revisa Authentication → Users.', v_correo;
    end if;
  elsif (select count(*) from auth.users) = 1 then
    select id into v_usuario from auth.users;
  elsif (select count(*) from auth.users) > 1 and not exists (select 1 from public.miembros) then
    raise exception 'Hay varias cuentas en Authentication → Users. Escribe el correo de la cuenta del negocio en v_correo (sección 4 del script) y vuelve a ejecutarlo.';
  end if;

  -- El negocio inicial (se reutiliza si ya existe)
  select negocio_id into v_negocio from public.miembros where user_id = v_usuario;
  if v_negocio is null then
    select id into v_negocio from public.negocios where nombre = v_nombre order by creado limit 1;
  end if;
  if v_negocio is null then
    insert into public.negocios (nombre, u) values (v_nombre, public.ahora_ms())
      returning id into v_negocio;
  end if;
  if v_usuario is not null then
    insert into public.miembros (user_id, negocio_id) values (v_usuario, v_negocio)
      on conflict (user_id) do nothing;
  end if;

  -- Sin desactivar los sellos, la regla "gana el más reciente" ignoraría
  -- estos cambios (u no cambia). Por eso se desactivan un momento.
  alter table public.productos   disable trigger user;
  alter table public.usuarios    disable trigger user;
  alter table public.familias    disable trigger user;
  alter table public.movimientos disable trigger user;
  update public.productos   set negocio_id = v_negocio where negocio_id is null;
  update public.usuarios    set negocio_id = v_negocio where negocio_id is null;
  update public.familias    set negocio_id = v_negocio where negocio_id is null;
  update public.movimientos set negocio_id = v_negocio where negocio_id is null;
  alter table public.productos   enable trigger user;
  alter table public.usuarios    enable trigger user;
  alter table public.familias    enable trigger user;
  alter table public.movimientos enable trigger user;

  -- El negocio que ya usaba la app conserva el inventario.
  insert into public.licencias (negocio_id, modulo, nota)
    values (v_negocio, 'inventario', 'Negocio inicial')
    on conflict do nothing;

  raise notice 'Datos existentes asignados al negocio "%" (id %).', v_nombre, v_negocio;
end $$;

-- Desde ahora toda fila nueva queda en el negocio de quien la crea,
-- aunque la app no envíe negocio_id (así la app actual sigue funcionando).
do $$
declare
  tb text;
begin
  foreach tb in array array['productos', 'usuarios', 'familias', 'movimientos'] loop
    execute format('alter table public.%I alter column negocio_id set default public.mi_negocio()', tb);
    execute format('alter table public.%I alter column negocio_id set not null', tb);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 5. Seguridad (RLS): cada negocio ve y cambia solo lo suyo.
--    Se quitan las reglas anteriores de estas tablas y se ponen las nuevas.
-- ---------------------------------------------------------------------

do $$
declare
  r record;
begin
  for r in
    select policyname, tablename from pg_policies
    where schemaname = 'public'
      and tablename in ('negocios', 'miembros', 'licencias', 'productos', 'usuarios', 'familias', 'movimientos')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

alter table public.negocios    enable row level security;
alter table public.miembros    enable row level security;
alter table public.licencias   enable row level security;
alter table public.productos   enable row level security;
alter table public.usuarios    enable row level security;
alter table public.familias    enable row level security;
alter table public.movimientos enable row level security;

-- Negocio: se puede ver y editar sus datos (nombre, RUT, pie del comprobante).
create policy negocio_ver    on public.negocios for select to authenticated using (id = public.mi_negocio());
create policy negocio_editar on public.negocios for update to authenticated
  using (id = public.mi_negocio()) with check (id = public.mi_negocio());

-- Miembros y licencias: solo lectura de lo propio.
create policy miembro_ver  on public.miembros  for select to authenticated using (user_id = auth.uid());
create policy licencia_ver on public.licencias for select to authenticated using (negocio_id = public.mi_negocio());

-- Tablas compartidas: todo, pero solo dentro del propio negocio.
create policy del_negocio on public.productos   for all to authenticated
  using (negocio_id = public.mi_negocio()) with check (negocio_id = public.mi_negocio());
create policy del_negocio on public.usuarios    for all to authenticated
  using (negocio_id = public.mi_negocio()) with check (negocio_id = public.mi_negocio());
create policy del_negocio on public.familias    for all to authenticated
  using (negocio_id = public.mi_negocio()) with check (negocio_id = public.mi_negocio());
create policy del_negocio on public.movimientos for all to authenticated
  using (negocio_id = public.mi_negocio()) with check (negocio_id = public.mi_negocio());

-- Sin sesión (anon) no se ve nada. Ojo: en Supabase las tablas nuevas NO dan lectura a la app
-- por defecto, así que cada permiso se da aquí de forma explícita (RLS limita al propio negocio).
revoke all on public.negocios, public.miembros, public.licencias,
              public.productos, public.usuarios, public.familias, public.movimientos from anon;
revoke truncate, references, trigger on public.negocios, public.miembros, public.licencias,
              public.productos, public.usuarios, public.familias, public.movimientos from authenticated;
grant select on public.negocios, public.miembros, public.licencias to authenticated;
grant select, insert, update, delete on public.productos, public.usuarios, public.familias, public.movimientos to authenticated;
-- Con la etapa 4 de la seguridad (seguridad_estricta.sql) la app ya no escribe usuarios ni lee h:
-- repetir este script no debe volver a abrirlo.
do $$
declare v_cols text; v_est boolean := false;
begin
  if to_regclass('public.seguridad_ajustes') is not null then
    execute 'select estricto from public.seguridad_ajustes where id = 1' into v_est;
  end if;
  if coalesce(v_est, false) then
    revoke select, insert, update, delete on public.usuarios from authenticated;
    select string_agg(quote_ident(attname), ', ' order by attnum) into v_cols
      from pg_attribute
     where attrelid = 'public.usuarios'::regclass and attnum > 0 and not attisdropped and attname <> 'h';
    execute format('grant select (%s) on public.usuarios to authenticated', v_cols);
  end if;
end $$;
-- Del negocio, la app solo puede editar sus datos visibles (no el id).
revoke insert, update, delete on public.negocios from authenticated;
grant update (nombre, rut, giro, direccion, comuna, telefono, correo, pie, zona, logo, color, temp_msg, temp_desde, temp_hasta, cierre_wsp, u) on public.negocios to authenticated;
revoke insert, update, delete on public.miembros, public.licencias from authenticated;

revoke all on function public.mi_negocio(), public.tiene_modulo(text), public.mi_sesion() from public, anon;
grant execute on function public.mi_negocio(), public.tiene_modulo(text), public.mi_sesion() to authenticated;

-- ---------------------------------------------------------------------
-- 6. Administración (solo tú, desde el SQL Editor). Las apps NO pueden
--    usar estas funciones.
--
--    Dar de alta un cliente nuevo (antes crea su cuenta en
--    Authentication → Users → Add user):
--      select admin_alta_negocio('Minimarket Ejemplo', 'correo@cliente.cl', array['pos'], '2027-12-31');
--
--    Activar, renovar o cortar una app:
--      select admin_licencia('<id del negocio>', 'inventario', '2027-12-31', true);
-- ---------------------------------------------------------------------

create or replace function public.admin_alta_negocio(
  p_nombre text, p_correo text, p_modulos text[], p_vence date default null
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_usuario uuid;
  v_negocio text;
  m text;
begin
  select id into v_usuario from auth.users where lower(email) = lower(p_correo);
  if v_usuario is null then
    raise exception 'No existe la cuenta %. Créala primero en Authentication → Users.', p_correo;
  end if;
  if exists (select 1 from public.miembros where user_id = v_usuario) then
    raise exception 'La cuenta % ya pertenece a un negocio.', p_correo;
  end if;
  insert into public.negocios (nombre, correo, u)
    values (p_nombre, p_correo, public.ahora_ms())
    returning id into v_negocio;
  insert into public.miembros (user_id, negocio_id) values (v_usuario, v_negocio);
  foreach m in array coalesce(p_modulos, '{}') loop
    insert into public.licencias (negocio_id, modulo, vence) values (v_negocio, m, p_vence);
  end loop;
  return v_negocio;
end $$;

create or replace function public.admin_licencia(
  p_negocio text, p_modulo text, p_vence date, p_activa boolean default true
) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.licencias (negocio_id, modulo, vence, activa)
    values (p_negocio, p_modulo, p_vence, p_activa)
    on conflict (negocio_id, modulo) do update set vence = excluded.vence, activa = excluded.activa;
end $$;

revoke all on function public.admin_alta_negocio(text, text, text[], date),
                       public.admin_licencia(text, text, date, boolean) from public, anon, authenticated;

commit;
