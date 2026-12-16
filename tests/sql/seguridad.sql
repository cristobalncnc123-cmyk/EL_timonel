-- Pruebas de supabase/seguridad.sql: PIN comprobado en el servidor (escenario "seguridad").
\set ON_ERROR_STOP 0

insert into auth.users (email) values ('s@prueba.cl'), ('otro@prueba.cl'), ('nuevo@prueba.cl');
select admin_alta_negocio('Seguro', 's@prueba.cl', array['pos', 'guias', 'inventario']);
select admin_alta_negocio('Otro', 'otro@prueba.cl', array['pos']);
select admin_alta_negocio('Nuevo', 'nuevo@prueba.cl', array['pos']);

do $$
declare n text := (select id from negocios where nombre = 'Seguro'); o text := (select id from negocios where nombre = 'Otro');
begin
  insert into usuarios (negocio_id, id, nom, rol, h, u) values
    (n, 'adm', 'Ana Admin', 'admin', pin_hash('adm', '1234'), 1),
    (n, 'ven', 'Vero Vende', 'empleado', pin_hash('ven', '5555'), 1),
    (o, 'o1', 'Otro Admin', 'admin', pin_hash('o1', '1111'), 1);
  insert into productos (negocio_id, id, nom, pre, stock, u) values (n, 'p1', 'Bebida', 1000, 100, 1);
end $$;

set role authenticated;
select prueba.como('s@prueba.cl');

-- 1. Entrar con el PIN y límite de intentos
select prueba.ok((usuario_entrar('ven', '0000')->>'ok')::boolean = false and (usuario_entrar('ven', '0001')->>'quedan')::int = 3,
                 'PIN malo: no entra y avisa cuántos intentos quedan');
select usuario_entrar('ven', '0002'); select usuario_entrar('ven', '0003');
select prueba.ok((usuario_entrar('ven', '0004')->>'espera')::int = 30, 'al 5º PIN malo: espera 30 s');
select prueba.ok((usuario_entrar('ven', '5555')->>'ok')::boolean = false, 'mientras espera, ni el PIN correcto entra');
reset role;
update usuario_intentos set espera_hasta = now() - interval '1 second';
set role authenticated; select prueba.como('s@prueba.cl');
select prueba.ok((usuario_entrar('ven', '0005')->>'espera')::int = 60, 'el siguiente fallo: espera el doble (60 s)');
reset role;
update usuario_intentos set espera_hasta = now() - interval '1 second';
set role authenticated; select prueba.como('s@prueba.cl');
select usuario_entrar('ven', '5555')->>'pase' as pase_ven \gset
select prueba.ok(length(:'pase_ven') = 64, 'PIN correcto: entrega un pase');
select usuario_entrar('adm', '1234')->>'pase' as pase_adm \gset
select prueba.ok((usuario_entrar('adm', '1234')->'usuario'->>'rol') = 'admin', 'el pase trae el rol del usuario');
reset role;
select prueba.ok(not exists (select 1 from usuario_intentos where us_id = 'ven'), 'al entrar se reinicia el contador');
select prueba.ok(not exists (select 1 from usuario_pases where pase_h = :'pase_adm') and exists (select 1 from usuario_pases where pase_h = pase_h(:'pase_adm')),
                 'la base guarda solo la huella del pase, no el pase');
set role authenticated; select prueba.como('s@prueba.cl');
select prueba.falla($$select * from usuario_pases$$, 'la app no puede leer los pases', 'permission denied');
select prueba.falla($$select * from usuario_intentos$$, 'la app no puede leer ni borrar los intentos', 'permission denied');
select prueba.falla($$select pase_exigir('adm', null, true)$$, 'la app no puede llamar las funciones internas', 'permission denied');
select prueba.ok(not (usuario_lista()->0 ? 'h') and jsonb_array_length(usuario_lista()) = 2, 'usuario_lista no muestra la huella del PIN');

-- 2. Crear y editar usuarios
select prueba.falla(format($$select usuario_guardar('{"pase":"%s","us":"ven","nom":"Pedro","rol":"empleado","pin":"2468"}')$$, :'pase_ven'),
                    'un vendedor no puede crear usuarios', 'Solo un administrador');
select usuario_guardar(format('{"pase":"%s","us":"adm","nom":"Pedro","rol":"empleado","pin":"2468"}', :'pase_adm')::jsonb)->>'id' as pedro \gset
reset role;
select prueba.ok((select h from usuarios where id = :'pedro') = pin_hash(:'pedro', '2468'), 'el administrador crea un vendedor; el PIN se convierte en la base');
set role authenticated; select prueba.como('s@prueba.cl');
select prueba.falla(format($$select usuario_guardar('{"pase":"%s","us":"adm","nom":"pedro","pin":"1111"}')$$, :'pase_adm'), 'no repite nombres (mayúsculas)', 'Ya existe');
select prueba.falla(format($$select usuario_guardar('{"pase":"%s","us":"adm","nom":"Vero Vendé","pin":"1111"}')$$, :'pase_adm'), 'no repite nombres (tildes)', 'Ya existe');
select prueba.falla(format($$select usuario_guardar('{"pase":"%s","us":"adm","nom":"Luis","pin":"12"}')$$, :'pase_adm'), 'PIN de 4 números', '4 números');
select prueba.falla(format($$select usuario_guardar('{"pase":"%s","us":"adm","nom":"Luis"}')$$, :'pase_adm'), 'usuario nuevo sin PIN', 'Falta el PIN');
select prueba.falla(format($$select usuario_guardar('{"pase":"%s","us":"adm","id":"adm","del":true}')$$, :'pase_adm'), 'nadie se quita a sí mismo', 'a ti mismo');
select prueba.falla(format($$select usuario_guardar('{"pase":"%s","us":"adm","id":"adm","rol":"empleado"}')$$, :'pase_adm'), 'debe quedar un administrador', 'al menos un administrador');
select prueba.falla(format($$select usuario_guardar('{"pase":"%s","us":"adm","id":"__rec","nom":"x","pin":"1111"}')$$, :'pase_adm'), 'la fila de recuperación no se edita', 'no se puede editar');
select prueba.falla(format($$select usuario_guardar('{"pase":"%s","us":"ven","nom":"Luis","pin":"1111"}')$$, :'pase_adm'), 'el pase debe ser del mismo usuario', 'no coincide');
-- cambiar el PIN de la vendedora anula su pase
select usuario_guardar(format('{"pase":"%s","us":"adm","id":"ven","pin":"7777"}', :'pase_adm')::jsonb);
select prueba.falla(format($$select guia_lista('{"us":"ven","pase":"%s"}')$$, :'pase_ven'), 'al cambiar el PIN, el pase anterior deja de valer', 'venció');
select prueba.ok((usuario_entrar('ven', '7777')->>'ok')::boolean, 'entra con el PIN nuevo');
select usuario_entrar('ven', '7777')->>'pase' as pase_ven \gset
-- quitar a Pedro (del = true)
select prueba.ok((usuario_guardar(format('{"pase":"%s","us":"adm","id":"%s","del":true}', :'pase_adm', :'pedro')::jsonb)->>'del')::boolean, 'quitar un usuario');
select prueba.ok((usuario_entrar(:'pedro', '2468')->>'ok')::boolean = false, 'un usuario quitado ya no entra');

-- 3. Caja: anular y descuentos
select pos_cobrar('{"id":"v1","us":"ven","items":[{"pid":"p1","pre":1000,"cant":1}]}');
select prueba.falla(format($$select pos_anular('v1', 'ven', 'x', '%s')$$, :'pase_ven'), 'un vendedor no anula (con su pase)', 'Solo un administrador');
select prueba.falla($$select pos_anular('v1', 'ven', 'x')$$, 'un vendedor no anula (sin pase, modo transición)', 'Solo un administrador');
select prueba.falla(format($$select pos_anular('v1', 'adm', 'x', '%s')$$, :'pase_ven'), 'no sirve el pase de otro usuario', 'no coincide');
select prueba.ok(pos_anular('v1', 'adm', 'devolución', :'pase_adm')->>'estado' = 'anulada', 'el administrador anula con su pase');
select pos_cobrar(format('{"id":"v2","us":"ven","descuento":100,"desc_aut":"adm","desc_aut_pase":"%s","items":[{"pid":"p1","pre":1000,"cant":1}]}', :'pase_ven')::jsonb);
select pos_cobrar(format('{"id":"v3","us":"ven","descuento":100,"desc_aut":"adm","desc_aut_pase":"%s","items":[{"pid":"p1","pre":1000,"cant":1}]}', :'pase_adm')::jsonb);
select prueba.ok((select desc_aut from ventas where id = 'v2') is null and (select desc_aut from ventas where id = 'v3') = 'adm',
                 'descuento: solo lo autoriza el pase de un administrador (no basta con su id)');
select pos_cobrar(format('{"id":"pv1","us":"ven","items":[{"pid":"p1","pre":800,"pre_orig":1000,"pre_aut":"adm","pre_aut_pase":"%s","cant":1},{"pid":"p1","pre":700,"pre_orig":1000,"pre_aut":"adm","pre_aut_pase":"%s","cant":1}]}', :'pase_ven', :'pase_adm')::jsonb);
select prueba.ok((select pre_aut from venta_items where venta_id = 'pv1' and n = 1) is null and (select pre_aut from venta_items where venta_id = 'pv1' and n = 2) = 'adm',
                 'precio: solo lo autoriza el pase de un administrador (no basta con su id)');

-- 4. Pases de otro negocio, vencidos o cerrados
select prueba.como('otro@prueba.cl');
select prueba.falla(format($$select pos_anular('v1', 'adm', 'x', '%s')$$, :'pase_adm'), 'el pase no sirve en otro negocio', 'venció');
select prueba.como('s@prueba.cl');
reset role;
update usuario_pases set expira = now() - interval '1 minute' where pase_h = pase_h(:'pase_ven');
set role authenticated; select prueba.como('s@prueba.cl');
select prueba.falla(format($$select guia_lista('{"us":"ven","pase":"%s"}')$$, :'pase_ven'), 'un pase vencido no sirve', 'venció');
select usuario_entrar('ven', '7777')->>'pase' as pase_ven \gset
select usuario_salir(:'pase_ven');
select prueba.falla(format($$select guia_lista('{"us":"ven","pase":"%s"}')$$, :'pase_ven'), 'al salir el pase deja de valer', 'venció');
select usuario_entrar('ven', '7777')->>'pase' as pase_ven \gset
select prueba.ok((guia_cliente(format('{"us":"ven","pase":"%s","nom":"Cliente Seguro"}', :'pase_ven')::jsonb)->>'cod') is not null, 'Guías acepta el pase vigente');

-- 5. Código de recuperación (Inventario)
select prueba.falla(format($$select usuario_codigo_nuevo('{"us":"ven","pase":"%s"}')$$, :'pase_ven'), 'solo un administrador crea el código', 'Solo un administrador');
select usuario_codigo_nuevo(format('{"us":"adm","pase":"%s"}', :'pase_adm')::jsonb)->>'codigo' as codigo \gset
select prueba.ok(:'codigo' ~ '^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$', 'código de recuperación XXXX-XXXX-XXXX');
select prueba.ok((usuario_recuperar('adm', 'AAAA-AAAA-AAAA', '4321')->>'ok')::boolean = false, 'código incorrecto: no cambia el PIN');
select prueba.ok((usuario_recuperar('ven', :'codigo', '4321')->>'ok')::boolean = false, 'el código solo sirve para administradores');
select prueba.ok((usuario_recuperar('adm', lower(replace(:'codigo', '-', '')), '4321')->>'ok')::boolean, 'con el código (minúsculas, sin guiones) cambia el PIN y entra');
select prueba.ok((usuario_entrar('adm', '1234')->>'ok')::boolean = false and (usuario_entrar('adm', '4321')->>'ok')::boolean, 'el PIN antiguo ya no sirve; el nuevo sí');
select prueba.falla(format($$select guia_lista('{"us":"adm","pase":"%s"}')$$, :'pase_adm'), 'al recuperar el PIN se anulan los pases anteriores', 'venció');
select usuario_entrar('adm', '4321')->>'pase' as pase_adm \gset

-- 6. Modo estricto: sin pase no se puede
reset role;
update seguridad_ajustes set estricto = true;
set role authenticated; select prueba.como('s@prueba.cl');
select prueba.falla($$select guia_lista('{"us":"adm"}')$$, 'estricto: Guías sin pase no funciona', 'PIN');
select prueba.falla($$select pos_anular('v3', 'adm', 'x')$$, 'estricto: anular sin pase no funciona', 'PIN');
select prueba.falla($$select usuario_guardar('{"us":"adm","nom":"Luis","pin":"1111"}')$$, 'estricto: crear usuarios sin pase no funciona', 'PIN');
select pos_cobrar('{"id":"v4","us":"ven","descuento":100,"desc_aut":"adm","items":[{"pid":"p1","pre":1000,"cant":1}]}');
select prueba.ok((select estado from ventas where id = 'v4') is not null and (select desc_aut from ventas where id = 'v4') is null,
                 'estricto: la venta sin pase se guarda igual (no se pierden ventas), pero el descuento queda sin autorizar');
select prueba.ok(pos_anular('v3', 'adm', 'x', :'pase_adm')->>'estado' = 'anulada', 'estricto: con pase sí funciona');
reset role;
update seguridad_ajustes set estricto = false;
set role authenticated;

-- 7. Negocio nuevo: el primer usuario debe ser administrador
select prueba.como('nuevo@prueba.cl');
select prueba.falla($$select usuario_guardar('{"nom":"Juan","rol":"empleado","pin":"1234"}')$$, 'el primer usuario no puede ser vendedor', 'administrador');
select prueba.ok(usuario_guardar('{"nom":"Juana","rol":"admin","pin":"1234"}')->>'rol' = 'admin', 'el primer administrador se crea sin pase');
select prueba.falla($$select usuario_guardar('{"nom":"Pirata","rol":"admin","pin":"9999"}')$$, 'el segundo ya necesita el pase de un administrador', 'Usuario no válido');
