-- Pruebas del redondeo del pago en efectivo, Ley 20.956 (escenario "redondeo", Caja 1.50).
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('rd@prueba.cl');
select admin_alta_negocio('Redondeo', 'rd@prueba.cl', array['pos']);
do $$
declare n text := (select id from negocios where nombre = 'Redondeo');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1);
end $$;

set role authenticated;
select prueba.como('rd@prueba.cl');

-- 1. La regla: 1 a 5 baja, 6 a 9 sube
select prueba.ok(pos_redondeo(999) = 1 and pos_redondeo(1001) = -1 and pos_redondeo(1005) = -5 and pos_redondeo(1006) = 4
                 and pos_redondeo(1000) = 0 and pos_redondeo(2368) = 2 and pos_redondeo(2363) = -3,
                 'redondeo: 1 a 5 baja y 6 a 9 sube al múltiplo de $10');

select (pos_caja()->>'en_caja')::numeric as caja0 \gset

-- 2. Efectivo $999 → se paga $1.000, sin vuelto
select pos_cobrar('{"id":"r1","us":"adm","us_nom":"Ana Admin","medio":"efectivo","recibido":1000,"redondeo":1,
  "items":[{"nom":"Tomates","pre":1900,"cant":0.526}]}') as r1 \gset
select prueba.ok((:'r1'::jsonb->>'total')::numeric = 999 and (:'r1'::jsonb->>'redondeo')::numeric = 1 and (:'r1'::jsonb->>'vuelto')::numeric = 0,
                 'redondeo: $999 en efectivo se paga $1.000 (total queda $999, vuelto $0)');
select prueba.ok((select total from ventas where id = 'r1') = 999 and (select redondeo from ventas where id = 'r1') = 1,
                 'redondeo: la venta guarda el total exacto y el redondeo');
-- La app no puede inventar el redondeo: lo calcula la base
select pos_cobrar('{"id":"r2","us":"adm","us_nom":"Ana Admin","medio":"efectivo","recibido":5000,"redondeo":50,
  "items":[{"nom":"Pan","pre":1003,"cant":1}]}') as r2 \gset
select prueba.ok((:'r2'::jsonb->>'redondeo')::numeric = -3 and (:'r2'::jsonb->>'vuelto')::numeric = 4000,
                 'redondeo: $1.003 se paga $1.000 (vuelto de $5.000 = $4.000), aunque la app mande otro número');
select prueba.falla($$select pos_cobrar('{"id":"r3","us":"adm","medio":"efectivo","recibido":995,"redondeo":0,"items":[{"nom":"X","pre":999,"cant":1}]}')$$,
                    'redondeo: recibido menor que el total redondeado', 'menor que el total');
-- Otro medio: exacto
select pos_cobrar('{"id":"r4","us":"adm","us_nom":"Ana Admin","medio":"debito","redondeo":1,"items":[{"nom":"X","pre":999,"cant":1}]}') as r4 \gset
select prueba.ok((select redondeo from ventas where id = 'r4') = 0, 'redondeo: con débito se cobra exacto');
-- Una app antigua (sin el campo) sigue como antes
select pos_cobrar('{"id":"r5","us":"adm","us_nom":"Ana Admin","medio":"efectivo","recibido":1000,"items":[{"nom":"X","pre":999,"cant":1}]}') as r5 \gset
select prueba.ok((select redondeo from ventas where id = 'r5') = 0 and (:'r5'::jsonb->>'vuelto')::numeric = 1,
                 'redondeo: una app antigua no lo envía y se cobra exacto');
-- Reintento: la misma venta devuelve el mismo redondeo
select prueba.ok((pos_cobrar('{"id":"r1","us":"adm","medio":"efectivo","recibido":1000,"redondeo":1,"items":[{"nom":"Tomates","pre":1900,"cant":0.526}]}')->>'redondeo')::numeric = 1,
                 'redondeo: al reintentar la venta responde el mismo redondeo');

-- 3. La caja cuenta lo que entró de verdad: 1000 + 1000 + 999 (r1, r2, r5)
select prueba.ok((pos_caja()->>'en_caja')::numeric = :caja0 + 1000 + 1000 + 999
                 and (pos_caja()->'abierta'->>'redondeo')::numeric = 1 - 3
                 and (pos_caja()->'abierta'->>'total')::numeric = 999 + 1003 + 999 + 999,
                 'redondeo: el efectivo de la caja suma lo cobrado con redondeo; el total de ventas, el exacto');

-- 4. Anular devuelve lo que se pagó ($1.000)
select pos_anular('r1', 'adm', 'Prueba', null, 'principal');
select prueba.ok((pos_caja()->>'en_caja')::numeric = :caja0 + 1000 + 999, 'redondeo: anular una venta saca de la caja lo que se pagó con el redondeo');

-- 5. El cierre cuadra con lo contado
select (pos_cerrar(jsonb_build_object('id', 'c1', 'us', 'adm', 'us_nom', 'Ana Admin', 'contado', :caja0 + 1999, 'deja', 0, 'caja', 'principal'))) as c1 \gset
select prueba.ok((select esperado from pos_cierres where id = 'c1') = :caja0 + 1999, 'redondeo: el cierre espera el efectivo con el redondeo');

-- 6. Por precio (Caja 1.50): $1.500 de algo a $9.000 el kilo = 0,166667 kg y la línea da justo $1.500
select pos_cobrar('{"id":"k1","us":"adm","us_nom":"Ana Admin","medio":"debito","items":[{"nom":"Cecina","pre":9000,"cant":0.166667}]}') as k1 \gset
select prueba.ok((:'k1'::jsonb->>'total')::numeric = 1500 and (select cant from venta_items where venta_id = 'k1') = 0.166667
                 and (select subtotal from venta_items where venta_id = 'k1') = 1500,
                 'kilos con 6 decimales: $1.500 de cecina a $9.000 = 0,166667 kg y la línea da $1.500');
-- Devolver "0,167" (lo que se ve) cuenta como todo lo que queda
select usuario_entrar('adm', '1234')->>'pase' as pa \gset
select pos_caja_mov(jsonb_build_object('id', 'fondo', 'motivo', 'ingreso', 'monto', 5000, 'us', 'adm', 'pase', :'pa'));
select pos_devolver(jsonb_build_object('id', 'dk1', 'venta_id', 'k1', 'us', 'adm', 'us_nom', 'Ana Admin', 'pase', :'pa', 'caja', 'principal', 'mot', 'Prueba',
                                       'items', '[{"n":1,"cant":0.167}]'::jsonb)) as dk1 \gset
select prueba.ok((:'dk1'::jsonb->>'monto')::numeric = 1500 and (select devuelto from venta_items where venta_id = 'k1') = 0.166667,
                 'kilos con 6 decimales: devolver 0,167 de 0,166667 kg devuelve todo ($1.500)');
