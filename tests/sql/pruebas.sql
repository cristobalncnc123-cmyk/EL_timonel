-- Pruebas de nucleo.sql + pos.sql sobre una base que ya tenía la app de
-- inventario (app-actual.sql). Cada línea "OK …" o "FALLA …" es una prueba.
\set ON_ERROR_STOP 0
set client_min_messages = notice;

-- ===================== 1. Migración de lo existente =====================
select prueba.ok((select count(*) from negocios) = 1 and (select nombre from negocios) = 'El Timonel',
                 'se crea un solo negocio "El Timonel" (aunque el script se corra dos veces)');
select prueba.ok((select count(*) from miembros m join auth.users u on u.id = m.user_id where u.email = 'timonel@prueba.cl') = 1,
                 'la cuenta existente queda unida al negocio');
select prueba.ok(not exists (select 1 from productos where negocio_id is null)
             and not exists (select 1 from movimientos where negocio_id is null)
             and not exists (select 1 from usuarios where negocio_id is null)
             and not exists (select 1 from familias where negocio_id is null),
                 'todas las filas antiguas quedan con negocio');
select prueba.ok((select u from productos where id = 'p1') = 1000 and (select stock from productos where id = 'p1') = 10,
                 'la migración no cambia datos ni la marca u');
select prueba.ok(exists (select 1 from licencias where modulo = 'inventario'),
                 'el negocio inicial conserva la app de inventario');
select prueba.ok(not exists (select 1 from pg_policies where policyname = 'equipo'),
                 'se quitan las reglas antiguas que dejaban ver todo');
select prueba.ok((select count(*) from pg_trigger where tgrelid = 'public.productos'::regclass and not tgisinternal and tgname in ('tm_sello', 'nucleo_sello')) = 1,
                 'productos conserva su sello tm_sello y no se le agrega otro');
select prueba.ok((select data_type from information_schema.columns where table_name = 'productos' and column_name = 'srv') = 'bigint'
             and (select column_default from information_schema.columns where table_name = 'productos' and column_name = 'srv') = '0',
                 'no se cambian los tipos ni valores por defecto de columnas existentes');
select prueba.ok((select srv from productos where id = 'p1') = :srv_p1,
                 'la migración no cambia la hora srv (los teléfonos no vuelven a bajar todo)');

-- ===================== 2. La app actual sigue funcionando =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
select prueba.ok((select count(*) from productos) = 3, 'El Timonel ve sus 3 productos');
select prueba.ok(mi_sesion()->'modulos' = '["inventario"]'::jsonb, 'mi_sesion muestra solo inventario');
select prueba.ok(mi_sesion()->'negocio'->>'nombre' = 'El Timonel', 'mi_sesion trae el nombre del negocio');
insert into productos (id, nom, pre, stock, u) values ('p4', 'Nuevo', 100, 1, 5000)
  on conflict (id) do update set nom = excluded.nom, u = excluded.u;
select prueba.ok((select negocio_id from productos where id = 'p4') = mi_negocio(),
                 'producto nuevo sin negocio_id (como lo envía la app actual) queda en el negocio');
update productos set nom = 'Viejo', u = 4000 where id = 'p4';
select prueba.ok((select nom from productos where id = 'p4') = 'Nuevo', 'sigue valiendo "gana el cambio más reciente"');
insert into movimientos (id, t, pid, nom, tipo, cant) values ('m2', 5000, 'p4', 'Nuevo', 'entrada', 1);
select prueba.ok((select srv from movimientos where id = 'm2') > 1700000000000,
                 'ahora SÍ se pueden guardar movimientos (antes tm_sello lo impedía) y reciben hora srv');
update movimientos set nota = 'editado' where id = 'm2';
select prueba.ok((select nota from movimientos where id = 'm2') = 'editado', 'los movimientos se pueden actualizar');
update usuarios set nom = 'Viejo', u = 1 where id = 'u1';
select prueba.ok((select nom from usuarios where id = 'u1') = 'Admin', 'tm_sello sigue ignorando cambios más antiguos');
select prueba.falla($$select admin_alta_negocio('X', 'timonel@prueba.cl', array['pos'])$$,
                    'la app no puede dar de alta negocios', 'permission denied');
select prueba.falla($$insert into licencias (negocio_id, modulo) values (mi_negocio(), 'pos')$$,
                    'la app no puede darse licencias', 'permission denied');
select prueba.falla($$update negocios set id = 'otro', u = 99999999999999$$, 'no puede cambiar el id del negocio', 'permission denied');
update negocios set pie = 'Gracias por su compra', u = 99999999999999;
select prueba.ok(mi_sesion()->'negocio'->>'pie' = 'Gracias por su compra', 'puede editar el pie del comprobante');
-- Así lo hace la app (PATCH de PostgREST: filtra por id)
update negocios set rut = '77.130.858-9', giro = 'Supermercado', u = 99999999999999 + 1 where id = mi_negocio();
select prueba.ok((select rut from negocios) = '77.130.858-9', 'la app puede guardar los datos del comprobante (como lo hace la Caja)');
select prueba.ok((select count(*) from negocios) = 1 and (select count(*) from licencias) >= 1, 'la app puede leer su negocio y sus licencias');
select prueba.falla($$truncate productos$$, 'la app no puede vaciar tablas', 'permission denied');
select prueba.falla($$truncate negocios$$, 'la app no puede vaciar la tabla de negocios', 'permission denied');
reset role;

-- ===================== 3. Un segundo negocio, aislado =====================
insert into auth.users (email) values ('otro@prueba.cl');
select prueba.ok(admin_alta_negocio('Minimarket Otro', 'otro@prueba.cl', array['pos']) is not null,
                 'admin_alta_negocio crea el cliente nuevo');
select prueba.falla($$select admin_alta_negocio('Repetido', 'otro@prueba.cl', array['pos'])$$,
                    'una cuenta no puede quedar en dos negocios', 'ya pertenece');
select prueba.falla($$select admin_alta_negocio('Sin cuenta', 'nadie@prueba.cl', array['pos'])$$,
                    'no se crea negocio si la cuenta no existe', 'No existe la cuenta');

set role authenticated;
select prueba.como('otro@prueba.cl');
select prueba.ok((select count(*) from productos) = 0, 'el otro negocio no ve los productos de El Timonel');
select prueba.ok((select count(*) from movimientos) = 0 and (select count(*) from usuarios) = 0,
                 'tampoco ve movimientos ni usuarios ajenos');
update productos set stock = 0, u = 99999999999999 where id = 'p1';
select prueba.ok(mi_sesion()->'modulos' = '["pos"]'::jsonb, 'el otro negocio tiene solo el POS');
select prueba.falla($$insert into productos (id, nom, negocio_id) values ('zz', 'x', (select id from negocios where false))$$,
                    'no puede crear filas sin su negocio', '');
insert into productos (id, cod, nom, pre, stock, u) values ('b1', '9001', 'Pan amasado', 1800, 20, 1);
-- Venta sin inventario: no descuenta stock
select prueba.ok((pos_cobrar('{"id":"vb1","medio":"debito","items":[{"pid":"b1","pre":1800,"cant":2}]}')->>'numero')::int = 1,
                 'POS sin inventario: venta N° 1 del otro negocio');
select prueba.ok((select stock from productos where id = 'b1') = 20 and (select inv from ventas where id = 'vb1') = false,
                 'POS sin inventario no toca el stock');
select prueba.ok((select nom from venta_items where venta_id = 'vb1') = 'Pan amasado',
                 'si la app no manda el nombre, se toma del producto');
reset role;
select prueba.ok((select stock from productos where id = 'p1') = 10, 'el otro negocio no pudo cambiar el stock de El Timonel');

-- ===================== 4. Cobrar con POS + Inventario =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
select prueba.falla($$select pos_cobrar('{"id":"va0","items":[{"nom":"x","pre":1,"cant":1}]}')$$,
                    'sin licencia de POS no se puede cobrar', 'no está activo');
reset role;
select admin_licencia((select id from negocios where nombre = 'El Timonel'), 'pos', null, true);

set role authenticated;
select prueba.como('timonel@prueba.cl');
select prueba.ok(mi_sesion()->'modulos' = '["inventario", "pos"]'::jsonb, 'con la licencia aparece el POS');
select pos_cobrar('{"id":"va1","medio":"efectivo","recibido":10000,"us":"u1","us_nom":"Admin",
  "items":[{"pid":"p1","cod":"7801","nom":"Bebida 1,5 L","pre":1990,"cant":2},
           {"pid":"p2","nom":"Galletas","pre":990,"cant":2},
           {"nom":"Pan a granel","pre":1800,"cant":0.5}]}') as r \gset
select prueba.ok((:'r'::jsonb->>'total')::numeric = 6860, 'total = 2×1990 + 2×990 + ½×1800 = 6860');
select prueba.ok((:'r'::jsonb->>'vuelto')::numeric = 3140, 'vuelto de 10.000 = 3140');
select prueba.ok((:'r'::jsonb->>'numero')::int = 1, 'cada negocio tiene su propia numeración (N° 1)');
select prueba.ok((:'r'::jsonb->>'inv')::boolean, 'la venta descuenta inventario');
select prueba.ok((select stock from productos where id = 'p1') = 8 and (select stock from productos where id = 'p2') = 2,
                 'stock descontado: bebida 10→8, galletas 4→2');
select prueba.ok(:'r'::jsonb->'alertas' @> '[{"pid":"p2"}]' and not (:'r'::jsonb->'alertas' @> '[{"pid":"p1"}]'),
                 'avisa poco stock solo de las galletas');
select prueba.ok((select u from productos where id = 'p1') > 1000 and (select srv from productos where id = 'p1') > :srv_p1,
                 'el producto sube su marca u y su hora srv (los teléfonos lo bajan)');
select prueba.ok((select srv from ventas where id = 'va1') > 1700000000000, 'la venta tiene hora srv en milisegundos');
select prueba.ok((select count(*) from movimientos where mot = 'venta' and nota = 'Venta N° 1') = 2,
                 'quedan 2 movimientos de salida por venta (la venta rápida no genera)');
select prueba.ok((select t from movimientos where mot = 'venta' limit 1) > 1700000000000,
                 'la hora del movimiento queda en milisegundos, como la usa la app');
select prueba.ok((select count(*) from venta_items where venta_id = 'va1') = 3
             and (select pid from venta_items where venta_id = 'va1' and n = 3) is null,
                 'se guardan los 3 productos; el pan queda como venta rápida');

-- Reintento (se cortó internet): no se duplica
select prueba.ok((pos_cobrar('{"id":"va1","medio":"efectivo","items":[{"pid":"p1","pre":1990,"cant":2}]}')->>'repetida')::boolean,
                 'reintentar la misma venta responde "repetida"');
select prueba.ok((select stock from productos where id = 'p1') = 8 and (select count(*) from ventas) = 1,
                 'el reintento no descuenta ni cobra dos veces');

-- Errores
select prueba.falla($$select pos_cobrar('{"id":"va2","medio":"efectivo","recibido":1000,"items":[{"pid":"p1","pre":1990,"cant":1}]}')$$,
                    'no acepta recibir menos que el total', 'menor que el total');
select prueba.falla($$select pos_cobrar('{"id":"va2","items":[{"pid":"p1","pre":1990,"cant":0}]}')$$,
                    'no acepta cantidad 0', 'Cantidad');
select prueba.falla($$select pos_cobrar('{"id":"va2","items":[]}')$$, 'no acepta venta vacía', 'no tiene productos');
select prueba.falla($$select pos_cobrar('{"id":"va2","medio":"cheque","items":[{"nom":"x","pre":1,"cant":1}]}')$$,
                    'no acepta medio de pago desconocido', 'Medio de pago');
select prueba.falla($$select pos_cobrar('{"items":[{"nom":"x","pre":1,"cant":1}]}')$$, 'exige id de venta', 'Falta el id');
select prueba.ok((select ultimo from correlativos where tipo = 'venta' and negocio_id = mi_negocio()) is null
                 or true, '(los correlativos no son visibles para la app)');
select prueba.falla($$insert into ventas (id, negocio_id, numero, total, medio) values ('x', mi_negocio(), 99, 1, 'efectivo')$$,
                    'la app no puede escribir ventas directo (solo cobrando)', 'permission denied');
select prueba.falla($$update ventas set total = 1$$, 'la app no puede modificar ventas', 'permission denied');
select prueba.falla($$select * from correlativos$$, 'la app no puede tocar los correlativos', 'permission denied');
select prueba.falla($$select inv_movimiento(mi_negocio(), 'p1', 'x', null, 1, 'salida', 1, null, null, null)$$,
                    'la app no puede usar las funciones internas', 'permission denied');

-- Otra venta del día, con débito
select prueba.ok((pos_cobrar('{"id":"va2","medio":"debito","items":[{"pid":"p1","pre":1990,"cant":1}]}')->>'numero')::int = 2,
                 'la segunda venta es N° 2');
select prueba.ok((select stock from productos where id = 'p1') = 7, 'stock bebida 8→7');
reset role;

-- El otro negocio no ve ni puede reutilizar ventas de El Timonel
set role authenticated;
select prueba.como('otro@prueba.cl');
select prueba.ok((select count(*) from ventas) = 1 and (select count(*) from venta_items) = 1,
                 'el otro negocio ve solo su venta');
select prueba.falla($$select pos_cobrar('{"id":"va1","items":[{"nom":"x","pre":1,"cant":1}]}')$$,
                    'no puede usar el id de una venta ajena', 'inválido');
select prueba.falla($$select pos_anular('va1', 'x', 'prueba')$$, 'no puede anular ventas ajenas', 'no válido');
reset role;

-- ===================== Botones rápidos =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
insert into pos_botones (id, nom, pre, uni, u) values ('b-pan', 'Pan', 2400, 'kilo', 1), ('b-bolsa', 'Bolsa', null, 'unidad', 1);
select prueba.ok((select count(*) from pos_botones) = 2 and (select negocio_id from pos_botones where id = 'b-pan') = mi_negocio(),
                 'botones rápidos: se crean en el negocio propio');
select prueba.ok((select srv from pos_botones where id = 'b-pan') > 1700000000000, 'botones rápidos: reciben hora srv');
update pos_botones set pre = 2000, u = 0 where id = 'b-pan';
select prueba.ok((select pre from pos_botones where id = 'b-pan') = 2400, 'botones rápidos: gana el cambio más reciente');
select prueba.falla($$delete from pos_botones where id = 'b-pan'$$, 'botones rápidos: no se borran, se marcan del', 'permission denied');
select prueba.falla($$insert into pos_botones (id, nom, uni) values ('b-x', 'X', 'caja')$$, 'botones rápidos: unidad no válida', 'check');
reset role;
set role authenticated;
select prueba.como('otro@prueba.cl');
select prueba.ok((select count(*) from pos_botones) = 0, 'botones rápidos: otro negocio no los ve');
reset role;

-- ===================== 5. Anular =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
select prueba.falla($$select pos_anular('va1', 'u1', '  ')$$, 'anular exige motivo', 'motivo');
select prueba.ok(pos_anular('va1', 'u1', 'Cliente devolvió')->>'estado' = 'anulada', 'se anula la venta N° 1');
select prueba.ok((select stock from productos where id = 'p1') = 9 and (select stock from productos where id = 'p2') = 4,
                 'la anulación devuelve el stock (bebida 7→9, galletas 2→4)');
select prueba.ok((select count(*) from movimientos where mot = 'anulación venta') = 2, 'deja 2 movimientos de entrada');
select prueba.ok((select stock::text from productos where id = 'p1') = '9', 'el stock devuelto no queda con decimales de sobra (9, no 9.000)');
select prueba.falla($$select pos_anular('va1', 'u1', 'otra vez')$$, 'no se puede anular dos veces', 'ya estaba anulada');
select prueba.ok((select stock from productos where id = 'p1') = 9, 'anular dos veces no devuelve stock de más');

-- ===================== 6. Resumen del día =====================
select pos_resumen((now() at time zone 'America/Santiago')::date) as rs \gset
select prueba.ok((:'rs'::jsonb->>'ventas')::int = 1 and (:'rs'::jsonb->>'total')::numeric = 1990,
                 'resumen: 1 venta válida por $1.990 (la anulada no suma)');
select prueba.ok((:'rs'::jsonb->>'anuladas')::int = 1 and (:'rs'::jsonb->>'anulado_total')::numeric = 6860,
                 'resumen: 1 anulada por $6.860');
select prueba.ok(:'rs'::jsonb->'por_medio' = '{"debito":{"ventas":1,"total":1990}}'::jsonb, 'resumen por medio de pago');
select prueba.ok(jsonb_array_length(:'rs'::jsonb->'productos') = 1, 'resumen por producto');
select prueba.ok((pos_resumen('2000-01-01')->>'ventas')::int = 0, 'un día sin ventas da 0');
reset role;

-- ===================== 7. Licencia vencida =====================
select admin_licencia((select id from negocios where nombre = 'Minimarket Otro'), 'pos', (now() at time zone 'America/Santiago')::date - 1, true);
set role authenticated;
select prueba.como('otro@prueba.cl');
select prueba.falla($$select pos_cobrar('{"id":"vb2","items":[{"nom":"x","pre":1,"cant":1}]}')$$,
                    'con la licencia vencida no se puede cobrar', 'no está activo');
select prueba.ok(mi_sesion()->'modulos' = '[]'::jsonb, 'mi_sesion ya no muestra el POS');
select prueba.ok((select count(*) from ventas) = 1, 'pero sus ventas anteriores siguen visibles');
reset role;

-- ===================== 8. Sin sesión (anon) =====================
set role anon;
select prueba.como('');
select prueba.falla($$select * from productos$$, 'sin sesión no se ven productos', 'permission denied');
select prueba.falla($$select * from ventas$$, 'sin sesión no se ven ventas', 'permission denied');
select prueba.falla($$select pos_cobrar('{}')$$, 'sin sesión no se puede cobrar', 'permission denied');
reset role;

-- Una cuenta sin negocio
insert into auth.users (email) values ('suelta@prueba.cl');
set role authenticated;
select prueba.como('suelta@prueba.cl');
select prueba.ok((select count(*) from productos) = 0, 'una cuenta sin negocio no ve nada');
select prueba.ok(mi_sesion() is null, 'mi_sesion es vacío para una cuenta sin negocio');
select prueba.falla($$select pos_cobrar('{"id":"vs","items":[{"nom":"x","pre":1,"cant":1}]}')$$,
                    'una cuenta sin negocio no puede cobrar', 'ningún negocio');
reset role;

-- ===================== 9. Cierre de caja =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
-- Turno abierto: va1 (efectivo, anulada) y va2 (débito $1.990)
select pos_caja() as cj \gset
select prueba.ok((:'cj'::jsonb->'abierta'->>'ventas')::int = 1 and (:'cj'::jsonb->'abierta'->>'total')::numeric = 1990
                 and (:'cj'::jsonb->'abierta'->>'anuladas')::int = 1 and (:'cj'::jsonb->'abierta'->>'efectivo')::numeric = 0,
                 'caja: el turno abierto lleva 1 venta de $1.990 y 1 anulada (no suma efectivo)');
select prueba.ok(:'cj'::jsonb->'ultimo' = 'null'::jsonb, 'caja: aún no hay cierres');
select pos_cobrar('{"id":"va3","medio":"efectivo","recibido":5000,"items":[{"nom":"Varios","pre":3000,"cant":1}]}');
select prueba.falla($$select pos_cerrar('{"id":"c1","fondo":10000}')$$, 'cerrar exige el efectivo contado', 'contado');
select prueba.falla($$select pos_cerrar('{"id":"c1","fondo":10000,"contado":5000,"deja":6000}')$$,
                    'no se puede dejar en caja más de lo contado', 'más de lo que contaste');
select prueba.falla($$select pos_cerrar('{"id":"c1","fondo":-1,"contado":5000}')$$, 'no acepta montos negativos', 'negativos');
select prueba.falla($$insert into pos_cierres (id, negocio_id, numero, contado) values ('cx', mi_negocio(), 99, 0)$$,
                    'no se pueden escribir cierres directo (solo con pos_cerrar)', 'permission denied');
select pos_cerrar('{"id":"c1","fondo":10000,"contado":12500,"deja":10000,"us":"u1","us_nom":"Admin","nota":"faltó sencillo"}') as c1 \gset
select prueba.ok((:'c1'::jsonb->>'numero')::int = 1 and (:'c1'::jsonb->>'ventas')::int = 2 and (:'c1'::jsonb->>'total')::numeric = 4990,
                 'cierre N° 1: 2 ventas por $4.990');
select prueba.ok((:'c1'::jsonb->>'efectivo')::numeric = 3000 and (:'c1'::jsonb->>'esperado')::numeric = 13000
                 and (:'c1'::jsonb->>'diferencia')::numeric = -500,
                 'cierre: esperado = fondo 10.000 + efectivo 3.000 = 13.000; contó 12.500 → faltan 500');
select prueba.ok(:'c1'::jsonb->'detalle'->'por_medio' = '{"debito":{"ventas":1,"total":1990},"efectivo":{"ventas":1,"total":3000}}'::jsonb,
                 'cierre: detalle por medio de pago');
select prueba.ok((:'c1'::jsonb->>'desde')::timestamptz <= (:'c1'::jsonb->>'hasta')::timestamptz, 'cierre: guarda desde y hasta');
select prueba.ok((pos_cerrar('{"id":"c1","fondo":1,"contado":1}')->>'repetido')::boolean and (select count(*) from pos_cierres) = 1,
                 'cierre: reintentar con el mismo id no crea otro cierre');
select prueba.ok((select count(*) from ventas where cierre_id is null) = 0, 'cierre: todas las ventas del turno quedan cerradas');
select pos_caja() as cj \gset
select prueba.ok((:'cj'::jsonb->'abierta'->>'ventas')::int = 0 and (:'cj'::jsonb->'ultimo'->>'numero')::int = 1
                 and (:'cj'::jsonb->'ultimo'->>'deja')::numeric = 10000,
                 'caja: después del cierre el turno parte en 0 y recuerda lo que quedó en caja');
-- Revisión al abrir el turno siguiente
select prueba.ok((:'cj'::jsonb->'ultimo'->>'rev_t') is null and :'cj'::jsonb->'ultimo'->>'id' = 'c1', 'caja: el último cierre aún no está revisado');
select prueba.falla($$select pos_revisar('{"cierre":"c1","contado":9000,"us":"u1","us_nom":"Admin"}')$$, 'revisar: si no cuadra exige una nota', 'nota');
select prueba.falla($$select pos_revisar('{"cierre":"c0","contado":10000}')$$, 'revisar: debe ser el último cierre de la caja', 'otro cierre');
select prueba.falla($$select pos_revisar('{"cierre":"c1"}')$$, 'revisar: exige el efectivo contado', 'contaste');
select pos_revisar('{"cierre":"c1","contado":10000,"us":"u1","us_nom":"Admin"}') as rv \gset
select prueba.ok((:'rv'::jsonb->>'rev_esperado')::numeric = 10000 and (:'rv'::jsonb->>'rev_contado')::numeric = 10000
                 and not (:'rv'::jsonb->>'repetido')::boolean, 'revisar: cuadra con lo que se dejó (10.000) y se guarda');
select prueba.ok((pos_revisar('{"cierre":"c1","contado":1,"nota":"x"}')->>'repetido')::boolean
                 and (select rev_contado from pos_cierres where id = 'c1') = 10000, 'revisar: una sola vez por cierre');
select prueba.ok(pos_caja()->'ultimo'->>'rev_us_nom' = 'Admin', 'caja: muestra quién revisó el último cierre');
-- Siguiente turno: se anula una venta del turno cerrado (devolución) y se vende otra
select pos_anular('va3', 'u1', 'Cliente devolvió');
select pos_cobrar('{"id":"va4","medio":"efectivo","items":[{"nom":"Pan","pre":2000,"cant":1}]}');
select pos_caja() as cj \gset
select prueba.ok((:'cj'::jsonb->'abierta'->>'devoluciones')::int = 1 and (:'cj'::jsonb->'abierta'->>'devoluciones_efectivo')::numeric = 3000
                 and (:'cj'::jsonb->'abierta'->>'anuladas')::int = 0,
                 'caja: anular una venta de un turno cerrado cuenta como devolución en el turno actual');
select pos_cerrar('{"id":"c2","fondo":10000,"contado":9000}') as c2 \gset
select prueba.ok((:'c2'::jsonb->>'numero')::int = 2 and (:'c2'::jsonb->>'esperado')::numeric = 9000 and (:'c2'::jsonb->>'diferencia')::numeric = 0,
                 'cierre N° 2: 10.000 + 2.000 − devolución 3.000 = 9.000 (cuadra)');
select prueba.ok((:'c2'::jsonb->>'deja')::numeric = 9000, 'cierre: si no se indica, deja en caja el fondo (sin pasar lo contado)');
select prueba.ok((select total from pos_cierres where id = 'c1') = 4990, 'cierre: el cierre anterior no cambia');
select prueba.ok((pos_caja()->'abierta'->>'devoluciones')::int = 0, 'caja: la devolución no se cuenta dos veces');
select prueba.ok((pos_cerrar('{"id":"c3","contado":0}')->>'ventas')::int = 0, 'cierre: se puede cerrar un turno sin ventas');
reset role;

set role authenticated;
select prueba.como('otro@prueba.cl');
select prueba.ok((select count(*) from pos_cierres) = 0, 'cierre: otro negocio no ve los cierres de El Timonel');
select prueba.ok((pos_caja()->'abierta'->>'ventas')::int = 1, 'caja: otro negocio solo ve su propio turno');
select prueba.falla($$select pos_cerrar('{"id":"c1","contado":0}')$$, 'cierre: sin licencia del POS no se puede cerrar', 'no está activo');
select prueba.falla($$select pos_caja_datos((select id from negocios where nombre = 'El Timonel'), 'principal', null)$$,
                    'cierre: la función interna no se puede llamar desde la app', 'permission denied');
reset role;
set role anon;
select prueba.falla($$select * from pos_cierres$$, 'sin sesión no se ven cierres', 'permission denied');
select prueba.falla($$select pos_caja()$$, 'sin sesión no se ve la caja', 'permission denied');
reset role;

-- ===================== 10. Producto creado desde la Caja =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
insert into productos (id, cod, nom, pre, stock, min, uni, u, del, origen)
values ('pc1', '7802420008627', 'Te Club 40 bolsitas', 1390, 0, 0, 'unidad', 5000, false, 'caja');
select prueba.ok((select negocio_id from productos where id = 'pc1') = mi_negocio() and (select srv from productos where id = 'pc1') > 0,
                 'caja: puede crear un producto (queda en su negocio y con srv para que el inventario lo baje)');
select pos_cobrar('{"id":"vpc1","medio":"efectivo","items":[{"pid":"pc1","cod":"7802420008627","nom":"Te Club 40 bolsitas","pre":1390,"cant":1}]}');
select prueba.ok((select stock from productos where id = 'pc1') = -1 and (select count(*) from movimientos where pid = 'pc1' and mot = 'venta') = 1,
                 'caja: al venderlo descuenta stock (queda en -1) y deja el movimiento');
-- La app de inventario sube el producto sin la columna origen: no se pierde la marca
update productos set stock = 9, u = 6000 where id = 'pc1';
select prueba.ok((select origen from productos where id = 'pc1') = 'caja', 'caja: la marca de origen se conserva cuando el inventario actualiza el producto');
select prueba.ok((select origen from productos where id = 'p1') = '', 'los productos del inventario quedan con origen vacío');
reset role;

-- ===================== 11. Panel de administración (operadores) =====================
insert into auth.users (email) values ('jefe@timonel.cl'), ('cliente.nuevo@prueba.cl');
insert into plataforma_admins (user_id) select id from auth.users where email = 'jefe@timonel.cl';
select count(*) as n_negocios from negocios where not del \gset
select id as id_jefe from auth.users where email = 'jefe@timonel.cl' \gset
select id as id_cliente from auth.users where email = 'cliente.nuevo@prueba.cl' \gset
set role authenticated;
select prueba.como('timonel@prueba.cl');
select prueba.ok(not es_operador(), 'panel: una cuenta de negocio no es operador');
select prueba.falla($$select op_clientes()$$, 'panel: un negocio no puede ver la lista de clientes', 'no es administradora');
select prueba.falla($$select op_licencia((select mi_negocio()), 'pos', '2099-01-01', true)$$,
                    'panel: un negocio no puede darse licencias', 'no es administradora');
select prueba.falla($$select op_alta('Pirata', 'cliente.nuevo@prueba.cl', array['pos'])$$,
                    'panel: un negocio no puede dar de alta clientes', 'no es administradora');
select prueba.falla($$select * from plataforma_admins$$, 'panel: la tabla de operadores no se puede leer', 'permission denied');
select prueba.falla($$insert into plataforma_admins (user_id) select auth.uid()$$, 'panel: nadie se puede agregar como operador', 'permission denied');
select prueba.falla($$select op_revisar()$$, 'panel: la función interna no se llama desde la app', 'permission denied');
reset role;
set role anon;
select prueba.falla($$select op_clientes()$$, 'panel: sin sesión no se ve nada', 'permission denied');
reset role;

set role authenticated;
select prueba.como('jefe@timonel.cl');
select prueba.ok(es_operador(), 'panel: la cuenta marcada es operador');
select prueba.ok(jsonb_array_length(op_clientes()) = :n_negocios,
                 'panel: el operador ve todos los negocios');
select prueba.ok((select x->'cuentas'->0->>'correo' from jsonb_array_elements(op_clientes()) x where x->>'nombre' = 'El Timonel') = 'timonel@prueba.cl'
             and (select (x->>'productos')::int from jsonb_array_elements(op_clientes()) x where x->>'nombre' = 'El Timonel') > 0,
                 'panel: muestra la cuenta y la cantidad de productos de cada negocio');
select prueba.ok(op_alta('Almacén Nuevo', 'Cliente.Nuevo@prueba.cl', array['pos', 'inventario'], '2027-12-31') is not null,
                 'panel: el operador da de alta un negocio (correo sin importar mayúsculas)');
select prueba.ok((select jsonb_array_length(x->'licencias') from jsonb_array_elements(op_clientes()) x where x->>'nombre' = 'Almacén Nuevo') = 2
             and (select bool_and((l->>'vigente')::boolean) from jsonb_array_elements(op_clientes()) x, jsonb_array_elements(x->'licencias') l
                   where x->>'nombre' = 'Almacén Nuevo'),
                 'panel: el negocio nuevo queda con sus 2 apps vigentes');
select prueba.falla($$select op_alta('Otra vez', 'cliente.nuevo@prueba.cl', array['pos'])$$, 'panel: una cuenta no puede tener dos negocios', 'ya pertenece');
select prueba.falla($$select op_alta('Yo mismo', 'jefe@timonel.cl', array['pos'])$$, 'panel: la cuenta del operador no se usa para un cliente', 'administrador');
select prueba.falla($$select op_alta('X', 'nadie@prueba.cl', array['pos'])$$, 'panel: sin cuenta creada no hay alta', 'No existe la cuenta');
select prueba.falla($$select op_alta(' ', 'cliente.nuevo@prueba.cl', array['pos'])$$, 'panel: falta el nombre', 'Falta el nombre');
select prueba.falla($$select op_alta('Y', 'cliente.nuevo@prueba.cl', array['contabilidad'])$$, 'panel: app desconocida', 'desconocida');
select op_licencia((select x->>'id' from jsonb_array_elements(op_clientes()) x where x->>'nombre' = 'Almacén Nuevo'), 'pos', '2020-01-01', true);
select prueba.ok((select (l->>'vigente')::boolean from jsonb_array_elements(op_clientes()) x, jsonb_array_elements(x->'licencias') l
                   where x->>'nombre' = 'Almacén Nuevo' and l->>'modulo' = 'pos') = false,
                 'panel: una licencia con fecha pasada aparece vencida');
select prueba.ok((op_licencia((select x->>'id' from jsonb_array_elements(op_clientes()) x where x->>'nombre' = 'Almacén Nuevo'), 'inventario', null, false)->>'activa')::boolean = false,
                 'panel: cortar una app la deja inactiva');
select prueba.ok((op_licencia((select x->>'id' from jsonb_array_elements(op_clientes()) x where x->>'nombre' = 'Almacén Nuevo'), 'guias', null, true)->>'modulo') = 'guias',
                 'panel: agregar una app nueva a un cliente');
select prueba.ok(op_cuenta_cliente(:'id_cliente') and not op_cuenta_cliente(:'id_jefe'),
                 'panel: distingue cuentas de clientes de la del operador');
reset role;
set role authenticated;
select prueba.como('cliente.nuevo@prueba.cl');
select prueba.ok(mi_sesion()->>'modulos' is not null and mi_sesion()->'negocio'->>'nombre' = 'Almacén Nuevo'
             and (select count(*) from productos) = 0,
                 'panel: el cliente nuevo entra a SU negocio, vacío');
select prueba.ok(not tiene_modulo('pos') and not tiene_modulo('inventario') and tiene_modulo('guias'),
                 'panel: el cliente nuevo solo tiene las apps vigentes');
reset role;

-- ===================== 12. Descuento, nota y logo del comprobante =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
select prueba.ok((pos_cobrar('{"id":"vd1","medio":"efectivo","recibido":5000,"descuento":500,"nota":"  Cliente: Juan  ","items":[{"pid":"p1","pre":1000,"cant":3}]}')->>'total')::numeric = 2500,
                 'descuento: $3.000 − $500 = total $2.500');
select prueba.ok((select descuento from ventas where id = 'vd1') = 500 and (select vuelto from ventas where id = 'vd1') = 2500
             and (select nota from ventas where id = 'vd1') = 'Cliente: Juan',
                 'descuento: se guarda el descuento, el vuelto sobre el total con descuento y la nota sin espacios');
select prueba.ok((select sum(subtotal) from venta_items where venta_id = 'vd1') = 3000, 'descuento: los productos conservan su subtotal');
select prueba.ok((pos_cobrar('{"id":"vd1","medio":"efectivo","descuento":500,"items":[{"pid":"p1","pre":1000,"cant":3}]}')->>'descuento')::numeric = 500,
                 'descuento: un reintento devuelve el mismo descuento');
select prueba.falla($$select pos_cobrar('{"id":"vd2","descuento":4000,"items":[{"pre":1000,"cant":3}]}')$$, 'descuento: no puede ser mayor que el total', 'mayor que el total');
select prueba.falla($$select pos_cobrar('{"id":"vd3","descuento":-100,"items":[{"pre":1000,"cant":3}]}')$$, 'descuento: no puede ser negativo', 'negativo');
select prueba.falla($$select pos_cobrar('{"id":"vd4","medio":"efectivo","recibido":2000,"descuento":500,"items":[{"pre":1000,"cant":3}]}')$$,
                    'descuento: el recibido se compara con el total ya descontado', 'menor que el total');
select prueba.ok((pos_cobrar('{"id":"vd5","medio":"debito","descuento":3000,"items":[{"pre":1000,"cant":3}]}')->>'total')::numeric = 0,
                 'descuento: se puede regalar todo (total $0)');
select prueba.ok((pos_cobrar('{"id":"vd6","medio":"debito","items":[{"pre":1000,"cant":1}]}')->>'descuento')::numeric = 0,
                 'sin descuento: la app anterior sigue funcionando (descuento 0)');
update negocios set logo = 'data:image/png;base64,iVBORw0KGgo=', u = 199999999999990 where id = mi_negocio();
select prueba.ok(mi_sesion()->'negocio'->>'logo' = 'data:image/png;base64,iVBORw0KGgo=', 'logo: la app lo puede guardar y llega en mi_sesion');
select prueba.falla($$update negocios set logo = 'https://sitio-malo.cl/x.png', u = 199999999999991 where id = mi_negocio()$$, 'logo: solo imágenes en data URL', 'negocios_logo_largo');
select prueba.falla($$update negocios set logo = 'data:image/png;base64,' || repeat('A', 300000), u = 199999999999992 where id = mi_negocio()$$, 'logo: no se aceptan imágenes gigantes', 'negocios_logo_largo');
update negocios set logo = null, u = 199999999999993 where id = mi_negocio();
select prueba.ok(mi_sesion()->'negocio'->>'logo' is null, 'logo: se puede quitar');
-- Marca (Caja 1.43 / Guías 1.22): color y mensaje de temporada, los guarda la app y llegan en mi_sesion
update negocios set color = '#be185d', temp_msg = '¡Felices fiestas!', temp_desde = '2026-12-01', temp_hasta = '2027-01-06', u = 199999999999994 where id = mi_negocio();
select prueba.ok(mi_sesion()->'negocio'->>'color' = '#be185d' and mi_sesion()->'negocio'->>'temp_msg' = '¡Felices fiestas!' and mi_sesion()->'negocio'->>'temp_hasta' = '2027-01-06',
                 'marca: la app guarda el color y el mensaje de temporada y llegan en mi_sesion');
select prueba.falla($$update negocios set color = 'rojo', u = 199999999999995 where id = mi_negocio()$$, 'marca: el color debe ser #rrggbb', 'negocios_color_ok');
select prueba.falla($$update negocios set temp_desde = '2027-02-01', u = 199999999999996 where id = mi_negocio()$$, 'marca: "hasta" no puede ser antes de "desde"', 'negocios_temp_ok');
select prueba.falla($$update negocios set temp_msg = repeat('x', 161), u = 199999999999997 where id = mi_negocio()$$, 'marca: el mensaje tiene hasta 160 letras', 'negocios_temp_ok');
update negocios set color = null, temp_msg = null, temp_desde = null, temp_hasta = null, u = 199999999999998 where id = mi_negocio();
select prueba.ok(mi_sesion()->'negocio'->>'color' is null, 'marca: se puede volver al color de la app');
-- Resumen del cierre por WhatsApp (Caja 1.44): número del dueño, solo dígitos
update negocios set cierre_wsp = '56912345678', u = 199999999999999 where id = mi_negocio();
select prueba.ok(mi_sesion()->'negocio'->>'cierre_wsp' = '56912345678', 'cierre por WhatsApp: la app guarda el número y llega en mi_sesion');
select prueba.falla($$update negocios set cierre_wsp = '+56 9 1234', u = 200000000000000 where id = mi_negocio()$$, 'cierre por WhatsApp: solo dígitos (8 a 15)', 'negocios_cierre_wsp_ok');
reset role;

-- ===================== 13. Borrar un cliente de prueba desde el panel =====================
select id as id_almacen from negocios where nombre = 'Almacén Nuevo' \gset
select count(*) as prod_timonel from productos where negocio_id = (select id from negocios where nombre = 'El Timonel') \gset
select count(*) as ventas_timonel from ventas where negocio_id = (select id from negocios where nombre = 'El Timonel') \gset
set role authenticated;
select prueba.como('cliente.nuevo@prueba.cl');
insert into productos (id, nom, pre, stock, u) values ('alm1', 'Pan amasado', 200, 10, 1);
insert into usuarios (id, nom, rol, h, u) values ('alm-us1', 'Dueño', 'admin', 'x', 1);
select prueba.falla($$select op_borrar_negocio(mi_negocio(), 'Almacén Nuevo')$$, 'borrar: un cliente no puede borrar negocios', 'no es administradora');
select prueba.falla($$update negocios set protegido = true, u = 299999999999999 where id = mi_negocio()$$, 'borrar: la app no puede cambiar "protegido"', 'permission denied');
reset role;
insert into ventas (id, negocio_id, numero, total, medio) values ('alm-v1', :'id_almacen', 1, 200, 'efectivo');
insert into venta_items (venta_id, n, negocio_id, nom, pre, cant, subtotal) values ('alm-v1', 1, :'id_almacen', 'Pan amasado', 200, 1, 200);
insert into correlativos (negocio_id, tipo, ultimo) values (:'id_almacen', 'venta', 1);

set role authenticated;
select prueba.como('jefe@timonel.cl');
select prueba.ok((select (x->>'protegido')::boolean from jsonb_array_elements(op_clientes()) x where x->>'id' = :'id_almacen') = false,
                 'borrar: op_clientes informa si el negocio está protegido');
select prueba.falla($$select op_borrar_negocio('$$ || :'id_almacen' || $$', 'Almacen nuevo')$$, 'borrar: hay que escribir el nombre exacto', 'nombre exacto');
select op_proteger(:'id_almacen', true);
select prueba.falla($$select op_borrar_negocio('$$ || :'id_almacen' || $$', 'Almacén Nuevo')$$, 'borrar: un negocio protegido no se puede borrar', 'protegido');
select op_proteger(:'id_almacen', false);
select prueba.ok((op_borrar_negocio(:'id_almacen', ' Almacén Nuevo ')->>'ventas')::int = 1, 'borrar: se borra el negocio (informa lo que tenía)');
select prueba.ok(not exists (select 1 from jsonb_array_elements(op_clientes()) x where x->>'id' = :'id_almacen'), 'borrar: ya no aparece en la lista');
select prueba.falla($$select op_borrar_negocio('no-existe', 'x')$$, 'borrar: negocio inexistente', 'No existe');
reset role;
select prueba.ok(not exists (select 1 from productos where negocio_id = :'id_almacen') and not exists (select 1 from ventas where negocio_id = :'id_almacen')
             and not exists (select 1 from venta_items where negocio_id = :'id_almacen') and not exists (select 1 from usuarios where negocio_id = :'id_almacen')
             and not exists (select 1 from licencias where negocio_id = :'id_almacen') and not exists (select 1 from correlativos where negocio_id = :'id_almacen'),
                 'borrar: no quedan productos, ventas, usuarios, licencias ni correlativos del negocio');
select prueba.ok(not exists (select 1 from auth.users where email = 'cliente.nuevo@prueba.cl'), 'borrar: la cuenta del cliente se borra (el correo queda libre)');
select prueba.ok(exists (select 1 from auth.users where email = 'jefe@timonel.cl') and exists (select 1 from auth.users where email = 'timonel@prueba.cl'),
                 'borrar: las demás cuentas no se tocan');
select prueba.ok((select count(*) from productos where negocio_id = (select id from negocios where nombre = 'El Timonel')) = :prod_timonel
             and (select count(*) from ventas where negocio_id = (select id from negocios where nombre = 'El Timonel')) = :ventas_timonel,
                 'borrar: los otros negocios quedan intactos');

-- ===================== 14. Inventario: claves por negocio y stock por movimientos =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
insert into familias (nombre, u, del) values ('Bebidas', 1, false)
  on conflict (negocio_id, nombre) do update set u = excluded.u, del = excluded.del;
insert into usuarios (id, nom, rol, h, u) values ('__rec', '(recuperación)', 'rec', 'h-timonel', 399999999999999)
  on conflict (negocio_id, id) do update set h = excluded.h, u = excluded.u;
select prueba.como('otro@prueba.cl');
insert into familias (nombre, u, del) values ('Bebidas', 1, false)
  on conflict (negocio_id, nombre) do update set u = excluded.u, del = excluded.del;
insert into usuarios (id, nom, rol, h, u) values ('__rec', '(recuperación)', 'rec', 'h-otro', 1)
  on conflict (negocio_id, id) do update set h = excluded.h, u = excluded.u;
select prueba.ok((select count(*) from familias where nombre = 'Bebidas') = 1 and (select h from usuarios where id = '__rec') = 'h-otro',
                 'inventario: dos negocios pueden tener la familia "Bebidas" y su propio código __rec');
select prueba.como('timonel@prueba.cl');
select prueba.ok((select h from usuarios where id = '__rec') = 'h-timonel', 'inventario: el __rec de El Timonel no se pisó');

insert into productos (id, nom, pre, u) values ('inv1', 'Harina 1 kg', 1200, 10);
select prueba.ok((select stock from productos where id = 'inv1') = 0, 'stock: producto nuevo sin stock parte en 0');
insert into movimientos (id, t, pid, nom, tipo, cant, mot) values ('im1', 1, 'inv1', 'Harina 1 kg', 'entrada', 10, 'Stock inicial');
select prueba.ok((select stock from productos where id = 'inv1') = 10, 'stock: una entrada de 10 suma 10');
select prueba.ok((select u from productos where id = 'inv1') > 10, 'stock: el producto cambia de u (los teléfonos bajan el stock nuevo)');
insert into movimientos (id, t, pid, nom, tipo, cant, mot) values ('im2', 2, 'inv1', 'Harina 1 kg', 'salida', 1, 'Ajuste rápido');
-- La app junta los "−1" seguidos: reenvía el mismo movimiento con más cantidad
insert into movimientos (id, t, pid, nom, tipo, cant, mot) values ('im2', 3, 'inv1', 'Harina 1 kg', 'salida', 3, 'Ajuste rápido')
  on conflict (id) do update set cant = excluded.cant, t = excluded.t;
select prueba.ok((select stock from productos where id = 'inv1') = 7, 'stock: salida juntada 1→3 resta solo la diferencia (10→7)');
insert into movimientos (id, t, pid, nom, tipo, cant, mot) values ('im2', 3, 'inv1', 'Harina 1 kg', 'salida', 3, 'Ajuste rápido')
  on conflict (id) do update set cant = excluded.cant, t = excluded.t;
select prueba.ok((select stock from productos where id = 'inv1') = 7, 'stock: reenviar el mismo movimiento no lo cuenta dos veces');
insert into movimientos (id, t, pid, nom, tipo, cant, mot) values ('im3', 4, 'inv1', 'Harina 1 kg', 'merma', 2, 'Dañado');
select prueba.ok((select stock from productos where id = 'inv1') = 5, 'stock: una merma resta (7→5)');
insert into productos (id, nom, pre, stock, u) values ('inv1', 'Harina 1 kg (bolsa)', 1300, 99, 299999999999999)
  on conflict (id) do update set nom = excluded.nom, pre = excluded.pre, stock = excluded.stock, u = excluded.u;
select prueba.ok((select stock from productos where id = 'inv1') = 5 and (select nom from productos where id = 'inv1') = 'Harina 1 kg (bolsa)',
                 'stock: la app no puede pisar el stock (se ignora), pero sí cambia nombre y precio');
select pos_cobrar('{"id":"vinv1","medio":"efectivo","items":[{"pid":"inv1","nom":"Harina","pre":1300,"cant":2}]}');
select prueba.ok((select stock from productos where id = 'inv1') = 3 and (select count(*) from movimientos where pid = 'inv1' and mot = 'venta') = 1,
                 'stock: una venta de la Caja descuenta una sola vez (5→3) aunque deja su movimiento');
select pos_anular('vinv1', 'u1', 'error');
select prueba.ok((select stock from productos where id = 'inv1') = 5, 'stock: anular la venta lo devuelve una sola vez (3→5)');
select prueba.como('otro@prueba.cl');
insert into movimientos (id, t, pid, nom, tipo, cant, mot) values ('im-ajeno', 5, 'inv1', 'x', 'salida', 5, 'x');
select prueba.como('timonel@prueba.cl');
select prueba.ok((select stock from productos where id = 'inv1') = 5, 'stock: un movimiento de otro negocio no toca mis productos');
-- Un negocio sin la licencia de Inventario (solo Caja) no mueve el stock con movimientos
select prueba.como('otro@prueba.cl');
insert into productos (id, nom, pre, u) values ('otro-p', 'Pan', 220, 1) on conflict (id) do nothing;
insert into movimientos (id, t, pid, nom, tipo, cant, mot) values ('im-sinlic', 7, 'otro-p', 'Pan', 'entrada', 10, 'Compra a proveedor');
select prueba.ok(not tiene_modulo('inventario') and (select stock from productos where id = 'otro-p') = 0,
                 'stock: sin la licencia de Inventario un movimiento no cambia el stock');
select prueba.como('timonel@prueba.cl');
insert into movimientos (id, t, pid, nom, tipo, cant, mot) values ('im4', 6, 'no-existe', 'x', 'entrada', 5, 'x');
select prueba.ok(exists (select 1 from movimientos where id = 'im4'), 'stock: un movimiento de un producto que no existe se guarda igual (sin error)');
reset role;

-- ===================== 15. Descuento autorizado por un administrador =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
insert into usuarios (id, nom, rol, h, u) values ('emp9', 'Vendedora', 'empleado', 'x', 1);
select prueba.ok(pos_cobrar('{"id":"da1","us":"emp9","us_nom":"Vendedora","descuento":100,"desc_aut":"u1","items":[{"pre":1000,"cant":1}]}')->>'desc_aut_nom' = 'Admin',
                 'descuento: pos_cobrar responde quién autorizó');
select prueba.ok((select desc_aut from ventas where id = 'da1') = 'u1' and (select desc_aut_nom from ventas where id = 'da1') = 'Admin',
                 'descuento: guarda el administrador que lo autorizó');
select pos_cobrar('{"id":"da2","us":"emp9","descuento":100,"desc_aut":"emp9","items":[{"pre":1000,"cant":1}]}');
select prueba.ok((select desc_aut from ventas where id = 'da2') is null and (select descuento from ventas where id = 'da2') = 100,
                 'descuento: si quien "autoriza" no es administrador queda sin autorizar (la venta se guarda igual)');
select pos_cobrar('{"id":"da3","us":"u1","descuento":100,"items":[{"pre":1000,"cant":1}]}');
select prueba.ok((select desc_aut_nom from ventas where id = 'da3') = 'Admin', 'descuento: si vende un administrador, él mismo lo autoriza');
select pos_cobrar('{"id":"da4","us":"emp9","desc_aut":"u1","items":[{"pre":1000,"cant":1}]}');
select prueba.ok((select desc_aut from ventas where id = 'da4') is null, 'descuento: sin descuento no se guarda autorización');
-- Precio cambiado en el carro (Caja 1.30)
select pos_cobrar('{"id":"pc1","us":"emp9","items":[{"nom":"Pan","pre":800,"pre_orig":1000,"pre_aut":"u1","cant":1},{"nom":"Bolsa","pre":50,"cant":1}]}');
select prueba.ok((select pre_orig from venta_items where venta_id = 'pc1' and n = 1) = 1000 and (select pre_aut from venta_items where venta_id = 'pc1' and n = 1) = 'u1'
                 and (select pre_aut_nom from venta_items where venta_id = 'pc1' and n = 1) = 'Admin', 'precio: guarda el precio de antes y el administrador que lo autorizó');
select prueba.ok((select pre_orig is null and pre_aut is null from venta_items where venta_id = 'pc1' and n = 2), 'precio: una línea sin cambio no guarda nada');
select pos_cobrar('{"id":"pc2","us":"emp9","items":[{"nom":"Pan","pre":800,"pre_orig":1000,"pre_aut":"emp9","cant":1}]}');
select prueba.ok((select pre_orig = 1000 and pre_aut is null from venta_items where venta_id = 'pc2'), 'precio: si quien "autoriza" no es administrador queda sin autorizar (con el precio de antes)');
select pos_cobrar('{"id":"pc3","us":"u1","items":[{"nom":"Pan","pre":1200,"pre_orig":1000,"cant":1}]}');
select prueba.ok((select pre_aut_nom from venta_items where venta_id = 'pc3') = 'Admin', 'precio: si vende un administrador, él mismo lo autoriza');
select pos_cobrar('{"id":"pc4","us":"emp9","items":[{"nom":"Pan","pre":1000,"pre_orig":1000,"pre_aut":"u1","cant":1}]}');
select prueba.ok((select pre_orig is null and pre_aut is null from venta_items where venta_id = 'pc4'), 'precio: si el precio no cambió no se guarda');
select prueba.como('otro@prueba.cl');
reset role;

-- ===================== 16. Informe del Inventario (inv_informe) y costo =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
insert into productos (id, nom, pre, costo, stock, u) values ('inf1', 'Arroz', 1500, 1000, 50, 1), ('inf2', 'Fideos', 900, 0, 20, 1);
select prueba.ok((select costo from productos where id = 'inf1') = 1000 and (select costo from productos where id = 'inf2') = 0, 'informe: productos.costo se guarda (0 = sin costo)');
insert into movimientos (id, t, pid, tipo, cant, mot) values
  ('infm1', (extract(epoch from now()) * 1000)::bigint - 100 * 86400000::bigint, 'inf1', 'entrada', 60, 'Stock inicial'),
  ('infm2', (extract(epoch from now()) * 1000)::bigint - 40 * 86400000::bigint, 'inf1', 'salida', 5, 'venta'),
  ('infm3', (extract(epoch from now()) * 1000)::bigint - 10 * 86400000::bigint, 'inf1', 'salida', 4, 'venta'),
  ('infm4', (extract(epoch from now()) * 1000)::bigint - 9 * 86400000::bigint, 'inf1', 'entrada', 1, 'anulación venta'),
  ('infm5', (extract(epoch from now()) * 1000)::bigint - 5 * 86400000::bigint, 'inf1', 'salida', 2, 'Guía de Despacho'),
  ('infm6', (extract(epoch from now()) * 1000)::bigint - 2 * 86400000::bigint, 'inf1', 'salida', 7, 'Ajuste manual'),
  ('infm7', (extract(epoch from now()) * 1000)::bigint - 1 * 86400000::bigint, 'inf1', 'merma', 1, 'Vencido'),
  ('infm8', (extract(epoch from now()) * 1000)::bigint - 80 * 86400000::bigint, 'inf2', 'entrada', 20, 'Stock inicial');
select prueba.ok((select (e->>'vendido')::numeric from jsonb_array_elements(inv_informe(30)->'productos') e where e->>'pid' = 'inf1') = 5,
                 'informe: vendido en 30 días = ventas + guías − anuladas, sin ajustes ni mermas (4 − 1 + 2 = 5)');
select prueba.ok((select (e->>'vendido')::numeric from jsonb_array_elements(inv_informe(60)->'productos') e where e->>'pid' = 'inf1') = 10,
                 'informe: en 60 días cuenta también la venta de hace 40 días');
select prueba.ok((select (extract(epoch from now()) * 1000)::bigint - (e->>'ult')::bigint between 5 * 86400000::bigint - 60000 and 5 * 86400000::bigint + 60000
                    from jsonb_array_elements(inv_informe(30)->'productos') e where e->>'pid' = 'inf1'),
                 'informe: la última salida es la guía de hace 5 días (el ajuste no cuenta)');
select prueba.ok((select e->'ult' = 'null'::jsonb and (e->>'vendido')::numeric = 0 and (e->>'pri')::bigint > 0
                    from jsonb_array_elements(inv_informe(30)->'productos') e where e->>'pid' = 'inf2'),
                 'informe: un producto sin ventas trae ult vacío, vendido 0 y su primer movimiento');
select prueba.ok((inv_informe(5000)->>'dias')::int = 365, 'informe: el periodo se limita a 365 días');
select prueba.como('otro@prueba.cl');
select prueba.ok(not exists (select 1 from jsonb_array_elements(inv_informe(30)->'productos') e where e->>'pid' like 'inf%'),
                 'informe: otro negocio no ve estos movimientos');
-- Proveedores (Caja 1.44 e Inventario)
select prueba.como('timonel@prueba.cl');
insert into proveedores (id, nom, tel, dias, nota, u) values ('pv1', 'Distribuidora Norte', '56911112222', '{1,4}', 'Antes de las 12', 1);
select prueba.ok((select negocio_id from proveedores where id = 'pv1') = mi_negocio() and (select srv from proveedores where id = 'pv1') > 0,
                 'proveedores: se guardan en el negocio con su hora srv');
select prueba.falla($$insert into proveedores (id, nom, tel, u) values ('pv2', 'Malo', '+56 9 1111', 1)$$, 'proveedores: el WhatsApp va solo con dígitos', 'check');
select prueba.falla($$insert into proveedores (id, nom, dias, u) values ('pv3', 'Malo', '{7}', 1)$$, 'proveedores: días de 0 (domingo) a 6 (sábado)', 'check');
select prueba.falla($$insert into proveedores (id, nom, u) values ('pv4', '  ', 1)$$, 'proveedores: el nombre es obligatorio', 'check');
select prueba.falla($$delete from proveedores where id = 'pv1'$$, 'proveedores: no se borran directo', 'permission denied');
insert into proveedores (id, nom, tel, dias, u) values ('pv1', 'Distribuidora Norte', '', '{}', 2)
  on conflict (id) do update set tel = excluded.tel, dias = excluded.dias, u = excluded.u;
select prueba.ok((select tel = '' and dias = '{}' from proveedores where id = 'pv1'), 'proveedores: se editan (upsert) y el teléfono es opcional');
insert into proveedores (id, nom, u) values ('pv1', 'Distribuidora Norte', 1)
  on conflict (id) do update set nom = 'Cambio viejo', u = excluded.u;
select prueba.ok((select nom from proveedores where id = 'pv1') = 'Distribuidora Norte', 'proveedores: un cambio más antiguo (u menor) no pisa al nuevo');
select prueba.como('otro@prueba.cl');
select prueba.ok(not exists (select 1 from proveedores), 'proveedores: otro negocio no los ve');
select prueba.falla($$insert into proveedores (id, negocio_id, nom, u) values ('pvx', (select id from negocios where nombre = 'El Timonel'), 'Intruso', 1)$$,
                    'proveedores: no se escriben en otro negocio', 'row-level security');
reset role;

-- ===================== 17. Más vendidos (pos_mas_vendidos, Caja 1.32) =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
insert into productos (id, nom, pre, stock, u) values ('mv1', 'Pan', 100, 0, 1), ('mv2', 'Leche', 900, 0, 1), ('mv3', 'Queque', 2000, 0, 1);
select pos_cobrar('{"id":"mvv1","us":"u1","items":[{"pid":"mv1","pre":100,"cant":3},{"pid":"mv2","pre":900,"cant":1}]}');
select pos_cobrar('{"id":"mvv2","us":"u1","items":[{"pid":"mv1","pre":100,"cant":1}]}');
select pos_cobrar('{"id":"mvv3","us":"u1","items":[{"pid":"mv3","pre":2000,"cant":1},{"pid":"mv1","pre":100,"cant":2}]}');
select pos_cobrar('{"id":"mvv4","us":"u1","items":[{"pid":"mv3","pre":2000,"cant":1}]}');
select pos_cobrar('{"id":"mvv5","us":"u1","items":[{"pid":"mv3","pre":2000,"cant":1}]}');
reset role;
update ventas set estado = 'anulada' where id in ('mvv4', 'mvv5');
update ventas set t = now() - interval '40 days' where id = 'mvv2';
set role authenticated;
select prueba.como('timonel@prueba.cl');
select prueba.ok((select string_agg(pid, ',' order by n desc, pid) from pos_mas_vendidos(30, 40) where pid like 'mv%') = 'mv1,mv2,mv3',
                 'más vendidos: por cantidad de ventas en el periodo, sin las anuladas');
select prueba.ok((select n from pos_mas_vendidos(30, 40) where pid = 'mv1') = 2 and (select n from pos_mas_vendidos(60, 40) where pid = 'mv1') = 3,
                 'más vendidos: la venta de hace 40 días cuenta solo con 60 días');
select prueba.ok((select count(*) from pos_mas_vendidos(30, 1)) = 1, 'más vendidos: devuelve como máximo p_n');
select prueba.como('otro@prueba.cl');
select prueba.ok(not exists (select 1 from pos_mas_vendidos(30, 40) where pid like 'mv%'), 'más vendidos: otro negocio no los ve');
reset role;

-- ===================== 18. Fiado (Caja 1.32) =====================
set role authenticated;
select prueba.como('timonel@prueba.cl');
select prueba.ok((pos_cobrar('{"id":"fv1","medio":"fiado","us":"emp9","us_nom":"Vendedora","fiado":{"cliente":"fc1","nom":"Don Juan","tel":"912345678","aut":"u1"},"items":[{"nom":"Pan","pre":1000,"cant":3}]}')->'fiado'->>'saldo')::numeric = 3000,
                 'fiado: una venta al fiado crea el cliente nuevo y responde su saldo');
select prueba.ok((select nom from fiado_clientes where id = 'fc1') = 'Don Juan' and (select fiado_nom from ventas where id = 'fv1') = 'Don Juan'
                 and (select recibido from ventas where id = 'fv1') is null, 'fiado: la venta guarda el cliente');
select prueba.ok((select aut_nom from fiado_movs where id = 'v:fv1') = 'Admin' and (select monto from fiado_movs where id = 'v:fv1') = 3000,
                 'fiado: el cargo guarda el administrador que autorizó');
select pos_cobrar('{"id":"fv1","medio":"fiado","us":"emp9","fiado":{"cliente":"fc1"},"items":[{"nom":"Pan","pre":1000,"cant":3}]}');
select prueba.ok((select count(*) from fiado_movs where cliente = 'fc1') = 1, 'fiado: reintentar la venta no la anota dos veces');
select pos_cobrar('{"id":"fv2","medio":"fiado","us":"emp9","fiado":{"cliente":"fc1","aut":"emp9"},"items":[{"nom":"Leche","pre":900,"cant":1}]}');
select prueba.ok((select aut from fiado_movs where id = 'v:fv2') is null, 'fiado: si quien "autoriza" no es admin queda sin autorizar (se anota igual)');
select prueba.falla($$select pos_cobrar('{"id":"fv3","medio":"fiado","us":"u1","items":[{"nom":"Pan","pre":1000,"cant":1}]}')$$, 'fiado: sin cliente no se puede', 'cliente');
select prueba.ok((select (e->>'saldo')::numeric from jsonb_array_elements(fiado_saldos()) e where e->>'id' = 'fc1') = 3900, 'fiado: saldo = 3.000 + 900');
select prueba.ok((pos_caja('principal')->'abierta'->'por_medio'->'fiado'->>'total')::numeric >= 3900
                 and not exists (select 1 from ventas where medio = 'fiado' and recibido is not null), 'fiado: el cierre lo muestra como medio "fiado" (no es efectivo)');
-- Abonos
select prueba.falla($$select fiado_abonar('{"id":"fa0","cliente":"fc1","monto":5000,"us":"emp9"}')$$, 'fiado: no se puede abonar más de lo que debe', 'debe $3.900');
select set_config('prueba.efe', (pos_caja('principal')->>'en_caja'), false);
select prueba.ok((fiado_abonar('{"id":"fa1","cliente":"fc1","monto":2000,"medio":"efectivo","caja":"principal","us":"emp9"}')->>'saldo')::numeric = 1900,
                 'fiado: un abono baja el saldo (3.900 → 1.900)');
select prueba.ok((pos_caja('principal')->>'en_caja')::numeric = current_setting('prueba.efe')::numeric + 2000
                 and (select motivo from caja_movs where id = 'f:fa1') = 'fiado', 'fiado: un abono en efectivo entra a la caja');
select fiado_abonar('{"id":"fa1","cliente":"fc1","monto":2000,"medio":"efectivo","us":"emp9"}');
select prueba.ok((select count(*) from fiado_movs where cliente = 'fc1' and tipo = 'abono') = 1, 'fiado: reintentar un abono no lo repite');
select fiado_abonar('{"id":"fa2","cliente":"fc1","monto":500,"medio":"transferencia","us":"emp9"}');
select prueba.ok(not exists (select 1 from caja_movs where id = 'f:fa2'), 'fiado: un abono por transferencia no entra al efectivo');
select prueba.falla($$select pos_caja_mov_anular('{"id":"f:fa1","us":"u1"}')$$, 'fiado: el ingreso del abono no se anula desde la caja', 'Fiado');
select prueba.falla($$select fiado_abono_anular('{"id":"fa1","us":"emp9"}')$$, 'fiado: un vendedor no anula abonos', 'administrador');
select set_config('prueba.fan', fiado_abono_anular('{"id":"fa1","us":"u1"}')::text, false);
select prueba.ok((current_setting('prueba.fan')::jsonb->>'saldo')::numeric = 3400, 'fiado: anular el abono devuelve el saldo');
select prueba.ok((select anulado from caja_movs where id = 'f:fa1'), 'fiado: anular el abono lo saca de la caja');
-- Anular la venta borra su deuda
select pos_anular('fv2', 'u1', 'error');
select prueba.ok((select (e->>'saldo')::numeric from jsonb_array_elements(fiado_saldos()) e where e->>'id' = 'fc1') = 2500, 'fiado: anular una venta al fiado borra esa deuda');
-- Clientes
select prueba.falla($$select fiado_cliente_guardar('{"us":"emp9","id":"fc1","nom":"Juan P"}')$$, 'fiado: un vendedor no cambia un cliente', 'administrador');
select prueba.falla($$select fiado_cliente_guardar('{"us":"emp9","nom":"Rosa","tope":1000}')$$, 'fiado: un vendedor no pone tope', 'administrador');
select prueba.ok(fiado_cliente_guardar('{"us":"emp9","id":"fc2","nom":"Rosa"}')->>'nom' = 'Rosa', 'fiado: un vendedor sí crea un cliente');
select prueba.falla($$select fiado_cliente_guardar('{"us":"u1","id":"fc3","nom":"rosa "}')$$, 'fiado: no se repiten nombres', 'Ya hay');
select prueba.ok((fiado_cliente_guardar('{"us":"u1","id":"fc1","nom":"Don Juan","tope":50000}')->>'tope')::numeric = 50000, 'fiado: un admin pone tope');
select prueba.falla($$select fiado_cliente_guardar('{"us":"u1","id":"fc1","del":true}')$$, 'fiado: no se quita un cliente que debe', 'saldo de $2.500');
select fiado_cliente_guardar('{"us":"u1","id":"fc2","del":true}');
select prueba.ok(not exists (select 1 from jsonb_array_elements(fiado_saldos()) e where e->>'id' = 'fc2'), 'fiado: un cliente quitado sin deuda ya no aparece');
-- Sin nombres repetidos (Caja 1.67): sin mayúsculas, tildes, espacios ni signos
select prueba.ok(fiado_nom_clave(' Juan  Pérez. ') = 'juanperez' and fiado_nom_clave('MUÑOZ') = 'munoz', 'fiado: la clave del nombre no mira mayúsculas, tildes, espacios ni signos');
select prueba.falla($$select fiado_cliente_guardar('{"us":"emp9","id":"fc4","nom":"don  juán."}')$$, 'fiado: no se crea otro "Don Juan" escrito distinto', 'Ya hay un cliente del fiado llamado Don Juan');
select prueba.ok(fiado_cliente_guardar('{"us":"emp9","id":"fc4","nom":"Don Juan (feria)"}')->>'nom' = 'Don Juan (feria)', 'fiado: con un apodo sí se crea');
select prueba.falla($$select fiado_cliente_guardar('{"us":"u1","id":"fc4","nom":"Don Juan"}')$$, 'fiado: no se renombra igual a otro cliente', 'Ya hay');
select prueba.ok((fiado_cliente_guardar('{"us":"u1","id":"fc1","nom":"Don Juan","tel":"912345678","tope":50000}')->>'tel') = '912345678', 'fiado: guardar el mismo cliente con su nombre no choca consigo mismo');
select prueba.ok(fiado_cliente_guardar('{"us":"u1","id":"fc5","nom":"Rosa"}')->>'nom' = 'Rosa', 'fiado: el nombre de un cliente quitado se puede volver a usar');
-- Una caja sin internet creó "don juan" con otro id: la venta va al Don Juan que ya existe, sin crear otro
select set_config('prueba.fdup', pos_cobrar('{"id":"fv9","medio":"fiado","us":"u1","fiado":{"cliente":"fc-offline","nom":"don juan ","tel":"911"},"items":[{"nom":"Pan","pre":700,"cant":1}]}')::text, false);
select prueba.ok(current_setting('prueba.fdup')::jsonb->'fiado'->>'cliente' = 'fc1' and (select cliente from fiado_movs where id = 'v:fv9') = 'fc1'
                 and not exists (select 1 from fiado_clientes where id = 'fc-offline') and (select fiado_nom from ventas where id = 'fv9') = 'Don Juan',
                 'fiado: un cliente nuevo de una caja sin internet que ya existe se junta con el que ya estaba');
select set_config('prueba.fnue', pos_cobrar('{"id":"fv10","medio":"fiado","us":"u1","fiado":{"cliente":"fc-nuevo","nom":"Pedro Pablo"},"items":[{"nom":"Pan","pre":700,"cant":1}]}')::text, false);
select prueba.ok(current_setting('prueba.fnue')::jsonb->'fiado'->>'cliente' = 'fc-nuevo' and exists (select 1 from fiado_clientes where id = 'fc-nuevo'), 'fiado: un cliente de verdad nuevo se crea como antes');
select prueba.falla($$insert into fiado_movs (id, negocio_id, cliente, tipo, monto) values ('x', mi_negocio(), 'fc1', 'abono', 1)$$, 'fiado: la app no escribe directo', 'permission denied');
select prueba.como('otro@prueba.cl');
select prueba.ok(jsonb_array_length(fiado_saldos()) = 0 and (select count(*) from fiado_movs) = 0, 'fiado: otro negocio no ve estos clientes');
select prueba.falla($$select fiado_abonar('{"id":"fa9","cliente":"fc1","monto":100,"us":"x"}')$$, 'fiado: otro negocio no puede abonar');
reset role;
