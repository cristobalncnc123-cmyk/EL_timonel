#!/usr/bin/env python3
"""Prueba los scripts de supabase/ en un PostgreSQL local (sin internet).

Uso (desde la raíz):  python3 tests/sql/probar.py
Necesita psql y un PostgreSQL al que conectarse como superusuario.
Se configura con las variables normales de psql (PGHOST, PGPORT, PGUSER).
Crea y borra bases de datos temporales "timonel_prueba_*".
"""
import os, subprocess, sys

RAIZ = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SQL = os.path.join(RAIZ, "supabase")
AQUI = os.path.dirname(os.path.abspath(__file__))


def psql(base, *args, entrada=None):
    return subprocess.run(["psql", "-X", "-q", "-d", base, *args], input=entrada,
                          capture_output=True, text=True)


def archivo(base, ruta):
    r = psql(base, "-v", "ON_ERROR_STOP=1", "-f", ruta)
    if r.returncode != 0:
        raise RuntimeError(os.path.basename(ruta) + ": " + r.stderr.strip())
    return r.stderr


def base_nueva(nombre):
    psql("postgres", "-c", "drop database if exists " + nombre)
    psql("postgres", "-c", "create database " + nombre)
    archivo(nombre, os.path.join(AQUI, "supabase-simulado.sql"))


def resultados(texto):
    bien, mal = 0, []
    for l in texto.split("\n"):
        l = l.replace("psql:", "").strip()
        if "NOTICE:  OK" in l:
            bien += 1
        elif "NOTICE:  FALLA" in l or "ERROR:" in l:
            mal.append(l.split("NOTICE:  ")[-1])
    return bien, mal


def escenario(nombre, pasos):
    base = "timonel_prueba_" + nombre
    try:
        base_nueva(base)
        bien, mal = pasos(base)
    except RuntimeError as e:
        bien, mal = 0, ["ERROR " + str(e)]
    finally:
        psql("postgres", "-c", "drop database if exists " + base)
    print(("OK    " if not mal else "FALLA ") + nombre + ": " + str(bien) + " pruebas bien")
    for l in mal:
        print("      " + l)
    return not mal


def con_app_actual(base):
    archivo(base, os.path.join(AQUI, "app-actual.sql"))
    srv_p1 = psql(base, "-At", "-c", "select srv from productos where id = 'p1'").stdout.strip()
    for _ in range(2):  # dos veces: los scripts se pueden repetir sin daño
        archivo(base, os.path.join(SQL, "nucleo.sql"))
        archivo(base, os.path.join(SQL, "seguridad.sql"))
        archivo(base, os.path.join(SQL, "pos.sql"))
        archivo(base, os.path.join(SQL, "admin.sql"))
        archivo(base, os.path.join(SQL, "inventario.sql"))
        archivo(base, os.path.join(SQL, "guias.sql"))
    return resultados(psql(base, "-v", "srv_p1=" + srv_p1, "-f", os.path.join(AQUI, "pruebas.sql")).stderr)


def base_vacia(base):
    archivo(base, os.path.join(SQL, "nucleo.sql"))
    archivo(base, os.path.join(SQL, "seguridad.sql"))
    archivo(base, os.path.join(SQL, "pos.sql"))
    archivo(base, os.path.join(SQL, "inventario.sql"))
    r = psql(base, entrada="""
      select prueba.ok((select count(*) from negocios) = 0, 'base vacía: no inventa negocios');
      insert into auth.users (email) values ('nuevo@prueba.cl');
      select admin_alta_negocio('Nuevo', 'nuevo@prueba.cl', array['pos', 'inventario']);
      set role authenticated;
      select prueba.como('nuevo@prueba.cl');
      insert into productos (id, nom, pre, stock, min, u) values ('n1', 'Queso', 5000, 1.5, 0.5, 1);
      select prueba.ok((pos_cobrar('{"id":"x1","items":[{"pid":"n1","pre":8000,"cant":0.25}]}')->>'total')::numeric = 2000,
                       'base vacía: vender 0,25 kg a $8.000 = $2.000');
      select prueba.ok((select stock from productos where id = 'n1') = 1.25, 'base vacía: stock con decimales 1,5→1,25');
      select prueba.ok((select count(*) from movimientos where mot = 'venta') = 1, 'base vacía: movimiento registrado');
    """)
    return resultados(r.stderr)


def varias_cuentas(base):
    archivo(base, os.path.join(AQUI, "app-actual.sql"))
    psql(base, "-c", "insert into auth.users (email) values ('segunda@prueba.cl')")
    r = psql(base, "-v", "ON_ERROR_STOP=1", "-f", os.path.join(SQL, "nucleo.sql"))
    falla = r.returncode != 0 and "Escribe el correo" in r.stderr
    sigue = psql(base, "-At", "-c",
                 "select (select count(*) from pg_policies where policyname = 'equipo') = 4"
                 " and to_regclass('public.negocios') is null").stdout.strip() == "t"
    mal = []
    if not falla:
        mal.append("FALLA con varias cuentas debía pedir el correo")
    if not sigue:
        mal.append("FALLA al fallar debía dejar todo como estaba")
    return (2 - len(mal)), mal


def guias(base):
    for _ in range(2):  # dos veces: el script se puede repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql", "inventario.sql", "guias.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "guias.sql")).stderr)


def seguridad(base):
    for _ in range(2):  # dos veces: los scripts se pueden repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql", "inventario.sql", "guias.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "seguridad.sql")).stderr)


def estricta(base):
    todos = ("nucleo.sql", "seguridad.sql", "pos.sql", "admin.sql", "inventario.sql", "guias.sql")
    for f in todos + ("seguridad_estricta.sql",) + todos + ("seguridad_estricta.sql",):
        archivo(base, os.path.join(SQL, f))  # repetir todo después no vuelve a abrir la tabla usuarios
    return resultados(psql(base, "-f", os.path.join(AQUI, "estricta.sql")).stderr)


def sii(base):
    for _ in range(2):  # dos veces: el script se puede repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql", "sii.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "sii.sql")).stderr)


def versiones(base):
    psql(base, "-c", "do $$ begin if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if; end $$")
    for _ in range(2):  # dos veces: el script se puede repetir sin daño
        for f in ("nucleo.sql", "versiones.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "versiones.sql")).stderr)


def demo(base):
    for _ in range(2):  # dos veces: los scripts se pueden repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql", "admin.sql", "inventario.sql", "guias.sql", "informe.sql", "pagos.sql", "seguridad_admin.sql", "demo.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "demo.sql")).stderr)


def informe(base):
    for _ in range(2):  # dos veces: el script se puede repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql", "informe.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "informe.sql")).stderr)


def cajas(base):
    for f in ("nucleo.sql", "seguridad.sql", "pos.sql"):
        archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "cajas.sql")).stderr)


def promos(base):
    for _ in range(2):  # dos veces: el script se puede repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "promos.sql")).stderr)


def redondeo(base):
    for _ in range(2):  # dos veces: el script se puede repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "redondeo.sql")).stderr)


def devoluciones(base):
    for _ in range(2):  # dos veces: el script se puede repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql", "informe.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "devoluciones.sql")).stderr)


def pagos(base):
    for _ in range(2):  # dos veces: el script se puede repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql", "inventario.sql", "pagos.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "pagos.sql")).stderr)


def caja_chica(base):
    for _ in range(2):  # dos veces: el script se puede repetir sin daño
        for f in ("nucleo.sql", "seguridad.sql", "pos.sql"):
            archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "cajachica.sql")).stderr)


def guia_pago(base):
    todos = ("nucleo.sql", "seguridad.sql", "pos.sql", "admin.sql", "inventario.sql", "guias.sql")
    for f in todos + todos:  # dos veces: el script se puede repetir sin daño
        archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "guiapago.sql")).stderr)


def admin_reglas(base):
    todos = ("nucleo.sql", "seguridad.sql", "pos.sql", "admin.sql", "inventario.sql", "guias.sql", "pagos.sql", "seguridad_estricta.sql", "seguridad_admin.sql")
    for f in todos + todos:  # dos veces: el script se puede repetir sin daño
        archivo(base, os.path.join(SQL, f))
    return resultados(psql(base, "-f", os.path.join(AQUI, "admin_reglas.sql")).stderr)


def dos_cajas(base):
    """20 cobros al mismo tiempo sobre el mismo producto (varias cajas)."""
    from concurrent.futures import ThreadPoolExecutor
    archivo(base, os.path.join(SQL, "nucleo.sql"))
    archivo(base, os.path.join(SQL, "seguridad.sql"))
    archivo(base, os.path.join(SQL, "pos.sql"))
    archivo(base, os.path.join(SQL, "inventario.sql"))
    psql(base, entrada="""
      insert into auth.users (email) values ('caja@prueba.cl');
      select admin_alta_negocio('Cajas', 'caja@prueba.cl', array['pos', 'inventario']);
      insert into productos (id, nom, pre, stock, u, negocio_id) values ('c1', 'Bebida', 1000, 100, 1, (select id from negocios));
    """)

    def cobrar(i):
        return psql(base, "-At", entrada="set role authenticated; select prueba.como('caja@prueba.cl');"
                    " select pos_cobrar('{\"id\":\"c%d\",\"items\":[{\"pid\":\"c1\",\"pre\":1000,\"cant\":1}]}')->>'numero';" % i)

    with ThreadPoolExecutor(20) as ex:
        r = list(ex.map(cobrar, range(20)))
    errores = [x.stderr.strip() for x in r if "ERROR" in x.stderr]
    numeros = sorted(int(x.stdout.split()[-1]) for x in r if x.stdout.strip())
    stock = psql(base, "-At", "-c", "select stock from productos where id = 'c1'").stdout.strip()
    movs = psql(base, "-At", "-c", "select count(*) from movimientos where mot = 'venta'").stdout.strip()
    pruebas = [
        (not errores, "20 cobros simultáneos sin errores " + "; ".join(errores[:2])),
        (numeros == list(range(1, 21)), "números de comprobante 1 a 20, sin repetir ni saltar"),
        (stock == "80", "stock 100 → 80 (ningún descuento se pierde); quedó " + stock),
        (movs == "20", "20 movimientos de venta"),
    ]
    return sum(1 for b, _ in pruebas if b), ["FALLA " + n for b, n in pruebas if not b]


if __name__ == "__main__":
    ok = True
    ok &= escenario("con_app_actual", con_app_actual)
    ok &= escenario("base_vacia", base_vacia)
    ok &= escenario("varias_cuentas", varias_cuentas)
    ok &= escenario("dos_cajas", dos_cajas)
    ok &= escenario("guias", guias)
    ok &= escenario("informe", informe)
    ok &= escenario("seguridad", seguridad)
    ok &= escenario("cajas", cajas)
    ok &= escenario("promos", promos)
    ok &= escenario("devoluciones", devoluciones)
    ok &= escenario("redondeo", redondeo)
    ok &= escenario("pagos", pagos)
    ok &= escenario("caja_chica", caja_chica)
    ok &= escenario("guia_pago", guia_pago)
    ok &= escenario("admin_reglas", admin_reglas)
    ok &= escenario("estricta", estricta)
    ok &= escenario("sii", sii)
    ok &= escenario("versiones", versiones)
    ok &= escenario("demo", demo)
    print("\nTODO BIEN" if ok else "\nHAY FALLAS")
    sys.exit(0 if ok else 1)
