-- Pruebas de cómo se paga a un proveedor (efectivo de la caja, caja chica o transferencia) y del saldo de la caja chica (escenario "caja_chica").
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('cc@prueba.cl'), ('cc2@prueba.cl');
select admin_alta_negocio('Chica', 'cc@prueba.cl', array['pos']);
select admin_alta_negocio('Otro', 'cc2@prueba.cl', array['pos']);
do $$
declare n text := (select id from negocios where nombre = 'Chica');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values
    (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1),
    (n, 'ven', 'Vero Vende', 'empleado', pin_hash('ven', '5555'), 1);
end $$;

set role authenticated;
select prueba.como('cc@prueba.cl');
select usuario_entrar('adm', '1234')->>'pase' as pa \gset
select usuario_entrar('ven', '5555')->>'pase' as pv \gset

-- 1. Efectivo en la caja: una venta de $30.000
select pos_cobrar('{"id":"v1","medio":"efectivo","items":[{"pre":30000,"cant":1,"nom":"Algo"}]}');
select prueba.ok((pos_caja()->>'en_caja')::numeric = 30000, 'hay $30.000 en la caja');

-- 2. Caja chica vacía: no alcanza
select prueba.ok((caja_chica_datos()->>'saldo')::numeric = 0, 'caja chica: parte en $0');
select prueba.falla(format($$select pos_caja_mov('{"id":"m1","motivo":"proveedor","medio":"chica","monto":5000,"proveedor":"Pan","us":"ven","pase":"%s"}')$$, :'pv'),
                    'caja chica: sin saldo no se paga con ella', 'No alcanza la caja chica');

-- 3. Cargar: solo administrador
select prueba.falla(format($$select caja_chica_mov('{"id":"c1","tipo":"carga","monto":50000,"us":"ven","pase":"%s"}')$$, :'pv'),
                    'caja chica: un vendedor no la carga', 'administrador');
select caja_chica_mov(format('{"id":"c1","tipo":"carga","monto":50000,"nota":"Fondo","us":"adm","pase":"%s"}', :'pa')::jsonb);
select caja_chica_mov(format('{"id":"c1","tipo":"carga","monto":50000,"nota":"Fondo","us":"adm","pase":"%s"}', :'pa')::jsonb);
select prueba.ok((caja_chica_datos()->>'saldo')::numeric = 50000 and (select count(*) from caja_chica) = 1, 'caja chica: carga de $50.000 (reintentar no duplica)');
select prueba.ok((pos_caja()->>'en_caja')::numeric = 30000, 'caja chica: una carga de afuera no toca la caja');

-- 4. Pagos a proveedor por cada medio
select pos_caja_mov(format('{"id":"m2","motivo":"proveedor","medio":"chica","monto":12000,"proveedor":"Pan","us":"ven","pase":"%s"}', :'pv')::jsonb);
select pos_caja_mov(format('{"id":"m3","motivo":"proveedor","medio":"transferencia","monto":80000,"proveedor":"Lácteos","us":"ven","pase":"%s"}', :'pv')::jsonb);
select pos_caja_mov(format('{"id":"m4","motivo":"proveedor","monto":10000,"proveedor":"Bebidas","us":"ven","pase":"%s"}', :'pv')::jsonb);
select prueba.ok((caja_chica_datos()->>'saldo')::numeric = 38000, 'caja chica: el pago con caja chica la descuenta');
select prueba.ok((pos_caja()->>'en_caja')::numeric = 20000, 'caja: solo el pago en efectivo de la caja sale de ella (una transferencia de $80.000 no)');
select prueba.ok((pos_caja()->'abierta'->>'egresos')::numeric = 10000 and (pos_caja()->'abierta'->>'proveedores')::numeric = 10000
                 and jsonb_array_length(pos_caja()->'abierta'->'movs') = 1, 'cierre: el cuadre solo cuenta lo que salió de la caja');
select prueba.ok((pos_caja()->'abierta'->>'fuera_chica')::numeric = 12000 and (pos_caja()->'abierta'->>'fuera_transf')::numeric = 80000
                 and jsonb_array_length(pos_caja()->'abierta'->'fuera') = 2, 'cierre: los pagos con caja chica y transferencia van aparte');
select prueba.ok((select medio from caja_movs where id = 'm4') = 'caja', 'una app antigua (sin medio) paga con efectivo de la caja');
select prueba.falla(format($$select pos_caja_mov('{"id":"m5","motivo":"retiro","medio":"transferencia","monto":1000,"us":"adm","pase":"%s"}')$$, :'pa'),
                    'solo un pago a proveedor puede no salir de la caja', 'Solo un pago a proveedor');
select prueba.falla(format($$select pos_caja_mov('{"id":"m5","motivo":"proveedor","medio":"cheque","monto":1000,"proveedor":"X","us":"adm","pase":"%s"}')$$, :'pa'),
                    'medio de pago conocido', 'Medio de pago no válido');
select prueba.falla(format($$select pos_caja_mov('{"id":"m5","motivo":"proveedor","medio":"chica","monto":40000,"proveedor":"X","us":"ven","pase":"%s"}')$$, :'pv'),
                    'caja chica: no se paga más de lo que tiene', 'No alcanza la caja chica');
select pos_caja_mov(format('{"id":"m6","motivo":"proveedor","medio":"chica","monto":40000,"proveedor":"X","us":"ven","pase":"%s","sin_red":true}', :'pv')::jsonb);
select prueba.ok((caja_chica_datos()->>'saldo')::numeric = -2000, 'caja chica: sin internet se acepta igual (la plata ya salió)');
select pos_caja_mov_anular(format('{"id":"m6","us":"adm","pase":"%s"}', :'pa')::jsonb);
select prueba.ok((caja_chica_datos()->>'saldo')::numeric = 38000, 'caja chica: anular el pago lo devuelve a la caja chica');

-- 5. Cargar sacando de la caja
select prueba.falla(format($$select caja_chica_mov('{"id":"c2","tipo":"carga","monto":25000,"de_caja":"principal","us":"adm","pase":"%s"}')$$, :'pa'),
                    'caja chica: no se saca de la caja más efectivo del que hay', 'No hay suficiente efectivo');
select caja_chica_mov(format('{"id":"c2","tipo":"carga","monto":15000,"de_caja":"principal","us":"adm","pase":"%s"}', :'pa')::jsonb);
select prueba.ok((caja_chica_datos()->>'saldo')::numeric = 53000 and (pos_caja()->>'en_caja')::numeric = 5000
                 and (pos_caja()->'abierta'->>'a_chica')::numeric = 15000, 'caja chica: una carga sacada de la caja es un egreso de la caja');
select prueba.falla($$select pos_caja_mov_anular('{"id":"cc:c2","us":"adm"}')$$, 'el egreso de una carga se anula desde la caja chica', 'caja chica');

-- 6. Ajuste al contar
select caja_chica_mov(format('{"id":"c3","tipo":"ajuste","contado":52000,"nota":"Faltaban","us":"adm","pase":"%s"}', :'pa')::jsonb);
select prueba.ok((caja_chica_datos()->>'saldo')::numeric = 52000 and (select monto from caja_chica where id = 'c3') = -1000, 'caja chica: el ajuste deja el saldo en lo contado');
select prueba.ok((caja_chica_mov(format('{"id":"c4","tipo":"ajuste","contado":52000,"us":"adm","pase":"%s"}', :'pa')::jsonb)->>'cuadra')::boolean
                 and not exists (select 1 from caja_chica where id = 'c4'), 'caja chica: si cuadra no se guarda nada');

-- 7. Anular una carga
select caja_chica_anular(format('{"id":"c2","us":"adm","pase":"%s"}', :'pa')::jsonb);
select prueba.ok((caja_chica_datos()->>'saldo')::numeric = 37000 and (pos_caja()->>'en_caja')::numeric = 20000
                 and (select anulado from caja_movs where id = 'cc:c2'), 'caja chica: anular una carga de la caja devuelve el efectivo a la caja');
select prueba.falla(format($$select caja_chica_anular('{"id":"c1","us":"adm","pase":"%s"}')$$, :'pa'),
                    'caja chica: no se anula una carga ya usada', 'menos de $0');
select prueba.falla(format($$select caja_chica_anular('{"id":"c3","us":"ven","pase":"%s"}')$$, :'pv'), 'caja chica: un vendedor no anula', 'administrador');
select prueba.ok(jsonb_array_length(caja_chica_datos()->'movs') = 5 and caja_chica_datos()->'movs'->0->>'tipo' in ('carga', 'ajuste', 'pago'),
                 'caja chica: lista cargas, ajustes y pagos');

-- 7b. "Otros" (Caja 1.65): no sale de la caja y exige la nota de dónde salió la plata
select prueba.falla(format($$select pos_caja_mov('{"id":"o1","motivo":"proveedor","medio":"otro","monto":5000,"proveedor":"Pan","nota":"  ","us":"ven","pase":"%s"}')$$, :'pv'),
                    'otros: sin nota no se acepta', 'de dónde salió la plata');
select prueba.falla(format($$select pos_caja_mov('{"id":"o2","motivo":"ingreso","medio":"otro","monto":5000,"nota":"x","us":"ven","pase":"%s"}')$$, :'pv'),
                    'otros: solo en un pago a proveedor', 'Solo un pago a proveedor');
select pos_caja_mov(format('{"id":"o3","motivo":"proveedor","medio":"otro","monto":7000,"proveedor":"Pan","nota":"Lo pagó el dueño","us":"ven","pase":"%s"}', :'pv')::jsonb);
select prueba.ok((pos_caja()->>'en_caja')::numeric = 20000 and (pos_caja()->'abierta'->>'fuera_otro')::numeric = 7000
                 and exists (select 1 from jsonb_array_elements(pos_caja()->'abierta'->'fuera') x where x->>'medio' = 'otro' and x->>'nota' = 'Lo pagó el dueño'),
                 'otros: no cambia el efectivo de la caja y sale aparte con su nota');

-- 8. El cierre guarda el cuadre sin los pagos de afuera
select pos_cerrar(format('{"id":"z1","fondo":0,"contado":20000,"us":"adm","pase":"%s"}', :'pa')::jsonb) as z \gset
select prueba.ok((select diferencia from pos_cierres where id = 'z1') = 0 and (select count(*) from caja_movs where cierre_id = 'z1') = 6,
                 'cierre: cuadra y los pagos de afuera quedan en ese turno');
select prueba.falla($$update caja_chica set monto = 1 where id = 'c1'$$, 'caja chica: no se escribe directo', 'permission denied');
select prueba.falla($$select caja_chica_saldo((select id from negocios limit 1))$$, 'caja chica: el saldo de otro negocio no se pide directo', 'permission denied');

-- 9. Otro negocio
select prueba.como('cc2@prueba.cl');
select prueba.ok((caja_chica_datos()->>'saldo')::numeric = 0 and (select count(*) from caja_chica) = 0, 'otro negocio no ve la caja chica');
