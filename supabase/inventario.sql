-- =====================================================================
--  El Timonel · INVENTARIO (correr DESPUÉS de nucleo.sql y pos.sql)
--
--  Qué hace:
--    1. Usuarios y familias quedan separados por negocio: dos negocios
--       pueden tener la familia "Bebidas" o el código de recuperación
--       "__rec" sin chocar (antes la clave era solo el nombre / el id).
--    2. El stock se mueve SOLO con movimientos (y solo con la licencia de
--       Inventario): cuando la app sube un
--       movimiento (entrada, salida, merma) la base suma o resta la
--       cantidad. Así dos teléfonos y la Caja no se pisan el stock.
--       La app ya no puede reescribir el stock de un producto existente
--       (si lo envía, se ignora); al crear un producto sí puede ponerlo.
--
--  Se puede ejecutar varias veces: no duplica ni borra nada.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Claves por negocio
-- ---------------------------------------------------------------------
do $$
declare
  v_pk text;
begin
  select conname into v_pk from pg_constraint
   where conrelid = 'public.usuarios'::regclass and contype = 'p'
     and pg_get_constraintdef(oid) = 'PRIMARY KEY (id)';
  if v_pk is not null then
    execute format('alter table public.usuarios drop constraint %I', v_pk);
    alter table public.usuarios add constraint usuarios_pkey primary key (negocio_id, id);
  end if;

  select conname into v_pk from pg_constraint
   where conrelid = 'public.familias'::regclass and contype = 'p'
     and pg_get_constraintdef(oid) = 'PRIMARY KEY (nombre)';
  if v_pk is not null then
    execute format('alter table public.familias drop constraint %I', v_pk);
    alter table public.familias add constraint familias_pkey primary key (negocio_id, nombre);
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2. Stock por movimientos
-- ---------------------------------------------------------------------

-- Signo de cada tipo de movimiento.
create or replace function public.inv_signo(p_tipo text) returns int
language sql immutable set search_path = public as $$
  select case p_tipo when 'entrada' then 1 when 'salida' then -1 when 'merma' then -1 else 0 end
$$;

-- Las apps (rol authenticated) no pueden reescribir el stock de un producto
-- que ya existe: solo cambia con movimientos o con las funciones de la Caja.
create or replace function public.inv_proteger_stock() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user = 'authenticated'
     and coalesce(current_setting('tm.stock_mov', true), '') <> 'si'
     and new.stock is distinct from old.stock then
    new.stock := old.stock;
  end if;
  return new;
end $$;

drop trigger if exists inv_proteger_stock on public.productos;
create trigger inv_proteger_stock before update on public.productos
  for each row execute function public.inv_proteger_stock();

-- Movimiento subido por una app → se aplica al stock.
-- Los que registran pos_cobrar / pos_anular (inv_movimiento, que corre como
-- dueño de la base) NO se aplican aquí: esas funciones ya movieron el stock.
-- Si el movimiento se edita (la app junta varios "+1" seguidos en uno), se
-- aplica solo la diferencia.
create or replace function public.inv_mov_stock() returns trigger
language plpgsql set search_path = public as $$
declare
  v_delta numeric := 0;
begin
  if current_user <> 'authenticated' then
    return null;
  end if;
  -- Solo los negocios con la licencia de Inventario mueven el stock con movimientos (la Caja sola no maneja stock).
  if not public.tiene_modulo('inventario') then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if coalesce(old.pid, '') <> '' then
      v_delta := -public.inv_signo(old.tipo) * coalesce(old.cant, 0);
      if old.pid is distinct from new.pid and v_delta <> 0 then
        perform set_config('tm.stock_mov', 'si', true);
        update public.productos
           set stock = coalesce(stock, 0) + v_delta,
               u     = greatest(coalesce(u, 0) + 1, public.ahora_ms())
         where id = old.pid and negocio_id = old.negocio_id;
        perform set_config('tm.stock_mov', '', true);
        v_delta := 0;
      end if;
    end if;
  end if;
  if coalesce(new.pid, '') <> '' then
    v_delta := v_delta + public.inv_signo(new.tipo) * coalesce(new.cant, 0);
    if v_delta <> 0 then
      perform set_config('tm.stock_mov', 'si', true);
      update public.productos
         set stock = coalesce(stock, 0) + v_delta,
             u     = greatest(coalesce(u, 0) + 1, public.ahora_ms())
       where id = new.pid and negocio_id = new.negocio_id;
      perform set_config('tm.stock_mov', '', true);
    end if;
  end if;
  return null;
end $$;

drop trigger if exists inv_mov_stock on public.movimientos;
create trigger inv_mov_stock after insert or update on public.movimientos
  for each row execute function public.inv_mov_stock();

-- ---------------------------------------------------------------------
-- Costo del producto (pedido del usuario, 2026-12-17): lo que costó cada unidad, con IVA, igual que el precio.
-- 0 = sin costo. Lo escribe la ficha del Inventario; el informe del Inventario calcula el valor del stock a costo.
-- ---------------------------------------------------------------------
alter table public.productos add column if not exists costo numeric not null default 0;

-- ---------------------------------------------------------------------
-- Informe del Inventario (pedido del usuario, 2026-12-17): por producto, cuándo salió por última vez y cuánto
-- salió en los últimos p_dias. Cuenta como venta toda salida que no sea un ajuste (Caja, Guías, ventas a mano)
-- menos lo devuelto al anular una venta. El teléfono guarda solo los últimos 3000 movimientos: por eso se
-- calcula aquí, con todo el historial. t en milisegundos.
-- ---------------------------------------------------------------------
create index if not exists movimientos_negocio_pid_t on public.movimientos (negocio_id, pid, t);

create or replace function public.inv_informe(p_dias int default 30)
returns jsonb language sql stable security invoker set search_path = public as $$
  with m as (
    select pid, t, cant,
           case when tipo = 'salida' and lower(coalesce(mot, '')) not like 'ajuste%' then 1
                when tipo = 'entrada' and lower(coalesce(mot, '')) like 'anulación venta%' then -1
                else 0 end as v
      from public.movimientos
     where negocio_id = public.mi_negocio() and coalesce(pid, '') <> ''
  ), desde as (
    select (extract(epoch from now()) * 1000)::bigint - greatest(1, least(coalesce(p_dias, 30), 365))::bigint * 86400000 as t0
  )
  select jsonb_build_object(
    'ahora', (extract(epoch from now()) * 1000)::bigint,
    'dias', greatest(1, least(coalesce(p_dias, 30), 365)),
    'productos', coalesce(jsonb_agg(jsonb_build_object('pid', pid, 'pri', pri, 'ult', ult, 'vendido', vendido)), '[]'::jsonb))
    from (
      select pid, min(t) as pri,
             max(t) filter (where v = 1) as ult,
             greatest(0, coalesce(sum(v * cant) filter (where v <> 0 and t >= (select t0 from desde)), 0)) as vendido
        from m group by pid
    ) x
$$;
revoke all on function public.inv_informe(int) from public, anon;
grant execute on function public.inv_informe(int) to authenticated;

revoke all on function public.inv_signo(text), public.inv_proteger_stock(), public.inv_mov_stock() from public, anon;
grant execute on function public.inv_signo(text) to authenticated;

-- ---------------------------------------------------------------------
-- Proveedores (Caja 1.44 e Inventario, pedido del usuario, 2026-12-21): nombre, WhatsApp y días de pedido.
-- El pedido se arma con lo que hay que reponer y se manda por WhatsApp a cada uno. Los productos los nombran
-- en productos.prov (texto); se juntan por el nombre sin mayúsculas, tildes ni espacios de más.
-- dias = días de la semana en que se le pide (0 = domingo … 6 = sábado). Sin delete: se quitan con del = true.
-- ---------------------------------------------------------------------
create table if not exists public.proveedores (
  id          text primary key,
  negocio_id  text not null default public.mi_negocio() references public.negocios(id),
  nom         text not null check (length(btrim(nom)) between 1 and 80),
  tel         text not null default '' check (tel = '' or tel ~ '^[0-9]{8,15}$'),
  dias        int[] not null default '{}' check (dias <@ array[0, 1, 2, 3, 4, 5, 6]),
  nota        text not null default '' check (length(nota) <= 200),
  u           bigint not null default 0,
  del         boolean not null default false,
  srv         bigint not null default 0
);
create index if not exists proveedores_negocio_srv on public.proveedores (negocio_id, srv);
do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.proveedores'::regclass and tgname = 'nucleo_sello') then
    create trigger nucleo_sello before insert or update on public.proveedores
      for each row execute function public.nucleo_sello();
  end if;
end $$;
alter table public.proveedores enable row level security;
drop policy if exists del_negocio on public.proveedores;
create policy del_negocio on public.proveedores for all to authenticated
  using (negocio_id = public.mi_negocio()) with check (negocio_id = public.mi_negocio());
revoke all on public.proveedores from anon, authenticated;
grant select, insert, update on public.proveedores to authenticated;    -- no delete: se quitan con del = true

commit;
