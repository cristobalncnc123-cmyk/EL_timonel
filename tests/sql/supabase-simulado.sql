-- Imitación mínima de Supabase para probar los scripts en un PostgreSQL local:
-- roles anon/authenticated, esquema auth con auth.users y auth.uid(),
-- y los permisos por defecto que Supabase da en el esquema public.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  created_at timestamptz not null default now(),
  last_sign_in_at timestamptz
);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;

grant usage on schema public to anon, authenticated;
-- Igual que el proyecto real (revisado el 2026-12-07): las tablas que crea postgres
-- NO dan lectura ni escritura a anon/authenticated; solo TRUNCATE, REFERENCES, TRIGGER y MAINTAIN.
-- Cada script debe dar a la app (authenticated) los permisos que necesita.
alter default privileges in schema public grant truncate, references, trigger on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;

-- Utilidades de las pruebas
create schema if not exists prueba;
grant usage on schema prueba to anon, authenticated;
create or replace function prueba.ok(cond boolean, nombre text) returns void language plpgsql as $$
begin
  if cond then raise notice 'OK %', nombre; else raise notice 'FALLA %', nombre; end if;
end $$;
-- Espera que la consulta falle; si no falla, es una falla de la prueba.
create or replace function prueba.falla(consulta text, nombre text, contiene text default null) returns void language plpgsql as $$
begin
  begin
    execute consulta;
  exception when others then
    if contiene is null or sqlerrm ilike '%' || contiene || '%' then
      raise notice 'OK % (%)', nombre, sqlerrm;
    else
      raise notice 'FALLA % (error inesperado: %)', nombre, sqlerrm;
    end if;
    return;
  end;
  raise notice 'FALLA % (no dio error)', nombre;
end $$;
-- Entrar como una cuenta (con sesión) o sin sesión (anon).
create or replace function prueba.como(p_correo text) returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub',
                     coalesce((select id::text from auth.users where email = p_correo), ''), false);
end $$;
grant execute on all functions in schema prueba to anon, authenticated;

-- Storage mínimo (solo lo que usan los scripts: buckets y objects con RLS)
create schema if not exists storage;
create table if not exists storage.buckets (id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]);
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
  name text, owner uuid);
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated;
grant select on storage.objects to anon, authenticated;
