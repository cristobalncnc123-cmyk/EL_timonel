-- Reglas de administrador en la base (pedido del usuario, 2026-12-29: "cierra en la base las reglas de administrador").
-- Va después de pagos.sql (y de seguridad.sql, inventario.sql). Se puede correr varias veces.
--
-- Todas las personas de un negocio usan la misma cuenta de Supabase: la base sabe quién es por el "pase" de su PIN
-- (usuario_entrar). Las apps lo mandan en el encabezado HTTP "x-pase" en cada escritura directa a una tabla
-- (Caja 1.66, Inventario). Con él:
--   · pos_botones, pos_promos, proveedores, prov_facturas y prov_cheques: solo un administrador puede crear o cambiar.
--   · productos: un empleado no crea productos; al subir un producto (lo hace el Inventario al registrar un movimiento)
--     se ignoran sus cambios en nombre, código, precio, costo, familia, marca, unidad, proveedor, mínimo, foto,
--     exento, origen y borrado. El stock lo cuidan inv_proteger_stock / inv_mov_stock y el vencimiento lo puede poner.
-- Modo transición (seguridad_ajustes.admin_estricto = false): sin el encabezado (apps antiguas) se acepta como antes;
-- con un pase que no es de administrador ya se aplica la regla. Cuando todos los equipos estén actualizados:
--   update public.seguridad_ajustes set admin_estricto = true where id = 1;
-- y sin el encabezado se trata como empleado. Volver atrás: el mismo update con false.
-- Las funciones de la base (security definer: pos_cobrar, demo_cargar…) no pasan por estas reglas.

alter table public.seguridad_ajustes add column if not exists admin_estricto boolean not null default false;

-- 'admin' | 'empleado' (pase válido de otro rol, o sin pase en modo estricto) | 'antigua' (sin pase en transición)
create or replace function public.quien_escribe() returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_h text;
  v_u public.usuarios;
begin
  begin
    v_h := nullif(trim(current_setting('request.headers', true)::json->>'x-pase'), '');
  exception when others then v_h := null;
  end;
  if v_h is null then
    return case when coalesce((select admin_estricto from public.seguridad_ajustes where id = 1), false) then 'empleado' else 'antigua' end;
  end if;
  v_u := public.pase_usuario(v_h);
  return case when v_u.id is not null and v_u.rol = 'admin' then 'admin' else 'empleado' end;
end $$;
revoke all on function public.quien_escribe() from public, anon;
grant execute on function public.quien_escribe() to authenticated;

-- Tablas de configuración: solo un administrador
create or replace function public.solo_admin() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user = 'authenticated' and public.quien_escribe() = 'empleado' then
    raise exception 'Solo un administrador puede hacer este cambio. Si eres administrador, vuelve a entrar con tu PIN.' using errcode = '42501';
  end if;
  return new;
end $$;

do $$
declare tb text;
begin
  foreach tb in array array['pos_botones', 'pos_promos', 'proveedores', 'prov_facturas', 'prov_cheques'] loop
    if to_regclass('public.' || tb) is not null then
      execute format('drop trigger if exists solo_admin on public.%I', tb);
      execute format('create trigger solo_admin before insert or update on public.%I for each row execute function public.solo_admin()', tb);
    end if;
  end loop;
end $$;

-- Productos: un empleado no crea ni cambia los datos del producto (sí el stock, por movimientos, y el vencimiento)
create or replace function public.productos_admin() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user <> 'authenticated' or public.quien_escribe() <> 'empleado' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    -- un upsert de un producto que ya existe pasa por aquí antes de volverse update: lo revisa el update
    if exists (select 1 from public.productos where id = new.id) then return new; end if;
    raise exception 'Solo un administrador puede crear productos. Si eres administrador, vuelve a entrar con tu PIN.' using errcode = '42501';
  end if;
  new.cod := old.cod; new.nom := old.nom; new.fam := old.fam; new.pre := old.pre; new.min := old.min; new.foto := old.foto;
  new.del := old.del; new.marca := old.marca; new.uni := old.uni; new.prov := old.prov;
  new.origen := old.origen; new.exento := old.exento; new.costo := old.costo;
  return new;
end $$;
drop trigger if exists productos_admin on public.productos;
create trigger productos_admin before insert or update on public.productos
  for each row execute function public.productos_admin();
