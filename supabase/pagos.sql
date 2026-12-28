-- =====================================================================
-- Pagos a proveedores (Caja 1.62, pedido del usuario, 2026-12-28): solo para el administrador.
--   · prov_facturas: facturas por pagar (proveedor, N°, monto, vencimiento) y cómo se pagaron.
--   · prov_cheques:  cheques que el negocio da a sus proveedores y la fecha en que se cobran.
--   · proveedores.tope: cuánto dejarle al proveedor en el turno (solo informativo; 0 = sin tope).
--   · proveedores.entrega: días en que llega el pedido (Caja 1.63); ese día se muestra el tope.
-- Va después de inventario.sql (usa la tabla proveedores). Se puede repetir sin daño.
-- Las apps escriben directo (RLS por negocio, sin delete: se quitan con del = true), igual que proveedores.
-- =====================================================================
begin;

alter table public.proveedores add column if not exists tope numeric(14, 0) not null default 0;
-- Días en que LLEGA el pedido (Caja 1.63): 0 = domingo … 6 = sábado. Ese día se le paga y el encargado ve el tope.
-- Vacío = llega el mismo día que se pide (proveedores.dias).
alter table public.proveedores add column if not exists entrega int[] not null default '{}';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'proveedores_tope_check' and conrelid = 'public.proveedores'::regclass) then
    alter table public.proveedores add constraint proveedores_tope_check check (tope >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'proveedores_entrega_check' and conrelid = 'public.proveedores'::regclass) then
    alter table public.proveedores add constraint proveedores_entrega_check check (entrega <@ array[0, 1, 2, 3, 4, 5, 6]);
  end if;
end $$;

create table if not exists public.prov_facturas (
  id          text primary key,
  negocio_id  text not null default public.mi_negocio() references public.negocios(id),
  prov_id     text,                                    -- ficha de proveedores (o null si se escribió a mano)
  prov_nom    text not null check (length(btrim(prov_nom)) between 1 and 80),
  numero      text not null default '' check (length(numero) <= 30),
  monto       numeric(14, 0) not null check (monto > 0),
  emision     date,
  vence       date not null,
  estado      text not null default 'pendiente' check (estado in ('pendiente', 'pagada')),
  pago_fecha  date,
  pago_medio  text check (pago_medio is null or pago_medio in ('efectivo', 'transferencia', 'cheque', 'otro')),
  cheque_id   text,                                    -- pagada con un cheque de prov_cheques
  nota        text not null default '' check (length(nota) <= 200),
  us          text,                                    -- quién la anotó (nombre)
  u           bigint not null default 0,
  del         boolean not null default false,
  srv         bigint not null default 0,
  check (estado = 'pendiente' or pago_medio is not null)
);
create index if not exists prov_facturas_negocio on public.prov_facturas (negocio_id, estado, vence);

create table if not exists public.prov_cheques (
  id          text primary key,
  negocio_id  text not null default public.mi_negocio() references public.negocios(id),
  prov_id     text,
  prov_nom    text not null check (length(btrim(prov_nom)) between 1 and 80),
  numero      text not null default '' check (length(numero) <= 30),
  banco       text not null default '' check (length(banco) <= 60),
  monto       numeric(14, 0) not null check (monto > 0),
  emision     date,
  cobro       date not null,                           -- fecha en que el proveedor lo cobra (cheque a fecha)
  estado      text not null default 'pendiente' check (estado in ('pendiente', 'cobrado', 'anulado')),
  cobrado_t   date,
  nota        text not null default '' check (length(nota) <= 200),
  us          text,
  u           bigint not null default 0,
  del         boolean not null default false,
  srv         bigint not null default 0
);
create index if not exists prov_cheques_negocio on public.prov_cheques (negocio_id, estado, cobro);

do $$
declare tb text;
begin
  foreach tb in array array['prov_facturas', 'prov_cheques'] loop
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || tb)::regclass and tgname = 'nucleo_sello') then
      execute format('create trigger nucleo_sello before insert or update on public.%I for each row execute function public.nucleo_sello()', tb);
    end if;
    execute format('alter table public.%I enable row level security', tb);
    execute format('drop policy if exists del_negocio on public.%I', tb);
    execute format('create policy del_negocio on public.%I for all to authenticated using (negocio_id = public.mi_negocio()) with check (negocio_id = public.mi_negocio())', tb);
    execute format('revoke all on public.%I from anon, authenticated', tb);
    execute format('grant select, insert, update on public.%I to authenticated', tb);   -- no delete
  end loop;
end $$;

commit;
