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
-- Descuento a toda la venta, en pesos (total = suma de productos − descuento)
alter table public.ventas add column if not exists descuento numeric(14, 2) not null default 0;
-- Administrador que autorizó el descuento (id y nombre). Vacío con descuento = no autorizado.
alter table public.ventas add column if not exists desc_aut text;
alter table public.ventas add column if not exists desc_aut_nom text;
-- Fiado (Caja 1.32): medio 'fiado' y el cliente que queda debiendo (id de fiado_clientes y su nombre al vender)
alter table public.ventas drop constraint if exists ventas_medio_check;
alter table public.ventas add constraint ventas_medio_check
  check (medio in ('efectivo', 'debito', 'credito', 'transferencia', 'otro', 'fiado'));
alter table public.ventas add column if not exists fiado     text;
alter table public.ventas add column if not exists fiado_nom text;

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

-- IVA: los precios incluyen IVA (19 %). Un producto puede ser exento (p. ej. cigarrillos).
-- ventas.exento = parte exenta del total (ya con el descuento repartido en proporción); el resto es afecto.
alter table public.productos   add column if not exists exento boolean not null default false;
alter table public.venta_items add column if not exists exento boolean not null default false;
alter table public.ventas      add column if not exists exento numeric(14, 2) not null default 0;
-- Pack (precio de pack de las Guías vendido en la Caja): cant = packs; descuenta cant × pack unidades del stock.
alter table public.venta_items add column if not exists pack int not null default 1;
-- Precio cambiado en el carro (Caja 1.30): precio de antes y el administrador que lo autorizó (vacío = sin autorizar).
alter table public.venta_items add column if not exists pre_orig numeric;
alter table public.venta_items add column if not exists pre_aut text;
alter table public.venta_items add column if not exists pre_aut_nom text;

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
revoke all on public.pos_botones from anon, authenticated;
grant select, insert, update on public.pos_botones to authenticated;   -- no delete: se borran con del = true

-- Promociones de la Caja (pedido del usuario, Caja 1.40). Las configura un administrador y la Caja las aplica sola en el carro:
--   n_por      N unidades (de cualquiera de los productos de "prods", mezclados) por $precio      (ej.: 3 bebidas por $5.000)
--   lleva_paga lleva N, paga M (las N−M más baratas de cada grupo van gratis)                    (ej.: lleva 3, paga 2)
--   combo      un combo de productos distintos, cada uno con su cantidad, por $precio            (ej.: pan + leche por $2.500)
-- prods = [{ pid, cant }] (cant solo cuenta en combo). Sin fechas: activa = interruptor.
create table if not exists public.pos_promos (
  id          text primary key,
  negocio_id  text not null default public.mi_negocio() references public.negocios(id),
  nom         text not null,
  tipo        text not null check (tipo in ('n_por', 'lleva_paga', 'combo')),
  n           int,
  m           int,
  precio      numeric(14, 0),
  prods       jsonb not null default '[]'::jsonb,
  activa      boolean not null default true,
  orden       int  not null default 0,
  u           bigint not null default 0,
  del         boolean not null default false,
  srv         bigint not null default 0
);
create index if not exists pos_promos_negocio_srv on public.pos_promos (negocio_id, srv);
do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.pos_promos'::regclass and tgname = 'nucleo_sello') then
    create trigger nucleo_sello before insert or update on public.pos_promos
      for each row execute function public.nucleo_sello();
  end if;
end $$;
alter table public.pos_promos enable row level security;
drop policy if exists del_negocio on public.pos_promos;
create policy del_negocio on public.pos_promos for all to authenticated
  using (negocio_id = public.mi_negocio()) with check (negocio_id = public.mi_negocio());
revoke all on public.pos_promos from anon, authenticated;
grant select, insert, update on public.pos_promos to authenticated;    -- no delete: se borran con del = true
-- Lo que ahorró la venta con promociones (ya incluido en ventas.descuento, que es descuento a mano + promociones)
-- y el detalle [{ id, nom, veces, ahorro }]
alter table public.ventas add column if not exists promo numeric(14, 2) not null default 0;
alter table public.ventas add column if not exists promos jsonb;
-- Redondeo del pago en efectivo (Ley 20.956, Caja 1.50): el total se paga al múltiplo de $10 más cercano (1 a 5 baja, 6 a 9 sube).
-- La venta y la boleta quedan con el total exacto; redondeo = lo que se pagó de más (+) o de menos (−) en efectivo (de −5 a +4).
alter table public.ventas add column if not exists redondeo numeric(14, 0) not null default 0;
create or replace function public.pos_redondeo(p_total numeric) returns numeric
language sql immutable set search_path = public as $$ select floor((p_total + 4) / 10) * 10 - p_total $$;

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
  v_desc    numeric := round(coalesce(nullif(p->>'descuento', '')::numeric, 0));  -- descuento a toda la venta ($)
  v_promo   numeric := 0;                  -- ahorro de las promociones (lo calcula la Caja; se guarda dentro del descuento)
  v_promos  jsonb := '[]'::jsonb;
  v_pr      jsonb;
  v_nota    text := left(nullif(trim(p->>'nota'), ''), 200);
  v_aut     text;
  v_aut_nom text;
  v_pu      public.usuarios;
  v_rec     numeric := nullif(p->>'recibido', '')::numeric;
  v_vuelto  numeric;
  v_red     numeric := 0;                  -- redondeo del efectivo (solo si la app lo pide: las versiones antiguas no lo envían)
  v_num     bigint;
  v_inv     boolean;
  v_p_id    text;
  v_p_nom   text;
  v_p_cod   text;
  v_p_stock numeric;
  v_p_min   numeric;
  v_alertas jsonb := '[]'::jsonb;
  v_t       timestamptz := now();
  v_p_ex    boolean;
  v_exi     boolean;
  v_exsub   numeric := 0;
  v_exento  numeric := 0;
  v_pack    int;
  v_orig    numeric;
  v_paut    text;
  v_paut_nom text;
  v_estr    boolean := coalesce((select estricto from public.seguridad_ajustes where id = 1), false);
  v_fcli    text;
  v_fnom    text;
  v_faut    text;
  v_faut_nom text;
  v_fsaldo  numeric;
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
    return jsonb_build_object('id', v_ex.id, 'numero', v_ex.numero, 'total', v_ex.total, 'descuento', v_ex.descuento, 'promo', v_ex.promo,
                              'vuelto', v_ex.vuelto, 'redondeo', v_ex.redondeo, 't', v_ex.t, 'inv', v_ex.inv, 'exento', v_ex.exento,
                              'repetida', true, 'alertas', '[]'::jsonb,
                              'fiado', case when v_ex.fiado is null then null
                                            else jsonb_build_object('cliente', v_ex.fiado, 'nom', v_ex.fiado_nom,
                                                                    'saldo', public.fiado_saldo(v_neg, v_ex.fiado)) end);
  end if;

  if v_medio not in ('efectivo', 'debito', 'credito', 'transferencia', 'otro', 'fiado') then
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

  -- Descuento: no negativo y no mayor que la suma de los productos
  if v_desc < 0 then
    raise exception 'El descuento no puede ser negativo.' using errcode = '22023';
  end if;
  if v_desc > v_total then
    raise exception 'El descuento (%) es mayor que el total (%).', v_desc, v_total using errcode = '22023';
  end if;
  -- Promociones (Caja 1.40): [{ id, nom, veces, ahorro }]; cada ahorro es un entero de 0 o más y la suma con el descuento
  -- no puede pasar el total. No necesitan autorización (las configuró un administrador).
  if jsonb_typeof(p->'promos') = 'array' then
    if jsonb_array_length(p->'promos') > 50 then
      raise exception 'Demasiadas promociones en una venta.' using errcode = '22023';
    end if;
    for v_pr in select * from jsonb_array_elements(p->'promos') loop
      if coalesce(nullif(v_pr->>'ahorro', '')::numeric, -1) < 0 or (v_pr->>'ahorro')::numeric <> round((v_pr->>'ahorro')::numeric) then
        raise exception 'Promoción no válida en "%".', coalesce(v_pr->>'nom', '?') using errcode = '22023';
      end if;
      if (v_pr->>'ahorro')::numeric > 0 then
        v_promo := v_promo + (v_pr->>'ahorro')::numeric;
        v_promos := v_promos || jsonb_build_array(jsonb_build_object('id', left(v_pr->>'id', 40), 'nom', left(coalesce(v_pr->>'nom', 'Promoción'), 80),
                                                                     'veces', greatest(1, coalesce(nullif(v_pr->>'veces', '')::int, 1)), 'ahorro', (v_pr->>'ahorro')::numeric));
      end if;
    end loop;
  end if;
  if v_desc + v_promo > v_total then
    raise exception 'El descuento y las promociones (%) son más que el total (%).', v_desc + v_promo, v_total using errcode = '22023';
  end if;
  v_total := v_total - v_desc - v_promo;

  -- Quién autorizó el descuento: un administrador del negocio (el que lo indica la app,
  -- o el mismo vendedor si es administrador). Si no, queda vacío (sin autorizar).
  -- Con "desc_aut_pase" (el administrador puso su PIN y el servidor lo comprobó: seguridad.sql)
  -- se confía solo en ese pase. Sin pase: en modo transición, como antes (el id que manda la app);
  -- en modo estricto queda sin autorizar (p. ej. descuentos hechos sin internet).
  if v_desc > 0 then
    if nullif(p->>'desc_aut_pase', '') is not null then
      v_pu := public.pase_usuario(p->>'desc_aut_pase');
      if v_pu.id is not null and v_pu.rol = 'admin' then
        v_aut := v_pu.id; v_aut_nom := v_pu.nom;
      end if;
    elsif not coalesce((select estricto from public.seguridad_ajustes where id = 1), false) then
      select id, nom into v_aut, v_aut_nom from public.usuarios
       where negocio_id = v_neg and rol = 'admin' and not coalesce(del, false)
         and id = coalesce(nullif(p->>'desc_aut', ''), p->>'us');
    end if;
  end if;

  -- Fiado: el cliente (si es nuevo, creado en la Caja, también sin internet, se crea aquí) y quién lo autorizó
  -- (un administrador con su pase, o el mismo vendedor si es admin; como el descuento, sin pase queda sin autorizar).
  if v_medio = 'fiado' then
    v_rec := null;
    v_fcli := left(nullif(trim(p->'fiado'->>'cliente'), ''), 40);
    if v_fcli is null then
      raise exception 'Elige el cliente que se lleva al fiado.' using errcode = '22023';
    end if;
    select nom into v_fnom from public.fiado_clientes where negocio_id = v_neg and id = v_fcli;
    if v_fnom is null then
      -- Caja 1.67: un cliente "nuevo" (creado en una caja sin internet) que ya existe con el mismo nombre → la deuda va al que ya existe
      v_fcli := coalesce((select c.id from public.fiado_clientes c where c.negocio_id = v_neg and not c.del
                            and public.fiado_nom_clave(p->'fiado'->>'nom') <> ''
                            and public.fiado_nom_clave(c.nom) = public.fiado_nom_clave(p->'fiado'->>'nom') order by c.u limit 1), v_fcli);
      select nom into v_fnom from public.fiado_clientes where negocio_id = v_neg and id = v_fcli;
    end if;
    if v_fnom is null then
      v_fnom := left(nullif(trim(p->'fiado'->>'nom'), ''), 80);
      if v_fnom is null then
        raise exception 'Falta el nombre del cliente del fiado.' using errcode = '22023';
      end if;
      insert into public.fiado_clientes (negocio_id, id, nom, tel, u)
      values (v_neg, v_fcli, v_fnom, left(coalesce(trim(p->'fiado'->>'tel'), ''), 30), public.ahora_ms())
      on conflict do nothing;
    end if;
    if nullif(p->'fiado'->>'aut_pase', '') is not null then
      v_pu := public.pase_usuario(p->'fiado'->>'aut_pase');
      if v_pu.id is not null and v_pu.rol = 'admin' then v_faut := v_pu.id; v_faut_nom := v_pu.nom; end if;
    elsif not v_estr then
      select id, nom into v_faut, v_faut_nom from public.usuarios
       where negocio_id = v_neg and rol = 'admin' and not coalesce(del, false)
         and id = coalesce(nullif(p->'fiado'->>'aut', ''), p->>'us');
    end if;
  end if;

  if v_medio = 'efectivo' and p ? 'redondeo' then v_red := public.pos_redondeo(v_total); end if;
  if v_medio = 'efectivo' and v_rec is not null then
    if v_rec < v_total + v_red then
      raise exception 'El monto recibido (%) es menor que el total (%).', v_rec, v_total + v_red using errcode = '22023';
    end if;
    v_vuelto := v_rec - v_total - v_red;
  end if;

  v_inv := public.tiene_modulo('inventario');
  v_num := public.siguiente_numero(v_neg, 'venta');

  insert into public.ventas (id, negocio_id, numero, t, total, descuento, desc_aut, desc_aut_nom, medio, recibido, vuelto, us, us_nom, nota, inv, srv, caja,
                             fiado, fiado_nom)
  values (v_id, v_neg, v_num, v_t, v_total, v_desc + v_promo, v_aut, v_aut_nom, v_medio, v_rec, v_vuelto,
          p->>'us', p->>'us_nom', v_nota, v_inv, public.ahora_ms(),
          left(coalesce(nullif(trim(p->>'caja'), ''), 'principal'), 40), v_fcli, v_fnom);
  if v_promo > 0 then update public.ventas set promo = v_promo, promos = v_promos where id = v_id; end if;
  if v_red <> 0 then update public.ventas set redondeo = v_red where id = v_id; end if;
  if v_fcli is not null and v_total > 0 then
    insert into public.fiado_movs (id, negocio_id, cliente, tipo, monto, venta_id, venta_num, caja, us, us_nom, aut, aut_nom, t, srv)
    values ('v:' || v_id, v_neg, v_fcli, 'cargo', v_total, v_id, v_num,
            left(coalesce(nullif(trim(p->>'caja'), ''), 'principal'), 40), p->>'us', p->>'us_nom', v_faut, v_faut_nom, v_t, public.ahora_ms());
  end if;
  if v_fcli is not null then v_fsaldo := public.fiado_saldo(v_neg, v_fcli); end if;

  for v_it in select * from jsonb_array_elements(v_items) loop
    v_n    := v_n + 1;
    v_pid  := nullif(v_it->>'pid', '');
    v_nom  := nullif(trim(v_it->>'nom'), '');
    v_cod  := nullif(v_it->>'cod', '');
    v_cant := (v_it->>'cant')::numeric;
    v_pre  := (v_it->>'pre')::numeric;
    v_sub  := round(v_pre * v_cant);
    v_pack := coalesce(nullif(v_it->>'pack', '')::int, 1);
    if v_pack < 1 or v_pack > 100000 then
      raise exception 'Unidades por pack no válidas en "%".', coalesce(v_it->>'nom', '?') using errcode = '22023';
    end if;
    v_p_id := null; v_p_nom := null; v_p_cod := null; v_p_stock := null; v_p_min := null; v_p_ex := null;

    if v_pid is not null then
      if v_inv then
        -- Descontar stock (fila bloqueada: dos cajas no se pisan)
        update public.productos
           set stock = coalesce(stock, 0) - v_cant * v_pack,
               u     = greatest(coalesce(u, 0) + 1, public.ahora_ms())
         where id = v_pid and negocio_id = v_neg
        returning id, nom, cod, stock, min, exento into v_p_id, v_p_nom, v_p_cod, v_p_stock, v_p_min, v_p_ex;
      else
        select id, nom, cod, stock, min, exento into v_p_id, v_p_nom, v_p_cod, v_p_stock, v_p_min, v_p_ex
          from public.productos where id = v_pid and negocio_id = v_neg;
      end if;
      if v_p_id is null then
        v_pid := null;   -- el producto no existe en este negocio: queda como venta rápida
      end if;
    end if;

    v_nom := coalesce(v_nom, v_p_nom, 'Producto');
    v_cod := coalesce(v_cod, v_p_cod);

    -- exento: lo que diga el producto; en una venta rápida (sin producto), lo que mande la app
    v_exi := coalesce(v_p_ex, (v_it->>'exento')::boolean, false);
    if v_exi then v_exsub := v_exsub + v_sub; end if;

    -- Precio cambiado en el carro: quién lo autorizó, igual que el descuento (pase de un admin; sin pase,
    -- en modo transición el id que manda la app o el vendedor si es admin; en estricto queda sin autorizar).
    v_orig := nullif(v_it->>'pre_orig', '')::numeric; v_paut := null; v_paut_nom := null;
    if v_orig is not null and (v_orig < 0 or v_orig = v_pre) then v_orig := null; end if;
    if v_orig is not null then
      if nullif(v_it->>'pre_aut_pase', '') is not null then
        v_pu := public.pase_usuario(v_it->>'pre_aut_pase');
        if v_pu.id is not null and v_pu.rol = 'admin' then
          v_paut := v_pu.id; v_paut_nom := v_pu.nom;
        end if;
      elsif not v_estr then
        select id, nom into v_paut, v_paut_nom from public.usuarios
         where negocio_id = v_neg and rol = 'admin' and not coalesce(del, false)
           and id = coalesce(nullif(v_it->>'pre_aut', ''), p->>'us');
      end if;
    end if;

    insert into public.venta_items (venta_id, n, negocio_id, pid, cod, nom, pre, cant, subtotal, exento, pack, pre_orig, pre_aut, pre_aut_nom)
    values (v_id, v_n, v_neg, v_pid, v_cod, v_nom, v_pre, v_cant, v_sub, v_exi, v_pack, v_orig, v_paut, v_paut_nom);

    if v_inv and v_pid is not null then
      perform public.inv_movimiento(v_neg, v_pid, v_nom, v_cod, round(v_pre / v_pack), 'salida', v_cant * v_pack,
                                    'venta', 'Venta N° ' || v_num, p->>'us');
      if v_p_stock <= coalesce(v_p_min, 0) then
        v_alertas := v_alertas || jsonb_build_object('pid', v_pid, 'nom', v_nom,
                                                     'stock', v_p_stock, 'min', v_p_min);
      end if;
    end if;
  end loop;

  -- parte exenta del total: el descuento se reparte en proporción entre lo afecto y lo exento
  if v_exsub > 0 then
    v_exento := case when v_total + v_desc + v_promo > 0 then round(v_exsub * v_total / (v_total + v_desc + v_promo)) else 0 end;
    update public.ventas set exento = v_exento where id = v_id;
  end if;
  return jsonb_build_object('id', v_id, 'numero', v_num, 'total', v_total, 'descuento', v_desc + v_promo, 'promo', v_promo, 'desc_aut_nom', v_aut_nom, 'vuelto', v_vuelto, 'redondeo', v_red,
                            't', v_t, 'inv', v_inv, 'repetida', false, 'alertas', v_alertas, 'exento', v_exento,
                            'fiado', case when v_fcli is null then null
                                          else jsonb_build_object('cliente', v_fcli, 'nom', v_fnom, 'saldo', v_fsaldo,
                                                                  'aut_nom', v_faut_nom) end);
end $$;

-- ---------------------------------------------------------------------
-- 5. ANULAR una venta (devuelve el stock si se había descontado).
--    select pos_anular('<id venta>', '<id usuario>', 'Cliente devolvió');
-- ---------------------------------------------------------------------

-- p_pase: pase del administrador (seguridad.sql). Solo un administrador anula.
drop function if exists public.pos_anular(text, text, text);
drop function if exists public.pos_anular(text, text, text, text);
create or replace function public.pos_anular(p_id text, p_us text, p_mot text, p_pase text default null,
                                             p_caja text default null) returns jsonb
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
  perform public.pase_exigir(p_us, p_pase, true);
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
  if coalesce(v_v.devuelto, 0) > 0 then
    raise exception 'La venta N° % tiene devoluciones: en vez de anularla, devuelve los productos que faltan.', v_v.numero using errcode = '22023';
  end if;

  update public.ventas
     set estado = 'anulada', anul_t = now(), anul_us = p_us, anul_mot = p_mot, srv = public.ahora_ms(),
         anul_caja = left(coalesce(nullif(trim(p_caja), ''), v_v.caja, 'principal'), 40)
   where id = p_id;

  -- Fiado: la deuda de esta venta se borra (el cliente ya no la debe)
  update public.fiado_movs
     set anulado = true, anul_t = now(), srv = public.ahora_ms(),
         anul_us_nom = (select nom from public.usuarios where negocio_id = v_neg and id = p_us)
   where negocio_id = v_neg and venta_id = p_id and not anulado;

  -- Solo se devuelve el stock que esta venta descontó.
  if v_v.inv then
    for v_it in select * from public.venta_items where venta_id = p_id and pid is not null order by n loop
      update public.productos
         set stock = coalesce(stock, 0) + trim_scale(v_it.cant * coalesce(v_it.pack, 1)),
             u     = greatest(coalesce(u, 0) + 1, public.ahora_ms())
       where id = v_it.pid and negocio_id = v_neg;
      if found then
        perform public.inv_movimiento(v_neg, v_it.pid, v_it.nom, v_it.cod, round(v_it.pre / coalesce(v_it.pack, 1)), 'entrada',
                                      v_it.cant * coalesce(v_it.pack, 1),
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
    'exento',   (select coalesce(sum(exento), 0) from ok),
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
-- 7. CIERRE DE CAJA (por turno: todo lo vendido desde el cierre anterior).
--    select pos_caja();      -- lo que lleva el turno abierto (sin cerrar nada)
--    select pos_cerrar('{"id":"<uuid>","fondo":10000,"contado":25000,"deja":10000,
--                        "us":"u1","us_nom":"Ana","nota":""}');
--    · Una venta que llega tarde (estaba sin internet) cae en el turno abierto.
--    · Si se anula una venta de un turno ya cerrado, cuenta como devolución
--      en el turno siguiente (sale plata de la caja).
-- ---------------------------------------------------------------------

create table if not exists public.pos_cierres (
  id             text primary key,             -- UUID creado en el teléfono: reintentar no duplica
  negocio_id     text not null references public.negocios(id),
  numero         bigint not null,              -- N° de cierre, correlativo por negocio
  desde          timestamptz,                  -- primera venta (o devolución) del turno
  hasta          timestamptz not null default now(),
  ventas         int not null default 0,
  total          numeric(14, 2) not null default 0,  -- vendido (sin anuladas)
  efectivo       numeric(14, 2) not null default 0,  -- vendido en efectivo
  devol_efectivo numeric(14, 2) not null default 0,  -- devoluciones en efectivo de turnos anteriores
  fondo          numeric(14, 2) not null default 0,  -- dinero con que partió la caja
  esperado       numeric(14, 2) not null default 0,  -- fondo + efectivo − devoluciones
  contado        numeric(14, 2) not null,            -- lo que se contó al cerrar
  diferencia     numeric(14, 2) not null default 0,  -- contado − esperado (+ sobra, − falta)
  deja           numeric(14, 2) not null default 0,  -- queda en la caja para el próximo turno
  us             text,
  us_nom         text,
  nota           text,
  detalle        jsonb not null default '{}'::jsonb, -- por medio de pago, anuladas, devoluciones
  srv            bigint not null default 0,
  unique (negocio_id, numero)
);
alter table public.ventas add column if not exists cierre_id      text references public.pos_cierres(id);
alter table public.ventas add column if not exists anul_cierre_id text references public.pos_cierres(id);
create index if not exists ventas_turno_abierto on public.ventas (negocio_id) where cierre_id is null;
create index if not exists ventas_cierre        on public.ventas (cierre_id);
create index if not exists ventas_anul_cierre   on public.ventas (anul_cierre_id);

-- Varias cajas (un PC o teléfono = una caja). 'principal' es la caja de siempre (se muestra "Caja 1"):
-- las ventas y cierres anteriores, y las apps que no envían caja, quedan en ella.
alter table public.ventas      add column if not exists caja      text not null default 'principal';
alter table public.ventas      add column if not exists anul_caja text;     -- caja donde se anuló (sale la devolución)
alter table public.pos_cierres add column if not exists caja      text not null default 'principal';
alter table public.pos_cierres add column if not exists caja_nom  text;
update public.ventas set anul_caja = caja where estado = 'anulada' and anul_caja is null;
create index if not exists ventas_turno_caja on public.ventas (negocio_id, caja) where cierre_id is null;
create index if not exists cierres_caja      on public.pos_cierres (negocio_id, caja, numero);

-- Ingresos y egresos de efectivo de una caja (fuera de las ventas): pago a proveedor, retiro de caja,
-- ingreso de efectivo (sencillo, aporte…). Suman o restan al efectivo esperado del cierre del turno.
-- Se escriben solo con pos_caja_mov (y se anulan con pos_caja_mov_anular, admin, mientras el turno siga abierto).
create table if not exists public.caja_movs (
  id         text primary key,                    -- UUID creado en el equipo: reintentar no duplica
  negocio_id text not null references public.negocios(id),
  caja       text not null default 'principal',
  tipo       text not null check (tipo in ('ingreso', 'egreso')),
  motivo     text not null check (motivo in ('ingreso', 'proveedor', 'retiro', 'otro')),
  monto      numeric(14, 0) not null check (monto > 0),
  proveedor  text,
  nota       text,
  us         text,
  us_nom     text,
  aut        text,                                 -- administrador que autorizó (retiros)
  aut_nom    text,
  t          timestamptz not null default now(),
  cierre_id  text references public.pos_cierres(id),
  anulado    boolean not null default false,
  anul_us_nom text,
  anul_t     timestamptz,
  srv        bigint not null default 0
);
-- 'fiado' = abono en efectivo de un cliente del fiado (lo escribe solo fiado_abonar)
alter table public.caja_movs drop constraint if exists caja_movs_motivo_check;
alter table public.caja_movs add constraint caja_movs_motivo_check check (motivo in ('ingreso', 'proveedor', 'retiro', 'otro', 'fiado', 'chica', 'guia'));
-- Cómo se pagó (Caja 1.64, pedido del usuario, 2026-12-28): 'caja' = efectivo de esta caja (cuenta en el cuadre), 'chica' = de la caja chica
-- (descuenta su saldo, ver caja_chica) o 'transferencia'. Solo un pago a proveedor puede no salir de la caja. 'chica' como motivo = efectivo
-- de esta caja que se pasó a la caja chica (lo escribe solo caja_chica_mov).
-- Caja 1.65 (pedido del usuario: "en vez de caja chica coloquemos otros y exigir una nota para saber de dónde salió la plata"): 'otro' = no salió
-- de la caja (con nota obligatoria). La app ya no ofrece 'chica'; se sigue aceptando para equipos con la Caja 1.64.
alter table public.caja_movs add column if not exists medio text not null default 'caja';
alter table public.caja_movs drop constraint if exists caja_movs_medio_check;
-- Pagos de guías (Caja 1.68, pedido del usuario, 2026-12-31: "ingresar las ventas a terreno… para ingresar ese dinero en caja ya sea en débito o efectivo
-- y enlazar eso con un número de guía"): motivo 'guia' (ingreso), medio caja (efectivo, entra al cuadre) | debito | credito | transferencia (aparte en el cierre).
-- guia_id = la guía de la app de Guías (si existe), guia_tipo + guia_num como se escribió, guia_cli = el cliente de la guía.
alter table public.caja_movs add column if not exists guia_id   text;
alter table public.caja_movs add column if not exists guia_tipo text;
alter table public.caja_movs add column if not exists guia_num  bigint;
alter table public.caja_movs add column if not exists guia_cli  text;
create index if not exists caja_movs_guia on public.caja_movs (guia_id) where guia_id is not null;
alter table public.caja_movs add constraint caja_movs_medio_check check (
  (medio in ('caja', 'chica', 'transferencia', 'otro') and (medio = 'caja' or motivo = 'proveedor'))
  or (motivo = 'guia' and medio in ('caja', 'debito', 'credito', 'transferencia')));
alter table public.caja_movs drop constraint if exists caja_movs_guia_check;
alter table public.caja_movs add constraint caja_movs_guia_check check (motivo <> 'guia' or (guia_tipo in ('despacho', 'consignacion') and guia_num > 0));
create index if not exists caja_movs_abiertos on public.caja_movs (negocio_id, caja) where cierre_id is null;
create index if not exists caja_movs_cierre   on public.caja_movs (cierre_id);
alter table public.caja_movs enable row level security;
drop policy if exists caja_mov_ver on public.caja_movs;
create policy caja_mov_ver on public.caja_movs for select to authenticated using (negocio_id = public.mi_negocio());
revoke all on public.caja_movs from anon, authenticated;
grant select on public.caja_movs to authenticated;
alter table public.pos_cierres add column if not exists ingresos numeric(14, 2) not null default 0;
alter table public.pos_cierres add column if not exists egresos  numeric(14, 2) not null default 0;
-- Revisión al abrir el turno siguiente (pos_revisar): quien entra después del cierre cuenta la caja y confirma.
alter table public.pos_cierres add column if not exists rev_t        timestamptz;
alter table public.pos_cierres add column if not exists rev_us       text;
alter table public.pos_cierres add column if not exists rev_us_nom   text;
alter table public.pos_cierres add column if not exists rev_esperado numeric(14, 2);
alter table public.pos_cierres add column if not exists rev_contado  numeric(14, 2);
alter table public.pos_cierres add column if not exists rev_nota     text;

-- Devoluciones parciales (Caja 1.42, pedido del usuario, 2026-12-20): se devuelven algunos productos de una venta.
-- La plata sale SIEMPRE en efectivo de la caja donde se hace (y la resta el cierre de ese turno); si la venta fue fiada,
-- primero se descuenta de la deuda del cliente y en efectivo sale solo lo que sobre. El stock vuelve. Sin plazo.
-- Un vendedor necesita el PIN de un administrador. Se escriben solo con pos_devolver.
create table if not exists public.pos_devoluciones (
  id         text primary key,                    -- UUID creado en el equipo: reintentar no duplica
  negocio_id text not null references public.negocios(id),
  numero     bigint not null,                     -- N° de devolución, correlativo por negocio
  venta_id   text not null,
  venta_num  bigint,
  t          timestamptz not null default now(),
  caja       text not null default 'principal',   -- donde se hizo (de ahí sale el efectivo)
  cierre_id  text references public.pos_cierres(id),
  monto      numeric(14, 0) not null check (monto > 0),   -- total devuelto
  efectivo   numeric(14, 0) not null default 0,   -- lo que salió de la caja
  fiado      numeric(14, 0) not null default 0,   -- lo que se descontó de la deuda
  exento     numeric(14, 0) not null default 0,
  items      jsonb not null default '[]'::jsonb,  -- [{n, pid, nom, cant, monto}]
  mot        text,
  us         text,
  us_nom     text,
  aut        text,                                 -- administrador que autorizó
  aut_nom    text,
  srv        bigint not null default 0,
  unique (negocio_id, numero)
);
create index if not exists devol_venta    on public.pos_devoluciones (venta_id);
create index if not exists devol_abiertas on public.pos_devoluciones (negocio_id, caja) where cierre_id is null;
create index if not exists devol_cierre   on public.pos_devoluciones (cierre_id);
alter table public.pos_devoluciones enable row level security;
drop policy if exists devol_ver on public.pos_devoluciones;
create policy devol_ver on public.pos_devoluciones for select to authenticated using (negocio_id = public.mi_negocio());
revoke all on public.pos_devoluciones from anon, authenticated;
grant select on public.pos_devoluciones to authenticated;
alter table public.ventas      add column if not exists devuelto numeric(14, 0) not null default 0;   -- suma de sus devoluciones
alter table public.venta_items add column if not exists devuelto numeric(14, 3) not null default 0;   -- cantidad devuelta de la línea
-- Caja 1.50: kilos con 6 decimales (al vender "por precio" $1.500 de algo a $9.000 el kilo = 0,166667 kg: la línea da justo $1.500).
do $$ begin
  if (select numeric_scale from information_schema.columns where table_schema = 'public' and table_name = 'venta_items' and column_name = 'cant') <> 6 then
    alter table public.venta_items alter column cant type numeric(16, 6);
  end if;
  if (select numeric_scale from information_schema.columns where table_schema = 'public' and table_name = 'venta_items' and column_name = 'devuelto') <> 6 then
    alter table public.venta_items alter column devuelto type numeric(16, 6);
  end if;
end $$;

create table if not exists public.pos_cajas (
  negocio_id text not null default public.mi_negocio() references public.negocios(id),
  id         text not null,
  nom        text not null,
  del        boolean not null default false,
  u          bigint not null default 0,
  primary key (negocio_id, id)
);
alter table public.pos_cajas enable row level security;
drop policy if exists caja_ver on public.pos_cajas;
create policy caja_ver on public.pos_cajas for select to authenticated using (negocio_id = public.mi_negocio());
revoke all on public.pos_cajas from anon, authenticated;
grant select on public.pos_cajas to authenticated;      -- se escriben solo con pos_caja_guardar

create or replace function public.pos_caja_nom(p_neg text, p_caja text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select nom from public.pos_cajas where negocio_id = p_neg and id = p_caja),
                  case when p_caja = 'principal' then 'Caja 1' else p_caja end)
$$;

alter table public.pos_cierres enable row level security;
drop policy if exists cierre_ver on public.pos_cierres;
create policy cierre_ver on public.pos_cierres for select to authenticated using (negocio_id = public.mi_negocio());
revoke all on public.pos_cierres from anon, authenticated;
grant select on public.pos_cierres to authenticated;   -- se escriben solo con pos_cerrar

-- Números de un turno de una caja: abierto (p_cierre null) o de un cierre ya hecho. Uso interno.
drop function if exists public.pos_caja_datos(text, text);
create or replace function public.pos_caja_datos(p_neg text, p_caja text, p_cierre text) returns jsonb
language sql stable security definer set search_path = public as $$
  with v as (
    select * from public.ventas
     where negocio_id = p_neg and cierre_id is not distinct from p_cierre and (p_cierre is not null or caja = p_caja)
  ), ok as (select * from v where estado = 'ok'),
  t as (    -- ingresos y egresos del turno (sin los anulados)
    select * from public.caja_movs
     where negocio_id = p_neg and not anulado and cierre_id is not distinct from p_cierre and (p_cierre is not null or caja = p_caja)
  ),
  m as (select * from t where medio = 'caja'),    -- los que movieron el efectivo de la caja
  f as (select * from t where medio <> 'caja' and motivo <> 'guia'),   -- pagos a proveedores por transferencia u otros (o caja chica): solo se informan
  g as (select * from t where motivo = 'guia'),   -- pagos de guías (Caja 1.68): el efectivo está también en m; los demás medios solo se informan
  dev as (  -- anuladas en esta caja, pero vendidas en un turno ya cerrado
    select * from public.ventas
     where negocio_id = p_neg and estado = 'anulada' and cierre_id is not null
       and cierre_id is distinct from p_cierre and anul_cierre_id is not distinct from p_cierre
       and (p_cierre is not null or coalesce(anul_caja, caja) = p_caja)
  ),
  dp as (   -- devoluciones parciales hechas en este turno de esta caja
    select * from public.pos_devoluciones
     where negocio_id = p_neg and cierre_id is not distinct from p_cierre and (p_cierre is not null or caja = p_caja)
  )
  select jsonb_build_object(
    'desde',         least((select min(t) from v), (select min(anul_t) from dev), (select min(t) from t), (select min(t) from dp)),
    'ventas',        (select count(*) from ok),
    'total',         (select coalesce(sum(total), 0) from ok),
    'exento',        (select coalesce(sum(exento), 0) from ok),
    'efectivo',      (select coalesce(sum(total + redondeo), 0) from ok where medio = 'efectivo'),   -- lo que entró de verdad (con el redondeo)
    'redondeo',      (select coalesce(sum(redondeo), 0) from ok where medio = 'efectivo'),
    'anuladas',      (select count(*) from v where estado = 'anulada'),
    'anulado_total', (select coalesce(sum(total), 0) from v where estado = 'anulada'),
    'por_medio',     coalesce((select jsonb_object_agg(medio, jsonb_build_object('ventas', c, 'total', s))
                                 from (select medio, count(*) c, sum(total) s from ok group by medio) x), '{}'::jsonb),
    'devoluciones',          (select count(*) from dev) + (select count(*) from dp),
    'devoluciones_total',    (select coalesce(sum(total), 0) from dev) + (select coalesce(sum(monto), 0) from dp),
    'devoluciones_efectivo', (select coalesce(sum(total + redondeo), 0) from dev where medio = 'efectivo') + (select coalesce(sum(efectivo), 0) from dp),
    'parciales',     (select count(*) from dp),
    'parciales_total', (select coalesce(sum(monto), 0) from dp),
    'parciales_efectivo', (select coalesce(sum(efectivo), 0) from dp),
    'devs',          coalesce((select jsonb_agg(jsonb_build_object('id', id, 'numero', numero, 'venta_num', venta_num, 'monto', monto,
                                 'efectivo', efectivo, 'fiado', fiado, 'mot', mot, 'us_nom', us_nom, 'aut_nom', aut_nom, 't', t) order by t)
                                 from dp), '[]'::jsonb),
    'ingresos',      (select coalesce(sum(monto), 0) from m where tipo = 'ingreso'),
    'egresos',       (select coalesce(sum(monto), 0) from m where tipo = 'egreso'),
    'proveedores',   (select coalesce(sum(monto), 0) from m where motivo = 'proveedor'),
    'retiros',       (select coalesce(sum(monto), 0) from m where motivo = 'retiro'),
    'a_chica',       (select coalesce(sum(monto), 0) from m where motivo = 'chica'),
    'fuera_chica',   (select coalesce(sum(monto), 0) from f where medio = 'chica'),
    'fuera_transf',  (select coalesce(sum(monto), 0) from f where medio = 'transferencia'),
    'fuera_otro',    (select coalesce(sum(monto), 0) from f where medio = 'otro'),
    'fuera',         coalesce((select jsonb_agg(jsonb_build_object('id', id, 'tipo', tipo, 'motivo', motivo, 'medio', medio, 'monto', monto,
                                 'proveedor', proveedor, 'nota', nota, 'us_nom', us_nom, 't', t) order by t)
                                 from f), '[]'::jsonb),
    'movs',          coalesce((select jsonb_agg(jsonb_build_object('id', id, 'tipo', tipo, 'motivo', motivo, 'monto', monto,
                                 'proveedor', proveedor, 'nota', nota, 'us_nom', us_nom, 'aut_nom', aut_nom, 't', t,
                                 'guia_tipo', guia_tipo, 'guia_num', guia_num, 'guia_cli', guia_cli) order by t)
                                 from m), '[]'::jsonb),
    'guias',         (select coalesce(sum(monto), 0) from g where medio = 'caja'),
    'guias_debito',  (select coalesce(sum(monto), 0) from g where medio = 'debito'),
    'guias_credito', (select coalesce(sum(monto), 0) from g where medio = 'credito'),
    'guias_transf',  (select coalesce(sum(monto), 0) from g where medio = 'transferencia'),
    'guias_l',       coalesce((select jsonb_agg(jsonb_build_object('id', id, 'medio', medio, 'monto', monto, 'guia_tipo', guia_tipo, 'guia_num', guia_num,
                                 'guia_cli', guia_cli, 'nota', nota, 'us_nom', us_nom, 't', t) order by t)
                                 from g), '[]'::jsonb),
    'por_vendedor',  coalesce((select jsonb_agg(jsonb_build_object('nom', n, 'ventas', c, 'total', s) order by s desc)
                                 from (select coalesce(nullif(us_nom, ''), 'Sin nombre') n, count(*) c, sum(total) s
                                         from ok group by 1) x), '[]'::jsonb)
  )
$$;

-- Efectivo que debería haber ahora en la caja (turno abierto): lo que se dejó en el último cierre + ventas en efectivo
-- − devoluciones en efectivo + ingresos − egresos. Uso interno (pos_caja, pos_caja_mov, pos_caja_mov_anular).
create or replace function public.pos_caja_efectivo(p_neg text, p_caja text) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select deja from public.pos_cierres where negocio_id = p_neg and caja = p_caja order by numero desc limit 1), 0)
       + (d->>'efectivo')::numeric - (d->>'devoluciones_efectivo')::numeric + (d->>'ingresos')::numeric - (d->>'egresos')::numeric
    from (select public.pos_caja_datos(p_neg, p_caja, null) d) x
$$;

drop function if exists public.pos_caja();
create or replace function public.pos_caja(p_caja text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_neg  text := public.mi_negocio();
  v_caja text := coalesce(nullif(trim(p_caja), ''), 'principal');
  v_u    public.pos_cierres;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  select * into v_u from public.pos_cierres where negocio_id = v_neg and caja = v_caja order by numero desc limit 1;
  return jsonb_build_object(
    'caja',    v_caja,
    'nom',     public.pos_caja_nom(v_neg, v_caja),
    'abierta', public.pos_caja_datos(v_neg, v_caja, null),
    'en_caja', public.pos_caja_efectivo(v_neg, v_caja),
    'ultimo',  case when v_u.id is null then null
                    else jsonb_build_object('id', v_u.id, 'numero', v_u.numero, 'hasta', v_u.hasta, 'deja', v_u.deja, 'us_nom', v_u.us_nom,
                                            'rev_t', v_u.rev_t, 'rev_us_nom', v_u.rev_us_nom, 'rev_esperado', v_u.rev_esperado,
                                            'rev_contado', v_u.rev_contado, 'rev_nota', v_u.rev_nota) end,
    -- todas las cajas (para el resumen del administrador): turno abierto de cada una
    'cajas',   (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nom', public.pos_caja_nom(v_neg, c.id),
                                                             'abierta', public.pos_caja_datos(v_neg, c.id, null))
                                          order by c.id <> 'principal', public.pos_caja_nom(v_neg, c.id)), '[]'::jsonb)
                  from (select 'principal' id
                        union select id from public.pos_cajas where negocio_id = v_neg and not del
                        union select distinct caja from public.ventas where negocio_id = v_neg and cierre_id is null
                        union select distinct caja from public.caja_movs where negocio_id = v_neg and cierre_id is null) c));
end $$;

-- Crear, renombrar o quitar una caja (solo administrador).
--   select pos_caja_guardar('{"us":"u1","pase":"…","id":"","nom":"Caja 2"}');   -- crea (id nuevo)
--   select pos_caja_guardar('{"us":"u1","pase":"…","id":"c2","del":true}');     -- quita
create or replace function public.pos_caja_guardar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := public.mi_negocio();
  v_id  text := left(coalesce(nullif(trim(p->>'id'), ''), gen_random_uuid()::text), 40);
  v_nom text := nullif(trim(p->>'nom'), '');
  v_del boolean := coalesce((p->>'del')::boolean, false);
  v_r   public.pos_cajas;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  perform public.pase_exigir(p->>'us', p->>'pase', true);
  v_nom := coalesce(v_nom, public.pos_caja_nom(v_neg, v_id));
  if v_del then
    if v_id = 'principal' then
      raise exception 'La Caja 1 no se puede quitar (puedes cambiarle el nombre).' using errcode = '22023';
    end if;
    if exists (select 1 from public.ventas where negocio_id = v_neg and caja = v_id and cierre_id is null)
       or exists (select 1 from public.caja_movs where negocio_id = v_neg and caja = v_id and cierre_id is null and not anulado) then
      raise exception 'Esa caja tiene un turno abierto: ciérrala antes de quitarla.' using errcode = '22023';
    end if;
  else
    if length(v_nom) > 40 then
      raise exception 'El nombre es muy largo (máximo 40 letras).' using errcode = '22023';
    end if;
    if exists (select 1 from (select 'principal' id union select id from public.pos_cajas where negocio_id = v_neg and not del) c
                where c.id <> v_id and public.nom_norm(public.pos_caja_nom(v_neg, c.id)) = public.nom_norm(v_nom)) then
      raise exception 'Ya existe una caja con ese nombre.' using errcode = '23505';
    end if;
  end if;
  insert into public.pos_cajas as t (negocio_id, id, nom, del, u)
  values (v_neg, v_id, v_nom, v_del, public.ahora_ms())
  on conflict (negocio_id, id) do update set nom = excluded.nom, del = excluded.del, u = greatest(t.u + 1, excluded.u)
  returning * into v_r;
  return to_jsonb(v_r);
end $$;

-- ---------------------------------------------------------------------
-- OTROS CÓDIGOS DE UN PRODUCTO (Caja)
--  Un producto (un solo stock) puede tener más códigos de barras, cada uno con su precio y las
--  unidades que descuenta. Ej.: Coca-Cola 3L (7801610…, $2.690, 1 u.) + código del paquete
--  (7801610…, $15.900, 6 u.). La Caja los lee como cualquier código; pos_cobrar descuenta cant × pack.
--  Se escriben solo con pos_codigo_guardar (administrador; con licencia de Caja o de Inventario).
-- ---------------------------------------------------------------------
create table if not exists public.producto_codigos (
  negocio_id text not null references public.negocios(id) default public.mi_negocio(),
  cod        text not null,
  pid        text not null,
  nom        text,                                  -- descripción opcional (ej.: "Pack x6")
  pre        numeric(14, 0) not null default 0,
  cant       int not null default 1 check (cant between 1 and 100000),   -- unidades que descuenta
  del        boolean not null default false,
  u          bigint not null default 0,
  srv        bigint not null default 0,
  primary key (negocio_id, cod)
);
alter table public.producto_codigos enable row level security;
drop policy if exists codigo_ver on public.producto_codigos;
create policy codigo_ver on public.producto_codigos for select to authenticated using (negocio_id = public.mi_negocio());
revoke all on public.producto_codigos from anon, authenticated;
grant select on public.producto_codigos to authenticated;

--   select pos_codigo_guardar('{"us":"u1","pase":"…","cod":"7801610000021","pid":"p1","nom":"Pack x6","pre":15900,"cant":6}');
--   select pos_codigo_guardar('{"us":"u1","pase":"…","cod":"7801610000021","del":true}');   -- quita
create or replace function public.pos_codigo_guardar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg  text := public.mi_negocio();
  v_cod  text := nullif(trim(p->>'cod'), '');
  v_pid  text := nullif(trim(p->>'pid'), '');
  v_nom  text := left(nullif(trim(p->>'nom'), ''), 60);
  v_pre  numeric := round(nullif(p->>'pre', '')::numeric);
  v_cant int := coalesce(nullif(p->>'cant', '')::int, 1);
  v_del  boolean := coalesce((p->>'del')::boolean, false);
  v_ant  public.producto_codigos;
  v_otro text;
  v_r    public.producto_codigos;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not (public.tiene_modulo('pos') or public.tiene_modulo('inventario')) then
    raise exception 'Ni la Caja ni el Inventario están activos para este negocio.' using errcode = '42501';
  end if;
  perform public.pase_exigir(p->>'us', p->>'pase', true);
  if v_cod is null or length(v_cod) > 40 then
    raise exception 'Escribe o escanea el código (máximo 40 caracteres).' using errcode = '22023';
  end if;
  select * into v_ant from public.producto_codigos where negocio_id = v_neg and cod = v_cod;
  if v_del then
    if v_ant.cod is null then
      raise exception 'Ese código no existe.' using errcode = '22023';
    end if;
    update public.producto_codigos set del = true, u = greatest(u + 1, public.ahora_ms()), srv = public.ahora_ms()
     where negocio_id = v_neg and cod = v_cod returning * into v_r;
    return to_jsonb(v_r);
  end if;
  if v_pid is null or not exists (select 1 from public.productos where negocio_id = v_neg and id = v_pid and not coalesce(del, false)) then
    raise exception 'El producto no existe.' using errcode = '22023';
  end if;
  if v_pre is null or v_pre < 0 then
    raise exception 'Indica el precio de este código.' using errcode = '22023';
  end if;
  if v_cant < 1 or v_cant > 100000 then
    raise exception 'Las unidades que descuenta deben ser 1 o más.' using errcode = '22023';
  end if;
  select nom into v_otro from public.productos
   where negocio_id = v_neg and cod = v_cod and not coalesce(del, false) limit 1;
  if v_otro is not null then
    raise exception 'Ese código ya es el código principal de "%".', v_otro using errcode = '23505';
  end if;
  if v_ant.cod is not null and not v_ant.del and v_ant.pid <> v_pid then
    select nom into v_otro from public.productos where negocio_id = v_neg and id = v_ant.pid;
    raise exception 'Ese código ya está en "%".', coalesce(v_otro, 'otro producto') using errcode = '23505';
  end if;
  insert into public.producto_codigos as t (negocio_id, cod, pid, nom, pre, cant, del, u, srv)
  values (v_neg, v_cod, v_pid, v_nom, v_pre, v_cant, false, public.ahora_ms(), public.ahora_ms())
  on conflict (negocio_id, cod) do update
    set pid = excluded.pid, nom = excluded.nom, pre = excluded.pre, cant = excluded.cant, del = false,
        u = greatest(t.u + 1, excluded.u), srv = excluded.srv
  returning * into v_r;
  return to_jsonb(v_r);
end $$;

create or replace function public.pos_cerrar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg     text := public.mi_negocio();
  v_id      text := nullif(trim(p->>'id'), '');
  v_c       public.pos_cierres;
  v_ant     timestamptz;
  v_fondo   numeric := round(coalesce(nullif(p->>'fondo', '')::numeric, 0));
  v_contado numeric := round(nullif(p->>'contado', '')::numeric);
  v_deja    numeric;
  v_d       jsonb;
  v_esp     numeric;
  v_caja    text := left(coalesce(nullif(trim(p->>'caja'), ''), 'principal'), 40);
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  if v_id is null then
    raise exception 'Falta el id del cierre.' using errcode = '22023';
  end if;
  if nullif(p->>'pase', '') is not null or coalesce((select estricto from public.seguridad_ajustes where id = 1), false) then
    perform public.pase_exigir(p->>'us', p->>'pase', false);
  end if;

  -- Reintento (se cortó internet): devuelve el mismo cierre
  select * into v_c from public.pos_cierres where id = v_id;
  if found then
    if v_c.negocio_id <> v_neg then
      raise exception 'Ese id de cierre ya existe.' using errcode = '22023';
    end if;
    return to_jsonb(v_c) || '{"repetido": true}'::jsonb;
  end if;

  if v_contado is null then
    raise exception 'Indica el efectivo contado en la caja.' using errcode = '22023';
  end if;
  v_deja := round(coalesce(nullif(p->>'deja', '')::numeric, least(v_fondo, v_contado)));
  if v_fondo < 0 or v_contado < 0 or v_deja < 0 then
    raise exception 'Los montos no pueden ser negativos.' using errcode = '22023';
  end if;
  if v_deja > v_contado then
    raise exception 'No puedes dejar en la caja más de lo que contaste.' using errcode = '22023';
  end if;

  -- Un cierre a la vez por caja
  perform pg_advisory_xact_lock(hashtext('pos_cierre:' || v_neg || ':' || v_caja));
  select hasta into v_ant from public.pos_cierres where negocio_id = v_neg and caja = v_caja order by numero desc limit 1;

  insert into public.pos_cierres (id, negocio_id, numero, contado, fondo, deja, us, us_nom, nota, caja, caja_nom)
  values (v_id, v_neg, public.siguiente_numero(v_neg, 'cierre'), v_contado, v_fondo, v_deja,
          nullif(p->>'us', ''), nullif(p->>'us_nom', ''), nullif(trim(p->>'nota'), ''),
          v_caja, public.pos_caja_nom(v_neg, v_caja));

  -- Las ventas del turno de ESTA caja quedan en este cierre (las que lleguen después irán al siguiente)
  update public.ventas set cierre_id = v_id where negocio_id = v_neg and caja = v_caja and cierre_id is null;
  update public.ventas set anul_cierre_id = v_id
   where negocio_id = v_neg and estado = 'anulada' and anul_cierre_id is null and coalesce(anul_caja, caja) = v_caja;
  update public.caja_movs set cierre_id = v_id where negocio_id = v_neg and caja = v_caja and cierre_id is null;
  update public.pos_devoluciones set cierre_id = v_id where negocio_id = v_neg and caja = v_caja and cierre_id is null;

  v_d   := public.pos_caja_datos(v_neg, v_caja, v_id);
  v_esp := v_fondo + (v_d->>'efectivo')::numeric - (v_d->>'devoluciones_efectivo')::numeric
         + (v_d->>'ingresos')::numeric - (v_d->>'egresos')::numeric;

  update public.pos_cierres
     set desde          = coalesce((v_d->>'desde')::timestamptz, v_ant, now()),
         hasta          = now(),
         ventas         = (v_d->>'ventas')::int,
         total          = (v_d->>'total')::numeric,
         efectivo       = (v_d->>'efectivo')::numeric,
         devol_efectivo = (v_d->>'devoluciones_efectivo')::numeric,
         ingresos       = (v_d->>'ingresos')::numeric,
         egresos        = (v_d->>'egresos')::numeric,
         esperado       = v_esp,
         diferencia     = v_contado - v_esp,
         detalle        = v_d,
         srv            = public.ahora_ms()
   where id = v_id
  returning * into v_c;

  return to_jsonb(v_c) || '{"repetido": false}'::jsonb;
end $$;

-- Revisar la caja al empezar el turno siguiente (cualquier usuario de la Caja): cuenta el efectivo y confirma.
-- Se guarda en el último cierre de esa caja; el esperado lo calcula la base (pos_caja_efectivo). Si no cuadra hay que
-- escribir una nota. Una sola vez por cierre: si ya se revisó (otro equipo) devuelve esa revisión con "repetido".
--   select pos_revisar('{"cierre":"c1","caja":"principal","contado":10000,"nota":"","us":"u2","us_nom":"Ana","pase":"…"}');
create or replace function public.pos_revisar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg     text := public.mi_negocio();
  v_caja    text := left(coalesce(nullif(trim(p->>'caja'), ''), 'principal'), 40);
  v_contado numeric := round(nullif(p->>'contado', '')::numeric);
  v_nota    text := left(nullif(trim(p->>'nota'), ''), 200);
  v_c       public.pos_cierres;
  v_esp     numeric;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  if nullif(p->>'pase', '') is not null or coalesce((select estricto from public.seguridad_ajustes where id = 1), false) then
    perform public.pase_exigir(p->>'us', p->>'pase', false);
  end if;
  if v_contado is null or v_contado < 0 then
    raise exception 'Escribe el efectivo que contaste en la caja.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('pos_cierre:' || v_neg || ':' || v_caja));
  select * into v_c from public.pos_cierres where negocio_id = v_neg and caja = v_caja order by numero desc limit 1;
  if not found then
    raise exception 'Esta caja todavía no tiene cierres.' using errcode = '22023';
  end if;
  if nullif(p->>'cierre', '') is not null and v_c.id <> p->>'cierre' then
    raise exception 'Hubo otro cierre de esta caja. Vuelve a abrir la revisión.' using errcode = '22023';
  end if;
  if v_c.rev_t is not null then
    return jsonb_build_object('id', v_c.id, 'rev_t', v_c.rev_t, 'rev_us_nom', v_c.rev_us_nom, 'rev_esperado', v_c.rev_esperado,
                              'rev_contado', v_c.rev_contado, 'rev_nota', v_c.rev_nota, 'repetido', true);
  end if;
  v_esp := public.pos_caja_efectivo(v_neg, v_caja);
  if v_contado <> v_esp and v_nota is null then
    raise exception 'La caja no cuadra: escribe una nota con lo que pasó.' using errcode = '22023';
  end if;
  update public.pos_cierres
     set rev_t = now(), rev_us = nullif(p->>'us', ''), rev_us_nom = nullif(p->>'us_nom', ''),
         rev_esperado = v_esp, rev_contado = v_contado, rev_nota = v_nota, srv = public.ahora_ms()
   where id = v_c.id
  returning * into v_c;
  return jsonb_build_object('id', v_c.id, 'rev_t', v_c.rev_t, 'rev_us_nom', v_c.rev_us_nom, 'rev_esperado', v_c.rev_esperado,
                            'rev_contado', v_c.rev_contado, 'rev_nota', v_c.rev_nota, 'repetido', false);
end $$;

-- Registrar un ingreso o egreso de efectivo (cualquier usuario de la Caja).
--   select pos_caja_mov('{"id":"…","caja":"principal","tipo":"egreso","motivo":"proveedor","monto":25000,
--                         "proveedor":"Distribuidora X","us":"u2","us_nom":"Ana"}');
--   Retiro de caja: lo autoriza un administrador ("aut"/"aut_pase"; si el que lo hace es admin, él mismo).
-- $12.345 (pesos chilenos) para los mensajes
create or replace function public.pesos(n numeric) returns text
language sql immutable set search_path = public as $$
  select case when n < 0 then '-' else '' end || '$' || replace(to_char(abs(round(n)), 'FM999,999,999,990'), ',', '.')
$$;

create or replace function public.pos_caja_mov(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg    text := public.mi_negocio();
  v_id     text := nullif(trim(p->>'id'), '');
  v_motivo text := coalesce(nullif(trim(p->>'motivo'), ''), '');
  v_tipo   text;
  v_monto  numeric := round(nullif(p->>'monto', '')::numeric);
  v_prov   text := left(nullif(trim(p->>'proveedor'), ''), 80);
  v_caja   text := left(coalesce(nullif(trim(p->>'caja'), ''), 'principal'), 40);
  v_medio  text := coalesce(nullif(trim(p->>'medio'), ''), 'caja');
  v_aut    text;
  v_aut_nom text;
  v_pu     record;
  v_r      public.caja_movs;
  v_hay    numeric;
  v_sinred boolean := coalesce((p->>'sin_red')::boolean, false);
  v_gtipo  text := nullif(trim(p->>'guia_tipo'), '');
  v_gnum   bigint := case when trim(coalesce(p->>'guia_num', '')) ~ '^[0-9]{1,15}$' then trim(p->>'guia_num')::bigint end;
  v_g      record;      -- la guía (record: guias.sql se aplica después de este archivo)
  v_gid    text;
  v_gcli   text := left(nullif(trim(p->>'guia_cli'), ''), 120);
  v_gpag   numeric := 0;
  v_gtxt   text;
  v_zona   text;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  if v_id is null then
    raise exception 'Falta el id del movimiento.' using errcode = '22023';
  end if;
  select null::text id, null::text tipo, null::bigint numero, null::numeric total, null::text estado, null::text pago, null::text cli_nom into v_g;
  -- Reintento (se cortó internet): devuelve el mismo movimiento
  select * into v_r from public.caja_movs where id = v_id;
  if found then
    if v_r.negocio_id <> v_neg then
      raise exception 'Ese id de movimiento ya existe.' using errcode = '22023';
    end if;
    return to_jsonb(v_r) || '{"repetido": true}'::jsonb;
  end if;
  if nullif(p->>'pase', '') is not null or coalesce((select estricto from public.seguridad_ajustes where id = 1), false) then
    perform public.pase_exigir(p->>'us', p->>'pase', false);
  end if;
  v_tipo := case v_motivo when 'ingreso' then 'ingreso' when 'guia' then 'ingreso' when 'proveedor' then 'egreso' when 'retiro' then 'egreso'
                          when 'otro' then case when p->>'tipo' = 'ingreso' then 'ingreso' else 'egreso' end end;
  if v_tipo is null then
    raise exception 'Tipo de movimiento no válido.' using errcode = '22023';
  end if;
  if v_monto is null or v_monto <= 0 then
    raise exception 'Indica un monto mayor que cero.' using errcode = '22023';
  end if;
  if v_monto > 100000000 then
    raise exception 'El monto es demasiado alto.' using errcode = '22023';
  end if;
  if v_motivo = 'proveedor' and v_prov is null then
    raise exception 'Indica a qué proveedor se le pagó.' using errcode = '22023';
  end if;
  if v_medio not in ('caja', 'chica', 'transferencia', 'otro', 'debito', 'credito')
     or (v_motivo = 'guia' and v_medio not in ('caja', 'debito', 'credito', 'transferencia'))
     or (v_motivo <> 'guia' and v_medio in ('debito', 'credito')) then
    raise exception 'Medio de pago no válido.' using errcode = '22023';
  end if;
  if v_medio <> 'caja' and v_motivo not in ('proveedor', 'guia') then
    raise exception 'Solo un pago a proveedor se puede hacer por transferencia u otros.' using errcode = '22023';
  end if;
  if v_medio = 'otro' and nullif(trim(p->>'nota'), '') is null then
    raise exception 'Con «Otros», escribe en la nota de dónde salió la plata.' using errcode = '22023';
  end if;
  if v_motivo = 'retiro' then
    -- Igual que la autorización de descuentos: pase del admin (comprobado en el servidor) o, en modo
    -- transición, el id del admin que manda la app (o el mismo usuario si es admin).
    if nullif(p->>'aut_pase', '') is not null then
      v_pu := public.pase_usuario(p->>'aut_pase');
      if v_pu.id is not null and v_pu.rol = 'admin' then v_aut := v_pu.id; v_aut_nom := v_pu.nom; end if;
    elsif not coalesce((select estricto from public.seguridad_ajustes where id = 1), false) then
      select id, nom into v_aut, v_aut_nom from public.usuarios
       where negocio_id = v_neg and rol = 'admin' and not coalesce(del, false)
         and id = coalesce(nullif(p->>'aut', ''), p->>'us');
    end if;
    if v_aut is null then
      raise exception 'Un retiro de caja necesita la autorización de un administrador.' using errcode = '42501';
    end if;
  end if;
  -- Pago de una guía: tiene que existir (si el negocio usa Guías), no estar anulada y no pagarse más de lo que vale.
  -- "sin_red": la app no pudo revisarla; se acepta igual (la plata ya entró) y se enlaza si existe.
  if v_motivo = 'guia' then
    if v_gtipo is null or v_gtipo not in ('despacho', 'consignacion') or v_gnum is null or v_gnum <= 0 then
      raise exception 'Indica el tipo y el número de la guía.' using errcode = '22023';
    end if;
    v_gtxt := case v_gtipo when 'consignacion' then 'consignación' else 'guía de despacho' end || ' N° ' || v_gnum;
    perform pg_advisory_xact_lock(hashtext('guia_pago:' || v_neg || ':' || v_gtipo || ':' || v_gnum));
    if to_regclass('public.guias') is not null then
      execute 'select id, tipo, numero, total, estado, pago, cli_nom from public.guias where negocio_id = $1 and tipo = $2 and numero = $3'
         into v_g using v_neg, v_gtipo, v_gnum;
    end if;
    if v_g.id is not null then
      v_gid := v_g.id; v_gcli := coalesce(v_g.cli_nom, v_gcli);
      select coalesce(sum(monto), 0) into v_gpag from public.caja_movs where negocio_id = v_neg and guia_id = v_g.id and not anulado;
      if not v_sinred then
        if v_g.estado = 'anulada' then
          raise exception 'La % está anulada.', v_gtxt using errcode = '22023';
        end if;
        if v_g.tipo = 'consignacion' and v_g.pago = 'pagada' and v_gpag = 0 then
          raise exception 'La % ya está marcada como pagada en Guías.', v_gtxt using errcode = '22023';
        end if;
        if v_gpag + v_monto > v_g.total then
          if v_gpag >= v_g.total then
            raise exception 'La % ya está pagada completa (%).', v_gtxt, public.pesos(v_g.total) using errcode = '22023';
          end if;
          raise exception 'La % es por % y ya se ingresaron %: falta %.', v_gtxt, public.pesos(v_g.total), public.pesos(v_gpag),
            public.pesos(v_g.total - v_gpag) using errcode = '22023';
        end if;
      end if;
    elsif not v_sinred and public.tiene_modulo('guias') then
      raise exception 'No se encontró la % en Guías. Revisa el número y el tipo.', v_gtxt using errcode = '22023';
    end if;
  end if;
  -- No puede salir más efectivo del que hay en la caja (un egreso a la vez por caja).
  -- "sin_red": la app lo registró sin internet (no pudo revisar); se acepta igual, porque la plata ya salió.
  if v_tipo = 'egreso' and v_medio = 'caja' then
    perform pg_advisory_xact_lock(hashtext('pos_cierre:' || v_neg || ':' || v_caja));
    v_hay := public.pos_caja_efectivo(v_neg, v_caja);
    if v_monto > v_hay and not coalesce((p->>'sin_red')::boolean, false) then
      raise exception 'No hay suficiente efectivo en la caja: hay % y quieres sacar %. Si hay más plata, registra primero un ingreso de efectivo.',
        public.pesos(v_hay), public.pesos(v_monto) using errcode = '22023';
    end if;
  end if;
  -- Caja chica: no puede salir más de lo que tiene (un pago a la vez por negocio)
  if v_medio = 'chica' then
    perform pg_advisory_xact_lock(hashtext('caja_chica:' || v_neg));
    v_hay := public.caja_chica_saldo(v_neg);
    if v_monto > v_hay and not coalesce((p->>'sin_red')::boolean, false) then
      raise exception 'No alcanza la caja chica: tiene % y quieres pagar %. Un administrador la carga en Pagos a proveedores → Caja chica.',
        public.pesos(v_hay), public.pesos(v_monto) using errcode = '22023';
    end if;
  end if;
  insert into public.caja_movs (id, negocio_id, caja, tipo, motivo, medio, monto, proveedor, nota, us, us_nom, aut, aut_nom, t, srv,
                                guia_id, guia_tipo, guia_num, guia_cli)
  values (v_id, v_neg, v_caja, v_tipo, v_motivo, v_medio, v_monto, case when v_motivo = 'proveedor' then v_prov end,
          left(nullif(trim(p->>'nota'), ''), 200), nullif(p->>'us', ''), nullif(p->>'us_nom', ''), v_aut, v_aut_nom,
          coalesce(to_timestamp(nullif(p->>'t', '')::bigint / 1000.0), now()), public.ahora_ms(),
          v_gid, case when v_motivo = 'guia' then v_gtipo end, case when v_motivo = 'guia' then v_gnum end, case when v_motivo = 'guia' then v_gcli end)
  returning * into v_r;
  -- Consignación pagada completa: queda "Pagada" en Guías (y sale de la Cobranza)
  if v_gid is not null and v_g.tipo = 'consignacion' and coalesce(v_g.pago, '') <> 'pagada' and v_gpag + v_monto >= v_g.total then
    select zona into v_zona from public.negocios where id = v_neg;
    execute 'update public.guias set pago = ''pagada'', pago_fecha = $2, srv = public.ahora_ms() where id = $1'
      using v_gid, (now() at time zone coalesce(v_zona, 'America/Santiago'))::date;
    execute 'insert into public.auditoria (negocio_id, app, us, us_nom, accion, detalle) values ($1, ''guias'', $2, $3, ''CONSIGNACION_PAGADA'', $4)'
      using v_neg, v_r.us, v_r.us_nom, left('N° ' || v_gnum || ' · pagada en la Caja (' || public.pesos(v_gpag + v_monto) || ')', 500);
  end if;
  return to_jsonb(v_r) || jsonb_build_object('repetido', false,
    'guia', case when v_motivo = 'guia' then jsonb_build_object('existe', v_gid is not null, 'total', v_g.total, 'pagado', v_gpag + v_monto,
                 'pagada', v_gid is not null and v_g.tipo = 'consignacion' and v_gpag + v_monto >= v_g.total) end);
end $$;

-- Anular un ingreso o egreso mal ingresado (solo administrador, y solo mientras su turno siga abierto).
--   select pos_caja_mov_anular('{"id":"…","us":"u1","us_nom":"Cristobal","pase":"…"}');
create or replace function public.pos_caja_mov_anular(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := public.mi_negocio();
  v_m   public.caja_movs;
  v_nom text;
  v_g   record;
  v_pag numeric;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  select null::text id, null::text tipo, null::bigint numero, null::numeric total, null::text estado, null::text pago, null::text cli_nom into v_g;
  perform public.pase_exigir(p->>'us', p->>'pase', true);
  select * into v_m from public.caja_movs where negocio_id = v_neg and id = p->>'id' for update;
  if v_m.id is null then
    raise exception 'Ese movimiento no existe.' using errcode = '22023';
  end if;
  if v_m.cierre_id is not null then
    raise exception 'Ese movimiento ya está en un cierre de caja: no se puede anular.' using errcode = '22023';
  end if;
  if v_m.motivo = 'fiado' then
    raise exception 'Es un abono de fiado: anúlalo desde Fiado, en la cuenta del cliente.' using errcode = '22023';
  end if;
  if v_m.motivo = 'chica' then
    raise exception 'Es una carga de la caja chica: anúlala en Pagos a proveedores → Caja chica.' using errcode = '22023';
  end if;
  -- Anular un ingreso no puede dejar la caja con menos de cero (ese efectivo ya se usó); con débito u otro medio no salió de la caja
  if not v_m.anulado and v_m.tipo = 'ingreso' and v_m.medio = 'caja' then
    perform pg_advisory_xact_lock(hashtext('pos_cierre:' || v_neg || ':' || v_m.caja));
    if public.pos_caja_efectivo(v_neg, v_m.caja) - v_m.monto < 0 then
      raise exception 'No se puede anular: sin ese ingreso la caja quedaría con menos de $0 (ya salió plata con él).' using errcode = '22023';
    end if;
  end if;
  if not v_m.anulado then
    select nom into v_nom from public.usuarios where negocio_id = v_neg and id = p->>'us';
    update public.caja_movs set anulado = true, anul_t = now(), anul_us_nom = coalesce(v_nom, nullif(p->>'us_nom', '')), srv = public.ahora_ms()
     where id = v_m.id returning * into v_m;
    -- Pago de una consignación que la dejó pagada: sin él vuelve a quedar por pagar (Caja 1.68)
    if v_m.guia_id is not null and to_regclass('public.guias') is not null then
      perform pg_advisory_xact_lock(hashtext('guia_pago:' || v_neg || ':' || v_m.guia_tipo || ':' || v_m.guia_num));
      execute 'select id, tipo, numero, total, estado, pago, cli_nom from public.guias where id = $1 and negocio_id = $2' into v_g using v_m.guia_id, v_neg;
      select coalesce(sum(monto), 0) into v_pag from public.caja_movs where negocio_id = v_neg and guia_id = v_m.guia_id and not anulado;
      if v_g.id is not null and v_g.tipo = 'consignacion' and v_g.pago = 'pagada' and v_pag < v_g.total and v_pag + v_m.monto >= v_g.total then
        execute 'update public.guias set pago = ''pendiente'', pago_fecha = null, srv = public.ahora_ms() where id = $1' using v_g.id;
        execute 'insert into public.auditoria (negocio_id, app, us, us_nom, accion, detalle) values ($1, ''guias'', $2, $3, ''CONSIGNACION_REABIERTA'', $4)'
          using v_neg, p->>'us', v_m.anul_us_nom, left('N° ' || v_g.numero || ' · se anuló su pago en la Caja (' || public.pesos(v_m.monto) || ')', 500);
      end if;
    end if;
  end if;
  return to_jsonb(v_m);
end $$;

-- Buscar una guía para ingresar su pago en la Caja (Caja 1.68). {tipo, numero} → {guias: el negocio usa Guías, guia: {…, pagado, falta, pagos} o null};
-- sin número → {guias, lista: consignaciones por pagar y despachos de los últimos 14 días que aún deben algo (máx. 40)}.
create or replace function public.pos_guia_buscar(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_neg  text := public.mi_negocio();
  v_tipo text := nullif(trim(p->>'tipo'), '');
  v_num  bigint := case when trim(coalesce(p->>'numero', '')) ~ '^[0-9]{1,15}$' then trim(p->>'numero')::bigint end;
  v_hay  boolean := to_regclass('public.guias') is not null;
  v_r    jsonb;
begin
  if v_neg is null or not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  if not v_hay then return jsonb_build_object('guias', false, 'guia', null, 'lista', '[]'::jsonb); end if;
  if v_num is not null then
    execute $q$
      select to_jsonb(x) from (
        select g.id, g.tipo, g.numero, g.fecha, g.cli_nom, g.total, g.estado, g.pago, g.us_nom,
               coalesce(c.pagado, 0) pagado, greatest(g.total - coalesce(c.pagado, 0), 0) falta, coalesce(c.pagos, '[]'::jsonb) pagos
          from public.guias g
          left join lateral (select sum(monto) pagado, jsonb_agg(jsonb_build_object('t', t, 'monto', monto, 'medio', medio, 'us_nom', us_nom, 'caja', caja) order by t) pagos
                               from public.caja_movs m where m.negocio_id = g.negocio_id and m.guia_id = g.id and not m.anulado) c on true
         where g.negocio_id = $1 and g.tipo = $2 and g.numero = $3) x $q$
      into v_r using v_neg, coalesce(v_tipo, 'despacho'), v_num;
    return jsonb_build_object('guias', public.tiene_modulo('guias'), 'guia', v_r);
  end if;
  execute $q$
    select coalesce(jsonb_agg(to_jsonb(x) order by x.fecha desc, x.numero desc), '[]'::jsonb) from (
      select g.id, g.tipo, g.numero, g.fecha, g.cli_nom, g.total, g.pago, coalesce(c.pagado, 0) pagado, g.total - coalesce(c.pagado, 0) falta
        from public.guias g
        left join lateral (select sum(monto) pagado from public.caja_movs m where m.negocio_id = g.negocio_id and m.guia_id = g.id and not m.anulado) c on true
       where g.negocio_id = $1 and g.estado = 'activa' and g.total > coalesce(c.pagado, 0)
         and ((g.tipo = 'consignacion' and g.pago = 'pendiente') or (g.tipo = 'despacho' and g.fecha >= current_date - 14))
       order by g.fecha desc, g.numero desc limit 40) x $q$
    into v_r using v_neg;
  return jsonb_build_object('guias', public.tiene_modulo('guias'), 'lista', v_r);
end $$;

-- ---------------------------------------------------------------------
-- 8. Permisos de las funciones
-- ---------------------------------------------------------------------

revoke all on function public.siguiente_numero(text, text),
                       public.inv_movimiento(text, text, text, text, numeric, text, numeric, text, text, text),
                       public.pos_caja_datos(text, text, text), public.pos_caja_nom(text, text),
                       public.pos_caja_efectivo(text, text)
  from public, anon, authenticated;
revoke all on function public.pos_cobrar(jsonb), public.pos_anular(text, text, text, text, text),
                       public.pos_resumen(date, date), public.pos_caja(text), public.pos_cerrar(jsonb),
                       public.pos_caja_guardar(jsonb), public.pos_codigo_guardar(jsonb),
                       public.pos_caja_mov(jsonb), public.pos_caja_mov_anular(jsonb), public.pos_revisar(jsonb), public.pos_guia_buscar(jsonb) from public, anon;
grant execute on function public.pos_cobrar(jsonb), public.pos_anular(text, text, text, text, text),
                          public.pos_resumen(date, date), public.pos_caja(text), public.pos_cerrar(jsonb),
                          public.pos_caja_guardar(jsonb), public.pos_codigo_guardar(jsonb),
                          public.pos_caja_mov(jsonb), public.pos_caja_mov_anular(jsonb), public.pos_revisar(jsonb), public.pos_guia_buscar(jsonb) to authenticated;


-- ---------------------------------------------------------------------
-- Más vendidos (Caja 1.32, pedido del usuario): los productos con más ventas en los últimos p_dias (no cuenta
-- las anuladas). La Caja los muestra primero. Lo puede leer cualquier usuario del negocio (RLS de venta_items).
-- ---------------------------------------------------------------------
create or replace function public.pos_mas_vendidos(p_dias int default 30, p_n int default 40)
returns table (pid text, n bigint, cant numeric)
language sql stable security invoker set search_path = public as $$
  select vi.pid, count(*) as n, sum(vi.cant * coalesce(vi.pack, 1)) as cant
    from public.venta_items vi join public.ventas v on v.id = vi.venta_id
   where vi.negocio_id = public.mi_negocio() and v.negocio_id = public.mi_negocio()
     and vi.pid is not null and v.estado = 'ok'
     and v.t >= now() - make_interval(days => greatest(1, least(coalesce(p_dias, 30), 365)))
   group by vi.pid
   order by count(*) desc, sum(vi.cant) desc, vi.pid
   limit greatest(1, least(coalesce(p_n, 40), 200))
$$;
revoke all on function public.pos_mas_vendidos(int, int) from public, anon;
grant execute on function public.pos_mas_vendidos(int, int) to authenticated;

-- ---------------------------------------------------------------------
-- Fiado (Caja 1.32, pedido del usuario): lo que un cliente queda debiendo y sus abonos.
-- Lista de clientes propia (no es la de Guías). Se escribe solo con funciones:
--   · pos_cobrar con medio 'fiado' y "fiado": {cliente, nom, tel, aut_pase} → cargo (id 'v:<venta>')
--   · pos_anular borra el cargo de esa venta
--   · fiado_abonar / fiado_abono_anular (un abono en efectivo entra a la caja como caja_movs motivo 'fiado')
--   · fiado_cliente_guardar (crear: cualquier usuario; cambiar, tope o quitar: administrador)
-- ---------------------------------------------------------------------
-- El nombre de un cliente del fiado como clave: sin mayúsculas, tildes, espacios ni signos ("Juan  Pérez." = "juanperez"). Caja 1.67.
create or replace function public.fiado_nom_clave(t text) returns text
language sql immutable set search_path = public as $$
  select lower(regexp_replace(translate(coalesce(t, ''), 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun'), '[^A-Za-z0-9]', '', 'g'))
$$;

create table if not exists public.fiado_clientes (
  negocio_id text not null default public.mi_negocio() references public.negocios(id),
  id         text not null,
  nom        text not null,
  tel        text not null default '',
  nota       text not null default '',
  tope       numeric(14, 0) not null default 0 check (tope >= 0),   -- 0 = sin tope
  del        boolean not null default false,
  u          bigint not null default 0,
  primary key (negocio_id, id)
);
create table if not exists public.fiado_movs (
  id          text primary key,                   -- 'v:<id venta>' (cargo) o UUID del abono: reintentar no duplica
  negocio_id  text not null references public.negocios(id),
  cliente     text not null,
  tipo        text not null check (tipo in ('cargo', 'abono')),
  monto       numeric(14, 0) not null check (monto > 0),
  medio       text,                               -- abono: efectivo, debito, …
  venta_id    text,
  venta_num   bigint,
  caja        text,
  caja_mov    text,                               -- abono en efectivo: su ingreso en caja_movs
  us          text,
  us_nom      text,
  aut         text,                               -- cargo: administrador que autorizó
  aut_nom     text,
  nota        text,
  t           timestamptz not null default now(),
  anulado     boolean not null default false,
  anul_t      timestamptz,
  anul_us_nom text,
  srv         bigint not null default 0,
  foreign key (negocio_id, cliente) references public.fiado_clientes (negocio_id, id)
);
create index if not exists fiado_movs_cliente on public.fiado_movs (negocio_id, cliente, t);
create index if not exists fiado_movs_venta   on public.fiado_movs (venta_id) where venta_id is not null;
alter table public.fiado_clientes enable row level security;
alter table public.fiado_movs     enable row level security;
drop policy if exists fiado_cli_ver on public.fiado_clientes;
create policy fiado_cli_ver on public.fiado_clientes for select to authenticated using (negocio_id = public.mi_negocio());
drop policy if exists fiado_mov_ver on public.fiado_movs;
create policy fiado_mov_ver on public.fiado_movs for select to authenticated using (negocio_id = public.mi_negocio());
revoke all on public.fiado_clientes, public.fiado_movs from anon, authenticated;
grant select on public.fiado_clientes, public.fiado_movs to authenticated;

-- Lo que debe un cliente (cargos − abonos, sin los anulados). Uso interno.
create or replace function public.fiado_saldo(p_neg text, p_cli text) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(case tipo when 'cargo' then monto else -monto end), 0)
    from public.fiado_movs where negocio_id = p_neg and cliente = p_cli and not anulado
$$;

-- Clientes con su saldo (los quitados solo si aún deben algo).
create or replace function public.fiado_saldos() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x.saldo desc, x.nom), '[]'::jsonb) from (
    select c.id, c.nom, c.tel, c.nota, c.tope, c.del,
           coalesce(sum(case m.tipo when 'cargo' then m.monto else -m.monto end) filter (where not m.anulado), 0) as saldo,
           max(m.t) filter (where not m.anulado) as ult,
           max(m.t) filter (where not m.anulado and m.tipo = 'abono') as ult_abono
      from public.fiado_clientes c
      left join public.fiado_movs m on m.negocio_id = c.negocio_id and m.cliente = c.id
     where c.negocio_id = public.mi_negocio()
     group by c.negocio_id, c.id
  ) x where not x.del or x.saldo <> 0
$$;

--   select fiado_cliente_guardar('{"us":"u1","pase":"…","id":"<uuid>","nom":"Juan","tel":"","nota":"","tope":50000}');
--   select fiado_cliente_guardar('{"us":"u1","pase":"…","id":"<uuid>","del":true}');
create or replace function public.fiado_cliente_guardar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg  text := public.mi_negocio();
  v_id   text := left(coalesce(nullif(trim(p->>'id'), ''), gen_random_uuid()::text), 40);
  v_nom  text := left(nullif(trim(p->>'nom'), ''), 80);
  v_del  boolean := coalesce((p->>'del')::boolean, false);
  v_tope numeric := round(coalesce(nullif(p->>'tope', '')::numeric, 0));
  v_u    public.usuarios;
  v_c    public.fiado_clientes;
  v_s    numeric;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  v_u := public.pase_exigir(p->>'us', p->>'pase', false);
  select * into v_c from public.fiado_clientes where negocio_id = v_neg and id = v_id for update;
  if (v_c.id is not null or v_del or v_tope > 0) and v_u.rol <> 'admin' then
    raise exception 'Solo un administrador puede cambiar o quitar un cliente del fiado, o ponerle tope.' using errcode = '42501';
  end if;
  if v_del then
    if v_c.id is null then
      raise exception 'Ese cliente no existe.' using errcode = '22023';
    end if;
    v_s := public.fiado_saldo(v_neg, v_id);
    if v_s <> 0 then
      raise exception 'No se puede quitar: % tiene un saldo de %.', v_c.nom, public.pesos(v_s) using errcode = '22023';
    end if;
    update public.fiado_clientes set del = true, u = greatest(u + 1, public.ahora_ms()) where negocio_id = v_neg and id = v_id
    returning * into v_c;
    return to_jsonb(v_c) || jsonb_build_object('saldo', 0);
  end if;
  if v_nom is null then
    raise exception 'Escribe el nombre del cliente.' using errcode = '22023';
  end if;
  if v_tope < 0 or v_tope > 100000000 then
    raise exception 'Tope no válido.' using errcode = '22023';
  end if;
  -- Caja 1.67 (pedido del usuario, 2026-12-29: "que no ingresen 2 clientes con el mismo nombre"): se comparan sin mayúsculas, tildes, espacios ni signos
  select * into v_c from public.fiado_clientes where negocio_id = v_neg and id <> v_id and not del
     and public.fiado_nom_clave(nom) = public.fiado_nom_clave(v_nom) limit 1;
  if v_c.id is not null then
    raise exception 'Ya hay un cliente del fiado llamado %. Si es otra persona, agrégale el apellido o un apodo.', v_c.nom using errcode = '23505';
  end if;
  insert into public.fiado_clientes (negocio_id, id, nom, tel, nota, tope, del, u)
  values (v_neg, v_id, v_nom, left(coalesce(trim(p->>'tel'), ''), 30), left(coalesce(trim(p->>'nota'), ''), 200), v_tope, false, public.ahora_ms())
  on conflict (negocio_id, id) do update
     set nom = excluded.nom, tel = excluded.tel, nota = excluded.nota, tope = excluded.tope, del = false,
         u = greatest(fiado_clientes.u + 1, excluded.u)
  returning * into v_c;
  return to_jsonb(v_c) || jsonb_build_object('saldo', public.fiado_saldo(v_neg, v_id));
end $$;

-- Abono de un cliente (cualquier usuario). En efectivo entra a la caja del equipo (ingreso motivo 'fiado').
--   select fiado_abonar('{"id":"<uuid>","cliente":"…","monto":5000,"medio":"efectivo","caja":"principal","us":"u1","us_nom":"Ana","pase":"…"}');
create or replace function public.fiado_abonar(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg   text := public.mi_negocio();
  v_id    text := nullif(trim(p->>'id'), '');
  v_cli   text := nullif(trim(p->>'cliente'), '');
  v_monto numeric := round(nullif(p->>'monto', '')::numeric);
  v_medio text := coalesce(nullif(p->>'medio', ''), 'efectivo');
  v_caja  text := left(coalesce(nullif(trim(p->>'caja'), ''), 'principal'), 40);
  v_nota  text := left(nullif(trim(p->>'nota'), ''), 200);
  v_u     public.usuarios;
  v_c     public.fiado_clientes;
  v_m     public.fiado_movs;
  v_s     numeric;
  v_cm    text;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  if v_id is null then
    raise exception 'Falta el id del abono.' using errcode = '22023';
  end if;
  select * into v_m from public.fiado_movs where id = v_id;
  if found then    -- reintento
    if v_m.negocio_id <> v_neg then
      raise exception 'Ese id de abono ya existe.' using errcode = '22023';
    end if;
    return to_jsonb(v_m) || jsonb_build_object('repetido', true, 'saldo', public.fiado_saldo(v_neg, v_m.cliente));
  end if;
  v_u := public.pase_exigir(p->>'us', p->>'pase', false);
  select * into v_c from public.fiado_clientes where negocio_id = v_neg and id = v_cli;
  if v_c.id is null then
    raise exception 'Ese cliente del fiado no existe.' using errcode = '22023';
  end if;
  if v_medio not in ('efectivo', 'debito', 'credito', 'transferencia', 'otro') then
    raise exception 'Medio de pago no válido: %', v_medio using errcode = '22023';
  end if;
  if v_monto is null or v_monto <= 0 then
    raise exception 'Indica un monto mayor que cero.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('fiado:' || v_neg || ':' || v_cli));
  v_s := public.fiado_saldo(v_neg, v_cli);
  if v_s <= 0 then
    raise exception '% no tiene deuda.', v_c.nom using errcode = '22023';
  end if;
  if v_monto > v_s then
    raise exception '% debe %: el abono no puede ser mayor.', v_c.nom, public.pesos(v_s) using errcode = '22023';
  end if;
  if v_medio = 'efectivo' then
    v_cm := 'f:' || v_id;
    insert into public.caja_movs (id, negocio_id, caja, tipo, motivo, monto, nota, us, us_nom, t, srv)
    values (v_cm, v_neg, v_caja, 'ingreso', 'fiado', v_monto, left('Abono de ' || v_c.nom || coalesce(' · ' || v_nota, ''), 200),
            v_u.id, v_u.nom, now(), public.ahora_ms());
  end if;
  insert into public.fiado_movs (id, negocio_id, cliente, tipo, monto, medio, caja, caja_mov, us, us_nom, nota, t, srv)
  values (v_id, v_neg, v_cli, 'abono', v_monto, v_medio, v_caja, v_cm, v_u.id, v_u.nom, v_nota, now(), public.ahora_ms())
  returning * into v_m;
  return to_jsonb(v_m) || jsonb_build_object('repetido', false, 'saldo', v_s - v_monto);
end $$;

-- Anular un abono mal ingresado (administrador). Si fue en efectivo, solo mientras el turno de esa caja siga abierto.
create or replace function public.fiado_abono_anular(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := public.mi_negocio();
  v_u   public.usuarios;
  v_m   public.fiado_movs;
  v_cm  public.caja_movs;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  v_u := public.pase_exigir(p->>'us', p->>'pase', true);
  select * into v_m from public.fiado_movs where negocio_id = v_neg and id = p->>'id' for update;
  if v_m.id is null or v_m.tipo <> 'abono' then
    raise exception 'Ese abono no existe.' using errcode = '22023';
  end if;
  if v_m.medio = 'devolucion' then
    raise exception 'Ese abono es una devolución de productos: no se puede anular.' using errcode = '22023';
  end if;
  if v_m.anulado then
    return to_jsonb(v_m) || jsonb_build_object('saldo', public.fiado_saldo(v_neg, v_m.cliente));
  end if;
  if v_m.caja_mov is not null then
    select * into v_cm from public.caja_movs where id = v_m.caja_mov for update;
    if v_cm.cierre_id is not null then
      raise exception 'Ese abono ya está en un cierre de caja: no se puede anular.' using errcode = '22023';
    end if;
    if not v_cm.anulado then
      perform pg_advisory_xact_lock(hashtext('pos_cierre:' || v_neg || ':' || v_cm.caja));
      if public.pos_caja_efectivo(v_neg, v_cm.caja) - v_cm.monto < 0 then
        raise exception 'No se puede anular: sin ese abono la caja quedaría con menos de $0.' using errcode = '22023';
      end if;
      update public.caja_movs set anulado = true, anul_t = now(), anul_us_nom = v_u.nom, srv = public.ahora_ms() where id = v_cm.id;
    end if;
  end if;
  update public.fiado_movs set anulado = true, anul_t = now(), anul_us_nom = v_u.nom, srv = public.ahora_ms()
   where id = v_m.id returning * into v_m;
  return to_jsonb(v_m) || jsonb_build_object('saldo', public.fiado_saldo(v_neg, v_m.cliente));
end $$;

revoke all on function public.fiado_saldo(text, text) from public, anon, authenticated;
revoke all on function public.fiado_saldos(), public.fiado_cliente_guardar(jsonb), public.fiado_abonar(jsonb),
                       public.fiado_abono_anular(jsonb) from public, anon;
grant execute on function public.fiado_saldos(), public.fiado_cliente_guardar(jsonb), public.fiado_abonar(jsonb),
                          public.fiado_abono_anular(jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- DEVOLUCIONES PARCIALES (ver la tabla pos_devoluciones)
--   select pos_devolver('{"id":"<uuid>","venta_id":"…","us":"u2","pase":"…","aut_pase":"<pase del admin>",
--                         "mot":"Vencido","caja":"principal","items":[{"n":1,"cant":1}]}');
--   Cada línea devuelve su parte de lo que de verdad se pagó (con el descuento y las promociones repartidos
--   en proporción); la última devolución que completa la venta devuelve justo lo que faltaba.
-- ---------------------------------------------------------------------
create or replace function public.pos_devolver(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg   text := public.mi_negocio();
  v_id    text := nullif(trim(p->>'id'), '');
  v_mot   text := left(nullif(trim(p->>'mot'), ''), 200);
  v_caja  text := left(coalesce(nullif(trim(p->>'caja'), ''), 'principal'), 40);
  v_yo    public.usuarios;
  v_pu    public.usuarios;
  v_aut   text; v_aut_nom text;
  v_v     public.ventas;
  v_it    public.venta_items;
  v_r     public.pos_devoluciones;
  x       jsonb;
  v_q     numeric;
  v_bruto numeric;
  v_m     numeric;
  v_monto numeric := 0;
  v_exe   numeric := 0;
  v_items jsonb := '[]'::jsonb;
  v_vistos int[] := '{}';
  v_fi    numeric := 0;
  v_efe   numeric;
  v_hay   numeric;
  v_saldo numeric;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  if v_id is null then
    raise exception 'Falta el id de la devolución.' using errcode = '22023';
  end if;
  -- Reintento (se cortó internet): devuelve la misma devolución
  select * into v_r from public.pos_devoluciones where id = v_id;
  if found then
    if v_r.negocio_id <> v_neg then
      raise exception 'Ese id de devolución ya existe.' using errcode = '22023';
    end if;
    return to_jsonb(v_r) || '{"repetida": true}'::jsonb;
  end if;
  v_yo := public.pase_exigir(p->>'us', p->>'pase', false);
  -- Autoriza un administrador: él mismo, o con su pase (o, en modo transición, su id)
  if v_yo.rol = 'admin' then
    v_aut := v_yo.id; v_aut_nom := v_yo.nom;
  elsif nullif(p->>'aut_pase', '') is not null then
    v_pu := public.pase_usuario(p->>'aut_pase');
    if v_pu.id is not null and v_pu.rol = 'admin' then v_aut := v_pu.id; v_aut_nom := v_pu.nom; end if;
  elsif not coalesce((select estricto from public.seguridad_ajustes where id = 1), false) then
    select id, nom into v_aut, v_aut_nom from public.usuarios
     where negocio_id = v_neg and rol = 'admin' and not coalesce(del, false) and id = nullif(p->>'aut', '');
  end if;
  if v_aut is null then
    raise exception 'Una devolución necesita la autorización de un administrador.' using errcode = '42501';
  end if;
  if v_mot is null then
    raise exception 'Indica el motivo de la devolución.' using errcode = '22023';
  end if;

  select * into v_v from public.ventas where id = p->>'venta_id' and negocio_id = v_neg for update;
  if not found then
    raise exception 'La venta no existe.' using errcode = '22023';
  end if;
  if v_v.estado <> 'ok' then
    raise exception 'La venta N° % está anulada: no se puede devolver.', v_v.numero using errcode = '22023';
  end if;
  if jsonb_typeof(p->'items') <> 'array' or jsonb_array_length(p->'items') = 0 then
    raise exception 'Elige qué productos se devuelven.' using errcode = '22023';
  end if;
  select coalesce(sum(subtotal), 0) into v_bruto from public.venta_items where venta_id = v_v.id;

  for x in select * from jsonb_array_elements(p->'items') loop
    select * into v_it from public.venta_items where venta_id = v_v.id and n = (x->>'n')::int for update;
    if not found then
      raise exception 'Esa línea no es de la venta N° %.', v_v.numero using errcode = '22023';
    end if;
    if v_it.n = any(v_vistos) then
      raise exception 'Una línea viene repetida.' using errcode = '22023';
    end if;
    v_vistos := v_vistos || v_it.n;
    v_q := nullif(x->>'cant', '')::numeric;
    if v_q is null or v_q <= 0 then
      raise exception 'Indica cuánto se devuelve de "%".', v_it.nom using errcode = '22023';
    end if;
    -- lo que se ve con 3 decimales (0,167 de 0,166667 kg) cuenta como todo lo que queda
    if v_q > v_it.cant - coalesce(v_it.devuelto, 0) and v_q - (v_it.cant - coalesce(v_it.devuelto, 0)) < 0.0005 then
      v_q := v_it.cant - coalesce(v_it.devuelto, 0);
    end if;
    if v_q > v_it.cant - coalesce(v_it.devuelto, 0) then
      raise exception 'De "%" quedan % por devolver.', v_it.nom, trim_scale(v_it.cant - coalesce(v_it.devuelto, 0)) using errcode = '22023';
    end if;
    -- su parte de lo pagado (total de la venta repartido según el subtotal de cada línea)
    v_m := case when v_bruto > 0 and v_it.cant > 0 then round(v_it.subtotal * v_v.total / v_bruto * v_q / v_it.cant) else 0 end;
    update public.venta_items set devuelto = coalesce(devuelto, 0) + v_q where venta_id = v_v.id and n = v_it.n;
    v_monto := v_monto + v_m;
    if v_it.exento then v_exe := v_exe + v_m; end if;
    v_items := v_items || jsonb_build_object('n', v_it.n, 'pid', v_it.pid, 'nom', v_it.nom, 'cant', trim_scale(v_q), 'monto', v_m);
    -- el stock vuelve (solo si la venta lo descontó)
    if v_v.inv and v_it.pid is not null then
      update public.productos
         set stock = coalesce(stock, 0) + trim_scale(v_q * coalesce(v_it.pack, 1)),
             u     = greatest(coalesce(u, 0) + 1, public.ahora_ms())
       where id = v_it.pid and negocio_id = v_neg;
      if found then
        perform public.inv_movimiento(v_neg, v_it.pid, v_it.nom, v_it.cod, round(v_it.pre / coalesce(v_it.pack, 1)), 'entrada',
                                      v_q * coalesce(v_it.pack, 1), 'devolución', 'Devolución venta N° ' || v_v.numero || ': ' || v_mot,
                                      v_yo.id);
      end if;
    end if;
  end loop;
  -- ¿Ya se devolvió todo? Entonces devuelve justo lo que faltaba (sin diferencias por redondeo)
  if not exists (select 1 from public.venta_items where venta_id = v_v.id and cant > coalesce(devuelto, 0)) then
    v_monto := v_v.total - coalesce(v_v.devuelto, 0);
  end if;
  v_monto := least(v_monto, v_v.total - coalesce(v_v.devuelto, 0));
  v_exe := least(v_exe, v_monto);
  if v_monto <= 0 then
    raise exception 'Esos productos no tienen nada que devolver (se pagaron $0).' using errcode = '22023';
  end if;

  -- Fiado: primero se descuenta de lo que debe el cliente
  if v_v.fiado is not null then
    v_saldo := public.fiado_saldo(v_neg, v_v.fiado);
    v_fi := greatest(0, least(v_monto, coalesce(v_saldo, 0)));
  end if;
  v_efe := v_monto - v_fi;
  if v_efe > 0 then
    perform pg_advisory_xact_lock(hashtext('pos_cierre:' || v_neg || ':' || v_caja));
    v_hay := public.pos_caja_efectivo(v_neg, v_caja);
    if v_efe > v_hay then
      raise exception 'No hay suficiente efectivo en la caja: hay % y hay que devolver %. Si hay más plata, registra primero un ingreso de efectivo.',
        public.pesos(v_hay), public.pesos(v_efe) using errcode = '22023';
    end if;
  end if;

  update public.ventas set devuelto = coalesce(devuelto, 0) + v_monto, srv = public.ahora_ms() where id = v_v.id;
  insert into public.pos_devoluciones (id, negocio_id, numero, venta_id, venta_num, caja, monto, efectivo, fiado, exento, items,
                                       mot, us, us_nom, aut, aut_nom, srv)
  values (v_id, v_neg, public.siguiente_numero(v_neg, 'devolucion'), v_v.id, v_v.numero, v_caja, v_monto, v_efe, v_fi, v_exe, v_items,
          v_mot, v_yo.id, v_yo.nom, v_aut, v_aut_nom, public.ahora_ms())
  returning * into v_r;
  if v_fi > 0 then
    insert into public.fiado_movs (id, negocio_id, cliente, tipo, monto, medio, venta_num, caja, us, us_nom, aut, aut_nom, nota, srv)
    values ('d:' || v_id, v_neg, v_v.fiado, 'abono', v_fi, 'devolucion', v_v.numero, v_caja, v_yo.id, v_yo.nom, v_aut, v_aut_nom,
            'Devolución N° ' || v_r.numero || ' de la venta N° ' || v_v.numero, public.ahora_ms());
  end if;
  return to_jsonb(v_r) || jsonb_build_object('venta_devuelto', v_v.devuelto + v_monto, 'venta_total', v_v.total,
                                             'saldo', case when v_v.fiado is not null then public.fiado_saldo(v_neg, v_v.fiado) end);
end $$;
revoke all on function public.pos_devolver(jsonb) from public, anon;
grant execute on function public.pos_devolver(jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- Caja chica (Caja 1.64, pedido del usuario, 2026-12-28: "hay veces que se pagará con efectivo de caja chica o con transferencias").
-- Un fondo de efectivo del negocio, aparte de las cajas: un administrador la carga (de afuera o sacando de una caja) y la cuadra
-- contando (ajuste); los pagos a proveedores con medio 'chica' (caja_movs) la descuentan. Saldo = cargas + ajustes − pagos.
-- Se escribe solo con caja_chica_mov y caja_chica_anular; se lee con caja_chica_datos (cualquier usuario del negocio con la Caja).
-- ---------------------------------------------------------------------
create table if not exists public.caja_chica (
  id          text primary key,                   -- UUID creado en el equipo: reintentar no duplica
  negocio_id  text not null references public.negocios(id),
  tipo        text not null check (tipo in ('carga', 'ajuste')),
  monto       numeric(14, 0) not null check (monto <> 0 and (tipo = 'ajuste' or monto > 0)),   -- ajuste: + sobraba, − faltaba
  caja        text,                                -- carga sacada del efectivo de esa caja
  caja_mov    text,                                -- su egreso en caja_movs (motivo 'chica')
  nota        text,
  us          text,
  us_nom      text,
  t           timestamptz not null default now(),
  anulado     boolean not null default false,
  anul_t      timestamptz,
  anul_us_nom text,
  srv         bigint not null default 0
);
create index if not exists caja_chica_neg on public.caja_chica (negocio_id, t desc);
create index if not exists caja_movs_chica on public.caja_movs (negocio_id, t desc) where medio = 'chica';
alter table public.caja_chica enable row level security;
drop policy if exists caja_chica_ver on public.caja_chica;
create policy caja_chica_ver on public.caja_chica for select to authenticated using (negocio_id = public.mi_negocio());
revoke all on public.caja_chica from anon, authenticated;
grant select on public.caja_chica to authenticated;

create or replace function public.caja_chica_saldo(p_neg text) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select sum(monto) from public.caja_chica where negocio_id = p_neg and not anulado), 0)
       - coalesce((select sum(monto) from public.caja_movs where negocio_id = p_neg and medio = 'chica' and not anulado), 0)
$$;

-- Saldo y últimos movimientos (cargas, ajustes y pagos)
create or replace function public.caja_chica_datos() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_neg text := public.mi_negocio();
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  return jsonb_build_object('saldo', public.caja_chica_saldo(v_neg), 'movs', coalesce((
    select jsonb_agg(x order by t desc) from (
      (select jsonb_build_object('id', id, 'tipo', tipo, 'monto', monto, 'caja', caja, 'nota', nota, 'us_nom', us_nom, 't', t, 'anulado', anulado) x, t
         from public.caja_chica where negocio_id = v_neg order by t desc limit 60)
      union all
      (select jsonb_build_object('id', id, 'tipo', 'pago', 'monto', monto, 'caja', caja, 'proveedor', proveedor, 'nota', nota, 'us_nom', us_nom, 't', t,
                                 'anulado', anulado, 'cierre', cierre_id is not null) x, t
         from public.caja_movs where negocio_id = v_neg and medio = 'chica' order by t desc limit 60)
      order by t desc limit 60) z), '[]'::jsonb));
end $$;

-- Cargar o cuadrar la caja chica (solo administrador).
--   carga:  {"id","tipo":"carga","monto":100000,"de_caja":"principal"?,"nota","us","pase","sin_red"?}  (de_caja = se saca del efectivo de esa caja)
--   ajuste: {"id","tipo":"ajuste","contado":85000,"nota","us","pase"}  (guarda la diferencia con el saldo)
create or replace function public.caja_chica_mov(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg   text := public.mi_negocio();
  v_id    text := nullif(trim(p->>'id'), '');
  v_tipo  text := p->>'tipo';
  v_caja  text := left(nullif(trim(p->>'de_caja'), ''), 40);
  v_monto numeric;
  v_hay   numeric;
  v_yo    record;
  v_r     public.caja_chica;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  if v_id is null then
    raise exception 'Falta el id del movimiento.' using errcode = '22023';
  end if;
  select * into v_r from public.caja_chica where id = v_id;
  if found then
    if v_r.negocio_id <> v_neg then
      raise exception 'Ese id de movimiento ya existe.' using errcode = '22023';
    end if;
    return to_jsonb(v_r) || jsonb_build_object('repetido', true, 'saldo', public.caja_chica_saldo(v_neg));
  end if;
  perform public.pase_exigir(p->>'us', p->>'pase', true);
  select id, nom into v_yo from public.usuarios where negocio_id = v_neg and id = p->>'us';
  perform pg_advisory_xact_lock(hashtext('caja_chica:' || v_neg));
  if v_tipo = 'carga' then
    v_monto := round(nullif(p->>'monto', '')::numeric);
    if v_monto is null or v_monto <= 0 then
      raise exception 'Indica un monto mayor que cero.' using errcode = '22023';
    end if;
    if v_monto > 100000000 then
      raise exception 'El monto es demasiado alto.' using errcode = '22023';
    end if;
  elsif v_tipo = 'ajuste' then
    if nullif(p->>'contado', '') is null or (p->>'contado')::numeric < 0 then
      raise exception 'Indica cuánto hay en la caja chica.' using errcode = '22023';
    end if;
    v_monto := round((p->>'contado')::numeric) - public.caja_chica_saldo(v_neg);
    v_caja := null;
    if v_monto = 0 then
      return jsonb_build_object('cuadra', true, 'saldo', public.caja_chica_saldo(v_neg));
    end if;
  else
    raise exception 'Tipo de movimiento no válido.' using errcode = '22023';
  end if;
  if v_caja is not null then   -- sale del efectivo de una caja: su egreso (no puede sacar más de lo que hay)
    perform pg_advisory_xact_lock(hashtext('pos_cierre:' || v_neg || ':' || v_caja));
    v_hay := public.pos_caja_efectivo(v_neg, v_caja);
    if v_monto > v_hay and not coalesce((p->>'sin_red')::boolean, false) then
      raise exception 'No hay suficiente efectivo en la caja: hay % y quieres sacar %.', public.pesos(v_hay), public.pesos(v_monto) using errcode = '22023';
    end if;
    insert into public.caja_movs (id, negocio_id, caja, tipo, motivo, medio, monto, nota, us, us_nom, aut, aut_nom, t, srv)
    values ('cc:' || v_id, v_neg, v_caja, 'egreso', 'chica', 'caja', v_monto, left(nullif(trim(p->>'nota'), ''), 200), v_yo.id, v_yo.nom, v_yo.id, v_yo.nom, now(), public.ahora_ms());
  end if;
  insert into public.caja_chica (id, negocio_id, tipo, monto, caja, caja_mov, nota, us, us_nom, t, srv)
  values (v_id, v_neg, v_tipo, v_monto, v_caja, case when v_caja is not null then 'cc:' || v_id end, left(nullif(trim(p->>'nota'), ''), 200),
          v_yo.id, v_yo.nom, now(), public.ahora_ms())
  returning * into v_r;
  return to_jsonb(v_r) || jsonb_build_object('repetido', false, 'saldo', public.caja_chica_saldo(v_neg));
end $$;

-- Anular una carga o un ajuste mal ingresado (solo administrador). Los pagos se anulan como cualquier egreso (pos_caja_mov_anular).
create or replace function public.caja_chica_anular(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_neg text := public.mi_negocio();
  v_r   public.caja_chica;
  v_cm  public.caja_movs;
  v_nom text;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  perform public.pase_exigir(p->>'us', p->>'pase', true);
  perform pg_advisory_xact_lock(hashtext('caja_chica:' || v_neg));
  select * into v_r from public.caja_chica where negocio_id = v_neg and id = p->>'id' for update;
  if v_r.id is null then
    raise exception 'Ese movimiento no existe.' using errcode = '22023';
  end if;
  if v_r.anulado then
    return to_jsonb(v_r) || jsonb_build_object('saldo', public.caja_chica_saldo(v_neg));
  end if;
  if v_r.monto > 0 and public.caja_chica_saldo(v_neg) - v_r.monto < 0 then
    raise exception 'No se puede anular: sin esa carga la caja chica quedaría con menos de $0 (ya se pagó con ella).' using errcode = '22023';
  end if;
  if v_r.caja_mov is not null then
    select * into v_cm from public.caja_movs where id = v_r.caja_mov for update;
    if v_cm.cierre_id is not null then
      raise exception 'Esa carga salió de una caja que ya se cerró: no se puede anular. Registra un ajuste.' using errcode = '22023';
    end if;
  end if;
  select nom into v_nom from public.usuarios where negocio_id = v_neg and id = p->>'us';
  if v_cm.id is not null then
    update public.caja_movs set anulado = true, anul_t = now(), anul_us_nom = v_nom, srv = public.ahora_ms() where id = v_cm.id;
  end if;
  update public.caja_chica set anulado = true, anul_t = now(), anul_us_nom = v_nom, srv = public.ahora_ms() where id = v_r.id returning * into v_r;
  return to_jsonb(v_r) || jsonb_build_object('saldo', public.caja_chica_saldo(v_neg));
end $$;
revoke all on function public.caja_chica_saldo(text) from public, anon, authenticated;
revoke all on function public.caja_chica_datos(), public.caja_chica_mov(jsonb), public.caja_chica_anular(jsonb) from public, anon;
grant execute on function public.caja_chica_datos(), public.caja_chica_mov(jsonb), public.caja_chica_anular(jsonb) to authenticated;

commit;
