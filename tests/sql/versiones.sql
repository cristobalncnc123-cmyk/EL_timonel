-- Pruebas de supabase/versiones.sql (escenario "versiones").
\set ON_ERROR_STOP 0
grant usage on schema prueba to service_role;
grant execute on all functions in schema prueba to service_role;
insert into auth.users (email) values ('v@prueba.cl');

-- 1. La app solo lee
set role authenticated;
select prueba.como('v@prueba.cl');
select prueba.ok((select count(*) from app_versiones) = 0, 'versiones: al principio no hay nada');
select prueba.falla($$insert into app_versiones (app, compilacion) values ('inventario', 99)$$, 'versiones: la app no escribe la tabla', 'permission denied');
select prueba.falla($$select app_version_poner('inventario', 99)$$, 'versiones: la app no llama app_version_poner', 'permission denied');
reset role;
set role anon;
select prueba.falla($$select * from app_versiones$$, 'versiones: sin cuenta no se lee', 'permission denied');
reset role;

-- 2. El servidor anota y nunca baja
set role service_role;
select prueba.ok(app_version_poner('inventario', 12) = 12, 'versiones: anota la compilación 12');
select prueba.ok(app_version_poner('inventario', 15) = 15, 'versiones: sube a 15');
select prueba.ok(app_version_poner('inventario', 13) = 15, 'versiones: una compilación antigua que llega tarde no la baja');
select prueba.falla($$select app_version_poner('otra', 1)$$, 'versiones: rechaza una app desconocida', 'App desconocida');
select prueba.falla($$select app_version_poner('caja', 0)$$, 'versiones: rechaza el número 0', 'inválido');
reset role;

set role authenticated;
select prueba.como('v@prueba.cl');
select prueba.ok((select compilacion from app_versiones where app = 'inventario') = 15, 'versiones: la app lee la compilación 15');
reset role;

-- 3. El APK del Inventario (carpeta privada "apps"): solo lo ve una cuenta con licencia de Inventario vigente
insert into auth.users (email) values ('vi@prueba.cl'), ('vp@prueba.cl'), ('vv@prueba.cl');
select admin_alta_negocio('Con inventario', 'vi@prueba.cl', array['inventario', 'pos']);
select admin_alta_negocio('Solo caja', 'vp@prueba.cl', array['pos']);
select admin_alta_negocio('Vencido', 'vv@prueba.cl', array['inventario'], current_date - 3);
insert into storage.objects (bucket_id, name) values ('apps', 'inventario/ElTimonel-Inventario.apk'), ('apps', 'otra/cosa.apk');
select prueba.ok((select not public and 'application/vnd.android.package-archive' = any(allowed_mime_types) from storage.buckets where id = 'apps'),
                 'versiones: la carpeta apps es privada y solo acepta APK');
set role authenticated;
select prueba.como('vi@prueba.cl');
select prueba.ok((select count(*) from storage.objects) = 1, 'versiones: con licencia de Inventario se ve el APK (y nada más)');
select prueba.como('vp@prueba.cl');
select prueba.ok((select count(*) from storage.objects) = 0, 'versiones: sin licencia de Inventario no se ve');
select prueba.como('vv@prueba.cl');
select prueba.ok((select count(*) from storage.objects) = 0, 'versiones: con la licencia vencida no se ve');
reset role;
set role anon;
select prueba.ok((select count(*) from storage.objects) = 0, 'versiones: sin cuenta no se ve');
reset role;
