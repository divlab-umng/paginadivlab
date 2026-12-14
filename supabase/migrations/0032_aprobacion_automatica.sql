-- ============================================================================
-- UMNG · Plataforma de Reserva de Laboratorios (paginadivlab)
-- Migración 0032_aprobacion_automatica.sql — APROBACIÓN AUTOMÁTICA DE RESERVAS
-- ----------------------------------------------------------------------------
-- EL PROBLEMA
--   Antes de la plataforma, los estudiantes llenaban un formulario y se
--   presentaban: no había aprobación. La app añadió un paso manual que depende
--   del correo, y los correos caen en cuarentena en unimilitar.edu.co. Si el
--   laboratorista no entraba al panel, el estudiante nunca sabía si había quedado.
--
-- LA DECISIÓN
--   Cada laboratorio elige: `aprobacion_automatica = true` (por defecto) o
--   manual. En automático, la reserva nace 'aprobada' si hay cupo, DENTRO del
--   mismo bloqueo FOR UPDATE de la sesión que ya controla el aforo: el estado
--   solo cambia el valor que se inserta, no el control de concurrencia.
--
--   El default es true para TODOS los laboratorios, también los existentes:
--   reproduce el proceso previo y saca el correo del camino crítico. Manual es
--   la excepción (labs con equipos que exigen filtro previo).
--
-- LO QUE NO CAMBIA
--   · request_walk_in_public (QR de la puerta) sigue creando 'pendiente' en
--     cualquier modo: anunciarse no es certificar presencia (ver 0027).
--   · Las reservas ya pendientes se quedan como están: las decide el personal.
--   · request_reservations_public / request_reservation_public (0009, 0011) no
--     se tocan: la UI ya no las usa.
--
-- CANCELACIÓN POR EL PERSONAL
--   decide_reservation solo actúa sobre pendientes, y 'rechazada' significa
--   "nunca se aceptó". Usarla para retirar una reserva ya aprobada ensuciaría
--   esa métrica. Por eso un RPC aparte, cancel_reservation_staff, con motivo
--   obligatorio que el estudiante ve en /consulta.
--
--   `cancelled_by` NO tiene FK a profiles a propósito: sería la tercera FK de
--   reservations → profiles (ya están student_id y decided_by) y PostgREST no
--   sabría cuál usar en los embeds (PGRST201).
--
-- CAMBIOS DE FIRMA (trampa 3: DROP + volver a otorgar el GRANT)
--   · request_group_reservations_public: misma lista de parámetros; el retorno
--     gana `estado` AL FINAL. El código desplegado ignora la columna extra, así
--     que se puede aplicar ANTES del push.
--   · lookup_reservations_public: el retorno gana tres columnas al final.
--
-- Todo va en una transacción: si un CREATE fallara, los DROP se deshacen.
-- Idempotente: se puede volver a pegar completa.
-- ============================================================================

set search_path = public;

begin;

-- ============================================================================
-- 1. Columnas
-- ============================================================================
alter table public.laboratories
  add column if not exists aprobacion_automatica boolean not null default true;

comment on column public.laboratories.aprobacion_automatica is
  'true: la reserva del flujo público nace aprobada si hay cupo. false: nace pendiente y la decide el laboratorista. No afecta al walk-in por QR, que siempre nace pendiente.';

alter table public.reservations
  add column if not exists motivo_cancelacion text,
  add column if not exists cancelled_by       uuid;

comment on column public.reservations.motivo_cancelacion is
  'Motivo cuando la cancela el personal (cancel_reservation_staff). El estudiante lo ve en /consulta.';
comment on column public.reservations.cancelled_by is
  'Quién del personal canceló. NULL = la canceló el propio estudiante (o es histórica). Sin FK a propósito: ver 0032.';

-- ============================================================================
-- 2. Solicitud pública: el estado depende del laboratorio
-- ----------------------------------------------------------------------------
-- Cuerpo de 0031 COPIADO LITERAL. Cambios (trampa 3-bis: diferenciar contra
-- 0031 antes de darla por buena):
--   · variable v_estado, calculada tras leer el laboratorio;
--   · los dos INSERT usan v_estado y fijan decided_at si es automática
--     (decided_by queda NULL: aprobada + decided_by NULL = aprobación automática);
--   · columna `estado` al final del retorno.
-- ============================================================================
drop function if exists public.request_group_reservations_public(uuid[], uuid, text, text, text, jsonb, text, uuid, text);

create or replace function public.request_group_reservations_public(
  p_session_ids     uuid[],
  p_subject_id      uuid,
  p_leader_name     text,
  p_leader_email    text,
  p_leader_code     text,
  p_members         jsonb default '[]'::jsonb,
  p_consent_version text default null,
  p_program_id      uuid default null,
  p_material        text default null
)
returns table (
  session_id      uuid,
  ok              boolean,
  group_id        uuid,
  creadas         integer,
  error           text,
  reservation_ids uuid[],
  estado          public.reservation_status
)
language plpgsql
security definer
set search_path = public
as $$
declare
  c_ventana_dias constant integer  := 28;
  c_antelacion   constant interval := interval '24 hours';
  c_max_franjas  constant integer  := 10;
  c_max_filas    constant integer  := 40;

  v_consent    text := nullif(btrim(coalesce(p_consent_version, '')), '');
  -- 0031: nota libre del estudiante. En blanco → NULL; se recorta a 500 caracteres.
  -- btrim con la lista explícita: por defecto solo quita espacios, y un textarea
  -- con solo saltos de línea se guardaría como "nota" vacía.
  v_material   text := left(nullif(btrim(coalesce(p_material, ''), E' \t\r\n'), ''), 500);
  v_ids        uuid[];
  v_sid        uuid;
  v_session    public.block_sessions;
  v_lab        public.laboratories;
  v_grupo      uuid;
  v_personas   integer;
  v_puestos    integer;
  v_creadas    integer;
  v_tam        integer;
  v_miembros   jsonb;
  v_m          jsonb;
  v_est        uuid;
  v_student    public.students;
  v_res_ids    uuid[];
  v_new_id     uuid;
  -- 0032: 'aprobada' si el laboratorio es automático, 'pendiente' si es manual.
  v_estado     public.reservation_status;
begin
  if v_consent is null then
    raise exception 'Debes autorizar el tratamiento de tus datos personales para reservar';
  end if;

  if p_program_id is not null and not exists (
    select 1 from public.subject_programs sp
     where sp.subject_id = p_subject_id and sp.program_id = p_program_id
  ) then
    raise exception 'La materia seleccionada no corresponde a tu carrera';
  end if;

  select array_agg(distinct x) into v_ids
    from unnest(coalesce(p_session_ids, '{}'::uuid[])) as t(x)
   where x is not null;

  if v_ids is null or array_length(v_ids, 1) is null then
    raise exception 'No seleccionaste ninguna franja horaria';
  end if;
  if array_length(v_ids, 1) > c_max_franjas then
    raise exception 'Puedes solicitar máximo % franjas por solicitud', c_max_franjas;
  end if;

  select coalesce(jsonb_agg(m), '[]'::jsonb) into v_miembros
  from (
    select distinct on (regexp_replace(m ->> 'codigo', '[^0-9]', '', 'g')) m
    from jsonb_array_elements(coalesce(p_members, '[]'::jsonb)) as m
    where regexp_replace(m ->> 'codigo', '[^0-9]', '', 'g')
          <> regexp_replace(coalesce(p_leader_code, ''), '[^0-9]', '', 'g')
  ) s;

  v_tam := 1 + jsonb_array_length(v_miembros);

  if array_length(v_ids, 1) * v_tam > c_max_filas then
    raise exception 'Demasiadas reservas de una vez (% franjas × % personas). Divide la solicitud.',
      array_length(v_ids, 1), v_tam;
  end if;

  foreach v_sid in array v_ids
  loop
    begin
      v_res_ids := '{}'::uuid[];

      select * into v_session from public.block_sessions where id = v_sid for update;
      if not found then raise exception 'La franja ya no existe'; end if;

      select * into v_lab from public.laboratories where id = v_session.lab_id;

      -- 0032: se decide aquí, con la sesión ya bloqueada.
      v_estado := case when v_lab.aprobacion_automatica
                       then 'aprobada'::reservation_status
                       else 'pendiente'::reservation_status end;

      if v_tam > greatest(coalesce(v_lab.max_group_size, 1), 1) then
        if coalesce(v_lab.max_group_size, 1) <= 1 then
          raise exception 'Este laboratorio no admite grupos: cada estudiante reserva individualmente';
        else
          raise exception 'Este laboratorio admite grupos de máximo % personas', v_lab.max_group_size;
        end if;
      end if;

      if not exists (
        select 1 from public.subject_labs sl
         where sl.lab_id = v_session.lab_id and sl.subject_id = p_subject_id
      ) then
        raise exception 'La materia seleccionada no habilita este laboratorio';
      end if;

      if v_session.status <> 'abierta'::session_status then
        raise exception 'La franja no está disponible';
      end if;
      if v_session.session_date > current_date + c_ventana_dias then
        raise exception 'Solo puedes reservar hasta 4 semanas por adelantado';
      end if;
      if ((v_session.session_date + v_session.start_time) at time zone 'America/Bogota')
           < now() + c_antelacion then
        raise exception 'Debes reservar con al menos 24 horas de anticipación';
      end if;

      select o.personas, o.puestos into v_personas, v_puestos
        from public.session_occupancy(v_sid) o;

      if v_personas + v_tam > v_session.capacity then
        raise exception 'No hay aforo suficiente: quedan % cupos y son % personas',
          greatest(v_session.capacity - v_personas, 0), v_tam;
      end if;

      if v_session.workstations is not null
         and v_puestos + 1 > v_session.workstations then
        raise exception 'No quedan puestos de trabajo disponibles en esta franja';
      end if;

      v_grupo := case when v_tam > 1 then gen_random_uuid() else null end;
      v_creadas := 0;

      v_est := public.upsert_student(p_leader_code, p_leader_name, p_leader_email);
      select * into v_student from public.students where id = v_est;

      update public.students
         set consent_version = v_consent, consent_accepted_at = now()
       where id = v_est;

      if exists (
        select 1 from public.reservations r
         where r.session_id = v_sid and r.student_ref = v_est
           and r.status in ('pendiente'::reservation_status, 'aprobada'::reservation_status)
      ) then
        raise exception 'Ya tienes una reserva activa para esta franja';
      end if;

      insert into public.reservations
        (session_id, student_id, student_ref, subject_id, program_id, group_id, is_group_leader,
         student_name, student_email, student_code, status, decided_at,
         consent_version, consent_accepted_at, consent_self, material_requerido)
      values
        (v_sid, null, v_est, p_subject_id, p_program_id, v_grupo, (v_tam > 1),
         v_student.full_name, v_student.email, v_student.student_code,
         v_estado,
         case when v_estado = 'aprobada'::reservation_status then now() end,
         v_consent, now(), true, v_material)
      returning id into v_new_id;
      v_res_ids := v_res_ids || v_new_id;
      v_creadas := v_creadas + 1;

      for v_m in select * from jsonb_array_elements(v_miembros)
      loop
        v_est := public.upsert_student(
          v_m ->> 'codigo', v_m ->> 'nombre', v_m ->> 'correo'
        );
        select * into v_student from public.students where id = v_est;

        if exists (
          select 1 from public.reservations r
           where r.session_id = v_sid and r.student_ref = v_est
             and r.status in ('pendiente'::reservation_status, 'aprobada'::reservation_status)
        ) then
          raise exception 'El estudiante % ya tiene una reserva activa en esta franja',
            v_student.full_name;
        end if;

        insert into public.reservations
          (session_id, student_id, student_ref, subject_id, program_id, group_id, is_group_leader,
           student_name, student_email, student_code, status, decided_at,
           consent_version, consent_accepted_at, consent_self, material_requerido)
        values
          (v_sid, null, v_est, p_subject_id, p_program_id, v_grupo, false,
           v_student.full_name, v_student.email, v_student.student_code,
           v_estado,
           case when v_estado = 'aprobada'::reservation_status then now() end,
           v_consent, now(), false, v_material)
        returning id into v_new_id;
        v_res_ids := v_res_ids || v_new_id;
        v_creadas := v_creadas + 1;
      end loop;

      session_id := v_sid; ok := true; group_id := v_grupo;
      creadas := v_creadas; error := null; reservation_ids := v_res_ids;
      estado := v_estado;
      return next;

    exception when others then
      session_id := v_sid; ok := false; group_id := null;
      creadas := 0; error := sqlerrm; reservation_ids := '{}'::uuid[];
      estado := null;
      return next;
    end;
  end loop;
end;
$$;

grant execute on function public.request_group_reservations_public(uuid[], uuid, text, text, text, jsonb, text, uuid, text)
  to anon, authenticated;

-- ============================================================================
-- 3. Cancelación por el personal, con motivo
-- ----------------------------------------------------------------------------
-- · Solo el admin del laboratorio o el jefe.
-- · Solo reservas 'pendiente' o 'aprobada', de una persona a la vez (igual que
--   la aprobación individual de los grupos: el resto conserva su cupo).
-- · Solo mientras la sesión no haya terminado: después, lo que corresponde es
--   registrar la asistencia, no reescribir el histórico.
-- · No si ya registró asistencia.
-- Orden de bloqueo: primero la sesión, luego la reserva — el mismo que usan la
-- solicitud y el trigger refresh_session_count, para no provocar interbloqueos.
-- ============================================================================
create or replace function public.cancel_reservation_staff(
  p_reservation_id uuid,
  p_motivo         text
)
returns public.reservations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_motivo  text := left(nullif(btrim(coalesce(p_motivo, ''), E' \t\r\n'), ''), 500);
  v_sid     uuid;
  v_session public.block_sessions;
  v_res     public.reservations;
begin
  select r.session_id into v_sid from public.reservations r where r.id = p_reservation_id;
  if v_sid is null then raise exception 'Reserva no encontrada'; end if;

  select * into v_session from public.block_sessions where id = v_sid for update;
  select * into v_res from public.reservations where id = p_reservation_id for update;

  -- coalesce: sin sesión, is_jefe() devuelve NULL (no false), y `not (false or
  -- NULL)` es NULL: el IF no lanzaría y la función seguiría de largo.
  if not coalesce(public.is_lab_admin(v_session.lab_id) or public.is_jefe(), false) then
    raise exception 'No administras este laboratorio';
  end if;
  if v_motivo is null or length(v_motivo) < 5 then
    raise exception 'Escribe el motivo de la cancelación: el estudiante lo verá';
  end if;
  if v_res.status not in ('pendiente'::reservation_status, 'aprobada'::reservation_status) then
    raise exception 'Solo se pueden cancelar reservas pendientes o aprobadas';
  end if;
  if v_res.attended is true then
    raise exception 'Esta persona ya registró asistencia: no se puede cancelar';
  end if;
  if ((v_session.session_date + v_session.end_time) at time zone 'America/Bogota') <= now() then
    raise exception 'La práctica ya terminó: registra la asistencia en lugar de cancelar';
  end if;

  update public.reservations
     set status             = 'cancelada'::reservation_status,
         cancelled_at       = now(),
         cancelled_by       = auth.uid(),
         motivo_cancelacion = v_motivo
   where id = p_reservation_id
   returning * into v_res;

  return v_res;
end;
$$;

-- Solo personal. `grant to authenticated` NO basta: Postgres da EXECUTE a
-- PUBLIC por defecto, y anon lo hereda (ver 0033 y la trampa en AGENTS.md).
revoke all on function public.cancel_reservation_staff(uuid, text) from public, anon;
grant execute on function public.cancel_reservation_staff(uuid, text) to authenticated;

-- ============================================================================
-- 4. Modo de aprobación del laboratorio (mismo permiso que set_lab_group_policy)
-- ============================================================================
create or replace function public.set_lab_approval_mode(
  p_lab_id     uuid,
  p_automatica boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- coalesce: ver cancel_reservation_staff (sin sesión, is_jefe() es NULL).
  if not coalesce(public.is_lab_admin(p_lab_id) or public.is_jefe(), false) then
    raise exception 'No administras este laboratorio';
  end if;
  if p_automatica is null then
    raise exception 'Indica si la aprobación es automática o manual';
  end if;

  update public.laboratories
     set aprobacion_automatica = p_automatica
   where id = p_lab_id;
end;
$$;

revoke all on function public.set_lab_approval_mode(uuid, boolean) from public, anon;
grant execute on function public.set_lab_approval_mode(uuid, boolean) to authenticated;

-- ============================================================================
-- 5. Consulta del estudiante: instrucciones de ingreso y motivo
-- ----------------------------------------------------------------------------
-- El correo puede no llegar (cuarentena), así que /consulta debe bastar por sí
-- sola: instrucciones del laboratorio y, si la rechazaron o la canceló el
-- personal, el motivo. safety_notes no es dato personal: es texto del lab.
-- Columnas nuevas AL FINAL; cambia el retorno → DROP + GRANT (trampa 3).
-- ============================================================================
drop function if exists public.lookup_reservations_public(text, text);

create or replace function public.lookup_reservations_public(
  p_student_code  text,
  p_student_email text
)
returns table (
  reservation_id            uuid,
  status                    public.reservation_status,
  lab_code                  text,
  lab_name                  text,
  subject_name              text,
  session_date              date,
  start_time                time,
  end_time                  time,
  created_at                timestamptz,
  group_id                  uuid,
  es_lider                  boolean,
  integrantes               integer,
  safety_notes              text,
  motivo                    text,
  cancelada_por_laboratorio boolean
)
language sql
security definer
set search_path = public
as $$
  select r.id, r.status, l.code, l.name, sub.name,
         bs.session_date, bs.start_time, bs.end_time, r.created_at,
         r.group_id, r.is_group_leader,
         case when r.group_id is null then 1
              else (select count(*)::int from public.reservations g
                     where g.group_id = r.group_id
                       and g.status in ('pendiente'::reservation_status,
                                        'aprobada'::reservation_status))
         end,
         nullif(btrim(l.safety_notes), ''),
         case r.status
           when 'cancelada'::reservation_status then nullif(btrim(r.motivo_cancelacion), '')
           when 'rechazada'::reservation_status then nullif(btrim(r.decision_reason), '')
         end,
         (r.status = 'cancelada'::reservation_status and r.cancelled_by is not null)
    from public.reservations r
    join public.block_sessions bs on bs.id = r.session_id
    join public.laboratories   l  on l.id  = bs.lab_id
    left join public.subjects  sub on sub.id = r.subject_id
   where r.student_code = btrim(p_student_code)
     and lower(r.student_email) = lower(btrim(p_student_email))
   order by bs.session_date desc, bs.start_time;
$$;

grant execute on function public.lookup_reservations_public(text, text) to anon, authenticated;

commit;

-- Que PostgREST vea las firmas nuevas sin esperar a su recarga periódica.
notify pgrst, 'reload schema';

-- ============================================================================
-- VERIFICACIÓN (tras aplicar)
--   select code, aprobacion_automatica from public.laboratories order by code;
--   -- Debe ser 1 (sin sobrecargas):
--   select count(*) from pg_proc where proname = 'request_group_reservations_public';
--   -- Invocar, no solo mirar el catálogo (trampa 3-bis): con datos falsos debe
--   -- devolver una fila con ok = false, no un error de SQL.
--   select ok, error, estado from public.request_group_reservations_public(
--     array[gen_random_uuid()], gen_random_uuid(), 'x', 'x@unimilitar.edu.co', '1', '[]', '1.1');
--   select * from public.lookup_reservations_public('0', 'nadie@unimilitar.edu.co');
-- ============================================================================
