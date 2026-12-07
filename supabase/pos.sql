-- =====================================================================
--  El Timonel · MÓDULO PUNTO DE VENTA
--  Requiere haber ejecutado antes supabase/nucleo.sql.
--
--  · Ventas y sus productos, con comprobante interno numerado
--    (NO es boleta del SII).
--  · El cobro se hace en la base de datos (pos_cobrar): si el negocio
--    también tiene el Inventario, descuenta el stock y registra el
--    movimiento en el mismo instante. Así dos cajas vendiendo a la vez
--    no se pisan.
--  · El teléfono no puede escribir ventas directamente: solo a través
--    de las funciones de abajo.
--
--  Se puede ejecutar varias veces. Si algo falla, no se aplica nada.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Tablas
-- ---------------------------------------------------------------------

-- Números correlativos por negocio (comprobante de venta, y más adelante guías).
create table if not exists public.correlativos (
  negocio_id text not null references public.negocios(id),
  tipo       text not null,
  ultimo     bigint not null default 0,
  primary key (negocio_id, tipo)
);

create table if not exists public.ventas (
  id          text primary key,             -- UUID creado en el teléfono: reintentar no duplica
  negocio_id  text not null references public.negocios(id),
  numero      bigint not null,              -- N° del comprobante interno
  t           timestamptz not null default now(),
  total       numeric(14, 2) not null,
  medio       text not null check (medio in ('efectivo', 'debito', 'credito', 'transferencia', 'otro')),
  recibido    numeric(14, 2),               -- efectivo entregado por el cliente
  vuelto      numeric(14, 2),
  us          text,                         -- id del usuario (PIN) que cobró
  us_nom      text,
  nota        text,
  inv         boolean not null default false, -- true = descontó stock del inventario
  estado      text not null default 'ok' check (estado in ('ok', 'anulada')),
  anul_t      timestamptz,
  anul_us     text,
  anul_mot    text,
  srv         bigint not null default 0,    -- hora del servidor en milisegundos (para sincronizar)
  unique (negocio_id, numero)
);
create index if not exists ventas_negocio_t   on public.ventas (negocio_id, t);
create index if not exists ventas_negocio_srv on public.ventas (negocio_id, srv);

create table if not exists public.venta_items (
  venta_id    text not null references public.ventas(id) on delete cascade,
  n           int  not null,                -- orden dentro de la venta (1, 2, 3…)
  negocio_id  text not null references public.negocios(id),
  pid         text,                         -- id del producto (vacío = venta rápida sin producto)
  cod         text,
  nom         text not null,
  pre         numeric(14, 2) not null,      -- precio unitario cobrado
  cant        numeric(14, 3) not null check (cant > 0),
  subtotal    numeric(14, 2) not null,
  primary key (venta_id, n)
);
create index if not exists venta_items_negocio_pid on public.venta_items (negocio_id, pid);

-- Botones rápidos del POS (productos sin código: pan, bolsas, hielo…).
-- Los configura el administrador desde la app y se ven en todos los equipos.
create table if not exists public.pos_botones (
  id          text primary key,
  negocio_id  text not null default public.mi_negocio() references public.negocios(id),
  nom         text not null,
  pre         numeric(14, 2),               -- vacío = preguntar el precio al vender
  uni         text not null default 'unidad' check (uni in ('unidad', 'kilo', 'litro')),
  pid         text,                         -- producto del inventario (opcional: descuenta stock)
  color       text,
  orden       int  not null default 0,
  u           bigint not null default 0,
  del         boolean not null default false,
  srv         bigint not null default 0
);
create index if not exists pos_botones_negocio_srv on public.pos_botones (negocio_id, srv);
do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.pos_botones'::regclass and tgname = 'nucleo_sello') then
    create trigger nucleo_sello before insert or update on public.pos_botones
      for each row execute function public.nucleo_sello();
  end if;
end $$;
alter table public.pos_botones enable row level security;
drop policy if exists del_negocio on public.pos_botones;
create policy del_negocio on public.pos_botones for all to authenticated
  using (negocio_id = public.mi_negocio()) with check (negocio_id = public.mi_negocio());
revoke all on public.pos_botones from anon;
grant select, insert, update on public.pos_botones to authenticated;
revoke delete on public.pos_botones from authenticated;   -- se borran con del = true

-- ---------------------------------------------------------------------
-- 2. Seguridad: el teléfono solo LEE ventas de su negocio.
-- ---------------------------------------------------------------------

-- correlativos: sin reglas a propósito; solo lo usan las funciones de cobro.
alter table public.correlativos enable row level security;
alter table public.ventas       enable row level security;
alter table public.venta_items  enable row level security;

drop policy if exists venta_ver on public.ventas;
drop policy if exists item_ver  on public.venta_items;
create policy venta_ver on public.ventas      for select to authenticated using (negocio_id = public.mi_negocio());
create policy item_ver  on public.venta_items for select to authenticated using (negocio_id = public.mi_negocio());

revoke all on public.correlativos, public.ventas, public.venta_items from anon, authenticated;
grant select on public.ventas, public.venta_items to authenticated;

-- ---------------------------------------------------------------------
-- 3. Funciones internas
-- ---------------------------------------------------------------------

-- Siguiente número de un correlativo (seguro aunque cobren dos cajas a la vez).
create or replace function public.siguiente_numero(p_negocio text, p_tipo text) returns bigint
language sql security definer set search_path = public as $$
  insert into public.correlativos (negocio_id, tipo, ultimo) values (p_negocio, p_tipo, 1)
  on conflict (negocio_id, tipo) do update set ultimo = public.correlativos.ultimo + 1
  returning ultimo
$$;

-- Registra un movimiento de inventario. La columna "t" de movimientos puede
-- ser número (milisegundos, como la guarda la app) o fecha: se adapta sola.
do $$
declare
  v_tipo text;
  v_t    text;
begin
  select data_type into v_tipo from information_schema.columns
   where table_schema = 'public' and table_name = 'movimientos' and column_name = 't';
  v_t := case
           when v_tipo in ('bigint', 'integer', 'numeric', 'double precision', 'real') then 'public.ahora_ms()'
           when v_tipo like 'timestamp%' then 'now()'
           when v_tipo = 'text' then 'public.ahora_ms()::text'
           else 'public.ahora_ms()'
         end;
  execute format($f$
    create or replace function public.inv_movimiento(
      p_negocio text, p_pid text, p_nom text, p_cod text, p_pre numeric,
      p_tipo text, p_cant numeric, p_mot text, p_nota text, p_us text
    ) returns void
    language sql security definer set search_path = public as $b$
      insert into public.movimientos (id, t, pid, nom, cod, pre, tipo, cant, mot, nota, us, negocio_id)
      values (gen_random_uuid()::text, %s, p_pid, p_nom, p_cod, p_pre, p_tipo, p_cant, p_mot, p_nota, p_us, p_negocio)
    $b$
  $f$, v_t);
end $$;

-- ---------------------------------------------------------------------
-- 4. COBRAR
--
--  La app envía:
--   { "id": "<uuid>", "medio": "efectivo", "recibido": 5000,
--     "us": "<id usuario>", "us_nom": "Ana", "nota": "",
--     "items": [ {"pid": "<id producto>", "cod": "780...", "nom": "Bebida 1,5 L", "pre": 1990, "cant": 2},
--                {"nom": "Pan", "pre": 1800, "cant": 0.5} ] }
--
--  Responde:
--   { "id", "numero", "total", "vuelto", "t", "inv": true/false,
--     "repetida": true/false, "alertas": [ {pid, nom, stock, min} ] }
--
--  "repetida" = esa venta ya se había registrado (por ejemplo, se cortó
--  internet y la app reintentó): no se cobra ni descuenta dos veces.
-- ---------------------------------------------------------------------

create or replace function public.pos_cobrar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg     text := public.mi_negocio();
  v_id      text := nullif(trim(p->>'id'), '');
  v_medio   text := coalesce(nullif(p->>'medio', ''), 'efectivo');
  v_items   jsonb := p->'items';
  v_ex      public.ventas;
  v_it      jsonb;
  v_n       int := 0;
  v_pid     text;
  v_nom     text;
  v_cod     text;
  v_pre     numeric;
  v_cant    numeric;
  v_sub     numeric;
  v_total   numeric := 0;
  v_rec     numeric := nullif(p->>'recibido', '')::numeric;
  v_vuelto  numeric;
  v_num     bigint;
  v_inv     boolean;
  v_p_id    text;
  v_p_nom   text;
  v_p_cod   text;
  v_p_stock numeric;
  v_p_min   numeric;
  v_alertas jsonb := '[]'::jsonb;
  v_t       timestamptz := now();
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  if v_id is null then
    raise exception 'Falta el id de la venta.' using errcode = '22023';
  end if;

  -- ¿Ya estaba registrada? (reintento)
  select * into v_ex from public.ventas where id = v_id;
  if found then
    if v_ex.negocio_id <> v_neg then
      raise exception 'Id de venta inválido.' using errcode = '22023';
    end if;
    return jsonb_build_object('id', v_ex.id, 'numero', v_ex.numero, 'total', v_ex.total,
                              'vuelto', v_ex.vuelto, 't', v_ex.t, 'inv', v_ex.inv,
                              'repetida', true, 'alertas', '[]'::jsonb);
  end if;

  if v_medio not in ('efectivo', 'debito', 'credito', 'transferencia', 'otro') then
    raise exception 'Medio de pago no válido: %', v_medio using errcode = '22023';
  end if;
  if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) = 0 then
    raise exception 'La venta no tiene productos.' using errcode = '22023';
  end if;

  -- Revisar los productos y calcular el total (pesos chilenos: sin decimales)
  for v_it in select * from jsonb_array_elements(v_items) loop
    v_cant := nullif(v_it->>'cant', '')::numeric;
    v_pre  := nullif(v_it->>'pre', '')::numeric;
    if v_cant is null or v_cant <= 0 then
      raise exception 'Cantidad no válida en "%".', coalesce(v_it->>'nom', '?') using errcode = '22023';
    end if;
    if v_pre is null or v_pre < 0 then
      raise exception 'Precio no válido en "%".', coalesce(v_it->>'nom', '?') using errcode = '22023';
    end if;
    v_total := v_total + round(v_pre * v_cant);
  end loop;

  if v_medio = 'efectivo' and v_rec is not null then
    if v_rec < v_total then
      raise exception 'El monto recibido (%) es menor que el total (%).', v_rec, v_total using errcode = '22023';
    end if;
    v_vuelto := v_rec - v_total;
  end if;

  v_inv := public.tiene_modulo('inventario');
  v_num := public.siguiente_numero(v_neg, 'venta');

  insert into public.ventas (id, negocio_id, numero, t, total, medio, recibido, vuelto, us, us_nom, nota, inv, srv)
  values (v_id, v_neg, v_num, v_t, v_total, v_medio, v_rec, v_vuelto,
          p->>'us', p->>'us_nom', nullif(p->>'nota', ''), v_inv, public.ahora_ms());

  for v_it in select * from jsonb_array_elements(v_items) loop
    v_n    := v_n + 1;
    v_pid  := nullif(v_it->>'pid', '');
    v_nom  := nullif(trim(v_it->>'nom'), '');
    v_cod  := nullif(v_it->>'cod', '');
    v_cant := (v_it->>'cant')::numeric;
    v_pre  := (v_it->>'pre')::numeric;
    v_sub  := round(v_pre * v_cant);
    v_p_id := null; v_p_nom := null; v_p_cod := null; v_p_stock := null; v_p_min := null;

    if v_pid is not null then
      if v_inv then
        -- Descontar stock (fila bloqueada: dos cajas no se pisan)
        update public.productos
           set stock = coalesce(stock, 0) - v_cant,
               u     = greatest(coalesce(u, 0) + 1, public.ahora_ms())
         where id = v_pid and negocio_id = v_neg
        returning id, nom, cod, stock, min into v_p_id, v_p_nom, v_p_cod, v_p_stock, v_p_min;
      else
        select id, nom, cod, stock, min into v_p_id, v_p_nom, v_p_cod, v_p_stock, v_p_min
          from public.productos where id = v_pid and negocio_id = v_neg;
      end if;
      if v_p_id is null then
        v_pid := null;   -- el producto no existe en este negocio: queda como venta rápida
      end if;
    end if;

    v_nom := coalesce(v_nom, v_p_nom, 'Producto');
    v_cod := coalesce(v_cod, v_p_cod);

    insert into public.venta_items (venta_id, n, negocio_id, pid, cod, nom, pre, cant, subtotal)
    values (v_id, v_n, v_neg, v_pid, v_cod, v_nom, v_pre, v_cant, v_sub);

    if v_inv and v_pid is not null then
      perform public.inv_movimiento(v_neg, v_pid, v_nom, v_cod, v_pre, 'salida', v_cant,
                                    'venta', 'Venta N° ' || v_num, p->>'us');
      if v_p_stock <= coalesce(v_p_min, 0) then
        v_alertas := v_alertas || jsonb_build_object('pid', v_pid, 'nom', v_nom,
                                                     'stock', v_p_stock, 'min', v_p_min);
      end if;
    end if;
  end loop;

  return jsonb_build_object('id', v_id, 'numero', v_num, 'total', v_total, 'vuelto', v_vuelto,
                            't', v_t, 'inv', v_inv, 'repetida', false, 'alertas', v_alertas);
end $$;

-- ---------------------------------------------------------------------
-- 5. ANULAR una venta (devuelve el stock si se había descontado).
--    select pos_anular('<id venta>', '<id usuario>', 'Cliente devolvió');
-- ---------------------------------------------------------------------

create or replace function public.pos_anular(p_id text, p_us text, p_mot text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := public.mi_negocio();
  v_v   public.ventas;
  v_it  public.venta_items;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  if nullif(trim(p_mot), '') is null then
    raise exception 'Indica el motivo de la anulación.' using errcode = '22023';
  end if;

  select * into v_v from public.ventas where id = p_id and negocio_id = v_neg for update;
  if not found then
    raise exception 'La venta no existe.' using errcode = '22023';
  end if;
  if v_v.estado = 'anulada' then
    raise exception 'La venta N° % ya estaba anulada.', v_v.numero using errcode = '22023';
  end if;

  update public.ventas
     set estado = 'anulada', anul_t = now(), anul_us = p_us, anul_mot = p_mot, srv = public.ahora_ms()
   where id = p_id;

  -- Solo se devuelve el stock que esta venta descontó.
  if v_v.inv then
    for v_it in select * from public.venta_items where venta_id = p_id and pid is not null order by n loop
      update public.productos
         set stock = coalesce(stock, 0) + trim_scale(v_it.cant),
             u     = greatest(coalesce(u, 0) + 1, public.ahora_ms())
       where id = v_it.pid and negocio_id = v_neg;
      if found then
        perform public.inv_movimiento(v_neg, v_it.pid, v_it.nom, v_it.cod, v_it.pre, 'entrada', v_it.cant,
                                      'anulación venta', 'Anula venta N° ' || v_v.numero || ': ' || p_mot, p_us);
      end if;
    end loop;
  end if;

  return jsonb_build_object('id', p_id, 'numero', v_v.numero, 'estado', 'anulada');
end $$;

-- ---------------------------------------------------------------------
-- 6. RESUMEN (reporte del día o de un rango de días, hora de Chile).
--    select pos_resumen('2026-12-07');                 -- un día
--    select pos_resumen('2026-12-01', '2026-12-31');   -- un mes
-- ---------------------------------------------------------------------

create or replace function public.pos_resumen(p_desde date, p_hasta date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_neg  text := public.mi_negocio();
  v_zona text;
  v_ini  timestamptz;
  v_fin  timestamptz;
  v_res  jsonb;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  select zona into v_zona from public.negocios where id = v_neg;
  v_ini := p_desde::timestamp at time zone v_zona;
  v_fin := (coalesce(p_hasta, p_desde) + 1)::timestamp at time zone v_zona;

  with v as (
    select * from public.ventas where negocio_id = v_neg and t >= v_ini and t < v_fin
  ), ok as (select * from v where estado = 'ok')
  select jsonb_build_object(
    'desde', p_desde, 'hasta', coalesce(p_hasta, p_desde),
    'ventas',   (select count(*) from ok),
    'total',    (select coalesce(sum(total), 0) from ok),
    'anuladas', (select count(*) from v where estado = 'anulada'),
    'anulado_total', (select coalesce(sum(total), 0) from v where estado = 'anulada'),
    'por_medio', coalesce((select jsonb_object_agg(medio, jsonb_build_object('ventas', c, 'total', s))
                             from (select medio, count(*) c, sum(total) s from ok group by medio) x), '{}'::jsonb),
    'productos', coalesce((select jsonb_agg(x order by x.total desc)
                             from (select coalesce(i.pid, '') pid, i.nom, sum(i.cant) cant, sum(i.subtotal) total
                                     from public.venta_items i join ok on ok.id = i.venta_id
                                    group by coalesce(i.pid, ''), i.nom) x), '[]'::jsonb)
  ) into v_res;
  return v_res;
end $$;

-- ---------------------------------------------------------------------
-- 7. Permisos de las funciones
-- ---------------------------------------------------------------------

revoke all on function public.siguiente_numero(text, text),
                       public.inv_movimiento(text, text, text, text, numeric, text, numeric, text, text, text)
  from public, anon, authenticated;
revoke all on function public.pos_cobrar(jsonb), public.pos_anular(text, text, text),
                       public.pos_resumen(date, date) from public, anon;
grant execute on function public.pos_cobrar(jsonb), public.pos_anular(text, text, text),
                          public.pos_resumen(date, date) to authenticated;

commit;
