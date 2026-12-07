-- Copia del esquema que hoy tiene el Supabase de El Timonel (revisado el
-- 2026-12-07): mismas columnas, misma función tm_sello y misma regla "equipo".
-- Con datos de ejemplo, para probar que nucleo.sql migra bien lo existente.
create table public.productos (
  id text primary key, cod text default '', nom text default '', fam text default '',
  marca text default '', uni text default 'unidad', prov text default '',
  pre numeric default 0, stock numeric default 0, min numeric default 0,
  venc text default '', foto text default '',
  u bigint default 0, del boolean default false, srv bigint default 0
);
create table public.movimientos (
  id text primary key, t bigint default 0, pid text default '', nom text default '',
  cod text default '', pre numeric default 0, tipo text default '', cant numeric default 0,
  mot text default '', nota text default '', us text default '', srv bigint default 0
);
create table public.usuarios (
  id text primary key, nom text default '', rol text default 'empleado', h text default '',
  u bigint default 0, del boolean default false, srv bigint default 0
);
create table public.familias (
  nombre text primary key, u bigint default 0, del boolean default false, srv bigint default 0
);

create or replace function public.tm_sello() returns trigger language plpgsql as $function$
begin
  if tg_op = 'UPDATE' and tg_table_name <> 'movimientos' and new.u <= old.u then
    return null;
  end if;
  new.srv := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  return new;
end $function$;
create trigger tm_sello before insert or update on public.productos   for each row execute function public.tm_sello();
create trigger tm_sello before insert or update on public.movimientos for each row execute function public.tm_sello();
create trigger tm_sello before insert or update on public.usuarios    for each row execute function public.tm_sello();
create trigger tm_sello before insert or update on public.familias    for each row execute function public.tm_sello();

-- En el proyecto real estas tablas sí tienen todos los permisos para anon/authenticated.
grant all on public.productos, public.movimientos, public.usuarios, public.familias to anon, authenticated;
alter table public.productos   enable row level security;
alter table public.movimientos enable row level security;
alter table public.usuarios    enable row level security;
alter table public.familias    enable row level security;
create policy equipo on public.productos   for all to authenticated using (true) with check (true);
create policy equipo on public.movimientos for all to authenticated using (true) with check (true);
create policy equipo on public.usuarios    for all to authenticated using (true) with check (true);
create policy equipo on public.familias    for all to authenticated using (true) with check (true);

insert into auth.users (email) values ('timonel@prueba.cl');
insert into public.productos (id, cod, nom, pre, stock, min, u) values
  ('p1', '7801', 'Bebida 1,5 L', 1990, 10, 3, 1000),
  ('p2', '7802', 'Galletas',      990,  4, 3, 1000),
  ('p3', '7803', 'Borrado',       500,  9, 0, 1000);
update public.productos set del = true, u = 2000 where id = 'p3';
-- (sin movimientos: con este tm_sello no se pueden insertar, igual que en el Supabase real)
insert into public.usuarios (id, nom, rol, h, u) values ('u1', 'Admin', 'admin', 'x', 1000), ('__rec', '', 'rec', 'y', 1000);
insert into public.familias (nombre, u) values ('Bebidas', 1000);
