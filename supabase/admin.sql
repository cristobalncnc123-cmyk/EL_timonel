-- =====================================================================
--  El Timonel · PANEL DE ADMINISTRACIÓN (dar de alta clientes)
--  Requiere nucleo.sql y pos.sql. Se puede ejecutar varias veces.
--
--  Quién lo usa: SOLO las cuentas que estén en plataforma_admins
--  ("operadores": tú). Los negocios clientes no ven nada de esto.
--
--  Marcar tu cuenta como operador (una sola vez, desde el SQL Editor):
--    insert into plataforma_admins (user_id)
--      select id from auth.users where lower(email) = lower('tu-correo@ejemplo.cl')
--      on conflict do nothing;
--
--  Crear la cuenta (correo + contraseña) de un cliente necesita la clave
--  secreta de Supabase: eso lo hace la Edge Function "admin-clientes",
--  que después llama a op_alta() con TU sesión.
-- =====================================================================

begin;

create table if not exists public.plataforma_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  creado  timestamptz not null default now()
);
alter table public.plataforma_admins enable row level security;
revoke all on public.plataforma_admins from anon, authenticated;  -- solo por las funciones

create or replace function public.es_operador() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.plataforma_admins where user_id = auth.uid())
$$;

create or replace function public.op_revisar() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.es_operador() then
    raise exception 'Esta cuenta no es administradora de El Timonel.' using errcode = '42501';
  end if;
end $$;

-- Lista de clientes con sus cuentas, licencias y uso.
create or replace function public.op_clientes() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r jsonb;
begin
  perform public.op_revisar();
  select coalesce(jsonb_agg(x order by x->>'nombre'), '[]'::jsonb) into r from (
    select jsonb_build_object(
      'id', n.id, 'nombre', n.nombre, 'rut', n.rut, 'correo', n.correo, 'telefono', n.telefono,
      'comuna', n.comuna, 'creado', n.creado, 'zona', n.zona,
      'cuentas', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'correo', u.email,
                                   'ultimo_ingreso', u.last_sign_in_at) order by u.email)
                             from public.miembros m join auth.users u on u.id = m.user_id
                            where m.negocio_id = n.id), '[]'::jsonb),
      'licencias', coalesce((select jsonb_agg(jsonb_build_object('modulo', l.modulo, 'vence', l.vence,
                                   'activa', l.activa, 'desde', l.desde, 'nota', l.nota,
                                   'vigente', l.activa and (l.vence is null or l.vence >= (now() at time zone n.zona)::date))
                                   order by l.modulo)
                               from public.licencias l where l.negocio_id = n.id), '[]'::jsonb),
      'productos', (select count(*) from public.productos p where p.negocio_id = n.id and not coalesce(p.del, false)),
      'ventas', (select count(*) from public.ventas v where v.negocio_id = n.id),
      'ultima_venta', (select max(v.t) from public.ventas v where v.negocio_id = n.id)
    ) x
    from public.negocios n where not n.del
  ) s;
  return r;
end $$;

-- Crear el negocio de una cuenta que ya existe (la crea antes la Edge Function).
create or replace function public.op_alta(p_nombre text, p_correo text, p_modulos text[], p_vence date default null)
returns text
language plpgsql security definer set search_path = public as $$
declare
  m text;
begin
  perform public.op_revisar();
  if nullif(trim(p_nombre), '') is null then
    raise exception 'Falta el nombre del negocio.' using errcode = '22023';
  end if;
  foreach m in array coalesce(p_modulos, '{}') loop
    if m not in ('inventario', 'pos', 'guias') then
      raise exception 'App desconocida: %', m using errcode = '22023';
    end if;
  end loop;
  if exists (select 1 from auth.users u join public.plataforma_admins a on a.user_id = u.id
              where lower(u.email) = lower(trim(p_correo))) then
    raise exception 'Esa cuenta es de un administrador; usa otro correo para el cliente.' using errcode = '22023';
  end if;
  return public.admin_alta_negocio(trim(p_nombre), trim(p_correo), p_modulos, p_vence);
end $$;

-- Activar, renovar o cortar una app de un cliente.
create or replace function public.op_licencia(p_negocio text, p_modulo text, p_vence date, p_activa boolean default true)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.op_revisar();
  if not exists (select 1 from public.negocios where id = p_negocio) then
    raise exception 'No existe ese negocio.' using errcode = '22023';
  end if;
  if p_modulo not in ('inventario', 'pos', 'guias') then
    raise exception 'App desconocida: %', p_modulo using errcode = '22023';
  end if;
  perform public.admin_licencia(p_negocio, p_modulo, p_vence, coalesce(p_activa, true));
  return (select to_jsonb(l) from public.licencias l where negocio_id = p_negocio and modulo = p_modulo);
end $$;

-- ¿Esta cuenta es de un cliente? (la Edge Function lo revisa antes de cambiarle la contraseña)
create or replace function public.op_cuenta_cliente(p_user uuid) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.op_revisar();
  return exists (select 1 from public.miembros where user_id = p_user)
     and not exists (select 1 from public.plataforma_admins where user_id = p_user);
end $$;

revoke all on function public.es_operador(), public.op_revisar(), public.op_clientes(),
                       public.op_alta(text, text, text[], date), public.op_licencia(text, text, date, boolean),
                       public.op_cuenta_cliente(uuid)
  from public, anon;
revoke all on function public.op_revisar() from authenticated;
grant execute on function public.es_operador(), public.op_clientes(),
                          public.op_alta(text, text, text[], date), public.op_licencia(text, text, date, boolean),
                          public.op_cuenta_cliente(uuid)
  to authenticated;

commit;
