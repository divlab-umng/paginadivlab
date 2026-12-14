-- ============================================================================
-- UMNG · Plataforma de Reserva de Laboratorios (paginadivlab)
-- Migración 0033_cerrar_anon.sql — CIERRA LAS FUNCIONES DEL PERSONAL A `anon`
-- ----------------------------------------------------------------------------
-- EL HUECO (verificado en producción, diciembre 2026)
--   Dos fallos que juntos dejaban las funciones del personal abiertas a
--   cualquiera con la llave publishable, SIN sesión:
--
--   1. is_jefe() devolvía NULL sin sesión, no false: user_role() no encuentra
--      perfil y `NULL = 'jefe'` es NULL. Entonces la guarda típica
--        if not (public.is_lab_admin(x) or public.is_jefe()) then raise …
--      evalúa `not (false or NULL)` = NULL, el IF no entra y la función sigue.
--      Afectaba a ~20 funciones y al trigger guard_role_change.
--
--   2. `grant execute … to authenticated` NO quita nada: Postgres da EXECUTE a
--      PUBLIC al crear una función, y anon lo hereda. Solo
--      deactivate_schedule_block (0023) hacía `revoke all … from public`, y por
--      eso fue la única que salió con anon_puede = false.
--
--   Combinados: un anónimo podía aprobar reservas, ver asistentes con sus
--   códigos, o registrarse en /registro-personal, cerrar sesión y llamar a
--   set_user_role(<su uuid>, 'jefe'). Revisión de perfiles en producción: sin
--   señales de que se haya aprovechado.
--
-- EL ARREGLO
--   1. is_jefe() nunca devuelve NULL. Corrige de un golpe todas las guardas.
--   2. guard_role_change: un cambio de rol por la API exige ser jefe. Desde el
--      SQL Editor (sin request.jwt.claims) se permite: es la vía de
--      administración documentada y la que usan los bancos de prueba.
--   3. Funciones del personal: revoke from public, anon + grant a authenticated.
--   4. Funciones internas o retiradas: revoke a todos (no las llama la app).
--
-- LO QUE NO SE TOCA (abierto a anon a propósito)
--   · RPC públicos que usa la app: request_group_reservations_public,
--     lookup_reservations_public, cancel_reservation_public,
--     cancel_group_reservation_public, lab_sessions_public, oferta_de_carrera,
--     request_walk_in_public, reservation_notification_targets.
--   · session_occupancy (solo conteos).
--   · Helpers is_jefe / is_lab_admin / user_role: las políticas RLS se evalúan
--     con el rol de quien consulta; quitárselos a anon convertiría lecturas
--     vacías del catálogo en "permission denied".
--   · Funciones de trigger: no se pueden invocar como RPC.
--
-- ORDEN DE APLICACIÓN
--   Se aplica ANTES que 0032. Por eso los permisos se recorren por NOMBRE en
--   pg_proc: si cancel_reservation_staff o set_lab_approval_mode aún no
--   existen, simplemente no aparecen (0032 trae su propio revoke). Además
--   cubre cualquier sobrecarga antigua que hubiera quedado en producción.
--
-- Idempotente y en una sola transacción.
-- ============================================================================

set search_path = public;

begin;

-- ============================================================================
-- 1. is_jefe(): false sin sesión, nunca NULL
-- ----------------------------------------------------------------------------
-- is_lab_admin() no necesita cambio: es un exists(), que nunca es NULL.
-- user_role() SIGUE devolviendo NULL sin sesión (el enum no tiene un valor
-- "sin rol"); su único otro uso, request_reservation (0001), corta antes con
-- `auth.uid() is null`, y queda además retirada en la sección 4.
-- ============================================================================
create or replace function public.is_jefe()
returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce(public.user_role() = 'jefe', false); $$;

-- ============================================================================
-- 2. guard_role_change(): segunda barrera contra el auto-ascenso
-- ----------------------------------------------------------------------------
-- request.jwt.claims solo lo fija PostgREST (llamadas desde la app o la API).
-- current_setting(…, true) devuelve NULL si nunca se fijó y '' si se fijó
-- vacío: ambos se tratan igual, como "no viene de la API".
--
-- Antes: `not public.is_jefe()` era NULL sin sesión y dejaba pasar cualquier
-- cambio. Solo arreglar is_jefe() habría bloqueado también el SQL Editor, que
-- funcionaba únicamente gracias al mismo fallo.
-- ============================================================================
create or replace function public.guard_role_change()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_desde_api boolean :=
    nullif(btrim(coalesce(current_setting('request.jwt.claims', true), '')), '') is not null;
begin
  if new.role is distinct from old.role
     and v_desde_api
     and not public.is_jefe() then
    raise exception 'No tienes permiso para cambiar roles';
  end if;
  return new;
end;
$$;

-- ============================================================================
-- 3 y 4. Permisos
-- ----------------------------------------------------------------------------
-- OJO: el revoke a anon solo sirve si también se quita a PUBLIC, porque anon
-- hereda de PUBLIC. Por eso siempre van los dos juntos.
-- ============================================================================
do $$
declare
  -- Funciones del personal: solo authenticated (su guarda interna decide quién).
  v_personal text[] := array[
    'attendance_sessions',
    'cancel_reservation_staff',        -- 0032 (si ya está aplicada)
    'create_schedule_block',
    'deactivate_schedule_block',
    'decide_reservation',
    'list_labs_for_admin',
    'list_staff',
    'lookup_student_by_code',
    'mark_attendance_by_code',
    'mark_session_attendance',
    'my_admin_labs',
    'register_walk_in_attendance',
    'session_attendees',
    'set_lab_admins',
    'set_lab_approval_mode',           -- 0032 (si ya está aplicada)
    'set_lab_group_policy',
    'set_lab_safety_notes',
    'set_user_role',
    'sincronizar_catalogo_desde_oferta',
    'student_lab_hours'
  ];
  -- Internas o retiradas: nadie las llama con .rpc() (verificado con grep en
  -- app/, lib/ y components/). Las que siguen en uso lo hacen desde funciones
  -- SECURITY DEFINER, que corren como su dueño y no necesitan este permiso.
  --   upsert_student      → permitía sobrescribir el correo de un estudiante
  --                         y desviar a otro buzón sus avisos.
  --   ensure_sessions     → permitía materializar sesiones a voluntad.
  --   request_reservation_public / request_reservations_public → anteriores a
  --                         0018: reservaban SIN autorización de datos.
  --   request_reservation / cancel_reservation → flujo con cuenta de 0001.
  v_cerradas text[] := array[
    'upsert_student',
    'ensure_sessions',
    'request_reservation_public',
    'request_reservations_public',
    'request_reservation',
    'cancel_reservation'
  ];
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = any (v_personal)
  loop
    execute format('revoke all on function %s from public, anon', v_fn);
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;

  for v_fn in
    select p.oid::regprocedure
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = any (v_cerradas)
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
  end loop;
end;
$$;

commit;

notify pgrst, 'reload schema';

-- ============================================================================
-- VERIFICACIÓN (tras aplicar, en el SQL Editor)
--   select public.is_jefe();   -- false (antes: NULL)
--
--   Permisos de TODAS las funciones de public. Con anon_puede = true solo deben
--   quedar: las 8 públicas de la app, session_occupancy, is_jefe,
--   is_lab_admin, user_role y las de trigger (es_trigger = true).
--
--   select p.proname,
--          pg_get_function_identity_arguments(p.oid)                as args,
--          has_function_privilege('anon', p.oid, 'execute')          as anon_puede,
--          has_function_privilege('authenticated', p.oid, 'execute') as auth_puede,
--          p.prorettype = 'trigger'::regtype                         as es_trigger
--     from pg_proc p
--     join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public'
--      and not exists (select 1 from pg_depend d
--                       where d.objid = p.oid and d.deptype = 'e')
--    order by anon_puede desc, es_trigger, p.proname;
-- ============================================================================
