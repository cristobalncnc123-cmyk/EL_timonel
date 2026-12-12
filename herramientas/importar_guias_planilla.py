#!/usr/bin/env python3
"""Traspasa a Supabase los datos de la app antigua de guías (Google Apps Script + planilla).

Lee la planilla exportada como .xlsx (Drive → Descargar → Microsoft Excel) y escribe un
archivo SQL que se ejecuta en el SQL Editor de Supabase (como dueño de la base). Se puede
repetir: actualiza lo que ya estaba y no duplica nada. Úsalo de nuevo el día del cambio
definitivo para traer las guías que se hayan hecho entre tanto en la app antigua.

Hojas que lee: Codigos, Datos Clientes, Historial Guias, Detalle Guias, Inventario,
Movimientos Inventario, Historial Precios, Auditoria.

Uso:
  python3 herramientas/importar_guias_planilla.py planilla.xlsx salida.sql \
      --negocio <id del negocio> \
      --usuario admin=<id usuario PIN> --usuario pedro=<id> \
      [--emisor-nombre "Mi Empresa SPA" --emisor-rut 11.111.111-1 --emisor-fono "9 1234 5678"
       --emisor-correo ventas@empresa.cl --logo logo.png]

Los usuarios de la app antigua que no se indiquen quedan solo con su nombre en el historial.
"""
import argparse, base64, datetime, io, json, re, sys
import openpyxl

LISTAS = {'mayorista': (0, 1, 2), 'oferta': (3, 4, 5), 'consignacion': (6, 7, 8), 'retorno': (9, 10, 11)}
NOMBRE_LISTA = {'por mayor': 'mayorista', 'oferta': 'oferta', 'consignación': 'consignacion',
                'consignacion': 'consignacion', 'retorno': 'retorno'}
ZONA = 'America/Santiago'


def txt(v):
    if v is None:
        return ''
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


def limpio(v):
    """'-', '0' y vacío = sin dato."""
    s = txt(v)
    return '' if s in ('-', '0') else s


def q(v):
    """Literal SQL."""
    if v is None:
        return 'null'
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return repr(int(v)) if float(v).is_integer() else repr(v)
    return "'" + str(v).replace("'", "''") + "'"


def ts(v):
    """Fecha y hora local de la planilla → timestamptz."""
    if isinstance(v, datetime.datetime):
        return "(%s::timestamp at time zone %s)" % (q(v.strftime('%Y-%m-%d %H:%M:%S')), q(ZONA))
    m = re.match(r'^(\d{1,2})[-/](\d{1,2})[-/](\d{4})\s+(\d{1,2}):(\d{2})', txt(v))
    if m:
        d, mo, y, h, mi = m.groups()
        return "('%s-%s-%s %s:%s'::timestamp at time zone %s)" % (y, mo.zfill(2), d.zfill(2), h.zfill(2), mi, q(ZONA))
    return 'null'


def ms(v):
    return "(extract(epoch from %s) * 1000)::bigint" % ts(v)


def pago_cliente(v):
    s = txt(v).lower().replace('é', 'e')
    return 'Crédito' if s.startswith('cred') else 'Efectivo'


def filas(ws, desde, cols):
    for r in ws.iter_rows(min_row=desde, values_only=True):
        r = list(r[:cols]) + [None] * max(0, cols - len(r))
        if any(txt(v) for v in r):
            yield r


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('xlsx'); ap.add_argument('salida')
    ap.add_argument('--negocio', required=True)
    ap.add_argument('--usuario', action='append', default=[], help='usuario_antiguo=id_usuario_PIN')
    ap.add_argument('--emisor-nombre'); ap.add_argument('--emisor-rut'); ap.add_argument('--emisor-fono')
    ap.add_argument('--emisor-correo'); ap.add_argument('--emisor-giro'); ap.add_argument('--emisor-direccion')
    ap.add_argument('--logo', help='imagen PNG/JPG del logo de las guías')
    a = ap.parse_args()

    neg = a.negocio
    usuarios = dict(x.split('=', 1) for x in a.usuario)
    wb = openpyxl.load_workbook(a.xlsx)                  # fórmulas (unitario × pack)
    wv = openpyxl.load_workbook(a.xlsx, data_only=True)  # valores
    sql = ['-- Generado por herramientas/importar_guias_planilla.py el %s' % datetime.date.today(),
           'begin;']
    avisos = []

    # ---- Inventario (productos que descuentan stock) ----
    inv = {}
    for r in filas(wv['Inventario'], 2, 6):
        cod = txt(r[0])
        if not cod:
            continue
        inv[cod] = {'pid': 'planilla-' + cod, 'nom': txt(r[1]), 'stock': r[2] or 0, 'min': r[3] or 0,
                    'pack': max(1, int(r[5] or 1)), 't': r[4]}

    # ---- Listas de precios ----
    precios = []
    pack_de = {}
    for rf, rv in zip(wb['Codigos'].iter_rows(min_row=2, values_only=True), wv['Codigos'].iter_rows(min_row=2, values_only=True)):
        for lista, (c, n, p) in LISTAS.items():
            if len(rf) <= p:
                continue
            cod, nom = txt(rv[c]), txt(rv[n])     # valores (no fórmulas como =B339)
            if not nom and txt(rf[n]):
                nom = txt(rf[n])
            if not cod or not nom or cod == '0' or nom == '0':
                continue
            f, val = rf[p], rv[p]
            pu, pack = None, 1
            if isinstance(f, str) and f.startswith('='):
                m = re.match(r'^=\s*(\d+)\s*\*\s*(\d+)\s*$', f)
                if m:
                    pu, pack = int(m.group(1)), int(m.group(2))
                    if pack > 100 and pu < pack:   # fórmula escrita al revés (=pack*unitario)
                        avisos.append('%s %s: fórmula =%s*%s al revés, se toma unitario %s × pack %s' % (lista, cod, pu, pack, pack, pu))
                        pu, pack = pack, pu
            pre = val if isinstance(val, (int, float)) else (pu * pack if pu is not None else None)
            if pre is None:
                avisos.append('%s %s (%s): sin precio, queda en $0' % (lista, cod, nom)); pre = 0
            pid = None
            if lista == 'mayorista' and cod in inv:
                pid = inv[cod]['pid']; pack = inv[cod]['pack']
                if pu is not None and pu * pack != round(pre):
                    pu = None
            pack_de[(lista, cod)] = pack
            precios.append((lista, cod, nom, round(pre), pu, pack, pid))

    N = q(neg)

    def lote(tabla, cols, filas_, conflicto='', extra_cols='', extra_vals='', casts=None):
        """insert multi-fila: insert into tabla (negocio_id, cols, extra) select NEG, v.cols, extra from (values …) v(cols)"""
        if not filas_:
            return
        casts = casts or {}
        sel = ', '.join(casts.get(c, 'v.' + c) for c in cols)
        sql.append('insert into %s (negocio_id, %s%s) select %s, %s%s from (values\n%s\n) v(%s) %s;' % (
            tabla, ', '.join(cols), extra_cols, N, sel, extra_vals,
            ',\n'.join('(' + ', '.join(q(x) for x in f) + ')' for f in filas_), ', '.join(cols), conflicto))

    hora = lambda c: "(v.%s::timestamp at time zone %s)" % (c, q(ZONA))

    def local(v):
        """Fecha y hora de la planilla como texto 'aaaa-mm-dd hh:mm:ss' (hora de Chile)."""
        if isinstance(v, datetime.datetime):
            return v.strftime('%Y-%m-%d %H:%M:%S')
        m = re.match(r'^(\d{1,2})[-/](\d{1,2})[-/](\d{4})\s+(\d{1,2}):(\d{2})', txt(v))
        if m:
            d, mo, y, h, mi = m.groups()
            return '%s-%s-%s %s:%s:00' % (y, mo.zfill(2), d.zfill(2), h.zfill(2), mi)
        return None

    # Productos del inventario (en unidades) en la tabla compartida
    prods = []
    for cod, p in inv.items():
        pu = next((x[4] for x in precios if x[0] == 'mayorista' and x[1] == cod and x[4] is not None), None)
        # El código principal de un producto es su código de barras: el código de 4 números de la guía queda solo como
        # código de las Guías (enlazado por pid, descuenta su pack). El código de barras se asigna después escaneándolo.
        prods.append((p['pid'], cod if len(cod) >= 8 else '', p['nom'], pu or 0, p['stock'], p['min']))
    lote('productos', ['id', 'cod', 'nom', 'pre', 'stock', 'min'], prods,
         "on conflict (id) do update set nom = excluded.nom, stock = excluded.stock, min = excluded.min, "
         "u = greatest(productos.u + 1, excluded.u), del = false",
         ", fam, uni, u, del", ", 'Distribuidora', 'unidad', public.ahora_ms(), false",
         {'pre': 'v.pre::numeric', 'stock': 'v.stock::numeric', 'min': 'v.min::numeric'})

    lote('guia_precios', ['lista', 'cod', 'nom', 'pre', 'pu', 'pack', 'pid'], precios,
         "on conflict (negocio_id, lista, cod) do update set nom = excluded.nom, pre = excluded.pre, pu = excluded.pu, "
         "pack = excluded.pack, pid = excluded.pid, del = false, u = greatest(guia_precios.u + 1, excluded.u)",
         ", u, del", ", public.ahora_ms(), false",
         {'pre': 'v.pre::numeric', 'pu': 'v.pu::numeric', 'pack': 'v.pack::int', 'pid': 'v.pid::text'})

    # ---- Clientes ----
    clientes = []
    for r in filas(wv['Datos Clientes'], 1, 6):
        cod, nom = txt(r[0]), txt(r[2])
        if not re.match(r'^\d+$', cod) or not nom or nom == '0' or cod == '0':
            continue
        clientes.append(('planilla-%s-%s' % (neg[:8], cod), int(cod), limpio(r[1]), nom, limpio(r[3]), limpio(r[4]),
                         pago_cliente(r[5])))
    n_cli = len(clientes)
    lote('clientes', ['id', 'cod', 'rut', 'nom', 'dir', 'tel', 'pago'], clientes,
         "on conflict (negocio_id, cod) do update set rut = excluded.rut, nom = excluded.nom, dir = excluded.dir, "
         "tel = excluded.tel, pago = excluded.pago, del = false, u = greatest(clientes.u + 1, excluded.u)",
         ", u, del", ", public.ahora_ms(), false", {'cod': 'v.cod::bigint'})

    # ---- Guías ----
    con_stock = {txt(r[9]) for r in filas(wv['Movimientos Inventario'], 2, 10) if txt(r[9])}
    ids, guias = [], []
    maxnum = {'despacho': 0, 'consignacion': 0}
    for r in filas(wv['Historial Guias'], 2, 20):
        gid = txt(r[0])
        if not gid:
            continue
        tipo = 'consignacion' if txt(r[1]).lower().startswith('consign') else 'despacho'
        num = int(r[2]); maxnum[tipo] = max(maxnum[tipo], num)
        fecha = r[3].date().isoformat() if isinstance(r[3], datetime.datetime) else txt(r[3])[:10]
        us_ant = txt(r[14]).lower()
        estado = 'anulada' if txt(r[15]).lower() == 'anulada' else 'activa'
        doc = txt(r[16]) if txt(r[16]) in ('Factura', 'Boleta') else None
        pago = ('pagada' if txt(r[17]).lower() == 'pagada' else 'pendiente') if tipo == 'consignacion' else None
        pago_f = r[18].date().isoformat() if isinstance(r[18], datetime.datetime) else (txt(r[18])[:10] or None)
        edit = txt(r[19])
        edit_t, edit_nom = None, None
        if edit:
            partes = edit.split('·')
            edit_t = local(partes[0].strip())
            edit_nom = partes[1].strip().capitalize() if len(partes) > 1 else None
        ids.append(gid)
        guias.append((gid, tipo, num, fecha, local(r[13]), limpio(r[4]) or None, txt(r[5]) or '(sin nombre)', limpio(r[6]),
                      limpio(r[7]), limpio(r[8]), txt(r[9]) or None, doc, round(r[10] or 0), round(r[11] or 0),
                      round(r[12] or 0), estado, pago, pago_f, usuarios.get(us_ant), us_ant.capitalize() or None,
                      edit_t, edit_nom, gid in con_stock))
    cols = ['id', 'tipo', 'numero', 'fecha', 't', 'cli_cod', 'cli_nom', 'cli_rut', 'cli_dir', 'cli_tel', 'cli_pago', 'doc',
            'subtotal', 'abono', 'total', 'estado', 'pago', 'pago_fecha', 'us', 'us_nom', 'edit_t', 'edit_us_nom', 'inv']
    lote('guias', cols, guias,
         "on conflict (id) do update set " + ', '.join('%s = excluded.%s' % (c, c) for c in cols[1:]) + ", srv = excluded.srv",
         ", srv", ", public.ahora_ms()",
         {'numero': 'v.numero::bigint', 'fecha': 'v.fecha::date', 't': hora('t'), 'edit_t': hora('edit_t'),
          'subtotal': 'v.subtotal::numeric', 'abono': 'v.abono::numeric', 'total': 'v.total::numeric',
          'pago_fecha': 'v.pago_fecha::date', 'inv': 'v.inv::boolean', 'us': 'v.us::text',
          'us_nom': 'coalesce((select u.nom from usuarios u where u.negocio_id = %s and u.id = v.us::text), v.us_nom::text)' % N})
    if ids:
        sql.append("update guias g set cli_id = c.id from clientes c where g.negocio_id = %s and c.negocio_id = g.negocio_id "
                   "and c.cod::text = g.cli_cod and g.id like '%%-%%' and g.cli_id is distinct from c.id;" % N)

    # Detalle: se reemplaza el de las guías traídas
    if ids:
        sql.append('delete from guia_items where guia_id in (%s);' % ', '.join(q(i) for i in ids))
    n, items = {}, []
    for r in filas(wv['Detalle Guias'], 2, 7):
        gid = txt(r[0])
        if gid not in ids:
            continue
        n[gid] = n.get(gid, 0) + 1
        lista = txt(r[6]).lower() if txt(r[6]).lower() in LISTAS else 'mayorista'
        cod = txt(r[1])
        pid = inv[cod]['pid'] if lista == 'mayorista' and cod in inv else None
        pack = inv[cod]['pack'] if pid else pack_de.get((lista, cod), 1)
        items.append((gid, n[gid], lista, cod, txt(r[2]) or cod, r[3], round(r[4] or 0), round(r[5] or 0), pid, pack))
    lote('guia_items', ['guia_id', 'n', 'lista', 'cod', 'nom', 'cant', 'pre', 'total', 'pid', 'pack'], items, '', '', '',
         {'n': 'v.n::int', 'cant': 'v.cant::numeric', 'pre': 'v.pre::numeric', 'total': 'v.total::numeric',
          'pid': 'v.pid::text', 'pack': 'v.pack::int'})

    # Numeración: sigue desde el mayor número traído
    for tipo, num in maxnum.items():
        if num:
            sql.append("insert into correlativos (negocio_id, tipo, ultimo) values (%s, %s, %s) "
                       "on conflict (negocio_id, tipo) do update set ultimo = greatest(correlativos.ultimo, excluded.ultimo);"
                       % (N, q('guia_' + tipo), num))

    # ---- Movimientos de inventario (solo historial: el stock ya viene en la hoja Inventario) ----
    movs = []
    for i, r in enumerate(filas(wv['Movimientos Inventario'], 2, 10)):
        cod = txt(r[2]); cant = r[5] or 0
        if cod not in inv or not cant:
            continue
        tipo_ant = txt(r[4]).lower()
        mot = {'venta': 'guía', 'anulación': 'guía anulada', 'edición': 'guía editada', 'inicial': 'stock inicial',
               'ingreso': 'ingreso', 'ajuste': 'ajuste'}.get(tipo_ant, tipo_ant)
        us_ant = txt(r[1]).lower()
        movs.append(('planilla-%s-mov-%d' % (neg[:8], i), local(r[0]), inv[cod]['pid'], inv[cod]['nom'], cod,
                     'entrada' if cant > 0 else 'salida', abs(cant), mot, txt(r[7]) or txt(r[8]), usuarios.get(us_ant, us_ant)))
    lote('movimientos', ['id', 't', 'pid', 'nom', 'cod', 'tipo', 'cant', 'mot', 'nota', 'us'], movs,
         'on conflict (id) do nothing', ', pre', ', 0',
         {'t': '(extract(epoch from %s) * 1000)::bigint' % hora('t'), 'cant': 'v.cant::numeric'})

    # ---- Historial de precios y auditoría (se reemplaza lo traído antes; sin los ingresos LOGIN) ----
    sql.append("delete from guia_precios_log where negocio_id = %s and us = 'planilla';" % N)
    hp = [(local(r[0]), txt(r[1]).capitalize(), NOMBRE_LISTA.get(txt(r[2]).lower(), txt(r[2]).lower()), txt(r[3]), txt(r[4]),
           round(r[5] or 0), round(r[6] or 0)) for r in filas(wv['Historial Precios'], 2, 7)]
    lote('guia_precios_log', ['t', 'us_nom', 'lista', 'cod', 'nom', 'antes', 'despues'], hp, '', ', us', ", 'planilla'",
         {'t': hora('t'), 'antes': 'v.antes::numeric', 'despues': 'v.despues::numeric'})
    sql.append("delete from auditoria where negocio_id = %s and app = 'planilla';" % N)
    # Sheets convirtió detalles como "6001 12" (código y cantidad) en fechas del año 6001: se deshace.
    det = lambda v: ('%d %d' % (v.year, v.month)) if isinstance(v, datetime.datetime) and v.year > 3000 else (txt(v) or None)
    au = [(local(r[0]), txt(r[1]).capitalize(), txt(r[2]), det(r[3])) for r in filas(wv['Auditoria'], 2, 4)
          if txt(r[2]) not in ('LOGIN', 'LOGIN_FALLIDO')]
    lote('auditoria', ['t', 'us_nom', 'accion', 'detalle'], au, '', ', app', ", 'planilla'", {'t': hora('t'), 'detalle': 'v.detalle::text'})

    # ---- Datos del emisor y logo ----
    logo = None
    if a.logo:
        from PIL import Image
        im = Image.open(a.logo).convert('RGBA')
        im.thumbnail((600, 240))          # como la app (achicarLogo): de sobra para el encabezado de la guía
        fondo = Image.new('RGB', im.size, 'white'); fondo.paste(im, mask=im.split()[3])
        b = io.BytesIO(); fondo.save(b, 'PNG', optimize=True)
        j = io.BytesIO(); fondo.save(j, 'JPEG', quality=85, optimize=True)
        if len(j.getvalue()) < len(b.getvalue()):   # el más liviano (la guía se guarda dentro de la base)
            logo = 'data:image/jpeg;base64,' + base64.b64encode(j.getvalue()).decode()
        else:
            logo = 'data:image/png;base64,' + base64.b64encode(b.getvalue()).decode()
    campos = {'nombre': a.emisor_nombre, 'rut': a.emisor_rut, 'telefono': a.emisor_fono, 'correo': a.emisor_correo,
              'giro': a.emisor_giro, 'direccion': a.emisor_direccion, 'logo': logo}
    campos = {k: v for k, v in campos.items() if v}
    if campos:
        sql.append("insert into guia_config (negocio_id, %s, u) values (%s, %s, public.ahora_ms()) "
                   "on conflict (negocio_id) do update set %s, u = greatest(guia_config.u + 1, excluded.u);"
                   % (', '.join(campos), q(neg), ', '.join(q(v) for v in campos.values()),
                      ', '.join('%s = excluded.%s' % (k, k) for k in campos)))

    sql.append('commit;')
    open(a.salida, 'w').write('\n'.join(sql) + '\n')
    print('Listo: %s' % a.salida)
    print('  %d precios, %d clientes, %d guías (despacho hasta N° %d, consignación hasta N° %d), %d productos de inventario'
          % (len(precios), n_cli, len(ids), maxnum['despacho'], maxnum['consignacion'], len(inv)))
    for x in avisos:
        print('  AVISO ' + x)


if __name__ == '__main__':
    main()
