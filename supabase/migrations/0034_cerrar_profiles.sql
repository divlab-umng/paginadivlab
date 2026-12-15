-- ============================================================================
-- 0034_cerrar_profiles.sql
-- ----------------------------------------------------------------------------
-- Cierra los dos huecos que quedaron tras 0033 y hace que toda función nueva
-- nazca cerrada.
--
-- 1. profiles: solo lectura para `authenticated`, nada para `anon`.
--    Antes (0002) `authenticated` tenía SELECT + UPDATE, y con la política
--    profiles_update cualquier sesión podía editar su propio `email`,
--    `full_name` y `staff_requested_at` (email es a donde van los avisos), y
--    el jefe podía cambiar `role` con un UPDATE directo, saltándose las reglas
--    de set_user_role (no cambiarse su propio rol, limpiar lab_admins).
--
--    La app NUNCA escribe en profiles con el rol del usuario. Todas las
--    escrituras van por funciones SECURITY DEFINER, que corren como su dueño y
--    no dependen de estos privilegios:
--      · handle_new_user  → INSERT al registrarse (staff_requested_at sale de
--                           raw_user_meta_data.staff_request, ver 0017)
--      · set_user_role    → UPDATE de role (solo jefe, nunca el propio)
--    Si algún día hace falta que el usuario edite algo (p. ej. su nombre), se
--    otorga UPDATE de ESA columna: `grant update (full_name) on …`.
--
--    `authenticated` conserva SELECT porque lo necesitan: lib/supabase/roles.ts,
--    panel/page.tsx, las vistas security_invoker que hacen join a profiles
--    (v_reservas_detalle, v_student_lab_hours y sus derivadas) y
--    student_lab_hours (SECURITY INVOKER a propósito). Ninguna política RLS de
--    otra tabla consulta profiles directamente: todas usan los helpers
--    SECURITY DEFINER, así que cerrar a anon no rompe el flujo público.
--
-- 2. Funciones nuevas cerradas por defecto.
--    Postgres da EXECUTE a PUBLIC al crear cualquier función (default GLOBAL),
--    y anon lo hereda. Es el origen de la trampa 13. Desde aquí, lo que cree
--    `postgres` (el rol del SQL Editor) nace sin EXECUTE para PUBLIC: cada
--    función pública debe llevar su `grant execute … to anon, authenticated`
--    y cada una del personal su `grant … to authenticated`, como ya hacen.
--
--    OJO: un default POR ESQUEMA solo puede AÑADIR privilegios, no quitar uno
--    global. Por eso el revoke a PUBLIC va SIN `in schema`. Aplica también a
--    funciones de extensiones que `postgres` instale después.
--
-- No toca funciones ya existentes (create or replace conserva sus permisos).
-- Idempotente: se puede volver a pegar completa.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. profiles
-- ----------------------------------------------------------------------------
revoke all on table public.profiles from public, anon, authenticated;
grant select on table public.profiles to authenticated;

-- Sin UPDATE para nadie de la API, la política queda sin uso. Se elimina para
-- que nadie lea en ella que editar el perfil está permitido. Con RLS activa y
-- sin política de UPDATE, aunque alguien otorgara el privilegio por error, el
-- UPDATE no afectaría ninguna fila.
drop policy if exists profiles_update on public.profiles;

-- guard_role_change (0033) se mantiene como segunda barrera.

-- ----------------------------------------------------------------------------
-- 2. Default privileges de las funciones que cree `postgres`
-- ----------------------------------------------------------------------------
-- La línea clave: quita el EXECUTE a PUBLIC que Postgres da por defecto.
alter default privileges for role postgres
  revoke execute on functions from public;

-- Protección adicional: hoy (diciembre de 2026) no hay ninguna fila de
-- pg_default_acl para el esquema public, así que esto no revoca nada. Evita
-- que un default por esquema que otorgue EXECUTE a anon (como el que trae
-- Supabase en proyectos nuevos) reabra el hueco en el futuro.
alter default privileges for role postgres in schema public
  revoke execute on functions from anon;

notify pgrst, 'reload schema';

commit;

-- ============================================================================
-- Verificación (correr aparte, después de aplicar)
-- ----------------------------------------------------------------------------
-- a) Privilegios de tabla: debe quedar SOLO "authenticated | SELECT".
--
--   select grantee, privilege_type
--     from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'profiles'
--      and grantee in ('anon','authenticated','public')
--    order by 1, 2;
--
-- b) La política de UPDATE ya no existe (debe quedar solo profiles_select):
--
--   select policyname, cmd from pg_policies
--    where schemaname = 'public' and tablename = 'profiles';
--
-- c) Default privileges: debe aparecer una fila de postgres (global, tipo f)
--    sin PUBLIC en el ACL:
--
--   select pg_get_userbyid(defaclrole) as rol,
--          coalesce(defaclnamespace::regnamespace::text, '(global)') as esquema,
--          defaclobjtype, defaclacl
--     from pg_default_acl
--    where pg_get_userbyid(defaclrole) = 'postgres';
--
-- d) Una función nueva nace cerrada (crear, mirar y borrar):
--
--   create function public._prueba_0034() returns int language sql as 'select 1';
--   select has_function_privilege('anon', 'public._prueba_0034()', 'execute') as anon,
--          has_function_privilege('authenticated', 'public._prueba_0034()', 'execute') as auth;
--   drop function public._prueba_0034();
--   -- esperado: anon = false, auth = false
--
-- e) Repetir la consulta de permisos de funciones de 0033: no debe cambiar.
-- ============================================================================
