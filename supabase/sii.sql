-- =====================================================================
-- El Timonel · Boleta electrónica (SII) — tablas y funciones del servidor
-- Se aplica DESPUÉS de nucleo.sql, seguridad.sql y pos.sql. Se puede repetir sin daño.
--
-- Quién hace qué:
--   · Las apps (authenticated) solo LEEN el estado (sin el certificado, sin las claves de los folios)
--     con sii_estado(), y piden a la Edge Function "sii" que emita, envíe o consulte.
--   · La Edge Function "sii" escribe con la clave secreta (rol service_role) usando las funciones
--     sii_srv_*, que nadie más puede llamar. El certificado y los CAF se guardan CIFRADOS por la función
--     (la clave para descifrar vive solo en los secretos de la función, nunca en la base).
-- =====================================================================

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end $$;

-- Datos del emisor y del certificado, uno por negocio.
create table if not exists public.sii_config (
  negocio_id   text primary key references public.negocios(id),
  ambiente     text not null default 'certificacion' check (ambiente in ('certificacion', 'produccion')),
  rut_emisor   text,
  razon        text,
  giro         text,
  direccion    text,
  comuna       text,
  ciudad       text,
  sucursal     text,                 -- código SII de la sucursal (opcional)
  unidad       text,                 -- oficina del SII que se imprime en la boleta (p. ej. SANTIAGO ORIENTE)
  fch_resol    date,                 -- fecha de la resolución que autoriza a emitir
  nro_resol    int,                  -- número de resolución (0 en certificación)
  cert_rut     text,                 -- RUT del titular del certificado (quien envía)
  cert_nombre  text,
  cert_vence   timestamptz,
  cert_cifrado text,                 -- .pfx + contraseña, cifrados por la Edge Function (nunca se leen desde las apps)
  activo       boolean not null default false,  -- true = la Caja emite boletas electrónicas
  u            bigint not null default public.ahora_ms(),
  creado       timestamptz not null default now()
);

alter table public.sii_config add column if not exists unidad text;
-- Código de actividad económica (Acteco) del SII: lo exige la nota de crédito (DTE 61).
alter table public.sii_config add column if not exists acteco int check (acteco between 1 and 999999);

-- Folios autorizados (CAF) que entrega el SII. El archivo trae una clave privada: va cifrado.
create table if not exists public.sii_caf (
  id          bigint generated always as identity primary key,
  negocio_id  text not null references public.negocios(id),
  ambiente    text not null check (ambiente in ('certificacion', 'produccion')),
  tipo        int  not null,
  desde       int  not null,
  hasta       int  not null,
  fecha       date,
  caf_cifrado text not null,
  creado      timestamptz not null default now(),
  check (desde >= 1 and hasta >= desde),
  unique (negocio_id, ambiente, tipo, desde)
);

-- Documentos emitidos: boletas (39/41) y notas de crédito (61) que las anulan; más adelante facturas y guías.
create table if not exists public.sii_documentos (
  id          text primary key default gen_random_uuid()::text,
  negocio_id  text not null references public.negocios(id),
  ambiente    text not null,
  tipo        int  not null,
  folio       int  not null,
  caf_id      bigint references public.sii_caf(id),
  venta_id    text,                       -- venta de la Caja que respalda la boleta
  fecha       date,
  total       numeric(14, 2),
  ted         text,                       -- timbre (para el PDF417 del ticket)
  xml         text,                       -- DTE firmado
  estado      text not null default 'reservado'
              check (estado in ('reservado', 'firmado', 'enviado', 'aceptado', 'reparo', 'rechazado')),
  track_id    text,
  detalle     jsonb,                      -- lo que respondió el SII para este documento
  us          text,
  creado      timestamptz not null default now(),
  u           bigint not null default public.ahora_ms(),
  unique (negocio_id, ambiente, tipo, folio)
);
alter table public.sii_documentos add column if not exists ref_id text;   -- nota de crédito → boleta que anula
create unique index if not exists sii_documentos_venta on public.sii_documentos (negocio_id, ambiente, venta_id, tipo)
  where venta_id is not null;
create index if not exists sii_documentos_estado on public.sii_documentos (negocio_id, ambiente, estado);

-- Envíos al SII (cada uno con su número de seguimiento, "track id").
create table if not exists public.sii_envios (
  negocio_id  text not null references public.negocios(id),
  ambiente    text not null,
  track_id    text not null,
  estado      text,
  docs        int,
  respuesta   jsonb,
  creado      timestamptz not null default now(),
  revisado    timestamptz,
  primary key (negocio_id, ambiente, track_id)
);
-- 'boleta' = API de boletas; 'dte' = canal de documentos (notas de crédito). Los track id de cada canal se consultan distinto.
alter table public.sii_envios add column if not exists canal text not null default 'boleta' check (canal in ('boleta', 'dte'));

-- Token del SII (dura un rato; se reutiliza).
create table if not exists public.sii_tokens (
  negocio_id text not null,
  ambiente   text not null,
  token      text not null,
  vence      timestamptz not null,
  primary key (negocio_id, ambiente)
);

alter table public.sii_config     enable row level security;
alter table public.sii_caf        enable row level security;
alter table public.sii_documentos enable row level security;
alter table public.sii_envios     enable row level security;
alter table public.sii_tokens     enable row level security;

revoke all on public.sii_config, public.sii_caf, public.sii_documentos, public.sii_envios, public.sii_tokens
  from public, anon, authenticated;
grant all on public.sii_config, public.sii_caf, public.sii_documentos, public.sii_envios, public.sii_tokens to service_role;

-- La app puede leer sus documentos y envíos (para mostrar estados); nunca el certificado ni los CAF.
drop policy if exists sii_doc_ver on public.sii_documentos;
create policy sii_doc_ver on public.sii_documentos for select to authenticated using (negocio_id = public.mi_negocio());
drop policy if exists sii_env_ver on public.sii_envios;
create policy sii_env_ver on public.sii_envios for select to authenticated using (negocio_id = public.mi_negocio());
grant select (id, negocio_id, ambiente, tipo, folio, venta_id, fecha, total, ted, estado, track_id, detalle, creado, u, ref_id)
  on public.sii_documentos to authenticated;
grant select on public.sii_envios to authenticated;

-- ---------------------------------------------------------------------
-- Para las apps
-- ---------------------------------------------------------------------

-- Quién pide (lo usa la Edge Function con la sesión de la app): usuario con su pase y licencia de Caja.
create or replace function public.sii_quien(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_u public.usuarios;
begin
  v_u := public.pase_exigir(p->>'us', p->>'pase', coalesce((p->>'admin')::boolean, false));
  if not public.tiene_modulo('pos') then
    raise exception 'Este negocio no tiene la app de Caja.' using errcode = '42501';
  end if;
  return jsonb_build_object('negocio_id', public.mi_negocio(), 'us', v_u.id, 'nom', v_u.nom, 'rol', v_u.rol);
end $$;

-- Estado de la integración (sin secretos): datos del emisor, certificado, folios y documentos.
create or replace function public.sii_estado_de(p_neg text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'config', (select to_jsonb(c) - 'cert_cifrado' - 'negocio_id' || jsonb_build_object('tiene_cert', c.cert_cifrado is not null)
                 from sii_config c where c.negocio_id = p_neg),
    'folios', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'tipo', f.tipo, 'desde', f.desde, 'hasta', f.hasta, 'fecha', f.fecha,
                                          'ambiente', f.ambiente,
                                          'usados', (select count(*) from sii_documentos d where d.caf_id = f.id))
                       order by f.ambiente, f.tipo, f.desde)
        from sii_caf f where f.negocio_id = p_neg), '[]'::jsonb),
    'documentos', coalesce((
      select jsonb_object_agg(estado, n) from (
        select d.estado, count(*) n from sii_documentos d
         where d.negocio_id = p_neg and d.tipo in (39, 41)
           and d.ambiente = coalesce((select ambiente from sii_config where negocio_id = p_neg), 'certificacion')
         group by d.estado) x), '{}'::jsonb),
    'notas', coalesce((
      select jsonb_object_agg(estado, n) from (
        select d.estado, count(*) n from sii_documentos d
         where d.negocio_id = p_neg and d.tipo = 61
           and d.ambiente = coalesce((select ambiente from sii_config where negocio_id = p_neg), 'certificacion')
         group by d.estado) x), '{}'::jsonb)
  )
$$;
revoke execute on function public.sii_estado_de(text) from public, anon, authenticated;
grant execute on function public.sii_estado_de(text) to service_role;

create or replace function public.sii_estado() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if public.mi_negocio() is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  return public.sii_estado_de(public.mi_negocio());
end $$;

-- ---------------------------------------------------------------------
-- Solo para la Edge Function (service_role)
-- ---------------------------------------------------------------------

-- Configuración completa (con el certificado cifrado).
create or replace function public.sii_srv_config(p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(c) from sii_config c where c.negocio_id = p->>'negocio_id'
$$;

-- Guarda los datos del emisor (y el certificado si viene). Solo cambia lo que se envía.
create or replace function public.sii_srv_config_guardar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := p->>'negocio_id';
  v_amb text := coalesce(nullif(p->>'ambiente', ''), 'certificacion');
begin
  if v_neg is null or not exists (select 1 from negocios where id = v_neg) then
    raise exception 'Negocio no válido';
  end if;
  insert into sii_config (negocio_id, ambiente) values (v_neg, v_amb) on conflict (negocio_id) do nothing;
  update sii_config c set
    ambiente   = case when p ? 'ambiente'   then v_amb else c.ambiente end,
    rut_emisor = case when p ? 'rut_emisor' then nullif(p->>'rut_emisor', '') else c.rut_emisor end,
    razon      = case when p ? 'razon'      then nullif(left(p->>'razon', 100), '') else c.razon end,
    giro       = case when p ? 'giro'       then nullif(left(p->>'giro', 80), '') else c.giro end,
    direccion  = case when p ? 'direccion'  then nullif(left(p->>'direccion', 70), '') else c.direccion end,
    comuna     = case when p ? 'comuna'     then nullif(left(p->>'comuna', 20), '') else c.comuna end,
    ciudad     = case when p ? 'ciudad'     then nullif(left(p->>'ciudad', 20), '') else c.ciudad end,
    sucursal   = case when p ? 'sucursal'   then nullif(p->>'sucursal', '') else c.sucursal end,
    unidad     = case when p ? 'unidad'     then nullif(left(upper(p->>'unidad'), 40), '') else c.unidad end,
    acteco     = case when p ? 'acteco'     then nullif(p->>'acteco', '')::int else c.acteco end,
    fch_resol  = case when p ? 'fch_resol'  then nullif(p->>'fch_resol', '')::date else c.fch_resol end,
    nro_resol  = case when p ? 'nro_resol'  then nullif(p->>'nro_resol', '')::int else c.nro_resol end,
    activo     = case when p ? 'activo'     then coalesce((p->>'activo')::boolean, false) else c.activo end,
    cert_rut     = case when p ? 'cert_cifrado' then p->>'cert_rut' else c.cert_rut end,
    cert_nombre  = case when p ? 'cert_cifrado' then p->>'cert_nombre' else c.cert_nombre end,
    cert_vence   = case when p ? 'cert_cifrado' then nullif(p->>'cert_vence', '')::timestamptz else c.cert_vence end,
    cert_cifrado = case when p ? 'cert_cifrado' then p->>'cert_cifrado' else c.cert_cifrado end,
    u = public.ahora_ms()
  where c.negocio_id = v_neg;
  return public.sii_estado_de(v_neg);
end $$;

-- Guarda un CAF (no acepta rangos que se crucen con otro del mismo tipo y ambiente).
create or replace function public.sii_srv_caf_guardar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg  text := p->>'negocio_id';
  v_amb  text := p->>'ambiente';
  v_tipo int  := (p->>'tipo')::int;
  v_d    int  := (p->>'desde')::int;
  v_h    int  := (p->>'hasta')::int;
  v_id   bigint;
begin
  perform pg_advisory_xact_lock(hashtext('sii_caf:' || v_neg || v_amb || v_tipo));
  select id into v_id from sii_caf
   where negocio_id = v_neg and ambiente = v_amb and tipo = v_tipo and desde = v_d and hasta = v_h;
  if found then
    return jsonb_build_object('id', v_id, 'repetido', true);
  end if;
  if exists (select 1 from sii_caf where negocio_id = v_neg and ambiente = v_amb and tipo = v_tipo
                and desde <= v_h and hasta >= v_d) then
    raise exception 'Estos folios (% a %) se cruzan con otros ya subidos', v_d, v_h;
  end if;
  insert into sii_caf (negocio_id, ambiente, tipo, desde, hasta, fecha, caf_cifrado)
  values (v_neg, v_amb, v_tipo, v_d, v_h, nullif(p->>'fecha', '')::date, p->>'caf_cifrado')
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'repetido', false);
end $$;

-- Siguiente folio libre de un tipo (en orden, sin saltos). Se llama con el candado del tipo ya tomado.
create or replace function public.sii_srv_folio_libre(p_neg text, p_amb text, p_tipo int, out folio int, out caf_id bigint)
language plpgsql security definer set search_path = public as $$
declare
  v_caf public.sii_caf;
  v_max int;
begin
  for v_caf in select * from sii_caf where negocio_id = p_neg and ambiente = p_amb and tipo = p_tipo order by desde loop
    select max(d.folio) into v_max from sii_documentos d
     where d.negocio_id = p_neg and d.ambiente = p_amb and d.tipo = p_tipo and d.folio between v_caf.desde and v_caf.hasta;
    folio := case when v_max is null then v_caf.desde when v_max < v_caf.hasta then v_max + 1 end;
    if folio is not null then caf_id := v_caf.id; return; end if;
  end loop;
  raise exception 'Se acabaron los folios de %: sube un archivo de folios (CAF) nuevo',
    case p_tipo when 61 then 'nota de crédito' else 'boleta' end;
end $$;

-- Venta con sus líneas (para armar el documento).
create or replace function public.sii_srv_venta_json(p_v public.ventas) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(p_v) || jsonb_build_object('items', coalesce((
    select jsonb_agg(jsonb_build_object('n', i.n, 'pid', i.pid, 'cod', i.cod, 'nom', i.nom, 'pre', i.pre, 'cant', i.cant,
                                        'subtotal', i.subtotal, 'exento', i.exento, 'pack', i.pack) order by i.n)
      from venta_items i where i.venta_id = p_v.id), '[]'::jsonb))
$$;

-- Reserva el folio de una boleta (uno por venta: si la venta ya tiene, devuelve el mismo) y entrega
-- lo necesario para armarla: venta con sus líneas, CAF cifrado y configuración.
-- Una venta anulada no recibe folio nuevo, pero si ya tenía uno se termina su boleta (el folio ya se usó).
create or replace function public.sii_srv_reservar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg   text := p->>'negocio_id';
  v_venta text := p->>'venta_id';
  v_tipo  int  := coalesce((p->>'tipo')::int, 39);
  v_cfg   public.sii_config;
  v_v     public.ventas;
  v_doc   public.sii_documentos;
  v_caf   public.sii_caf;
  v_f     record;
begin
  if v_tipo not in (39, 41) then raise exception 'Tipo de boleta no válido'; end if;
  select * into v_cfg from sii_config where negocio_id = v_neg;
  if v_cfg.negocio_id is null or v_cfg.cert_cifrado is null or v_cfg.rut_emisor is null then
    raise exception 'Falta configurar la integración con el SII (datos del emisor y certificado)';
  end if;
  select * into v_v from ventas where id = v_venta and negocio_id = v_neg;
  if v_v.id is null then raise exception 'No encuentro la venta %', v_venta; end if;

  perform pg_advisory_xact_lock(hashtext('sii_folio:' || v_neg || v_cfg.ambiente || v_tipo));
  select * into v_doc from sii_documentos
   where negocio_id = v_neg and ambiente = v_cfg.ambiente and venta_id = v_venta and tipo in (39, 41);
  if v_doc.id is null then
    if v_v.estado <> 'ok' then raise exception 'La venta está anulada'; end if;
    v_f := public.sii_srv_folio_libre(v_neg, v_cfg.ambiente, v_tipo);
    insert into sii_documentos (negocio_id, ambiente, tipo, folio, caf_id, venta_id, fecha, total, us)
    values (v_neg, v_cfg.ambiente, v_tipo, v_f.folio, v_f.caf_id, v_venta,
            (v_v.t at time zone coalesce((select zona from negocios where id = v_neg), 'America/Santiago'))::date,
            v_v.total, p->>'us')
    returning * into v_doc;
  end if;
  select * into v_caf from sii_caf where id = v_doc.caf_id;

  return jsonb_build_object('doc', to_jsonb(v_doc), 'caf_cifrado', v_caf.caf_cifrado, 'config', to_jsonb(v_cfg),
                            'venta', public.sii_srv_venta_json(v_v));
end $$;

-- Nota de crédito (61) que anula la boleta de una venta anulada. Una por venta.
-- Devuelve { sin_boleta } si la venta no tenía boleta, { boleta_pendiente } si su boleta aún no está firmada
-- (la función la termina primero), o lo necesario para armar la nota: doc, CAF, configuración, venta y boleta.
create or replace function public.sii_srv_reservar_nc(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg   text := p->>'negocio_id';
  v_venta text := p->>'venta_id';
  v_cfg   public.sii_config;
  v_v     public.ventas;
  v_bol   public.sii_documentos;
  v_doc   public.sii_documentos;
  v_caf   public.sii_caf;
  v_f     record;
begin
  select * into v_cfg from sii_config where negocio_id = v_neg;
  if v_cfg.negocio_id is null or v_cfg.cert_cifrado is null or v_cfg.rut_emisor is null then
    raise exception 'Falta configurar la integración con el SII (datos del emisor y certificado)';
  end if;
  select * into v_v from ventas where id = v_venta and negocio_id = v_neg;
  if v_v.id is null then raise exception 'No encuentro la venta %', v_venta; end if;
  if v_v.estado <> 'anulada' then raise exception 'La venta no está anulada: no lleva nota de crédito'; end if;

  select * into v_bol from sii_documentos
   where negocio_id = v_neg and ambiente = v_cfg.ambiente and venta_id = v_venta and tipo in (39, 41);
  if v_bol.id is null then return jsonb_build_object('sin_boleta', true); end if;
  if v_bol.estado = 'rechazado' then return jsonb_build_object('sin_boleta', true, 'boleta_rechazada', true); end if;
  if v_bol.estado = 'reservado' or v_bol.xml is null then
    return jsonb_build_object('boleta_pendiente', true, 'boleta', to_jsonb(v_bol) - 'xml');
  end if;

  perform pg_advisory_xact_lock(hashtext('sii_folio:' || v_neg || v_cfg.ambiente || 61));
  select * into v_doc from sii_documentos
   where negocio_id = v_neg and ambiente = v_cfg.ambiente and venta_id = v_venta and tipo = 61;
  if v_doc.id is null then
    v_f := public.sii_srv_folio_libre(v_neg, v_cfg.ambiente, 61);
    insert into sii_documentos (negocio_id, ambiente, tipo, folio, caf_id, venta_id, ref_id, fecha, total, us)
    values (v_neg, v_cfg.ambiente, 61, v_f.folio, v_f.caf_id, v_venta, v_bol.id,
            (coalesce(v_v.anul_t, now()) at time zone coalesce((select zona from negocios where id = v_neg), 'America/Santiago'))::date,
            v_bol.total, p->>'us')
    returning * into v_doc;
  end if;
  select * into v_caf from sii_caf where id = v_doc.caf_id;

  return jsonb_build_object('doc', to_jsonb(v_doc), 'caf_cifrado', v_caf.caf_cifrado, 'config', to_jsonb(v_cfg),
                            'venta', public.sii_srv_venta_json(v_v),
                            'boleta', jsonb_build_object('id', v_bol.id, 'tipo', v_bol.tipo, 'folio', v_bol.folio, 'fecha', v_bol.fecha, 'total', v_bol.total));
end $$;

-- Ventas anuladas cuya boleta (válida) aún no tiene nota de crédito (para ponerse al día solo).
create or replace function public.sii_srv_nc_faltantes(p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(venta_id order by creado), '[]'::jsonb) from (
    select b.venta_id, b.creado from sii_documentos b join ventas v on v.id = b.venta_id and v.negocio_id = b.negocio_id
     where b.negocio_id = p->>'negocio_id' and b.tipo in (39, 41) and b.estado <> 'rechazado' and v.estado = 'anulada'
       and b.ambiente = (select ambiente from sii_config where negocio_id = p->>'negocio_id')
       and not exists (select 1 from sii_documentos n where n.negocio_id = b.negocio_id and n.ambiente = b.ambiente
                          and n.venta_id = b.venta_id and n.tipo = 61)
     order by b.creado limit coalesce((p->>'max')::int, 20)) x
$$;

-- Guarda el documento firmado.
create or replace function public.sii_srv_firmado(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_doc public.sii_documentos;
begin
  update sii_documentos set xml = p->>'xml', ted = p->>'ted', total = coalesce((p->>'total')::numeric, total),
         fecha = coalesce(nullif(p->>'fecha', '')::date, fecha),
         estado = case when estado = 'reservado' then 'firmado' else estado end, u = public.ahora_ms()
   where id = p->>'id' and negocio_id = p->>'negocio_id'
  returning * into v_doc;
  if v_doc.id is null then raise exception 'Documento no encontrado'; end if;
  return to_jsonb(v_doc) - 'xml';
end $$;

-- Documentos firmados que faltan por enviar (hasta p.max), de los tipos p.tipos (por defecto boletas 39 y 41).
create or replace function public.sii_srv_pendientes(p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'tipo', tipo, 'folio', folio, 'xml', xml) order by tipo, folio), '[]'::jsonb)
  from (select * from sii_documentos d
         where d.negocio_id = p->>'negocio_id' and d.estado = 'firmado'
           and d.tipo in (select jsonb_array_elements_text(coalesce(p->'tipos', '[39, 41]'::jsonb))::int)
           and d.ambiente = (select ambiente from sii_config where negocio_id = p->>'negocio_id')
         order by d.tipo, d.folio
         limit coalesce((p->>'max')::int, 500)) x
$$;

-- Registra un envío aceptado por el SII (con su track id) y marca sus documentos.
create or replace function public.sii_srv_enviado(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := p->>'negocio_id';
  v_amb text := (select ambiente from sii_config where negocio_id = p->>'negocio_id');
  v_n   int;
begin
  update sii_documentos set estado = 'enviado', track_id = p->>'track_id', u = public.ahora_ms()
   where negocio_id = v_neg and id in (select jsonb_array_elements_text(p->'ids')) and estado = 'firmado';
  get diagnostics v_n = row_count;
  insert into sii_envios (negocio_id, ambiente, track_id, estado, docs, respuesta, canal)
  values (v_neg, v_amb, p->>'track_id', p->>'estado', v_n, p->'respuesta', coalesce(nullif(p->>'canal', ''), 'boleta'))
  on conflict (negocio_id, ambiente, track_id) do update set estado = excluded.estado, respuesta = excluded.respuesta;
  return jsonb_build_object('track_id', p->>'track_id', 'docs', v_n);
end $$;

-- Envíos por revisar (aún sin resultado final) del canal p.canal ('boleta' por defecto, o 'dte').
create or replace function public.sii_srv_por_revisar(p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(track_id order by creado), '[]'::jsonb) from sii_envios
   where negocio_id = p->>'negocio_id' and canal = coalesce(nullif(p->>'canal', ''), 'boleta')
     and ambiente = (select ambiente from sii_config where negocio_id = p->>'negocio_id')
     and (p->>'track_id' is null or track_id = p->>'track_id')
     and (p->>'track_id' is not null or coalesce(estado, '') not in ('EPR', 'RCH', 'RCT', 'RFR', 'RSC', 'RCO'))
$$;

-- Guarda el resultado de un envío: estado general y el de cada documento.
-- p = { negocio_id, track_id, estado, respuesta, final, rechazados: [{tipo, folio, estado, detalle}] }
--     (sin tipo ni folio, el rechazo es de todos los documentos de ese envío)
create or replace function public.sii_srv_resultado(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := p->>'negocio_id';
  v_amb text := (select ambiente from sii_config where negocio_id = p->>'negocio_id');
  v_r   jsonb;
begin
  update sii_envios set estado = p->>'estado', respuesta = p->'respuesta', revisado = now()
   where negocio_id = v_neg and ambiente = v_amb and track_id = p->>'track_id';
  for v_r in select * from jsonb_array_elements(coalesce(p->'rechazados', '[]'::jsonb)) loop
    update sii_documentos set estado = case when v_r->>'estado' = 'RPR' then 'reparo' else 'rechazado' end,
           detalle = v_r->'detalle', u = public.ahora_ms()
     where negocio_id = v_neg and ambiente = v_amb and track_id = p->>'track_id'
       and (v_r->>'folio' is null or (tipo = (v_r->>'tipo')::int and folio = (v_r->>'folio')::int));
  end loop;
  if coalesce((p->>'final')::boolean, false) then
    update sii_documentos set estado = case when p->>'estado' in ('RCH', 'RCT', 'RFR', 'RSC', 'RCO') then 'rechazado' else 'aceptado' end,
           u = public.ahora_ms()
     where negocio_id = v_neg and ambiente = v_amb and track_id = p->>'track_id' and estado = 'enviado';
  end if;
  return jsonb_build_object('track_id', p->>'track_id', 'estado', p->>'estado');
end $$;

-- Token del SII: leer (si sigue vigente) y guardar.
create or replace function public.sii_srv_token(p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := p->>'negocio_id';
  v_amb text := p->>'ambiente';
  v_tok text;
begin
  if nullif(p->>'token', '') is not null then
    insert into sii_tokens (negocio_id, ambiente, token, vence)
    values (v_neg, v_amb, p->>'token', now() + interval '50 minutes')
    on conflict (negocio_id, ambiente) do update set token = excluded.token, vence = excluded.vence;
    return p->>'token';
  end if;
  if coalesce((p->>'borrar')::boolean, false) then
    delete from sii_tokens where negocio_id = v_neg and ambiente = v_amb;
    return null;
  end if;
  select token into v_tok from sii_tokens where negocio_id = v_neg and ambiente = v_amb and vence > now();
  return v_tok;
end $$;

-- Permisos: las sii_srv_* solo para service_role; sii_quien y sii_estado para la app.
do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'sii\_srv\_%' loop
    execute 'revoke execute on function ' || f || ' from public, anon, authenticated';
    execute 'grant execute on function ' || f || ' to service_role';
  end loop;
end $$;
revoke execute on function public.sii_quien(jsonb), public.sii_estado() from public, anon;
grant execute on function public.sii_quien(jsonb), public.sii_estado() to authenticated;
