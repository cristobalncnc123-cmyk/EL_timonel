-- =====================================================================
-- El Timonel · seguridad_estricta.sql — etapa 4 de la seguridad (modo estricto)
--
-- Se aplica AL FINAL (después de nucleo, seguridad, pos, admin, inventario y guias), y
-- SOLO cuando todos los equipos tienen las apps nuevas (Caja 1.20, Guías 1.7, Inventario
-- con PIN en el servidor). Se puede repetir sin daño. Si se vuelve a aplicar nucleo.sql,
-- hay que aplicar este archivo otra vez después.
--
-- Qué hace:
--  1. estricto = true: toda acción que pide pase (anular, cerrar caja, movimientos, cajas,
--     códigos, Guías, usuarios) exige el pase que entrega usuario_entrar. Las ventas
--     (pos_cobrar) se siguen recibiendo sin pase: así no se pierden las que estaban en cola.
--  2. La app ya no puede leer la huella del PIN (columna h): ve las demás columnas.
--  3. La app ya no puede escribir la tabla usuarios directo: solo con usuario_guardar.
--
-- Para volver atrás (solo si algo falla), ver el final del archivo.
-- =====================================================================

update public.seguridad_ajustes set estricto = true where id = 1;

-- Lectura de usuarios: todas las columnas menos h (se arma sola por si la tabla tiene más
-- columnas que las del script).
revoke select, insert, update, delete on public.usuarios from anon, authenticated;
do $$
declare v_cols text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum) into v_cols
    from pg_attribute
   where attrelid = 'public.usuarios'::regclass and attnum > 0 and not attisdropped and attname <> 'h';
  -- quita permisos por columna que hayan quedado de antes sobre h
  revoke select (h), insert (h), update (h) on public.usuarios from anon, authenticated;
  execute format('grant select (%s) on public.usuarios to authenticated', v_cols);
end $$;

-- ---------------------------------------------------------------------
-- VOLVER ATRÁS (no se ejecuta; copiar en el SQL Editor solo si hace falta):
--
--   update public.seguridad_ajustes set estricto = false where id = 1;
--   grant select, insert, update, delete on public.usuarios to authenticated;
-- ---------------------------------------------------------------------
