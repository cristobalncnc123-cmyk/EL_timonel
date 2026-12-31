-- Pagos de guías en la Caja (Caja 1.68, escenario "guia_pago"): ventas en terreno con guía de despacho o consignación,
-- en efectivo (entra al cuadre) o débito / crédito / transferencia (aparte), enlazadas a la guía; la consignación pagada completa queda "Pagada".
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('gp@prueba.cl'), ('gp2@prueba.cl'), ('gp3@prueba.cl');
select admin_alta_negocio('Terreno', 'gp@prueba.cl', array['pos', 'guias']);
select admin_alta_negocio('Otro', 'gp2@prueba.cl', array['pos', 'guias']);
select admin_alta_negocio('SinGuias', 'gp3@prueba.cl', array['pos']);
do $$
declare n text := (select id from negocios where nombre = 'Terreno'); o text := (select id from negocios where nombre = 'Otro');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values
    (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1),
    (n, 'ven', 'Vero Vende', 'empleado', pin_hash('ven', '5555'), 1);
  insert into guias (id, negocio_id, tipo, numero, fecha, cli_nom, doc, subtotal, abono, total, estado, pago, us, us_nom) values
    ('gd1', n, 'despacho', 15, current_date, 'Minimarket Sol', 'Boleta', 50000, 0, 50000, 'activa', null, 'ven', 'Vero Vende'),
    ('gc1', n, 'consignacion', 15, current_date - 3, 'Don Pepe', 'Boleta', 30000, 0, 30000, 'activa', 'pendiente', 'ven', 'Vero Vende'),
    ('gc2', n, 'consignacion', 16, current_date - 2, 'Almacén Luz', 'Boleta', 8000, 0, 8000, 'activa', 'pagada', 'ven', 'Vero Vende'),
    ('gd2', n, 'despacho', 17, current_date, 'Kiosco', 'Boleta', 9000, 0, 9000, 'anulada', null, 'ven', 'Vero Vende'),
    ('gx1', o, 'despacho', 99, current_date, 'Ajeno', 'Boleta', 1000, 0, 1000, 'activa', null, 'x', 'X');
end $$;

set role authenticated;
select prueba.como('gp@prueba.cl');
select usuario_entrar('adm', '1234')->>'pase' as pa \gset
select usuario_entrar('ven', '5555')->>'pase' as pv \gset

-- 1. Buscar la guía
select prueba.ok(pos_guia_buscar('{"tipo":"despacho","numero":"15"}')->'guia'->>'cli_nom' = 'Minimarket Sol'
                 and (pos_guia_buscar('{"tipo":"despacho","numero":"15"}')->'guia'->>'falta')::numeric = 50000, 'buscar: la guía de despacho N° 15 con lo que falta');
select prueba.ok(pos_guia_buscar('{"tipo":"consignacion","numero":"15"}')->'guia'->>'cli_nom' = 'Don Pepe', 'buscar: el mismo número en consignación es otra guía');
select prueba.ok(pos_guia_buscar('{"tipo":"despacho","numero":"99"}')->'guia' = 'null'::jsonb and (pos_guia_buscar('{"tipo":"despacho","numero":"99"}')->>'guias')::boolean,
                 'buscar: una guía de otro negocio no se ve');
select prueba.ok((select string_agg((x->>'tipo') || (x->>'numero'), ',' order by (x->>'tipo'), (x->>'numero')) from jsonb_array_elements(pos_guia_buscar('{}')->'lista') x) = 'consignacion15,despacho15',
                 'buscar: la lista trae lo por cobrar (sin la pagada ni la anulada)');

-- 2. Pago en efectivo de un despacho, en dos partes
select pos_caja_mov(format('{"id":"g1","motivo":"guia","guia_tipo":"despacho","guia_num":15,"monto":20000,"us":"ven","us_nom":"Vero Vende","pase":"%s"}', :'pv')::jsonb);
select pos_caja_mov(format('{"id":"g1","motivo":"guia","guia_tipo":"despacho","guia_num":15,"monto":20000,"us":"ven","us_nom":"Vero Vende","pase":"%s"}', :'pv')::jsonb);
select prueba.ok((select count(*) from caja_movs where guia_id = 'gd1') = 1 and (select guia_cli from caja_movs where id = 'g1') = 'Minimarket Sol'
                 and (select tipo from caja_movs where id = 'g1') = 'ingreso', 'efectivo: queda enlazado a la guía con su cliente (reintentar no duplica)');
select prueba.ok((pos_caja()->>'en_caja')::numeric = 20000 and (pos_caja()->'abierta'->>'guias')::numeric = 20000
                 and (pos_caja()->'abierta'->>'ingresos')::numeric = 20000, 'efectivo: entra al cuadre de la caja');
select prueba.falla(format($$select pos_caja_mov('{"id":"g2","motivo":"guia","guia_tipo":"despacho","guia_num":15,"monto":40000,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'no se paga más de lo que vale la guía', 'falta $30.000');
select pos_caja_mov(format('{"id":"g2","motivo":"guia","guia_tipo":"despacho","guia_num":15,"medio":"debito","monto":30000,"us":"ven","us_nom":"Vero Vende","pase":"%s"}', :'pv')::jsonb);
select prueba.ok((pos_caja()->>'en_caja')::numeric = 20000 and (pos_caja()->'abierta'->>'guias_debito')::numeric = 30000
                 and jsonb_array_length(pos_caja()->'abierta'->'guias_l') = 2 and jsonb_array_length(pos_caja()->'abierta'->'fuera') = 0,
                 'débito: no entra al efectivo, se informa aparte (no como pago a proveedor)');
select prueba.ok((pos_guia_buscar('{"tipo":"despacho","numero":"15"}')->'guia'->>'falta')::numeric = 0
                 and jsonb_array_length(pos_guia_buscar('{"tipo":"despacho","numero":"15"}')->'guia'->'pagos') = 2, 'buscar: la guía muestra sus pagos y que no falta nada');
select prueba.falla(format($$select pos_caja_mov('{"id":"g3","motivo":"guia","guia_tipo":"despacho","guia_num":15,"monto":1,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'una guía pagada completa no recibe más', 'ya está pagada completa');

-- 3. Consignación: pagada completa → "Pagada" en Guías
select pos_caja_mov(format('{"id":"g4","motivo":"guia","guia_tipo":"consignacion","guia_num":15,"medio":"transferencia","monto":10000,"us":"ven","us_nom":"Vero Vende","pase":"%s"}', :'pv')::jsonb);
select prueba.ok((select pago from guias where id = 'gc1') = 'pendiente', 'consignación: con un pago parcial sigue por pagar');
select prueba.ok((pos_caja_mov(format('{"id":"g5","motivo":"guia","guia_tipo":"consignacion","guia_num":15,"medio":"credito","monto":20000,"us":"ven","us_nom":"Vero Vende","pase":"%s"}', :'pv')::jsonb)->'guia'->>'pagada')::boolean,
                 'consignación: la Caja avisa que quedó pagada');
select prueba.ok((select pago from guias where id = 'gc1') = 'pagada' and (select pago_fecha from guias where id = 'gc1') is not null
                 and exists (select 1 from auditoria where accion = 'CONSIGNACION_PAGADA' and detalle like 'N° 15%Caja%'), 'consignación: pagada completa queda «Pagada» en Guías (con auditoría)');
select prueba.ok((pos_caja()->'abierta'->>'guias_transf')::numeric = 10000 and (pos_caja()->'abierta'->>'guias_credito')::numeric = 20000, 'cierre: transferencia y crédito por separado');
select prueba.falla(format($$select pos_caja_mov('{"id":"g6","motivo":"guia","guia_tipo":"consignacion","guia_num":16,"monto":8000,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'una consignación marcada pagada en Guías no se paga otra vez', 'ya está marcada como pagada');

-- 4. Anular: solo administrador; la consignación vuelve a quedar por pagar
select prueba.falla(format($$select pos_caja_mov_anular('{"id":"g5","us":"ven","pase":"%s"}')$$, :'pv'), 'anular un pago de guía: solo administrador', 'administrador');
select pos_caja_mov_anular(format('{"id":"g5","us":"adm","pase":"%s"}', :'pa')::jsonb);
select prueba.ok((select pago from guias where id = 'gc1') = 'pendiente' and exists (select 1 from auditoria where accion = 'CONSIGNACION_REABIERTA'),
                 'anular: la consignación vuelve a quedar por pagar');
select pos_caja_mov_anular(format('{"id":"g2","us":"adm","pase":"%s"}', :'pa')::jsonb);
select prueba.ok((pos_caja()->>'en_caja')::numeric = 20000, 'anular un pago con débito no toca el efectivo (no pide que alcance la caja)');

-- 5. Errores
select prueba.falla(format($$select pos_caja_mov('{"id":"g7","motivo":"guia","guia_tipo":"despacho","guia_num":17,"monto":100,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'una guía anulada no recibe pagos', 'está anulada');
select prueba.falla(format($$select pos_caja_mov('{"id":"g7","motivo":"guia","guia_tipo":"despacho","guia_num":500,"monto":100,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'una guía que no existe', 'No se encontró la guía de despacho N° 500');
select prueba.falla(format($$select pos_caja_mov('{"id":"g7","motivo":"guia","guia_tipo":"despacho","guia_num":99,"monto":100,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'una guía de otro negocio no se encuentra', 'No se encontró');
select prueba.falla(format($$select pos_caja_mov('{"id":"g7","motivo":"guia","monto":100,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'falta el número de la guía', 'Indica el tipo y el número');
select prueba.falla(format($$select pos_caja_mov('{"id":"g7","motivo":"guia","guia_tipo":"despacho","guia_num":15,"medio":"otro","monto":100,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'medio no válido para una guía', 'Medio de pago no válido');
select prueba.falla(format($$select pos_caja_mov('{"id":"g7","motivo":"ingreso","medio":"debito","monto":100,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'un ingreso normal no puede ser con débito', 'Medio de pago no válido');
select pos_caja_mov(format('{"id":"g8","motivo":"guia","guia_tipo":"despacho","guia_num":500,"monto":700,"sin_red":true,"us":"ven","pase":"%s"}', :'pv')::jsonb);
select prueba.ok((select guia_id is null and guia_num = 500 from caja_movs where id = 'g8'), 'sin internet: se acepta igual aunque no se encuentre (la plata ya entró)');

-- 6. Un negocio sin Guías anota el número a mano
select prueba.como('gp3@prueba.cl');
select pos_caja_mov('{"id":"s1","motivo":"guia","guia_tipo":"despacho","guia_num":321,"guia_cli":"Cliente a mano","monto":5000}'::jsonb);
select prueba.ok((select guia_num = 321 and guia_cli = 'Cliente a mano' from caja_movs where id = 's1')
                 and not (pos_guia_buscar('{"tipo":"despacho","numero":"321"}')->>'guias')::boolean, 'sin Guías: queda el número y el cliente escritos');

-- 7. El cierre los guarda
select prueba.como('gp@prueba.cl');
select pos_cerrar(format('{"id":"k1","fondo":0,"contado":20700,"deja":0,"us":"adm","pase":"%s"}', :'pa')::jsonb);
select prueba.ok((select ingresos from pos_cierres where id = 'k1') = 20700 and (select diferencia from pos_cierres where id = 'k1') = 0
                 and (select count(*) from caja_movs where cierre_id = 'k1' and motivo = 'guia') = 5, 'cierre: el efectivo de las guías cuadra y los pagos quedan en el cierre');
