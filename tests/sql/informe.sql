-- Pruebas de supabase/informe.sql (escenario "informe"): informe de ventas de la Caja.
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('i@prueba.cl'), ('i2@prueba.cl'), ('i3@prueba.cl');
select admin_alta_negocio('Informe', 'i@prueba.cl', array['pos']);
select admin_alta_negocio('Vecino', 'i2@prueba.cl', array['pos']);
select admin_alta_negocio('Sin caja', 'i3@prueba.cl', array['guias']);
do $$
declare n text := (select id from negocios where nombre = 'Informe');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values
    (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1),
    (n, 'ven', 'Vero Vende', 'empleado', pin_hash('ven', '5555'), 1);
  insert into productos (negocio_id, id, cod, nom, fam, pre, stock, u) values
    (n, 'p1', '7801', 'Bebida', 'Bebidas', 1000, 100, 1), (n, 'p2', '7802', 'Papas', 'Snacks', 500, 100, 1);
end $$;

set role authenticated;
select prueba.como('i@prueba.cl');
select usuario_entrar('adm', '1234')->>'pase' as pa \gset
select usuario_entrar('ven', '5555')->>'pase' as pv \gset
select pos_cobrar('{"id":"i1","us":"ven","us_nom":"Vero","items":[{"pid":"p1","nom":"Bebida","pre":1000,"cant":2}]}');
select pos_cobrar('{"id":"i2","us":"adm","us_nom":"Ana","medio":"debito","items":[{"pid":"p2","nom":"Papas","pre":500,"cant":1},{"pid":"p1","nom":"Bebida (pack x6)","pre":5000,"cant":1,"pack":6}]}');
select pos_cobrar('{"id":"i3","caja":"k2","us":"ven","us_nom":"Vero","medio":"credito","items":[{"nom":"Varios","pre":300,"cant":1}]}');
select pos_cobrar('{"id":"i4","us":"ven","us_nom":"Vero","items":[{"nom":"Varios","pre":700,"cant":1}]}');
select pos_anular('i4', 'adm', 'error', :'pa');
select pos_cobrar('{"id":"o1","us":"ven","us_nom":"Vero","items":[{"nom":"Antigua","pre":4000,"cant":1}]}');
reset role;
-- fechas: i1 ayer 10:30, i2 e i3 hoy 15:00 y 15:30 (hora del negocio); o1 hace 8 días (periodo anterior)
update ventas set t = ((now() at time zone 'America/Santiago')::date - 1 + time '10:30') at time zone 'America/Santiago' where id = 'i1';
update ventas set t = ((now() at time zone 'America/Santiago')::date + time '15:00') at time zone 'America/Santiago' where id in ('i2', 'i4');
update ventas set t = ((now() at time zone 'America/Santiago')::date + time '15:30') at time zone 'America/Santiago' where id = 'i3';
update ventas set t = ((now() at time zone 'America/Santiago')::date - 8 + time '12:00') at time zone 'America/Santiago' where id = 'o1';
set role authenticated;
select prueba.como('i@prueba.cl');
select (now() at time zone 'America/Santiago')::date as hoy \gset
select pos_informe(jsonb_build_object('us', 'adm', 'pase', :'pa', 'desde', :'hoy'::date - 6, 'hasta', :'hoy')) as r \gset

select prueba.ok((:'r'::jsonb->'totales'->>'ventas')::int = 3 and (:'r'::jsonb->'totales'->>'total')::numeric = 7800,
                 'informe 7 días: 3 ventas por $7.800 (sin la anulada ni la antigua)');
select prueba.ok((:'r'::jsonb->'totales'->>'anuladas')::int = 1 and (:'r'::jsonb->'totales'->>'anulado_total')::numeric = 700, 'anuladas aparte');
select prueba.ok((:'r'::jsonb->'totales'->>'unidades')::numeric = 10, 'unidades: 2 + 1 + pack de 6 + 1 = 10');
select prueba.ok((:'r'::jsonb->'anterior'->>'total')::numeric = 4000 and (:'r'::jsonb->'anterior'->>'ventas')::int = 1,
                 'periodo anterior (los 7 días antes) para comparar: $4.000');
select prueba.ok(jsonb_array_length(:'r'::jsonb->'por_dia') = 7
                 and (select sum((x->>'total')::numeric) from jsonb_array_elements(:'r'::jsonb->'por_dia') x) = 7800
                 and (select (x->>'total')::numeric from jsonb_array_elements(:'r'::jsonb->'por_dia') x where (x->>'d')::date = :'hoy'::date - 1) = 2000,
                 'por día: los 7 días (con $0 los vacíos); ayer $2.000');
select prueba.ok(jsonb_array_length(:'r'::jsonb->'por_hora') = 24 and (:'r'::jsonb->'por_hora'->15->>'ventas')::int = 2
                 and (:'r'::jsonb->'por_hora'->10->>'total')::numeric = 2000, 'por hora (hora del negocio): 15 h 2 ventas, 10 h $2.000');
select prueba.ok((select string_agg((x->>'medio') || '=' || (x->>'total')::numeric::int, ',') from jsonb_array_elements(:'r'::jsonb->'por_medio') x)
                 = 'debito=5500,efectivo=2000,credito=300', 'por medio de pago, de mayor a menor');
select prueba.ok((select string_agg((x->>'nom') || '=' || (x->>'total')::numeric::int || '/' || (x->>'ventas'), ',') from jsonb_array_elements(:'r'::jsonb->'por_vendedor') x)
                 = 'Ana Admin=5500/1,Vero Vende=2300/2', 'por vendedor con el nombre actual');
select prueba.ok((select string_agg((x->>'nom') || '=' || (x->>'total')::numeric::int, ',') from jsonb_array_elements(:'r'::jsonb->'por_caja') x)
                 = 'Caja 1=7500,k2=300', 'por caja (sin nombre guardado: Caja 1 / su id)');
select prueba.ok((select (x->>'unidades')::numeric = 8 and (x->>'total')::numeric = 7000 and x->>'nom' = 'Bebida' and (x->>'ventas')::int = 2
                    from jsonb_array_elements(:'r'::jsonb->'productos') x where x->>'pid' = 'p1'),
                 'productos: la Bebida junta suelta y en pack (8 unidades, $7.000) con su nombre');
select prueba.ok((:'r'::jsonb->'productos'->0->>'nom') = 'Bebida' and (:'r'::jsonb->>'productos_n')::int = 3, 'productos de mayor a menor venta');
select prueba.ok((select string_agg((x->>'fam') || '=' || (x->>'total')::numeric::int, ',') from jsonb_array_elements(:'r'::jsonb->'por_familia') x)
                 = 'Bebidas=7000,Snacks=500,Sin familia=300', 'por familia');
select prueba.ok((pos_informe(jsonb_build_object('us', 'adm', 'pase', :'pa', 'desde', :'hoy', 'caja', 'k2'))->'totales'->>'total')::numeric = 300,
                 'filtro por caja: solo la Caja 2');
select prueba.ok((pos_informe(jsonb_build_object('us', 'adm', 'pase', :'pa', 'desde', :'hoy'))->'totales'->>'total')::numeric = 5800,
                 'solo hoy: $5.800');
select prueba.falla($$select pos_informe(jsonb_build_object('us', 'ven', 'pase', '$$ || :'pv' || $$', 'desde', current_date))$$,
                    'un vendedor no ve el informe', 'administrador');
select prueba.falla($$select pos_informe(jsonb_build_object('us', 'adm', 'pase', '$$ || :'pa' || $$', 'desde', '2025-01-01', 'hasta', '2026-12-31'))$$,
                    'máximo un año', 'un año');
select prueba.falla($$select pos_informe(jsonb_build_object('us', 'adm', 'pase', '$$ || :'pa' || $$', 'desde', '2026-02-01', 'hasta', '2026-01-01'))$$,
                    'fechas al revés', 'fechas');
select prueba.falla($$select pos_informe('{"us":"ven","desde":"2026-01-01"}')$$, 'vendedor sin pase tampoco', 'administrador');
select prueba.falla($$select pos_informe('{"us":"nadie","desde":"2026-01-01"}')$$, 'usuario inventado no', 'Usuario no válido');
select prueba.ok((select count(*) from ventas where id = 'i1') = 1, 'el informe no cambia nada');
select prueba.como('i2@prueba.cl');
select prueba.falla($$select pos_informe(jsonb_build_object('us', 'adm', 'pase', '$$ || :'pa' || $$', 'desde', current_date))$$,
                    'otro negocio no usa el pase ajeno', null);
select prueba.como('i3@prueba.cl');
select prueba.falla($$select pos_informe('{"us":"adm","desde":"2026-01-01"}')$$, 'sin licencia de Caja', 'Punto de Venta');
reset role;
set role anon;
select prueba.falla($$select pos_informe('{}')$$, 'anónimo no', 'permission');
reset role;
