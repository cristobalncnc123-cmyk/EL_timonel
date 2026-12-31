# Base de datos (Supabase) · El Timonel

Las apps Inventario, Punto de Venta y Guías comparten una sola base de datos.
Cada app se vende por separado. Si un negocio tiene más de una, se conectan solas.

| Archivo      | Qué es                                                        | Orden |
|--------------|---------------------------------------------------------------|-------|
| `nucleo.sql` | Negocios, licencias, seguridad por negocio. Migra lo que ya hay. | 1     |
| `pos.sql`    | Punto de venta: ventas, comprobante interno, cobro, anular, resumen. Fiado sin nombres repetidos (`fiado_nom_clave`, Caja 1.67): migración `fiado_sin_nombres_repetidos` APLICADA el 2026-12-29. Pagos de guías en la Caja (`caja_movs.motivo = 'guia'`, `pos_guia_buscar`, Caja 1.68): migración `pagos_de_guias` APLICADA el 2026-12-31 (pos_caja_datos, pos_caja_mov y pos_caja_mov_anular reenviadas enteras; demo_cargar parchada en su lugar). | 2     |
| `informe.sql` | Informe de ventas de la Caja: `pos_informe(p)` (solo lectura, admin con pase): totales, comparación con el periodo anterior, por día, hora, medio de pago, vendedor, caja, producto y familia (hasta 366 días). Va después de `pos.sql` y `seguridad.sql`. | 2b |
| `admin.sql`  | Panel de administración: operadores y funciones `op_*`.        | 3     |
| `inventario.sql` | Stock por movimientos (trigger `inv_mov_stock`).            | 4     |
| `guias.sql`  | Guías de despacho y consignación: clientes, listas de precios, guías, auditoría. | 5     |
| `pagos.sql` | Pagos a proveedores de la Caja (1.62): `proveedores.tope`, `prov_facturas` (facturas por pagar) y `prov_cheques` (cheques a fecha). RLS por negocio, sin delete. Va después de `inventario.sql`. | 5b |
| `seguridad.sql` | PIN comprobado en el servidor, pases, usuarios (va después de nucleo.sql). | 1b |
| `seguridad_estricta.sql` | Etapa 4: exige el pase, oculta `h` y no deja escribir `usuarios` directo. **Solo cuando todos los equipos están actualizados.** Si se repite otro script, aplicar este de nuevo al final. | 6 |
| `seguridad_admin.sql` | Reglas de administrador (Caja 1.66 e Inventario): las apps mandan el pase del PIN en el encabezado `x-pase`; solo un administrador crea o cambia `pos_botones`, `pos_promos`, `proveedores`, `prov_facturas` y `prov_cheques` (trigger `solo_admin`), y un empleado no crea productos ni cambia sus datos (`productos_admin`: deja como estaban nombre, código, precio, costo, etc.; el stock por movimientos y el vencimiento sí). `quien_escribe()`. Modo transición: `seguridad_ajustes.admin_estricto = false` (sin encabezado se acepta como antes); con `true` sin encabezado = empleado. Va al final (después de `seguridad_estricta.sql`). APLICADO el 2026-12-29 (migración `seguridad_admin`); `admin_estricto = true` desde el mismo día. | 7 |
| `sii.sql` | Boleta electrónica: `sii_config`, `sii_caf`, `sii_documentos`, `sii_envios`, `sii_tokens`. La app solo lee el estado (`sii_estado`, sin certificado ni CAF); escribe la Edge Function `sii` con las `sii_srv_*` (solo service_role). APLICADO en Supabase el 2026-12-14 (migraciones `sii_boleta_electronica` y `sii_nota_credito`: código de actividad `acteco`, nota de crédito 61 con `ref_id`, canal `boleta`/`dte` en `sii_envios`, `sii_srv_reservar_nc`, `sii_srv_nc_faltantes`). | 7 |
| `functions/admin-clientes/` | Edge Function que crea cuentas de clientes (usa la clave secreta, solo en el servidor). | — |
| `versiones.sql` | Aviso de versión nueva del Inventario: tabla `app_versiones` (app, compilación; la app solo lee) y `app_version_poner` (solo service_role, nunca baja el número). APLICADO en Supabase el 2026-12-15 (migración `app_versiones`). Además (2026-12-18, migración `apps_descarga`): carpeta privada `apps` de Storage (solo APK, 50 MB) y política `apps_inventario_bajar` (el APK del Inventario lo leen solo cuentas con licencia de Inventario vigente) para "Actualizar ahora". | 8 |
| `functions/version-app/` | Edge Function (publicada el 2026-12-15, verify_jwt = false): el workflow del Inventario manda su token OIDC de GitHub (`x-github-token`, audiencia `eltimonel-version`); la función revisa firma, repositorio y rama main y anota `run_number`. Con `?subir=1` entrega una URL firmada de Storage para subir el APK (el workflow la usa antes de anotar). Sin claves guardadas. Pruebas: `node tests/funciones/version.mjs`. | — |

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

## Administración desde el SQL Editor (lo mismo que hace el panel)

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

Revisión al empezar el turno siguiente (Caja 1.23, migración `pos_revision_caja`, APLICADA en Supabase el 2026-12-15):
columnas `pos_cierres.rev_t/rev_us/rev_us_nom/rev_esperado/rev_contado/rev_nota` y `pos_revisar(p)` (cualquier usuario con pase;
esperado = `pos_caja_efectivo`; si no cuadra exige nota; una vez por cierre, `repetido`). `pos_caja` devuelve en `ultimo` también
`id`, `us_nom` y los `rev_*` (la Caja pide la revisión si `ultimo.id` existe y `rev_t` es nulo).

## Panel de administración (aplicado el 2026-12-07)

Página: `admin/index.html` → https://cristobalncnc123-cmyk.github.io/EL_timonel/admin/
- `plataforma_admins(user_id)`: cuentas "operador" (tú). Ninguna app la puede leer ni escribir;
  se agrega una cuenta solo desde el SQL Editor:
  `insert into plataforma_admins (user_id) select id from auth.users where lower(email) = lower('…') on conflict do nothing;`
- `es_operador()`, `op_clientes()` (negocios + cuentas + licencias + uso), `op_alta(nombre, correo, modulos, vence)`,
  `op_licencia(negocio, modulo, vence, activa)`, `op_cuenta_cliente(user)`. Todas revisan `es_operador()`;
  `op_revisar()` es interna.
- Edge Function `admin-clientes` (verify_jwt = false; revisa la sesión ella misma con `es_operador()`):
  `crear` → `POST /auth/v1/admin/users` (cuenta confirmada) + `op_alta` con la sesión del operador; si el
  alta falla borra la cuenta recién creada. Si la cuenta ya existía, la usa sin cambiarle la contraseña.
  `clave` → cambia la contraseña de una cuenta de cliente. La clave secreta la pone Supabase en la función
  (`SUPABASE_SECRET_KEYS`, o la antigua `SUPABASE_SERVICE_ROLE_KEY`); nunca va en el repositorio ni en el navegador.
- Borrar clientes de prueba: `op_borrar_negocio(negocio, nombre_exacto)` borra todo el negocio (ventas, cierres,
  productos, usuarios con PIN, licencias…) y sus cuentas de `auth.users`. No borra negocios con `protegido = true`
  (`op_proteger(negocio, true|false)`; las apps no pueden cambiarlo). "Teobaldo Gallardo" quedó protegido.
- Pruebas: secciones 11 y 13 de `tests/sql/pruebas.sql`, `node tests/funciones/probar.mjs`, `node tests/admin/probar.js`.

## Ticket: logo, descuento y nota (aplicado el 2026-12-07)
- `negocios.logo`: imagen en data URL (máx. 300 KB, restricción `negocios_logo_largo`); la app la puede editar y llega en `mi_sesion`.
- `ventas.descuento` (pesos): `pos_cobrar` acepta `descuento` (0 ≤ descuento ≤ suma de productos) y `nota` (máx. 200
  caracteres). `total` ya viene con el descuento, así que resúmenes y cierres no cambian.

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

## Inventario (`inventario.sql`, correr después de `pos.sql`)

- `usuarios` y `familias` tienen clave por negocio: (`negocio_id`, `id`) y (`negocio_id`, `nombre`).
  Dos negocios pueden tener la familia "Bebidas" y su propio código de recuperación `__rec`.
- **El stock se mueve con movimientos.** Cuando una app sube un movimiento (entrada suma; salida y merma restan),
  el trigger `inv_mov_stock` cambia el stock del producto y le sube `u` para que los teléfonos lo bajen.
  Si la app reenvía el mismo movimiento con otra cantidad (junta varios "+1"), aplica solo la diferencia.
  Los movimientos que registran `pos_cobrar` y `pos_anular` no se aplican dos veces (esas funciones ya
  movieron el stock).
- Solo los negocios con la licencia de **Inventario** mueven el stock con movimientos (`inv_mov_stock` revisa
  `tiene_modulo('inventario')`; aplicado en Supabase el 2026-12-16, migración `inv_mov_stock_solo_con_licencia`).
  Ojo: si la licencia vence, los movimientos se guardan pero ya no cambian el stock.
- `inv_proteger_stock`: la app no puede reescribir el stock de un producto que ya existe (se ignora).
  Al crear un producto sí puede enviarlo.
- `productos.costo` (2026-12-17, migración `productos_costo`): lo que costó cada unidad, con IVA; 0 = sin costo. Lo escribe la ficha del Inventario.
- `inv_informe(p_dias)` (migración `inv_informe`): por producto `pri` (primer movimiento), `ult` (última venta) y `vendido` en los últimos
  `p_dias` (máx. 365). Venta = salida que no es ajuste (Caja, Guías, a mano) menos las anulaciones; no cuenta mermas. Lo usa el informe del Inventario.

## Más vendidos (Caja 1.32)

- `pos_mas_vendidos(p_dias, p_n)` (pos.sql, migración `pos_mas_vendidos`): los `p_n` productos (máx. 200) con más líneas de venta en los
  últimos `p_dias` (máx. 365), sin las ventas anuladas. Lo lee cualquier usuario del negocio; la Caja los muestra primero.

## Fiado (Caja 1.32, en pos.sql; aplicado el 2026-12-17 como migración `pos_fiado`)
- `ventas.medio` acepta `'fiado'`; `ventas.fiado` / `fiado_nom` = cliente. `caja_movs.motivo` acepta `'fiado'` (abono en efectivo).
- Tablas `fiado_clientes` (negocio_id, id, nom, tel, nota, tope ≥ 0, del, u) y `fiado_movs` (cargo | abono, monto, medio, venta_id, caja_mov, us, aut,
  anulado…). La app solo lee (RLS por negocio); escribe con funciones.
- `pos_cobrar` con `p.fiado = {cliente, nom, tel?, aut, aut_pase}`: crea el cliente si no existe y anota el cargo `v:<venta>`; devuelve `fiado.saldo`.
  `pos_anular` anula ese cargo. `pos_caja_mov_anular` no anula un abono de fiado.
- `fiado_saldos()`, `fiado_cliente_guardar(p)` (editar, tope y quitar: admin), `fiado_abonar(p)` (idempotente por id; en efectivo entra a la caja con
  `caja_movs` `f:<id>`), `fiado_abono_anular(p)` (admin; no si el abono ya está en un cierre). Pruebas: tests/sql/pruebas.sql sección 18.

## Descuentos autorizados

- `ventas.desc_aut` / `desc_aut_nom`: administrador que autorizó el descuento. `pos_cobrar` los llena solo si
  `desc_aut` (o el vendedor `us`) es un usuario administrador del negocio; si no, quedan vacíos (sin autorizar).
- `venta_items.pre_orig` / `pre_aut` / `pre_aut_nom` (Caja 1.30, migración `pos_precio_autorizado`): precio cambiado en el carro.
  `pos_cobrar` guarda el precio de antes (si es distinto) y el administrador que lo autorizó, con la misma regla del
  descuento: `pre_aut_pase` de un admin; sin pase, en modo transición el id `pre_aut` (o el vendedor si es admin); en estricto queda vacío.

## Guías de despacho (guias.sql, aplicado el 2026-12-09)

IVA exento (aplicado el 2026-12-15, migración `guias_iva_exento`): `guia_precios.exento`, `guia_items.exento`, `guias.exento`
(parte exenta del total, abono repartido en proporción). `guia_guardar` toma el exento del producto enlazado y, sin producto, el del
precio; `guia_lista` recibe `exento` (sin dato lo mantiene). Precios brutos: neto = round(afecto / 1,19).

App: `guias/index.html` → https://cristobalncnc123-cmyk.github.io/EL_timonel/guias/ (y APK `app.eltimonel.guias`).
Licencia `guias`. La app solo lee; todo cambio pasa por funciones que revisan licencia, usuario (PIN) y permisos:

| Función | Para qué |
|---------|----------|
| `guia_guardar(p)` | Crear o editar una guía `{id, editar, tipo, doc, us, abono, cliente:{id}\|{nom,rut,…}, items:[{lista,cod,cant}]}`. Los precios y el stock los pone la base; al editar se mantienen los precios originales. Idempotente por id |
| `guia_anular({id, us, mot})` | Anular (admin) y devolver el stock |
| `guia_pago({id, us, pagada})` | Consignación pagada / pendiente (admin) |
| `guia_cliente(p)` | Crear o editar cliente (un vendedor solo cambia dirección y teléfono) |
| `guia_lista(p)` | Producto de una lista de precios (admin). Si el cambio supera 30 % responde P0001 con hint `confirmar` |
| `guia_informe(desde, hasta)` | Salidas en unidades (packs × cantidad), máx. 93 días; no cuenta líneas de $1 o menos |

- Listas: `mayorista`, `oferta`, `retorno` (despacho) y `consignacion`, `retorno` (consignación). `pre` = `pu` × `pack`.
- Correlativos `guia_despacho` y `guia_consignacion` en `correlativos`.
- `guia_config`: datos del emisor que salen en la hoja (si están vacíos se usan los del negocio). La app la guarda con
  `POST guia_config?on_conflict=negocio_id` + `Prefer: resolution=merge-duplicates`. Ojo: el trigger `nucleo_sello`
  ignora cualquier UPDATE que no suba `u` (también desde el SQL Editor: poner `u = greatest(u + 1, ahora_ms())`).
- Si el negocio tiene Inventario, las guías de la lista mayorista enlazada (`pid`) descuentan stock.

### Traer los datos de la planilla antigua (Apps Script)
`herramientas/importar_guias_planilla.py planilla.xlsx salida.sql --negocio <id> --usuario admin=<id usuario> …`
genera un SQL repetible (no duplica: usa ids fijos y `on conflict`). La planilla y el SQL tienen datos de clientes:
**no van al repositorio** (es público). Avisos que corrige solo: fórmulas `=pack*pu` al revés, nombres guardados como
fórmula, detalles de auditoría que Sheets convirtió en fecha. El día del cambio definitivo se vuelve a generar y aplicar.
