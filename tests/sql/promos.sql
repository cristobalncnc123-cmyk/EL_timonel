-- Pruebas de promociones de la Caja (escenario "promos").
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('pr@prueba.cl'), ('pr2@prueba.cl');
select admin_alta_negocio('Promos', 'pr@prueba.cl', array['pos']);
select admin_alta_negocio('Otro', 'pr2@prueba.cl', array['pos']);
do $$
declare n text := (select id from negocios where nombre = 'Promos');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values
    (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1),
    (n, 'ven', 'Vero Vende', 'empleado', pin_hash('ven', '5555'), 1);
end $$;

set role authenticated;
select prueba.como('pr@prueba.cl');

-- 1. La tabla de promociones
insert into pos_promos (id, nom, tipo, n, precio, prods, u)
values ('p1', '3 bebidas por $5.000', 'n_por', 3, 5000, '[{"pid":"b1"},{"pid":"b2"}]', 1);
select prueba.ok((select count(*) from pos_promos) = 1 and (select negocio_id from pos_promos where id = 'p1') = mi_negocio(),
                 'se guarda una promoción del negocio');
select prueba.falla($$insert into pos_promos (id, nom, tipo) values ('px', 'X', 'regalo')$$, 'tipo de promoción desconocido', 'check');
select prueba.falla($$delete from pos_promos where id = 'p1'$$, 'las promociones no se borran directo', 'permission denied');
update pos_promos set del = true, u = 2 where id = 'p1';
select prueba.ok((select del from pos_promos where id = 'p1'), 'se quitan con del = true');
select prueba.como('pr2@prueba.cl');
select prueba.ok((select count(*) from pos_promos) = 0, 'otro negocio no ve las promociones');
select prueba.como('pr@prueba.cl');

-- 2. Cobrar con promoción
select pos_cobrar('{"id":"v1","us":"ven","us_nom":"Vero Vende","medio":"efectivo","recibido":10000,
  "items":[{"nom":"Bebida","pre":2000,"cant":3}],
  "promos":[{"id":"p1","nom":"3 bebidas por $5.000","veces":1,"ahorro":1000}]}') as r1 \gset
select prueba.ok((:'r1'::jsonb->>'total')::numeric = 5000 and (:'r1'::jsonb->>'promo')::numeric = 1000
                 and (:'r1'::jsonb->>'vuelto')::numeric = 5000,
                 'venta de $6.000 con promo de $1.000: total $5.000, vuelto $5.000');
select prueba.ok((select descuento from ventas where id = 'v1') = 1000 and (select promo from ventas where id = 'v1') = 1000
                 and (select promos->0->>'nom' from ventas where id = 'v1') = '3 bebidas por $5.000'
                 and (select desc_aut_nom from ventas where id = 'v1') is null,
                 'el ahorro queda en descuento y en promo, con su detalle, sin pedir autorización');
select pos_cobrar('{"id":"v2","us":"ven","us_nom":"Vero Vende","descuento":500,"desc_aut":"adm",
  "items":[{"nom":"Bebida","pre":2000,"cant":3}],"promos":[{"id":"p1","nom":"P","veces":1,"ahorro":1000}]}') as r2 \gset
select prueba.ok((:'r2'::jsonb->>'total')::numeric = 4500 and (select descuento from ventas where id = 'v2') = 1500
                 and (select promo from ventas where id = 'v2') = 1000 and (select desc_aut_nom from ventas where id = 'v2') = 'Ana Admin',
                 'promo + descuento a mano: $6.000 − 1.000 − 500 = $4.500; la autorización es del descuento a mano');
select prueba.ok((pos_cobrar('{"id":"v1","us":"ven","items":[{"nom":"Bebida","pre":2000,"cant":3}]}')->>'promo')::numeric = 1000,
                 'reintento: devuelve la misma venta con su promo');
select prueba.falla($$select pos_cobrar('{"id":"v3","us":"ven","items":[{"nom":"A","pre":1000,"cant":1}],"promos":[{"nom":"Mala","ahorro":-5}]}')$$,
                    'ahorro negativo', 'no válida');
select prueba.falla($$select pos_cobrar('{"id":"v4","us":"ven","items":[{"nom":"A","pre":1000,"cant":1}],"promos":[{"nom":"Mucha","ahorro":800}],"descuento":300}')$$,
                    'promo + descuento más que el total', 'más que el total');
select prueba.ok((select count(*) from ventas where id in ('v3', 'v4')) = 0, 'las ventas rechazadas no quedan');
select pos_cobrar('{"id":"v5","us":"ven","items":[{"nom":"A","pre":1000,"cant":1}],"promos":[{"nom":"Cero","ahorro":0}]}');
select prueba.ok((select promo from ventas where id = 'v5') = 0 and (select promos from ventas where id = 'v5') is null,
                 'una promo de $0 no se guarda');
-- Exento proporcional al total con promo: 2 exentos de $1.000 + 1 afecto de $2.000, promo $1.000 → total 3.000, exento 1.500
select pos_cobrar('{"id":"v6","us":"ven","items":[{"nom":"Pan","pre":1000,"cant":2,"exento":true},{"nom":"B","pre":2000,"cant":1}],
  "promos":[{"nom":"P","ahorro":1000}]}') as r6 \gset
select prueba.ok((:'r6'::jsonb->>'total')::numeric = 3000 and (select exento from ventas where id = 'v6') = 1500,
                 'el exento se reparte también con la promoción');
