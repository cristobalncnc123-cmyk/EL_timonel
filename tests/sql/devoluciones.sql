-- Pruebas de las devoluciones parciales de la Caja (escenario "devoluciones", Caja 1.42).
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('dv@prueba.cl'), ('dv2@prueba.cl');
select admin_alta_negocio('Devuelve', 'dv@prueba.cl', array['pos', 'inventario']);
select admin_alta_negocio('Otro', 'dv2@prueba.cl', array['pos']);
do $$
declare n text := (select id from negocios where nombre = 'Devuelve');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values
    (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1),
    (n, 'ven', 'Vero Vende', 'empleado', pin_hash('ven', '5555'), 1);
  insert into productos (negocio_id, id, nom, pre, stock, u, exento) values
    (n, 'beb', 'Bebida', 2000, 10, 1, false),
    (n, 'cig', 'Cigarros', 5000, 10, 1, true),
    (n, 'pan', 'Pan', 2400, 0, 1, false);
end $$;

set role authenticated;
select prueba.como('dv@prueba.cl');
select usuario_entrar('adm', '1234')->>'pase' as pa \gset
select usuario_entrar('ven', '5555')->>'pase' as pv \gset

-- Fondo de la caja: $20.000 (ingreso de efectivo)
select pos_caja_mov(jsonb_build_object('id', 'fondo', 'motivo', 'ingreso', 'monto', 20000, 'us', 'adm', 'pase', :'pa'));
-- Venta: 3 bebidas ($6.000) + 1 cigarro ($5.000) = $11.000, descuento $1.000 → $10.000 en efectivo
select pos_cobrar(jsonb_build_object('id', 'v1', 'us', 'ven', 'us_nom', 'Vero Vende', 'medio', 'efectivo', 'recibido', 10000,
  'descuento', 1000, 'desc_aut', 'adm',
  'items', jsonb_build_array(jsonb_build_object('pid', 'beb', 'pre', 2000, 'cant', 3), jsonb_build_object('pid', 'cig', 'pre', 5000, 'cant', 1))));
select prueba.ok((select total from ventas where id = 'v1') = 10000 and (select stock from productos where id = 'beb') = 7,
                 'devoluciones: venta de $10.000 (con $1.000 de descuento); quedan 7 bebidas');
select (pos_caja()->>'en_caja')::numeric as caja0 \gset

-- 1. Permisos y validaciones
select prueba.falla($$select pos_devolver(jsonb_build_object('id', 'd0', 'venta_id', 'v1', 'us', 'ven', 'pase', '$$ || :'pv' || $$',
                      'mot', 'No le gustó', 'items', '[{"n":1,"cant":1}]'::jsonb))$$,
                    'devoluciones: un vendedor sin el PIN de un admin no puede', 'autorización de un administrador');
select prueba.falla($$select pos_devolver(jsonb_build_object('id', 'd0', 'venta_id', 'v1', 'us', 'ven', 'pase', '$$ || :'pv' || $$',
                      'aut_pase', '$$ || :'pv' || $$', 'mot', 'X', 'items', '[{"n":1,"cant":1}]'::jsonb))$$,
                    'devoluciones: el pase de un vendedor no sirve como autorización', 'autorización de un administrador');
select prueba.falla($$select pos_devolver(jsonb_build_object('id', 'd0', 'venta_id', 'v1', 'us', 'adm', 'pase', '$$ || :'pa' || $$',
                      'items', '[{"n":1,"cant":1}]'::jsonb))$$, 'devoluciones: pide el motivo', 'motivo');
select prueba.falla($$select pos_devolver(jsonb_build_object('id', 'd0', 'venta_id', 'v1', 'us', 'adm', 'pase', '$$ || :'pa' || $$',
                      'mot', 'X', 'items', '[{"n":1,"cant":4}]'::jsonb))$$, 'devoluciones: no más de lo que se vendió', 'quedan 3');
select prueba.falla($$select pos_devolver(jsonb_build_object('id', 'd0', 'venta_id', 'v1', 'us', 'adm', 'pase', '$$ || :'pa' || $$',
                      'mot', 'X', 'items', '[{"n":7,"cant":1}]'::jsonb))$$, 'devoluciones: la línea debe ser de la venta', 'no es de la venta');
select prueba.falla($$select pos_devolver(jsonb_build_object('id', 'd0', 'venta_id', 'v1', 'us', 'adm', 'pase', '$$ || :'pa' || $$',
                      'mot', 'X', 'items', '[]'::jsonb))$$, 'devoluciones: hay que elegir productos', 'Elige');
select prueba.falla($$select pos_devolver(jsonb_build_object('id', 'd0', 'venta_id', 'v1', 'us', 'adm', 'pase', '$$ || :'pa' || $$',
                      'mot', 'X', 'items', '[{"n":1,"cant":1},{"n":1,"cant":1}]'::jsonb))$$, 'devoluciones: una línea no se repite', 'repetida');

-- 2. Un vendedor con el PIN de la admin devuelve 1 bebida: su parte de lo pagado = 2.000 × 10.000 / 11.000 = $1.818
select pos_devolver(jsonb_build_object('id', 'd1', 'venta_id', 'v1', 'us', 'ven', 'pase', :'pv', 'aut_pase', :'pa',
                    'mot', 'Venía abierta', 'caja', 'principal', 'items', '[{"n":1,"cant":1}]'::jsonb)) as d1 \gset
select prueba.ok((:'d1'::jsonb->>'monto')::numeric = 1818 and (:'d1'::jsonb->>'efectivo')::numeric = 1818
                 and (:'d1'::jsonb->>'aut_nom') = 'Ana Admin' and (:'d1'::jsonb->>'us_nom') = 'Vero Vende'
                 and (:'d1'::jsonb->>'numero')::int = 1,
                 'devoluciones: 1 bebida devuelve $1.818 en efectivo (descuento repartido), N° 1, autorizada por la admin');
select prueba.ok((select stock from productos where id = 'beb') = 8, 'devoluciones: la bebida vuelve al stock (8)');
select prueba.ok((select count(*) from movimientos where pid = 'beb' and tipo = 'entrada' and mot = 'devolución') = 1,
                 'devoluciones: queda el movimiento de entrada "devolución"');
select prueba.ok((select devuelto from ventas where id = 'v1') = 1818 and (select devuelto from venta_items where venta_id = 'v1' and n = 1) = 1,
                 'devoluciones: la venta y la línea anotan lo devuelto');
select prueba.ok((pos_caja()->>'en_caja')::numeric = :caja0 - 1818,
                 'devoluciones: el efectivo de la caja baja $1.818');
select prueba.ok((pos_caja()->'abierta'->>'parciales')::int = 1 and (pos_caja()->'abierta'->>'devoluciones_efectivo')::numeric = 1818
                 and (pos_caja()->'abierta'->'devs'->0->>'mot') = 'Venía abierta',
                 'devoluciones: el turno la muestra con su motivo y la resta del efectivo');
select prueba.ok((pos_devolver(jsonb_build_object('id', 'd1', 'venta_id', 'v1', 'us', 'adm', 'mot', 'X', 'items', '[{"n":1,"cant":1}]'::jsonb))->>'repetida')::boolean
                 and (select stock from productos where id = 'beb') = 8 and (select count(*) from pos_devoluciones) = 1,
                 'devoluciones: reintento con el mismo id no devuelve dos veces');
select prueba.falla($$select pos_anular('v1', 'adm', 'Error', '$$ || :'pa' || $$')$$,
                    'devoluciones: una venta con devoluciones ya no se anula entera', 'tiene devoluciones');

-- 3. Una admin devuelve el resto (2 bebidas y el cigarro): justo lo que faltaba, $8.182; lo exento en proporción
select pos_devolver(jsonb_build_object('id', 'd2', 'venta_id', 'v1', 'us', 'adm', 'pase', :'pa', 'mot', 'Se arrepintió',
                    'items', '[{"n":1,"cant":2},{"n":2,"cant":1}]'::jsonb)) as d2 \gset
select prueba.ok((:'d2'::jsonb->>'monto')::numeric = 8182 and (select devuelto from ventas where id = 'v1') = 10000
                 and (:'d2'::jsonb->>'exento')::numeric = round(5000 * 10000 / 11000.0),
                 'devoluciones: devolver todo lo que queda devuelve exacto lo que faltaba ($8.182), con su parte exenta');
select prueba.ok((select stock from productos where id = 'cig') = 10 and (select stock from productos where id = 'beb') = 10,
                 'devoluciones: todo el stock volvió');
select prueba.falla($$select pos_devolver(jsonb_build_object('id', 'd3', 'venta_id', 'v1', 'us', 'adm', 'pase', '$$ || :'pa' || $$',
                      'mot', 'X', 'items', '[{"n":1,"cant":1}]'::jsonb))$$, 'devoluciones: no queda nada por devolver', 'quedan 0');

-- 4. No puede salir más efectivo del que hay en la caja
select pos_cobrar(jsonb_build_object('id', 'v2', 'us', 'adm', 'medio', 'debito',
  'items', jsonb_build_array(jsonb_build_object('pid', 'cig', 'pre', 5000, 'cant', 8))));
select (pos_caja()->>'en_caja')::numeric as caja1 \gset
select pos_caja_mov(jsonb_build_object('id', 'retiro', 'motivo', 'retiro', 'monto', :caja1 - 3000, 'us', 'adm', 'pase', :'pa'));
select prueba.falla($$select pos_devolver(jsonb_build_object('id', 'd4', 'venta_id', 'v2', 'us', 'adm', 'pase', '$$ || :'pa' || $$',
                      'mot', 'X', 'items', '[{"n":1,"cant":1}]'::jsonb))$$,
                    'devoluciones: siempre en efectivo, y no más del que hay en la caja (venta con débito)', 'No hay suficiente efectivo');
select prueba.ok((select stock from productos where id = 'cig') = 2 and (select devuelto from venta_items where venta_id = 'v2') = 0,
                 'devoluciones: si se rechaza, nada cambia (stock ni lo devuelto)');

-- 5. Kilos: se puede devolver medio kilo
select pos_cobrar(jsonb_build_object('id', 'v3', 'us', 'adm', 'medio', 'efectivo', 'recibido', 3000,
  'items', jsonb_build_array(jsonb_build_object('pid', 'pan', 'pre', 2400, 'cant', 1.25))));
select pos_devolver(jsonb_build_object('id', 'd5', 'venta_id', 'v3', 'us', 'adm', 'pase', :'pa', 'mot', 'Pan duro',
                    'items', '[{"n":1,"cant":0.5}]'::jsonb)) as d5 \gset
select prueba.ok((:'d5'::jsonb->>'monto')::numeric = 1200 and (select stock from productos where id = 'pan') = -1.25 + 0.5,
                 'devoluciones: medio kilo de pan devuelve $1.200 y vuelve al stock');

-- 6. Fiado: primero se descuenta de la deuda; en efectivo solo lo que sobra
select pos_cobrar('{"id":"fv1","medio":"fiado","us":"adm","fiado":{"cliente":"fc1","nom":"Don Juan","aut":"adm"},
  "items":[{"pid":"beb","pre":2000,"cant":3}]}');
select fiado_abonar(jsonb_build_object('id', 'ab1', 'cliente', 'fc1', 'monto', 5000, 'medio', 'transferencia', 'us', 'adm', 'pase', :'pa'));
select (pos_caja()->>'en_caja')::numeric as caja2 \gset
select pos_devolver(jsonb_build_object('id', 'd6', 'venta_id', 'fv1', 'us', 'adm', 'pase', :'pa', 'mot', 'Sobraron',
                    'items', '[{"n":1,"cant":2}]'::jsonb)) as d6 \gset
select prueba.ok((:'d6'::jsonb->>'monto')::numeric = 4000 and (:'d6'::jsonb->>'fiado')::numeric = 1000
                 and (:'d6'::jsonb->>'efectivo')::numeric = 3000 and (:'d6'::jsonb->>'saldo')::numeric = 0,
                 'devoluciones: venta fiada ($6.000, abonó $5.000): devolver $4.000 salda la deuda de $1.000 y entrega $3.000 en efectivo');
select prueba.ok((pos_caja()->>'en_caja')::numeric = :caja2 - 3000, 'devoluciones: de la caja sale solo lo que sobró ($3.000)');
select prueba.ok((select medio from fiado_movs where id = 'd:d6') = 'devolucion', 'devoluciones: el descuento de la deuda queda como abono "devolucion"');
select prueba.falla($$select fiado_abono_anular(jsonb_build_object('id', 'd:d6', 'us', 'adm', 'pase', '$$ || :'pa' || $$'))$$,
                    'devoluciones: ese abono no se anula a mano', 'devolución');

-- 7. El informe cuenta lo vendido sin lo devuelto
select pos_informe(jsonb_build_object('us', 'adm', 'pase', :'pa', 'desde', (now() at time zone 'America/Santiago')::date,
                                      'hasta', (now() at time zone 'America/Santiago')::date)) as inf \gset
select prueba.ok((:'inf'::jsonb->'totales'->>'total')::numeric = (10000 - 10000) + 40000 + (3000 - 1200) + (6000 - 4000)
                 and (:'inf'::jsonb->'totales'->>'devuelto')::numeric = 10000 + 1200 + 4000,
                 'devoluciones: el informe da el total sin lo devuelto y cuánto se devolvió');
select prueba.ok((select (x->>'unidades')::numeric from jsonb_array_elements(:'inf'::jsonb->'productos') x where x->>'pid' = 'beb') = 1,
                 'devoluciones: el informe cuenta las unidades que no se devolvieron (bebidas: 3 + 3 − 5 = 1)');

-- 8. El cierre las resta del efectivo y queda con ellas
select (pos_caja()->>'en_caja')::numeric as caja3 \gset
select pos_cerrar(jsonb_build_object('id', 'z1', 'contado', :caja3, 'us', 'adm', 'pase', :'pa')) as z1 \gset
select prueba.ok((:'z1'::jsonb->>'diferencia')::numeric = 0 and (select count(*) from pos_devoluciones where cierre_id = 'z1') = 4,
                 'devoluciones: el cierre cuadra con las 4 devoluciones del turno y las guarda');
select prueba.ok((select detalle->>'parciales_efectivo' from pos_cierres where id = 'z1')::numeric = 1818 + 8182 + 1200 + 3000,
                 'devoluciones: el detalle del cierre trae lo devuelto en efectivo');

-- 9. Otro negocio no ve ni devuelve
select prueba.como('dv2@prueba.cl');
select prueba.ok((select count(*) from pos_devoluciones) = 0, 'devoluciones: otro negocio no las ve');
select prueba.falla($$insert into pos_devoluciones (id, negocio_id, numero, venta_id, monto) values ('x', mi_negocio(), 1, 'v', 1)$$,
                    'devoluciones: no se escriben directo', 'permission denied');
reset role;
