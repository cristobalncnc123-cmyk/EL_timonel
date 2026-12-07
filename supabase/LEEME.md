# Base de datos (Supabase) · El Timonel

Las apps Inventario, Punto de Venta y Guías comparten una sola base de datos.
Cada app se vende por separado. Si un negocio tiene más de una, se conectan solas.

| Archivo      | Qué es                                                        | Orden |
|--------------|---------------------------------------------------------------|-------|
| `nucleo.sql` | Negocios, licencias, seguridad por negocio. Migra lo que ya hay. | 1     |
| `pos.sql`    | Punto de venta: ventas, comprobante interno, cobro, anular, resumen. | 2     |

Cómo ejecutarlos: Supabase → **SQL Editor** → New query → pegar el archivo completo → **Run**.
Se pueden repetir sin daño. Si algo falla, no se aplica nada.

## Ideas clave

- **negocios / miembros / licencias**: cada cuenta de Supabase (Authentication → Users) pertenece
  a un negocio, y cada negocio tiene sus apps contratadas (`inventario`, `pos`, `guias`), con
  fecha de vencimiento opcional.
- Todas las tablas llevan `negocio_id`. RLS hace que cada negocio vea **solo lo suyo**. Si la app
  no envía `negocio_id`, se completa solo (así la app de inventario actual sigue funcionando).
- **El stock lo descuenta la base de datos** (`pos_cobrar`), no el teléfono. Dos cajas a la vez no se pisan.
- El comprobante es **interno, no tributario** (no es boleta del SII). Los números son correlativos
  por negocio (tabla `correlativos`), y se pueden reutilizar para las guías.

## Administración (solo tú, desde el SQL Editor)

```sql
-- Cliente nuevo (antes crea su cuenta en Authentication → Users → Add user)
select admin_alta_negocio('Minimarket Ejemplo', 'correo@cliente.cl', array['pos'], '2027-12-31');

-- Activar, renovar o cortar una app
select admin_licencia('<id del negocio>', 'pos', '2027-12-31', true);

-- Ver negocios y licencias
select n.nombre, l.modulo, l.vence, l.activa from negocios n join licencias l on l.negocio_id = n.id;
```

## Funciones que usan las apps

| Función | Para qué |
|---------|----------|
| `mi_sesion()` | Al iniciar sesión: datos del negocio y apps activas |
| `pos_cobrar(venta)` | Cobrar (descuenta stock si el negocio tiene Inventario) |
| `pos_anular(id, usuario, motivo)` | Anular una venta y devolver el stock |
| `pos_resumen(desde, hasta)` | Reporte del día o de un rango |
| `pos_caja()` | Lo que lleva el turno abierto (ventas desde el último cierre) y lo que quedó en caja |
| `pos_cerrar({id, fondo, contado, deja, us, us_nom, nota})` | Cierre de caja: guarda el cuadre en `pos_cierres` y marca `ventas.cierre_id`. Idempotente por id |

## Cierre de caja (aplicado el 2026-12-07)
Por turno, no por día: cada cierre toma todas las ventas con `cierre_id` vacío. Una venta que llega
tarde (sin internet) cae en el turno siguiente. Si se anula una venta de un turno ya cerrado, cuenta
como devolución (`anul_cierre_id`) en el turno en que se anuló. Esperado = fondo + efectivo − devoluciones
en efectivo; diferencia = contado − esperado. `pos_caja_datos` es interna (sin permiso para la app).

## productos.origen (aplicado el 2026-12-07)
`'caja'` = creado desde la venta rápida de la Caja. La app de inventario no lo envía, así que la marca se
conserva. La Caja avisa estos productos mientras no tengan stock.

## Pruebas

`python3 tests/sql/probar.py`: necesita un PostgreSQL local (variables `PGHOST`, `PGPORT`, `PGUSER`).
Simula Supabase y prueba la migración, el aislamiento entre negocios, el cobro, la anulación, el resumen,
las licencias vencidas y 20 cobros simultáneos.

## Notas del esquema real (revisado el 2026-12-07)

- `srv`, `u` y `t` son **milisegundos** (bigint). Las tablas nuevas siguen esa regla; solo `ventas.t` es fecha.
- `familias` tiene como clave `nombre` (no hay columna `id`). Los productos guardan la foto en `foto`.
- `nucleo.sql` **arregla `tm_sello`**: la versión anterior impedía guardar cualquier movimiento en
  Supabase (leía `new.u` en `movimientos`, que no tiene esa columna).

## Pendiente antes del segundo cliente

- La clave de `usuarios` es solo `id`, y la de `familias` es solo `nombre`. La fila `__rec` y nombres
  de familia como "Bebidas" se repetirían entre negocios. Cuando tenga el código de la app de inventario, se cambia a
  (`negocio_id`, `id`) junto con la app.
- La app de inventario todavía sube el stock completo ("gana el último"). Debe pasar a enviar
  ajustes (+/−) a una función en la base, como hace el POS.
