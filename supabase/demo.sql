-- =====================================================================
-- El Timonel · Cuenta de demostración (pedido del usuario, 2026-12-19)
--
-- Un negocio de muestra ("Almacén Demo") con productos, un mes de ventas con sus cierres de caja,
-- fiado, ingresos de mercadería y guías, para mostrar las apps a un cliente sin usar datos reales.
--
-- Cómo se usa:
--   1. En el panel (admin/) se crea el negocio con su cuenta y las 3 apps (como cualquier cliente).
--   2. En el panel, en ese negocio: "Usar como demostración" (pide escribir el nombre) → op_demo_marcar.
--      Desde ese momento el panel muestra "Reiniciar la demostración" (op_demo_reiniciar), que BORRA
--      todo lo del negocio y vuelve a cargar los datos de muestra con fechas de hoy hacia atrás.
--   Por SQL Editor: update negocios set demo = true where id = '…';  select demo_cargar('…');
--
-- Usuarios con PIN (no son secretos: es una demostración): Carolina (administradora) 1234,
-- Pedro (vendedor) 1111, Javiera (vendedora) 2222.
-- Se puede volver a ejecutar sin daño. Solo toca negocios marcados con demo = true.
-- =====================================================================
begin;

alter table public.negocios add column if not exists demo boolean not null default false;

-- Dígito verificador EAN-13 de 12 números
create or replace function public.demo_ean(p12 text) returns text
language sql immutable set search_path = public as $$
  select p12 || ((10 - (sum((substr(p12, i, 1))::int * case when i % 2 = 0 then 3 else 1 end) % 10)) % 10)::text
    from generate_series(1, 12) i
$$;
-- RUT con su dígito verificador (cuerpo sin puntos) → 12.345.678-5
create or replace function public.demo_rut(p_cuerpo int) returns text
language plpgsql immutable set search_path = public as $$
declare
  s int := 0; m int := 2; c text := p_cuerpo::text; i int; r int; dv text;
begin
  for i in reverse length(c)..1 loop
    s := s + substr(c, i, 1)::int * m; m := case when m = 7 then 2 else m + 1 end;
  end loop;
  r := 11 - s % 11;
  dv := case r when 11 then '0' when 10 then 'K' else r::text end;
  return to_char(p_cuerpo, 'FM99G999G999') || '-' || dv;
end $$;

-- Borra TODO lo de un negocio de demostración (no la cuenta, ni las licencias, ni el negocio)
create or replace function public.demo_vaciar(p_neg text) returns void
language plpgsql security definer set search_path = public as $$
declare
  tb text;
begin
  if not coalesce((select demo from public.negocios where id = p_neg), false) then
    raise exception 'Ese negocio no es de demostración.' using errcode = '42501';
  end if;
  -- orden: primero lo que depende de otras tablas
  foreach tb in array array['venta_items', 'fiado_movs', 'fiado_clientes', 'caja_movs', 'caja_chica', 'sii_documentos', 'sii_envios', 'ventas',
                            'pos_devoluciones', 'pos_cierres', 'pos_botones', 'pos_promos', 'prov_facturas', 'prov_cheques', 'proveedores', 'pos_cajas', 'producto_codigos', 'guia_items', 'guias', 'guia_precios_log',
                            'guia_precios', 'clientes', 'guia_config', 'auditoria', 'movimientos', 'productos', 'usuario_pases',
                            'usuario_intentos', 'usuarios', 'familias', 'correlativos'] loop
    if to_regclass('public.' || tb) is not null then
      execute format('delete from public.%I where negocio_id = $1', tb) using p_neg;
    end if;
  end loop;
end $$;

-- Carga los datos de muestra (borra antes lo que había). Devuelve un resumen.
create or replace function public.demo_cargar(p_neg text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_zona  text;
  v_hoy   date;
  v_ahora timestamptz := now();
  v_ms    bigint := public.ahora_ms();
  -- productos: cod (12 sin verificador, vacío = sin código) | nombre | familia | marca | unidad | precio | costo | stock | mínimo | exento | popularidad
  v_p     jsonb := '[
    ["780100000101","Bebida cola 1,5 L","Bebidas","","unidad",1990,1290,34,12,false,10],
    ["780100000102","Bebida naranja 1,5 L","Bebidas","","unidad",1890,1220,18,8,false,5],
    ["780100000103","Agua mineral sin gas 1,6 L","Bebidas","","unidad",1190,690,25,10,false,6],
    ["780100000104","Jugo de durazno 1 L","Bebidas","","unidad",1290,790,4,6,false,4],
    ["780100000105","Cerveza lata 470 cc","Bebidas","","unidad",1390,880,48,24,false,7],
    ["780100000106","Bebida energética 250 ml","Bebidas","","unidad",1490,950,12,6,false,3],
    ["780100000201","Leche entera 1 L","Lácteos","","unidad",1190,850,22,12,false,8],
    ["780100000202","Yogur frutilla 125 g","Lácteos","","unidad",390,240,30,12,false,5],
    ["780100000203","Queso laminado 250 g","Lácteos","","unidad",2990,2100,6,4,false,4],
    ["780100000204","Mantequilla 250 g","Lácteos","","unidad",2690,1850,2,4,false,3],
    ["780100000301","Arroz grado 1, 1 kg","Abarrotes","","unidad",1590,1050,20,8,false,4],
    ["780100000302","Fideos spaghetti 400 g","Abarrotes","","unidad",890,560,35,12,false,5],
    ["780100000303","Aceite maravilla 1 L","Abarrotes","","unidad",2490,1790,9,6,false,3],
    ["780100000304","Azúcar 1 kg","Abarrotes","","unidad",1290,890,15,6,false,3],
    ["780100000305","Harina 1 kg","Abarrotes","","unidad",1090,720,11,5,false,2],
    ["780100000306","Té 100 bolsitas","Abarrotes","","unidad",2290,1490,8,4,false,2],
    ["780100000307","Café instantáneo 170 g","Abarrotes","","unidad",4990,3500,5,3,false,2],
    ["780100000308","Atún lomitos 170 g","Abarrotes","","unidad",1690,1150,0,6,false,3],
    ["780100000401","Papas fritas 180 g","Snacks","","unidad",2190,1400,16,6,false,6],
    ["780100000402","Galletas de agua","Snacks","","unidad",790,480,24,10,false,5],
    ["780100000403","Galletas de chocolate","Snacks","","unidad",990,610,19,10,false,6],
    ["780100000404","Maní salado 200 g","Snacks","","unidad",1590,990,10,4,false,2],
    ["780100000405","Chocolate en barra 100 g","Snacks","","unidad",1290,800,14,6,false,4],
    ["780100000501","Detergente líquido 1 L","Aseo","","unidad",3490,2400,7,3,false,2],
    ["780100000502","Papel higiénico 4 rollos","Aseo","","unidad",2590,1800,12,6,false,3],
    ["780100000503","Lavaloza 750 ml","Aseo","","unidad",1790,1150,9,4,false,2],
    ["780100000504","Jabón de tocador","Aseo","","unidad",690,400,20,6,false,2],
    ["780100000505","Cloro 1 L","Aseo","","unidad",990,600,13,5,false,2],
    ["","Pan marraqueta","Panadería","","kilo",2400,1500,0,0,false,12],
    ["","Pan hallulla","Panadería","","kilo",2400,1500,0,0,false,8],
    ["","Jamón de pierna","Fiambrería","","kilo",12990,9000,3,1,false,3],
    ["780100000601","Cigarrillos 20 unidades","Cigarrillos","","unidad",5600,4900,30,10,true,4]
  ]';
  v_us    text[] := array['demo-adm', 'demo-ped', 'demo-jav'];
  v_usn   text[] := array['Carolina', 'Pedro', 'Javiera'];
  v_pid   text[] := '{}';
  v_pop   int[]  := '{}';
  v_rueda int[]  := '{}';
  x       jsonb;
  i int; k int; d int; n int; j int;
  v_num   bigint := 0;
  v_cnum  bigint := 0;
  v_vid   text; v_cid text;
  v_t     timestamptz;
  v_dia0  timestamptz;
  v_ini   timestamptz;
  v_tot   numeric; v_exe numeric; v_sub numeric; v_cant numeric; v_pre numeric;
  v_medio text; v_rec numeric; v_red numeric; v_u int;
  v_items int;
  v_d     jsonb; v_esp numeric; v_dif numeric;
  v_fcli  text[] := array['demo-f1', 'demo-f2', 'demo-f3', 'demo-f4', 'demo-f5'];
  v_fnom  text[] := array['Señora Marta (vecina)', 'Don Luis', 'Paola Riquelme', 'Taller El Rayo', 'Juan Carlos'];
  v_ftel  text[] := array['56911112222', '56922223333', '', '56944445555', ''];
  v_ftope numeric[] := array[50000, 30000, 0, 80000, 20000];
  v_fi    int := 0;
  v_cli   text[] := '{}';
  v_g     text; v_gtot numeric; v_gnum_d bigint := 0; v_gnum_c bigint := 0; v_gtipo text;
  v_n_ventas int := 0;
  v_dv    record; v_di record; v_dm numeric;
begin
  select zona into v_zona from public.negocios where id = p_neg;
  if v_zona is null then
    raise exception 'No existe ese negocio.' using errcode = '22023';
  end if;
  perform public.demo_vaciar(p_neg);   -- revisa que sea de demostración
  perform setseed(0.42);
  v_hoy := (v_ahora at time zone v_zona)::date;

  -- ---------- negocio, usuarios, familias, productos ----------
  update public.negocios
     set nombre = 'Almacén Demo', rut = public.demo_rut(76543210), giro = 'Almacén y botillería',
         direccion = 'Av. Principal 1234', comuna = 'Santiago', telefono = '+56 2 2345 6789',
         pie = '¡Gracias por su compra! · Cuenta de demostración de El Timonel', logo = null,
         color = null, temp_msg = '¡Felices fiestas! Esta semana: 3 bebidas 1,5 L por $5.000', temp_desde = v_hoy - 3, temp_hasta = v_hoy + 10,   -- ejemplo (Caja 1.43)
         cierre_wsp = null,
         u = greatest(coalesce(u, 0) + 1, v_ms)
   where id = p_neg;
  for i in 1..3 loop
    insert into public.usuarios (negocio_id, id, nom, rol, h, u, del)
    values (p_neg, v_us[i], v_usn[i], case when i = 1 then 'admin' else 'empleado' end,
            public.pin_hash(v_us[i], (array['1234', '1111', '2222'])[i]), v_ms, false);
  end loop;
  insert into public.familias (negocio_id, nombre, u, del)
  select distinct p_neg, e->>2, v_ms, false from jsonb_array_elements(v_p) e;

  i := 0;
  for x in select * from jsonb_array_elements(v_p) loop
    i := i + 1;
    v_pid := v_pid || ('demo-' || left(md5(p_neg || ':' || i), 10));
    v_pop := v_pop || (x->>10)::int;
    insert into public.productos (negocio_id, id, cod, nom, fam, marca, uni, prov, pre, costo, stock, min, exento, u, del)
    values (p_neg, v_pid[i], case when x->>0 = '' then '' else public.demo_ean(x->>0) end, x->>1, x->>2, x->>3, x->>4,
            case x->>2 when 'Panadería' then 'Panadería San José' when 'Bebidas' then 'Distribuidora Norte' when 'Lácteos' then 'Lácteos del Sur'
                       when 'Cigarrillos' then 'Distribuidora Norte' else 'Mayorista Central' end,
            (x->>5)::numeric, (x->>6)::numeric, (x->>7)::numeric, (x->>8)::numeric, (x->>9)::boolean, v_ms, false);
    for k in 1..(x->>10)::int loop v_rueda := v_rueda || i; end loop;   -- más populares salen más
  end loop;

  -- Botones rápidos (pan con su producto, bolsa sin producto)
  insert into public.pos_botones (id, negocio_id, nom, pre, uni, pid, color, orden, del, u)
  values ('demo-b1-' || left(md5(p_neg), 8), p_neg, 'Marraqueta', 2400, 'kilo', v_pid[29], '#d97706', 0, false, v_ms),
         ('demo-b2-' || left(md5(p_neg), 8), p_neg, 'Hallulla', 2400, 'kilo', v_pid[30], '#b45309', 1, false, v_ms),
         ('demo-b3-' || left(md5(p_neg), 8), p_neg, 'Bolsa', 50, 'unidad', null, '#0891b2', 2, false, v_ms),
         ('demo-b4-' || left(md5(p_neg), 8), p_neg, 'Hielo', null, 'unidad', null, '#475569', 3, false, v_ms);

  -- Promociones de ejemplo (Caja 1.40): cada función nueva de las apps trae su ejemplo aquí
  if to_regclass('public.pos_promos') is not null then
    execute $q$
      insert into public.pos_promos (id, negocio_id, nom, tipo, n, m, precio, prods, activa, orden, del, u) values
        ('demo-pr1-' || left(md5($1), 8), $1, '3 bebidas 1,5 L por $5.000', 'n_por', 3, null, 5000,
         jsonb_build_array(jsonb_build_object('pid', $2[1]), jsonb_build_object('pid', $2[2])), true, 0, false, $3),
        ('demo-pr2-' || left(md5($1), 8), $1, 'Yogur: lleva 4, paga 3', 'lleva_paga', 4, 3, null,
         jsonb_build_array(jsonb_build_object('pid', $2[8])), true, 1, false, $3),
        ('demo-pr3-' || left(md5($1), 8), $1, 'Combo once: leche + 2 yogures', 'combo', null, null, 1690,
         jsonb_build_array(jsonb_build_object('pid', $2[7], 'cant', 1), jsonb_build_object('pid', $2[8], 'cant', 2)), true, 2, false, $3)
    $q$ using p_neg, v_pid, v_ms;
  end if;

  -- Proveedores de ejemplo (Caja 1.44 / Inventario): los mismos nombres de productos.prov; teléfonos de mentira (9 0000 000x)
  if to_regclass('public.proveedores') is not null then
    execute $q$
      insert into public.proveedores (id, negocio_id, nom, tel, dias, nota, del, u) values
        ('demo-pv1-' || left(md5($1), 8), $1, 'Distribuidora Norte', '56900000001', '{1,4}', 'Pedir antes de las 12', false, $2),
        ('demo-pv2-' || left(md5($1), 8), $1, 'Lácteos del Sur', '56900000002', '{2,5}', '', false, $2),
        ('demo-pv3-' || left(md5($1), 8), $1, 'Mayorista Central', '56900000003', '{3}', 'Despacho los jueves', false, $2),
        ('demo-pv4-' || left(md5($1), 8), $1, 'Panadería San José', '', '{0,1,2,3,4,5,6}', 'Pasa todas las mañanas', false, $2)
    $q$ using p_neg, v_ms;
  end if;

  -- Pagos a proveedores (Caja 1.62, pagos.sql): topes del turno, facturas por pagar y cheques a fecha
  if to_regclass('public.prov_facturas') is not null then
    execute $q$
      update public.proveedores set tope = case nom when 'Distribuidora Norte' then 150000 when 'Lácteos del Sur' then 60000
                                                    when 'Panadería San José' then 25000 else 0 end,
             entrega = case nom when 'Distribuidora Norte' then '{2,5}'::int[] when 'Lácteos del Sur' then '{3,6}'::int[] when 'Mayorista Central' then '{4}'::int[] else '{}'::int[] end, u = $2 + 1
       where negocio_id = $1;
      insert into public.prov_facturas (id, negocio_id, prov_id, prov_nom, numero, monto, emision, vence, estado, pago_fecha, pago_medio, cheque_id, nota, us, u, del) values
        ('demo-pf1-' || left(md5($1), 8), $1, 'demo-pv1-' || left(md5($1), 8), 'Distribuidora Norte', '45120', 318500, current_date - 32, current_date - 2, 'pendiente', null, null, null, '', 'Carolina', $2, false),
        ('demo-pf2-' || left(md5($1), 8), $1, 'demo-pv2-' || left(md5($1), 8), 'Lácteos del Sur', '8841', 126900, current_date - 10, current_date + 4, 'pendiente', null, null, null, '', 'Carolina', $2, false),
        ('demo-pf3-' || left(md5($1), 8), $1, 'demo-pv3-' || left(md5($1), 8), 'Mayorista Central', '2203', 542300, current_date - 5, current_date + 25, 'pendiente', null, null, null, 'Pedido de fin de año', 'Carolina', $2, false),
        ('demo-pf4-' || left(md5($1), 8), $1, 'demo-pv3-' || left(md5($1), 8), 'Mayorista Central', '2150', 410000, current_date - 40, current_date - 10, 'pagada', current_date - 12, 'cheque', 'demo-pc1-' || left(md5($1), 8), '', 'Carolina', $2, false),
        ('demo-pf5-' || left(md5($1), 8), $1, 'demo-pv2-' || left(md5($1), 8), 'Lácteos del Sur', '8790', 98400, current_date - 25, current_date - 11, 'pagada', current_date - 11, 'transferencia', null, '', 'Carolina', $2, false);
      insert into public.prov_cheques (id, negocio_id, prov_id, prov_nom, numero, banco, monto, emision, cobro, estado, cobrado_t, nota, us, u, del) values
        ('demo-pc1-' || left(md5($1), 8), $1, 'demo-pv3-' || left(md5($1), 8), 'Mayorista Central', '0004512', 'Banco de ejemplo', 410000, current_date - 12, current_date + 2, 'pendiente', null, 'Factura 2150', 'Carolina', $2, false),
        ('demo-pc2-' || left(md5($1), 8), $1, 'demo-pv1-' || left(md5($1), 8), 'Distribuidora Norte', '0004513', 'Banco de ejemplo', 200000, current_date - 3, current_date + 18, 'pendiente', null, '', 'Carolina', $2, false),
        ('demo-pc3-' || left(md5($1), 8), $1, 'demo-pv1-' || left(md5($1), 8), 'Distribuidora Norte', '0004498', 'Banco de ejemplo', 185000, current_date - 30, current_date - 15, 'cobrado', current_date - 15, '', 'Carolina', $2, false)
    $q$ using p_neg, v_ms;
  end if;

  -- Clientes del fiado
  for i in 1..5 loop
    insert into public.fiado_clientes (negocio_id, id, nom, tel, nota, tope, del, u)
    values (p_neg, v_fcli[i], v_fnom[i], v_ftel[i], case when i = 4 then 'Paga a fin de mes' else '' end, v_ftope[i], false, v_ms);
  end loop;

  -- ---------- ventas de los últimos 30 días, con un cierre por día ----------
  for d in reverse 29..0 loop
    v_dia0 := ((v_hoy - d)::timestamp + time '08:30') at time zone v_zona;
    n := 14 + floor(random() * 14)::int + case when extract(dow from v_hoy - d) in (5, 6) then 8 else 0 end;
    if d = 0 then   -- hoy: solo hasta ahora (y al menos unas pocas ventas para que el turno no esté vacío)
      v_ini := greatest(least(v_dia0, v_ahora - interval '40 minutes'), v_dia0 - interval '10 hours 20 minutes');
      n := greatest(4, least(n, floor(extract(epoch from (v_ahora - v_ini)) / 1800)::int));
    end if;
    for j in 1..n loop
      if d = 0 then
        v_t := v_ini + (j - 1) * ((v_ahora - interval '3 minutes' - v_ini) / n);
      else
        v_t := v_dia0 + ((j - 1) * (interval '13 hours' / n)) + (random() * interval '20 minutes');
      end if;
      v_num := v_num + 1; v_vid := gen_random_uuid()::text;
      v_u := case when extract(hour from v_t at time zone v_zona) < 15 then 2 else 3 end;
      if random() < 0.15 then v_u := 1; end if;
      v_medio := (array['efectivo','efectivo','efectivo','efectivo','efectivo','debito','debito','debito','credito','transferencia'])[1 + floor(random() * 10)::int];
      v_fi := 0;
      if random() < 0.035 then v_medio := 'fiado'; v_fi := 1 + floor(random() * 5)::int; end if;
      v_tot := 0; v_exe := 0;
      v_items := 1 + floor(power(random(), 1.6) * 4)::int;
      insert into public.ventas (id, negocio_id, numero, t, total, medio, us, us_nom, inv, estado, caja, srv)
      values (v_vid, p_neg, v_num, v_t, 0, case when v_medio = 'fiado' then 'efectivo' else v_medio end, v_us[v_u], v_usn[v_u], true, 'ok', 'principal', v_ms);
      for k in 1..v_items loop
        i := v_rueda[1 + floor(random() * array_length(v_rueda, 1))::int];
        x := v_p->(i - 1);
        v_pre := (x->>5)::numeric;
        v_cant := case when x->>4 = 'kilo' then round((0.25 + random() * 0.9)::numeric * 20) / 20
                       when random() < 0.2 then 2 else 1 end;
        v_sub := round(v_pre * v_cant);
        insert into public.venta_items (venta_id, n, negocio_id, pid, cod, nom, pre, cant, subtotal, exento, pack)
        values (v_vid, k, p_neg, v_pid[i], case when x->>0 = '' then '' else public.demo_ean(x->>0) end, x->>1, v_pre, v_cant, v_sub, (x->>9)::boolean, 1);
        begin
          v_tot := v_tot + v_sub;
          if (x->>9)::boolean then v_exe := v_exe + v_sub; end if;
          insert into public.movimientos (id, t, pid, nom, cod, pre, tipo, cant, mot, nota, us, negocio_id)
          values (gen_random_uuid()::text, (extract(epoch from v_t) * 1000)::bigint, v_pid[i], x->>1,
                  case when x->>0 = '' then '' else public.demo_ean(x->>0) end, v_pre, 'salida', v_cant, 'venta', 'Venta N° ' || v_num, v_us[v_u], p_neg);
        end;
      end loop;
      -- en efectivo se paga con el redondeo de la Ley 20.956 (Caja 1.50)
      v_red := case when v_medio = 'efectivo' then public.pos_redondeo(v_tot) else 0 end;
      v_rec := case when v_medio = 'efectivo' then (case when random() < 0.3 then v_tot + v_red else ceil(v_tot / 5000.0) * 5000 end) end;
      update public.ventas
         set total = v_tot, exento = v_exe, recibido = v_rec, vuelto = case when v_rec is not null then v_rec - v_tot - v_red end, redondeo = v_red,
             medio = v_medio, fiado = case when v_fi > 0 then v_fcli[v_fi] end, fiado_nom = case when v_fi > 0 then v_fnom[v_fi] end
       where id = v_vid;
      v_n_ventas := v_n_ventas + 1;
      if v_fi > 0 then
        insert into public.fiado_movs (id, negocio_id, cliente, tipo, monto, venta_id, venta_num, caja, us, us_nom, aut, aut_nom, t)
        values ('v:' || v_vid, p_neg, v_fcli[v_fi], 'cargo', v_tot, v_vid, v_num, 'principal', v_us[v_u], v_usn[v_u], 'demo-adm', 'Carolina', v_t);
      end if;
      -- de vez en cuando una venta anulada (error al cobrar)
      if random() < 0.012 and v_fi = 0 then
        update public.ventas set estado = 'anulada', anul_t = v_t + interval '2 minutes', anul_us = 'demo-adm', anul_mot = 'Error al cobrar',
                                 anul_caja = 'principal'
         where id = v_vid;
        insert into public.movimientos (id, t, pid, nom, cod, pre, tipo, cant, mot, nota, us, negocio_id)
        select gen_random_uuid()::text, (extract(epoch from v_t + interval '2 minutes') * 1000)::bigint, vi.pid, vi.nom, vi.cod, vi.pre, 'entrada', vi.cant,
               'anulación', 'Anulación venta N° ' || v_num, 'demo-adm', p_neg
          from public.venta_items vi where vi.venta_id = v_vid and vi.pid is not null;
      end if;
    end loop;

    -- Devolución parcial de ejemplo (Caja 1.42): hace 6 días devolvieron 1 unidad de una venta en efectivo
    if d = 6 and to_regclass('public.pos_devoluciones') is not null then
      select v.id, v.numero, v.total, v.t, (select sum(subtotal) from public.venta_items i where i.venta_id = v.id) bruto into v_dv
        from public.ventas v
       where v.negocio_id = p_neg and v.estado = 'ok' and v.medio = 'efectivo' and v.cierre_id is null and v.fiado is null
         and (select count(*) from public.venta_items i where i.venta_id = v.id and i.pid is not null and i.cant >= 1 and coalesce(i.pack, 1) = 1) >= 2
       order by v.t desc limit 1;
      if v_dv.id is not null then
        select * into v_di from public.venta_items i
         where i.venta_id = v_dv.id and i.pid is not null and i.cant >= 1 and coalesce(i.pack, 1) = 1 order by i.n limit 1;
        v_dm := round(v_di.subtotal * v_dv.total / v_dv.bruto / v_di.cant);
        update public.venta_items vi set devuelto = 1 where vi.venta_id = v_dv.id and vi.n = v_di.n;
        update public.ventas set devuelto = v_dm where id = v_dv.id;
        insert into public.pos_devoluciones (id, negocio_id, numero, venta_id, venta_num, t, caja, monto, efectivo, fiado, exento, items,
                                             mot, us, us_nom, aut, aut_nom, srv)
        values (gen_random_uuid()::text, p_neg, 1, v_dv.id, v_dv.numero, v_dv.t + interval '1 hour', 'principal', v_dm, v_dm, 0,
                case when v_di.exento then v_dm else 0 end,
                jsonb_build_array(jsonb_build_object('n', v_di.n, 'pid', v_di.pid, 'nom', v_di.nom, 'cant', 1, 'monto', v_dm)),
                'Venía en mal estado', v_us[2], v_usn[2], v_us[1], v_usn[1], v_ms);
        insert into public.movimientos (id, t, pid, nom, cod, pre, tipo, cant, mot, nota, us, negocio_id)
        values (gen_random_uuid()::text, (extract(epoch from v_dv.t + interval '1 hour') * 1000)::bigint, v_di.pid, v_di.nom, v_di.cod, v_di.pre,
                'entrada', 1, 'devolución', 'Devolución venta N° ' || v_dv.numero || ': Venía en mal estado', v_us[2], p_neg);
        insert into public.correlativos (negocio_id, tipo, ultimo) values (p_neg, 'devolucion', 1);
      end if;
    end if;

    -- egresos de la caja: pago al proveedor del pan cada 2 días, un retiro los sábados
    if d % 2 = 0 then
      insert into public.caja_movs (id, negocio_id, caja, tipo, motivo, monto, proveedor, nota, us, us_nom, t, srv)
      values (gen_random_uuid()::text, p_neg, 'principal', 'egreso', 'proveedor', 18000 + floor(random() * 6)::int * 1000, 'Panadería San José',
              'Pan del día', v_us[2], v_usn[2], v_dia0 + interval '30 minutes', v_ms);
    end if;
    -- transferencias y "otros" (Caja 1.64-1.65): algunos pagos a proveedores no salen de la caja; "otros" lleva de dónde salió la plata
    if d in (12, 6, 1, 0) or d % 7 = 2 then
      execute $q$
        insert into public.caja_movs (id, negocio_id, caja, tipo, motivo, medio, monto, proveedor, nota, us, us_nom, t, srv)
        select gen_random_uuid()::text, $1, 'principal', 'egreso', 'proveedor', 'otro', case when $6 = 0 then 18000 else 32000 end,
               case when $6 = 0 then 'Panadería San José' else 'Mayorista Central' end,
               case when $6 = 0 then 'Lo pagó el dueño de su bolsillo' else 'Plata del sobre de la oficina' end, $7, $8, $4 + interval '2 hours', $5
         where $6 in (12, 6, 1, 0);
        insert into public.caja_movs (id, negocio_id, caja, tipo, motivo, medio, monto, proveedor, nota, us, us_nom, t, srv)
        select gen_random_uuid()::text, $1, 'principal', 'egreso', 'proveedor', 'transferencia', 64000, 'Lácteos del Sur', 'Transferencia', $2, $3,
               $4 + interval '3 hours', $5 where $6 % 7 = 2
      $q$ using p_neg, v_us[1], v_usn[1], v_dia0, v_ms, d, v_us[2], v_usn[2];
    end if;
    if extract(dow from v_hoy - d) = 6 and d > 0 then
      insert into public.caja_movs (id, negocio_id, caja, tipo, motivo, monto, nota, us, us_nom, aut, aut_nom, t, srv)
      values (gen_random_uuid()::text, p_neg, 'principal', 'egreso', 'retiro', 40000, 'Depósito en el banco', v_us[1], v_usn[1], v_us[1], v_usn[1],
              v_dia0 + interval '8 hours', v_ms);
    end if;

    -- cierre del día (hoy queda el turno abierto)
    if d > 0 then
      v_cid := gen_random_uuid()::text; v_cnum := v_cnum + 1;
      insert into public.pos_cierres (id, negocio_id, numero, contado, fondo, deja, us, us_nom, caja, caja_nom, hasta)
      values (v_cid, p_neg, v_cnum, 0, 20000, 20000, v_us[3], v_usn[3], 'principal', 'Caja 1', v_dia0 + interval '13 hours 30 minutes');
      update public.ventas set cierre_id = v_cid where negocio_id = p_neg and caja = 'principal' and cierre_id is null;
      update public.ventas set anul_cierre_id = v_cid where negocio_id = p_neg and estado = 'anulada' and anul_cierre_id is null;
      update public.caja_movs set cierre_id = v_cid where negocio_id = p_neg and caja = 'principal' and cierre_id is null;
      if to_regclass('public.pos_devoluciones') is not null then
        update public.pos_devoluciones set cierre_id = v_cid where negocio_id = p_neg and caja = 'principal' and cierre_id is null;
      end if;
      v_d := public.pos_caja_datos(p_neg, 'principal', v_cid);
      v_esp := 20000 + (v_d->>'efectivo')::numeric - (v_d->>'devoluciones_efectivo')::numeric + (v_d->>'ingresos')::numeric - (v_d->>'egresos')::numeric;
      v_dif := case when random() < 0.12 then (array[-1000, -500, 500, 2000])[1 + floor(random() * 4)::int] else 0 end;
      update public.pos_cierres
         set desde = coalesce((v_d->>'desde')::timestamptz, v_dia0), ventas = (v_d->>'ventas')::int, total = (v_d->>'total')::numeric,
             efectivo = (v_d->>'efectivo')::numeric, devol_efectivo = (v_d->>'devoluciones_efectivo')::numeric,
             ingresos = (v_d->>'ingresos')::numeric, egresos = (v_d->>'egresos')::numeric,
             esperado = v_esp, contado = v_esp + v_dif, diferencia = v_dif, deja = 20000, detalle = v_d,
             nota = case when v_dif < 0 then 'Faltó sencillo' when v_dif > 0 then 'Sobró: vuelto mal dado' end,
             rev_t = v_dia0 + interval '1 day', rev_us = v_us[2], rev_us_nom = v_usn[2], rev_esperado = 20000, rev_contado = 20000,
             srv = v_ms
       where id = v_cid;
    end if;
  end loop;
  insert into public.correlativos (negocio_id, tipo, ultimo) values (p_neg, 'venta', v_num), (p_neg, 'cierre', v_cnum);

  -- Abonos del fiado (transferencia: no pasan por la caja)
  insert into public.fiado_movs (id, negocio_id, cliente, tipo, monto, medio, us, us_nom, nota, t)
  select gen_random_uuid()::text, p_neg, s.cliente, 'abono', least(s.deuda, round(s.deuda * 0.6 / 1000) * 1000 + 1000), 'transferencia',
         'demo-adm', 'Carolina', 'Abono', v_ahora - interval '3 days'
    from (select cliente, sum(monto) deuda from public.fiado_movs where negocio_id = p_neg and tipo = 'cargo' group by cliente) s
   where s.cliente in ('demo-f1', 'demo-f4') and s.deuda > 0;

  -- Ingresos de mercadería (una vez por semana y proveedor)
  i := 0;
  for x in select * from jsonb_array_elements(v_p) loop
    i := i + 1;
    if x->>4 <> 'kilo' then
      for d in 0..3 loop
        insert into public.movimientos (id, t, pid, nom, cod, pre, tipo, cant, mot, nota, us, negocio_id)
        values (gen_random_uuid()::text, (extract(epoch from ((v_hoy - 2 - d * 7)::timestamp + time '09:15') at time zone v_zona) * 1000)::bigint,
                v_pid[i], x->>1, case when x->>0 = '' then '' else public.demo_ean(x->>0) end, (x->>5)::numeric, 'entrada',
                greatest(6, (x->>10)::int * 3), 'Compra a proveedor',
                case x->>2 when 'Bebidas' then 'Distribuidora Norte' when 'Lácteos' then 'Lácteos del Sur' when 'Cigarrillos' then 'Distribuidora Norte' else 'Mayorista Central' end,
                'demo-adm', p_neg);
      end loop;
    end if;
  end loop;

  -- ---------- Guías de despacho y consignación ----------
  insert into public.guia_config (negocio_id, nombre, rut, giro, direccion, telefono, correo, catalogo, edit_min, u)
  values (p_neg, 'Almacén Demo', public.demo_rut(76543210), 'Almacén y distribución', 'Av. Principal 1234, Santiago', '+56 2 2345 6789',
          'contacto@almacendemo.cl', null, 120, v_ms);
  for i in 1..6 loop
    v_cli := v_cli || ('demo-c' || i || '-' || left(md5(p_neg), 8));
    insert into public.clientes (id, negocio_id, cod, rut, nom, dir, tel, pago, u, del)
    values (v_cli[i], p_neg, i, public.demo_rut((array[12345678, 9876543, 15432987, 77123456, 10987654, 76234567])[i]),
            (array['Minimarket Los Aromos', 'Botillería El Puerto', 'Almacén Doña Rosa', 'Comercial Las Lomas', 'Kiosco La Esquina', 'Restaurant Buen Sabor'])[i],
            (array['Los Aromos 455, Maipú', 'Av. Costanera 88, San Antonio', 'Pasaje 3 #120, La Florida', 'Las Lomas 2020, Puente Alto', 'Calle Larga 7, Ñuñoa', 'Av. Matta 999, Santiago'])[i],
            (array['56933334444', '56955556666', '', '56977778888', '', '56999990000'])[i],
            case when i in (1, 4, 6) then 'Crédito' else 'Efectivo' end, v_ms, false);
  end loop;
  -- precios por pack (mayorista) enlazados a los productos, ofertas, consignación y un retorno de envases
  insert into public.guia_precios (negocio_id, lista, cod, nom, pre, pu, pack, pid, exento, u, del) values
    (p_neg, 'mayorista', '101', 'Bebida cola 1,5 L x6', 9900, 1650, 6, v_pid[1], false, v_ms, false),
    (p_neg, 'mayorista', '102', 'Bebida naranja 1,5 L x6', 9300, 1550, 6, v_pid[2], false, v_ms, false),
    (p_neg, 'mayorista', '103', 'Agua mineral 1,6 L x6', 5700, 950, 6, v_pid[3], false, v_ms, false),
    (p_neg, 'mayorista', '105', 'Cerveza lata 470 cc x24', 26400, 1100, 24, v_pid[5], false, v_ms, false),
    (p_neg, 'mayorista', '201', 'Leche entera 1 L x12', 12000, 1000, 12, v_pid[7], false, v_ms, false),
    (p_neg, 'mayorista', '302', 'Fideos spaghetti 400 g x20', 14000, 700, 20, v_pid[12], false, v_ms, false),
    (p_neg, 'mayorista', '401', 'Papas fritas 180 g x10', 17900, 1790, 10, v_pid[19], false, v_ms, false),
    (p_neg, 'mayorista', '403', 'Galletas de chocolate x24', 18000, 750, 24, v_pid[21], false, v_ms, false),
    (p_neg, 'mayorista', '601', 'Cigarrillos 20 un. x10', 52000, 5200, 10, v_pid[32], true, v_ms, false),
    (p_neg, 'oferta', '101', 'Bebida cola 1,5 L x6 oferta', 9300, 1550, 6, v_pid[1], false, v_ms, false),
    (p_neg, 'oferta', '401', 'Papas fritas 180 g x10 oferta', 16900, 1690, 10, v_pid[19], false, v_ms, false),
    (p_neg, 'consignacion', 'C1', 'Cerveza lata 470 cc x24 consignación', 27600, 1150, 24, v_pid[5], false, v_ms, false),
    (p_neg, 'consignacion', 'C2', 'Bebida energética 250 ml x24 consignación', 28800, 1200, 24, v_pid[6], false, v_ms, false),
    (p_neg, 'retorno', 'R1', 'Envase retornable 1,5 L', -300, null, 1, null, false, v_ms, false);
  for j in 1..22 loop
    v_g := gen_random_uuid()::text;
    v_gtipo := case when j % 6 = 0 then 'consignacion' else 'despacho' end;
    if v_gtipo = 'despacho' then v_gnum_d := v_gnum_d + 1; else v_gnum_c := v_gnum_c + 1; end if;
    i := 1 + (j * 5) % 6;
    v_t := ((v_hoy - (28 - j * 28 / 22))::timestamp + time '10:00' + (j % 5) * interval '1 hour') at time zone v_zona;
    insert into public.guias (id, negocio_id, tipo, numero, fecha, t, cli_id, cli_cod, cli_nom, cli_rut, cli_dir, cli_tel, cli_pago, doc,
                              subtotal, abono, total, estado, pago, pago_fecha, us, us_nom, inv, srv)
    select v_g, p_neg, v_gtipo, case when v_gtipo = 'despacho' then v_gnum_d else v_gnum_c end, (v_t at time zone v_zona)::date, v_t,
           c.id, c.cod::text, c.nom, c.rut, c.dir, c.tel, c.pago, case when c.pago = 'Crédito' then 'Factura' else 'Boleta' end,
           0, 0, 0, 'activa', case when v_gtipo = 'consignacion' then (case when j < 15 then 'pagada' else 'pendiente' end) end,
           case when v_gtipo = 'consignacion' and j < 15 then (v_t at time zone v_zona)::date + 7 end,
           case when j % 3 = 0 then 'demo-adm' else 'demo-ped' end, case when j % 3 = 0 then 'Carolina' else 'Pedro' end, false, v_ms
      from public.clientes c where c.id = v_cli[i];
    insert into public.guia_items (guia_id, n, negocio_id, lista, cod, nom, cant, pre, total, pid, pack, exento)
    select v_g, row_number() over (), p_neg, gp.lista, gp.cod, gp.nom, q.cant, gp.pre, gp.pre * q.cant, gp.pid, gp.pack, gp.exento
      from (select gp0.*, row_number() over (order by gp0.cod) rn from public.guia_precios gp0
             where gp0.negocio_id = p_neg and gp0.lista = case when v_gtipo = 'consignacion' then 'consignacion' else 'mayorista' end) gp
      cross join lateral (select 1 + floor(random() * 4)::int cant) q
     where (gp.rn + j) % 3 = 0 or gp.rn = 1 + j % 2;
    select coalesce(sum(total), 0) into v_gtot from public.guia_items where guia_id = v_g;
    update public.guias set subtotal = v_gtot, total = v_gtot,
           exento = (select coalesce(sum(total), 0) from public.guia_items where guia_id = v_g and exento)
     where id = v_g;
  end loop;
  insert into public.correlativos (negocio_id, tipo, ultimo) values (p_neg, 'guia_despacho', v_gnum_d), (p_neg, 'guia_consignacion', v_gnum_c);
  -- Pagos de guías en la Caja (Caja 1.68): hoy el repartidor trajo en efectivo la última consignación (queda «Pagada») y la mitad del último despacho con débito
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'caja_movs' and column_name = 'guia_id') then
    execute $q$
      with c as (select * from public.guias where negocio_id = $1 and tipo = 'consignacion' and pago = 'pendiente' and total > 0 order by numero desc limit 1),
           d as (select * from public.guias where negocio_id = $1 and tipo = 'despacho' and total > 0 order by numero desc limit 1),
           ins as (
             insert into public.caja_movs (id, negocio_id, caja, tipo, motivo, medio, monto, nota, us, us_nom, t, srv, guia_id, guia_tipo, guia_num, guia_cli)
             select gen_random_uuid()::text, $1, 'principal', 'ingreso', 'guia', 'caja', c.total, 'Lo trajo el repartidor', $2, $3, now() - interval '50 minutes', $4,
                    c.id, c.tipo, c.numero, c.cli_nom from c
             union all
             select gen_random_uuid()::text, $1, 'principal', 'ingreso', 'guia', 'debito', round(d.total / 2), 'Primera mitad', $2, $3, now() - interval '20 minutes', $4,
                    d.id, d.tipo, d.numero, d.cli_nom from d
             returning guia_id)
      update public.guias set pago = 'pagada', pago_fecha = $5 where id in (select id from c)
    $q$ using p_neg, v_us[2], v_usn[2], v_ms, v_hoy;
  end if;

  return jsonb_build_object('productos', array_length(v_pid, 1), 'ventas', v_n_ventas, 'cierres', v_cnum,
                            'guias', v_gnum_d + v_gnum_c, 'clientes_fiado', 5, 'clientes_guias', 6);
end $$;

-- Panel: marcar un negocio como demostración (hay que escribir su nombre; nunca uno protegido)
create or replace function public.op_demo_marcar(p_negocio text, p_confirmar text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_n public.negocios;
begin
  perform public.op_revisar();
  select * into v_n from public.negocios where id = p_negocio for update;
  if not found then
    raise exception 'No existe ese negocio.' using errcode = '22023';
  end if;
  if v_n.protegido then
    raise exception 'El negocio "%" está protegido: no puede ser de demostración.', v_n.nombre using errcode = '42501';
  end if;
  if trim(coalesce(p_confirmar, '')) <> trim(v_n.nombre) then
    raise exception 'Para confirmar escribe el nombre exacto del negocio: %', v_n.nombre using errcode = '22023';
  end if;
  update public.negocios set demo = true, u = coalesce(u, 0) + 1 where id = p_negocio;
  return public.demo_cargar(p_negocio);
end $$;

-- Panel: volver a cargar los datos de muestra (fechas de hoy hacia atrás)
create or replace function public.op_demo_reiniciar(p_negocio text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.op_revisar();
  if not coalesce((select demo from public.negocios where id = p_negocio), false) then
    raise exception 'Ese negocio no es de demostración.' using errcode = '42501';
  end if;
  return public.demo_cargar(p_negocio);
end $$;

-- Reinicio automático (pedido del usuario, 2026-12-20): cada noche todas las demostraciones vuelven a sus datos
-- de muestra con fechas al día, aunque un visitante las haya desordenado. Con pg_cron (Supabase lo trae):
-- 07:15 UTC = 04:15 en Chile (03:15 en invierno). Si la base no tiene pg_cron, se reinician a mano desde el panel.
create or replace function public.demo_reiniciar_todas() returns int
language plpgsql security definer set search_path = public as $$
declare
  r record; n int := 0;
begin
  for r in select id from public.negocios where demo order by id loop
    perform public.demo_cargar(r.id); n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.demo_reiniciar_todas() from public, anon, authenticated;

-- Para la Edge Function "demo-entrar" (solo service_role: las tablas no se leen con la clave secreta, ver seguridad):
-- la cuenta de acceso del negocio de demostración. Sin demostración, null.
create or replace function public.demo_cuenta() returns jsonb
language sql stable security definer set search_path = public, auth as $$
  select jsonb_build_object('uid', m.user_id, 'email', u.email)
    from public.negocios n
    join public.miembros m on m.negocio_id = n.id
    join auth.users u on u.id = m.user_id
   where n.demo
   order by n.id, m.creado
   limit 1
$$;
revoke all on function public.demo_cuenta() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.demo_cuenta() to service_role;
  end if;
end $$;
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('demo-reiniciar', '15 7 * * *', 'select public.demo_reiniciar_todas()');
  end if;
end $$;

revoke all on function public.demo_ean(text), public.demo_rut(int), public.demo_vaciar(text), public.demo_cargar(text),
                       public.op_demo_marcar(text, text), public.op_demo_reiniciar(text) from public, anon, authenticated;
grant execute on function public.op_demo_marcar(text, text), public.op_demo_reiniciar(text) to authenticated;

commit;
