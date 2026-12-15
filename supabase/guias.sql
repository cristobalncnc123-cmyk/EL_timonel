-- =====================================================================
--  El Timonel · Guías de despacho y consignación
--  Ejecutar DESPUÉS de nucleo.sql, pos.sql e inventario.sql. Se puede repetir sin daño.
--
--  Tablas:
--    guia_config        datos del emisor de las guías (nombre, RUT, logo…) por negocio
--    clientes           clientes del negocio (código correlativo)
--    guia_precios       listas de precios: mayorista | oferta | consignacion | retorno
--    guia_precios_log   historial de cambios de precio
--    guias, guia_items  guías emitidas y su detalle
--    auditoria          registro de acciones (quién hizo qué)
--
--  La app solo LEE estas tablas (salvo guia_config). Todo cambio pasa por
--  funciones que revisan la licencia "guias", el usuario (PIN) y sus permisos:
--    guia_guardar(p)  crear o editar una guía (precios y stock los pone la base)
--    guia_anular(p)   anular (admin) y devolver el stock
--    guia_pago(p)     consignación pagada / pendiente (admin)
--    guia_cliente(p)  crear o editar un cliente
--    guia_lista(p)    crear, editar o borrar un producto de una lista de precios (admin)
--    guia_informe(desde, hasta)  salidas de productos en unidades
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tablas
-- ---------------------------------------------------------------------

create table if not exists public.guia_config (
  negocio_id text primary key references public.negocios(id) default public.mi_negocio(),
  nombre     text,            -- vacío = nombre del negocio
  rut        text,
  giro       text,
  direccion  text,
  telefono   text,
  correo     text,
  logo       text,            -- data URL (≤ 300 KB); vacío = logo del negocio
  catalogo   text,            -- enlace al catálogo (Canva u otro)
  edit_min   int not null default 120 check (edit_min between 0 and 10080),  -- minutos que un vendedor puede editar
  u          bigint not null default 0,
  srv        bigint not null default 0,
  constraint guia_config_logo check (logo is null or (length(logo) <= 300000 and logo like 'data:image/%'))
);

create table if not exists public.clientes (
  id         text primary key default gen_random_uuid()::text,
  negocio_id text not null references public.negocios(id) default public.mi_negocio(),
  cod        bigint not null,                    -- código del cliente (1, 2, 3…)
  rut        text not null default '',
  nom        text not null,
  dir        text not null default '',
  tel        text not null default '',
  pago       text not null default 'Efectivo' check (pago in ('Efectivo', 'Crédito')),
  u          bigint not null default 0,
  del        boolean not null default false,
  srv        bigint not null default 0,
  unique (negocio_id, cod)
);

create table if not exists public.guia_precios (
  negocio_id text not null references public.negocios(id) default public.mi_negocio(),
  lista      text not null check (lista in ('mayorista', 'oferta', 'consignacion', 'retorno')),
  cod        text not null,
  nom        text not null,
  pre        numeric(14, 0) not null default 0,   -- puede ser negativo (línea de descuento)
  pu         numeric(14, 0),                     -- precio unitario (pre = pu × pack); vacío = precio directo
  pack       int not null default 1 check (pack >= 1),   -- unidades que trae (para stock e informe)
  pid        text,                               -- producto del inventario que descuenta (pack unidades c/u)
  u          bigint not null default 0,
  del        boolean not null default false,
  srv        bigint not null default 0,
  primary key (negocio_id, lista, cod)
);

create table if not exists public.guia_precios_log (
  id         bigint generated always as identity primary key,
  negocio_id text not null references public.negocios(id),
  t          timestamptz not null default now(),
  us         text,
  us_nom     text,
  lista      text not null,
  cod        text not null,
  nom        text,
  antes      numeric(14, 0),
  despues    numeric(14, 0)
);
-- Precios negativos permitidos (ej. "Descuento"): se quitan las reglas de la primera versión
alter table public.guia_precios drop constraint if exists guia_precios_pre_check;
alter table public.guia_precios drop constraint if exists guia_precios_pu_check;

create index if not exists guia_precios_log_cod on public.guia_precios_log (negocio_id, cod, t desc);

create table if not exists public.guias (
  id          text primary key,                  -- UUID creado en la app: reintentar no duplica
  negocio_id  text not null references public.negocios(id),
  tipo        text not null check (tipo in ('despacho', 'consignacion')),
  numero      bigint not null,
  fecha       date not null,
  t           timestamptz not null default now(),   -- creada
  cli_id      text,
  cli_cod     text,
  cli_nom     text not null,
  cli_rut     text,
  cli_dir     text,
  cli_tel     text,
  cli_pago    text,
  doc         text check (doc in ('Factura', 'Boleta')),
  subtotal    numeric(14, 0) not null,
  abono       numeric(14, 0) not null default 0,
  total       numeric(14, 0) not null,
  estado      text not null default 'activa' check (estado in ('activa', 'anulada')),
  pago        text check (pago in ('pendiente', 'pagada')),   -- solo consignación
  pago_fecha  date,
  us          text,
  us_nom      text,
  edit_t      timestamptz,
  edit_us_nom text,
  anul_t      timestamptz,
  anul_us_nom text,
  anul_mot    text,
  inv         boolean not null default false,    -- true = movió stock del inventario
  srv         bigint not null default 0,
  unique (negocio_id, tipo, numero)
);
-- IVA (precios brutos, con IVA incluido). Exento: el del producto enlazado (productos.exento, lo marcan la Caja o el
-- Inventario) o, sin producto, el del precio (guia_precios.exento). guias.exento = parte exenta del total (abono repartido).
alter table public.guia_precios add column if not exists exento boolean not null default false;
alter table public.guias        add column if not exists exento numeric(14, 0) not null default 0;
create index if not exists guias_negocio_t   on public.guias (negocio_id, t desc);
create index if not exists guias_negocio_f   on public.guias (negocio_id, fecha);

create table if not exists public.guia_items (
  guia_id    text not null references public.guias(id) on delete cascade,
  n          int  not null,
  negocio_id text not null references public.negocios(id),
  lista      text not null,
  cod        text,
  nom        text not null,
  cant       numeric(14, 3) not null check (cant > 0),
  pre        numeric(14, 0) not null,
  total      numeric(14, 0) not null,
  pid        text,                               -- producto del inventario (al momento de la guía)
  pack       int not null default 1,
  primary key (guia_id, n)
);
alter table public.guia_items add column if not exists exento boolean not null default false;

create table if not exists public.auditoria (
  id         bigint generated always as identity primary key,
  negocio_id text not null references public.negocios(id),
  t          timestamptz not null default now(),
  app        text not null default 'guias',
  us         text,
  us_nom     text,
  accion     text not null,
  detalle    text
);
create index if not exists auditoria_negocio_t on public.auditoria (negocio_id, t desc);

-- Hora del servidor y "gana el cambio más reciente" en las tablas que la app sincroniza
do $$
declare
  tb text;
begin
  foreach tb in array array['guia_config', 'clientes', 'guia_precios'] loop
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || tb)::regclass and tgname = 'nucleo_sello') then
      execute format('create trigger nucleo_sello before insert or update on public.%I
                      for each row execute function public.nucleo_sello()', tb);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 2. Seguridad: cada negocio ve solo lo suyo; los cambios, por funciones.
-- ---------------------------------------------------------------------

alter table public.guia_config      enable row level security;
alter table public.clientes         enable row level security;
alter table public.guia_precios     enable row level security;
alter table public.guia_precios_log enable row level security;
alter table public.guias            enable row level security;
alter table public.guia_items       enable row level security;
alter table public.auditoria        enable row level security;

do $$
declare
  tb text;
begin
  foreach tb in array array['guia_config', 'clientes', 'guia_precios', 'guia_precios_log', 'guias', 'guia_items', 'auditoria'] loop
    execute format('drop policy if exists ver on public.%I', tb);
    execute format('create policy ver on public.%I for select to authenticated using (negocio_id = public.mi_negocio())', tb);
  end loop;
end $$;
drop policy if exists editar on public.guia_config;
drop policy if exists crear on public.guia_config;
create policy crear  on public.guia_config for insert to authenticated with check (negocio_id = public.mi_negocio());
create policy editar on public.guia_config for update to authenticated
  using (negocio_id = public.mi_negocio()) with check (negocio_id = public.mi_negocio());

revoke all on public.guia_config, public.clientes, public.guia_precios, public.guia_precios_log,
              public.guias, public.guia_items, public.auditoria from anon, authenticated;
grant select on public.guia_config, public.clientes, public.guia_precios, public.guia_precios_log,
                public.guias, public.guia_items, public.auditoria to authenticated;
grant insert (negocio_id, nombre, rut, giro, direccion, telefono, correo, logo, catalogo, edit_min, u),
      update (nombre, rut, giro, direccion, telefono, correo, logo, catalogo, edit_min, u)
  on public.guia_config to authenticated;

-- ---------------------------------------------------------------------
-- 3. Funciones internas
-- ---------------------------------------------------------------------

-- Revisa cuenta, licencia y usuario (PIN). Devuelve el usuario.
-- Quién hace la acción: con el pase del PIN comprobado en el servidor (seguridad.sql: pase_exigir).
drop function if exists public.guia_quien(text);
create or replace function public.guia_quien(p_us text, p_pase text default null) returns public.usuarios
language plpgsql stable security definer set search_path = public as $$
begin
  if public.mi_negocio() is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('guias') then
    raise exception 'Las Guías no están activas para este negocio.' using errcode = '42501';
  end if;
  return public.pase_exigir(p_us, p_pase, false);
end $$;

create or replace function public.guia_auditar(p_neg text, p_u public.usuarios, p_accion text, p_detalle text)
returns void language sql security definer set search_path = public as $$
  insert into public.auditoria (negocio_id, app, us, us_nom, accion, detalle)
  values (p_neg, 'guias', p_u.id, p_u.nom, p_accion, left(p_detalle, 500))
$$;

create or replace function public.guia_tipo_txt(p_tipo text) returns text
language sql immutable set search_path = '' as $$
  select case p_tipo when 'consignacion' then 'Consignación' else 'Guía de Despacho' end
$$;

-- Mueve el stock de una guía: p_signo = -1 descuenta, +1 devuelve.
-- p_items: [{pid, cod, nom, unidades, pre}] ya agrupados por producto.
create or replace function public.guia_stock(p_neg text, p_items jsonb, p_signo int, p_mot text, p_nota text, p_us text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_it    jsonb;
  v_cant  numeric;
  v_p     public.productos;
  v_al    jsonb := '[]'::jsonb;
begin
  for v_it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_cant := (v_it->>'unidades')::numeric;
    continue when coalesce(v_cant, 0) = 0;
    update public.productos
       set stock = coalesce(stock, 0) + p_signo * v_cant,
           u     = greatest(coalesce(u, 0) + 1, public.ahora_ms())
     where id = v_it->>'pid' and negocio_id = p_neg
    returning * into v_p;
    continue when v_p.id is null;
    perform public.inv_movimiento(p_neg, v_p.id, v_p.nom, v_p.cod, coalesce((v_it->>'pre')::numeric, 0),
                                  case when (p_signo * v_cant) < 0 then 'salida' else 'entrada' end,
                                  abs(v_cant), p_mot, p_nota, p_us);
    if p_signo * v_cant < 0 and (v_p.stock < 0 or (coalesce(v_p.min, 0) > 0 and v_p.stock <= v_p.min)) then
      v_al := v_al || jsonb_build_object('pid', v_p.id, 'nom', v_p.nom, 'stock', v_p.stock, 'min', v_p.min);
    end if;
    v_p := null;
  end loop;
  return v_al;
end $$;

-- Unidades por producto del inventario que movió (o movería) una lista de ítems.
create or replace function public.guia_unidades(p_items jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('pid', pid, 'unidades', u, 'pre', pre)), '[]'::jsonb)
  from (
    select x->>'pid' pid, sum((x->>'cant')::numeric * coalesce((x->>'pack')::int, 1)) u,
           max(round((x->>'pre')::numeric / greatest(coalesce((x->>'pack')::int, 1), 1))) pre
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x
    where coalesce(x->>'pid', '') <> ''
    group by x->>'pid'
  ) s
$$;

-- ---------------------------------------------------------------------
-- 4. CREAR O EDITAR UNA GUÍA
--
--  La app envía:
--   { "id": "<uuid>", "editar": false, "tipo": "despacho" | "consignacion",
--     "doc": "Factura" | "Boleta", "us": "<id usuario>", "abono": 0,
--     "cliente": { "id": "<id cliente>" }   o   { "nom", "rut", "dir", "tel", "pago" },
--     "items": [ {"lista": "mayorista", "cod": "6000", "cant": 2}, … ] }
--
--  Los precios los pone la base (de guia_precios). Al editar, las líneas que ya
--  estaban conservan su precio original. Responde:
--   { id, numero, tipo, subtotal, abono, total, inv, repetida, alertas: [{pid,nom,stock,min}] }
-- ---------------------------------------------------------------------

create or replace function public.guia_guardar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg    text := public.mi_negocio();
  v_u      public.usuarios := public.guia_quien(p->>'us', p->>'pase');
  v_id     text := nullif(trim(p->>'id'), '');
  v_editar boolean := coalesce((p->>'editar')::boolean, false);
  v_tipo   text := p->>'tipo';
  v_doc    text := p->>'doc';
  v_ex     public.guias;
  v_cfg    public.guia_config;
  v_zona   text;
  v_listas text[];
  v_it     jsonb;
  v_cant   numeric;
  v_pr     public.guia_precios;
  v_pre    numeric;
  v_items  jsonb := '[]'::jsonb;   -- ya validados y agrupados
  v_keep   jsonb := '{}'::jsonb;   -- precios originales al editar: {"lista|cod": pre}
  v_k      text;
  v_pos    int;
  v_sub    numeric := 0;
  v_exsub  numeric := 0;
  v_exi    boolean;
  v_exento numeric := 0;
  v_abono  numeric := round(coalesce(nullif(p->>'abono', '')::numeric, 0));
  v_cli    public.clientes;
  v_c      jsonb := coalesce(p->'cliente', '{}'::jsonb);
  v_num    bigint;
  v_inv    boolean;
  v_ref    text;
  v_al     jsonb := '[]'::jsonb;
  v_old    jsonb;
  v_dif    jsonb;
begin
  if v_id is null then
    raise exception 'Falta el id de la guía.' using errcode = '22023';
  end if;
  select * into v_ex from public.guias where id = v_id for update;
  if found and v_ex.negocio_id <> v_neg then
    raise exception 'Id de guía inválido.' using errcode = '22023';
  end if;
  if found and not v_editar then        -- reintento de una guía ya creada
    return jsonb_build_object('id', v_ex.id, 'numero', v_ex.numero, 'tipo', v_ex.tipo, 'subtotal', v_ex.subtotal,
                              'abono', v_ex.abono, 'total', v_ex.total, 'exento', v_ex.exento, 'inv', v_ex.inv,
                              'repetida', true, 'alertas', '[]'::jsonb);
  end if;
  if v_editar and v_ex.id is null then
    raise exception 'No se encontró la guía.' using errcode = '22023';
  end if;

  select * into v_cfg from public.guia_config where negocio_id = v_neg;
  select zona into v_zona from public.negocios where id = v_neg;

  -- Reglas de edición
  if v_editar then
    if v_ex.estado = 'anulada' then
      raise exception 'La guía está anulada.' using errcode = '22023';
    end if;
    if v_ex.tipo = 'consignacion' and v_ex.pago = 'pagada' then
      raise exception 'La consignación ya está pagada: reábrela antes de editarla.' using errcode = '22023';
    end if;
    if v_u.rol <> 'admin' then
      if v_ex.us is distinct from v_u.id then
        raise exception 'No tienes permiso para editar esta guía.' using errcode = '42501';
      end if;
      if now() - v_ex.t > make_interval(mins => coalesce(v_cfg.edit_min, 120)) then
        raise exception 'Ya pasó el plazo para editar esta guía (% minutos).', coalesce(v_cfg.edit_min, 120) using errcode = '42501';
      end if;
    end if;
    if v_tipo is distinct from v_ex.tipo then
      raise exception 'No se puede cambiar el tipo de documento.' using errcode = '22023';
    end if;
    select coalesce(jsonb_object_agg(lista || '|' || coalesce(cod, ''), pre), '{}'::jsonb) into v_keep
      from public.guia_items where guia_id = v_id;
  end if;

  if v_tipo not in ('despacho', 'consignacion') or v_tipo is null then
    raise exception 'Tipo de documento no válido.' using errcode = '22023';
  end if;
  if v_doc is null or v_doc not in ('Factura', 'Boleta') then
    raise exception 'Indica si es para Factura o Boleta.' using errcode = '22023';
  end if;
  v_listas := case v_tipo when 'despacho' then array['mayorista', 'oferta', 'retorno']
                          else array['consignacion', 'retorno'] end;
  if jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items') = 0 then
    raise exception 'Agrega al menos un producto.' using errcode = '22023';
  end if;
  if jsonb_array_length(p->'items') > 200 then
    raise exception 'Demasiados productos en una sola guía (máximo 200).' using errcode = '22023';
  end if;

  -- Productos: precio de la lista, líneas repetidas se juntan
  for v_it in select * from jsonb_array_elements(p->'items') loop
    v_cant := nullif(v_it->>'cant', '')::numeric;
    if v_cant is null or v_cant <= 0 or v_cant > 100000000 then
      raise exception 'Cantidad no válida en el producto %.', coalesce(v_it->>'cod', '?') using errcode = '22023';
    end if;
    if not ((v_it->>'lista') = any (v_listas)) then
      raise exception 'La lista "%" no aplica a %.', v_it->>'lista', public.guia_tipo_txt(v_tipo) using errcode = '22023';
    end if;
    v_k := (v_it->>'lista') || '|' || (v_it->>'cod');
    select * into v_pr from public.guia_precios
     where negocio_id = v_neg and lista = v_it->>'lista' and cod = v_it->>'cod';
    if v_pr.cod is null or (v_pr.del and not (v_keep ? v_k)) then
      raise exception 'Producto no encontrado: %.', coalesce(v_it->>'cod', '?') using errcode = '22023';
    end if;
    v_pre := coalesce((v_keep->>v_k)::numeric, v_pr.pre);
    v_exi := coalesce((select exento from public.productos where id = v_pr.pid and negocio_id = v_neg), v_pr.exento, false);
    select i - 1 into v_pos from jsonb_array_elements(v_items) with ordinality a(x, i)
     where x->>'k' = v_k;
    if v_pos is not null then
      v_items := jsonb_set(v_items, array[v_pos::text, 'cant'], to_jsonb((v_items->v_pos->>'cant')::numeric + v_cant));
    else
      v_items := v_items || jsonb_build_object('k', v_k, 'lista', v_pr.lista, 'cod', v_pr.cod, 'nom', v_pr.nom,
                                               'cant', v_cant, 'pre', v_pre, 'pid', v_pr.pid, 'pack', v_pr.pack,
                                               'exento', v_exi);
    end if;
    v_pos := null; v_pr := null;
  end loop;
  select sum(round((x->>'cant')::numeric * (x->>'pre')::numeric)),
         coalesce(sum(round((x->>'cant')::numeric * (x->>'pre')::numeric)) filter (where (x->>'exento')::boolean), 0)
    into v_sub, v_exsub from jsonb_array_elements(v_items) x;

  if v_sub < 0 then
    raise exception 'El total de la guía no puede quedar negativo.' using errcode = '22023';
  end if;
  if v_tipo <> 'consignacion' then v_abono := 0; end if;
  if v_abono < 0 or v_abono > v_sub then
    raise exception 'Abono inválido: debe estar entre $0 y el subtotal.' using errcode = '22023';
  end if;
  -- parte exenta del total: el abono se reparte en proporción entre lo afecto y lo exento
  v_exento := case when v_sub > 0 then least(greatest(round(v_exsub * (v_sub - v_abono) / v_sub), 0), v_sub - v_abono) else 0 end;

  -- Cliente: el guardado (si viene su id) o los datos escritos en la guía
  if nullif(v_c->>'id', '') is not null then
    select * into v_cli from public.clientes where id = v_c->>'id' and negocio_id = v_neg and not del;
  end if;
  if v_cli.id is null and nullif(trim(v_c->>'nom'), '') is null then
    raise exception 'Debes ingresar un cliente.' using errcode = '22023';
  end if;

  if v_editar then
    v_num := v_ex.numero;
    v_inv := v_ex.inv;
    update public.guias set
      cli_id = v_cli.id,
      cli_cod = coalesce(v_cli.cod::text, left(nullif(trim(v_c->>'cod'), ''), 50)),
      cli_nom = coalesce(v_cli.nom, left(trim(v_c->>'nom'), 100)),
      cli_rut = coalesce(v_cli.rut, left(trim(v_c->>'rut'), 30)),
      cli_dir = coalesce(v_cli.dir, left(trim(v_c->>'dir'), 150)),
      cli_tel = coalesce(v_cli.tel, left(trim(v_c->>'tel'), 40)),
      cli_pago = coalesce(v_cli.pago, left(trim(v_c->>'pago'), 40)),
      doc = v_doc, subtotal = v_sub, abono = v_abono, total = v_sub - v_abono, exento = v_exento,
      edit_t = now(), edit_us_nom = v_u.nom, srv = public.ahora_ms()
    where id = v_id;
    -- Stock: solo la diferencia, y solo si la guía movió inventario
    if v_inv then
      select public.guia_unidades(jsonb_agg(to_jsonb(i))) into v_old from public.guia_items i where guia_id = v_id;
      select coalesce(jsonb_agg(jsonb_build_object('pid', pid, 'unidades', d, 'pre', pre)), '[]'::jsonb) into v_dif
        from (select coalesce(a.pid, b.pid) pid,
                     coalesce((a.x->>'unidades')::numeric, 0) - coalesce((b.x->>'unidades')::numeric, 0) d,
                     coalesce(a.x->>'pre', b.x->>'pre') pre
                from (select x->>'pid' pid, x from jsonb_array_elements(public.guia_unidades(v_items)) x) a
                full join (select x->>'pid' pid, x from jsonb_array_elements(v_old) x) b on a.pid = b.pid) s
       where d <> 0;
      v_ref := public.guia_tipo_txt(v_tipo) || ' N° ' || v_num;
      v_al := public.guia_stock(v_neg, v_dif, -1, 'guía editada', 'Edición ' || v_ref, v_u.id);
    end if;
    delete from public.guia_items where guia_id = v_id;
  else
    v_inv := public.tiene_modulo('inventario');
    v_num := public.siguiente_numero(v_neg, 'guia_' || v_tipo);
    insert into public.guias (id, negocio_id, tipo, numero, fecha, cli_id, cli_cod, cli_nom, cli_rut, cli_dir, cli_tel,
                              cli_pago, doc, subtotal, abono, total, exento, pago, us, us_nom, inv, srv)
    values (v_id, v_neg, v_tipo, v_num, (now() at time zone coalesce(v_zona, 'America/Santiago'))::date,
            v_cli.id,
            coalesce(v_cli.cod::text, left(nullif(trim(v_c->>'cod'), ''), 50)),
            coalesce(v_cli.nom, left(trim(v_c->>'nom'), 100)),
            coalesce(v_cli.rut, left(trim(v_c->>'rut'), 30)),
            coalesce(v_cli.dir, left(trim(v_c->>'dir'), 150)),
            coalesce(v_cli.tel, left(trim(v_c->>'tel'), 40)),
            coalesce(v_cli.pago, left(trim(v_c->>'pago'), 40)),
            v_doc, v_sub, v_abono, v_sub - v_abono, v_exento,
            case when v_tipo = 'consignacion' then 'pendiente' end,
            v_u.id, v_u.nom, v_inv, public.ahora_ms());
    v_ref := public.guia_tipo_txt(v_tipo) || ' N° ' || v_num;
    if v_inv then
      v_al := public.guia_stock(v_neg, public.guia_unidades(v_items), -1, 'guía', v_ref, v_u.id);
    end if;
  end if;

  insert into public.guia_items (guia_id, n, negocio_id, lista, cod, nom, cant, pre, total, pid, pack, exento)
  select v_id, i, v_neg, x->>'lista', x->>'cod', x->>'nom', (x->>'cant')::numeric, (x->>'pre')::numeric,
         round((x->>'cant')::numeric * (x->>'pre')::numeric), nullif(x->>'pid', ''), coalesce((x->>'pack')::int, 1),
         coalesce((x->>'exento')::boolean, false)
    from jsonb_array_elements(v_items) with ordinality a(x, i);

  perform public.guia_auditar(v_neg, v_u, case when v_editar then 'GUIA_EDITADA' else 'GUIA_CREADA' end,
                              v_ref || ' total ' || (v_sub - v_abono));

  return jsonb_build_object('id', v_id, 'numero', v_num, 'tipo', v_tipo, 'subtotal', v_sub, 'abono', v_abono,
                            'total', v_sub - v_abono, 'exento', v_exento, 'inv', v_inv, 'repetida', false, 'alertas', v_al);
end $$;

-- ---------------------------------------------------------------------
-- 5. ANULAR (solo administrador; devuelve el stock que la guía descontó)
--    { "id": "<guía>", "us": "<id usuario>", "mot": "motivo (opcional)" }
-- ---------------------------------------------------------------------

create or replace function public.guia_anular(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := public.mi_negocio();
  v_u   public.usuarios := public.guia_quien(p->>'us', p->>'pase');
  v_g   public.guias;
  v_ref text;
  v_it  jsonb;
begin
  if v_u.rol <> 'admin' then
    raise exception 'Solo un administrador puede anular guías.' using errcode = '42501';
  end if;
  select * into v_g from public.guias where id = p->>'id' and negocio_id = v_neg for update;
  if not found then
    raise exception 'No se encontró la guía.' using errcode = '22023';
  end if;
  if v_g.estado = 'anulada' then
    raise exception 'La guía ya está anulada.' using errcode = '22023';
  end if;
  v_ref := public.guia_tipo_txt(v_g.tipo) || ' N° ' || v_g.numero;
  update public.guias set estado = 'anulada', anul_t = now(), anul_us_nom = v_u.nom,
                          anul_mot = left(nullif(trim(p->>'mot'), ''), 200), srv = public.ahora_ms()
   where id = v_g.id;
  if v_g.inv then
    select jsonb_agg(to_jsonb(i)) into v_it from public.guia_items i where guia_id = v_g.id;
    perform public.guia_stock(v_neg, public.guia_unidades(v_it), 1, 'guía anulada', 'Anula ' || v_ref, v_u.id);
  end if;
  perform public.guia_auditar(v_neg, v_u, 'GUIA_ANULADA', v_ref || coalesce(': ' || nullif(trim(p->>'mot'), ''), ''));
  return jsonb_build_object('id', v_g.id, 'numero', v_g.numero, 'estado', 'anulada');
end $$;

-- ---------------------------------------------------------------------
-- 6. PAGO DE UNA CONSIGNACIÓN (solo administrador)
--    { "id": "<guía>", "us": "<id usuario>", "pagada": true | false }
-- ---------------------------------------------------------------------

create or replace function public.guia_pago(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg  text := public.mi_negocio();
  v_u    public.usuarios := public.guia_quien(p->>'us', p->>'pase');
  v_g    public.guias;
  v_pag  boolean := coalesce((p->>'pagada')::boolean, false);
  v_zona text;
begin
  if v_u.rol <> 'admin' then
    raise exception 'Solo un administrador puede marcar pagos.' using errcode = '42501';
  end if;
  select * into v_g from public.guias where id = p->>'id' and negocio_id = v_neg for update;
  if not found then
    raise exception 'No se encontró la guía.' using errcode = '22023';
  end if;
  if v_g.tipo <> 'consignacion' then
    raise exception 'Solo las consignaciones llevan control de pago.' using errcode = '22023';
  end if;
  if v_g.estado = 'anulada' then
    raise exception 'La guía está anulada.' using errcode = '22023';
  end if;
  select zona into v_zona from public.negocios where id = v_neg;
  update public.guias
     set pago = case when v_pag then 'pagada' else 'pendiente' end,
         pago_fecha = case when v_pag then (now() at time zone coalesce(v_zona, 'America/Santiago'))::date end,
         srv = public.ahora_ms()
   where id = v_g.id
  returning * into v_g;
  perform public.guia_auditar(v_neg, v_u, case when v_pag then 'CONSIGNACION_PAGADA' else 'CONSIGNACION_REABIERTA' end,
                              'N° ' || v_g.numero);
  return jsonb_build_object('id', v_g.id, 'pago', v_g.pago, 'pago_fecha', v_g.pago_fecha);
end $$;

-- ---------------------------------------------------------------------
-- 7. CLIENTES
--    Crear:  { "us", "nom", "rut", "dir", "tel", "pago" }         (cualquier usuario)
--    Editar: { "us", "id", … }   el vendedor solo cambia dirección y teléfono;
--            el administrador todo, y puede borrar con "del": true.
-- ---------------------------------------------------------------------

create or replace function public.guia_rut_norm(p text) returns text
language sql immutable set search_path = '' as $$ select lower(regexp_replace(coalesce(p, ''), '[^0-9kK]', '', 'g')) $$;

create or replace function public.guia_cliente(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg  text := public.mi_negocio();
  v_u    public.usuarios := public.guia_quien(p->>'us', p->>'pase');
  v_c    public.clientes;
  v_otro public.clientes;
  v_nom  text := left(trim(coalesce(p->>'nom', '')), 100);
  v_rut  text := left(trim(coalesce(p->>'rut', '')), 20);
  v_dir  text := left(trim(coalesce(p->>'dir', '')), 150);
  v_tel  text := left(trim(coalesce(p->>'tel', '')), 30);
  v_pago text := coalesce(nullif(p->>'pago', ''), 'Efectivo');
begin
  if nullif(p->>'id', '') is not null then
    select * into v_c from public.clientes where id = p->>'id' and negocio_id = v_neg and not del for update;
    if not found then
      raise exception 'No se encontró el cliente.' using errcode = '22023';
    end if;
    if v_u.rol <> 'admin' then          -- vendedor: solo dirección y teléfono
      v_nom := v_c.nom; v_rut := v_c.rut; v_pago := v_c.pago;
    elsif coalesce((p->>'del')::boolean, false) then
      update public.clientes set del = true, u = greatest(u + 1, public.ahora_ms()) where id = v_c.id;
      perform public.guia_auditar(v_neg, v_u, 'CLIENTE_BORRADO', v_c.cod || ' - ' || v_c.nom);
      return jsonb_build_object('id', v_c.id, 'del', true);
    end if;
  end if;
  if v_nom = '' then
    raise exception 'Debes ingresar el nombre del cliente.' using errcode = '22023';
  end if;
  if v_pago not in ('Efectivo', 'Crédito') then
    raise exception 'Forma de pago no válida.' using errcode = '22023';
  end if;
  -- Duplicados (RUT o nombre), sin contar al mismo cliente
  if public.guia_rut_norm(v_rut) not in ('', '0') then
    select * into v_otro from public.clientes
     where negocio_id = v_neg and not del and id is distinct from v_c.id
       and public.guia_rut_norm(rut) = public.guia_rut_norm(v_rut) limit 1;
    if found then
      raise exception 'Ese RUT ya pertenece a % (código %).', v_otro.nom, v_otro.cod using errcode = '23505';
    end if;
  end if;
  select * into v_otro from public.clientes
   where negocio_id = v_neg and not del and id is distinct from v_c.id and lower(trim(nom)) = lower(v_nom) limit 1;
  if found then
    raise exception 'Ya existe un cliente con ese nombre (código %).', v_otro.cod using errcode = '23505';
  end if;

  if v_c.id is null then
    perform pg_advisory_xact_lock(hashtext('clientes:' || v_neg));
    insert into public.clientes (negocio_id, cod, rut, nom, dir, tel, pago, u)
    values (v_neg, coalesce((select max(cod) from public.clientes where negocio_id = v_neg), 0) + 1,
            v_rut, v_nom, v_dir, v_tel, v_pago, public.ahora_ms())
    returning * into v_c;
    perform public.guia_auditar(v_neg, v_u, 'CLIENTE_CREADO', v_c.cod || ' - ' || v_c.nom);
  else
    update public.clientes set rut = v_rut, nom = v_nom, dir = v_dir, tel = v_tel, pago = v_pago,
                               u = greatest(u + 1, public.ahora_ms())
     where id = v_c.id returning * into v_c;
    perform public.guia_auditar(v_neg, v_u, 'CLIENTE_EDITADO', v_c.cod || ' - ' || v_c.nom);
  end if;
  return to_jsonb(v_c);
end $$;

-- ---------------------------------------------------------------------
-- 8. LISTAS DE PRECIOS (solo administrador)
--  { "us", "lista", "cod", "nom", "pre" (precio final) o "pu" (unitario, pre = pu × pack),
--    "pack", "pid" (producto del inventario o vacío), "del": true para borrar,
--    "confirmar": true si el precio cambia más de 30 % }
-- ---------------------------------------------------------------------

create or replace function public.guia_lista(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg   text := public.mi_negocio();
  v_u     public.usuarios := public.guia_quien(p->>'us', p->>'pase');
  v_l     text := p->>'lista';
  v_cod   text := left(trim(coalesce(p->>'cod', '')), 50);
  v_ant   public.guia_precios;
  v_nom   text;
  v_pack  int;
  v_pu    numeric;
  v_pre   numeric;
  v_pid   text := nullif(p->>'pid', '');
  v_exe   boolean;
  v_pct   numeric;
  v_r     public.guia_precios;
begin
  if v_u.rol <> 'admin' then
    raise exception 'Solo un administrador puede cambiar las listas de precios.' using errcode = '42501';
  end if;
  if v_l is null or v_l not in ('mayorista', 'oferta', 'consignacion', 'retorno') then
    raise exception 'Lista de precios no válida.' using errcode = '22023';
  end if;
  if v_cod = '' then
    raise exception 'Escribe el código.' using errcode = '22023';
  end if;
  select * into v_ant from public.guia_precios where negocio_id = v_neg and lista = v_l and cod = v_cod for update;

  if coalesce((p->>'del')::boolean, false) then
    if v_ant.cod is null then
      raise exception 'El código no existe en esa lista.' using errcode = '22023';
    end if;
    update public.guia_precios set del = true, u = greatest(u + 1, public.ahora_ms())
     where negocio_id = v_neg and lista = v_l and cod = v_cod;
    perform public.guia_auditar(v_neg, v_u, 'PRECIO_BORRADO', v_cod || ' ' || v_l || ' - ' || v_ant.nom);
    return jsonb_build_object('lista', v_l, 'cod', v_cod, 'del', true);
  end if;

  v_nom  := left(trim(coalesce(p->>'nom', v_ant.nom, '')), 100);
  v_pack := coalesce(nullif(p->>'pack', '')::int, v_ant.pack, 1);
  v_pu   := nullif(p->>'pu', '')::numeric;
  v_pre  := case when v_pu is not null then v_pu * v_pack else nullif(p->>'pre', '')::numeric end;
  v_exe  := coalesce(nullif(p->>'exento', '')::boolean, v_ant.exento, false);   -- sin dato: se mantiene
  if v_nom = '' then
    raise exception 'Escribe el nombre del producto.' using errcode = '22023';
  end if;
  if v_pack < 1 or v_pack > 100000 then
    raise exception 'Las unidades por pack deben ser 1 o más.' using errcode = '22023';
  end if;
  if v_pre is null or v_pre <> round(v_pre) or (v_pu is not null and v_pu <> round(v_pu)) then
    raise exception 'El precio debe ser un número entero, sin puntos ni comas.' using errcode = '22023';
  end if;
  if abs(v_pre) > 10000000 then
    raise exception 'El precio no puede superar $10.000.000.' using errcode = '22023';
  end if;
  if v_pid is not null and not exists (select 1 from public.productos where id = v_pid and negocio_id = v_neg) then
    raise exception 'El producto del inventario no existe.' using errcode = '22023';
  end if;
  if v_ant.cod is not null and not v_ant.del and v_ant.pre <> v_pre then
    v_pct := case when v_ant.pre > 0 then abs(v_pre - v_ant.pre) / v_ant.pre * 100 else 100 end;
    if v_pct > 30 and not coalesce((p->>'confirmar')::boolean, false) then
      raise exception using errcode = 'P0001', hint = 'confirmar',
        message = 'El cambio de precio es de ' || round(v_pct) || '%. Confírmalo para continuar.';
    end if;
  end if;

  insert into public.guia_precios (negocio_id, lista, cod, nom, pre, pu, pack, pid, exento, u, del)
  values (v_neg, v_l, v_cod, v_nom, v_pre, v_pu, v_pack, v_pid, v_exe, public.ahora_ms(), false)
  on conflict (negocio_id, lista, cod) do update
    set nom = excluded.nom, pre = excluded.pre, pu = excluded.pu, pack = excluded.pack, pid = excluded.pid, exento = excluded.exento,
        del = false, u = greatest(public.guia_precios.u + 1, excluded.u)
  returning * into v_r;

  if v_ant.cod is null or v_ant.del then
    perform public.guia_auditar(v_neg, v_u, 'PRECIO_CREADO', v_cod || ' ' || v_l || ' - ' || v_nom || ': ' || v_pre);
  elsif v_ant.pre <> v_pre then
    insert into public.guia_precios_log (negocio_id, us, us_nom, lista, cod, nom, antes, despues)
    values (v_neg, v_u.id, v_u.nom, v_l, v_cod, v_nom, v_ant.pre, v_pre);
    perform public.guia_auditar(v_neg, v_u, 'PRECIO_CAMBIADO', v_cod || ' ' || v_l || ': ' || v_ant.pre || ' -> ' || v_pre);
  else
    perform public.guia_auditar(v_neg, v_u, 'PRECIO_EDITADO', v_cod || ' ' || v_l || ' - ' || v_nom);
  end if;
  return to_jsonb(v_r);
end $$;

-- ---------------------------------------------------------------------
-- 9. INFORME DE SALIDAS (unidades por producto, guías activas, máx. 93 días)
--    select guia_informe('2026-12-01', '2026-12-09');
--    Las líneas con precio $1 o menos (mercadería variada) no se cuentan.
-- ---------------------------------------------------------------------

create or replace function public.guia_informe(p_desde date, p_hasta date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_neg   text := public.mi_negocio();
  v_desde date := least(p_desde, coalesce(p_hasta, p_desde));
  v_hasta date := greatest(p_desde, coalesce(p_hasta, p_desde));
  v_res   jsonb;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('guias') then
    raise exception 'Las Guías no están activas para este negocio.' using errcode = '42501';
  end if;
  if v_hasta - v_desde > 92 then
    raise exception 'El rango no puede superar 93 días.' using errcode = '22023';
  end if;
  with g as (
    select id from public.guias where negocio_id = v_neg and estado = 'activa' and fecha between v_desde and v_hasta
  ), it as (
    select i.* from public.guia_items i join g on g.id = i.guia_id
  ), ok as (
    select lower(regexp_replace(translate(trim(nom), 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun'), '\s+', ' ', 'g')) k,
           nom, cod, cant, pack from it where pre > 1
  ), porpack as (
    select k, pack, sum(cant) cant from ok group by k, pack
  ), grupos as (
    select k, min(nom) nom, sum(cant * pack) unidades, string_agg(distinct cod, ', ') cods from ok group by k
  )
  select jsonb_build_object(
    'desde', v_desde, 'hasta', v_hasta,
    'guias', (select count(*) from g),
    'unidades', coalesce((select sum(unidades) from grupos), 0),
    'omitidas', (select count(*) from it where pre <= 1),
    'filas', coalesce((select jsonb_agg(jsonb_build_object(
                 'nom', gr.nom, 'unidades', gr.unidades, 'codigos', gr.cods,
                 'detalle', (select jsonb_agg(jsonb_build_object('pack', pp.pack, 'cant', pp.cant) order by pp.pack)
                               from porpack pp where pp.k = gr.k)) order by gr.nom)
               from grupos gr), '[]'::jsonb)
  ) into v_res;
  return v_res;
end $$;

-- ---------------------------------------------------------------------
-- 10. Permisos de las funciones
-- ---------------------------------------------------------------------

revoke all on function public.guia_quien(text, text), public.guia_auditar(text, public.usuarios, text, text),
                       public.guia_stock(text, jsonb, int, text, text, text)
  from public, anon, authenticated;
revoke all on function public.guia_guardar(jsonb), public.guia_anular(jsonb), public.guia_pago(jsonb),
                       public.guia_cliente(jsonb), public.guia_lista(jsonb), public.guia_informe(date, date),
                       public.guia_unidades(jsonb), public.guia_tipo_txt(text), public.guia_rut_norm(text)
  from public, anon;
grant execute on function public.guia_guardar(jsonb), public.guia_anular(jsonb), public.guia_pago(jsonb),
                          public.guia_cliente(jsonb), public.guia_lista(jsonb), public.guia_informe(date, date),
                          public.guia_unidades(jsonb), public.guia_tipo_txt(text), public.guia_rut_norm(text)
  to authenticated;
