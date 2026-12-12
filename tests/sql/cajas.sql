-- Pruebas de varias cajas: cada una con su turno, su cuadre y su cierre (escenario "cajas").
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('k@prueba.cl'), ('k2@prueba.cl');
select admin_alta_negocio('Tres Cajas', 'k@prueba.cl', array['pos']);
select admin_alta_negocio('Vecino', 'k2@prueba.cl', array['pos']);
do $$
declare n text := (select id from negocios where nombre = 'Tres Cajas');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values
    (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1),
    (n, 'ven', 'Vero Vende', 'empleado', pin_hash('ven', '5555'), 1),
    (n, 'pep', 'Pepe', 'empleado', pin_hash('pep', '7777'), 1);
end $$;

set role authenticated;
select prueba.como('k@prueba.cl');
select usuario_entrar('adm', '1234')->>'pase' as pa \gset
select usuario_entrar('ven', '5555')->>'pase' as pv \gset

-- 1. Cajas con nombre (solo administrador)
select prueba.ok((select jsonb_array_length(pos_caja()->'cajas')) = 1 and pos_caja()->>'nom' = 'Caja 1',
                 'al comienzo hay una sola caja: "Caja 1" (la principal)');
select prueba.falla($$select pos_caja_guardar('{"us":"ven","pase":"$$ || :'pv' || $$","nom":"Caja 2"}')$$,
                    'un vendedor no puede crear cajas', 'administrador');
select pos_caja_guardar(jsonb_build_object('us', 'adm', 'pase', :'pa', 'id', 'k2', 'nom', 'Caja 2'));
select pos_caja_guardar(jsonb_build_object('us', 'adm', 'pase', :'pa', 'id', 'k3', 'nom', 'Caja 3'));
select prueba.falla($$select pos_caja_guardar(jsonb_build_object('us', 'adm', 'id', 'k4', 'nom', ' caja 2 '))$$,
                    'no se repiten nombres de caja', 'Ya existe');
select prueba.ok((select string_agg(x->>'nom', ',') from jsonb_array_elements(pos_caja()->'cajas') x) = 'Caja 1,Caja 2,Caja 3',
                 'admin crea Caja 2 y Caja 3; la lista sale en orden');
select prueba.falla($$insert into pos_cajas (id, nom) values ('kx', 'Directo')$$, 'no se escriben cajas directo', 'permission denied');
select pos_caja_guardar(jsonb_build_object('us', 'adm', 'id', 'principal', 'nom', 'Mesón'));
select prueba.ok(pos_caja()->>'nom' = 'Mesón', 'la Caja 1 se puede renombrar');
select prueba.falla($$select pos_caja_guardar(jsonb_build_object('us', 'adm', 'id', 'principal', 'del', true))$$,
                    'la caja principal no se puede quitar', 'no se puede quitar');

-- 2. Ventas en tres cajas al mismo tiempo
select pos_cobrar('{"id":"a1","us":"ven","us_nom":"Vero Vende","items":[{"nom":"A","pre":1000,"cant":1}]}');      -- sin caja → principal
select pos_cobrar('{"id":"a2","caja":"k2","us":"pep","us_nom":"Pepe","items":[{"nom":"B","pre":2000,"cant":1}]}');
select pos_cobrar('{"id":"a3","caja":"k2","us":"ven","us_nom":"Vero Vende","items":[{"nom":"C","pre":500,"cant":2}]}');
select pos_cobrar('{"id":"a4","caja":"k3","us":"pep","us_nom":"Pepe","medio":"debito","items":[{"nom":"D","pre":7000,"cant":1}]}');
select prueba.ok((select caja from ventas where id = 'a1') = 'principal' and (select caja from ventas where id = 'a2') = 'k2',
                 'cada venta guarda su caja (sin caja = la principal)');
select prueba.ok((pos_caja('k2')->'abierta'->>'total')::numeric = 3000 and (pos_caja('k2')->'abierta'->>'ventas')::int = 2,
                 'Caja 2 ve solo sus ventas: 2 por $3.000');
select prueba.ok((pos_caja()->'abierta'->>'total')::numeric = 1000, 'la principal ve solo la suya');
select prueba.ok((select sum((x->'abierta'->>'total')::numeric) from jsonb_array_elements(pos_caja()->'cajas') x) = 11000,
                 'resumen del administrador: las 3 cajas suman $11.000');
select prueba.ok(jsonb_array_length(pos_caja('k2')->'abierta'->'por_vendedor') = 2
                 and pos_caja('k2')->'abierta'->'por_vendedor'->0->>'nom' = 'Pepe',
                 'el turno muestra cuánto vendió cada vendedor');
select prueba.falla($$select pos_caja_guardar(jsonb_build_object('us', 'adm', 'id', 'k3', 'del', true))$$,
                    'no se quita una caja con turno abierto', 'turno abierto');

-- 3. Cerrar la Caja 2 no toca las otras
select pos_cerrar('{"id":"z2","caja":"k2","fondo":5000,"contado":8000,"us":"pep","us_nom":"Pepe"}') as z2 \gset
select prueba.ok((:'z2'::jsonb->>'total')::numeric = 3000 and (:'z2'::jsonb->>'diferencia')::numeric = 0
                 and :'z2'::jsonb->>'caja' = 'k2' and :'z2'::jsonb->>'caja_nom' = 'Caja 2',
                 'cierre de la Caja 2: $3.000, fondo 5.000 + efectivo 3.000 = 8.000 (cuadra)');
select prueba.ok((select count(*) from ventas where cierre_id is null) = 2, 'las ventas de las otras cajas siguen abiertas');
select prueba.ok((pos_caja()->'abierta'->>'total')::numeric = 1000 and (pos_caja('k3')->'abierta'->>'total')::numeric = 7000,
                 'la principal y la Caja 3 conservan su turno');
select prueba.ok((pos_caja('k2')->'ultimo'->>'deja')::numeric = 5000 and (pos_caja('k2')->'abierta'->>'ventas')::int = 0,
                 'la Caja 2 parte de nuevo y recuerda su fondo');
select prueba.ok(pos_caja()->'ultimo' = 'null'::jsonb, 'la principal aún no tiene cierres');

-- 4. Devolución: se anula en la Caja 3 una venta ya cerrada de la Caja 2 → sale plata de la Caja 3
select pos_anular('a3', 'adm', 'Devuelve', :'pa', 'k3');
select prueba.ok((pos_caja('k3')->'abierta'->>'devoluciones_efectivo')::numeric = 1000
                 and (pos_caja('k2')->'abierta'->>'devoluciones')::int = 0,
                 'la devolución cuenta en la caja donde se anuló (Caja 3), no en la Caja 2');
select pos_cerrar('{"id":"z3","caja":"k3","fondo":2000,"contado":1000}') as z3 \gset
select prueba.ok((:'z3'::jsonb->>'esperado')::numeric = 1000, 'cierre Caja 3: fondo 2.000 + efectivo 0 − devolución 1.000 = 1.000');
select prueba.ok((select total from pos_cierres where id = 'z2') = 3000, 'el cierre anterior de la Caja 2 no cambia');
select pos_anular('a1', 'adm', 'Error', :'pa');
select prueba.ok((select anul_caja from ventas where id = 'a1') = 'principal', 'anular sin indicar caja: queda en la caja de la venta');
select pos_cerrar('{"id":"z1","contado":0}');
select prueba.ok((select (detalle->>'anuladas')::int from pos_cierres where id = 'z1') = 1
                 and (select total from pos_cierres where id = 'z1') = 0,
                 'cierre de la principal: la venta anulada del turno no suma plata');

-- 5. Otro negocio no ve ni toca estas cajas
select prueba.como('k2@prueba.cl');
select prueba.ok((select count(*) from pos_cajas) = 0 and jsonb_array_length(pos_caja()->'cajas') = 1,
                 'otro negocio no ve las cajas de este');
reset role;
select prueba.ok((select count(*) from pos_cajas) = 3, 'en la base quedan 3 filas de cajas (Mesón, Caja 2, Caja 3)');

-- 6. IVA: producto exento (cigarros) y afecto; el descuento se reparte en proporción
set role authenticated; select prueba.como('k@prueba.cl');
reset role;
insert into productos (negocio_id, id, nom, pre, stock, u, exento)
values ((select id from negocios where nombre = 'Tres Cajas'), 'cig', 'Cigarros', 4000, 10, 1, true),
       ((select id from negocios where nombre = 'Tres Cajas'), 'beb', 'Bebida', 1000, 10, 1, false);
set role authenticated; select prueba.como('k@prueba.cl');
select pos_cobrar('{"id":"iva1","caja":"k2","items":[{"pid":"cig","pre":4000,"cant":1},{"pid":"beb","pre":1000,"cant":1}]}') as r1 \gset
select prueba.ok((:'r1'::jsonb->>'exento')::numeric = 4000 and (select exento from ventas where id = 'iva1') = 4000,
                 'IVA: la venta guarda la parte exenta ($4.000 de cigarros) y la devuelve');
select prueba.ok((select string_agg(exento::text, ',' order by n) from venta_items where venta_id = 'iva1') = 'true,false',
                 'IVA: cada línea queda marcada exenta o afecta según el producto');
select pos_cobrar('{"id":"iva2","caja":"k2","descuento":500,"items":[{"pid":"cig","pre":4000,"cant":1},{"pid":"beb","pre":1000,"cant":1}]}');
select prueba.ok((select exento from ventas where id = 'iva2') = 4000 * 4500 / 5000,
                 'IVA: con descuento, lo exento baja en proporción (4.000 × 4.500 / 5.000 = 3.600)');
select pos_cobrar('{"id":"iva3","caja":"k2","items":[{"pid":"cig","pre":4000,"cant":1,"exento":false},{"nom":"Rápida","pre":300,"cant":1,"exento":true}]}');
select prueba.ok((select exento from ventas where id = 'iva3') = 4300,
                 'IVA: manda el producto (no la app); en venta rápida sin producto se usa lo que envía la app');
select prueba.ok((pos_caja('k2')->'abierta'->>'exento')::numeric = 4000 + 3600 + 4300, 'IVA: el turno suma lo exento de la caja');
select prueba.ok((pos_resumen((now() at time zone 'America/Santiago')::date)->>'exento')::numeric >= 11900, 'IVA: el informe del día trae lo exento');
reset role;

-- 7. Pack (precio de pack de las Guías en la Caja): descuenta cant × pack del stock y la anulación lo devuelve
select admin_licencia((select id from negocios where nombre = 'Tres Cajas'), 'inventario', null, true);
insert into productos (negocio_id, id, nom, pre, stock, u)
values ((select id from negocios where nombre = 'Tres Cajas'), 'coca', 'Coca-Cola 3L', 2690, 20, 1);
set role authenticated; select prueba.como('k@prueba.cl');
select pos_cobrar('{"id":"pk1","caja":"k2","items":[{"pid":"coca","nom":"Coca-Cola 3L (pack x6)","pre":16140,"cant":2,"pack":6},{"pid":"coca","pre":2690,"cant":1}]}') as rp \gset
select prueba.ok((:'rp'::jsonb->>'total')::numeric = 2 * 16140 + 2690, 'pack: 2 packs de $16.140 + 1 unidad = $34.970');
select prueba.ok((select stock from productos where id = 'coca') = 20 - 2 * 6 - 1, 'pack: descuenta 2 × 6 + 1 = 13 unidades del stock (quedan 7)');
select prueba.ok((select string_agg(pack::text || ':' || trim_scale(cant)::text, ',' order by n) from venta_items where venta_id = 'pk1') = '6:2,1:1',
                 'pack: la línea guarda las unidades del pack y la cantidad de packs');
select pos_anular('pk1', 'adm', 'Prueba pack', :'pa', 'k2');
select prueba.ok((select stock from productos where id = 'coca') = 20, 'pack: al anular vuelven las 13 unidades al stock');
select prueba.falla($$select pos_cobrar('{"id":"pk2","items":[{"pid":"coca","pre":1,"cant":1,"pack":0}]}')$$,
                    'pack: no acepta un pack de 0 unidades', 'pack');
reset role;

-- 8. Otros códigos de un producto (mismo stock, otro precio y otras unidades)
reset role;
update productos set cod = '7801610000014', u = u + 1000 where id = 'coca';
set role authenticated; select prueba.como('k@prueba.cl');
select pos_codigo_guardar(jsonb_build_object('us', 'adm', 'pase', :'pa', 'cod', '7801610000021', 'pid', 'coca', 'nom', 'Pack x6', 'pre', 15900, 'cant', 6));
select prueba.ok((select pid || ':' || pre || ':' || cant from producto_codigos where cod = '7801610000021') = 'coca:15900:6',
                 'códigos: el admin agrega al producto un código de pack ($15.900, descuenta 6)');
select prueba.falla($$select pos_codigo_guardar(jsonb_build_object('us', 'ven', 'pase', '$$ || :'pv' || $$', 'cod', '111', 'pid', 'coca', 'pre', 1))$$,
                    'códigos: un vendedor no puede agregar códigos');
select prueba.falla($$select pos_codigo_guardar(jsonb_build_object('us', 'adm', 'pase', '$$ || :'pa' || $$', 'cod', '7801610000014', 'pid', 'beb', 'pre', 1))$$,
                    'códigos: no se puede usar el código principal de otro producto', 'código principal');
select prueba.falla($$select pos_codigo_guardar(jsonb_build_object('us', 'adm', 'pase', '$$ || :'pa' || $$', 'cod', '7801610000021', 'pid', 'beb', 'pre', 1))$$,
                    'códigos: un código no puede estar en dos productos', 'ya está en');
select prueba.falla($$select pos_codigo_guardar(jsonb_build_object('us', 'adm', 'pase', '$$ || :'pa' || $$', 'cod', '999', 'pid', 'coca', 'pre', 1, 'cant', 0))$$,
                    'códigos: las unidades deben ser 1 o más');
select prueba.falla($$select pos_codigo_guardar(jsonb_build_object('us', 'adm', 'pase', '$$ || :'pa' || $$', 'cod', '999', 'pid', 'no-existe', 'pre', 1))$$,
                    'códigos: el producto debe existir', 'no existe');
select prueba.falla($$insert into producto_codigos (cod, pid, pre) values ('x', 'coca', 1)$$, 'códigos: la app no puede escribir la tabla directo');
-- Vender con el código del pack descuenta 6 del mismo stock
select stock as st0 from productos where id = 'coca' \gset
select pos_cobrar('{"id":"cx1","caja":"k2","items":[{"pid":"coca","cod":"7801610000021","nom":"Coca-Cola 3L (Pack x6)","pre":15900,"cant":1,"pack":6}]}');
select prueba.ok((select stock from productos where id = 'coca') = :st0 - 6, 'códigos: vender el código del pack descuenta 6 del mismo producto');
select pos_codigo_guardar(jsonb_build_object('us', 'adm', 'pase', :'pa', 'cod', '7801610000021', 'pid', 'coca', 'nom', 'Pack x6', 'pre', 16500, 'cant', 6));
select prueba.ok((select pre from producto_codigos where cod = '7801610000021') = 16500, 'códigos: se puede cambiar el precio');
select pos_codigo_guardar(jsonb_build_object('us', 'adm', 'pase', :'pa', 'cod', '7801610000021', 'del', true));
select prueba.ok((select del from producto_codigos where cod = '7801610000021'), 'códigos: se puede quitar');
select pos_codigo_guardar(jsonb_build_object('us', 'adm', 'pase', :'pa', 'cod', '7801610000021', 'pid', 'beb', 'pre', 900, 'cant', 1));
select prueba.ok((select pid from producto_codigos where cod = '7801610000021') = 'beb', 'códigos: un código quitado se puede usar en otro producto');
select prueba.como('k2@prueba.cl');
select prueba.ok((select count(*) from producto_codigos) = 0, 'códigos: otro negocio no los ve');
reset role;

-- 9. Otros códigos con solo Inventario (sin Caja) y sin ninguna de las dos
reset role;
insert into auth.users (email) values ('inv@prueba.cl'), ('gui@prueba.cl');
select admin_alta_negocio('Solo Bodega', 'inv@prueba.cl', array['inventario']);
select admin_alta_negocio('Solo Guías', 'gui@prueba.cl', array['guias']);
insert into usuarios (negocio_id, id, nom, rol, h, u) values
  ((select id from negocios where nombre = 'Solo Bodega'), 'bod', 'Bodeguero', 'admin', pin_hash('bod', '1111'), 1),
  ((select id from negocios where nombre = 'Solo Guías'), 'gad', 'Guía Admin', 'admin', pin_hash('gad', '2222'), 1);
insert into productos (negocio_id, id, nom, pre, stock, u)
values ((select id from negocios where nombre = 'Solo Bodega'), 'arroz', 'Arroz 1 kg', 1500, 10, 1),
       ((select id from negocios where nombre = 'Solo Guías'), 'agua', 'Agua 1,5 L', 800, 10, 1);
set role authenticated; select prueba.como('inv@prueba.cl');
select usuario_entrar('bod', '1111')->>'pase' as pb \gset
select pos_codigo_guardar(jsonb_build_object('us', 'bod', 'pase', :'pb', 'cod', '17800000000011', 'pid', 'arroz', 'nom', 'Saco x10', 'pre', 14000, 'cant', 10));
select prueba.ok((select cant from producto_codigos where cod = '17800000000011') = 10, 'códigos: con solo Inventario también se pueden agregar');
select prueba.como('gui@prueba.cl');
select usuario_entrar('gad', '2222')->>'pase' as pg \gset
select prueba.falla($$select pos_codigo_guardar(jsonb_build_object('us', 'gad', 'pase', '$$ || :'pg' || $$', 'cod', '111', 'pid', 'agua', 'pre', 1))$$,
                    'códigos: sin Caja ni Inventario no se pueden agregar', 'activos');
reset role;

-- 10. Ingresos y egresos de efectivo (pago a proveedor, retiro con autorización de admin, ingreso)
set role authenticated; select prueba.como('k@prueba.cl');
select pos_caja_mov('{"id":"m1","caja":"k9","motivo":"ingreso","monto":10000,"nota":"Sencillo","us":"ven","us_nom":"Vero Vende"}');
select prueba.ok((select tipo from caja_movs where id = 'm1') = 'ingreso', 'movimientos: un vendedor registra un ingreso de efectivo');
select prueba.falla($$select pos_caja_mov('{"id":"m2","caja":"k9","motivo":"proveedor","monto":3000,"us":"ven"}')$$,
                    'movimientos: el pago a proveedor pide el proveedor', 'proveedor');
select pos_caja_mov('{"id":"m2","caja":"k9","motivo":"proveedor","monto":3000,"proveedor":"Distribuidora Sur","us":"ven","us_nom":"Vero Vende"}');
select prueba.ok((select tipo || ':' || proveedor from caja_movs where id = 'm2') = 'egreso:Distribuidora Sur', 'movimientos: pago a proveedor = egreso con su proveedor');
select prueba.falla($$select pos_caja_mov('{"id":"m3","caja":"k9","motivo":"retiro","monto":2000,"us":"ven"}')$$,
                    'movimientos: un vendedor no retira sin autorización', 'autorización');
select prueba.falla($$select pos_caja_mov('{"id":"m3","caja":"k9","motivo":"retiro","monto":2000,"us":"ven","aut":"pep"}')$$,
                    'movimientos: otro vendedor no puede autorizar un retiro', 'autorización');
select pos_caja_mov('{"id":"m3","caja":"k9","motivo":"retiro","monto":2000,"us":"ven","us_nom":"Vero Vende","aut":"adm"}');
select prueba.ok((select aut_nom from caja_movs where id = 'm3') = 'Ana Admin', 'movimientos: retiro autorizado por un administrador');
select pos_caja_mov(jsonb_build_object('id', 'm4', 'caja', 'k9', 'motivo', 'retiro', 'monto', 1000, 'us', 'ven', 'aut_pase', :'pa'));
select prueba.ok((select aut from caja_movs where id = 'm4') = 'adm', 'movimientos: retiro autorizado con el pase del administrador');
select prueba.ok((pos_caja_mov('{"id":"m1","caja":"k9","motivo":"ingreso","monto":99,"us":"ven"}')->>'repetido')::boolean
                 and (select count(*) from caja_movs where id = 'm1') = 1 and (select monto from caja_movs where id = 'm1') = 10000,
                 'movimientos: reenviar el mismo id no lo duplica ni lo cambia');
select prueba.falla($$select pos_caja_mov('{"id":"m5","caja":"k9","motivo":"ingreso","monto":0,"us":"ven"}')$$,
                    'movimientos: el monto debe ser mayor que cero', 'mayor que cero');
select prueba.falla($$insert into caja_movs (id, negocio_id, tipo, motivo, monto) values ('mx', mi_negocio(), 'ingreso', 'ingreso', 1)$$,
                    'movimientos: no se escriben directo', 'permission denied');
select prueba.ok((pos_caja('k9')->'abierta'->>'ingresos')::numeric = 10000 and (pos_caja('k9')->'abierta'->>'egresos')::numeric = 6000
                 and jsonb_array_length(pos_caja('k9')->'abierta'->'movs') = 4 and (pos_caja('k9')->'abierta'->>'proveedores')::numeric = 3000,
                 'movimientos: el turno suma ingresos $10.000 y egresos $6.000 (proveedor $3.000)');
select prueba.ok(exists (select 1 from jsonb_array_elements(pos_caja()->'cajas') x where x->>'id' = 'k9'),
                 'movimientos: una caja con solo movimientos aparece en el resumen del admin');
select prueba.falla($$select pos_caja_mov_anular('{"id":"m4","us":"ven"}')$$, 'movimientos: un vendedor no anula', 'administrador');
select pos_caja_mov_anular(jsonb_build_object('id', 'm4', 'us', 'adm', 'pase', :'pa'));
select prueba.ok((select anulado from caja_movs where id = 'm4') and (pos_caja('k9')->'abierta'->>'egresos')::numeric = 5000,
                 'movimientos: el admin anula uno y deja de contar');
select pos_cobrar('{"id":"a9","caja":"k9","us":"ven","us_nom":"Vero Vende","items":[{"nom":"E","pre":4000,"cant":1}]}');
select pos_cerrar('{"id":"z9","caja":"k9","fondo":1000,"contado":10000,"us":"ven","us_nom":"Vero Vende"}') as z9 \gset
select prueba.ok((:'z9'::jsonb->>'esperado')::numeric = 10000 and (:'z9'::jsonb->>'diferencia')::numeric = 0
                 and (:'z9'::jsonb->>'ingresos')::numeric = 10000 and (:'z9'::jsonb->>'egresos')::numeric = 5000,
                 'movimientos: cierre = fondo 1.000 + ventas 4.000 + ingresos 10.000 − egresos 5.000 = 10.000 (cuadra)');
select prueba.ok((select count(*) from caja_movs where caja = 'k9' and cierre_id = 'z9') = 4
                 and jsonb_array_length(:'z9'::jsonb->'detalle'->'movs') = 3,
                 'movimientos: quedan en el cierre (el detalle lista los 3 vigentes)');
select prueba.falla($$select pos_caja_mov_anular(jsonb_build_object('id', 'm1', 'us', 'adm'))$$,
                    'movimientos: no se anula uno de un turno ya cerrado', 'cierre');
select prueba.ok((pos_caja('k9')->'abierta'->>'ingresos')::numeric = 0, 'movimientos: el turno nuevo parte sin ingresos ni egresos');
select prueba.como('k2@prueba.cl');
select prueba.ok((select count(*) from caja_movs) = 0, 'movimientos: otro negocio no los ve');
reset role;

-- 11. No sale más efectivo del que hay en la caja
set role authenticated; select prueba.como('k@prueba.cl');
select prueba.ok(pesos(1234567) = '$1.234.567' and pesos(0) = '$0', 'pesos: $1.234.567');
select prueba.falla($$select pos_caja_mov('{"id":"e1","caja":"k8","motivo":"proveedor","monto":100000,"proveedor":"San Francisco","us":"adm"}')$$,
                    'efectivo: sin plata en la caja no se paga a un proveedor', 'No hay suficiente efectivo en la caja: hay $0');
select prueba.falla($$select pos_caja_mov('{"id":"e1","caja":"k8","motivo":"retiro","monto":1,"us":"adm"}')$$,
                    'efectivo: sin plata en la caja no se retira', 'suficiente efectivo');
select pos_caja_mov('{"id":"e2","caja":"k8","motivo":"ingreso","monto":10000,"us":"adm"}');
select pos_cobrar('{"id":"e3","caja":"k8","us":"ven","items":[{"nom":"X","pre":5000,"cant":1}]}');
select pos_cobrar('{"id":"e4","caja":"k8","us":"ven","medio":"debito","items":[{"nom":"Y","pre":9000,"cant":1}]}');
select prueba.ok((pos_caja('k8')->>'en_caja')::numeric = 15000, 'efectivo: en caja = ingreso 10.000 + venta en efectivo 5.000 (el débito no cuenta)');
select prueba.falla($$select pos_caja_mov('{"id":"e5","caja":"k8","motivo":"proveedor","monto":15001,"proveedor":"P","us":"adm"}')$$,
                    'efectivo: no se saca ni un peso más de lo que hay', 'hay $15.000');
select pos_caja_mov('{"id":"e5","caja":"k8","motivo":"proveedor","monto":15000,"proveedor":"P","us":"adm"}');
select prueba.ok((pos_caja('k8')->>'en_caja')::numeric = 0, 'efectivo: se puede sacar justo lo que hay');
select prueba.falla($$select pos_caja_mov_anular(jsonb_build_object('id', 'e2', 'us', 'adm', 'pase', '$$ || :'pa' || $$'))$$,
                    'efectivo: no se anula un ingreso si la caja quedaría bajo cero', 'menos de $0');
select pos_caja_mov('{"id":"e6","caja":"k8","motivo":"retiro","monto":3000,"us":"adm","sin_red":true}');
select prueba.ok((select count(*) from caja_movs where id = 'e6') = 1, 'efectivo: lo registrado sin internet se acepta igual (la plata ya salió)');
select pos_cerrar('{"id":"z8","caja":"k8","fondo":0,"contado":0,"deja":0,"us":"adm"}');
select pos_cerrar('{"id":"z9b","caja":"k9","fondo":0,"contado":0,"deja":0,"us":"adm"}');
-- lo que se deja al cerrar es el fondo del turno siguiente
select pos_cobrar('{"id":"e7","caja":"k7","us":"ven","items":[{"nom":"Z","pre":8000,"cant":1}]}');
select pos_cerrar('{"id":"z7","caja":"k7","fondo":0,"contado":8000,"deja":5000,"us":"adm"}');
select prueba.ok((pos_caja('k7')->>'en_caja')::numeric = 5000, 'efectivo: el turno nuevo parte con lo que se dejó en el cierre');
select prueba.falla($$select pos_caja_mov('{"id":"e8","caja":"k7","motivo":"retiro","monto":6000,"us":"adm"}')$$,
                    'efectivo: no se retira más que lo que se dejó', 'hay $5.000');
reset role;
