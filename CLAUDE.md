# El Timonel · Apps para negocios (repositorio único)

Guía para cualquier sesión de Claude Code. Léela antes de tocar código.

## El usuario
- Habla español (Chile); toda la interfaz y los mensajes van en español. Explica cada paso sin jerga
  y dile qué tiene que hacer él. Marca **El Timonel** (no mezclar con "Comercial Gallardo").
- Prueba en su celular y tablet Android, y quiere usar la caja también en PC. Lo que no se pueda
  probar aquí (cámara, compartir, impresora) dilo claramente.

## Idea
Apps **independientes que se venden por separado** y se conectan solas si el negocio tiene varias:
Inventario, Punto de venta (Caja) y Guías de despacho. No se hablan entre ellas: comparten
la base de datos Supabase (proyecto `gljfxzqadxgyqexvbtcz`). Cada negocio tiene licencias por módulo.

## Estructura
```
index.html, manifest…, icon-*.png  versión antigua (Google Sheets) publicada en GitHub Pages: NO tocar
pos/                 app de Caja (una página, sin dependencias). También es la versión web para PC:
                     https://cristobalncnc123-cmyk.github.io/EL_timonel/pos/
apps/pos/            envoltorio Android (Capacitor 7). El workflow copia pos/ a www/.
                     debug.keystore = firma fija de la Caja (no cambiar ni borrar)
.github/workflows/caja.yml   compila el APK (artefacto "caja-apk")
apps/caja-windows/    programa para Windows (Tauri 2, app.eltimonel.caja): www/index.html abre la Caja web
                     (GitHub Pages) y src-tauri/ da impresión directa (impresora.rs, winspool RAW), pantalla completa,
                     inicio con Windows (autostart) y una sola ventana. Se actualiza solo (carga la web).
.github/workflows/caja-windows.yml  compila el instalador NSIS en windows-latest (artefacto "caja-windows")
pos/sw.js            trabajador de la versión web: abre la Caja sin internet (primero red, si no la copia guardada;
                     solo archivos de pos/, nunca Supabase). Se registra solo en https y fuera del APK.
admin/               panel de administración (solo web, no va en el APK): dar de alta clientes,
                     licencias, contraseñas, borrar clientes de prueba (no los 🔒 protegidos).
                     https://cristobalncnc123-cmyk.github.io/EL_timonel/admin/
presentacion/        página pública para vender las apps (https://cristobalncnc123-cmyk.github.io/EL_timonel/presentacion/).
                     Contacto: constante CONTACTO {whatsapp, correo} al final (El Timonel: +56 9 3297 3931, eltimonel.app@gmail.com; vacía = "Muy pronto…"). Sin precios
                     ("Pide tu cotización"). Inventario: "se entrega al contratarla" (su repositorio es privado).
                     Fotos (pedido del usuario, 2026-12-19): portada con la Caja en PC + celular (`.escena`) y sección "Así se ven" (`#ver`: galería
                     por app, `[data-zoom]` abre la foto en grande en `#zoom`). Las fotos de presentacion/img/ las saca
                     `node herramientas/capturas/correr.js caja|guias|inventario [repo inventario]` (Supabase simulado de las pruebas + datos de
                     "Almacén Demo" en herramientas/capturas/<app>.js; JPEG, PC 1600 px, celular 780 px). Si cambias una pantalla, vuelve a sacarlas.
                     Capi (pedido del usuario, 2026-12-26): sección `#capi` (nav "Capi", imagen `img/capi-hola.webp` = marca/capi/sin-texto/hola-soy-capi.webp, 6 `.punto` en `.capi-hace`
                     y fotos capi-pc-datos, capi-cel-explica, capi-cel-consejo que saca `correr.js caja`). Si Capi aprende algo grande, súmalo ahí.
descargar/           página corta para bajar e instalar el APK nuevo (?app=caja|guias); la abre el aviso de versión nueva
ayuda/               instrucciones para clientes nuevos (16 pasos con índice). iPhone/iPad (#iphone): Caja y Guías desde Safari →
                     "Agregar a pantalla de inicio" (pos/ y guias/ tienen icono-180.png como apple-touch-icon); Inventario solo Android
                     (el usuario decidió mantener privado su repositorio, sin versión web). Si cambias un botón o menú de las apps, actualízalas;
                     tests/paginas/probar.js revisa que los nombres de botones citados existan en pos/ y guias/.
                     Descargas públicas con enlace fijo: cada workflow (solo desde main) sube a GitHub Releases
                     releases/download/<caja-android|guias-android|caja-windows|guias-windows>/ElTimonel-<Caja|Guias>[-Windows].<apk|exe>
tests/paginas/       pruebas de presentacion/ y ayuda/ (node tests/paginas/probar.js): anclas, enlaces, descargas = workflows,
                     contacto, sin desborde en celular
supabase/            nucleo.sql, seguridad.sql, pos.sql, informe.sql, admin.sql, inventario.sql, guias.sql y seguridad_estricta.sql (ya aplicados en Supabase, en ese orden) y LEEME.md
                     seguridad_admin.sql (reglas de administrador con el encabezado x-pase, Caja 1.66; va al final; APLICADO el 2026-12-29 y admin_estricto = true)
                     pagos.sql (pagos a proveedores, Caja 1.62; va después de inventario.sql; APLICADO en Supabase el 2026-12-28: migraciones pagos_proveedores y
                     pagos_proveedores_demo, que agregó los pagos a demo_cargar y las tablas a demo_vaciar / op_borrar_negocio sin reenviar las funciones enteras;
                     proveedores.entrega (Caja 1.63) con la migración proveedores_dias_llegada, también el 2026-12-28).
                     Caja chica y caja_movs.medio (Caja 1.64, pos.sql): migración caja_chica el 2026-12-28 (pos_caja_datos y demo_cargar/demo_vaciar/op_borrar_negocio
                     parchados en su lugar; pos_caja_mov y pos_caja_mov_anular reenviados enteros). «Otros» (Caja 1.65): migración medio_otros el 2026-12-28
                     (pos_caja_datos y demo_cargar parchados; pos_caja_mov reenviada entera)
supabase/functions/admin-clientes/  Edge Function (publicada) que crea cuentas con la clave secreta
supabase/functions/demo-entrar/  Edge Function de la demo pública ("Probar la demo"): sesión de la cuenta de demostración sin contraseña a la vista
guias/               app de Guías de despacho y consignación (una página; web en
                     https://cristobalncnc123-cmyk.github.io/EL_timonel/guias/)
apps/guias/          envoltorio Android (Capacitor 7, app.eltimonel.guias, su propio debug.keystore: no cambiar)
.github/workflows/guias.yml  compila el APK (artefacto "guias-apk")
apps/guias-windows/  programa para Windows (Tauri 2, app.eltimonel.guias.windows): www/index.html abre Guías web (GitHub Pages)
                     en su ventana, una sola ventana (single-instance), sin comandos propios (capabilities/guias.json = core:default); enlaces de afuera al navegador (enlaces.rs).
                     Imprimir (ventana de imprimir) y descargar el PDF van como en el navegador (probado en el PC por el usuario, 2026-12-14). Se actualiza solo.
.github/workflows/guias-windows.yml  compila el instalador NSIS (artefacto "guias-windows")
guias/sw.js          trabajador de Guías web: abre sin internet (igual que pos/sw.js; Guías 1.9). Prueba: pruebaSinInternet.
herramientas/importar_guias_planilla.py  pasa la planilla antigua de guías a SQL (los datos NO van al repo)
herramientas/iconos.py  dibuja los íconos (timón + nombre; Caja #4f46e5, Guías #0f766e, Inventario #c2410c):
                     python3 herramientas/iconos.py apps/pos/assets caja  (o apps/guias/assets guias)
marca/capi/          Capi, la mascota (la dibuja `python3 herramientas/capi.py`; poses nuevas en su lista S). No editar los archivos a mano: cambiar el script
tests/guias/         pruebas de Guías en Chromium con Supabase simulado (node tests/guias/probar.js)
tests/sql/           pruebas del SQL en PostgreSQL local (python3 tests/sql/probar.py;
                     si PostgreSQL corre en otro puerto: PGUSER/PGHOST/PGPORT)
tests/pos/           pruebas de la Caja en Chromium con Supabase simulado (node tests/pos/probar.js)
tests/admin/         pruebas del panel (node tests/admin/probar.js)
tests/funciones/     pruebas de la Edge Function con Node (node tests/funciones/probar.mjs)
supabase/versiones.sql + supabase/functions/version-app/  aviso de versión nueva del Inventario (aplicado/publicada el 2026-12-15):
                     GitHub Actions (token OIDC, sin claves) anota su compilación en `app_versiones`; pruebas: node tests/funciones/version.mjs
                     y tests/sql escenario "versiones"
                     Desde 2026-12-18 también sube el APK del Inventario a la carpeta privada `apps` de Storage (`?subir=1` da la URL
                     firmada; política `apps_inventario_bajar`: solo con licencia de Inventario) para "Actualizar ahora" en esa app
supabase/functions/_shared/sii/  núcleo de la boleta electrónica del SII (lo usa la función "sii")
supabase/functions/sii/  Edge Function "sii" (manejar.js + index.ts) y supabase/sii.sql: publicadas/aplicadas el 2026-12-14
tests/sii/           sus pruebas: cd tests/sii && npm install; luego node tests/sii/probar.mjs (necesita openssl,
                     xmllint, xmlsec1, python3-lxml; con DENO=/ruta/deno compara también con Deno). xsd/ = esquemas del SII.
                     node tests/sii/servidor.mjs: la función "sii" contra PostgreSQL local + SII simulado (revisa esquema y firmas)
```
La app de **inventario** (Capacitor, `app.eltimonel.inventario`) está en OTRO repositorio, privado:
`cristobalncnc123-cmyk/inventario` (`www/index.html`, su propio `debug.keystore` y workflow que compila el APK
al hacer push a main; pruebas: `node tests/probar.js`). Ver su CLAUDE.md.

## Base de datos (resumen; detalle en supabase/LEEME.md)
- `negocios`, `miembros` (cuenta → negocio), `licencias` (inventario | pos | guias).
- Todas las tablas llevan `negocio_id` (por defecto `mi_negocio()`) y RLS por negocio.
- `srv`, `u`, `t` en **milisegundos** (bigint), salvo `ventas.t` (fecha). Gana el `u` más reciente (`tm_sello`).
- El stock lo descuenta la base: `pos_cobrar` (idempotente por id de venta), `pos_anular`, `pos_resumen`.
- Cierre de caja: `pos_cierres`, `ventas.cierre_id`/`anul_cierre_id`, `pos_caja(p_caja)`, `pos_cerrar(p)`.
- `producto_codigos` (negocio_id, cod): otros códigos de un producto con `pre` y `cant` (unidades que descuenta); `pos_cobrar` usa `pack`.
  `pos_codigo_guardar` acepta licencia de Caja o de Inventario (la app de Inventario también los lee y los gestiona).
- Varias cajas: `pos_cajas` (solo lectura; se escribe con `pos_caja_guardar`, admin). `ventas.caja`, `ventas.anul_caja`
  (donde se anuló: de ahí sale la devolución), `pos_cierres.caja`/`caja_nom`. La caja `'principal'` (se muestra "Caja 1")
  tiene las ventas antiguas y las de apps que no envían caja. Cada caja tiene su turno y cierre; `pos_caja` devuelve
  además `cajas` (turno abierto de todas, para el admin) y `por_vendedor`.
- `productos.costo` (costo con IVA, 0 = sin costo; lo escribe la ficha del Inventario) e `inv_informe(p_dias)` (informe del Inventario,
  inventario.sql; tests/sql sección 16 de pruebas.sql).
- IVA (19 %, incluido en los precios): `productos.exento` (p. ej. cigarros), `venta_items.exento` y `ventas.exento`
  (monto exento de la venta, con el descuento repartido en proporción). `pos_cobrar` toma `exento` del producto (o del
  ítem si no tiene pid); `pos_resumen` y `pos_caja_datos` devuelven `exento`. Neto = round(afecto / 1,19).
- Comprobantes **internos** con correlativo por negocio; boleta electrónica SII en preparación (ver "Boleta electrónica SII").
- Administración: panel `admin/` para cuentas en `plataforma_admins` (funciones `op_*` + Edge Function
  `admin-clientes`); por SQL Editor siguen `admin_alta_negocio(...)`, `admin_licencia(...)`.
- `usuarios` y `familias` tienen clave por negocio: (negocio_id, id) y (negocio_id, nombre). Las apps suben con
  `on_conflict=negocio_id,id` / `negocio_id,nombre`.
- **Stock por movimientos** (inventario.sql): un movimiento que sube una app (rol authenticated) suma/resta al stock
  (trigger `inv_mov_stock`; si se reenvía con otra cantidad aplica solo la diferencia; sube `u`). Los movimientos de
  `pos_cobrar`/`pos_anular` NO se aplican ahí (esas funciones ya movieron el stock). La app no puede cambiar el stock
  de un producto existente (`inv_proteger_stock` lo ignora); al crear un producto sí lo envía.
- Cambios de SQL: agrégalos a los scripts (idempotentes), con pruebas, y aplícalos con cuidado.

## Caja (pos/index.html)
Cuenta del negocio (solo se guarda el refresh token) → usuario con PIN (`h = sha256("id:pin")`, mismos
usuarios que el inventario) → venta. Buscador + pistola USB (código + Enter) + cámara: en el APK lector nativo ML Kit
(`@capacitor-mlkit/barcode-scanning`, cámara detrás de la página transparente, clase `cam-nativo`); en navegador
BarcodeDetector o ZXing sobre la franja central. Filtro común: solo formatos de productos, dígito verificador
EAN/UPC, 2 lecturas iguales (3 en Code128/39/ITF-14) y no repite si el código sigue frente a la cámara
(pruebas con cámara simulada: tests/pos/camara/generar.py), botones rápidos (`pos_botones`, los configura un admin), cobro con vuelto, comprobante
(compartir como imagen PNG o PDF de 80 mm dibujados en canvas, mismo diseño que en pantalla; en la app
Android con los complementos Filesystem + Share; en PC se descarga; imprimir solo en PC), cola de ventas sin internet, ventas del día, anulación (admin) y cierre de caja por turno
(`pos_caja`/`pos_cerrar`, cuadre de efectivo, comprobante del cierre e historial).
Pantalla de ingreso (Caja 1.37 y Guías 1.16, pedido del usuario: "con más cuidado y con el soporte listo"): `#pLogin.ingreso` (fondo degradado,
`.ing-cab`: logo `.ing-logo`, "El Timonel" `.ing-marca`, `h1` con el nombre de la app) y bajo la tarjeta `.soporte` (`#lSoporte`; también `#bSoporte`
en `pBloqueo`) que llena `pintarSoporte()`: WhatsApp `SOPORTE.wsp` con mensaje listo (app + `versionTxt()`), Instrucciones (ayuda/) y versión + correo.
Mismo bloque en las tres apps (Inventario: `#gSoporte` en `ovGate`): si cambias uno, cambia los otros. Prueba: `pruebaIngresoSoporte`.
Primeros pasos (Caja 1.37, pedido del usuario: "la primera vez guiada"; solo admin): tarjeta `#iGuia` arriba de los botones del Inicio (`pintarGuia`,
`pasosGuia`): Datos del comprobante (nombre + RUT o dirección), Agrega tus productos, Crea a tus vendedores (saltable "Atiendo solo yo"), Elige la impresora
(solo Windows, saltable) y Haz una venta de prueba (marca `venta` al registrar una venta, o hay más vendidos). Cada paso se marca solo con datos reales y
abre su ventana (`[data-paso]`; ojo: `data-gp` es de la lista de Productos). `pos.guia.v1` = {oculto, fin, venta, salto}. Todo hecho → "¡Todo listo!" una vez;
✕ oculta (con confirmación); Menú → Administración "Primeros pasos" (`mGuia`) los vuelve a mostrar. Prueba: `pruebaPrimerosPasos`.
Pantallas vacías (Caja 1.38, Guías 1.17 e Inventario, pedido del usuario): `vacioX(ícono, título, texto, [[id, botón, principal?]])` dentro de `.vacio`
(Inventario: `.empty`) con círculo `.vx-ic`, `.vx-t`, `.vx-tx` y botones `.vx-bot` que llevan al siguiente paso. Caja: venta (`pAgregar`, `pRapida`), Ventas del día
(`dVender`), Botones rápidos (`bPrimero`), Productos (`gpPrimero`), Fiado (`fdCrear`), cierres, informe, stock, etiquetas. Guías: Nueva guía (`nIrPrecios`), Historial
(`hHacer`, `hSinFiltro`, `hBuscarN`), Clientes (`clPrimero`), Precios (`prPrimero`), Informe. Las listas enlazan solo `button[data-i]` (no los botones de la pantalla vacía).
Tablet y PC (revisión Caja 1.39 / Guías 1.18, pedido del usuario): productos de la Caja una por fila solo hasta 560 px; de 561 a 820 px tarjetas en cuadrícula
(`minmax(170px,1fr)`); carro de 440 px desde 1500 px; informe en una columna bajo 900 px; `.etq-lista` alto máximo `min(22em,38vh)`. Guías: Usuarios con el diseño de
la Caja (`.lista.tarj`, `.item.us`, `i.ini`, `pill gris` "tú", PIN en `.dos-col`, ventana `ancha ed-v`) y botones con `ico()` (`i-lapiz`, `pdf`, `imprimir`, `respaldo`…),
sin emojis en botones ni títulos (los ✔ de los avisos y el teclado del PIN quedan). Prueba: `pruebaPantallaAncha` en las dos.
Mismo diseño en las tres: si cambias uno, cambia los otros. Prueba: `pruebaPantallasVacias` (Caja, Guías e Inventario).
Cuenta de demostración (`supabase/demo.sql`, aplicada en Supabase como migración `cuenta_demostracion` el 2026-12-19): `negocios.demo`; `demo_cargar(neg)` llena
"Almacén Demo" (32 productos, usuarios Carolina 1234 admin, Pedro 1111 y Javiera 2222, 30 días de ventas con cierres revisados, fiado, ingresos de stock y Guías
con clientes, precios y 22 guías; el turno de hoy queda abierto) y `demo_vaciar(neg)` (solo si `demo`). Panel: Gestionar → "Usar como demostración"
(`op_demo_marcar(neg, nombre exacto)`, no en negocios 🔒) y "Reiniciar la demostración" (`op_demo_reiniciar`, pone las fechas al día). Pruebas: tests/sql escenario "demo"
y tests/admin. `op_borrar_negocio` borra también fiado, caja_movs, sii_*, cajas, promociones, códigos, Guías, auditoría y pases.
**Regla: cada función nueva de las apps trae su ejemplo en `demo_cargar`** (p. ej. las 3 promociones de muestra) y su tabla en `demo_vaciar` y en `op_borrar_negocio`.
Demo pública (pedido del usuario, 2026-12-20): reinicio cada noche con pg_cron (`demo_reiniciar_todas()`, tarea `demo-reiniciar` 07:15 UTC); `usuario_guardar` no deja
cambiar a demo-adm/demo-ped/demo-jav en un negocio demo. Edge Function `demo-entrar` (verify_jwt = false; manejar.js, pruebas `node tests/funciones/demo.mjs`): busca el
negocio con `demo`, su cuenta (miembros) y entra con una contraseña = HMAC de la clave secreta y el id (si un visitante la cambió, la repone con la API de administración).
Caja 1.41 y Guías 1.21: `?demo=1` → `iniciarDemo`/`entrarDemo` (`ses.demo`, se conserva al renovar el token; una cuenta real abierta no se cambia), `#pinDemo` (días que quedan
y PIN de muestra), Menú sin "Cerrar sesión en todos" ni Integración SII ("Salir de la demostración"). **15 días por equipo** (`DEMO_DIAS`, `pos.demo.v1`/`guias.demo.v1` = {ini}):
después `demoFin()` (pBloqueo "Tu prueba terminó", `#demoWsp` WhatsApp para contratar, `#demoCuenta`). Borrando los datos del navegador se vuelve a empezar (no hay cuentas por visitante).
Presentación: botón "▶ Probar la demo" y sección `#demo` (`#demoCaja` ../pos/?demo=1, `#demoGuias` ../guias/?demo=1). Pruebas: `pruebaDemo` (tests/pos y tests/guias).
Al abrir la app (`iniciar`) SIEMPRE se pide primero quién atiende + PIN (pedido del usuario, Caja 1.23: se borra `pos.usr.v1`);
Inicio (`pInicio`, `pintarInicio`): después del PIN (si el carro tiene productos va directo a la venta) se ven
botones grandes (solo lo del día a día): 🛒 Vender (o "Seguir con la venta"), 💵 Ingreso, 💸 Egreso, Ventas del día, Cierre,
Productos (admin), Stock por completar (si hay), Cambiar de usuario. La configuración (Usuarios, Cajas, Botones rápidos, Impresora y
cajón, Abrir cajón, Datos del comprobante, cerrar sesión) va en el Menú ☰ bajo "Administración".
🏠 (`hInicio`) y Menú → Inicio vuelven; desde el Inicio el Menú ofrece Vender. La pistola en el Inicio pasa a la venta con el código.
Pruebas: el ayudante `pin()` entra a Vender y `recargarVenta(page, nombre?)` recarga, pone el PIN (`PINES`) y entra; `pruebaInicio` prueba el Inicio.
Diseño (Caja 1.23): íconos SVG propios (`<symbol id="i-…">`, `ico(n)`) en vez de emojis en encabezado, Inicio y venta; `nomCabecera(el)`
("Negocio · Caja" en dos líneas en el celular), `pintarUsuarioCab()` (chip con la inicial, `data-ini`), tonos `.t-verde/.t-rojo/…` en el Inicio.
Ventas del día y Cierre (1.23): `ventana(html, 'ancha')` (760 px), `resumenHero(r)` (tarjeta `.resumen.hero`: total, N° de ventas, chip por
medio de pago, anuladas/devoluciones), `ivaResumenHTML` como tabla `.filas`, cuadre del efectivo en `.cuadre-caja` (#kCuadre: filas Fondo /
+ ventas / ± movimientos / = debería haber / Contado y sello de color Cuadra/Sobran/Faltan), lista `.lista-ventas.lv` (hora, N°, pastilla
"Anulada", medio · vendedor · boleta). Las pruebas leen textos como "debería haber $X", "Sobran $X", "🧾 Boleta 1 · NC 1": mantenlos.
Fotos: `FOTOS=1` (capturas sin animaciones; incluye cel-6-ventas, cel-7-cierre, cel-8-cuadre, cierre-0-arriba).
Menú (1.23): ventana `menu-v` con cabecera (inicial, nombre, rol · caja, ✕ `.menu-cab .ib`), secciones Día a día (`.menu-grid`), Administración,
Este equipo y Cuenta (`.menu-lista`); cada ítem `it(id, icono, nombre, detalle, tono)` → `button.mi`. Los ids (`mVentas`, `mCierre`, …) no cambian.
Los nombres van sin emojis: ayuda/ los cita igual (tests/paginas busca "'Usuarios'", etc.). Comprobante de venta (`verComprobante`): ventana
`ancha comp-v` en dos columnas (`.comp-lado`: estado `.comp-est`, Total y Vuelto `.comp-montos`, avisos, Nueva venta + Imagen/PDF/Imprimir;
`.comp-papel`: el ticket como papel). En el celular una columna con los botones fijos abajo (sticky). Con una ventana abierta el aviso (`#toast`)
va arriba en el celular y abajo en el PC.
Cobro (1.23, `abrirCobro`, ventana `cobro-v`): tarjeta `.cobro-tot` (total `#cTot.grande` + artículos), medios con íconos (`.cobro-medios`,
`[data-m]`), recibido grande, billetes en pastillas ("Exacto" primero; en el celular solo 3 sugeridos) y `#cVuelto` como tarjeta `.vu bien/mal`.
Aviso de versión nueva (pedido del usuario, Caja 1.24; `revisarVersion`, al abrir y cada 30 min): APK → `COMPILACION` (caja.yml cambia el 0
por `github.run_number`) contra "compilación N" de las notas de la descarga pública (`REL_API`, api.github.com); web/Windows → huella del texto de
la página publicada contra la primera que vio (`verBase`). `#avisoVer` (Descargar = abre en el navegador `descargar/?app=caja|guias` (`DESCARGA_URL`: botón del APK + pasos para instalar; el APK directo dejaba
el navegador pegado en "Descargando…", 2026-12-17) / Actualizar = recargar; "Más tarde" 12 h por
versión en `pos.verdesc.v1`). Pruebas: `pruebaVersion` (`__probarVersion`, `__compilacionPrueba`).
Actualizar dentro de la app (Caja 1.34 y Guías 1.15, pedido del usuario): en el APK con los complementos `@capacitor/file-transfer` y
`@capawesome-team/capacitor-file-opener` (`puedeActualizarSola()`) el aviso dice "Actualizar ahora" → `actualizarApp`: baja `APK_URL` (release) a
CACHE con avance en % (`#avTx`) y abre el instalador de Android (`FileOpener.openFile`, mimeType APK; caja.yml/guias.yml agregan el permiso
`REQUEST_INSTALL_PACKAGES` al manifiesto). Si falla: "Reintentar" + enlace "Navegador" (`#avNav` → `DESCARGA_URL`). Un APK sin esos complementos
(1.33 / 1.14 o anterior) sigue con "Descargar". Prueba: `pruebaActualizarSola` (complementos simulados; en un teléfono real no se puede probar aquí).
Informe de ventas (Caja 1.25, pedido del usuario; solo admin, necesita internet): Menú → Administración "Informe de ventas" (`mInforme`)
e Inicio (`iInforme`) → `abrirInforme` (ventana `inf-v`, 960 px). Periodos `PERIODOS` (hoy, ayer, 7, 30, mes, mesant, otro con #iDesde/#iHasta),
caja `#iCaja` (si hay varias). Pide `pos_informe` (supabase/informe.sql, hora del negocio, máx. 366 días; devuelve totales, `anterior`,
por_dia, por_hora, por_medio, por_vendedor, por_caja, productos (top 300 por pid con el nombre actual), por_familia). `pintarInforme`: tarjetas
`.inf-kpi` (total con ▲/▼ frente al periodo anterior, ventas, promedio, unidades), gráficos de barras SVG propios (`barrasSVG`, un color,
tooltip `#iTip` con `data-tip`, tabla en `<details>`), barras horizontales (`barrasLista`), productos top 10 (Por monto / Por unidades, "Ver los N").
"Descargar planilla" (`csvInforme`, `;` y BOM; `compartirArchivo`). Pruebas: `pruebaInforme` (tests/pos) y tests/sql escenario "informe".
Respaldo de datos (Caja 1.26, pedido del usuario; solo admin): Menú → Administración "Respaldo de datos" (`mRespaldo`, `abrirRespaldo`).
`hacerRespaldo` lee por REST todas las tablas de `RESP_TABLAS` (por partes de 1000 con orden único; usuarios con `rpc:usuario_lista`,
sin `h`; quita `negocio_id` y `logo`; una tabla sin permiso se salta y se anota en el Resumen) y arma un .xlsx propio (`libroXLSX`: hojas con
inlineStr, encabezado en negrita y fijo; `zip` con deflate por CompressionStream o sin comprimir; `crc32`). Nunca PIN, pases, certificado ni CAF.
Automático (`pos.resp.v1` = {cada: dia|semana|mes|nunca, t, filas, hojas}; `respToca()` → 'nuevo' | 'toca' | ''): en el PC/Windows
(`esPC() || escritorio()`) `respaldoAutomatico()` después del PIN de un admin lo descarga solo cuando toca (la primera vez no: la pide el admin);
en el celular/tablet sale el botón `#iRespaldo` ("Hacer un respaldo" / "Respaldo pendiente · Último: hace N días") en el Inicio.
Pruebas: `pruebaRespaldo` (abre la planilla con openpyxl: tests/pos/leer_xlsx.py).
Carro (`agregarItem`, Caja 1.27, pedido del usuario): lo mismo otra vez suma en la misma línea: mismo `pid` (o ambos sin producto, como un botón
rápido de pan sin stock), mismo nombre, precio, pack y unidad; si algo cambia va en otra línea.
Stock (Caja 1.28, pedido del usuario; solo admin y solo con la licencia de Inventario: `puedeStock()`): Inicio `#iInv` y Menú `#mInv` →
`abrirInvStock(q)` (lista `.lista-ventas.lp`, buscador `#sbQ` donde la pistola + Enter abre el producto, filtros `#sbFil` Todos / Sin stock /
Bajo el mínimo (Caja 1.29: `bajoMinimo` = stock ≤ `min`, la regla de la app de Inventario; `stockBajo()`), "Compartir lista para el pedido"
(`#sbPedido`, `listaPedido` → `compartirTexto`: Share en el APK / navigator.share en el celular / copia en el PC)). El Inicio marca `#iInv`
("N productos bajo el mínimo", `aviso-i`) y lo abre en ese filtro. En `moverStock` el campo `#msMin` ("Avisar cuando queden") guarda `min`
con `guardarProducto` (solo, o junto con el movimiento) → `moverStock(p, modo)`: "Ingresar mercadería" (entrada, `MOT_ENTRADA`) o "Corregir (conteo)" (número real:
compara con `stockNube` justo al guardar → entrada "Ajuste" o merma con motivo `MOT_MERMA`, nota "Conteo: había X, se contaron Y"). Se guarda en
`movimientos` igual que la app de Inventario (us = nombre) y el trigger `inv_mov_stock` mueve el stock (solo con licencia de Inventario).
Escanear otro código en la cantidad abre ese producto. Necesita internet. "Stock por completar" abre `moverStock`. Prueba: `pruebaStock`.
Cambiar el precio en el carro (Caja 1.30, pedido del usuario; `editarItem`): un vendedor necesita el PIN de un admin (recuadro `#eAut`, igual
que el descuento: 3 intentos y 30 s); la línea guarda `pre_orig`, `pre_aut`, `pre_aut_nom`, `pre_aut_pase` (volver al precio de antes los borra;
si se cambia otra vez se autoriza de nuevo) y el carro muestra el precio de antes tachado (`.pre-antes`). Casilla `#eFijar` "Guardar este precio
en el producto" (solo con producto, sin pack y con el mismo nombre): `guardarProducto(pid, {pre})`, necesita internet. `pos_cobrar` guarda
`venta_items.pre_orig/pre_aut/pre_aut_nom`; `verVenta` muestra "precio cambiado de $X a $Y · autorizado por …" o "⚠ sin autorización" (no sale
en el comprobante del cliente). Prueba: `pruebaPrecioAutorizado` y tests/sql (pruebas, seguridad, estricta).
Todas las cajas (Caja 1.31, pedido del usuario: revisarlas desde el celular; solo admin, necesita internet): Inicio `#iTodas` (si hay más de una caja)
y Menú `#mTodas` → `abrirTodasCajas` (pide `pos_caja` de cada caja: lista `.lv.tc` con turno, ventas, efectivo `en_caja`, vendedores y último cierre;
total `#tcTotal`) → `verCajaTurno(d)`: resumen, efectivo (`#tcEfe`), por vendedor, `movsHTML(a, true)` (solo mirar, sin anular), comprobantes del
turno (`#tcVentas`: ventas `caja=eq.X&cierre_id=is.null`; `verVenta(v, null, volverA)` vuelve ahí) y "Cierres anteriores" (`#tcCierres`).
No cierra otra caja. `abrirCierres(filtro)`: undefined = esta caja, true = todas, 'id' = esa caja (botones `#kFiltro` data-v="1"/"0" y data-k);
`verCierre(c, recien, filtro)` vuelve al mismo filtro. Prueba: `pruebaTodasCajas` (en celular).
Venta en espera (Caja 1.32, pedido del usuario): botón `#cEspera` en el carro → `dejarEnEspera` (nombre opcional `#esNom`) guarda el carro en
`enEspera` (`pos.espera.v1`, solo en este equipo, máx. `ESPERA_MAX` = 9) y lo vacía; `#zEspera` (arriba del carro) lista las ventas en espera:
tocar = `retomarEspera` (si había otra venta a medias, se intercambian), ✕ = quitar con confirmación. `#mCant` y el Inicio (`iVender`) dicen
"N en espera". No se cobra ni mueve stock hasta cobrarla. Prueba: `pruebaEspera`.
Más vendidos (Caja 1.32): `pos_mas_vendidos(p_dias, p_n)` (pos.sql; líneas de venta no anuladas, por N° de ventas) → `masVendidos`
(`pos.masv.v1`, cada 30 min en `cargarDatos`). `rangoVentas()`: sin buscar, los más vendidos van primero dentro de cada familia; en "Todas"
(con más de `MAS_VENDIDOS_N` = 12 productos) sale arriba el grupo `.grupo.top` "Más vendidos" (`topVendidos`, mínimo 3). Prueba: `pruebaMasVendidos`.
Tamaño de letra (Caja 1.32): Menú → Este equipo `#mLetra` → `abrirLetra` (`#lzOp`: normal 16 px / grande 18 / muy 20, `pos.letra.v1`,
`data-letra` en `<html>`, lo aplica `aplicarTema`). Todo está en em. Prueba: `pruebaLetra` (celular, sin desbordar).
Tema (Caja 1.33 y Guías 1.14, pedido del usuario: modo oscuro): Menú → Este equipo `#mTema` "Tema" → `abrirTema` (`#tmOp`: Automático / Claro / Oscuro,
`TEMAS`, `temaAct()`; `pos.tema.v1` / `guias.tema.v1` = 'claro' | 'oscuro', sin valor = automático). Automático sigue a `prefers-color-scheme`
y cambia solo (`osc.addEventListener('change')`). Colores oscuros en `[data-tema=oscuro]`. Prueba: `pruebaTema` (Caja y Guías).
Las pruebas con `OSCURO=1` corren todo con el equipo en oscuro (fotos en `capturas-oscuro/`): sirve para revisar pantallas nuevas.
Fiado (Caja 1.32, pedido del usuario; lista de clientes propia, no la de Guías): medio `fiado` en el cobro (`#zFiado`: buscar `#fiQ`/`#fiL`, crear
"＋ Cliente nuevo" con teléfono, `#fiTope` avisa el saldo y si pasa el tope). Un vendedor necesita el PIN de un admin (`#cAutTit` "Autorización del fiado",
también si pasa el tope; un admin vende sin PIN). `venta.fiado = {cliente, nom, tel?, aut, aut_nom, aut_pase}`; el ticket muestra Cliente y "Total que
debe". Base (pos.sql, migración `pos_fiado` aplicada el 2026-12-17): `fiado_clientes` (nom, tel, nota, tope, del) y `fiado_movs` (cargo `v:<venta>` que
crea `pos_cobrar` / abono; `pos_anular` anula el cargo), `fiado_saldos()`, `fiado_cliente_guardar(p)` (editar/tope/quitar: admin; quitar solo con saldo 0),
`fiado_abonar(p)` (idempotente, no más que el saldo; en efectivo crea `caja_movs` `f:<id>` motivo 'fiado', que no se anula desde la caja) y
`fiado_abono_anular(p)` (admin, no si ya está en un cierre). Caja: `fiado` (`pos.fiado.v1`, `cargarFiado` cada 30 min + ventas en cola), Inicio `#iFiado`
y Menú `#mFiado` → `abrirFiado` (`#fdLista`) → `verClienteFiado` (`#fcSaldo`, `#fcAbono` → `abonarFiado`, `#fcCompartir`/`#fcWsp` estado de cuenta,
`#fcEditar` → `editarClienteFiado`, movimientos `#fcMovs`, anular abono `[data-anab]`). Pruebas: `pruebaFiado` y tests/sql sección 18.
Sin clientes del fiado repetidos (Caja 1.67, pedido del usuario, 2026-12-29: "que no ingresen 2 clientes con el mismo nombre"): los nombres se comparan como clave sin mayúsculas, tildes,
espacios ni signos (`fiadoClave` en la Caja = `fiado_nom_clave(t)` en pos.sql). Cobro: el que se llama igual va primero en `#fiL`, `#fiYa` "Ya está en el fiado como «…»" y no sale `#fiNuevo`.
Ficha (`editarClienteFiado`): `#feAviso` "Ya hay un cliente del fiado llamado X (debe $Y)…" + `#feVerOtro` (sin llamar a la base). Base: `fiado_cliente_guardar` lo rechaza (23505, "agrégale el
apellido o un apodo"); `pos_cobrar` con un cliente nuevo (creado sin internet en otra caja) que ya existe con ese nombre anota la deuda al que ya existía, y la Caja lo junta (`fiadoUnir`: la cola y
la lista local pasan al id de la base). Migración `fiado_sin_nombres_repetidos` APLICADA el 2026-12-29 (sin repetidos en la base a esa fecha; pos_cobrar parchado en su lugar, fiado_cliente_guardar
reenviada entera). Guías no cambia (allí un mismo nombre puede ser otra sucursal). Pruebas: `pruebaFiadoSinRepetir` (foto fiado-6-ya-existe) y tests/sql pruebas.sql (fiado).
Detalle del fiado (Caja 1.67, pedido del usuario, 2026-12-31: "qué productos ha pedido, con fecha de compra"): `verClienteFiado` pide los productos de cada compra (`fiadoDetalle`: `ventas?id=in.(…)` con
`venta_items`, hasta 80; sin internet sale sin ellos) y los muestra bajo cada compra (`.fd-prods`). Casilla `#fcDet` "Enviar con los productos y la fecha de cada compra" (`pos.fiadodet.v1`, marcada por
defecto): `estadoCuentaTxt(c, movs, det)` manda "Detalle de lo que debe:" = los movimientos desde la última vez que quedó en $0 (`fiadoLoQueDebe`; máx. 40), cada compra con fecha dd-mm-aaaa, N°, total y
sus productos (cant × nombre: subtotal, "devolvió N"), y los abonos; sin deuda, las últimas compras. Sin la casilla, el texto corto de antes. Sin cambios en la base. Prueba: en `pruebaFiado` (foto fiado-7-detalle).
Pago de guías / ventas en terreno (Caja 1.68, pedido del usuario, 2026-12-31: "ingresar las ventas a terreno… en débito o efectivo… enlazar eso con un número de guía"; elegido: la consignación
pagada completa queda «Pagada» en Guías, medios efectivo/débito/crédito/transferencia, cualquier usuario). Ingreso (`abrirMov('ingreso'[, 'guia'])`) → `#mvMot` «Ingreso de efectivo» | «Pago de guía»
(`#mvTit`): `#mvGTipo [data-gt]` despacho | consignacion, `#mvGNum` (busca con `pos_guia_buscar` → `#mvGInfo`: cliente, total, ya ingresado, falta; llena `#mvMonto` con lo que falta si no se escribió otro),
`#mvGVer` «Por cobrar» → `#mvGL [data-gi]`, `#mvGCliZ`/`#mvGCli` (negocio sin Guías), `#mvGMedio [data-gm]` (`GUIA_MEDIOS`, `#mvGMedioAv`). No deja pagar de más, una anulada, una que no existe ni una
consignación ya marcada pagada; sin internet va a la cola con `sin_red`. Imprime en Windows un comprobante con "Firma de quien entrega". Base (pos.sql): `caja_movs.motivo` 'guia' (ingreso), `medio`
caja | debito | credito | transferencia, `guia_id`/`guia_tipo`/`guia_num`/`guia_cli`; `pos_caja_mov` revisa la guía (record + execute: guias.sql va después) y al completar una consignación pone `pago = 'pagada'`
+ auditoría CONSIGNACION_PAGADA; `pos_caja_mov_anular` la reabre (CONSIGNACION_REABIERTA) y ya no exige efectivo al anular un ingreso que no fue en efectivo; `pos_guia_buscar(p)` ({tipo, numero} → guía con
pagado/falta/pagos; {} → lista por cobrar: consignaciones pendientes y despachos de 14 días). `pos_caja_datos`: el efectivo de las guías va en `ingresos` (cuadre) y además `guias`, `guias_debito`,
`guias_credito`, `guias_transf`, `guias_l`; `fuera` ya no los incluye. Cierre: `guiasHTML` (`#kGuias`, `#kGuiasTot`; los ingresos en efectivo de guías no se repiten en `movsHTML`), `cierreFilas` "+ Pagos de guías"
y "PAGOS DE GUÍAS", `resumenCierreTxt` "Pagos de guías (N): …". Capi: `CAPI_FUNCIONES` "Pago de guía". Ejemplo en `demo_cargar` (hoy: una consignación en efectivo, la mitad de un despacho con débito).
Migración `pagos_de_guias` APLICADA en Supabase el 2026-12-31. Pruebas: `pruebaPagoGuia` (fotos guia-1-pago, guia-2-por-cobrar, guia-3-cierre) y tests/sql escenario "guia_pago" (tests/sql/guiapago.sql).
Etiquetas de precio (Caja 1.32 e Inventario, pedido del usuario; admin): Menú → Administración `mEtiquetas` y botón `#gpEtiq` en Productos →
`abrirEtiquetas` (filtros `#etFil` Cambiaron de precio / Nunca impresos / Todos, `#etLista`, tamaño `#etTam` chica 3×8, mediana 2×6 (por defecto, `ETQ_TAM_DEF`; Caja 1.36) o grande 2×4; medidas en `ETQ_TAM[t].d`) → PDF hoja
carta (`etqPDF`: canvas 612×792 pt, líneas de corte, nombre, precio grande, código de barras EAN-13/EAN-8/UPC-A o Code128 propio `etqBarras`).
Guarda el precio impreso (`pos.etiq.v1` = {pid: pre}; `etqEstado` → nuevo | cambio | igual). El mismo núcleo `etq*` está en el Inventario:
si cambias uno, cambia el otro. Prueba: `pruebaEtiquetas` (lee los códigos con ZXing).
Promociones (Caja 1.40, pedido del usuario; las configura un admin, sin fechas: interruptor `activa`): tabla `pos_promos` (pos.sql: id, nom, tipo `n_por` | `lleva_paga` |
`combo`, n, m, precio, prods = [{pid, cant}], activa, orden, u, del, srv; RLS por negocio, sin delete) → `promos` (`pos.promos.v1`, en `cargarDatos`). Menú → Administración
`mPromos` → `abrirPromos` (`#prLista`, `#prNueva`) → `editarPromo` (`#prNom`, tipo `#prTipo [data-tp]`, `#prN`/`#prM`/`#prPre`, productos con buscador `#prQ`/`#prRes`/`#prSel`, `#prAct`).
`calcPromos(items, lista?)` → {ahorro, lista:[{id, nom, veces, ahorro}]}: solo líneas con pid, sin pack, por unidad y sin precio cambiado; cada unidad en una sola promo (orden
de la lista); n_por y lleva_paga mezclan los productos elegidos (unidades de mayor a menor precio, grupos de N; en lleva_paga las N−M más baratas del grupo gratis); combo =
veces que alcanzan todas las cantidades. `totalCarro()`/`totalItems()` = bruto − ahorro; el carro muestra `.item.promo`; el cobro `#cPromo`; la venta lleva `promos`.
`pos_cobrar` valida cada ahorro (entero ≥ 0, descuento + promos ≤ total), guarda `ventas.descuento` = descuento a mano + promos (así SII, exento, informe y cierre cuadran),
`ventas.promo` y `ventas.promos`; la autorización es solo del descuento a mano (`verVenta` mira descuento − promo). Ticket: "Promo <nom>" por promo y "Descuento" = descuento − promo.
Pruebas: `pruebaPromociones` y tests/sql escenario "promos".
Devoluciones parciales (Caja 1.42, pedido del usuario, 2026-12-20: vendedor con PIN de admin, **siempre en efectivo**, sin plazo; la nota de crédito parcial del SII
queda para la certificación): tabla `pos_devoluciones` (pos.sql: numero correlativo `devolucion`, venta_id, caja, cierre_id, monto, efectivo, fiado, exento, items [{n, pid, nom, cant,
monto}], mot, us/aut) + `ventas.devuelto` y `venta_items.devuelto`; `pos_devolver(p)` (idempotente por id; cada línea devuelve su parte de lo pagado = subtotal × total / bruto × q / cant,
y la que completa la venta devuelve justo lo que faltaba; venta fiada: primero descuenta de la deuda con un abono `d:<id>` medio `devolucion`, que no se anula a mano; no más efectivo
del que hay; el stock vuelve con movimiento "devolución"). `pos_anular` no anula una venta con devoluciones. `pos_caja_datos` suma las del turno a `devoluciones*` (así el cierre
y `en_caja` cuadran) y da `parciales`, `devs`; `pos_cerrar` les pone `cierre_id`. `pos_informe` cuenta el total y las unidades sin lo devuelto (`neto`, `totales.devuelto`).
Caja: en `verVenta` el botón `#vDevolver` → `abrirDevolucion(v, volver)` (`#dvLista` con `[data-menos]`/`[data-mas]`/`[data-todo]` e `#dvC<n>`, `#dvMot`, `#dvTot`, `#dvHay`,
autorización `#dvAut` como el retiro) → `verDevolucion` (comprobante `devFilas` con firma del cliente; imprime y abre el cajón en Windows). `devMonto` = el cálculo del servidor.
`pintarDevsVenta` (`#vDevs`) lista las devoluciones de la venta; la lista de ventas marca "Devolución". Ejemplo en `demo_cargar` (hace 6 días). Pruebas: `pruebaDevoluciones` y
tests/sql escenario "devoluciones".
Marca (Caja 1.43 y Guías 1.22, pedido del usuario, 2026-12-21): `negocios.color` ('#rrggbb' o null = el de la app), `temp_msg`, `temp_desde`, `temp_hasta` (nucleo.sql;
llegan en `mi_sesion`). Mismo bloque de código en las dos apps (`MARCA_COLORES`, `MARCA_TEMPS`, `colorLegible` contraste ≥ 4,5, `aplicarMarca` → `<style id="estMarca">` con
--acc/--acc2/--acc-suave/--acc-rgb claro y oscuro + meta theme-color, `marcaPapel()`, `temporada(t)`, `marcaHTML(n)`/`marcaIniciar(n)`: si `n` no tiene `color` (base sin la columna)
no se muestra ni se envía). Caja: Datos del comprobante (`#mcCols [data-c]`, `#mcOtro`, `#mcPres [data-p]`, `#mcMsg`, `#mcDesde`, `#mcHasta`); el ticket marca con `mk` el nombre y el
mensaje (`.ticket .mk`, recuadro del total con `--tk`/`--tk-s`) y `filasCanvas(F, escala, bn)`: con `bn` (térmica, `bytesTicket`) sin color; `#impresion` siempre negro. Guías: Datos de
las guías (PATCH negocios solo si cambió) y el PDF (nombre, recuadro del título, cabecera de la tabla y TOTAL con el color; el mensaje abajo a la izquierda de la última página).
Ejemplo en `demo_cargar` (mensaje vigente, color de la app). Pruebas: `pruebaMarca` (tests/pos y tests/guias) y tests/sql (pruebas.sql sección 12, demo).
Proveedores y pedido por WhatsApp (Caja 1.44 e Inventario, pedido del usuario, 2026-12-21; admin con la licencia de Inventario para el pedido): tabla `proveedores`
(inventario.sql: id, nom, tel = solo dígitos con 56, dias int[] 0 domingo … 6 sábado, nota, u, del, srv; RLS por negocio, sin delete). Los productos los nombran en `productos.prov`
(texto): se juntan con `pvClave` (sin mayúsculas, tildes ni signos). Núcleo común `pv*` (mismo bloque en pos/ y en el Inventario: `pvTel`, `pvTelTxt`, `pvBuscar`, `pvToca`,
`pvDiasTxt`, `pvSugerido(p, x, ahora, para)` = el cálculo de "Qué pedir" con rpc/inv_informe, `pvGrupos`, `pvTexto`, `pvWspUrl`). Caja: `proveedores` (`pos.provs.v1`, en `cargarDatos`),
Menú → Administración `mProv` → `abrirProveedores` (`#pvLista [data-pv]`, `#pvNuevo`, sin ficha `#pvSin [data-pn]`) → `editarProveedor` (`#pvNom`, `#pvTel`, `#pvDias [data-d]`, `#pvNota`,
`#pvOk`, `#pvQuitar`; cambiar el nombre cambia `prov` de sus productos). Stock → `#sbPedido` "Hacer el pedido" e Inicio `#iPedido` (si hay proveedores; "Hoy se le pide a …") → `abrirPedido`
(`#pdPara` 7/15/30, una tarjeta `.pd-g` por proveedor con cantidades `[data-pq]`, `[data-pw]` WhatsApp, `[data-pa]` agregar su WhatsApp, `[data-pc]` compartir, `#pdTodo`; sin el informe
solo lo bajo el mínimo). `abrirWsp(url)` (deja `window.__ultimoWsp`). Ficha del producto: `#gProv` (los productos se bajan con `prov`; `productos.vp` = ya bajados con prov).
El egreso "pago a proveedor" sugiere sus nombres. Ejemplo en `demo_cargar` (4 proveedores, teléfonos 569000000xx). Pruebas: `pruebaProveedores` y tests/sql (pruebas.sql sección 16, demo).
Resumen del cierre por WhatsApp (Caja 1.44): `negocios.cierre_wsp` (nucleo.sql, solo dígitos; Datos del comprobante `#nCierreWsp`, solo si la base tiene la columna); en el comprobante
del cierre `#kWsp` → `enviarCierreWsp(c)` con `resumenCierreTxt(c)` (total, medios, devoluciones, anuladas, por vendedor, efectivo, si cuadró, retiro, nota, revisión); sin número
se elige el chat. Prueba: `pruebaCierreWsp`.
Volver a pedir el PIN (Caja 1.45, Guías 1.24 e Inventario, pedido del usuario, 2026-12-21: "al cerrar la app pida verificar el usuario, en PC y en el celular"):
al abrir SIEMPRE se pide el PIN (Guías ya no reusa `guias.usr.v1` aunque el pase siga vigente) y `pedirPinAlVolver()` lo pide otra vez si la app estuvo oculta más de
`AUSENCIA_MS` = 1 min (`visibilitychange` + `ocultaDesde`), si el navegador la restaura de su memoria (`pageshow` persisted) o si los relojes se pararon (equipo dormido:
`ultimoLatido`, cada 5 s). Cierra la ventana abierta; el carro (Caja) y el borrador (Guías) quedan. Mismo bloque en las tres (Inventario: `hiddenAt`, `logout()`; antes 5 min).
Prueba: `pruebaVolverPin` (tests/pos, tests/guias y el Inventario).
Enlaces de afuera en el programa de Windows (Caja 1.46 y Guías 1.25, pedido del usuario, 2026-12-21: "Instrucciones" y "WhatsApp" del ingreso no hacían nada):
la ventana de Tauri bloquea `target=_blank` y `window.open`. Programa nuevo (`src-tauri/src/enlaces.rs`, mismo archivo en caja-windows y guias-windows; la ventana se crea
en `setup` con `"create": false` en tauri.conf.json): `on_new_window` → abre en el navegador con `tauri_plugin_opener::open_url` (solo https/http/mailto/whatsapp) y niega la
ventana; `on_navigation` saca afuera mailto:/wa.me; `initialization_script` deja `window.__ET_ENLACES = 1`. Programa instalado antes (`fueraBloqueado()`: Tauri sin
`__ET_ENLACES`): un clic en `a[target=_blank]`/mailto/wa.me y `window.open` van a `fueraAqui(url)` (ventana `fuera-v`): WhatsApp → número (`telLindo`) y mensaje con
"Copiar" (`[data-copia]`, `copiarFuera`; el de soporte con el correo), Instrucciones → `iframe.fu-ayuda`, correo → la dirección. Mismo bloque en pos/ y guias/.
Prueba: `pruebaEnlacesWindows` (tests/pos y tests/guias). Lo de Rust exige reinstalar el programa.
Buscar actualizaciones (Caja 1.48, Guías 1.27 e Inventario, pedido del usuario, 2026-12-22): Menú → Este equipo `#mBuscarAct` (para todos) → `buscarActualizaciones()`
(ventana `#baTx`, `#baCerrar`, `#baOtra` Reintentar): `revisarVersion(true, true)` ahora devuelve 'nueva' | 'aldia' | 'error'; con `manual` el aviso sale aunque se haya dicho
"Más tarde" (y se cierra la ventana); al día dice "Tienes la última versión" + `versionTxt()`. Inventario: Ajustes → tile `__act` → `buscarAct` (`#ovAct`; además 'nube' sin la cuenta).
Pruebas: `pruebaVersion` (las tres) y `pruebaTema` (el ítem del Menú).
Aviso del código al leerlo (Caja 1.47 e Inventario, pedido del usuario, 2026-12-21: antes el código repetido se avisaba recién al guardar): en `editarProducto`, bajo el código
`#gCodAv` (`revisarCodigo`, al escribir con espera corta, Enter de la pistola, cámara `escDestino` y producto nuevo con código): `.cod-av.mal` "Ya está ingresado: nombre · stock · precio"
(también si es otro código) con `#gCodAbrir` "Abrir ese producto", `.ojo` = `errorCodigoPrincipal`, `.bien` "Código nuevo: no está ingresado"; nada si está vacío o es su propio código.
Guardar sigue revisando. Inventario: `eCodRevisar` / `#eCodAv` / `#eCodAbrir` (mismo diseño). Pruebas: `pruebaGestionProductos` (tests/pos) y `pruebaCodigoAlLeer` (Inventario).
Productos por kilo o litro (Caja 1.49, pedido del usuario, 2026-12-23: "agregar el precio que aparece al pesarlo"): `pedirCantidad` con precio conocido muestra `#aModo`
"Por precio" (`[data-md=pre]`, por defecto: `#aMonto` = lo que marca la pesa → `kgDesdeMonto(monto, pre)` busca los kilos con 3 decimales que dan justo ese monto, o el más cercano)
/ "Por peso" (`[data-md=kg]`, `#aCant` como antes); se recuerda en `pos.kgmodo.v1`. `#aSub` muestra "0,167 kg · $1.500". Prueba: en `pruebaPC` (tests/pos).
Caja 1.50 (pedido del usuario: "se piden $1.500 de cecina… que aparezcan los $1.500"): por precio los kilos van con 6 decimales (`kgDesdeMonto(1500, 9000)` = 0,166667 → la línea
y la boleta dan justo $1.500; se muestran con 3). `venta_items.cant` y `devuelto` son numeric(16, 6) (pos.sql; el SII acepta QtyItem con 6 decimales); `editarItem` no toca la cantidad
si no se cambió; `pos_devolver` toma una cantidad que pasa por menos de 0,0005 como todo lo que queda (tests/sql escenario "redondeo", sección 6).
Redondeo del efectivo (Caja 1.50, Ley 20.956, pedido del usuario, 2026-12-23: "¿cómo doy el vuelto de 1 peso?"): en efectivo se paga al múltiplo de $10 más cercano
(1 a 5 baja, 6 a 9 sube); débito, crédito, transferencia y fiado exactos. La venta y la boleta quedan con el total exacto. `redondeoEfectivo(t)` (= `pos_redondeo` en pos.sql);
el cobro muestra `#cRed` "En efectivo se paga $X (redondeo ±$N)", Exacto/billetes/vuelto/Confirmar usan `paga()`; la venta lleva `redondeo` (la base lo vuelve a calcular y lo guarda
en `ventas.redondeo`, −5..+4; sin la clave = app antigua, 0). `pos_caja_datos.efectivo` = sum(total + redondeo) (también las anuladas de otro turno) y da `redondeo`; `efectivoEnCaja`
suma el de la cola. Ticket: "Redondeo efectivo" y "Total pagado"; comprobante `.comp-red`. Ejemplo en `demo_cargar`. Pruebas: `pruebaTicket` (tests/pos) y tests/sql escenario "redondeo".
Teclas de cobro (PC, pedido del usuario): `TECLA_MEDIO` F1 efectivo, F2 débito, F3 crédito, F4 transferencia. En la venta o el Inicio
(sin ventana abierta) abren `abrirCobro(medio)`; con el cobro abierto cambian el medio (`enfocarCobro`: efectivo → #cRec, otro → #cOk, Enter cobra).
Se anula la acción del navegador (F1 ayuda, F3 buscar). Los medios muestran `kbd.tecla` y bajo Cobrar va `#teclasAyuda` (ocultos en pantallas
táctiles o ≤900 px). Carro vacío → aviso.
Retiro de bodega (Caja 1.61, pedido del usuario, 2026-12-26: "para el bodeguero… comprobante sin precios con su código de barras, por si el cliente usa otro POS"; cualquier usuario):
Inicio `#iRetiro` y Menú `#mRetiro` → `abrirRetiro` (`#rtQ` pistola/buscador + Enter: código principal u otro código (suma su pack), `#rtRes [data-ra]`, lista `#rtLista .rt-l` con
`[data-rm]`/`[data-rp]`/`[data-rc]`, `#rtNota`, `#rtVaciar`, `#rtOk`; lo que se arma queda en `pos.retiro.v1`) → `verRetiro(r, recien)` (comprobante `retFilas`: N° correlativo por equipo,
caja, quién retiró, nota, por producto nombre × cantidad y fila `{k:'bar', cod}` = código de barras con `etqBarras` (EAN/UPC o Code 128) en `filasCanvas`/`filasHTML` (`barrasCanvas`, `barURL`),
"Sin código de barras" si no tiene; firma "Recibí conforme"; Imagen/PDF/Imprimir como la devolución; últimos 30 en `pos.retiros.v1`, `#rtHist [data-rh]`). Con la licencia de Inventario descuenta
el stock: una `salida` por producto en `movimientos` (mot "Retiro de bodega", nota "Retiro N° …", id `<retiro>-<n>`) vía `retCola` (`pos.retcola.v1`) y `enviarRetiros()` (on_conflict=id,
ignore-duplicates; también al final de `enviarCola`; sin internet `#rtPend`). Sin Inventario solo el comprobante. Capi: `CAPI_FUNCIONES` "Retiro de bodega". Sin cambios en la base.
Prueba: `pruebaRetiroBodega` (lee los códigos con ZXing en imagen y térmica; foto retiro-bodega).
Inventario (pedido del usuario, 2026-12-26): Inicio → `__ret`, la pantalla del ingreso por lista en modo retiro, salidas "Retiro de bodega" y comprobante propio `retCanvas` (imagen o PDF); ver su CLAUDE.md.
Guías 1.35 (pedido del usuario, 2026-12-26): Inicio `#iRetiro` → `abrirRetiro` (mismo diseño y ids que la Caja: `#rtQ`, `#rtRes`, `#rtLista`, `#rtNota`, `#rtOk`, `#rtHist`) → `verRetiro`
(vista previa `#rtImg` + `#rtImagen`/`#rtPDF` con `compartirBlob`; PDF de 80 mm con `pdfPaginas`). Productos de `retCatalogo()`: los del inventario (`prods`) con la licencia de Inventario
(descuenta stock por `retCola` = `guias.retcola.v1` y `enviarRetiros()`, también al empezar `cargarDatos`), si no los de la lista de precios sin Retorno (uno por código; solo comprobante).
`retCanvas` copiado del Inventario y el núcleo `etq*` de los códigos de barras copiado de la Caja (si cambias uno, cambia los otros). `guias.retiro.v1`, `guias.retiros.v1`.
Capi: `CAPI_FUNCIONES` "Retiro de bodega". Prueba: `pruebaRetiroBodega` (tests/guias; foto retiro-bodega).
Pagos a proveedores (Caja 1.62, pedido del usuario, 2026-12-28: "solo para el administrador… pagos pendientes, cheques por cobrarse y un tope por proveedor para que el
encargado del turno sepa cuánto dejarle"; elegido: facturas de proveedores, cheques que da el negocio, tope solo informativo, aviso en el Inicio). Base `supabase/pagos.sql`
(después de inventario.sql): `proveedores.tope` (0 = sin tope), `prov_facturas` (prov_id/prov_nom, numero, monto, emision, vence, estado pendiente|pagada, pago_fecha, pago_medio
efectivo|transferencia|cheque|otro, cheque_id, nota, us, u, del, srv) y `prov_cheques` (prov_id/prov_nom, numero, banco, monto, emision, cobro = fecha en que se cobra, estado
pendiente|cobrado|anulado, cobrado_t…); RLS por negocio, sin delete (`del`), `nucleo_sello`. La app escribe directo (upsert `on_conflict=id`); lo "solo admin" lo cuida la app.
Caja: `pagos` (`pos.pagos.v1` = {f, c, t}; `cargarPagos` en `cargarDatos` si es admin y al abrir), Inicio `#iPagos` (admin; `pagosSub()`, `aviso-i` si hay vencidas o cheques en ≤3 días)
y Menú `#mPagos` → `abrirPagos(tab)` → `pintarPagos`: tarjetas `#pgPorPagar`, `#pgVencidas`, `#pgCheques`, `#pgSemana`; pestañas `#pgTab [data-t]` facturas | cheques | topes; filtro
`#pgFil [data-f]` pend | hist (60 días). Facturas `[data-pf]` → `verFactura` (`#pfPagar` → `pagarFactura`: `#ppMedio [data-m]`, cheque `#ppNum`/`#ppBanco`/`#ppCobro` crea el cheque;
`#pfEditar`, `#pfDeshacer`, `#pfQuitar`), `editarFactura` (`#pgProv` con las fichas `pgProvDe`, `#pfNum`, `#pfMonto`, `#pfEmi`, `#pfVence`, plazos `#pfPlazo [data-d]`). Cheques `[data-pc]` →
`editarCheque` (`#pcCobrado`, `#pcAnular`, `#pcPend`). Topes: `pintarTopes` (`[data-pt]`, `#pgTopOk` PATCH solo los que cambian). Encargado (todos): `topesHoy()` = proveedores de hoy
(`pvToca`) con tope → `#iTopesZ` / `#iTopes` en el Inicio ("Déjale hasta $X", `[data-tp]` → `abrirMov('egreso', 'proveedor', nom)`); en el egreso `#mvTope` (`topeDe`) avisa "Pasa el tope…"
sin bloquear. Sin pagos.sql: los proveedores se leen sin `tope` y la ventana dice "Falta preparar la base de datos". Capi: `CAPI_FUNCIONES`, temas `capiPagos` (admin) y `capiTopes`,
avisos en `capiAvisos` y `capiAvisosEntrar`. Respaldo: hojas de facturas y cheques. Ejemplo en `demo_cargar`. Pruebas: `pruebaPagosProveedores` (fotos pagos-1…5) y tests/sql escenario "pagos".
Días en que llega el pedido (Caja 1.63, pedido del usuario, 2026-12-28: "hay pedidos que se hacen hoy pero llegan los jueves"): `proveedores.entrega` int[] (pagos.sql; vacío = llega
el día en que se pide). Ficha del proveedor `#pvLlega [data-d]` (solo si la base tiene la columna: `pvConEntrega`, lo sabe `cargarDatos`; si no, no se envía). `pvDiasLlega`, `pvLlega`,
`provsLlegan`; `topesHoy()` = los que llegan hoy con tope (Inicio "Pedidos que llegan hoy", Capi "Hoy llega el pedido de…", avisos). `pvDiasResumen` "Pide: … · Llega: …" en la lista y
"Llega:" en los topes. El pedido por WhatsApp sigue con `dias` (`pvToca`). El Inventario no cambia (el upsert con merge-duplicates no borra `entrega`). Ejemplo en `demo_cargar`.
Prueba: `pruebaDiasLlegada` (foto pagos-6-dias-llegada) y tests/sql escenario "pagos".
Cómo se pagó y caja chica (Caja 1.64, pedido del usuario, 2026-12-28: "hay veces que se pagará con efectivo de caja chica o con transferencias"; elegido: llevar el saldo de la caja chica,
aparte en el cierre, lo elige cualquiera del turno). Base (pos.sql): `caja_movs.medio` caja | chica | transferencia (solo motivo 'proveedor' puede no ser 'caja'; motivo nuevo 'chica' = efectivo
de una caja que pasó a la caja chica, lo escribe solo `caja_chica_mov`); `pos_caja_datos` cuenta en el cuadre solo medio 'caja' (ingresos, egresos, movs como antes) y da `fuera` (lista),
`fuera_chica`, `fuera_transf`, `a_chica`; `pos_caja_mov` acepta `medio` (sin él = 'caja': apps antiguas), revisa el efectivo solo con 'caja' y con 'chica' el saldo (`caja_chica_saldo`, lock
`caja_chica:neg`; `sin_red` pasa igual). Tabla `caja_chica` (carga | ajuste, caja/caja_mov si salió de una caja, anulado; RLS select) y `caja_chica_datos()` (saldo + últimos 60 movimientos con
los pagos), `caja_chica_mov(p)` (admin: carga {monto, de_caja?} o ajuste {contado} = diferencia; idempotente) y `caja_chica_anular(p)` (admin; no si deja el saldo bajo 0 ni si su caja ya cerró).
Los pagos con caja chica se anulan como cualquier egreso (`pos_caja_mov_anular`; la carga 'chica' de una caja no). Caja: `MOV_MEDIOS`, `movMedio` (la base lo acepta: `notarMedio` al ver `fuera` en
pos_caja; `pos.medio.v1`), `chica` (`pos.chica.v1`, `cargarChica`, `chicaSaldo()` resta los pagos en cola). Egreso a proveedor: `#mvMedioZ`/`#mvMedio [data-md]` + `#mvChica` (saldo o "No sale
efectivo"); `p.medio` solo si no es caja y `movMedio`; con otro medio no abre el cajón; `efectivoEnCaja` no resta la cola de otros medios; `movFilas` "Pagado con". Cierre: `fueraHTML` (`#kFuera`,
"Pagos que no salieron de la caja", admin anula), `cierreFilas` "PAGOS SIN EFECTIVO DE LA CAJA" y "- A la caja chica", `resumenCierreTxt`. Pagos a proveedores → pestaña `chica` (`pintarChica`:
`#ccSaldo`, `#ccCargar`/`#ccContar` → `#ccForm` (`#ccMonto`, `#ccDeCaja`, `#ccContado`, `#ccNota`, `#ccOk`), `#ccLista [data-ccan]`). Capi: tema `capiCajaChica`, `CAPI_FUNCIONES` "Caja chica". Respaldo:
hoja Caja chica. Ejemplo en `demo_cargar` (carga hace 20 días, pagos con caja chica y transferencias). Pruebas: `pruebaCajaChica` (fotos chica-1…3; `S.sinMedio` = base antigua) y tests/sql
escenario "caja_chica" (tests/sql/cajachica.sql).
«Otros» en vez de caja chica (Caja 1.65, pedido del usuario, 2026-12-28: "en vez de caja chica coloquemos otros y exigir una nota para saber de dónde salió la plata"): medios
`MOV_MEDIOS` caja | transferencia | otro (`MOV_MEDIO_TXT` además 'chica' para los pagos antiguos, `MOV_MEDIO_ICO`). Con 'otro' la nota es obligatoria (`#mvNotaL` "¿De dónde salió la plata?
(obligatorio)", foco en `#mvNota`, `#mvMedioAv`; `pos_caja_mov` la exige también: "Con «Otros», escribe en la nota…"). `pos_caja_datos` da `fuera_otro`; `notarMedio` ofrece el medio solo si
la base lo trae (una base de la 1.64 no lo ofrece). Cierre: "Total otros" y la nota en el comprobante; resumen por WhatsApp "otros $X". Sin pestaña Caja chica, ni `pintarChica`, `cargarChica`,
`capiCajaChica`, hoja del respaldo; se borra `pos.chica.v1`. La tabla `caja_chica` y sus funciones quedan en la base sin uso (una Caja 1.64 puede seguir mandando 'chica'); `demo_cargar` ya no
la llena (pagos con «otros» y su nota). Prueba: `pruebaMedioOtros` (fotos otros-1-egreso, otros-2-cierre; `S.sinOtro` = base de la 1.64) y tests/sql cajachica.sql sección 7b.
Reglas de administrador en la base (Caja 1.66 e Inventario, pedido del usuario, 2026-12-29: "cierra en la base las reglas de administrador"): `supabase/seguridad_admin.sql`
(va al final). Cada cambio directo a una tabla (no GET) lleva el pase del PIN en el encabezado `x-pase`: Caja `paseCab(op)` en `api()` (el del usuario, u `op.pase` = el del admin que autorizó,
como `#eFijar` de un vendedor); Inventario `paseEscribir()` en `sbReq` (el del usuario si es admin, si no el de un admin vigente en el equipo, si no el del usuario). La base: trigger `solo_admin`
en pos_botones, pos_promos, proveedores, prov_facturas, prov_cheques (error 42501 "Solo un administrador…") y `productos_admin` (un empleado no crea productos; en un cambio se dejan como estaban
cod, nom, fam, pre, min, foto, del, marca, uni, prov, origen, exento y costo; stock y venc sí). `guardarProducto` avisa si la base no guardó lo enviado. Inventario: un producto nuevo que la base
no deja crear queda pendiente (`sinAdm`, aviso en `#sbMsg`) y los movimientos suben igual. `familias` y `movimientos` siguen abiertas. Modo transición: `seguridad_ajustes.admin_estricto = false`
(sin encabezado = app antigua, se acepta). APLICADO en Supabase el 2026-12-29 (migración `seguridad_admin`) y, con todos los equipos actualizados (confirmado por el usuario),
`admin_estricto = true` el mismo día: sin encabezado = empleado. Volver atrás: `update seguridad_ajustes set admin_estricto = false where id = 1`. Las funciones
security definer no pasan por la regla. Pruebas: `pruebaReglasAdmin` (tests/pos e Inventario; `S.adminEstricto`, `S.xPases`) y tests/sql escenario "admin_reglas".
Productos (1.23): lista `abrirProductos` en ventana ancha (`.lista-ventas.lp`: inicial, nombre + pastilla "Exento de IVA", código · marca · familia,
stock `.lp-s` solo con inventario, precio); "＋ Nuevo producto" (`#gpNuevo`) arriba junto al título. Editor `editarProducto` (`ancha ed-v`) en
secciones `.ed-sec` (Producto; Orden y tributación; Otros códigos), cámara con ícono (`.ib-cam`), exento como tarjeta (`label.tarjeta-check`).
Resto de ventanas (1.23, mismo estilo): encabezado `.v-cab` con ícono (sin emojis en los títulos), texto `.v-intro`, formularios en
secciones `.ed-sec` (ventana `ancha ed-v`): Usuarios y Cajas (lista `.lista.tarj`: tarjetas con inicial `.ini`, `.yo` = tú / este equipo),
Botones rápidos (`.lista-ventas.lp` con el color `.bcol`; "＋ Nuevo botón" arriba), Datos del comprobante (Logo, Negocio, Dirección, Pie),
Impresora y cajón (casillas `tarjeta-check`), Integración SII (Certificado, Empresa, Folios, Envíos). Ventanas cortas `cobro-v` con
cabecera `.mv-cab` de color (`.mv-ic`): Ingreso (verde) / Egreso (rojo), Anular venta, Venta rápida, cantidad/precio, editar ítem del carro.
Ver una venta (`verVenta`) usa el diseño del comprobante (`comp-v`). Cierres anteriores: `.lista-ventas.lv.lc` con pastilla sobró/faltó/cuadró.
`confirmar()` y ¿Borrar producto? son `.dialogo` (ventana `dialogo-v`; rojo si el botón quita/borra/anula/vacía). Fotos nuevas: confirmar,
venta-1-ver, venta-2-anular, botones-1-lista, botones-2-editar, cierres-anteriores, egreso, datos-comprobante, sii.
Revisión de la caja (pedido del usuario, Caja 1.23): al cerrar la caja se vuelve a "¿Quién atiende?" (detrás del comprobante del cierre);
después de cada PIN `cajaPorRevisar()` (pos_caja, máx. 5 s) y si el último cierre de esta caja no está revisado abre `abrirRevision`
(ventana `fija`: no se cierra tocando afuera ni con Escape): debería haber = `en_caja`, cuenta, sello Cuadra/Sobran/Faltan, nota obligatoria si
no cuadra, `pos_revisar`; "Cambiar de usuario" vuelve al PIN. Sin internet no se pide (se pedirá al volver a entrar). El cierre siguiente lo
muestra (y ajusta el fondo con la diferencia) y el comprobante del cierre revisado agrega "REVISIÓN AL EMPEZAR EL TURNO SIGUIENTE".
Pruebas: `pin()` no entra a Vender si aparece la revisión; `revisar(page, contado, nota?)`.
Ingresos y egresos de efectivo (`abrirMov(tipo)`, tabla `caja_movs`, `pos_caja_mov` idempotente por id): ingreso (sencillo, aporte),
egreso = pago a proveedor (pide proveedor; se recuerdan en `pos.prov.v1`) o retiro de caja (si lo hace un vendedor, lo autoriza un
admin con su PIN, como los descuentos: `aut`/`aut_nom`). Sin internet quedan en `movCola` (`pos.movs.v1`) y `enviarMovs` los manda con
la cola. Un egreso no puede sacar más efectivo del que hay (`pos_caja_efectivo` = deja del último cierre + ventas en efectivo −
devoluciones + ingresos − egresos; `pos_caja` lo da como `en_caja`; la ventana lo muestra con `efectivoEnCaja()`, que suma lo que está en
cola). Sin internet se acepta igual con `sin_red` (la plata ya salió). Anular un ingreso no puede dejar la caja bajo $0. En Windows abre el cajón y el egreso imprime un comprobante para firmar (`movFilas`). El cierre suma ingresos y resta egresos
al efectivo esperado (`pos_caja_datos`: ingresos, egresos, proveedores, retiros, movs; `pos_cierres.ingresos/egresos`), los lista
(`movsHTML`; admin anula con `pos_caja_mov_anular` mientras el turno siga abierto) y salen en el comprobante del cierre.
Cajas: cada equipo es una caja (`pos.caja.v1`, `cajaAct()`; sin elegir = principal "Caja 1"), se ve en el encabezado.
Menú → 🖥 Cajas (admin, `abrirCajas`): agregar, renombrar, quitar y "Usar en este equipo". La venta (`caja`), la anulación
(`p_caja`) y el cierre van con la caja del equipo; el cierre muestra por vendedor y (admin) las otras cajas; cierres
anteriores filtra por esta caja o todas (admin).
Familias: los productos se separan por `productos.fam` (`listaFams`, `famClave` = norm sin espacios). Botones `#zFams`
(Todas | cada familia | Sin familia); "Todas" los muestra agrupados con título; la elegida se recuerda en el equipo
(`pos.fam.v1`). Buscar busca en la familia elegida y, si no hay nada, en todas (`productosVisibles`); la pistola y la
cámara leen cualquier código. Sin familias no aparecen los botones.
Packs: los precios de las Guías con `pid` (producto enlazado), `pack` > 1 y lista mayorista/oferta/consignación se bajan
a `pos.packs.v1` (`packs`, `packsDe(pid)`: uno por tamaño, gana mayorista) y salen bajo la tarjeta del producto
(`.prod-caja` > `.prod` + `.prod-pack`). `agregarPack` agrega "Nombre (pack xN)" al precio del pack con `pack: N`;
`pos_cobrar` descuenta `cant × pack` del stock y guarda `venta_items.pack`; `pos_anular` lo devuelve.
Otros códigos: un producto (un solo stock) puede tener más códigos con su precio y unidades que descuenta: tabla
`producto_codigos` (solo lectura; se escribe con `pos_codigo_guardar`, admin; no acepta el código principal de un producto ni
uno que ya está en otro) → `pos.codigos.v1` (`codigos`). Además se leen los códigos de las Guías enlazados (`packs`, con `cod`).
`codigoExtra(cod)` (después de `buscarCodigo`; pistola, buscador + Enter y cámara) → `agregarOpcion` (`pack` = unidades).
Prioridad: código principal > otro código de la Caja > código de Guías (mayorista > oferta > consignación). Los botones de pack
(`packsDe`) usan primero los códigos de la Caja con más de 1 unidad. En el editor del producto, sección "Otros códigos"
(`otrosCodigos`, formulario `#gxForm` dentro del mismo editor; muestra también los de Guías, solo lectura).
IVA: en 📦 Productos la casilla "Exento de IVA" (`#gExento`). El ticket marca los exentos con "(E)" y muestra Afecto,
Exento, Neto e IVA 19 % (incluido) (`partirIVA`, `ivaVenta`); el cierre y Ventas del día muestran el desglose
(`ivaResumenHTML`). El Inventario también marca "Exento de IVA" en la ficha (`#eExe`) y Guías lo usa (ver Guías).
Código principal = código de barras (`errorCodigoPrincipal`): 8 a 14 caracteres y que no sea un código de las Guías. Los códigos
cortos (los de 4 números de las Guías, internos) van como otros códigos y descuentan su pack. Un código antiguo sin cambios se respeta
al editar. Productos sin código de barras (`sinCodigoBarras`: vacío o corto): al leer un código de barras desconocido, un admin puede
asignarlo a uno de ellos (Venta rápida → "🔗 Es un producto que ya existe", `asignarCodigo`, PATCH `cod`) y entra al carro.
`herramientas/importar_guias_planilla.py` ya no usa el código de la guía como código principal.
Venta rápida de un código desconocido: un admin puede guardarlo como producto (`productos.origen = 'caja'`,
stock 0). Aviso "📦 N sin stock" (encabezado, comprobante y cierre): productos `origen='caja'` sin stock
o con stock negativo; salen solos al ingresarles stock en el inventario (solo con licencia de inventario).
Menú → 📦 Productos (solo admin, con o sin licencia de inventario): agregar (código con pistola o cámara
`escDestino`, nombre, precio, unidad, familia, marca), editar y borrar (`del = true`). `guardarProducto` hace PATCH
solo de esos campos (nunca `stock`) con `u > u guardado` (si no, `tm_sello` lo ignora). Sin inventario las tarjetas
no muestran stock: las ventas solo descuentan stock si el negocio tiene la licencia de inventario.
Menú → 👥 Usuarios (solo admin, `abrirUsuarios`): el mismo módulo que Guías (crear, nombre, PIN de 4 números, rol
admin ↔ empleado que se muestra "Vendedor", quitar con `del = true`; queda al menos un admin, sin nombres repetidos,
nadie se quita a sí mismo). Si cambias el código en una app, cópialo a la otra.
Ticket: `ticketFilas(v)` arma filas `{k:'c'|'l'|'t'|'hr'|'img'|'i'|'box'}` que dibujan igual `filasHTML` (pantalla
e impresión) y `filasCanvas` (PNG/PDF): logo (`negocios.logo`, data URL ≤300 KB, lo achica `achicarLogo` a 600×240),
tabla Cant. | Descripción | Total, artículos, subtotal/descuento, total en recuadro, nota. Cobro: "＋ Descuento o nota"
(descuento en $ o %, se envía en pesos como `descuento`; `pos_cobrar` lo valida y guarda `ventas.descuento`; `nota`).
Descuento de un vendedor (no admin): antes de cobrar pide elegir un administrador y su PIN (recuadro `zAut`,
3 intentos y 30 s de espera); si cambia el monto se pide de nuevo. Se envía `desc_aut`/`desc_aut_nom`; `pos_cobrar`
guarda `ventas.desc_aut`/`desc_aut_nom` solo si es un admin del negocio (si vende un admin, él mismo). Ventas del día
muestra "Descuento autorizado por …" o "⚠ sin autorización" (no sale en el comprobante del cliente).
Imprimir (solo PC/navegador) para térmica de 80 mm (XP-80, 72 mm imprimibles): `@page{margin:0}` (sin encabezado del
navegador), `#impresion` de 68 mm todo en negro puro (sin grises ni fondos), logo convertido a blanco y negro (`logoBN`),
sin tamaño de hoja fijo (Chrome con impresora real usa el papel del driver y centraría la página si pide otro).
Para que no sobre papel: en la XP-80 (Windows) papel de rollo "80 x 3276 mm", márgenes Ninguno, sin encabezados.

Programa de Windows (`escritorio()` = existe `window.__TAURI__` o `__TAURI_INTERNALS__`; `invocar(cmd, args)`): Menú (admin) → "🖨 Impresora y cajón"
(`abrirImpresora`, guardado por equipo en `pos.imp.v1` = `{nom, auto, cajon}`; además "Abrir con Windows" y pantalla completa
`pos.completa.v1`) y "💰 Abrir cajón". Con impresora elegida, el ticket y el cierre se dibujan con `filasCanvas` a 576 puntos y
se envían como ESC/POS raster (`bytesTicket`: ESC @, cajón ESC p, GS v 0 en bandas, avance, corte) por el comando `imprimir`.
Al cobrar en efectivo abre el cajón; con "imprimir al cobrar" la venta lleva `imp` y se imprime una vez cuando queda registrada
o en cola (`imprimirPendientes`). En el programa NUNCA se abre la ventana de imprimir: sin impresora elegida (`nom` vacío =
"Automática") `nombreImpresora()` usa la térmica (XP/POS/80/térmica…) o la predeterminada, nunca PDF/XPS/Fax; si no hay, avisa.
Sin el programa (navegador) todo sigue con la ventana de imprimir de siempre.
Comandos Rust: `impresoras` → {lista, defecto}, `imprimir(impresora, datos base64)`, `pantalla_completa(si)`; permisos en
`src-tauri/capabilities/caja.json`: `remote.urls` debe ser el ORIGEN (`https://cristobalncnc123-cmyk.github.io/*`), porque Tauri
revisa el encabezado Origin, sin la ruta (con `/EL_timonel/pos/*` todo da "not allowed by ACL"; lo verifica tests/pos). Cambiar
algo de src-tauri exige reinstalar el programa en cada PC; `errImp` avisa en español si el instalado es antiguo. Compilar/verificar aquí: `cargo check --target x86_64-pc-windows-msvc`.

## Guías (guias/index.html)
Diseño de la Caja (Guías 1.13, pedido del usuario): mismos íconos SVG (`<symbol id="i-…">` copiados de pos/ + libro, ajustes, lista, ojo;
`ico(n)`), Inicio con íconos con tono (`.t-verde/.t-azul/…`, botón grande con degradado), pestañas con íconos, usuario con su inicial
(`.us-chip`, `pintarUsuarioCab`) y Menú `menu-v` (`menu-cab`, secciones, `button.mi` con `it(id, icono, nombre, detalle, tono)`). Los ids no cambian.
El Inventario usa el mismo estilo (tiles con `ic`/`to`, `.uchip`).
Enviar por WhatsApp (Guías 1.19, pedido del usuario): botón `#gWsp` (verde, `button.wsp`, no en guías anuladas) en la guía → `enviarWsp(g, hojas, boton)`.
WhatsApp no deja abrir un chat con número Y adjuntar un archivo: en el celular/APK `compartirBlob(..., texto)` comparte el PDF con el mensaje (Share `text` /
`navigator.share({files, text})`); en el PC abre `https://wa.me/<telWsp>?text=` (sin número si el cliente no tiene teléfono válido) y descarga el PDF ("Arrástralo al chat").
`telWsp`: 9 dígitos → 56…, 8 → 569…, 56 + 9 dígitos se respeta; `telCliente` usa la ficha del cliente o `cli_tel`; `msgWsp`: saludo, tipo, N°, fecha, total, pago de consignación,
catálogo y nombre del negocio. `compartirBlob` guarda el `innerHTML` del botón (antes perdía el ícono). En el programa de Windows `window.open` va al navegador (ver "Enlaces de afuera"). Prueba: `pruebaWhatsapp`.
Cobranza de consignaciones (Guías 1.20, pedido del usuario): Inicio `#iCobranza` → `abrirCobranza(sel?)` (`cargarCobranza`: consignaciones `estado=activa`, `pago=pendiente`,
por fecha; desde Guías 1.37 (pedido del usuario, 2026-12-29: "no siempre estarán los mismos que la hayan hecho") TODOS ven todas, sin `us=eq.`; marcar pagada sigue siendo admin;
Capi `capiDeben` y el aviso de más de 30 días usan la misma lista) → `pintarCobranza` (resumen `#coTot`, filtro `#coFil` Todas / Más de 30 días (`cobrMas30`), clientes `#coLista`
[data-k] agrupados con `gruposCobranza`, el que más debe primero) → `pintarClienteCobranza(c)` (`#coDebe`, `#coGuias .cob-g`: abrir la guía o "Pagada" `[data-pag]`
(admin, confirmar → `guia_pago`), `#coWsp` estado de cuenta por WhatsApp con `msgCobranza` (wa.me con el teléfono; sin archivo, también en el celular), `#coVolver`). Prueba: `pruebaCobranza`.
Respaldo de datos (Guías 1.12, pedido del usuario): el mismo de la Caja 1.26 (`abrirRespaldo`, `hacerRespaldo`, `libroXLSX`/`zip` copiados;
`guias.resp.v1`; Guías primero en `RESP_TABLAS`). Menú `#mRespaldo` (admin), Inicio `#iRespaldo` cuando toca; en el PC (`esPC()`) se descarga
solo después del PIN de un admin (`respaldoAutomatico` en `probarPin`). El Inventario tiene la misma planilla (Ajustes → Respaldo, `#bXlsx`).
Si cambias uno, cambia los tres. Prueba: `pruebaRespaldo` (tests/guias; usa tests/pos/leer_xlsx.py).
IVA exento (Guías 1.11, pedido del usuario; precios BRUTOS, IVA incluido): cada línea es exenta según el producto enlazado
(`productos.exento`) o, sin producto, `guia_precios.exento` (casilla `#fpEx` en Precios; fija si está enlazado) → `exentoPrecio`/`exentoItem`,
igual que `guia_guardar` (guarda `guia_items.exento` y `guias.exento` = parte exenta del total con el abono repartido). Solo las guías para
**Factura** muestran Neto / IVA 19 % / Exento (`filasTotales`, pantalla y PDF; `altoPie(abono, catalogo, nFilas)`); Boleta solo TOTAL.
Exentos con "(E)". Prueba: `pruebaExento` (tests/guias) y tests/sql/guias.sql sección 13.
Primeros pasos (Guías 1.16, igual que la Caja 1.37; solo admin): `#iGuia` en el Inicio (`pintarGuia`, `listaPasos`; aquí `pasosEst`/`guardarPasos`, clave
`guias.pasos.v1`): Datos de las guías (nombre y RUT, de `guia_config` o del negocio), Agrega tus precios (sin retornos), Agrega tus clientes, Crea a tus vendedores
(saltable "Lo hago solo yo") y Haz tu primera guía (marca `guia` al guardar una; si falta solo ese paso pregunta una vez `guias?select=id&limit=1`). Menú → "Primeros
pasos" (`mGuia`). Prueba: `pruebaPrimerosPasos`. El Inventario tiene los suyos (ver su CLAUDE.md). Si cambias el diseño de la tarjeta, cámbialo en las tres.
Aviso de versión nueva (Guías 1.10): el mismo de la Caja (`revisarVersion`, `COMPILACION` que pone guias.yml, release `guias-android`,
`guias.verdesc.v1`; prueba `pruebaVersion`). Si cambias uno, cambia el otro.
Mismo ingreso que la Caja (cuenta del negocio → usuario con PIN; claves `guias.*` en localStorage) y licencia `guias`.
Al entrar (o al cambiar de usuario) abre Inicio (`verInicio`): saludo y botones grandes en cuadrícula (Nueva guía muestra la
guía en curso; Datos de las guías y Auditoría solo admin); en Inicio se oculta la barra de pestañas.
Pestañas: Inicio, Nueva guía (despacho o consignación, Factura/Boleta, cliente guardado o a mano, búsqueda por lista, abono,
borrador `guias.bor`, cola sin internet), Historial (300 últimas; el vendedor ve solo las suyas; filtros por tipo, estado,
Factura/Boleta y fechas; editar: admin, o el autor dentro de `edit_min` minutos), Clientes, Precios (unitario × pack,
historial, confirma cambios > 30 %), Informe (Hoy/7/30 días, CSV, copiar lista). Menú: Catálogo (enlace), Datos de las guías
(`guia_config`, admin), Auditoría (admin).
Usuarios (admin, `abrirUsuarios`): crear, renombrar, cambiar PIN (4 números, como el Inventario), cambiar rol
(admin ↔ empleado, en Guías se muestra "Vendedor") y quitar (`del = true`). Son los mismos usuarios de la Caja y el
Inventario (`POST usuarios?on_conflict=negocio_id,id` con `u` mayor). Debe quedar al menos un admin, no se repiten
nombres y nadie se quita a sí mismo.
PDF hoja carta 612×792 pt dibujado en canvas (2,2 px/pt), varias páginas. `paginar(n, altoPie(...))` mide en puntos
(filas de `FILA`=19 pt desde `Y1`/`YN` hasta `FONDO`=760) y llena cada hoja; el pie nunca queda solo (con QR caben 17
productos en una hoja, sin QR 21). Imprimir con `@page{size:letter;margin:0}`.
En el pie, a la izquierda de los totales y sobre la firma, el catálogo (`guia_config.catalogo`) va como código QR (`qr(txt)`: generador propio sin dependencias,
modo bytes, corrección M, versiones 1–40; `dibujarQR`) con el enlace en letra chica. La prueba lo compara cuadro por cuadro
con el generador de ZXing (`pos/zxing.min.js`) y lo lee desde la hoja dibujada.
Los datos del emisor (cliente) viven en la base (`guia_config`), nunca en el código.
Enlazar precios con el inventario (Precios, admin con licencia de inventario; Guías 1.8): filtro "Sin enlazar (N)" (`pSin`; no cuenta
Retorno), "🔗 Enlazar automáticamente" (`propuestasEnlace`: precios sin `pid` cuyo hermano —mismo código o `claveNom` (nombre sin
oferta/consignación/signos) y mismo pack— ya está enlazado a un solo producto; se confirman con casillas). En el editor: buscador
`#fpPidQ` sobre `#fpPid`, sugerencia `#fpSug` (`sugerirProducto`: ≥2 palabras en común, sin empate) y casilla `#fpOtras` que enlaza
también los hermanos (`hermanos`) con `enlazarPrecio` (guia_lista con el mismo precio y `confirmar`).

Autocompletar por RUT (Guías 1.26, pedido del usuario): en "Escribir sin guardar" (`clienteAMano`, el RUT `#cmRut` va primero) y en "Cliente nuevo" (`formCliente`
sin id) `rutAutocompletar(ids, usar)`: con un RUT válido (`rutOk`, `rutClave` = solo dígitos y K) `buscarPorRut` mira los clientes guardados y, si no está, la guía más reciente
con ese RUT (`guias?cli_rut=in.(…)` con `rutVariantes`: con/sin puntos y k; el vendedor solo las suyas). Llena solo los campos vacíos (nombre, dirección, teléfono y pago) y
muestra `.rut-sug` en `#cmSug`/`#fcSug`: cliente guardado → "Usar este cliente" (`#cmSugUsar`/`#fcSugUsar`; en Clientes abre su ficha; no bloquea: puede ser otra sucursal),
de una guía → "Datos tomados de la …". En Elegir cliente, RUT o código + Enter con un solo resultado lo elige. Prueba: `pruebaRut`.

## Boleta electrónica SII (en preparación; el negocio sigue usando LocalShop)
Idea (como LocalShop): en la Caja, "Integración SII" pide una vez por local el RUT y la contraseña del certificado y el
archivo .pfx; la Caja emite la boleta con timbre. Etapas: 1 núcleo (HECHO), 2 servidor (Edge Function: certificado
cifrado solo en el servidor, folios CAF, token con semilla, envío a la API de boletas, estado), 3 Caja (pantalla,
boleta al cobrar, timbre PDF417 en la XP-80, folios para sin internet, nota de crédito al anular), 4 certificación con
el SII usando el RUT del negocio (en espera: el usuario aún no tiene certificado para probar); después factura y guía de despacho
en Guías, y (acordado con el usuario) pedir los folios CAF automáticamente al SII como LocalShop, con aviso cuando queden pocos.
Hoy los folios se suben a mano en Integración SII.
Pendiente (pedido del usuario, 2027-01-02): **boleta con un proveedor certificado** mientras no esté la certificación propia. La Caja enviaría cada venta a la API del
proveedor (misma cola, reintento sin internet y reimpresión que hoy) y mostraría su timbre. Comparados (precios aprox. de 2026, sin IVA): OpenFactura (Haulmer) Pyme $360.000/año con documentos
ilimitados (1.ª opción; confirmar si la API viene en ese plan o solo en Grandes $1.200.000/año), LibreDTE $40.000/mes con 2.000 documentos + $15 c/u (2.ª opción), Bsale API 1,5 UF/mes por
3.000 documentos + 0,6 UF habilitación; SimpleAPI descartado (exige certificarse igual). Los pagos con tarjeta no necesitan boleta (el voucher vale como boleta). El usuario cotiza y elige;
preguntas: API en el plan, habilitación ante el SII a cargo del proveedor, timbre PDF417 para la térmica de 80 mm. El certificado del negocio lo recibe el proveedor, nunca el repositorio.
Núcleo `supabase/functions/_shared/sii/` (JS puro, WebCrypto, mismo resultado en Node y Deno):
- `xml.js`: árbol `E(nombre, atributos, hijos)`, `xmlTexto`/`documento` (ISO-8859-1, salto de línea entre elementos)
  y `c14n` (canónico inclusivo, igual a lxml), `leerXml`, `limpiar` (solo caracteres ISO-8859-1).
- `cripto.js`: SHA-1, RSA-SHA1, clave PKCS#1 → PKCS#8. `firma.js`: XMLDSig con KeyValue + X509 (por ID o "enveloped").
- `pfx.js`: lee el .pfx con node-forge (se pasa como parámetro; Deno: `npm:node-forge@1.3.1`): nombre, RUT del titular,
  vencimiento y credencial. `boleta.js`: `rutNormal`, `leerCAF`, `calcular` (afecto/exento, neto = round(afecto/1,19),
  descuento de la venta repartido por línea), `armarBoleta` (DTE 39/41, IndServicio 3, receptor 66666666-6, TED con
  la clave del CAF sobre el DD compacto en ISO-8859-1, firma del Documento con solo el xmlns del SII) y `armarEnvio`
  (EnvioBOLETA con carátula y firma del SetDTE). El certificado (.pfx) es personal del representante: nunca en el
  repositorio ni en los equipos. `xml.leerXml` marca lo leído como `crudo` (se reescribe con sus mismos espacios: así un
  DTE guardado entra al envío sin romper su firma).
- `api.js`: API REST de boletas (semilla → token → envío multipart con Cookie TOKEN → estado; certificación apicert/pangal,
  producción api/rahue) y `cifrar`/`descifrar` (AES-GCM con el secreto `SII_CLAVE`: 32 bytes en base64 o una frase de 24+ caracteres → SHA-256; amarrado a `cert:<negocio>`
  o `caf:<negocio>`).
Caja (etapa 3, Caja 1.21-1.22; opción A elegida por el usuario: la boleta la emite SIEMPRE el servidor, los folios no salen de ahí):
`cargarDatos` baja `sii_estado()` → `sii` (`pos.sii.v1`, sin secretos; si la base no tiene sii.sql se ignora). `fnSii(cuerpo, us)` llama a la
función `sii` con la sesión y el pase. Al cobrar con `siiActivo()` la venta lleva `reg.sii`; cuando queda registrada, `emitirBoletas()`
(al final de `enviarCola`) pide `emitir` con `enviar: true` y guarda `reg.bol = {tipo, folio, ted, fecha}`. Sin internet o con error
(`reg.bolErr`) sale el comprobante interno con el aviso "La boleta electrónica se emitirá al volver internet"; se reintenta solo
(`esperaBoleta`, las ventas que esperan boleta no se borran de la cola) y se reimprime desde Ventas del día (lee `sii_documentos`, "🧾 Boleta N",
botón "Emitir ahora" y "🧾 Emitir boleta" por venta). La impresión automática espera la boleta (o su error). Ticket con `v.bol`: datos del
emisor del SII, recuadro R.U.T. / BOLETA ELECTRÓNICA / N° / S.I.I. - oficina (`sii.unidad`), fila `{k:'ted'}` = PDF417 (`pdf417(texto)`:
generador propio, modo bytes ISO-8859-1, corrección nivel 5, 10 columnas; tablas de patrones sacadas de ZXing en `PDF417_TABLA`;
`pdf417Canvas(c, mod)` con módulos de puntos enteros: en la térmica 2 puntos) + "Timbre Electrónico SII · Res. N de AAAA · Verifique
documento: www.sii.cl". Menú (admin) → 🧾 Integración SII (`abrirSii`/`pintarSii`): estado, activar, certificado (RUT, contraseña, .pfx →
base64 al servidor, nunca queda en el equipo), datos de la empresa, folios (CAF leído en ISO-8859-1), enviar y revisar. Pruebas:
`pruebaBoleta` (SII simulado `conSii`; lee el PDF417 con ZXing en pantalla, térmica y PNG).
Nota de crédito (DTE 61, HECHA, Caja 1.22): al anular una venta con boleta (o con el SII activo) la Caja llama `anular`
(`emitirNota(ventaId)`); Ventas del día muestra "Boleta anulada con la nota de crédito N° X" o "⚠ Falta la nota de crédito" con
botón (admin). `boleta.armarNotaCredito` (DTE_v10: MntBruto 1, Emisor con `Acteco` obligatorio, receptor 66666666-6 con la dirección
del emisor, Referencia CodRef 1 a la boleta 39/41; más de 60 líneas se resumen en una afecta y una exenta) y `armarEnvio(..., 'EnvioDTE')`.
Van por el canal de documentos (`api.js`: SOAP CrSeed/GetTokenFromSeed → token aparte `<ambiente>:dte`, DTEUpload, QueryEstUp;
maullin en certificación, palena en producción), de a una por envío. `enviar` primero emite las notas que falten
(`sii_srv_nc_faltantes`), luego boletas y notas. Integración SII pide el código de actividad económica (`#sActeco`) y folios tipo 61.
Esquemas en tests/sii/xsd (DTE_v10, EnvioDTE_v10, SiiTypes_v10); el SII simulado de tests/sii/servidor.mjs imita el canal de documentos.
Servidor (etapa 2, PUBLICADA el 2026-12-14): `supabase/sii.sql` + Edge Function `sii` (`manejar.js`; acciones estado, config
(admin: datos del emisor + .pfx + clave + RUT, revisa contraseña/RUT/vencimiento), folios (admin: CAF del mismo RUT, tipo 39/41/61), anular (admin: nota de crédito),
emitir (venta_id → `sii_srv_reservar` da folio, uno por venta y sin saltos; arma, firma y guarda; revisa que el total cuadre con la
venta; `enviar: true` la manda), enviar (pendientes, hasta 500), consultar (track ids sin resultado final)). Token guardado 50 min
y renovado si el SII lo rechaza. Publicada: sii.sql aplicado y función `sii` desplegada (verify_jwt, entrada `sii/index.ts` + `sii/manejar.js` + `_shared/sii/*.js`); al cambiar el núcleo hay que volver a desplegarla. El secreto SII_CLAVE lo escribe el usuario en Supabase (si cambia, hay que volver a subir certificado y folios).

## Olvidé la contraseña (Caja e Inventario; la página de cambio es la web de la Caja)
`POST /auth/v1/recover?redirect_to=<página web de la Caja>` → el correo abre la versión web con
`#access_token=…&type=recovery` → pantalla `pNueva` → `PUT /auth/v1/user {password}` → vuelve al ingreso.
En la app Android el enlace se abre en el navegador; después se entra en la app con la clave nueva.
Requisitos en Supabase: la URL de la Caja en Authentication → URL Configuration (Site URL / Redirect URLs).
SMTP propio configurado con Brevo (`smtp-relay.brevo.com:587`, en Authentication → Emails → SMTP Settings; la clave
solo vive en Supabase): el correo llega a cualquier cliente y el cambio de clave funciona (probado por el usuario, 2026-12-13).

## Seguridad
- PIN: tras 5 fallos hay que esperar 30 s, el doble cada vez (máx. 5 min), guardado en `pos.pinf.v1` / `guias.pinf.v1`
  (`esperaPin()`, `probarPin`). El primer administrador también usa PIN de 4 números.
- Menú (admin) → "🔐 Cerrar sesión en todos los equipos" (`cerrarTodos`): `POST /auth/v1/logout?scope=global`.
- `guia_tipo_txt`, `guia_unidades`, `guia_rut_norm` con `search_path` fijo (aviso del linter de Supabase).
- PIN en el servidor (`supabase/seguridad.sql`, se aplica después de nucleo.sql): `usuario_entrar(id, pin)` entrega un
  "pase" de 7 días (solo se guarda su sha256); `pase_exigir` lo pide en pos_anular (siempre admin), pos_cerrar, pos_cobrar
  (`desc_aut_pase`) y las funciones de Guías (`p->>'pase'`). Usuarios: `usuario_guardar`, `usuario_lista` (sin `h`),
  `usuario_codigo_nuevo`, `usuario_recuperar`. Modo transición: `seguridad_ajustes.estricto = false` (sin pase se acepta el id).
  Etapa 3 (hecha: Caja 1.20, Guías 1.7, Inventario): el PIN se comprueba con `usuario_entrar` (`pinServidor`); el pase se guarda por
  usuario (`pos.pases.v1` / `guias.pases.v1` / `inventario.pases.v1`, `paseDe(id)`) y va en cada acción (Caja: `conPase` en anular,
  cerrar, movimientos, cajas, códigos; `desc_aut_pase`/`aut_pase` en autorizaciones con `autorizar()`; Guías: `rpc()` lo agrega solo a
  `p.us`). Usuarios con `usuario_guardar` (ya no se escribe la tabla). Sin internet se entra comparando con `h` o `pinLoc`
  (`*.pinloc.v1`: huella del último PIN correcto en el equipo). Sin pase vigente, al abrir la Caja/Guías se pide el PIN. Si la tabla
  `usuarios` no deja leer `h`, se usa `usuario_lista`. Pruebas: `pruebaPinServidor` (Supabase simulado con `S.estricto`/`S.sinHuella`).
  Etapa 4 (`supabase/seguridad_estricta.sql`, APLICADA en Supabase el 2026-12-14; pruebas en tests/sql escenario "estricta"): `estricto = true`, la app no lee `h` (permiso por columna) ni escribe `usuarios` (solo `usuario_guardar`). Las ventas sin pase se reciben igual. nucleo.sql no vuelve a abrir la tabla si ya está en estricto. Volver atrás: ver el final del archivo.

## Reglas
- No borres ni cambies los `debug.keystore`. No guardes secretos (contraseña del negocio, `service_role`).
- Después de cualquier cambio: corre todas las suites de pruebas y agrega pruebas nuevas.
- Entrega: commit y push (compila el APK); dile al usuario dónde descargarlo y si debe hacer algo en Supabase.
- **Avance (`avance.json`, pedido del usuario, 2026-12-24)**: lo lee el widget "Avance El Timonel" de su celular desde main. En el mismo commit
  de cada entrega: si terminaste un punto, pásalo de `pendientes` a `hechos` (mismo texto, sin borrarlo); si el usuario pide o acuerda algo que
  queda para después, agrégalo a `pendientes` (lo más próximo primero); pon la fecha en `actualizado`. Textos de máximo 28 letras (palabras de hasta 11), sin repetir,
  sin datos de clientes ni claves (el repositorio es público). Solo puntos grandes, no cada arreglo. Debe seguir siendo JSON válido.

## Capi, ayudante en la app (Caja 1.51-1.55, Inventario y Guías 1.28, 2026-12-26: en las tres apps)
- Capi es la mascota de El Timonel: personaje original estilo anime chibi, pelo índigo, uniforme de marino y el timón con la T en la gorra.
  Imágenes en `marca/capi/` (ver `vista-previa.png`): `avatar.svg|webp`, `sin-texto/` (10 poses, SVG sin borde y WebP con borde blanco) y `stickers/` (con texto,
  para WhatsApp). Las apps van sin internet y el APK solo copia su carpeta: lo que se usa va copiado en `pos/capi/` (avatar, hola, ayuda, resuelto; también en pos/sw.js).
- Caja 1.51 (pedido del usuario: "a medida que vayamos avanzando tendremos que ir mejorando a Capi"; sin IA, sin internet): después del PIN `#capiBot` flota abajo a la
  derecha en el Inicio (`.ini-cuerpo` deja espacio abajo); en la venta va chico en la cabecera (`#capiCab`, antes de `#hUsuario`: nunca tapa el total, el carro ni Cobrar);
  en las ventanas que conoce (`CAPI_VENTANAS`: cobro `#cTot`, ventas `#dDia`, cierre `#kCuerpo`, productos `#gpNuevo`, stock `#sbQ`) un botón `.capi-mini` en su `.v-cab`
  o `h2` (`.en-h2`). El número rojo `.capi-n` = `capiAvisos().length`. Panel `#capiPanel` (`capiAbrir(ctx, arriba)`): pasos de `CAPI_AYUDA[ctx]` (inicio, venta, cobro,
  ventas, cierre, productos, stock), en el Inicio de un admin con `#iGuia` remite a los Primeros pasos (no los repite), "Avisos para ti" (`capiAvisos()`: bajo el mínimo
  solo con `puedeStock()`, sin stock con Inventario, en espera, por enviar, respaldo solo admin; cada uno con botón que lleva al lugar) e Instrucciones / soporte.
  Saludo `#capiBurb` una vez por equipo. Nunca se abre solo; los botones no toman el foco (`mousedown` preventDefault), así la pistola sigue leyendo (una tecla
  fuera del panel lo cierra); Escape cierra solo a Capi (capture en window); tocar afuera lo cierra; cambiar de pantalla lo cierra. Solo informa y navega.
  Menú → Este equipo `#mCapi` silencia / activa. `pos.capi.v1` = {silencio, hola}. **Para mejorarlo**: textos en `CAPI_AYUDA`, avisos en `capiAvisos()`,
  pantallas nuevas en `CAPI_VENTANAS`. Prueba: `pruebaCapi` (fotos capi-1-inicio, capi-2-venta, capi-3-cobro, capi-cel-oscuro).
- Pregúntale a Capi (Caja 1.52, pedido del usuario: "que pueda responder preguntas… más vendidos, etiquetas, dar el vuelto"; sin IA ni internet): en el panel
  `#capiForm`/`#capiQ` + sugerencias `.capi-chip` (`capiSugerencias(ctx)`, `capiChip`) → `capiPreguntar` → `capiResponder(q)`: un código solo = ese producto; si no, el tema de
  `CAPI_TEMAS` con más puntos (claves sin tildes al comienzo de una palabra, frase = 2 puntos, "palabra " = completa); sin tema, si es nombre de producto, `capiProducto`.
  Respuesta `{html, bot: [[texto, fn]]}` en `#capiResp` (`.capi-yo` la pregunta, `.capi-r` la respuesta, botones `[data-capi-rb]` cierran Capi y llevan al lugar).
  `capiVuelto` (números con `capiNumeros`: "20.000", "20 mil", "lucas"; "con N" = lo que pagan, si no 1.º total y 2.º pago; con un número usa `capiTotalActual()` = `#cTot` del
  cobro abierto o el carro; redondeo `redondeoEfectivo`; `capiDesglose` en `CAPI_BILLETES`), `capiMasVendidos` (`masVendidos.l` + `masVendidos.n` = N° de ventas),
  `capiProducto` (`CAPI_RELLENO` quita palabras de relleno; precio, stock con Inventario, "Agregar a la venta"), `capiEtiquetas` (cuántos cambiaron de precio; vendedor → admin).
  Las teclas dentro del panel no llegan a la venta ni al cobro (Enter en la pregunta no cobra). Al enviar, `#capiQ` se vacía (Caja 1.54, pedido del usuario) y la pregunta queda en `.capi-yo`. **Para enseñarle algo nuevo**: un tema más en `CAPI_TEMAS`.
  Prueba: `pruebaCapiPreguntas` (fotos capi-4-pregunta, capi-5-vuelto).
- Guías paso a paso (Caja 1.53, pedido del usuario: "que nos siga el paso… y nos vaya ayudando paso a paso"): `CAPI_GUIAS` (etiquetas, cierre, producto, vender; `admin` = solo
  administrador, `capiGuiaPuede`) → `capiGuiaIniciar(id)`: abre la pantalla (`abrir`), `#capiFoco` (anillo que late, sin capturar toques) marca `sel` (varios con coma = el primero visible
  dentro de la pantalla, `capiVisible`) y `#capiGuia` (tarjeta "Título · paso N de M", Anterior / Siguiente / ✕; se ubica arriba o abajo sin tapar lo marcado, `capiGuiaUbicar`).
  Avanza solo: `listo: 'click'` = tocar lo marcado; `listo: fn` = se revisa cada 300 ms (`capiGuiaTick`; en campos, cuando ya no tienen el cursor); `si: fn` salta el paso.
  Si lo marcado no aparece en ~8 s (se cerró la ventana) la guía se deja con aviso; al terminar `.capi-guia.fin` "¡Muy bien, capitán!" (pose `capi/resuelto.webp`).
  Se ofrecen con "Guíame paso a paso" en el panel (`.capi-guiame`, `CAPI_GUIA_DE[ctx]`), en las respuestas (etiquetas, cierre, producto nuevo, vender) y con la pregunta "guíame".
  Contexto nuevo `etiquetas` (`#etFil`). Solo muestra y espera: no toca nada por el usuario. Prueba: `pruebaCapiGuias` (fotos capi-6-guia, capi-7-guia-cel).
- Ayuda si alguien se demora (Caja 1.55, pedido del usuario: "si quedan mucho tiempo haciendo algo y no puedan hacerlo sugerir ayuda"): `capiLentoTick` (cada 5 s) mira la ventana
  (`capiVentana`; contexto nuevo `producto` = el editor `#gGuardar`, con su `CAPI_AYUDA`). Si lleva más de `CAPI_LENTO[ctx]` segundos (× `capiEscala`, las pruebas la achican) y hubo 3 o más
  toques/teclas dentro de `#ventana` (`capiL.act`), sale `#capiSug` "¿Te ayudo?" (Guíame paso a paso / Ver ayuda / No, gracias), una vez por ventana abierta; 3 "No, gracias" en una pantalla
  la apagan ahí (`pos.capi.v1.nos`). Nunca en el cobro, con Capi silenciado, con una guía o el panel abiertos; no toma el foco; en el celular va arriba. `CAPI_GUIA_DE[ctx]` = {g, desde, aqui}:
  con `aqui` la guía empieza en la ventana ya abierta (`capiGuiaIniciar(id, desde, aqui)`, `capiGuiaContexto`) y no se pierde lo marcado o escrito. Venta: dos búsquedas seguidas sin
  resultado (`capiRevisarBusqueda`, 1,2 s después de escribir) solo hacen latir `#capiCab` (`.capi-pulso`); al abrirlo, `capiPistaHTML` "¿No encuentras un producto?". Prueba: `pruebaCapiLento`
  (foto capi-8-sugerencia).
- Inventario (2026-12-26): Capi con pregunta, ayuda, avisos, guías (ingreso, producto, etiquetas) y "¿Te ayudo?" (ver el CLAUDE.md del repo inventario). Guías 1.28 (pedido del usuario: "agrega Capi a Guías"; mismo bloque que la Caja, `guias.capi.v1`, imágenes en `guias/capi/` y en guias/sw.js):
  `#capiBot` flota solo en el Inicio; en las demás pestañas `#capiCab` en la cabecera (antes de `#hUsuario`: nunca tapa "Guardar guía"); `CAPI_VENTANAS` (cantidad `#qCant`,
  guía `#gPdf`, ficha del cliente `#fcNom`, elegir cliente `#ecQ`, precio `#fpPre`, cobranza `#coTot`) con `.capi-mini` en su `h2`. `capiPintar` al final de `pintarVista` y `pantalla`.
  Preguntas (`CAPI_TEMAS`): precio por lista y stock (`capiPrecio` con `buscarPrecios` en todas las listas, "Agregar a la guía"), datos de un cliente (`capiCliente`, "Hacer una guía
  para este cliente"), consignación/despacho, factura/boleta, abono, editar/anular, WhatsApp, PDF, cobranza, catálogo, precios, cliente nuevo, exento, stock, informe… Guías paso a paso
  (`CAPI_GUIAS`): guia (Nueva guía completa; mientras una ventana tapa lo marcado, la tarjeta se oculta y espera), cliente, precio (admin). "¿Te ayudo?" en ficha del cliente, precio,
  elegir cliente y cobranza; dos búsquedas sin resultado en `#nQ` hacen latir `#capiCab` (`capiPistaHTML`). Menú → Este equipo `#mCapi` silencia. Prueba: `pruebaCapi` (tests/guias;
  fotos capi-1-pregunta, capi-2-cel-inicio). Con las tres apps listas, `avance.json` ya lo tiene en hechos.
- Capi entiende más y avisa al entrar (Caja 1.56, Guías 1.29 e Inventario, pedido del usuario, 2026-12-26: "entiende más preguntas" y "avisos más útiles"; sin IA). **Bloque común idéntico
  en las tres apps** (desde el comentario "Capi entiende más y avisa al entrar"; si cambias uno, cambia los otros): `capiFon` (cómo suena: sin tildes, c/k/qu, s/z/c, b/v, y/ll, j/g, h muda,
  sin letras repetidas, guion = espacio), `capiPalabra`/`capiCoincide` (una letra distinta en palabras de 5+, dos en 9+; la clave puede ser el comienzo), `capiTema(q, CAPI_TEMAS)` (como
  antes, pero lo parecido vale la mitad: lo exacto gana), `capiQuitar(txt, CAPI_RELLENO)` (quita el relleno también mal escrito), `capiParecidos(lista, nomDe, txt)` (productos, precios,
  clientes o fiado con faltas, o el nombre junto: "cocacola"), `capiPreguntar`/`capiMostrar` (una respuesta puede ser una promesa: "Déjame revisar…", 10 s; sin internet lo dice) y
  "Capi te avisa" (`#capiAviso`, globo como el saludo): `capiAvisoAlEntrar(id)` desde `capiPintar` al entrar un usuario → `capiAvisosEntrar()` (de cada app; [{k, tx, b, f, una?}],
  lo más importante primero) → cuando `capiPuedeAvisar()` (Capi flotando a la vista, sin saludo, panel, guía ni "¿Te ayudo?"; Inventario además sin el aviso `#toast`), muestra el primero
  + "y N avisos más" / "Ver todos" (abre el panel); se va en 25 s; cada aviso una vez al día (`*.capi.v1.vistos`), los `una` una sola vez (`vistos1`). Las pruebas antiguas lo apagan
  (`window.__capiSinAvisos` en `conectar`; las nuevas ponen `__capiConAvisos`).
  Caja: preguntas `capiVentasHoy` (pos_resumen de hoy + por enviar), `capiUltimoCierre` (pos_cierres de esta caja: cuadró / faltaron / sobraron), `capiEfectivo` (`efectivoEnCaja`),
  `capiDeudores` (fiado local, el que más debe primero, o una persona con faltas); avisos: cierre que no cuadró (admin, una vez), por enviar, en espera, bajo el mínimo, respaldo, ventas de ayer
  (admin). Guías: `capiDeben` (cobranza por cliente), `capiGuiasHoy` (guías de hoy por tipo; vendedor las suyas); avisos: consignaciones de más de 30 días ("Ver cobranza" con `cobrMas30`),
  guía a medias, respaldo. Inventario: ver su CLAUDE.md. Pruebas: `pruebaCapiEntiende` (tests/pos fotos capi-9-aviso, capi-10-datos; tests/guias foto capi-3-datos; Inventario).
- Capi explica el programa (Caja 1.57, Guías 1.30 e Inventario, pedido del usuario, 2026-12-26: "que responda más preguntas del programa y su uso, por ejemplo para qué sirven los
  botones rápidos"). Bloque común "Capi explica el programa" (idéntico en las tres): `CAPI_PIDE` ("para qué sirve", "qué es", "cómo funciona", "dónde está"… con faltas), `capiPideFuncion(q)`
  (si un tema con `dato: 1` gana —ventas de hoy, lo más vendido, quién debe, precio…— responde el dato, no la explicación), `capiExplicar(fn)` (para qué sirve, "Cómo se usa", 📍 dónde está;
  botones "Abrir <nombre>" y "Guíame paso a paso"; lo de administrador a un vendedor: "lo usa un administrador", sin botones) y `capiQueHay()` ("¿qué puedes hacer?" y el chip "¿Para qué sirve…?":
  todas las partes como `.capi-chip [data-capi-q]`; al tocar una, Capi la explica). Cada app: `CAPI_FUNCIONES` = [{n, k, que, como?, donde, adm?, ir?, guia?}] (los nombres del Menú y el Inicio:
  si cambias un botón, cámbialo ahí) y `capiEsAdm()`. Orden en `capiResponder`: pregunta "¿para qué sirve…?" → temas → productos → nombre de una parte → lista. Pruebas: `pruebaCapiExplica`
  (tests/pos fotos capi-11-explica, capi-12-que-hay; tests/guias; Inventario foto capi-6-explica).
- Capi aprende lo que no sabe y da un consejo del día (Caja 1.58, Guías 1.31 e Inventario, pedido del usuario, 2026-12-26). Bloque común "Capi aprende lo que no sabe" (idéntico en las tres)
  y cambios en el bloque "Capi entiende más": una respuesta con `nada: 1` (no supo; también "¿para qué sirve…?" de algo que no existe) la anota `capiNoSeAnotar` en `*.capi.v1.nose`
  = [{q, n, t}] (sin repetir, cuenta las veces, máx. 40, en este equipo) y dice "📝 La anoté para aprenderla". "¿Qué no sabes?" → `capiNoSe` (vendedor: lo revisa un administrador; admin:
  la lista, `a.capi-wspb[data-capi-nose]` "Mandar por WhatsApp" a `SOPORTE.wsp` con `capiNoSeTexto` + `versionTxt()`, marca `noseEnv`; "Borrar la lista"). `capiAvisos()` (admin) avisa con 3 o más
  sin mandar (`capiNoSeNuevas`). **Para enseñarle**: lo que llegue por WhatsApp se agrega a `CAPI_TEMAS` / `CAPI_FUNCIONES`.
  Consejo del día: `CAPI_CONSEJOS` de cada app = [{tx, adm?, si?, b?, f?}] (cortos). En `capiAvisoAlEntrar`, si no hay avisos y `consD` no es hoy y no se apagaron (`sinCons`), el globo
  `#capiAviso` muestra "💡 Consejo de Capi" (pose hola) con su botón y "No más consejos"; un globo por día (avisos o consejo: `consD`); rotan sin repetir hasta verlos todos (`cons`, claves
  `capiConsejoK`). "Dame un consejo" / "un truco" → `capiConsejoResp` (con "Volver a darme consejos al entrar" si se apagaron). Pruebas: `pruebaCapiAprende` (tests/pos fotos capi-13-consejo,
  capi-14-no-se; tests/guias; Inventario foto capi-7-consejo).
- Lo que suele llevar cada cliente (Guías 1.32, pedido del usuario, 2026-12-26: "que recuerde los productos más solicitados por cada cliente"): `habitCargar(c)` lee sus últimas
  `HABIT_GUIAS` = 25 guías activas (`cli_id`, si no `cli_rut` con `rutVariantes`, si no `cli_nom`; con `guia_items`) y `habitCalcular` cuenta en cuántas guías va cada producto (lista + cod) y su
  cantidad promedio; se guarda en `guias.habit.v1` (hasta 150 clientes) para verlo sin internet. `habitSuele(d)`: con 2+ guías los que se repiten, con una sola lo de esa guía. Nueva guía:
  `#nHab` bajo el cliente (`pintarHabituales`, `habitDibujar`): "⭐ Suele llevar", `button[data-h]` → `pedirCantidad(p, null, habitCant(x))` con la cantidad de siempre escrita, ✓ si ya está,
  "ya no está" si el precio no existe en las listas de ese tipo (`habitPrecio`, precio de hoy), `#nHabTodo` agrega los que faltan. Capi: "¿qué lleva / suele pedir / compra X?" → `capiHabituales`
  (`CAPI_HABIT_RELLENO`). Sin cambios en la base. Prueba: `pruebaHabituales` (fotos habit-1-nueva, habit-2-capi).
- Las guías de un cliente (Guías 1.36, pedido del usuario, 2026-12-29: "si le pido las guías de x cliente de cierto mes me las dé"): "guías de Don Pepe de noviembre",
  "consignaciones de Sergio la semana pasada", "guías de Minimarket Sol" (sin fecha = las últimas 20). En `capiResponder`, antes de la regla de fechas: texto con guía/consignación/despachos
  (no "suele/lleva/cómo/hacer/nueva…") y un cliente reconocido (`capiGcCliente`: quita `CAPI_GC_RELLENO` y las palabras de fecha `CAPI_GC_FECHA`; `buscarClientes`, `capiParecidos` con faltas,
  o un nombre escrito a mano del historial `hist`) → `capiGuiasCliente(q, m)`: varios clientes → "¿De cuál cliente?" (`data-capi-q`); pide `guias?cli_id|cli_rut|cli_nom` + `capiPeriodo`
  (`fecha=gte./lte.`) + tipo si se pidió solo consignaciones o despachos; vendedor solo las suyas (`us=eq.`). Respuesta: N° de guías y total sin anuladas, por tipo, consignaciones por pagar,
  lista (N°, fecha, tipo, total, pagada/por pagar/anulada al final; 15 a la vista), botones "Abrir N° X" (`abrirGuia`, 4), "Descargar/Compartir las N en un PDF" → `capiGuiasPDF` (hasta `CAPI_GC_PDF`
  = 60 guías, todas sus hojas en un PDF carta con `paginasGuia` + `guiaPDF` + `compartirBlob`, nombre `Guias-<cliente>-<desde>-a-<hasta>.pdf`) y "Hacer una guía para …". Sin cambios en la base.
  Prueba: `pruebaCapiGuiasCliente` (foto capi-6-guias-cliente).
- Capi entiende las fechas (Caja 1.59 y Guías 1.33, pedido del usuario, 2026-12-26: "preguntas de otros días"). Bloque común "Capi entiende las fechas" (idéntico en pos/ y guias/, ES5):
  `capiPeriodo(q, ahora?)` → {desde, hasta, txt, tipo hoy|dia|rango, dias, mes} o null (ayer, anteayer, hace N días, últimos N días, esta semana / la semana pasada (lunes a domingo), este mes /
  el mes pasado, un mes por su nombre (como suena: `capiMesN`; nunca el comienzo de otra palabra, "mayorista" no es mayo; uno que aún no llega = del año pasado), el sábado (el último que pasó),
  el 15 (de diciembre), 15/12, este año / el año pasado); `capiAnterior(per)` = el mismo tramo antes (un día → el mismo día de la semana anterior; semana → la anterior; mes → el anterior hasta
  el mismo día); `capiCambio` "▲ N % más" / "N veces más" / "▼ N % menos"; `capiRangoTxt`, `capiFechaTxt`. En `capiResponder`, antes de los temas: con fecha (no hoy) y palabras de ventas/guías →
  Caja `capiVentasCuando` (solo admin: `pos_informe` todas las cajas + `pos_resumen` del anterior; total, promedio por día, medios, mejor día, lo más vendido) o `capiMasVendidosCuando`
  ("lo más vendido en noviembre"); al vendedor: "lo revisa un administrador". Guías `capiGuiasCuando` (`fecha=gte./lte.`, sin anuladas, vendedor las suyas; por tipo, clientes con más, comparación).
  Hoy sigue con `capiVentasHoy` / `capiGuiasHoy`. Pruebas: `pruebaCapiFechas` (tests/pos foto capi-15-fechas; tests/guias foto capi-4-fechas).
- Capi habla y se mueve (Caja 1.60, pedido del usuario, 2026-12-26: "solo en una y probar cómo queda" antes de Guías e Inventario). Capi animado: `python3 herramientas/capi.py`
  (o `SOLO=vivo` para solo este) arma `vivo()` (AVATAR con ojos abiertos `.cv-oa` / cerrados `.cv-oc` y bocas `.cv-bs` sonrisa, `.cv-bo`, `.cv-bg`; CSS propio: parpadea cada 4,6 s y con la
  clase `hablando` en un padre mueve la boca; nada con `prefers-reduced-motion`) y lo guarda en marca/capi/vivo.svg y DENTRO de las apps de `APPS_VIVO` (entre `<!--capi-vivo-->` y
  `<!--/capi-vivo-->` como `<template id="capiVivo">`; no editarlo a mano). `capiCargarVivo()` (en `capiPintar`) cambia la imagen de `#capiBot`/`#capiCab`; `capiCara()` da una copia con
  sus propios id (`cara-vivoN`, `ojo-vivoN`) para las respuestas `.capi-r` y la tarjeta de la guía. `#capiBot` y la respuesta "asoman" (`capiAsoma`).
  Voz: `capiHablar(html, el, bot)` → `capiTextoVoz` (sin etiquetas, botones ni emojis; "$12.000" → "12.000 pesos", "N°" → "número", "%" → "por ciento", "1 × $500" → "1 de 500 pesos") y habla
  con el complemento `@capacitor-community/text-to-speech` 6.1.0 en el APK (`capiTTS()`; idioma con `isLanguageSupported`: es-CL, es-US, es-419, es-MX, es-ES; caja.yml declara
  `<queries>` TTS_SERVICE) o con `speechSynthesis` en el navegador / Windows (`capiVoces()`: español, Chile primero, luego Latinoamérica, España al final; las del equipo antes).
  `capiCallar()` (cerrar Capi, nueva respuesta, dejar la guía, app oculta). Mientras habla, `.capi-cara.hablando` y el botón `.capi-oir` dice "Callar". Nunca habla solo: botón "Escuchar"
  en cada respuesta y, si se activa, cada paso de las guías (`capiGuiaPaso`; parlante `[data-cg=voz]` en la tarjeta). Menú → Este equipo `#mCapiVoz` → `abrirCapiVoz` (`#cvGuia`,
  `#cvVel [data-v]` lenta/normal/rapida, `#cvVoz` si hay varias voces, `#cvProbar`). `pos.capi.v1.voz` = {guia, vel, voz}. Prueba: `pruebaCapiVoz` (voz simulada y complemento simulado;
  fotos capi-16-voz, capi-17-ajustes, capi-18-guia-voz). La voz real no se puede oír aquí: la prueba el usuario.
  Guías 1.34 e Inventario (pedido del usuario, 2026-12-26: "llévalo a Guías y al Inventario"): **bloque común idéntico en las tres** (desde "Capi habla (Caja 1.60, Guías 1.34 e Inventario"
  hasta el fin de `abrirCapiVoz`; si cambias uno, cambia los otros). `APPS_VIVO` = pos, guias y ../inventario/www (o `INVENTARIO=/ruta`; si no está, se salta). Guías: Menú → Este equipo
  `#mCapiVoz`, `guias.capi.v1.voz`, apps/guias/package.json y guias.yml con el complemento y `<queries>`. Inventario: Ajustes → tile `__capivoz`, ventana `#ovCapiVoz` (ahí `ventana`,
  `cerrarVentana`, `ico` y `nativo` son adaptadores de pocas líneas antes del bloque), `inventario.capi.v1.voz`, su package.json y build.yml. Pruebas: `pruebaCapiVoz` en tests/guias
  (foto capi-5-voz) y en el Inventario (fotos capi-8-voz, capi-9-ajustes-voz).
- Etapas posibles después, sin decidir: 2) buscador de precio y stock; 3) asistente con IA (clave solo en una Edge Function, nunca en la app).

## Pendiente: tarjeta de sellos digital para clientes (pedido del usuario, 2027-01-02; NO desarrollar todavía)
- Módulo propio, opcional por negocio (licencia aparte).
- Marcar productos o familias que "dan sello" y definir la regla del premio. Por definir: premio por cantidad de un producto o por monto de compra.
- QR en la boleta: único, de un solo uso y con vencimiento.
- La tarjeta del cliente es una página web (sin instalar app).
- La Caja avisa "Premio disponible" al cajero y hace el canje.
- Si se anula la venta, se descuenta el sello.
- El premio sale del inventario como movimiento "canje".
- Aviso al completar la tarjeta (acordado con el usuario, 2027-01-02): 1) la tarjeta web cambia a "¡Tarjeta completa!" al escanear el último sello, con un QR para canjear
  el premio y su fecha de vencimiento; 2) la boleta imprime "¡Completaste tus 10 sellos! Tu premio te espera" si el cliente se identificó; 3) la Caja avisa "Premio disponible" la próxima vez;
  4) botón de WhatsApp en la Caja con el mensaje listo (como el estado de cuenta del fiado; gratis). Para más adelante: WhatsApp automático (API de Meta, de pago),
  correo automático (Brevo) y avisos de Google/Apple Wallet. Maqueta (privada del usuario): https://claude.ai/artifact/QmGspwZZjQsgnTATQmtCcC
- Registro del cliente al escanear (acordado con el usuario, 2027-01-02; pantalla 7 de la maqueta): el primer escaneo suma el sello y ofrece "Crea tu tarjeta" con nombre,
  celular (WhatsApp) y correo opcional, más casilla de consentimiento (ley chilena de datos personales: solo para la tarjeta y avisos, se pueden borrar). El celular es la clave (sin
  clientes repetidos, como `fiadoClave`); el cliente queda solo en la Caja (y en Guías si da su RUT: por definir). Sin registrarse, el sello queda guardado en su celular. "Ya tengo
  tarjeta": entra con su celular, confirmado con un enlace por WhatsApp o correo (el SMS es de pago). Cada QR es de un solo uso y vence; un cliente nunca ve datos de otro.
- Posible: Capi como sello, con diseño propio. Más adelante: Google Wallet y Apple Wallet.
- Requisito previo: ventas e inventario funcionando.
- También en Guías (pedido del usuario, 2027-01-02): las guías de despacho con algunos productos marcados dan sellos al cliente (QR en el PDF de la guía).
  Por definir: si es la misma tarjeta que la de la Caja o una aparte, si cuentan también las consignaciones y si el sello se da al hacer la guía o cuando se paga
  (con el Pago de guía de la Caja 1.68); si la guía se anula, se descuenta el sello.
