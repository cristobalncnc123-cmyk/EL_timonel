-- Pruebas de pagos a proveedores (escenario "pagos"): facturas por pagar, cheques y tope por proveedor.
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('pg@prueba.cl'), ('pg2@prueba.cl');
select admin_alta_negocio('Pagos', 'pg@prueba.cl', array['pos']);
select admin_alta_negocio('Otro', 'pg2@prueba.cl', array['pos']);

set role authenticated;
select prueba.como('pg@prueba.cl');

-- 1. Tope por proveedor
insert into proveedores (id, nom, dias, tope, u) values ('pv1', 'Distribuidora Norte', '{1,4}', 150000, 1);
select prueba.ok((select tope from proveedores where id = 'pv1') = 150000, 'proveedores: guardan el tope que se le deja en el turno');
insert into proveedores (id, nom, u) values ('pv2', 'Lácteos', 1);
select prueba.ok((select tope from proveedores where id = 'pv2') = 0, 'proveedores: sin tope = 0');
select prueba.falla($$insert into proveedores (id, nom, tope, u) values ('pvx', 'Malo', -1, 1)$$, 'proveedores: el tope no es negativo', 'check');
update proveedores set entrega = '{4}', u = 2 where id = 'pv1';
select prueba.ok((select entrega = '{4}' and dias = '{1,4}' from proveedores where id = 'pv1') and (select entrega = '{}' from proveedores where id = 'pv2'),
                 'proveedores: días en que llega el pedido, aparte de los días en que se le pide (vacío por defecto)');
select prueba.falla($$update proveedores set entrega = '{7}', u = 3 where id = 'pv1'$$, 'proveedores: los días de llegada van de 0 a 6', 'check');

-- 2. Facturas por pagar
insert into prov_facturas (id, prov_id, prov_nom, numero, monto, emision, vence, us, u)
values ('f1', 'pv1', 'Distribuidora Norte', '1234', 250000, current_date - 20, current_date - 2, 'Ana', 1),
       ('f2', 'pv2', 'Lácteos', '88', 80000, current_date, current_date + 5, 'Ana', 1);
select prueba.ok((select count(*) from prov_facturas where estado = 'pendiente') = 2 and (select negocio_id from prov_facturas where id = 'f1') = mi_negocio()
                 and (select srv from prov_facturas where id = 'f1') > 0, 'facturas: se guardan pendientes en el negocio con su hora srv');
select prueba.falla($$insert into prov_facturas (id, prov_nom, monto, vence) values ('fx', 'X', 0, current_date)$$, 'facturas: el monto es mayor que 0', 'check');
select prueba.falla($$insert into prov_facturas (id, prov_nom, monto) values ('fx', 'X', 100)$$, 'facturas: la fecha de vencimiento es obligatoria', 'null');
select prueba.falla($$insert into prov_facturas (id, prov_nom, monto, vence) values ('fx', '  ', 100, current_date)$$, 'facturas: el proveedor es obligatorio', 'check');
select prueba.falla($$update prov_facturas set estado = 'pagada', u = 2 where id = 'f1'$$, 'facturas: pagada necesita cómo se pagó', 'check');
select prueba.falla($$update prov_facturas set estado = 'pagada', pago_medio = 'trueque', u = 2 where id = 'f1'$$, 'facturas: medio de pago conocido', 'check');
select prueba.falla($$delete from prov_facturas where id = 'f1'$$, 'facturas: no se borran directo', 'permission denied');

-- 3. Cheques
insert into prov_cheques (id, prov_id, prov_nom, numero, banco, monto, emision, cobro, u)
values ('c1', 'pv1', 'Distribuidora Norte', '000123', 'Banco Estado', 250000, current_date, current_date + 3, 1);
update prov_facturas set estado = 'pagada', pago_medio = 'cheque', cheque_id = 'c1', pago_fecha = current_date, u = 2 where id = 'f1';
select prueba.ok((select estado = 'pagada' and cheque_id = 'c1' from prov_facturas where id = 'f1'), 'facturas: se pagan con un cheque');
select prueba.falla($$update prov_cheques set estado = 'perdido', u = 2 where id = 'c1'$$, 'cheques: estado conocido', 'check');
select prueba.falla($$insert into prov_cheques (id, prov_nom, monto) values ('cx', 'X', 100)$$, 'cheques: la fecha de cobro es obligatoria', 'null');
update prov_cheques set estado = 'cobrado', cobrado_t = current_date, u = 2 where id = 'c1';
update prov_cheques set estado = 'pendiente', u = 1 where id = 'c1';
select prueba.ok((select estado from prov_cheques where id = 'c1') = 'cobrado', 'cheques: un cambio más antiguo (u menor) no pisa el último');
select prueba.falla($$delete from prov_cheques where id = 'c1'$$, 'cheques: no se borran directo', 'permission denied');

-- 4. Otro negocio no ve nada
select prueba.como('pg2@prueba.cl');
select prueba.ok((select count(*) from prov_facturas) = 0 and (select count(*) from prov_cheques) = 0, 'otro negocio no ve facturas ni cheques');
select prueba.falla($$insert into prov_facturas (id, negocio_id, prov_nom, monto, vence) values ('fz', (select id from negocios where nombre = 'Pagos'), 'X', 1, current_date)$$,
                    'no se escribe en otro negocio', 'row-level security');
select prueba.como('pg@prueba.cl');
select prueba.ok((select count(*) from prov_facturas) = 2, 'el negocio sigue viendo sus 2 facturas');
