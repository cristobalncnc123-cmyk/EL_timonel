-- El Timonel · Última versión compilada de cada app (aviso "Hay una versión nueva").
-- Se aplica después de nucleo.sql. Idempotente: se puede volver a correr sin daño.
--
-- La Caja y Guías leen su número en la descarga pública de GitHub. El Inventario tiene el repositorio privado:
-- su workflow avisa a la Edge Function "version-app" (que comprueba que la llamada viene de GitHub Actions,
-- con el token OIDC de GitHub, sin claves guardadas) y esta anota aquí el número de compilación.
-- Las apps (rol authenticated) solo leen; escribe solo el servidor (service_role) con app_version_poner.

create table if not exists public.app_versiones (
  app text primary key check (app in ('inventario', 'caja', 'guias')),
  compilacion integer not null check (compilacion > 0),
  t timestamptz not null default now()
);

alter table public.app_versiones enable row level security;
drop policy if exists app_versiones_leer on public.app_versiones;
create policy app_versiones_leer on public.app_versiones for select to authenticated using (true);
revoke all on public.app_versiones from public, anon, authenticated;
grant select on public.app_versiones to authenticated;

-- Anota la compilación nueva (nunca baja: si llega una antigua tarde, se queda la mayor).
create or replace function public.app_version_poner(p_app text, p_compilacion integer)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if p_app not in ('inventario', 'caja', 'guias') then raise exception 'App desconocida: %', p_app; end if;
  if p_compilacion is null or p_compilacion <= 0 then raise exception 'Número de compilación inválido'; end if;
  insert into app_versiones (app, compilacion, t) values (p_app, p_compilacion, now())
  on conflict (app) do update set compilacion = greatest(app_versiones.compilacion, excluded.compilacion),
                                  t = case when excluded.compilacion > app_versiones.compilacion then now() else app_versiones.t end
  returning compilacion into n;
  return n;
end $$;
revoke all on function public.app_version_poner(text, integer) from public, anon, authenticated;
grant execute on function public.app_version_poner(text, integer) to service_role;

-- APK del Inventario para "Actualizar ahora" dentro de la app (2026-12-18). El repositorio es privado: el APK no va a
-- una descarga pública. El workflow lo sube aquí (carpeta privada "apps", con una URL firmada que le da la función
-- version-app) y lo bajan solo las cuentas con licencia de Inventario vigente (la app pide una URL firmada de 15 min).
do $$
begin
  if to_regclass('storage.buckets') is null then raise notice 'Sin Storage: se salta la carpeta apps'; return; end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('apps', 'apps', false, 52428800, array['application/vnd.android.package-archive'])
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  execute 'drop policy if exists apps_inventario_bajar on storage.objects';
  execute $p$create policy apps_inventario_bajar on storage.objects for select to authenticated
    using (bucket_id = 'apps' and name = 'inventario/ElTimonel-Inventario.apk' and public.tiene_modulo('inventario'))$p$;
end $$;
