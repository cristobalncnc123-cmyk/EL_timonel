-- Pruebas de supabase/demo.sql (escenario "demo"): cuenta de demostración.
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('demo@prueba.cl'), ('real@prueba.cl'), ('op@prueba.cl');
select admin_alta_negocio('Negocio para demo', 'demo@prueba.cl', array['pos', 'inventario', 'guias']) as demo \gset
select admin_alta_negocio('Cliente real', 'real@prueba.cl', array['pos']) as real \gset
insert into plataforma_admins (user_id) select id from auth.users where email = 'op@prueba.cl';
insert into productos (negocio_id, id, cod, nom, pre, stock, u) values (:'real', 'r1', '7801', 'Real', 1000, 5, 1);

-- Sin marcar como demostración no se puede cargar ni borrar nada
do $$ begin
  perform demo_cargar((select id from negocios where nombre = 'Cliente real'));
  perform prueba.ok(false, 'demo: un negocio sin marcar no se carga');
exception when others then perform prueba.ok(sqlerrm like '%no es de demostración%', 'demo: un negocio sin marcar no se carga ni se borra');
end $$;
select prueba.ok((select count(*) from productos where negocio_id = :'real') = 1, 'demo: el cliente real sigue intacto');

-- Las apps (rol authenticated, cuenta de cliente) no pueden usarlas
set role authenticated;
select prueba.como('demo@prueba.cl');
do $$ begin
  perform demo_cargar(mi_negocio());
  perform prueba.ok(false, 'demo: una app no puede cargar la demostración');
exception when others then perform prueba.ok(sqlerrm like '%permission denied%' or sqlerrm like '%permiso%', 'demo: una app no puede llamar demo_cargar (' || sqlerrm || ')');
end $$;
do $$ begin
  perform op_demo_marcar(mi_negocio(), 'Negocio para demo');
  perform prueba.ok(false, 'demo: un cliente no puede marcar su negocio');
exception when others then perform prueba.ok(sqlerrm like '%administradora de El Timonel%', 'demo: solo el administrador de El Timonel puede marcar una demostración');
end $$;
reset role;

-- El operador la marca (con el nombre exacto) y se carga
select set_config('demo.id', :'demo', false), set_config('demo.real', :'real', false);
set role authenticated;
select prueba.como('op@prueba.cl');
do $$ begin
  perform op_demo_marcar(current_setting('demo.id'), 'otro nombre');
  perform prueba.ok(false, 'demo: pide el nombre exacto');
exception when others then perform prueba.ok(sqlerrm like '%nombre exacto%', 'demo: para marcarla hay que escribir el nombre exacto');
end $$;
select op_demo_marcar(:'demo', 'Negocio para demo') as r1 \gset
reset role;
select prueba.ok((:'r1'::jsonb->>'productos')::int = 32 and (:'r1'::jsonb->>'ventas')::int > 400 and (:'r1'::jsonb->>'cierres')::int = 29,
                 'demo: carga 32 productos, más de 400 ventas y 29 cierres (' || :'r1' || ')');
select prueba.ok((select nombre from negocios where id = :'demo') = 'Almacén Demo' and (select demo from negocios where id = :'demo'), 'demo: el negocio queda como "Almacén Demo" y marcado');
select prueba.ok((select temp_msg like '¡Felices fiestas!%' and temp_desde <= current_date and temp_hasta >= current_date and color is null from negocios where id = :'demo'),
                 'demo: trae un mensaje de temporada vigente de ejemplo (y el color de la app)');
select prueba.ok((select count(*) from usuarios where negocio_id = :'demo' and not del) = 3
             and (select h from usuarios where negocio_id = :'demo' and id = 'demo-adm') = pin_hash('demo-adm', '1234'),
                 'demo: 3 usuarios con PIN (Carolina 1234)');
select prueba.ok((select count(*) from ventas where negocio_id = :'demo' and cierre_id is null and estado = 'ok') between 4 and 40
             and (select max(t) from ventas where negocio_id = :'demo') <= now(),
                 'demo: el turno de hoy está abierto con algunas ventas y ninguna en el futuro');
select prueba.ok(not exists (select 1 from ventas v where negocio_id = :'demo'
                               and total <> (select sum(subtotal) from venta_items i where i.venta_id = v.id)),
                 'demo: el total de cada venta es la suma de sus productos');
select prueba.ok(not exists (select 1 from pos_cierres c where negocio_id = :'demo'
                               and (esperado <> 20000 + efectivo - devol_efectivo + ingresos - egresos or contado - esperado <> diferencia or rev_t is null)),
                 'demo: los cierres cuadran (esperado = fondo + efectivo ± movimientos) y están revisados');
select prueba.ok((select count(*) from pos_cierres where negocio_id = :'demo' and diferencia <> 0) between 1 and 12, 'demo: algunos cierres con sobrante o faltante');
select prueba.ok((select count(*) from movimientos where negocio_id = :'demo' and mot = 'venta')
                 = (select count(*) from venta_items where negocio_id = :'demo') and
                 (select count(*) from movimientos where negocio_id = :'demo' and tipo = 'entrada' and mot = 'Compra a proveedor') > 50,
                 'demo: cada producto vendido tiene su movimiento y hay ingresos de mercadería');
select prueba.ok((select count(*) from productos where negocio_id = :'demo' and stock <= min and min > 0) >= 3, 'demo: hay productos bajo el mínimo');
select prueba.ok(exists (select 1 from fiado_movs where negocio_id = :'demo' and tipo = 'cargo') and exists (select 1 from fiado_movs where negocio_id = :'demo' and tipo = 'abono')
             and not exists (select 1 from fiado_movs f where tipo = 'cargo' and negocio_id = :'demo' and not exists (select 1 from ventas v where 'v:' || v.id = f.id and v.medio = 'fiado')),
                 'demo: fiado con cargos (de ventas en fiado) y abonos');
select prueba.ok((select count(*) from guias where negocio_id = :'demo') = 22 and not exists (select 1 from guias g where negocio_id = :'demo'
                   and (total <= 0 or total <> (select sum(total) from guia_items i where i.guia_id = g.id))),
                 'demo: 22 guías con productos y su total');
select prueba.ok((select ultimo from correlativos where negocio_id = :'demo' and tipo = 'venta') = (select max(numero) from ventas where negocio_id = :'demo')
             and (select ultimo from correlativos where negocio_id = :'demo' and tipo = 'guia_despacho') = (select max(numero) from guias where negocio_id = :'demo' and tipo = 'despacho'),
                 'demo: los correlativos siguen desde el último número');

-- La demostración funciona en las apps: cobrar, cerrar e informe
set role authenticated;
select prueba.como('demo@prueba.cl');
select usuario_entrar('demo-ped', '1111')->>'pase' as pp \gset
select prueba.ok(:'pp' <> '', 'demo: Pedro entra con su PIN 1111');
select (pos_cobrar(('{"id":"dx1","us":"demo-ped","us_nom":"Pedro","items":[{"pid":"' || (select id from productos where nom = 'Bebida cola 1,5 L') || '","nom":"Bebida cola 1,5 L","pre":1990,"cant":1}]}')::jsonb)->>'numero')::bigint as nv \gset
select prueba.ok(:nv = (select max(numero) from ventas), 'demo: una venta nueva sigue el correlativo');
select usuario_entrar('demo-adm', '1234')->>'pase' as pa \gset
select set_config('demo.pa', :'pa', false);
select prueba.ok((pos_informe(('{"us":"demo-adm","pase":"' || :'pa' || '","desde":"' || (current_date - 29) || '","hasta":"' || current_date || '"}')::jsonb)->'totales'->>'ventas')::int > 400, 'demo: el informe de ventas del mes tiene datos');
select prueba.ok((select count(*) from pos_promos where not del and activa) = 3
             and (select string_agg(tipo, ',' order by orden) from pos_promos) = 'n_por,lleva_paga,combo',
                 'demo: trae 3 promociones de ejemplo (una de cada tipo)');
select prueba.ok((select count(*) from proveedores where not del) = 4
             and not exists (select 1 from productos p where not del and p.prov <> '' and not exists (select 1 from proveedores v where v.nom = p.prov))
             and (select tel from proveedores where nom = 'Distribuidora Norte') like '569000%',
                 'demo: trae 4 proveedores de ejemplo con los nombres de los productos y teléfonos de mentira');
select prueba.ok((select count(*) from prov_facturas where estado = 'pendiente' and not del) = 3
             and exists (select 1 from prov_facturas where estado = 'pendiente' and vence < current_date)
             and (select count(*) from prov_cheques where estado = 'pendiente') = 2
             and (select tope from proveedores where nom = 'Distribuidora Norte') = 150000
             and (select entrega = '{4}' and dias = '{3}' from proveedores where nom = 'Mayorista Central')
             and not exists (select 1 from prov_facturas f where f.cheque_id is not null and not exists (select 1 from prov_cheques c where c.id = f.cheque_id)),
                 'demo: pagos a proveedores con una factura vencida, cheques por cobrar y topes');
select prueba.ok(not exists (select 1 from caja_chica) and not exists (select 1 from caja_movs where medio = 'chica')
             and exists (select 1 from caja_movs where medio = 'transferencia')
             and not exists (select 1 from caja_movs where medio = 'otro' and coalesce(nota, '') = '')
             and exists (select 1 from caja_movs where medio = 'otro' and cierre_id is null)
             and (pos_caja()->'abierta'->>'fuera_otro')::numeric = 18000,
                 'demo: pagos con «otros» (con nota, uno hoy) y por transferencia, sin caja chica');
select prueba.ok((pos_caja()->'abierta'->>'guias')::numeric > 0 and (pos_caja()->'abierta'->>'guias_debito')::numeric > 0
             and jsonb_array_length(pos_caja()->'abierta'->'guias_l') = 2
             and (select g.pago from caja_movs m join guias g on g.id = m.guia_id where m.motivo = 'guia' and m.medio = 'caja') = 'pagada',
                 'demo: hoy se pagaron 2 guías en la caja (la consignación quedó pagada)');
select prueba.ok((pos_cobrar(('{"id":"dx2","us":"demo-ped","us_nom":"Pedro","items":[{"pid":"' || (select id from productos where nom = 'Bebida cola 1,5 L') || '","nom":"Bebida cola 1,5 L","pre":1990,"cant":3}],'
                 || '"promos":[{"id":"x","nom":"3 bebidas 1,5 L por $5.000","veces":1,"ahorro":970}]}')::jsonb)->>'total')::numeric = 5000,
                 'demo: se puede vender con la promoción');
do $$ begin
  perform usuario_guardar(jsonb_build_object('us', 'demo-adm', 'pase', current_setting('demo.pa'), 'id', 'demo-adm', 'nom', 'Carolina', 'rol', 'admin', 'pin', '9999'));
  perform prueba.ok(false, 'demo: no se cambia el PIN de Carolina');
exception when others then perform prueba.ok(sqlerrm like '%no se pueden cambiar Carolina%', 'demo: no se cambia el PIN ni el rol de los usuarios de muestra');
end $$;
select prueba.ok((usuario_guardar(jsonb_build_object('us', 'demo-adm', 'pase', current_setting('demo.pa'), 'id', 'visita', 'nom', 'Visita', 'rol', 'empleado', 'pin', '4321'))->>'id') = 'visita',
                 'demo: un visitante sí puede crear otro usuario para probar');
do $$ begin
  perform demo_reiniciar_todas();
  perform prueba.ok(false, 'demo: una app no reinicia todas');
exception when others then perform prueba.ok(sqlerrm like '%permission denied%', 'demo: una app no puede llamar demo_reiniciar_todas');
end $$;
do $$ begin
  perform demo_cuenta();
  perform prueba.ok(false, 'demo: una app no lee la cuenta de la demo');
exception when others then perform prueba.ok(sqlerrm like '%permission denied%', 'demo: una app no puede llamar demo_cuenta');
end $$;
reset role;
select demo_reiniciar_todas() as nrein \gset
select prueba.ok((demo_cuenta()->>'uid')::uuid in (select user_id from miembros where negocio_id = :'demo')
             and (demo_cuenta()->>'email') = (select email from auth.users where id = (demo_cuenta()->>'uid')::uuid),
                 'demo: demo_cuenta da la cuenta y el correo del negocio de demostración');
select prueba.ok(:nrein = 1 and not exists (select 1 from usuarios where id = 'visita') and not exists (select 1 from ventas where id = 'dx2')
             and (select count(*) from pos_promos where negocio_id = :'demo') = 3 and (select count(*) from proveedores where negocio_id = :'demo') = 4,
                 'demo: el reinicio de cada noche limpia lo que hicieron los visitantes y no duplica las promociones');
select prueba.ok((select count(*) from productos where negocio_id = :'real') = 1, 'demo: el reinicio solo toca las demostraciones');
select prueba.ok((select count(*) from ventas where negocio_id = :'demo' and medio = 'efectivo' and redondeo <> 0) > 0
             and not exists (select 1 from ventas where negocio_id = :'demo' and (redondeo <> pos_redondeo(total) and medio = 'efectivo' or medio <> 'efectivo' and redondeo <> 0
                                                                                  or recibido < total + redondeo)),
                 'demo: las ventas en efectivo traen el redondeo de la Ley 20.956');
select prueba.ok((select count(*) from pos_devoluciones where negocio_id = :'demo' and cierre_id is not null) = 1
             and (select count(*) from ventas where negocio_id = :'demo' and devuelto > 0) = 1
             and (select sum(diferencia) from pos_cierres where negocio_id = :'demo'
                   and (detalle->>'parciales')::int = 1) is not null,
                 'demo: trae una devolución parcial de ejemplo, dentro de un cierre, sin repetirse al reiniciar');

-- Reiniciar: borra lo agregado y vuelve a cargar; el cliente real no se toca
set role authenticated;
select prueba.como('op@prueba.cl');
select op_demo_reiniciar(:'demo') as r2 \gset
do $$ begin
  perform op_demo_reiniciar(current_setting('demo.real'));
  perform prueba.ok(false, 'demo: no reinicia un negocio real');
exception when others then perform prueba.ok(sqlerrm like '%no es de demostración%', 'demo: no reinicia un negocio que no es de demostración');
end $$;
select prueba.ok(exists (select 1 from jsonb_array_elements(op_clientes()) c where c->>'id' = :'demo' and (c->>'demo')::boolean), 'demo: el panel la muestra como demostración');
reset role;
select prueba.ok(not exists (select 1 from ventas where id = 'dx1'), 'demo: reiniciar borra lo que se hizo en la demostración');
select prueba.ok((select count(*) from productos where negocio_id = :'demo') = 32 and (select count(*) from usuarios where negocio_id = :'demo') = 3, 'demo: reiniciar no duplica nada');
select prueba.ok((select count(*) from productos where negocio_id = :'real') = 1 and (select count(*) from licencias where negocio_id = :'demo') = 3, 'demo: el cliente real y las licencias siguen');

-- Borrar desde el panel un negocio con de todo (guías, fiado, caja): no queda nada
set role authenticated;
select prueba.como('op@prueba.cl');
select op_borrar_negocio(:'demo', 'Almacén Demo') as rb \gset
reset role;
select prueba.ok(not exists (select 1 from negocios where id = :'demo') and not exists (select 1 from guias where negocio_id = :'demo')
             and not exists (select 1 from fiado_movs where negocio_id = :'demo') and not exists (select 1 from caja_movs where negocio_id = :'demo'),
                 'borrar negocio: también borra guías, fiado y movimientos de caja');
select prueba.ok(not exists (select 1 from pos_promos where negocio_id = :'demo'), 'borrar negocio: también borra sus promociones');
select prueba.ok(not exists (select 1 from proveedores where negocio_id = :'demo'), 'borrar negocio: también borra sus proveedores');
select prueba.ok(not exists (select 1 from prov_facturas where negocio_id = :'demo') and not exists (select 1 from prov_cheques where negocio_id = :'demo'),
                 'borrar negocio: también borra facturas y cheques de proveedores');
