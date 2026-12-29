-- Reglas de administrador en la base (seguridad_admin.sql, escenario "admin_reglas"): el pase del PIN llega en el encabezado "x-pase".
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('ar@prueba.cl'), ('ar2@prueba.cl');
select admin_alta_negocio('Reglas', 'ar@prueba.cl', array['pos', 'inventario']);
select admin_alta_negocio('Otro', 'ar2@prueba.cl', array['pos', 'inventario']);
do $$
declare n text := (select id from negocios where nombre = 'Reglas'); n2 text := (select id from negocios where nombre = 'Otro');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values
    (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1),
    (n, 'ven', 'Vero Vende', 'empleado', pin_hash('ven', '5555'), 1),
    (n2, 'adm', 'Otra Admin', 'admin', pin_hash('adm', '9999'), 1);
  insert into productos (id, negocio_id, cod, nom, pre, stock, min, u) values ('p1', n, '7800000000001', 'Pan', 1000, 10, 2, 1);
end $$;

create or replace function pg_temp.pase(p text) returns void language sql as $$ select set_config('request.headers', json_build_object('x-pase', p)::text, false) $$;
create or replace function pg_temp.sin_pase() returns void language sql as $$ select set_config('request.headers', '{}', false) $$;

set role authenticated;
select prueba.como('ar2@prueba.cl');
select usuario_entrar('adm', '9999')->>'pase' as potro \gset
select prueba.como('ar@prueba.cl');
select usuario_entrar('adm', '1234')->>'pase' as pa \gset
select usuario_entrar('ven', '5555')->>'pase' as pv \gset

-- 1. Transición: sin el encabezado (apps antiguas) todo sigue como antes
select pg_temp.sin_pase();
select prueba.ok(quien_escribe() = 'antigua', 'transición: sin pase es una app antigua');
insert into pos_botones (id, nom, pre, u) values ('b1', 'Pan', 500, 1);
update productos set pre = 1100, u = u + 1 where id = 'p1';
select prueba.ok((select pre from productos where id = 'p1') = 1100 and exists (select 1 from pos_botones where id = 'b1'),
                 'transición: una app antigua sin pase sigue guardando');

-- 2. Con el pase de un empleado: no cambia la configuración
select pg_temp.pase(:'pv');
select prueba.ok(quien_escribe() = 'empleado', 'pase de vendedor = empleado');
select prueba.falla($$insert into pos_botones (id, nom, pre, u) values ('b2', 'Leche', 900, 1)$$, 'vendedor: no crea botones rápidos', 'Solo un administrador');
select prueba.falla($$update pos_botones set pre = 1, u = u + 1 where id = 'b1'$$, 'vendedor: no cambia botones rápidos', 'Solo un administrador');
select prueba.falla($$insert into pos_promos (id, nom, tipo, u) values ('pr1', '2x1', 'n_por', 1)$$, 'vendedor: no crea promociones', 'Solo un administrador');
select prueba.falla($$insert into proveedores (id, nom, u) values ('pv1', 'Norte', 1)$$, 'vendedor: no crea proveedores', 'Solo un administrador');
select prueba.falla($$insert into prov_facturas (id, prov_nom, numero, monto, emision, vence, u) values ('f1', 'Norte', '1', 1000, current_date, current_date, 1)$$,
                    'vendedor: no anota facturas de proveedores', 'Solo un administrador');
select prueba.falla($$insert into prov_cheques (id, prov_nom, numero, monto, emision, cobro, u) values ('c1', 'Norte', '1', 1000, current_date, current_date, 1)$$,
                    'vendedor: no anota cheques', 'Solo un administrador');

-- 3. Productos: un empleado no crea ni cambia los datos, pero el stock (movimiento) y el vencimiento sí
select prueba.falla($$insert into productos (id, cod, nom, pre, u) values ('p2', '7800000000002', 'Leche', 900, 1)$$, 'vendedor: no crea productos', 'crear productos');
update productos set pre = 1, nom = 'Gratis', cod = '1', min = 0, del = true, costo = 5, exento = true, venc = '2027-01-31', u = u + 1 where id = 'p1';
select prueba.ok((select pre = 1100 and nom = 'Pan' and cod = '7800000000001' and min = 2 and not del and coalesce(costo, 0) = 0 and not coalesce(exento, false) and venc = '2027-01-31'
                  from productos where id = 'p1'), 'vendedor: se ignoran sus cambios de precio, nombre, código, mínimo, borrado, costo y exento; el vencimiento sí queda');
insert into productos (id, cod, nom, pre, stock, u) values ('p1', '1', 'Gratis', 1, 999, 9e15)
  on conflict (id) do update set cod = excluded.cod, nom = excluded.nom, pre = excluded.pre, stock = excluded.stock, u = excluded.u;
select prueba.ok((select pre = 1100 and nom = 'Pan' and stock = 10 from productos where id = 'p1'), 'vendedor: el upsert del Inventario de un producto que existe pasa, sin cambiar sus datos ni el stock');
insert into movimientos (id, t, pid, nom, tipo, cant, mot, us) values ('m1', 1, 'p1', 'Pan', 'entrada', 5, 'Compra', 'Vero');
select prueba.ok((select stock from productos where id = 'p1') = 15, 'vendedor: un movimiento sigue moviendo el stock');

-- 4. Con el pase del administrador: todo
select pg_temp.pase(:'pa');
select prueba.ok(quien_escribe() = 'admin', 'pase de administrador = admin');
insert into pos_botones (id, nom, pre, u) values ('b2', 'Leche', 900, 1);
insert into prov_facturas (id, prov_nom, numero, monto, emision, vence, u) values ('f1', 'Norte', '1', 1000, current_date, current_date, 1);
insert into productos (id, cod, nom, pre, u) values ('p2', '7800000000002', 'Leche', 900, 1);
update productos set pre = 1200, u = u + 1 where id = 'p1';
select prueba.ok(exists (select 1 from pos_botones where id = 'b2') and exists (select 1 from prov_facturas where id = 'f1')
                 and exists (select 1 from productos where id = 'p2') and (select pre from productos where id = 'p1') = 1200,
                 'administrador: crea botones, facturas y productos y cambia precios');

-- 5. Pases que no sirven
select pg_temp.pase('no-es-un-pase');
select prueba.falla($$update pos_botones set pre = 2, u = u + 1 where id = 'b1'$$, 'un pase inventado no es administrador', 'Solo un administrador');
select pg_temp.pase(:'potro');
select prueba.falla($$update pos_botones set pre = 2, u = u + 1 where id = 'b1'$$, 'el pase de un administrador de otro negocio no sirve', 'Solo un administrador');

-- 6. Las funciones de la base no pasan por la regla (pos_cobrar descuenta el stock aunque venda un empleado)
select pg_temp.pase(:'pv');
select pos_cobrar(format('{"id":"v1","medio":"efectivo","us":"ven","pase":"%s","items":[{"pid":"p1","pre":1200,"cant":2,"nom":"Pan"}]}', :'pv')::jsonb);
select prueba.ok((select stock from productos where id = 'p1') = 13, 'una venta de un empleado descuenta el stock igual');

-- 7. Modo estricto: sin el encabezado se trata como empleado
reset role;
update seguridad_ajustes set admin_estricto = true where id = 1;
set role authenticated;
select prueba.como('ar@prueba.cl');
select pg_temp.sin_pase();
select prueba.ok(quien_escribe() = 'empleado', 'estricto: sin pase = empleado');
select prueba.falla($$update pos_botones set pre = 3, u = u + 1 where id = 'b1'$$, 'estricto: una app sin pase ya no cambia la configuración', 'Solo un administrador');
update productos set pre = 5, u = u + 1 where id = 'p1';
select prueba.ok((select pre from productos where id = 'p1') = 1200, 'estricto: una app sin pase no cambia precios');
select pg_temp.pase(:'pa');
update pos_botones set pre = 600, u = u + 1 where id = 'b1';
select prueba.ok((select pre from pos_botones where id = 'b1') = 600, 'estricto: con el pase del administrador sí');
reset role;
update seguridad_ajustes set admin_estricto = false where id = 1;
