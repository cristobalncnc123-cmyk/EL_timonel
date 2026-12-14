-- Pruebas de la boleta electrónica en la base (escenario "sii").
\set ON_ERROR_STOP 0
grant usage on schema prueba to service_role;
grant execute on all functions in schema prueba to service_role;

insert into auth.users (email) values ('s@prueba.cl'), ('s2@prueba.cl');
select admin_alta_negocio('Emisor', 's@prueba.cl', array['pos']);
select admin_alta_negocio('Otro', 's2@prueba.cl', array['pos']);
select id as neg from negocios where nombre = 'Emisor' \gset
select id as neg2 from negocios where nombre = 'Otro' \gset
insert into usuarios (negocio_id, id, nom, rol, h, u) values
  (:'neg', 'adm', 'Ana', 'admin', pin_hash('adm', '1234'), 1),
  (:'neg', 'ven', 'Vero', 'empleado', pin_hash('ven', '5555'), 1);

-- 1. La app no ve ni toca las tablas del SII directamente
set role authenticated;
select prueba.como('s@prueba.cl');
select usuario_entrar('adm', '1234')->>'pase' as pa \gset
select usuario_entrar('ven', '5555')->>'pase' as pv \gset
select prueba.falla($$select * from sii_config$$, 'la app no lee sii_config (certificado)', 'permission denied');
select prueba.falla($$select * from sii_caf$$, 'la app no lee los CAF', 'permission denied');
select prueba.falla($$select * from sii_tokens$$, 'la app no lee el token del SII', 'permission denied');
select prueba.falla($$select xml from sii_documentos$$, 'la app no lee el XML firmado', 'permission denied');
select prueba.falla($$insert into sii_documentos (negocio_id, ambiente, tipo, folio) values ('x', 'certificacion', 39, 1)$$,
                    'la app no escribe documentos', 'permission denied');
select prueba.falla($$select sii_srv_config('{}')$$, 'la app no llama sii_srv_config', 'permission denied');
select prueba.falla($$select sii_srv_reservar('{}')$$, 'la app no reserva folios', 'permission denied');
select prueba.falla($$select sii_estado_de('x')$$, 'la app no llama sii_estado_de', 'permission denied');
select prueba.ok((sii_quien(jsonb_build_object('us', 'ven', 'pase', :'pv'))->>'rol') = 'empleado', 'sii_quien con pase de vendedor');
select prueba.falla($$select sii_quien(jsonb_build_object('us', 'ven', 'pase', '$$ || :'pv' || $$', 'admin', true))$$,
                    'sii_quien exige admin cuando se pide', 'administrador');
select prueba.ok(sii_estado()->'config' = 'null'::jsonb and sii_estado()->'folios' = '[]'::jsonb, 'estado vacío al comienzo');
select pos_cobrar('{"id":"v1","us":"ven","items":[{"nom":"Bebida","pre":1190,"cant":2},{"nom":"Cigarros","pre":5000,"cant":1}]}');
select pos_cobrar('{"id":"v2","us":"ven","items":[{"nom":"Pan","pre":1000,"cant":1}]}');
select pos_cobrar('{"id":"v3","us":"ven","items":[{"nom":"Leche","pre":1000,"cant":1}]}');
select pos_cobrar('{"id":"v4","us":"ven","items":[{"nom":"Queso","pre":1000,"cant":1}]}');
reset role;

-- 2. Servidor (service_role)
set role service_role;
select prueba.falla(format($$select sii_srv_reservar('{"negocio_id":"%s","venta_id":"v1"}')$$, :'neg'),
                    'sin configuración no se reservan folios', 'Falta configurar');
select sii_srv_config_guardar(jsonb_build_object('negocio_id', :'neg', 'rut_emisor', '76192083-9', 'razon', 'Emisor SpA',
  'giro', 'Comercio', 'fch_resol', '2026-12-01', 'nro_resol', 0, 'cert_cifrado', 'CIFRADO', 'cert_rut', '11111111-1',
  'cert_nombre', 'Juan', 'cert_vence', '2027-12-01T00:00:00Z'));
select prueba.ok((select ambiente = 'certificacion' and cert_cifrado = 'CIFRADO' and nro_resol = 0 from sii_config where negocio_id = :'neg'),
                 'configuración guardada (certificación por defecto)');
select sii_srv_config_guardar(jsonb_build_object('negocio_id', :'neg', 'giro', 'Bebidas'));
select prueba.ok((select giro = 'Bebidas' and cert_cifrado = 'CIFRADO' and razon = 'Emisor SpA' from sii_config where negocio_id = :'neg'),
                 'guardar solo el giro no borra el certificado ni lo demás');
select prueba.falla(format($$select sii_srv_reservar('{"negocio_id":"%s","venta_id":"v1"}')$$, :'neg'),
                    'sin folios no se emite', 'Se acabaron los folios');
select sii_srv_caf_guardar(jsonb_build_object('negocio_id', :'neg', 'ambiente', 'certificacion', 'tipo', 39, 'desde', 1, 'hasta', 2, 'caf_cifrado', 'C1'));
select prueba.ok((sii_srv_caf_guardar(jsonb_build_object('negocio_id', :'neg', 'ambiente', 'certificacion', 'tipo', 39, 'desde', 1, 'hasta', 2, 'caf_cifrado', 'C1'))->>'repetido')::boolean,
                 'subir el mismo CAF dos veces no lo duplica');
select prueba.falla(format($$select sii_srv_caf_guardar('{"negocio_id":"%s","ambiente":"certificacion","tipo":39,"desde":2,"hasta":5,"caf_cifrado":"x"}')$$, :'neg'),
                    'no se aceptan folios que se cruzan', 'se cruzan');
select sii_srv_caf_guardar(jsonb_build_object('negocio_id', :'neg', 'ambiente', 'certificacion', 'tipo', 39, 'desde', 10, 'hasta', 10, 'caf_cifrado', 'C2'));

select sii_srv_reservar(jsonb_build_object('negocio_id', :'neg', 'venta_id', 'v1', 'us', 'ven')) as r1 \gset
select prueba.ok((:'r1'::jsonb->'doc'->>'folio')::int = 1 and :'r1'::jsonb->>'caf_cifrado' = 'C1'
                 and jsonb_array_length(:'r1'::jsonb->'venta'->'items') = 2 and (:'r1'::jsonb->'venta'->>'total')::numeric = 7380,
                 'reservar: folio 1, su CAF y la venta con sus líneas');
select prueba.ok((sii_srv_reservar(jsonb_build_object('negocio_id', :'neg', 'venta_id', 'v1'))->'doc'->>'folio')::int = 1,
                 'la misma venta no gasta otro folio');
select prueba.ok((sii_srv_reservar(jsonb_build_object('negocio_id', :'neg', 'venta_id', 'v2'))->'doc'->>'folio')::int = 2, 'siguiente venta: folio 2');
select prueba.ok((sii_srv_reservar(jsonb_build_object('negocio_id', :'neg', 'venta_id', 'v3'))->>'caf_cifrado') = 'C2', 'agotado el primer CAF pasa al siguiente (folio 10)');
select prueba.falla(format($$select sii_srv_reservar('{"negocio_id":"%s","venta_id":"v4"}')$$, :'neg'),
                    'sin folios disponibles avisa', 'Se acabaron');
select prueba.falla(format($$select sii_srv_reservar('{"negocio_id":"%s","venta_id":"v1"}')$$, :'neg2'),
                    'otro negocio no usa ventas ajenas', 'Falta configurar');

select sii_srv_firmado(jsonb_build_object('negocio_id', :'neg', 'id', :'r1'::jsonb->'doc'->>'id', 'xml', '<DTE/>', 'ted', '<TED/>', 'total', 7380));
select prueba.ok((select estado = 'firmado' and xml = '<DTE/>' from sii_documentos where folio = 1), 'documento firmado guardado');
select prueba.ok(jsonb_array_length(sii_srv_pendientes(jsonb_build_object('negocio_id', :'neg'))) = 1, 'un pendiente por enviar (los reservados no cuentan)');
select sii_srv_enviado(jsonb_build_object('negocio_id', :'neg', 'track_id', '555', 'estado', 'REC',
  'ids', jsonb_build_array(:'r1'::jsonb->'doc'->>'id')));
select prueba.ok((select estado = 'enviado' and track_id = '555' from sii_documentos where folio = 1), 'documento enviado con su track id');
select prueba.ok(sii_srv_por_revisar(jsonb_build_object('negocio_id', :'neg')) = '["555"]', 'envío por revisar');
select sii_srv_resultado(jsonb_build_object('negocio_id', :'neg', 'track_id', '555', 'estado', 'EPR', 'final', true,
  'rechazados', '[]'::jsonb));
select prueba.ok((select estado = 'aceptado' from sii_documentos where folio = 1), 'envío procesado: boleta aceptada');
select prueba.ok(sii_srv_por_revisar(jsonb_build_object('negocio_id', :'neg')) = '[]', 'ya no queda por revisar');
select prueba.ok(sii_srv_token(jsonb_build_object('negocio_id', :'neg', 'ambiente', 'certificacion')) is null, 'sin token guardado');
select sii_srv_token(jsonb_build_object('negocio_id', :'neg', 'ambiente', 'certificacion', 'token', 'TOK'));
select prueba.ok(sii_srv_token(jsonb_build_object('negocio_id', :'neg', 'ambiente', 'certificacion')) = 'TOK', 'token guardado y vigente');
reset role;

-- 3. La app ve el estado (sin secretos)
set role authenticated;
select prueba.como('s@prueba.cl');
select sii_estado() as est \gset
select prueba.ok(not (:'est'::jsonb->'config' ? 'cert_cifrado') and (:'est'::jsonb->'config'->>'tiene_cert')::boolean
                 and jsonb_array_length(:'est'::jsonb->'folios') = 2 and (:'est'::jsonb->'documentos'->>'aceptado')::int = 1,
                 'estado: sin el certificado, con folios y conteo de documentos');
select prueba.ok((select count(*) from sii_documentos) = 3 and (select ted from sii_documentos where folio = 1) = '<TED/>',
                 'la app lee sus documentos y el timbre');
select prueba.como('s2@prueba.cl');
select prueba.ok((select count(*) from sii_documentos) = 0, 'otro negocio no ve esos documentos');
