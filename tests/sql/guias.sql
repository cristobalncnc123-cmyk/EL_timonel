-- Pruebas de supabase/guias.sql (las corre tests/sql/probar.py, escenario "guias").
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('g@prueba.cl'), ('otro@prueba.cl'), ('sin@prueba.cl');
select admin_alta_negocio('Distribuidora', 'g@prueba.cl', array['guias', 'inventario']);
select admin_alta_negocio('Otro', 'otro@prueba.cl', array['guias']);
select admin_alta_negocio('Sin guías', 'sin@prueba.cl', array['pos']);

-- Datos de la distribuidora (como dueño de la base)
do $$
declare n text := (select id from negocios where nombre = 'Distribuidora');
begin
  insert into usuarios (negocio_id, id, nom, rol, h) values
    (n, 'adm', 'Ana Admin', 'admin', 'x'), (n, 'ven', 'Vero Vende', 'empleado', 'x'),
    (n, 'ven2', 'Otro Vende', 'empleado', 'x'), (n, 'viejo', 'Ya no está', 'empleado', 'x');
  update usuarios set del = true, u = u + 10 where id = 'viejo' and negocio_id = n;
  insert into productos (negocio_id, id, cod, nom, stock, min, u) values
    (n, 'pc', '6000', 'Coca-Cola 3L', 60, 6, 1), (n, 'pf', '6002', 'Fanta 3L', 12, 12, 1);
  insert into guia_precios (negocio_id, lista, cod, nom, pre, pu, pack, pid) values
    (n, 'mayorista', '6000', 'Coca-Cola 3L', 16140, 2690, 6, 'pc'),
    (n, 'mayorista', '6002', 'Fanta 3L', 16140, 2690, 6, 'pf'),
    (n, 'oferta', '6290', 'Coca-Cola 3L', 15900, 2650, 6, null),
    (n, 'consignacion', '6653', 'Coca-Cola 3L', 17700, 2950, 6, null),
    (n, 'retorno', '6654', 'Coca-Cola 3L', 2950, null, 1, null),
    (n, 'mayorista', '5276', 'Mercadería variada', 1, null, 1, null);
end $$;

set role authenticated;
select prueba.como('g@prueba.cl');

-- 1. Clientes
select prueba.ok((guia_cliente('{"us":"ven","nom":"María González","rut":"12.368.005-7","dir":"Cocalán","tel":"9 1234 5678","pago":"Efectivo"}')->>'cod')::int = 1,
                 'cliente nuevo: código 1');
select prueba.ok((guia_cliente('{"us":"adm","nom":"Alonso Mallea","rut":"13569179-8","pago":"Crédito"}')->>'cod')::int = 2,
                 'cliente nuevo: código 2');
select prueba.falla($q$select guia_cliente('{"us":"adm","nom":"Otra","rut":"12368005-7"}')$q$, 'cliente con RUT repetido (otro formato)', 'RUT ya pertenece');
select prueba.falla($q$select guia_cliente('{"us":"adm","nom":"maría gonzález"}')$q$, 'cliente con nombre repetido', 'nombre');
select prueba.falla($q$select guia_cliente('{"us":"adm","nom":"X","pago":"Cheque"}')$q$, 'forma de pago no válida', 'pago');
select prueba.falla($q$select guia_cliente('{"us":"viejo","nom":"Y"}')$q$, 'usuario borrado no puede', 'Usuario no válido');
select prueba.falla($q$select guia_cliente('{"us":"nadie","nom":"Y"}')$q$, 'usuario inventado no puede', 'Usuario no válido');
select guia_cliente(jsonb_build_object('us', 'ven', 'id', (select id from clientes where cod = 1),
                    'nom', 'Cambio de nombre', 'rut', '1-9', 'dir', 'Nueva dirección', 'tel', '22', 'pago', 'Crédito'));
select prueba.ok((select nom = 'María González' and rut = '12.368.005-7' and pago = 'Efectivo' and dir = 'Nueva dirección' and tel = '22'
                    from clientes where cod = 1), 'vendedor solo cambia dirección y teléfono');
select guia_cliente(jsonb_build_object('us', 'adm', 'id', (select id from clientes where cod = 1),
                    'nom', 'María González G.', 'rut', '12.368.005-7', 'dir', 'Cocalán', 'tel', '0', 'pago', 'Efectivo'));
select prueba.ok((select nom from clientes where cod = 1) = 'María González G.', 'administrador cambia el nombre');
select prueba.falla($q$insert into clientes (cod, nom) values (99, 'directo')$q$, 'la app no inserta clientes directo', 'permission');

-- 2. Guía de despacho
select prueba.ok((guia_guardar(jsonb_build_object('id', 'g1', 'tipo', 'despacho', 'doc', 'Factura', 'us', 'ven',
        'cliente', jsonb_build_object('id', (select id from clientes where cod = 1)),
        'items', '[{"lista":"mayorista","cod":"6000","cant":2},{"lista":"oferta","cod":"6290","cant":1},
                   {"lista":"mayorista","cod":"6000","cant":1},{"lista":"retorno","cod":"6654","cant":3}]'::jsonb))->>'total')::numeric
                 = 3 * 16140 + 15900 + 3 * 2950, 'despacho: total con líneas repetidas juntas');
select prueba.ok((select numero = 1 and fecha is not null and cli_nom = 'María González G.' and cli_cod = '1' and us_nom = 'Vero Vende'
                    and inv and pago is null and estado = 'activa' from guias where id = 'g1'), 'despacho N° 1 con datos del cliente');
select prueba.ok((select count(*) from guia_items where guia_id = 'g1') = 3
                 and (select cant from guia_items where guia_id = 'g1' and cod = '6000') = 3, 'detalle: 3 líneas, 6000 ×3');
select prueba.ok((select stock from productos where id = 'pc') = 60 - 18, 'stock: 3 packs de 6 = 18 unidades (60 → 42)');
select prueba.ok((select count(*) from movimientos where pid = 'pc' and tipo = 'salida' and cant = 18 and nota = 'Guía de Despacho N° 1') = 1,
                 'movimiento de salida registrado');
select prueba.ok((guia_guardar('{"id":"g1","tipo":"despacho","doc":"Factura","us":"ven","cliente":{"nom":"x"},"items":[{"lista":"mayorista","cod":"6000","cant":50}]}')->>'repetida')::boolean,
                 'reintento: responde la guía ya creada');
select prueba.ok((select stock from productos where id = 'pc') = 42, 'reintento: no descuenta de nuevo');
select prueba.falla($q$select guia_guardar('{"id":"g2","tipo":"despacho","doc":"Factura","us":"ven","cliente":{"nom":"x"},"items":[{"lista":"consignacion","cod":"6653","cant":1}]}')$q$,
                    'lista de consignación no aplica a despacho', 'no aplica');
select prueba.falla($q$select guia_guardar('{"id":"g2","tipo":"despacho","doc":"Nada","us":"ven","cliente":{"nom":"x"},"items":[{"lista":"mayorista","cod":"6000","cant":1}]}')$q$,
                    'sin Factura/Boleta', 'Factura o Boleta');
select prueba.falla($q$select guia_guardar('{"id":"g2","tipo":"despacho","doc":"Boleta","us":"ven","cliente":{"nom":""},"items":[{"lista":"mayorista","cod":"6000","cant":1}]}')$q$,
                    'sin cliente', 'cliente');
select prueba.falla($q$select guia_guardar('{"id":"g2","tipo":"despacho","doc":"Boleta","us":"ven","cliente":{"nom":"x"},"items":[{"lista":"mayorista","cod":"6000","cant":0}]}')$q$,
                    'cantidad 0', 'Cantidad');
select prueba.falla($q$select guia_guardar('{"id":"g2","tipo":"despacho","doc":"Boleta","us":"ven","cliente":{"nom":"x"},"items":[{"lista":"mayorista","cod":"9999","cant":1}]}')$q$,
                    'producto inexistente', 'no encontrado');
select prueba.falla($q$select guia_guardar('{"id":"g2","tipo":"despacho","doc":"Boleta","us":"ven","cliente":{"nom":"x"},"items":[]}')$q$,
                    'sin productos', 'al menos un producto');
select prueba.ok((select count(*) from guias) = 1, 'las guías rechazadas no gastan número ni quedan guardadas');

-- Cliente escrito a mano (sin guardar) y alerta de stock bajo
select prueba.ok(jsonb_array_length(guia_guardar('{"id":"g2","tipo":"despacho","doc":"Boleta","us":"adm","cliente":{"nom":"Cliente suelto","rut":"5-5"},
                   "items":[{"lista":"mayorista","cod":"6002","cant":1}]}')->'alertas') = 1, 'alerta: Fanta queda en el mínimo (12 → 6)');
select prueba.ok((select numero = 2 and cli_id is null and cli_nom = 'Cliente suelto' from guias where id = 'g2'), 'despacho N° 2 con cliente escrito');

-- 3. Consignación con abono (numeración aparte)
select prueba.ok((guia_guardar(jsonb_build_object('id', 'c1', 'tipo', 'consignacion', 'doc', 'Boleta', 'us', 'ven', 'abono', 7700,
        'cliente', jsonb_build_object('id', (select id from clientes where cod = 2)),
        'items', '[{"lista":"consignacion","cod":"6653","cant":1}]'::jsonb))->>'total')::numeric = 10000, 'consignación: 17.700 − abono 7.700');
select prueba.ok((select numero = 1 and pago = 'pendiente' and abono = 7700 and cli_pago = 'Crédito' from guias where id = 'c1'),
                 'consignación N° 1 (correlativo propio), pago pendiente');
select prueba.falla($q$select guia_guardar('{"id":"c2","tipo":"consignacion","doc":"Boleta","us":"ven","abono":20000,"cliente":{"nom":"x"},"items":[{"lista":"consignacion","cod":"6653","cant":1}]}')$q$,
                    'abono mayor que el subtotal', 'Abono');
select prueba.ok((guia_guardar('{"id":"g3","tipo":"despacho","doc":"Boleta","us":"ven","abono":5000,"cliente":{"nom":"x"},"items":[{"lista":"retorno","cod":"6654","cant":1}]}')->>'abono')::numeric = 0,
                 'el despacho no lleva abono');

-- 4. Editar
-- cambio de precio después de la guía: al editar, las líneas que ya estaban conservan su precio
select guia_lista('{"us":"adm","lista":"mayorista","cod":"6000","pu":2800,"pack":6,"pid":"pc"}');
select prueba.ok((select pre from guia_precios where cod = '6000') = 16800, 'precio por unitario: 2.800 × 6 = 16.800');
select guia_guardar(jsonb_build_object('id', 'g1', 'editar', true, 'tipo', 'despacho', 'doc', 'Boleta', 'us', 'ven',
        'cliente', jsonb_build_object('id', (select id from clientes where cod = 1)),
        'items', '[{"lista":"mayorista","cod":"6000","cant":1},{"lista":"mayorista","cod":"6002","cant":1}]'::jsonb));
select prueba.ok((select pre from guia_items where guia_id = 'g1' and cod = '6000') = 16140
                 and (select pre from guia_items where guia_id = 'g1' and cod = '6002') = 16140
                 and (select total from guias where id = 'g1') = 2 * 16140, 'editar: conserva el precio original; línea nueva con precio actual');
select prueba.ok((select doc = 'Boleta' and numero = 1 and edit_us_nom = 'Vero Vende' and edit_t is not null from guias where id = 'g1'),
                 'editar: mismo número, marca quién la editó');
select prueba.ok((select stock from productos where id = 'pc') = 60 - 6 and (select stock from productos where id = 'pf') = 12 - 6 - 6,
                 'editar: stock solo por la diferencia (Coca 42 → 54, Fanta 6 → 0)');
select prueba.falla($q$select guia_guardar('{"id":"g1","editar":true,"tipo":"consignacion","doc":"Boleta","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"consignacion","cod":"6653","cant":1}]}')$q$,
                    'no se cambia el tipo', 'tipo de documento');
select prueba.falla($q$select guia_guardar('{"id":"g2","editar":true,"tipo":"despacho","doc":"Boleta","us":"ven2","cliente":{"nom":"x"},"items":[{"lista":"mayorista","cod":"6002","cant":1}]}')$q$,
                    'vendedor no edita guías de otros', 'permiso');
reset role;
update guias set t = now() - interval '3 hours' where id = 'g3';
set role authenticated;
select prueba.falla($q$select guia_guardar('{"id":"g3","editar":true,"tipo":"despacho","doc":"Boleta","us":"ven","cliente":{"nom":"x"},"items":[{"lista":"retorno","cod":"6654","cant":2}]}')$q$,
                    'vendedor fuera de plazo (120 min)', 'plazo');
select prueba.ok((guia_guardar('{"id":"g3","editar":true,"tipo":"despacho","doc":"Boleta","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"retorno","cod":"6654","cant":2}]}')->>'total')::numeric = 5900,
                 'administrador edita fuera de plazo');
select prueba.falla($q$select guia_guardar('{"id":"zz","editar":true,"tipo":"despacho","doc":"Boleta","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"retorno","cod":"6654","cant":2}]}')$q$,
                    'editar una guía que no existe', 'No se encontró');

-- 5. Pago de consignación
select prueba.falla($q$select guia_pago('{"id":"c1","us":"ven","pagada":true}')$q$, 'vendedor no marca pagos', 'administrador');
select prueba.falla($q$select guia_pago('{"id":"g1","us":"adm","pagada":true}')$q$, 'despacho no lleva pago', 'consignaciones');
select prueba.ok((guia_pago('{"id":"c1","us":"adm","pagada":true}')->>'pago') = 'pagada', 'consignación pagada');
select prueba.ok((select pago_fecha is not null from guias where id = 'c1'), 'consignación pagada con fecha');
select prueba.falla($q$select guia_guardar('{"id":"c1","editar":true,"tipo":"consignacion","doc":"Boleta","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"consignacion","cod":"6653","cant":2}]}')$q$,
                    'consignación pagada no se edita', 'pagada');
select prueba.ok((guia_pago('{"id":"c1","us":"adm","pagada":false}')->>'pago') = 'pendiente', 'consignación reabierta');
select prueba.ok((select pago_fecha is null from guias where id = 'c1'), 'consignación reabierta sin fecha de pago');

-- 6. Anular
select prueba.falla($q$select guia_anular('{"id":"g1","us":"ven"}')$q$, 'vendedor no anula', 'administrador');
select guia_anular('{"id":"g1","us":"adm","mot":"error de digitación"}');
select prueba.ok((select estado = 'anulada' and anul_us_nom = 'Ana Admin' and anul_mot = 'error de digitación' from guias where id = 'g1'),
                 'guía anulada con quién y motivo');
select prueba.ok((select stock from productos where id = 'pc') = 60 and (select stock from productos where id = 'pf') = 12 - 6,
                 'anular devuelve el stock (Coca 60, Fanta 6)');
select prueba.ok((select count(*) from movimientos where tipo = 'entrada' and nota = 'Anula Guía de Despacho N° 1') = 2, 'movimientos de devolución');
select prueba.falla($q$select guia_anular('{"id":"g1","us":"adm"}')$q$, 'anular dos veces', 'ya está anulada');
select prueba.falla($q$select guia_guardar('{"id":"g1","editar":true,"tipo":"despacho","doc":"Boleta","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"retorno","cod":"6654","cant":2}]}')$q$,
                    'guía anulada no se edita', 'anulada');
select prueba.falla($q$select guia_pago('{"id":"g1","us":"adm","pagada":true}')$q$, 'pago en guía anulada', null);

-- 7. Listas de precios
select prueba.falla($q$select guia_lista('{"us":"ven","lista":"oferta","cod":"6290","pre":1}')$q$, 'vendedor no cambia precios', 'administrador');
select prueba.falla($q$select guia_lista('{"us":"adm","lista":"oferta","cod":"6290","pu":1000,"pack":6}')$q$, 'cambio grande sin confirmar', 'Confírmalo');
select guia_lista('{"us":"adm","lista":"oferta","cod":"6290","pu":1000,"pack":6,"confirmar":true}');
select prueba.ok((select pre from guia_precios where cod = '6290') = 6000, 'cambio grande confirmado');
select prueba.ok((select count(*) from guia_precios_log where cod in ('6000', '6290')) = 2
                 and (select antes = 15900 and despues = 6000 and us_nom = 'Ana Admin' from guia_precios_log where cod = '6290'),
                 'historial de precios');
select prueba.falla($q$select guia_lista('{"us":"adm","lista":"oferta","cod":"6290","pre":10.5}')$q$, 'precio con decimales', 'entero');
select prueba.falla($q$select guia_lista('{"us":"adm","lista":"oferta","cod":"7000","nom":"Nuevo","pre":100,"pid":"noexiste"}')$q$, 'producto de inventario inexistente', 'no existe');
select guia_lista('{"us":"adm","lista":"oferta","cod":"7000","nom":"Nuevo","pre":100}');
select prueba.ok((select nom = 'Nuevo' and pack = 1 and not del from guia_precios where cod = '7000'), 'producto nuevo en una lista');
select guia_lista('{"us":"adm","lista":"oferta","cod":"7000","del":true}');
select prueba.falla($q$select guia_guardar('{"id":"g9","tipo":"despacho","doc":"Boleta","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"oferta","cod":"7000","cant":1}]}')$q$,
                    'producto borrado no se vende', 'no encontrado');
select prueba.falla($q$update guia_precios set pre = 1$q$, 'la app no cambia precios directo', 'permission');

-- Línea de descuento (precio negativo)
select guia_lista('{"us":"adm","lista":"mayorista","cod":"Desc.","nom":"Descuento","pre":-210}');
select prueba.ok((select pre from guia_precios where cod = 'Desc.') = -210, 'precio negativo (descuento) permitido');
select prueba.falla($q$select guia_guardar('{"id":"g8","tipo":"despacho","doc":"Boleta","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"mayorista","cod":"Desc.","cant":1}]}')$q$,
                    'guía con total negativo', 'negativo');
select prueba.ok((guia_guardar('{"id":"g8","tipo":"despacho","doc":"Boleta","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"retorno","cod":"6654","cant":1},{"lista":"mayorista","cod":"Desc.","cant":2}]}')->>'total')::numeric = 2950 - 420,
                 'descuento resta del total');
select guia_anular('{"id":"g8","us":"adm"}');

-- 8. Informe de salidas
select guia_guardar('{"id":"g4","tipo":"despacho","doc":"Boleta","us":"adm","cliente":{"nom":"x"},
   "items":[{"lista":"mayorista","cod":"6000","cant":2},{"lista":"oferta","cod":"6290","cant":1},{"lista":"mayorista","cod":"5276","cant":5000}]}');
select prueba.ok((select (r->>'guias')::int = 4 and (r->>'omitidas')::int = 1
                    and (select (f->>'unidades')::numeric from jsonb_array_elements(r->'filas') f where f->>'nom' = 'Coca-Cola 3L') = 2 * 6 + 1 * 6 + 6 + 2
                  from (select guia_informe(current_date - 1, current_date + 1) r) x),
                 'informe: Coca-Cola junta mayorista, oferta y retorno en unidades; omite precio $1 y anuladas');
select prueba.falla($q$select guia_informe('2026-01-01', '2026-12-31')$q$, 'informe de más de 93 días', '93');

-- 9. Configuración del emisor
insert into guia_config (nombre, rut) values ('Distribuidora SPA', '76.000.000-0');
select prueba.ok((select rut from guia_config) = '76.000.000-0', 'datos del emisor guardados por la app');
select prueba.falla($q$update guia_config set negocio_id = 'x'$q$, 'no se cambia el negocio de la configuración', 'permission');

-- 10. Auditoría
select prueba.ok((select count(*) from auditoria where accion = 'GUIA_CREADA') = 6
                 and (select count(*) from auditoria where accion = 'GUIA_ANULADA') = 2
                 and (select count(*) from auditoria where accion = 'CLIENTE_CREADO') = 2, 'auditoría registra las acciones');

-- 11. Otros negocios
select prueba.como('otro@prueba.cl');
select prueba.ok((select count(*) from guias) = 0 and (select count(*) from clientes) = 0 and (select count(*) from guia_precios) = 0
                 and (select count(*) from auditoria) = 0 and (select count(*) from guia_config) = 0, 'otro negocio no ve nada');
select prueba.falla($q$select guia_anular('{"id":"g2","us":"adm"}')$q$, 'otro negocio no anula', 'Usuario no válido');
select prueba.como('sin@prueba.cl');
select prueba.falla($q$select guia_cliente('{"us":"x","nom":"Y"}')$q$, 'sin licencia de guías', 'no están activas');
select prueba.falla($q$select guia_informe(current_date)$q$, 'informe sin licencia', 'no están activas');
select prueba.como('');
select prueba.falla($q$select guia_cliente('{"us":"adm","nom":"Y"}')$q$, 'sin sesión', null);
reset role;
set role anon;
select prueba.falla($q$select * from guias$q$, 'anónimo no lee guías', 'permission');
reset role;

-- 12. Sin licencia de inventario: la guía no mueve stock
update licencias set activa = false where modulo = 'inventario';
set role authenticated;
select prueba.como('g@prueba.cl');
select guia_guardar('{"id":"g5","tipo":"despacho","doc":"Boleta","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"mayorista","cod":"6000","cant":1}]}');
select prueba.ok((select not inv from guias where id = 'g5') and (select stock from productos where id = 'pc') = 60 - 12,
                 'sin inventario: no descuenta stock');
select guia_anular('{"id":"g5","us":"adm"}');
select prueba.ok((select stock from productos where id = 'pc') = 60 - 12, 'sin inventario: anular no devuelve stock');
reset role;

-- 13. IVA exento (precios brutos): el del producto enlazado o, sin producto, el del precio; el abono se reparte
update productos set exento = true, u = u + 1000 where id = 'pf';
update guia_precios set exento = true, u = u + 1000 where cod = '6000';   -- enlazado a pc (no exento): manda el producto
set role authenticated;
select prueba.como('g@prueba.cl');
select prueba.ok((guia_lista('{"us":"adm","lista":"oferta","cod":"6290","nom":"Coca-Cola 3L","pu":2650,"pack":6,"exento":true,"confirmar":true}')->>'exento')::boolean,
                 'precio sin producto: se marca exento');
select prueba.ok((guia_lista('{"us":"adm","lista":"oferta","cod":"6290","nom":"Coca-Cola 3L oferta","pu":2650,"pack":6,"confirmar":true}')->>'exento')::boolean,
                 'editar sin mandar exento lo mantiene');
select prueba.ok((guia_guardar('{"id":"x1","tipo":"despacho","doc":"Factura","us":"adm","cliente":{"nom":"x"},
        "items":[{"lista":"mayorista","cod":"6000","cant":1},{"lista":"mayorista","cod":"6002","cant":1},{"lista":"oferta","cod":"6290","cant":1}]}')->>'exento')::numeric
                 = 16140 + 15900, 'guía: exento = producto exento + precio exento (no el precio de un producto afecto)');
select prueba.ok((select string_agg(cod || ':' || exento, ',' order by n) from guia_items where guia_id = 'x1') = '6000:false,6002:true,6290:true',
                 'cada línea guarda si es exenta');
select prueba.ok((select exento from guias where id = 'x1') = 32040 and (select total from guias where id = 'x1') = 48840, 'guias.exento guardado');
select guia_lista('{"us":"adm","lista":"consignacion","cod":"6653","nom":"Coca-Cola 3L","pu":2950,"pack":6,"exento":true}');
select prueba.ok((guia_guardar('{"id":"x2","tipo":"consignacion","doc":"Factura","us":"adm","abono":6650,"cliente":{"nom":"x"},
        "items":[{"lista":"consignacion","cod":"6653","cant":1},{"lista":"retorno","cod":"6654","cant":1}]}')->>'exento')::numeric
                 = 12000, 'abono repartido: 17.700 exento de 20.650, total 14.000 → exento 12.000');
select prueba.ok((guia_guardar('{"id":"x1","editar":true,"tipo":"despacho","doc":"Factura","us":"adm","cliente":{"nom":"x"},
        "items":[{"lista":"mayorista","cod":"6000","cant":2}]}')->>'exento')::numeric = 0, 'al editar se recalcula el exento');
select prueba.ok((guia_guardar('{"id":"x2","tipo":"consignacion","doc":"Factura","us":"adm","cliente":{"nom":"x"},"items":[{"lista":"retorno","cod":"6654","cant":1}]}')->>'exento')::numeric = 12000,
                 'reintento devuelve el exento guardado');
reset role;
