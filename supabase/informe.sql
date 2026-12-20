-- El Timonel · Informe de ventas de la Caja (Menú → Informe de ventas, solo administrador).
-- Se aplica después de pos.sql (usa ventas, venta_items, pos_cajas y pase_exigir de seguridad.sql).
-- Idempotente: se puede volver a correr sin daño. Solo lee: no cambia ningún dato.
--
--  pos_informe({ us, pase, desde: 'AAAA-MM-DD', hasta: 'AAAA-MM-DD', caja?: '<id>' })  (máximo 366 días)
--  Las fechas y horas van en la zona del negocio. Las anuladas cuentan aparte (por la fecha de la venta).
--  Devuelve: totales, anterior (mismo largo justo antes, para comparar), por_dia (todos los días, con 0),
--  por_hora (0 a 23), por_medio, por_vendedor, por_caja, productos (los 300 que más venden) y por_familia.

create or replace function public.pos_informe(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_neg   text := public.mi_negocio();
  v_zona  text;
  v_desde date := nullif(p->>'desde', '')::date;
  v_hasta date := coalesce(nullif(p->>'hasta', '')::date, nullif(p->>'desde', '')::date);
  v_caja  text := nullif(p->>'caja', '');
  v_dias  int;
  v_ini   timestamptz;
  v_fin   timestamptz;
  v_aini  timestamptz;
  v_res   jsonb;
begin
  if v_neg is null then
    raise exception 'Esta cuenta no pertenece a ningún negocio.' using errcode = '42501';
  end if;
  if not public.tiene_modulo('pos') then
    raise exception 'El Punto de Venta no está activo para este negocio.' using errcode = '42501';
  end if;
  perform public.pase_exigir(p->>'us', p->>'pase', true);
  if v_desde is null or v_hasta < v_desde then
    raise exception 'Revisa las fechas del informe.' using errcode = '22023';
  end if;
  v_dias := v_hasta - v_desde + 1;
  if v_dias > 366 then
    raise exception 'El informe puede abarcar hasta un año (366 días).' using errcode = '22023';
  end if;
  select coalesce(zona, 'America/Santiago') into v_zona from public.negocios where id = v_neg;
  v_ini  := v_desde::timestamp at time zone v_zona;
  v_fin  := (v_hasta + 1)::timestamp at time zone v_zona;
  v_aini := (v_desde - v_dias)::timestamp at time zone v_zona;

  with v as (
    select *, (t at time zone v_zona) lt from public.ventas
     where negocio_id = v_neg and t >= v_ini and t < v_fin and (v_caja is null or caja = v_caja)
  ), ok as (select v.*, v.total - coalesce(v.devuelto, 0) neto from v where estado = 'ok'),   -- neto: sin lo devuelto (Caja 1.42)
  it as (
    select i.venta_id, i.pid, i.nom, i.cod, i.exento, i.cant - coalesce(i.devuelto, 0) cant,
           case when i.cant > 0 then round(i.subtotal * (i.cant - coalesce(i.devuelto, 0)) / i.cant) else i.subtotal end subtotal,
           coalesce(i.pack, 1) pk
      from public.venta_items i join ok on ok.id = i.venta_id
  ), prod as (
    -- un producto (pid) junta sus ventas sueltas y en pack; las ventas rápidas (sin producto) se juntan por nombre
    select k.pid, coalesce(pr.nom, k.nom) nom, coalesce(pr.cod, k.cod) cod, k.unidades, k.total, k.ventas
      from (select coalesce(nullif(it.pid, ''), '') pid, case when coalesce(it.pid, '') = '' then it.nom else '' end kn,
                   max(it.nom) nom, max(it.cod) cod, sum(it.cant * it.pk) unidades, sum(it.subtotal) total, count(distinct it.venta_id) ventas
              from it group by 1, 2) k
      left join public.productos pr on pr.negocio_id = v_neg and pr.id = k.pid and k.pid <> ''
  ), ant as (
    select count(*) c, coalesce(sum(total - coalesce(devuelto, 0)), 0) s from public.ventas
     where negocio_id = v_neg and estado = 'ok' and t >= v_aini and t < v_ini and (v_caja is null or caja = v_caja)
  )
  select jsonb_build_object(
    'desde', v_desde, 'hasta', v_hasta, 'dias', v_dias, 'caja', v_caja,
    'totales', jsonb_build_object(
      'ventas',    (select count(*) from ok),
      'total',     (select coalesce(sum(neto), 0) from ok),
      'devuelto',  (select coalesce(sum(devuelto), 0) from ok),
      'exento',    (select coalesce(sum(exento), 0) from ok),
      'descuento', (select coalesce(sum(descuento), 0) from ok),
      'unidades',  (select coalesce(sum(cant * pk), 0) from it),
      'anuladas',  (select count(*) from v where estado = 'anulada'),
      'anulado_total', (select coalesce(sum(total), 0) from v where estado = 'anulada')),
    'anterior', (select jsonb_build_object('desde', v_desde - v_dias, 'hasta', v_desde - 1, 'ventas', c, 'total', s) from ant),
    'por_dia', (select jsonb_agg(jsonb_build_object('d', d::date, 'ventas', coalesce(x.c, 0), 'total', coalesce(x.s, 0)) order by d)
                  from generate_series(v_desde::timestamp, v_hasta::timestamp, interval '1 day') d
                  left join (select lt::date dia, count(*) c, sum(neto) s from ok group by 1) x on x.dia = d::date),
    'por_hora', (select jsonb_agg(jsonb_build_object('h', h, 'ventas', coalesce(x.c, 0), 'total', coalesce(x.s, 0)) order by h)
                   from generate_series(0, 23) h
                   left join (select extract(hour from lt)::int hr, count(*) c, sum(neto) s from ok group by 1) x on x.hr = h),
    'por_medio', coalesce((select jsonb_agg(jsonb_build_object('medio', medio, 'ventas', c, 'total', s) order by s desc)
                             from (select medio, count(*) c, sum(neto) s from ok group by medio) x), '[]'::jsonb),
    'por_vendedor', coalesce((select jsonb_agg(jsonb_build_object('us', us, 'nom', nom, 'ventas', c, 'total', s, 'descuento', dsc) order by s desc)
                                from (select coalesce(ok.us, '') us,
                                             coalesce((select nom from public.usuarios u where u.negocio_id = v_neg and u.id = ok.us), max(ok.us_nom), 'Sin nombre') nom,
                                             count(*) c, sum(neto) s, sum(descuento) dsc
                                        from ok group by coalesce(ok.us, ''), ok.us) x), '[]'::jsonb),
    'por_caja', coalesce((select jsonb_agg(jsonb_build_object('caja', caja, 'nom', nom, 'ventas', c, 'total', s) order by s desc)
                            from (select ok.caja, coalesce((select nom from public.pos_cajas k where k.negocio_id = v_neg and k.id = ok.caja),
                                                           case when ok.caja = 'principal' then 'Caja 1' else ok.caja end) nom,
                                         count(*) c, sum(neto) s from ok group by ok.caja) x), '[]'::jsonb),
    'productos', coalesce((select jsonb_agg(to_jsonb(x) order by x.total desc)
                             from (select * from prod order by total desc, nom limit 300) x), '[]'::jsonb),
    'productos_n', (select count(*) from prod),
    'por_familia', coalesce((select jsonb_agg(jsonb_build_object('fam', fam, 'total', s, 'unidades', u) order by s desc)
                               from (select coalesce(nullif(pr.fam, ''), 'Sin familia') fam, sum(it.subtotal) s, sum(it.cant * it.pk) u
                                       from it left join public.productos pr on pr.negocio_id = v_neg and pr.id = it.pid
                                      group by 1) x), '[]'::jsonb)
  ) into v_res;
  return v_res;
end $$;

revoke all on function public.pos_informe(jsonb) from public, anon, authenticated;
grant execute on function public.pos_informe(jsonb) to authenticated;
