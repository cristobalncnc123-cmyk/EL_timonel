-- Aproximación del esquema que hoy usa la app de inventario (supabase.sql),
-- con datos de ejemplo. Sirve para probar que nucleo.sql migra bien lo existente.
-- Tipos "a propósito distintos" (stock integer, t bigint) para probar que el
-- núcleo no depende de ellos.
create table public.productos (
  id text primary key, cod text, nom text, fam text, marca text, uni text, prov text,
  pre numeric, stock integer, min integer, venc text, img text,
  u bigint, del boolean default false, srv timestamptz
);
create table public.movimientos (
  id text primary key, t bigint, pid text, nom text, cod text, pre numeric,
  tipo text, cant integer, mot text, nota text, us text, srv timestamptz
);
create table public.usuarios (id text primary key, nom text, rol text, h text, u bigint, del boolean default false, srv timestamptz);
create table public.familias (id text primary key, nom text, color text, u bigint, del boolean default false, srv timestamptz);

create function public.tm_sello() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.u is not null and old.u is not null and new.u <= old.u then return null; end if;
  new.srv := now();
  return new;
end $$;
create trigger tm_sello before insert or update on public.productos for each row execute function public.tm_sello();
create trigger tm_sello before insert or update on public.usuarios  for each row execute function public.tm_sello();
create trigger tm_sello before insert or update on public.familias  for each row execute function public.tm_sello();

alter table public.productos enable row level security;
alter table public.movimientos enable row level security;
alter table public.usuarios enable row level security;
alter table public.familias enable row level security;
create policy "acceso" on public.productos   for all to authenticated using (true) with check (true);
create policy "acceso" on public.movimientos for all to authenticated using (true) with check (true);
create policy "acceso" on public.usuarios    for all to authenticated using (true) with check (true);
create policy "acceso" on public.familias    for all to authenticated using (true) with check (true);

insert into auth.users (email) values ('timonel@prueba.cl');
insert into public.productos (id, cod, nom, pre, stock, min, u) values
  ('p1', '7801', 'Bebida 1,5 L', 1990, 10, 3, 1000),
  ('p2', '7802', 'Galletas',      990,  4, 3, 1000),
  ('p3', '7803', 'Borrado',       500,  9, 0, 1000);
update public.productos set del = true, u = 2000 where id = 'p3';
insert into public.movimientos (id, t, pid, nom, tipo, cant, us) values ('m1', 1000, 'p1', 'Bebida 1,5 L', 'entrada', 10, 'u1');
insert into public.usuarios (id, nom, rol, h, u) values ('u1', 'Admin', 'admin', 'x', 1000), ('__rec', '', 'rec', 'y', 1000);
insert into public.familias (id, nom, color, u) values ('Bebidas', 'Bebidas', '#f00', 1000);
