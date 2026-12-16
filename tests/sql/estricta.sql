-- Pruebas de supabase/seguridad_estricta.sql (etapa 4, escenario "estricta").
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('e@prueba.cl'), ('nuevo@prueba.cl');
select admin_alta_negocio('Estricto', 'e@prueba.cl', array['pos', 'guias', 'inventario']);
select admin_alta_negocio('Nuevo', 'nuevo@prueba.cl', array['pos']);
do $$
declare n text := (select id from negocios where nombre = 'Estricto');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values
    (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1),
    (n, 'ven', 'Vero Vende', 'empleado', pin_hash('ven', '5555'), 1);
  insert into productos (negocio_id, id, nom, pre, stock, u) values (n, 'p1', 'Bebida', 1000, 100, 1);
end $$;
select prueba.ok((select estricto from seguridad_ajustes where id = 1), 'modo estricto activado');

set role authenticated;
select prueba.como('e@prueba.cl');

-- 1. La tabla usuarios
select prueba.ok((select count(*) from usuarios) = 2, 'la app sigue viendo los usuarios de su negocio');
select prueba.ok((select nom from usuarios where id = 'adm') = 'Ana Admin' and (select count(*) from usuarios where not del and rol = 'admin') = 1,
                 'la app lee id, nom, rol y del');
select prueba.falla($$select h from usuarios$$, 'la app no puede leer la huella del PIN (h)', 'permission denied');
select prueba.falla($$select * from usuarios$$, 'select * tampoco (las apps usan usuario_lista)', 'permission denied');
select prueba.falla($$insert into usuarios (id, nom, rol, h, u) values ('x', 'Pirata', 'admin', '', 9)$$, 'la app no puede crear usuarios directo', 'permission denied');
select prueba.falla($$update usuarios set rol = 'admin' where id = 'ven'$$, 'la app no puede cambiar el rol directo', 'permission denied');
select prueba.falla($$update usuarios set h = '' where id = 'adm'$$, 'la app no puede cambiar el PIN directo', 'permission denied');
select prueba.falla($$delete from usuarios where id = 'adm'$$, 'la app no puede borrar usuarios', 'permission denied');
reset role;
set role anon;
select prueba.falla($$select id from usuarios$$, 'sin sesión no se ve nada', 'permission denied');
reset role;
set role authenticated; select prueba.como('e@prueba.cl');

-- 2. Lo que usan las apps nuevas sigue funcionando
select prueba.ok(jsonb_array_length(usuario_lista()) = 2 and not (usuario_lista()->0 ? 'h'), 'usuario_lista funciona (sin h)');
select usuario_entrar('adm', '1234')->>'pase' as pase_adm \gset
select usuario_entrar('ven', '5555')->>'pase' as pase_ven \gset
select prueba.ok(length(:'pase_adm') = 64 and length(:'pase_ven') = 64, 'usuario_entrar entrega el pase');
select usuario_guardar(format('{"pase":"%s","us":"adm","nom":"Pedro","rol":"empleado","pin":"2468"}', :'pase_adm')::jsonb)->>'id' as pedro \gset
select prueba.ok((usuario_entrar(:'pedro', '2468')->>'ok')::boolean, 'usuario_guardar crea usuarios con el pase del admin');
select prueba.ok((usuario_guardar(format('{"pase":"%s","us":"adm","id":"%s","del":true}', :'pase_adm', :'pedro')::jsonb)->>'del')::boolean,
                 'usuario_guardar quita usuarios');
select usuario_codigo_nuevo(format('{"us":"adm","pase":"%s"}', :'pase_adm')::jsonb)->>'codigo' as codigo \gset
select prueba.ok((usuario_recuperar('adm', :'codigo', '4321')->>'ok')::boolean, 'recuperar el PIN con el código funciona');
select usuario_entrar('adm', '4321')->>'pase' as pase_adm \gset

-- 3. Sin pase no se puede (apps antiguas)
select prueba.falla($$select usuario_guardar('{"us":"adm","nom":"Luis","pin":"1111"}')$$, 'sin pase no se crean usuarios', 'PIN');
select prueba.falla($$select pos_anular('x', 'adm', 'x')$$, 'sin pase no se anula', 'PIN');
select prueba.falla($$select pos_cerrar('{"id":"z1","us":"adm","contado":0}')$$, 'sin pase no se cierra la caja', 'PIN');
select prueba.falla($$select pos_caja_mov('{"id":"m1","us":"ven","motivo":"ingreso","monto":1000}')$$, 'sin pase no hay ingresos ni egresos', 'PIN');
select prueba.falla($$select guia_lista('{"us":"ven"}')$$, 'sin pase Guías no funciona', 'PIN');
select prueba.falla($$select pos_anular('x', 'adm', 'x', 'pase-inventado')$$, 'un pase inventado no sirve', 'venció');

-- 4. Las ventas nunca se pierden (cola sin internet)
select pos_cobrar('{"id":"v1","us":"ven","items":[{"pid":"p1","pre":1000,"cant":1}]}');
select pos_cobrar('{"id":"v2","us":"ven","descuento":100,"desc_aut":"adm","items":[{"pid":"p1","pre":1000,"cant":1}]}');
select prueba.ok((select count(*) from ventas where id in ('v1', 'v2')) = 2 and (select stock from productos where id = 'p1') = 98,
                 'una venta sin pase se recibe igual y descuenta stock');
select prueba.ok((select desc_aut from ventas where id = 'v2') is null, 'sin pase el descuento queda "sin autorizar"');
select pos_cobrar(format('{"id":"v3","us":"ven","descuento":100,"desc_aut":"adm","desc_aut_pase":"%s","items":[{"pid":"p1","pre":1000,"cant":1}]}', :'pase_adm')::jsonb);
select prueba.ok((select desc_aut from ventas where id = 'v3') = 'adm', 'con el pase del admin el descuento queda autorizado');
select pos_cobrar('{"id":"pe1","us":"ven","items":[{"pid":"p1","pre":800,"pre_orig":1000,"pre_aut":"adm","cant":1}]}');
select prueba.ok((select pre_orig = 1000 and pre_aut is null from venta_items where venta_id = 'pe1'), 'sin pase el cambio de precio queda "sin autorizar"');
select pos_cobrar(format('{"id":"pe2","us":"ven","items":[{"pid":"p1","pre":800,"pre_orig":1000,"pre_aut":"adm","pre_aut_pase":"%s","cant":1}]}', :'pase_adm')::jsonb);
select prueba.ok((select pre_aut_nom from venta_items where venta_id = 'pe2') is not null, 'con el pase del admin el cambio de precio queda autorizado');

-- 5. Con pase todo funciona
select prueba.ok((pos_caja_mov(format('{"id":"m2","us":"ven","pase":"%s","motivo":"ingreso","monto":1000}', :'pase_ven')::jsonb)) is not null,
                 'con pase: ingreso de efectivo');
select prueba.ok(pos_anular('v1', 'adm', 'devolución', :'pase_adm')->>'estado' = 'anulada', 'con pase: anular');
select prueba.ok((guia_cliente(format('{"us":"ven","pase":"%s","nom":"Cliente"}', :'pase_ven')::jsonb)->>'cod') is not null, 'con pase: Guías');
select prueba.ok(pos_cerrar(format('{"id":"z2","us":"adm","pase":"%s","contado":0}', :'pase_adm')::jsonb) is not null, 'con pase: cerrar la caja');

-- 6. Negocio nuevo: el primer administrador se crea igual
select prueba.como('nuevo@prueba.cl');
select prueba.ok(usuario_guardar('{"nom":"Juana","rol":"admin","pin":"1234"}')->>'rol' = 'admin', 'negocio nuevo: el primer administrador se crea sin pase');
select prueba.falla($$select usuario_guardar('{"nom":"Pirata","rol":"admin","pin":"9999"}')$$, 'el segundo ya necesita pase', 'PIN');
reset role;
