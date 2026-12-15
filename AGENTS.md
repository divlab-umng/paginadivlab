# AGENTS.md — Plataforma de Reserva de Laboratorios UMNG

Contexto de proyecto para agentes de IA (Claude Code). Léelo antes de tocar código.

> **Actualizado: diciembre 2026** (`0033` aplicada; `0032` pendiente). El
> rediseño de fondo es de agosto 2026, cuando se eliminó el login del estudiante.
> Si encuentras código o documentación que asuma que los estudiantes tienen cuenta,
> está desactualizado: ese flujo se retiró. Ver "Rediseño de agosto 2026".

## Qué es

Plataforma web para gestión, monitoreo y reserva de prácticas en los laboratorios
de la Universidad Militar Nueva Granada (UMNG). Gestiona **únicamente el aforo
físico** (cupo para entrar al laboratorio). El préstamo de máquinas, equipos o
materiales está **fuera de alcance**: no crear lógica de inventario.
El campo *Observaciones o material requerido* de `/reservar` (`0031`) es una
**nota libre** que el laboratorista lee, no un préstamo: sin catálogo de equipos,
sin estados de préstamo, sin descuento de stock. Que siga siendo solo eso.

## Stack

- **Framework**: Next.js 16 (App Router) + TypeScript + Tailwind CSS v4 (config CSS-first en `app/globals.css`, no `tailwind.config.js`).
- **Backend/DB/Auth/Storage**: Supabase (PostgreSQL). Cliente vía `@supabase/ssr`.
- **Emails**: Resend (plantillas con identidad UMNG). Envío *best-effort*, ver más abajo.
- **Códigos de barras**: `@zxing/browser` + `@zxing/library` (lectura Code 39 con la cámara).
- **Excel**: generador propio sin dependencias en `lib/xlsx.ts`.
- **Despliegue objetivo**: Vercel.
- Import alias: `@/*` apunta a la raíz del proyecto.

---

## Rediseño de agosto 2026 (lo que cambió)

El cambio de fondo: **el estudiante ya no tiene cuenta**. Antes se registraba con
correo institucional, iniciaba sesión y reservaba desde `/laboratorios`. La
usabilidad no era buena y el registro añadía fricción y carga de cumplimiento
(guardar credenciales de estudiantes bajo la Ley 1581 sin necesitarlas).

| Antes | Ahora |
|---|---|
| Estudiante con cuenta y contraseña | Formulario público sin login en `/reservar` |
| `/registro` abierto a estudiantes | Retirado. `/registro-personal` para laboratoristas y jefe |
| `/laboratorios`, `/mis-reservas` | Retiradas. Reemplazadas por `/reservar` y `/consulta` |
| Elegía lab y luego veía sus bloques | Elige **materia** → se habilitan solo sus labs |
| Lista de sesiones por día | **Calendario semanal** L–S, 6:00–19:00, selección múltiple |
| Asistencia solo con botones manuales | Botones **+ escáner del carné** (Code 39) |
| Dashboard sin métricas de semestre | Métricas por semestre + exportación a `.xlsx` |
| Solo aforo (personas) | Aforo **+ puestos de trabajo**: grupos que comparten equipo |
| `lab_admins` solo por SQL | Pantalla del jefe en `/dashboard/personal` |
| Sin autorización de datos | Casilla obligatoria + política publicada (Ley 1581) |

**El login sigue existiendo, pero solo para `laboratorista` y `jefe`.**

### Grupos de trabajo y puestos (fase 6)

Algunos labs tienen **dos recursos distintos**: aforo (personas) y puestos
(mesas, tornos, celdas). Un grupo de 4 consume 4 de aforo pero **un solo puesto**.

Se modela con `reservations.group_id`: **una fila por persona**, con el grupo
como correlación. Es deliberado — una "reserva del grupo" con los compañeros en
tabla hija rompería el escáner (cada uno escanea su carné y necesita su fila),
las métricas por estudiante y el aforo atómico.

```
personas = count(*)
puestos  = count(distinct group_id) + count(*) donde group_id is null
```

Si todos los integrantes cancelan, el grupo desaparece del conteo y el puesto se
libera solo. Si cancela uno, el grupo conserva su mesa.

**Es opcional por laboratorio.** `workstations = NULL` → sin límite de puestos;
`max_group_size` NULL o 1 → el lab no admite grupos. Los labs sin configurar se
comportan exactamente como antes.

Reglas confirmadas: **aprobación individual** (el laboratorista decide estudiante
por estudiante, no el grupo entero) y **cancelación con dos vías** (cualquiera
cancela su cupo; solo quien creó el grupo lo cancela completo).

### Alta de personal (fase 7)

`/registro-personal` → la cuenta nace con rol `estudiante`, es decir **sin
permisos**, y queda marcada con `profiles.staff_requested_at`. El jefe la habilita
en `/dashboard/personal`: asigna rol y marca los laboratorios. `set_user_role`
impide que el jefe cambie su propio rol, porque se bloquearía a sí mismo.

### Autorización de datos (Ley 1581)

Reservar exige aceptar la política; el RPC lo valida en servidor, no solo la
casilla. Se guarda en cada reserva la **versión aceptada**, la fecha y
`consent_self`: `true` = el titular autorizó, `false` = el líder del grupo
declaró tener su autorización. Esa distinción es lo que permite responder con
precisión ante un reclamo de habeas data.

La política vive en `/politica-datos` y su versión en `lib/politica-datos.ts`.
**Si cambias el texto, sube `POLITICA_VERSION`**, o quedarían reservas apuntando
a una versión cuyo contenido ya no es el que aceptaron.

---

## Infraestructura y titularidad de cuentas

**Criterio de titularidad (decidido, diciembre 2026), para toda cuenta del
proyecto:**

- **Dueño operativo:** el mantenedor, con su cuenta **institucional**
  `juans.vargas@unimilitar.edu.co`.
- **Segundo propietario:** `laboratorios@unimilitar.edu.co` (cuenta de la
  División), como respaldo por si la cuenta del mantenedor se desactiva entre
  contratos.
- **Nunca** una cuenta personal (Gmail u otra) como dueña o como acceso.

Estado de cada cuenta frente a ese criterio:

- **Repositorio**: `github.com/divlab-umng/paginadivlab` (público, ver *Despliegue en producción*). Vive bajo la organización de GitHub `divlab-umng`, propiedad de la cuenta `VARGASBORDA-JS` con el correo institucional verificado y **2FA activo**. Antes estaba en `github.com/VARGASBORDA-JS/paginadivlab` (GitHub deja redirección automática desde la URL vieja). Falta: `laboratorios@` como segundo propietario de la organización.
- **Supabase**: proyecto `reservas-labs-umng` (ref `fabvriqzqnhzxpxrunil`, región `us-east-1`) bajo la organización `divlab-umng` (tipo Educational, plan Free). La transferencia entre organizaciones **conservó URL y API keys**: `.env.local` no cambió. Falta: `laboratorios@` como segundo *Owner* de la organización.
- **Vercel**: **desplegado desde agosto de 2026** en plan Hobby. Ver la sección
  *Despliegue en producción*. **Vercel no lleva segundo propietario** (Hobby es
  de un solo usuario y no vale la pena pagar Pro para esto). Vercel no guarda
  nada irrecuperable: si se pierde la cuenta, se crea otra, se conecta el repo y
  se cargan las variables de entorno. El respaldo real está en GitHub, Supabase
  y el dominio, que sí llevan a `laboratorios@` como segundo propietario.
  **Pendiente:** cambiar el correo de inicio de sesión de Vercel a la cuenta
  institucional del mantenedor y quitar el Gmail personal. Las variables de
  entorno de producción quedan documentadas (solo los nombres, nunca los
  valores) en *Despliegue en producción*, para poder recrearla.
- **Dominio** `innovalaboratories.org` (Cloudflare Registrar): **no cumple el
  criterio todavía**. Pasa a la cuenta de Cloudflare del mantenedor con su
  institucional, con `laboratorios@` como segundo miembro con rol de
  administrador.
- **Google Cloud** (login con Google, en pausa): se crea ya con el criterio.
  Ver *Próximo paso sugerido*.

**Nota operativa (plan Free de Supabase):** los proyectos se pausan tras 7 días de inactividad de la base de datos. La pausa **no borra datos**; se reanuda desde el dashboard ("Resume project"). **Mitigado** desde noviembre de 2026 con el keep-alive de GitHub Actions (ver *Despliegue en producción*). Si el repositorio pasa 60 días sin commits, GitHub desactiva el workflow programado: se reactiva desde la pestaña Actions.

**Modelo de gobernanza (decidido, diciembre 2026):**
- Dueña del proceso: **División de Laboratorios**.
- Desarrollador y mantenedor: Juan Sebastian Vargas, por encargo de la División.
  Es **dueño operativo** de las cuentas con su correo institucional, y
  `laboratorios@unimilitar.edu.co` es **segundo propietario** de cada una (ver
  *Criterio de titularidad*).
- **Este proyecto no involucra a otras dependencias técnicas de la universidad**:
  ni infraestructura, ni correo, ni identidad dependen de ellas. No proponer
  pasos que requieran pedirles algo.

**Cumplimiento pendiente para "go-live" (entidad pública, Ley 1581 de 2012):** se
gestiona con el **área jurídica / de protección de datos de la UMNG**. La política
de `/politica-datos` debe remitir a la **política institucional de tratamiento de
datos** y a su **canal oficial de habeas data**. Además: inscripción en el RNBD
(SIC) si aplica y contrato de transmisión internacional (Supabase en EE.UU.).

> **Nota de alcance tras el rediseño:** ya no se guardan contraseñas de estudiantes,
> pero **sí datos personales** (nombre, correo, código) en la tabla `students`. La
> obligación de habeas data sigue vigente; falta el aviso y la casilla de
> autorización en el formulario de `/reservar`.

---

## Roles (RBAC)

- **estudiante** — **NO se autentica**. Usa el flujo público:
  - `/reservar`: ingresa nombre, correo institucional y código; elige materia,
    laboratorio habilitado y franjas del calendario.
  - `/consulta`: ve el estado de sus reservas y las cancela, identificándose con
    **código + correo** (ambos obligatorios).
  - El rol `estudiante` **sigue existiendo en la BD** por los perfiles antiguos.
    Si uno de ellos inicia sesión, `ROLE_HOME` lo manda a `/reservar`.
- **laboratorista** — administra **solo sus labs asignados** (`lab_admins`).
  Configura bloques horarios y aforo, aprueba/rechaza solicitudes y registra
  asistencia (manual o escaneando carnés).
- **jefe** (super admin) — vista global. Dashboard con métricas por semestre, uso
  por laboratorio, franjas de mayor demanda y exportación a Excel.

---

## Reglas de negocio (no romper)

1. **Horarios fijos, no libres**: el estudiante solo reserva en bloques predefinidos
   (`schedule_blocks`), materializados por fecha en `block_sessions`.
2. **Aforo sin sobrecupo**: una reserva `pendiente` o `aprobada` ocupa cupo. El
   control de concurrencia es atómico (bloqueo `FOR UPDATE`) dentro de los RPC.
3. **Materia → Laboratorio**: la materia elegida determina qué labs se habilitan
   (`subject_labs`). El RPC lo revalida en servidor; no confiar solo en la UI.
4. **Ventana de reserva: 4 semanas** (28 días) hacia adelante.
5. **Antelación mínima: 24 horas** antes del inicio del bloque.
6. **Selección múltiple**: hasta **10 franjas** por solicitud, con **tolerancia a
   fallos parciales** — si una se llena mientras el estudiante decide, las demás
   se crean igual y se le informa cuál falló y por qué.
7. **Asistencia desde 30 minutos antes** del inicio (para escanear en la puerta),
   y queda abierta hacia atrás para corregir después.
8. **Cancelación sin penalidad**: no hay sistema de no-shows. Cancelar libera el cupo.
9. **Correos**: al recibir la solicitud y al decidirla. Son *best-effort*: **un fallo
   de correo nunca puede tumbar una reserva**.
10. **Aprobación automática por laboratorio** (`0032`, **pendiente de aplicar**
    junto con las piezas 3–7). `laboratories.aprobacion_automatica`, `true` por
    defecto para todos: si hay cupo, la reserva nace `aprobada` dentro del mismo
    `FOR UPDATE` que controla el aforo. Manual es la excepción. El flujo
    principal **no depende del correo**: el estudiante ve la confirmación y las
    instrucciones en pantalla y en `/consulta`.
    - El **walk-in por QR sigue naciendo `pendiente`** en cualquier modo:
      anunciarse no es certificar presencia.
    - El laboratorista puede **cancelar** una reserva aprobada, con motivo
      obligatorio (`cancel_reservation_staff`), mientras la práctica no haya
      terminado ni tenga asistencia registrada. Se cancela de a una persona;
      `rechazada` queda solo para "nunca se aceptó".
    - Aprobación automática = `status = 'aprobada'` y `decided_by` nulo.
      Cancelada por el personal = `cancelled_by` no nulo (sin FK a propósito:
      sería la tercera FK hacia `profiles` y PostgREST no sabría cuál usar).

    **Correos con aprobación automática** (decididos en diciembre de 2026):

    | Momento | Automático | Manual |
    |---|---|---|
    | Crear la reserva | **Solo al líder**, uno por solicitud, con franjas e instrucciones | Al laboratorista (aviso de solicitud) |
    | Aprobar / rechazar | — | Al estudiante de esa fila |
    | Cancela el personal | Al estudiante de esa fila, con motivo | Igual |
    | Cancela el estudiante / walk-in | Nada | Nada |
    | **Jefe** | **Nunca** | **Nunca** |

    Solo al líder para no gastar el cupo de Resend (100 al día) en
    confirmaciones y que siempre quede margen para los avisos de cancelación.
    Los integrantes ven las instrucciones en `/consulta`.

Los valores de los puntos 4 a 7 viven en **constantes al inicio de cada función SQL**
(`c_ventana_dias`, `c_antelacion`, `c_max_franjas`) para que cambiarlos sea editar
una línea. Si cambias uno, cámbialo también en la UI (`SEMANAS_MAX` en
`components/publico/calendario-semanal.tsx`).

---

## Base de datos

Esquema base en `supabase/migrations/0001_init.sql`; el resto son incrementos.

### Tablas

| Tabla | Rol |
|---|---|
| `profiles` | Perfiles autenticados (personal). Extiende `auth.users`. |
| `laboratories` | Los ~50 espacios físicos. `code` = slug MAYÚSCULAS sin tildes. |
| `lab_admins` | Asignación laboratorista ↔ lab (N:M). |
| `schedule_blocks` | Bloques fijos recurrentes por día ISO (1=Lun … 7=Dom). |
| `block_sessions` | Instancia de un bloque en una fecha concreta. |
| `reservations` | Una fila = una persona en una sesión. |
| `subjects` | Materias (0009). |
| `subject_labs` | Mapeo materia → laboratorios habilitados (0009). |
| `students` | **Registro canónico del estudiante** (0010). |
| `programs` | Carreras (0019). `code` = slug MAYÚSCULAS sin tildes. |
| `subject_programs` | Mapeo materia → carreras (0019). |
| `reservation_notification_targets` | *Función*, no tabla: a quién avisar (0021). |

### La cascada carrera → materia → laboratorio (0019)

El estudiante elige en tres pasos, y cada uno filtra al siguiente. Se apoya en
**dos N:M independientes**, no en una jerarquía:

```
programs ──subject_programs──> subjects ──subject_labs──> laboratories
```

Esa independencia es la que resuelve los casos reales:

- **Biomédica** está autorizada en Metales y CIM pero no aporta materias propias:
  ve las mismas de esas carreras. Una jerarquía rígida no lo permitiría.
- **Mecánica de Fluidos** (Ambiental) y **Mecánica de Fluidos y Tuberías**
  (Civil) comparten el Cubo de Práctica, pero cada estudiante solo ve la suya.
- Una materia puede darse en varios laboratorios y un laboratorio servir a varias
  carreras, sin duplicar filas.

`reservations.program_id` guarda con qué carrera reservó cada quien: es lo que
permite después cruzar demanda por programa académico.

### `students` — la identidad canónica (importante)

`student_code` es la **clave natural única** y coincide exactamente con el número
del código de barras del carné. Toda métrica por estudiante debe agrupar por
`students.id`, **nunca por el texto del correo**.

Ojo con los dos nombres parecidos en `reservations`:

- `student_id` → `profiles(id)` — flujo autenticado histórico. Hoy suele ser `NULL`.
- `student_ref` → `students(id)` — flujo público actual. **Este es el bueno para métricas.**

Las columnas `student_name`, `student_email` y `student_code` de `reservations`
se conservan como *foto histórica* de lo que se escribió en el formulario.

### RPCs (toda mutación de reservas pasa por aquí)

**Flujo público (rol `anon` y `authenticated`):**

| RPC | Qué hace |
|---|---|
| `lab_sessions_public(lab_code, from, to)` | Materializa y devuelve las franjas de un lab con cupo y si son reservables. |
| `oferta_de_carrera(program_id)` | Materias y laboratorios de una carrera (cascada del wizard). |
| `request_group_reservations_public(session_ids[], subject_id, nombre, correo, código, miembros, consent, program_id, material)` | **El que usa la UI** (versión vigente en `0031`; `0032` le añade `estado`). Una o varias franjas, individual o en grupo; tolera fallos parciales. |
| `lookup_reservations_public(código, correo)` | Consulta sin cuenta. Exige ambos datos. Con `0032` devuelve además instrucciones de ingreso y motivo. |
| `cancel_reservation_public(id, código, correo)` | Cancela su propio cupo sin cuenta. |
| `cancel_group_reservation_public(id, código, correo)` | El líder cancela el grupo completo. |
| `request_walk_in_public(...)` | Se anuncia desde el QR de la puerta. Siempre nace `pendiente`. |
| `reservation_notification_targets(reservation_ids[])` | A quién avisar de una solicitud. Abierta a `anon`: ver deuda técnica. |

**Retiradas (cerradas a todos los roles en `0033`, se conservan en la BD):**
`request_reservations_public` y `request_reservation_public` (anteriores a `0018`:
reservaban **sin** autorización de datos), `request_reservation` y
`cancel_reservation` (flujo con cuenta de `0001`). Ninguna se llama desde la app.

**Internas (cerradas a todos en `0033`):** `upsert_student` y `ensure_sessions`.
Solo se invocan dentro de RPCs `SECURITY DEFINER`, que corren como su dueño. Con
`upsert_student` abierta, cualquiera podía sobrescribir el correo de un
estudiante y desviar sus avisos a otro buzón.

**Personal (`authenticated`):**

| RPC | Qué hace |
|---|---|
| `decide_reservation(id, approve, reason)` | Aprueba o rechaza. |
| `create_schedule_block(...)` / `deactivate_schedule_block(...)` / `my_admin_labs()` | Gestión de horarios. |
| `attendance_sessions()` | Sesiones con asistencia registrable (desde 30 min antes), con `estado`. |
| `session_attendees(session_id)` | Aprobados de la sesión, con `student_code` para el escáner. |
| `mark_attendance_by_code(session_id, código)` | **Escáner.** Marca a UNO por código de carné. |
| `mark_session_attendance(session_id, ausentes[])` | Cierra el registro de la sesión completa. |
| `student_lab_hours(código, from, to)` | Horas de un estudiante por lab y semestre. |
| `cancel_reservation_staff(id, motivo)` | **0032, pendiente de aplicar.** Cancela una reserva pendiente o aprobada con motivo obligatorio, que el estudiante ve en `/consulta`. |
| `set_lab_approval_mode(lab_id, automática)` | **0032, pendiente de aplicar.** Aprobación automática o manual por laboratorio. |

**Todas las funciones del personal llevan `revoke all … from public, anon` +
`grant execute … to authenticated`** (`0033`). Ver la trampa 13.

### Vistas

`security_invoker = true` en todas: respetan la RLS de quien consulta.

| Vista | Para qué |
|---|---|
| `v_lab_usage` | Uso agregado por laboratorio. |
| `v_demanda_horaria` | Demanda por lab + día + franja. |
| `v_ocupacion_sesion` | Ocupación por sesión. |
| `v_student_lab_hours` | Una fila por reserva **del flujo público**, con horas y semestre. |
| `v_student_lab_summary` | Agregado por estudiante + lab + semestre. |
| `v_reservas_detalle` | **Fuente del Excel.** Una fila por reserva, TODAS (LEFT JOIN). |
| `v_semestre_resumen` | Agregado por semestre para el dashboard. |

> Diferencia deliberada: `v_student_lab_hours` hace **INNER JOIN** a `students`
> (solo reservas del flujo nuevo), mientras que `v_reservas_detalle` hace **LEFT
> JOIN** para no perder las reservas antiguas en el reporte del jefe.

**Semestre** (convención colombiana): `I` = enero–junio, `II` = julio–diciembre.
Se calcula desde `session_date`, es decir el semestre en que **ocurre** la práctica.

### RLS

Activa en todas las tablas. Helpers: `user_role()`, `is_jefe()`, `is_lab_admin(lab_id)`.

- `anon` puede **leer** el catálogo (`laboratories`, `schedule_blocks`,
  `block_sessions`, `subjects`, `subject_labs`) y **ejecutar** los RPCs públicos.
- `anon` **NO** puede leer `reservations` ni `students` (datos personales). El
  seguimiento pasa por `lookup_reservations_public`.
- `anon` **NO** puede ejecutar ninguna función del personal (`0033`). Verificado
  en producción el 13 de diciembre de 2026: con `anon_puede = true` solo quedan
  las 8 públicas de la app, `session_occupancy`, los helpers `is_jefe` /
  `is_lab_admin` / `user_role` y las funciones de trigger.
- Los helpers **sí** siguen abiertos a `anon` a propósito: las políticas RLS se
  evalúan con el rol de quien consulta, y quitárselos convertiría una lectura
  vacía del catálogo en `permission denied`.
- `profiles`: RLS sin políticas de INSERT ni DELETE (los perfiles solo nacen en
  `handle_new_user`). El UPDATE de `role` lo frena `guard_role_change`. Falta
  cerrar los privilegios de tabla: ver `0034` en *Próximo paso sugerido*.

---

## Índice de migraciones

| # | Qué aporta |
|---|---|
| `0001_init` | Esquema base: tablas, RPCs, RLS, vistas. |
| `0002_grants` | GRANTs de tabla faltantes para `authenticated`. |
| `0003_seed_labs` | Los ~50 laboratorios. |
| `0004_seed_blocks` | Bloques de prueba (METALES, ROBOTICA, AUTOMATIZACION_CONTROL). |
| `0005_fix_decide_reservation` | Cast faltante a `reservation_status`. |
| `0006_schedule_blocks_mgmt` | RPCs de gestión de horarios. |
| `0007_fix_schedule_block_active` | `is_active` (no `active`) y `weekday` ISO. |
| `0008_mark_attendance` | Registro de asistencia (v1: solo tras finalizar). |
| `0009_public_student_flow` | **Materias, mapeo y flujo sin login.** |
| `0010_students_identity` | **Tabla `students` canónica** + métricas por estudiante. |
| `0011_calendar_booking` | Calendario y reserva por lotes (4 semanas, 24 h). |
| `0012_fix_public_grants` | GRANT de `subjects`/`subject_labs` a `authenticated`. |
| `0013_attendance_window` | Asistencia desde 30 min antes + columna `estado`. |
| `0014_scan_attendance` | `mark_attendance_by_code` para el escáner. |
| `0015_dashboard_export` | Vistas del dashboard/Excel + fix de `coalesce` con cadena vacía. |
| `0016_work_groups` | **Grupos de trabajo y puestos** (aforo ≠ equipos). |
| `0017_staff_management` | **Alta y gestión de personal** (registro + pantalla del jefe). |
| `0018_data_consent` | **Autorización de tratamiento de datos** (Ley 1581). |
| `0019_programs_cascade` | **Carreras** (`programs`, `subject_programs`) → cascada de 3 niveles. |
| `0020_seed_piloto` | Datos del piloto: 4 carreras, 9 materias, horarios de Metales, CIM y Diseño. |
| `0021_notification_targets` | `reservation_notification_targets`: a quién avisar de cada solicitud. |
| `0022_lab_safety_notes` | `laboratories.safety_notes`: instrucciones de ingreso por lab. |
| `0023_fix_block_deletion` | **Franja eliminada seguía en el calendario** + el borrado ahora protege reservas. |
| `0024_materiales_civil` | Laboratorio de Materiales: Ing. Civil, 6 materias y malla L–V 8:00–17:00. |
| `0025_cubo_practica` | Cubo de Práctica: Ing. Ambiental, hidráulica y fluidos. |
| `0026_walk_in` | **Entrada inmediata**: registrar al que llega sin reserva. |
| `0027_walk_in_publico` | El estudiante se anuncia solo desde un QR; el laboratorista confirma. |
| `0028_walk_in_franjas` | **El comodín acreditaba 16 h por persona**: pasa a franjas de 2 h. |
| `0029_oferta_academica` | Oferta carrera × materia × laboratorio (trigger que valida la combinación). |
| `0030_seed_cuatro_labs` | Cuatro laboratorios nuevos con su oferta. |
| `0031_material_requerido` | `reservations.material_requerido` (nota libre, ≤ 500) + `p_material` en `request_group_reservations_public`. |
| `0032_aprobacion_automatica` | **PENDIENTE DE APLICAR**, junto con el código de las piezas 3–7 (wizard, `/consulta`, correos, panel). Aprobación automática por laboratorio, `cancel_reservation_staff`, `set_lab_approval_mode` e instrucciones y motivo en `/consulta`. |
| `0033_cerrar_anon` | **APLICADA en producción el 13 de diciembre de 2026.** `is_jefe()` sin `NULL`, `guard_role_change` solo para la API, y funciones del personal cerradas a `anon`. |
| `0034_cerrar_profiles` | **PENDIENTE DE APLICAR.** `profiles` solo lectura para `authenticated` y nada para `anon` (se elimina `profiles_update`); funciones nuevas de `postgres` nacen sin `EXECUTE` para `PUBLIC`. Se puede aplicar antes que `0032`. |

> **Orden real: `0033` se aplicó ANTES que `0032`.** Es seguro en cualquier
> orden: `0033` recorre los permisos por nombre en `pg_proc` (si las funciones
> de `0032` no existen, no aparecen) y `0032` trae su propio
> `revoke … from public, anon`. `cerrar_anon.test.mjs` prueba ese orden.
>
> **Al aplicar `0032`**, repetir la consulta de permisos de la sección de
> verificación de `0033`. Con `anon_puede = true` deben seguir quedando solo las
> públicas, los helpers y los triggers.

Se aplican **pegando el archivo completo en el SQL Editor de Supabase**, en orden.
No hay CLI enlazada (`supabase/config.toml` no existe).

> **No hay registro de qué migración corrió.** Supabase no lo lleva y aquí no se
> usa la CLI. Para saber el estado real, `supabase/pruebas/diagnostico_migraciones.sql`
> le pregunta al catálogo si existe cada objeto que cada migración debía crear.
> Es la única fuente de verdad disponible.

> **Corregir una migración ya aplicada es válido si es idempotente.** Todas las
> de 0016 en adelante lo son (`create or replace`, `if not exists`,
> `on conflict`), así que ante un error se arregla el archivo y se vuelve a
> pegar, en vez de acumular migraciones-parche. No aplica a `drop … cascade`,
> `add column` sin `if not exists` ni inserts sin `on conflict`.

---

## Entrada inmediata (walk-in) — migraciones 0026 a 0028

El estudiante que llega sin reserva. Antes lo rechazaba la regla de 24 horas y
el laboratorista lo anotaba en un cuaderno: esa práctica no existía para el
aforo, ni para las métricas, ni para el histórico.

**No es un sistema paralelo.** Un walk-in produce exactamente las mismas filas
que una reserva normal —`students` + `reservations` + `block_sessions`— solo que
saltándose la antelación. Por eso `v_student_lab_hours`, el dashboard y el Excel
lo cuentan sin cambiar una línea. Una tabla `walk_ins` aparte habría obligado a
tocar cada vista y a mantener dos definiciones de "aforo" que acaban
contradiciéndose.

### El aforo es de la SESIÓN, no del laboratorio

`walk_in_session(lab_id)` resuelve dónde entra la persona, en este orden:

1. **¿Hay una sesión programada ocurriendo ahora?** Entra en ella. Si a las
   11:30 hay una práctica de 11:00–12:00 con 18 de 20 ocupados, quedan 19.
   Crear una sesión paralela habría dejado meter 20 personas más en un
   laboratorio ya lleno.
2. **Si no**, una franja de práctica libre de `walk_in_duracion_min` minutos
   (2 h por defecto), alineada desde medianoche. Su bloque va con
   `is_active = false`, así que `ensure_sessions` no lo materializa y
   `lab_sessions_public` no lo ofrece jamás en el calendario del estudiante.

Devuelve la sesión **con el bloqueo ya tomado** (`for update`), el mismo que usa
el trigger `refresh_session_count`. Por eso dos laboratoristas registrando a la
vez no pueden pasarse del aforo.

Dos columnas por laboratorio lo gobiernan, ajustables sin tocar código:

```sql
update public.laboratories
   set walk_in_capacity = 12, walk_in_duracion_min = 60
 where code = 'CIM';
```

### Quién puede hacer qué

| RPC | Rol | Qué produce |
|---|---|---|
| `register_walk_in_attendance` | `authenticated` + admin del lab | Reserva **aprobada**, `attended = true`, `checked_in_at` |
| `request_walk_in_public` | `anon` | Reserva **pendiente**, sin asistencia |

Esa separación es deliberada y es el corazón del diseño. Escribir los datos y
certificar la presencia son cosas distintas: lo primero puede hacerlo el
estudiante desde el QR de la puerta (`/entrada/<LAB_CODE>`), lo segundo no.

**Si el estudiante pudiera marcar su propia asistencia, cualquiera lo haría
desde su casa** y `v_student_lab_hours` dejaría de significar nada — con ella,
el escáner de carné habría sido trabajo perdido.

**No hay token en el QR, a propósito.** Un token es un identificador al
portador: basta fotografiarlo y compartirlo para que el grupo entero se
registre sin ir. Y no hace falta, porque lo público solo crea una solicitud
pendiente: el peor abuso posible es ruido en una lista, el mismo riesgo que ya
se acepta en `/reservar`.

**No hace falta pantalla nueva para confirmar.** `register_walk_in_attendance`
detecta si ya existe una reserva `pendiente` o `aprobada` del mismo código en
esa sesión y la convierte en asistencia en vez de duplicarla. El laboratorista
escanea el carné en el formulario que ya usa. Eso cubre tres casos con un solo
gesto: el que se anunció por QR, el que sí había reservado, y el laboratorista
que registra dos veces por error.

---

## El carné estudiantil y el escáner

Hallazgo **verificado** decodificando una foto real del carné con `zxing-cpp`:

- Formato: **CODE 39**
- Contenido: **el código estudiantil tal cual** (ej. `1234567`), el mismo que el
  estudiante escribe al reservar → el cruce es directo, sin tabla puente.
- El número largo del reverso (ej. `1455171579`) es el consecutivo del plástico:
  **no** está en el código de barras y **no** sirve para cruzar.

Por eso el lector se restringe a Code 39 (`DecodeHintType.POSSIBLE_FORMATS`): más
rápido y con menos falsos positivos. Al comparar se normaliza a solo dígitos,
porque Code 39 puede traer los delimitadores `*` y algún lector añade espacios.

**Cada escaneo persiste al instante** (un RPC por lectura). No se acumula en el
navegador: si el celular se apaga a mitad de práctica, lo registrado ya está a salvo.

> ⚠️ **La cámara exige contexto seguro (HTTPS o `localhost`).** Al probar desde el
> celular contra `npm run dev` por IP de red local (`192.168.x.x:3000`), el
> navegador **bloquea** `getUserMedia`. Usa `next dev --experimental-https` o un
> túnel. En Vercel no hay problema. El componente detecta el caso y ofrece
> entrada manual como respaldo.

---

## Correos (Resend) — **operativo desde agosto 2026**

`lib/email/resend.ts` + `lib/email/templates.ts`. Detalle completo en
`DOMINIO-Y-CORREO.md`.

**Dominio de envío:** `labs.innovalaboratories.org` (dominio propio
`innovalaboratories.org` en Cloudflare Registrar), verificado en Resend con DKIM,
SPF y MX. Región São Paulo. Remitente:
`Laboratorios UMNG <laboratorios@labs.innovalaboratories.org>`.

> **El dominio es `innovalaboratories.org` y se queda así** (decisión de
> diciembre de 2026). Enviar desde `unimilitar.edu.co` habría exigido publicar
> registros en el DNS de la universidad, y el proyecto no depende de nadie fuera
> de la División. Lo pendiente es que el dominio cumpla el *Criterio de
> titularidad* (institucional del mantenedor + `laboratorios@`).

### Los tres correos

| Momento | Destinatario | Plantilla |
|---|---|---|
| Se crea la solicitud (`pendiente`) | **Solo el laboratorista** del lab | `correoNuevaSolicitud` |
| El laboratorista **aprueba** | El estudiante | `correoPracticaAprobada` |
| El laboratorista **rechaza** | El estudiante, con el motivo | `correoSolicitudRechazada` |

Al crear la solicitud el estudiante **no** recibe nada: ya vio la confirmación en
pantalla. El aviso al laboratorista es el que dispara todo lo demás.

El correo de aprobación incluye las **instrucciones de ingreso propias del
laboratorio** (`laboratories.safety_notes`, editables en `/panel/horarios`), o
las genéricas si no están definidas.

**Son best-effort por diseño**: `enviarCorreo` no lanza excepciones y **reintenta
3 veces** con espera creciente ante fallos transitorios (red, DNS, 429, 5xx),
pero no ante definitivos (clave inválida, dominio sin verificar). Si falta
`RESEND_API_KEY`, omite el envío y lo registra; la reserva sigue siendo válida.
El panel del jefe muestra el estado y permite enviar un correo de prueba.

⚠️ Las plantillas usan **estilos en línea y tablas**, no clases ni variables CSS:
Gmail y Outlook descartan `<style>`. No "modernizar" ese HTML. Y **todo texto
que escribe una persona se escapa** antes de insertarlo (`escapar`): las
instrucciones del laboratorista y, sobre todo, lo que llega del formulario
público (nombre, compañeros de grupo, nota de material). Sin eso, un `&` o un `<`
rompen la maqueta, y un "nombre" con `<a href>` llegaría como enlace dentro de un
correo legítimo de Laboratorios UMNG. Cualquier campo nuevo pasa por `escapar`.

---

## Identidad visual UMNG

Paleta del escudo (variables en `app/globals.css`):

- `--umng-navy #0B254E` — headers, menús
- `--umng-crimson #C41E3A` — **solo** la acción principal / alertas
- `--umng-gold #FDB913` — estado "Pendiente" / detalles
- `--umng-green #2E7D32` — estado "Aprobada" / éxito

Añadido en el rediseño:

- `--umng-sky #2E9BD6` (+ `--umng-sky-50`, `--umng-sky-600`) — **acento
  interactivo**: franjas seleccionables del calendario, foco, escáner.
- `--umng-navy-50 / -100` — superficies suaves del flujo público.
- `--hero-gradient`, `--shadow-card`, `--shadow-pop`.

Clases del sistema: `.hero-umng`, `.card-elevated`, `.field-lg`, `.step-dot`,
`.pick-card`, `.chip`, `.slot` (con `data-state="libre|elegido|lleno|cerrado"`),
`.badge-*` por estado de reserva.

Tipografía: **Libre Franklin** (títulos), **Inter** (cuerpo), **IBM Plex Mono**
(datos: códigos, horas, aforos — clase `.font-data`).

---

## Estructura de carpetas

```
app/
  page.tsx                          landing pública (o redirect por rol)
  (publico)/layout.tsx              cascarón público (barra + enlaces)
  (publico)/reservar/page.tsx       wizard de reserva SIN login
  (publico)/reservar/actions.ts
  (publico)/consulta/page.tsx       seguimiento por código + correo
  (publico)/consulta/actions.ts
  (publico)/entrada/[lab]/…         destino del QR: el estudiante se anuncia
  (auth)/login/page.tsx             SOLO personal
  (auth)/actions.ts                 signIn / signOut (signUp retirado)
  (laboratorista)/panel/…           bandeja, asistencia, horarios
  (jefe)/dashboard/page.tsx         métricas
  (jefe)/dashboard/export/route.ts  descarga .xlsx
  auth/callback/route.ts
  globals.css
components/
  publico/reserva-wizard.tsx        wizard de 3 pasos
  publico/calendario-semanal.tsx    grilla L–S / 6:00–19:00
  publico/consulta-reservas.tsx
  publico/entrada-form.tsx          autoservicio de entrada inmediata
  panel/barcode-scanner.tsx         cámara + ZXing (Code 39)
  panel/attendance-section.tsx      asistencia manual + escáner
  panel/{request-inbox,decision-buttons,block-form,block-list}.tsx
  panel/{group-policy-form,safety-notes-form}.tsx
  panel/barra-sesion.tsx            nav común de las pantallas con sesión
  panel/walk-in-form.tsx            entrada inmediata (sin reserva previa)
  dashboard/{lab-usage-table,top-franjas,semestre-resumen}.tsx
  dashboard/{estado-correo,staff-manager}.tsx
  dashboard/{grafica-estados,grafica-demanda}.tsx   SVG a mano, sin librería
  auth/{login-form,staff-register-form}.tsx
lib/
  supabase/{client,server,middleware,roles}.ts
  email/{resend,templates}.ts
  xlsx.ts                           generador .xlsx sin dependencias
  politica-datos.ts                 versión, responsable y texto del consentimiento
  material-requerido.ts             tope (500) y normalización de la nota de material
proxy.ts                            raíz (convención Next 16, era middleware.ts)
supabase/migrations/                0001 … 0034
supabase/pruebas/                   scripts de diagnóstico (NO son migraciones)
  diagnostico_migraciones.sql       qué migraciones están realmente aplicadas
  diagnostico_correos.sql           por qué un laboratorista no recibe avisos
  sesion_de_prueba.sql              sesión inminente para probar el escáner
  walk_in.test.mjs                  banco PGlite: walk-in, oferta (45 casos)
  material_requerido.test.mjs       banco PGlite de 0031 (15)
  aprobacion_automatica.test.mjs    banco PGlite de 0032 (50)
  cerrar_anon.test.mjs              banco PGlite de 0033 (113), incl. orden 0033 → 0032
  cerrar_profiles.test.mjs          banco PGlite de 0034, escenario de producción y peor caso
.github/workflows/keep-alive.yml    evita que Supabase pause el proyecto Free
```

**Las gráficas del dashboard son SVG escrito a mano, no una librería.** El
proyecto no tiene Chart.js ni Recharts: traer una entera para un anillo de
cuatro tramos costaría ~150 KB de JavaScript. Un `circle` con `stroke-dasharray`
hace lo mismo con cero dependencias. Además son **componentes de servidor** (sin
`'use client'`), así que llegan como HTML. Se alimentan de `v_lab_usage`, que el
dashboard ya consultaba: **no añaden ni una consulta**.

---

## Variables de entorno (`.env.local`)

```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=     # la PUBLISHABLE (sb_publishable_…), ver abajo
NEXT_PUBLIC_SITE_URL=http://localhost:3000
RESEND_API_KEY=            # opcional: sin ella se omiten los correos
EMAIL_FROM=                # opcional: por defecto ya usa el dominio verificado
DEV_ORIGINS=               # opcional: IPs extra para probar desde el celular
```

**En Vercel (Production) los valores son otros:**

| Variable | Valor | Entornos |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | `https://labs.innovalaboratories.org` | Production + Preview |
| `EMAIL_FROM` | `Laboratorios UMNG <laboratorios@labs.innovalaboratories.org>` | Production + Preview |
| `RESEND_API_KEY` | clave `paginadivlab-prod` | **solo Production** |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | la **publishable** `sb_publishable_…`, tipo **Config** | Production (falta Preview) |

### Llaves de Supabase: publishable, no legacy (noviembre 2026)

Supabase retira las llaves *legacy* (`anon`/`service_role`, las que empiezan por
`eyJ…`) **a comienzos de 2027**. Producción, `.env.local` y el keep-alive ya usan
la **publishable** (`sb_publishable_…`), verificada en `/reservar`, `/consulta` y
el login del panel.

- **La variable conserva el nombre `NEXT_PUBLIC_SUPABASE_ANON_KEY`** a propósito:
  al código solo le importa el valor, y renombrarla obligaba a tocar
  `lib/supabase/{client,server,middleware}.ts` sin ganar nada.
- **En Vercel va como tipo *Config*, no *Secret*.** Vercel ya no deja guardar una
  `NEXT_PUBLIC_*` como Secret ("Remove the public framework prefix…"), y un Secret
  guardado no se puede convertir: hay que borrar la variable y crearla de nuevo.
  Es correcto que sea legible: la publishable está hecha para viajar al navegador.
- **La `sb_secret_…` no se usa en ningún lado** y no debe aparecer en el código,
  en Vercel ni en `.env.local`. El proyecto no necesita llave de servicio.
- **Pendiente:** marcar también *Preview* en esa variable (al recrearla quedó solo
  en Production) y, cuando lleve un par de semanas estable, **desactivar las
  llaves legacy** en Supabase → Project Settings → API Keys.

`RESEND_API_KEY` se restringe a Production a propósito: si estuviera también en
Preview, cualquier rama desplegada podría mandar correos reales a estudiantes
reales — y Preview usa **la misma base de datos** que producción.

Dos detalles que rompen cosas en silencio:

- **`NEXT_PUBLIC_SITE_URL` sin barra final.** El código concatena
  `${NEXT_PUBLIC_SITE_URL}/auth/callback`; con barra quedaría `//auth/callback`.
- **Las `NEXT_PUBLIC_*` se incrustan en el build.** Cambiarlas exige
  **redesplegar**; guardar el valor nuevo no basta.

---

## Despliegue en producción

**En línea desde agosto de 2026.** Guía completa en `DESPLIEGUE.md`.

| | |
|---|---|
| **URL principal** | `https://labs.innovalaboratories.org` |
| **URL alterna** | `https://paginadivlab.vercel.app` (sigue activa, no romper) |
| Proyecto Vercel | `paginadivlab`, plan Hobby, entorno Production sobre `main` |
| Repositorio | `divlab-umng/paginadivlab`, **público** |

> **El repositorio es público a propósito.** El plan Hobby de Vercel **no
> despliega repositorios privados que pertenezcan a una organización de GitHub**.
> Las alternativas eran pagar Pro (~20 USD/mes) o hacerlo público. Antes de
> publicarlo se auditó todo el historial: cero claves, ningún `.env` commiteado
> jamás, y se retiró un código de carné real que figuraba como ejemplo.
> Los términos del plan Hobby restringen a uso personal no comercial, y una
> plataforma institucional está en zona gris.

> **Repo público por ahora**, porque Vercel Hobby no despliega repos privados
> de una organización de GitHub. Mientras sea público: **nunca subir `.env`,
> llaves, datos de estudiantes ni documentos internos.** Plan: pasarlo a
> privado con despliegue por GitHub Actions (ver *Próximo paso sugerido*).

**Variables de entorno de producción** (solo los nombres; los valores viven en
Vercel y en `.env.local`, nunca aquí). Es lo que hay que cargar para recrear el
proyecto de Vercel desde cero; detalle de entornos en *Variables de entorno*:

| Variable | Entornos en Vercel |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Production (Preview por verificar) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Production (falta Preview) |
| `NEXT_PUBLIC_SITE_URL` | Production + Preview |
| `EMAIL_FROM` | Production + Preview |
| `RESEND_API_KEY` | **solo Production** |

`DEV_ORIGINS` es solo de desarrollo y no va en Vercel. Aparte, el keep-alive de
GitHub Actions usa dos *secrets* del repositorio: `SUPABASE_URL` y
`SUPABASE_ANON_KEY`.

**El dominio de la app y el del remitente son el mismo a propósito.** Antes la
app vivía en `paginadivlab.vercel.app` y los correos salían de
`labs.innovalaboratories.org`: para un filtro de correo eso son tres identidades
en un mismo mensaje (dice ser de la universidad, viene de un dominio
desconocido, enlaza a un tercero) — la firma clásica del phishing. Resend lo
señalaba en *Insights* como **"Ensure link URLs match sending domain"**.

En Cloudflare, `labs` es un **CNAME a Vercel en modo DNS only** (nube gris). Si
se proxia, Vercel no puede validar el dominio ni emitir el certificado.
Verificado tras el cambio: los cuatro registros de correo que cuelgan de `labs`
(`send.labs`, `resend._domainkey.labs`, `_dmarc.labs`, `links.labs`) siguen
resolviendo — un CNAME solo afecta a su propio nodo, no a sus hijos.

**Qué exige un redespliegue y qué no:**

| Cambio | ¿Redesplegar? |
|---|---|
| Horarios, laboratoristas, materias, aforo, instrucciones | **No.** Viven en Supabase, surten efecto al instante. |
| Migraciones SQL | **No**, pero aplícalas **antes** de mezclar el código que las usa. |
| Cualquier variable `NEXT_PUBLIC_*` | **Sí**, siempre. Se incrustan en el build. |
| Código | Sí — `git push origin main` lo dispara solo. |

> **Preview no es un entorno aislado: usa la MISMA base de datos que
> producción.** Lo que reserves probando en una rama son filas reales. Lo único
> que sí está separado es el correo, porque `RESEND_API_KEY` solo existe en
> Production.

**En Supabase → Authentication → URL Configuration** deben estar las tres
Redirect URLs: la del dominio propio, la de `vercel.app` y `localhost:3000`. Es
una lista blanca: quitar una deja fuera a quien tenga guardado ese enlace.
*Confirm email* está **desactivado**; el filtro real es la aprobación del jefe.

---

## Trampas conocidas (leer antes de depurar)

Cada una costó una sesión de depuración. Están documentadas también en la
migración que las corrigió.

1. **`GRANT` ≠ RLS, y hay DOS roles.** Supabase usa `anon` sin sesión y
   `authenticated` con sesión. Otorgar solo a uno produce
   `permission denied for table X` (42501) **antes** de evaluar las policies.
   Toda tabla del flujo público va a **ambos**. (`0002`, `0012`)

2. **`coalesce` y la cadena vacía.** `handle_new_user` guarda
   `full_name = coalesce(metadata, '')`, o sea **cadena vacía**, no `NULL`. Un
   `coalesce(a, b, c)` se detiene en ese `''` y deja el nombre en blanco. Usar
   `coalesce(nullif(btrim(x), ''), …)`. (`0015`)

3. **Postgres no cambia el tipo de retorno con `create or replace`.** Si agregas
   una columna a un `RETURNS TABLE`, hay que `DROP FUNCTION` primero — y **volver
   a otorgar el `GRANT`**, que se pierde con el DROP. (`0010`, `0013`)

3-bis. **`create or replace function` valida la sintaxis, NO que los alias
   existan.** Una función puede instalarse sin una sola queja y reventar al
   primer llamado. Pasó de verdad: al reescribir `lab_sessions_public` para
   añadirle un `join`, se **sustituyó** la línea del
   `cross join lateral session_occupancy(bs.id) o` en vez de conservarla,
   mientras el `select` seguía usando `o.puestos`. La migración se aplicó en
   verde y el calendario de **todos** los laboratorios murió con
   `missing FROM-clause entry for table "o"`.

   Ni el build de Next.js ni el typecheck miran dentro de una función de
   Postgres: TypeScript no valida SQL. Dos reglas que salen de ahí:

   - Al reescribir una función completa, **diferénciala contra la versión
     anterior** antes de darla por buena. Añadir no es sustituir.
   - La verificación de una migración debe **invocar** la función, no mirar el
     catálogo. Que exista no prueba que corra. (`0023`)

4. **Zona horaria.** `session_date` (date) + `start_time`/`end_time` (time sin
   zona) son "reloj de pared" de Colombia; el servidor corre en UTC. **Siempre**:
   `(session_date + hora) at time zone 'America/Bogota'` antes de comparar con `now()`.

5. **Fechas en JavaScript.** Nunca `toISOString()` para obtener `YYYY-MM-DD`:
   convierte a UTC y en Colombia devuelve el día anterior. Construir la cadena con
   `getFullYear/getMonth/getDate`. Para parsear, `new Date(iso + "T00:00:00")`.

6. **Tailwind v4 y las capas.** El CSS **sin capa** gana sobre el CSS en capas sin
   importar la especificidad. Las reglas base de `globals.css` van dentro de
   `@layer base`; si no, `h1 { color: navy }` anula un `text-white` y los títulos
   sobre fondo oscuro salen ilegibles.

7. **Reservas anónimas y los JOIN.** `reservations.student_id` es `NULL` en el
   flujo nuevo. Un `INNER JOIN` a `profiles` hace **desaparecer** al estudiante de
   la bandeja y de la asistencia. Usar LEFT JOIN + coalesce (ver trampa 2).

8. **`profiles.role` es un enum (`user_role`), no texto.** Cualquier `coalesce`
   o concatenación contra una cadena suelta hay que hacerlo sobre `p.role::text`,
   o Postgres intenta convertir esa cadena a un valor válido del enum y aborta
   con `invalid input value for enum user_role`. Consecuencia de fondo: un
   laboratorista mal configurado **no** tiene un rol raro — tiene uno de los tres
   válidos que no es el que hace falta, y eso no se ve a simple vista.

9. **"Delivered" en Resend no significa "en la bandeja de entrada".** Significa
   que el servidor del destinatario aceptó el mensaje (`250 OK`). Lo que pase
   después —bandeja, spam o cuarentena— lo decide `unimilitar.edu.co` y no deja
   rastro en Resend. Si un laboratorista dice que no le llegó y Resend marca
   *Delivered*, el problema está **dentro** de la universidad.

   **`unimilitar.edu.co` usa Google Workspace** (verificado con `nslookup` en
   diciembre de 2026: MX `aspmx.l.google.com` y alternos), no Microsoft 365.
   Hay dos lugares donde puede quedar el correo:

   - **Carpeta de Spam de Gmail**: la ve el propio destinatario (estudiante o
     laboratorista). Si está ahí, marcar **"No es spam"** ayuda a que los
     siguientes lleguen a la bandeja.
   - **Cuarentena administrativa de Google Workspace**: solo la ve el
     administrador del Workspace de la universidad. El proyecto **no gestiona
     nada allí** (ver *Modelo de gobernanza*).

   **Cómo se resuelve:** el destinatario marca **"No es spam"**, y la reputación
   del dominio mejora con el uso. Con la aprobación automática (`0032`) el
   correo **ya no es crítico**: la confirmación y las instrucciones se ven en
   pantalla y en `/consulta`, y la cancelación por el laboratorio también queda
   en `/consulta` con su motivo.

10. **Probar desde el celular: la página carga pero nada responde.** Next.js 16
   bloquea `/_next/*` cuando `next dev` se abre desde un origen distinto de
   `localhost`. Llega el HTML (renderizado en servidor) pero no el JavaScript, así
   que no hidrata: los botones no hacen nada y **no aparece ningún error en
   pantalla**. Solución: listar la IP en `allowedDevOrigins` de `next.config.ts`,
   o añadirla a `DEV_ORIGINS` en `.env.local`. Requiere reiniciar el servidor.
   Solo afecta a desarrollo.

9. **La cámara exige contexto seguro.** Ver la sección del escáner. `localhost`
   sirve; una IP de red por HTTP, no. Para el celular: flag de Chrome
   (`chrome://flags` → "Insecure origins treated as secure") o un túnel HTTPS.
   Si usas túnel, esa URL es **otro origen**: también va en `DEV_ORIGINS`.

10. **La RLS filtra por `lab_admins`.** Un laboratorista solo ve las sesiones de
    los labs que administra. Al sembrar datos de prueba, créalos en un lab
    asignado a la cuenta con la que vas a probar, o no aparecerán. El `jefe` ve
    todo, así que sirve para descartar si algo es permisos o es un error real.

11. **`create or replace view` solo AÑADE columnas al final.** Insertar una
    columna en medio falla con *"cannot change name of view column"*. Si de
    verdad hay que reordenar, toca `DROP VIEW` — y arrastra a las vistas que
    dependan de ella (p. ej. `v_semestre_resumen` depende de
    `v_reservas_detalle`), así que hay que recrearlas todas y volver a otorgar
    los `GRANT`. Casi siempre es más barato poner lo nuevo al final. (`0016`)

12. **Las horas de práctica salen de la SESIÓN, no de la persona.**

    ```sql
    round(extract(epoch from (bs.end_time - bs.start_time)) / 3600.0, 2) as horas
    ```

    Esa expresión se repite en `v_student_lab_hours`, `v_reservas_detalle`, el
    dashboard y el Excel. Consecuencia: **crear una sesión ancha infla las horas
    de todos los que estén en ella**. Ocurrió con el comodín de entrada
    inmediata: abarcaba 06:00–22:00 y acreditaba 16 horas a quien entrara diez
    minutos. Se corrigió en `0028` pasando a franjas de 2 h.

    Antes de crear una sesión con un rango amplio, preguntarse qué va a
    reportar el Excel del jefe. Y ojo con el efecto colateral: una sesión ancha
    también **agota el aforo del día entero**, porque el cupo es por sesión.

13. **Las funciones del personal estuvieron abiertas a `anon` (cerrado en
    `0033`).** Dos fallos que, juntos, dejaban a cualquiera con la llave
    publishable, **sin sesión**, aprobar reservas, ver asistentes con sus
    códigos o llamar a `set_user_role(<su uuid>, 'jefe')`:

    - **`is_jefe()` devolvía `NULL` sin sesión, no `false`.** La guarda típica
      `if not (public.is_lab_admin(x) or public.is_jefe()) then raise …` evalúa
      `not (false or NULL)` = `NULL`, **el `IF` no entra** y la función sigue.
      Lógica de tres valores: cualquier condición de permiso que pueda dar
      `NULL` hay que envolverla en `coalesce(…, false)`. `user_role()` sigue
      devolviendo `NULL` sin sesión (el enum no tiene un valor "sin rol").
    - **`grant execute … to authenticated` no quita nada.** Postgres da
      `EXECUTE` a `PUBLIC` al crear una función, y `anon` lo hereda. **Toda
      función nueva del personal lleva:**

      ```sql
      revoke all on function public.mi_funcion(...) from public, anon;
      grant execute on function public.mi_funcion(...) to authenticated;
      ```

      El `revoke` a `anon` solo sirve si también se quita a `public`. La prueba
      de una migración nueva debe comprobar `has_function_privilege('anon', …)`.

    `guard_role_change` distingue la API del SQL Editor por
    `request.jwt.claims` (solo lo fija PostgREST; `NULL` y `''` cuentan como
    "no viene de la API"). Así, desde el SQL Editor se puede seguir cambiando
    roles a mano: antes eso funcionaba **solo** gracias al mismo fallo.

    **Desde `0034`, toda función nueva creada por `postgres` nace sin
    `EXECUTE` para `PUBLIC`** (y por tanto sin `anon`), en vez de depender de
    acordarse del `revoke`. `postgres` es el rol del SQL Editor (verificado en
    producción). Lo que implica:

    - Cada función nueva necesita su `grant execute` explícito: `to anon,
      authenticated` si es pública, `to authenticated` si es del personal.
      Sin él, **nadie** de la API la puede llamar (en producción no hay
      default por esquema que le dé nada a `authenticated`).
    - Un `drop function` + `create` (trampa 3) también la deja cerrada: hay
      que volver a otorgar.
    - **Incluye las funciones de extensiones instaladas después**, si las
      instala `postgres`. Si una extensión nueva se usa en una política RLS, o
      la llama `anon`/`authenticated`, hay que otorgarle `EXECUTE` explícito o
      la consulta fallará con `permission denied`.
    - Un helper nuevo que use una política RLS leída por `anon` (como
      `is_jefe`) necesita `grant execute … to anon`, o una lectura del
      catálogo pasaría de "vacía" a `permission denied`.

    El `revoke … from public` va **sin** `in schema`: el `EXECUTE` a `PUBLIC`
    es un default global de Postgres, y un default por esquema solo puede
    añadir privilegios, no quitar uno global.

---

## Cómo verificar cambios de SQL sin tocar producción

**Ya existe un banco de pruebas listo: `supabase/pruebas/walk_in.test.mjs`.**
Reproduce las migraciones **enteras** en un Postgres efímero con
[PGlite](https://pglite.dev) (WASM) y ejecuta los RPC de verdad.

```
npm i -D @electric-sql/pglite        # NO está en package.json a propósito:
                                     # es herramienta de desarrollo
node supabase/pruebas/walk_in.test.mjs
```

Sale 0 si todo pasa. Hoy cubre 45 comprobaciones: aforo sin sobrecupo,
autorización por laboratorio, no duplicar, que el comodín no se filtre al
calendario del estudiante y que las horas acreditadas sean realistas.

Hay cinco bancos (ver *Estructura de carpetas*). **Cada uno reproduce todas
las migraciones**, así que una migración nueva se prueba en los cuatro: córrelos
todos y por separado, mirando el código de salida de cada uno.

```
node supabase/pruebas/walk_in.test.mjs
node supabase/pruebas/material_requerido.test.mjs
node supabase/pruebas/aprobacion_automatica.test.mjs
node supabase/pruebas/cerrar_anon.test.mjs
node supabase/pruebas/cerrar_profiles.test.mjs
```

> No encadenes `node … | tail && git commit`: el `&&` evalúa a `tail`, no a
> `node`, y el commit se haría aunque la prueba falle.

Para probar **permisos** de verdad, `cerrar_anon.test.mjs` hace
`set role anon` y llama a las funciones. Ojo: dentro de ese bloque, cualquier
`INSERT` directo de preparación (sesiones, bloques) también se ejecuta como
`anon` y se niega. Prepara los datos antes de cambiar de rol.

**Rutas en Windows:** `fileURLToPath(new URL("../migrations", import.meta.url))`,
nunca `.pathname`, que en Windows da `/C:/…`.

> **Correr la migración no es probarla.** `create or replace function` valida la
> sintaxis, no que los alias existan: una función se instala en verde y revienta
> al primer llamado. Pasó con `lab_sessions_public` y dejó el calendario caído
> para todos los laboratorios. **Cualquier RPC nuevo o reescrito se prueba aquí
> antes de entregarlo.**

El montaje que hace el script (stubs de `auth.users`, `auth.uid()`, los roles
`anon`/`authenticated` y la extensión `pgcrypto` de PGlite) sirve de plantilla
para probar cualquier otra cosa: se copia el archivo, se cambian los casos y se
ejecuta. Para actuar como un rol concreto basta con `update auth._sesion set uid
= …` y ajustar `profiles.role` **antes** de abrir sesión — el trigger
`guard_role_change` impide cambiarlo después.

Para el `.xlsx`, generar el archivo y volver a abrirlo con `openpyxl` en Python
confirma que Excel lo aceptará.

---

## Convenciones

- Comunicación y comentarios en **español**.
- Server Components por defecto; `'use client'` solo cuando haga falta interactividad.
- **Toda mutación de reservas pasa por RPCs `SECURITY DEFINER`.** No hacer
  INSERT/UPDATE directo a `reservations`.
- No exponer datos personales en URLs. Respetar RLS: nunca filtrar en el cliente
  lo que debe filtrar la base de datos.
- No introducir lógica de inventario/préstamo de equipos. La nota de material
  requerido (`0031`) es texto libre y así debe quedarse.
- `code` de laboratorio: slug en MAYÚSCULAS sin tildes, sin el prefijo
  "LABORATORIO" (p. ej. `METALES`, `AUTOMATIZACION_CONTROL`).

---

## Estado actual

**Funcionando y verificado end-to-end:**

- **Flujo público del estudiante**: wizard de 3 pasos en `/reservar` (identidad →
  materia/lab → calendario), reserva múltiple, pantalla de confirmación con detalle
  de fallos parciales, y seguimiento/cancelación en `/consulta`.
- **Calendario semanal** con cupo en vivo, franjas no reservables atenuadas y
  navegación de 4 semanas.
- **Panel del laboratorista**: bandeja de solicitudes (aprobar/rechazar con motivo),
  gestión de bloques horarios y registro de asistencia con insignias de estado.
- **Escáner de carné** Code 39 con cámara trasera, antirrebote, realimentación
  sonora/vibración y entrada manual de respaldo.
- **Dashboard del jefe**: tarjetas resumen, **gráfica de demanda por laboratorio**
  y **dona de estados** (SVG propio, sin librería y sin consultas extra), prácticas
  por semestre con histórico, uso por laboratorio, franjas más demandadas,
  gestión de personal y **exportación a Excel** (17 columnas).
- **Cerrar sesión** en ambos paneles (`components/panel/barra-sesion.tsx`).
- **Entrada inmediata (walk-in)**: el que llega sin reserva queda registrado con
  control de aforo atómico y sin sistema paralelo. El estudiante puede anunciarse
  solo desde un QR en la puerta (`/entrada/<LAB>`) y el laboratorista confirma su
  presencia con el carné. Migraciones `0026`–`0028`.
- **Observaciones o material requerido** (`0031`): textarea opcional en el paso 3
  de `/reservar`. La nota llega a la bandeja del laboratorista y al correo de
  aviso (escapada). Se guarda en todas las filas de un grupo. El RPC la limpia
  (blanco → `NULL`) y la recorta a 500 aunque el navegador no lo haga. Banco:
  `supabase/pruebas/material_requerido.test.mjs` (15 casos).
- **Bancos de pruebas sobre Postgres real** (`supabase/pruebas/*.test.mjs`):
  cinco bancos que reproducen todas las migraciones en PGlite y ejecutan los
  RPC. Nacieron de una caída en producción; ver la trampa 3-bis.
- **Funciones del personal cerradas a `anon`** (`0033`, aplicada el 13 de
  diciembre de 2026 y verificada con la consulta de permisos y pruebas
  manuales). Ver la trampa 13.
- **Correos operativos**: `labs.innovalaboratories.org` verificado en Resend con
  **SPF, DKIM y DMARC publicados** y entregas confirmadas a destinatarios externos.
- **Desplegado en Vercel** sobre el mismo dominio del remitente.
- **Cascada de 3 niveles** carrera → materia → laboratorio, con 6 carreras y
  24 materias sembradas.
- Infraestructura migrada a cuentas institucionales (GitHub + Supabase).

**Deuda técnica conocida:**

- **Respaldo institucional.** Hoy el proyecto depende de una persona. Falta:
  - **Oficio de la jefatura de la División** que deje por escrito que la UMNG es
    la responsable del tratamiento y que el mantenedor es desarrollador por
    encargo.
  - **Cuentas según el *Criterio de titularidad***: agregar
    `laboratorios@unimilitar.edu.co` como segundo propietario en GitHub,
    Supabase y el dominio (este último, además, pasarlo a la cuenta
    institucional del mantenedor). **Vercel no lleva segundo propietario**:
    no guarda nada irrecuperable y se recrea conectando el repo y cargando las
    variables de *Despliegue en producción*. Solo falta cambiar su correo de
    inicio de sesión a la institucional del mantenedor y quitar el Gmail
    personal.
  - **Copia de seguridad semanal** de la base: el plan Free de Supabase **no
    tiene backups automáticos**. Se guarda en el Drive de `laboratorios@`,
    **nunca en GitHub** (repositorio público) **ni en un PC personal**.
  - **Política de conservación** de los datos de estudiantes: cuánto tiempo se
    guardan y cómo se eliminan.
- **Correos en spam en `unimilitar.edu.co`.** Resend los marca *Delivered* y
  Gmail los clasifica como spam: dominio de semanas, sin reputación. Ver la
  trampa 9. Se resuelve con "No es spam" por parte del destinatario; con la
  aprobación automática el correo ya no es crítico.
- **Revisión jurídica de la política**: `/politica-datos` (versión 1.1) nombra al
  responsable en genérico y **debe aprobarla el área jurídica / de protección de
  datos de la UMNG**. Debe remitir a la política institucional de tratamiento de
  datos y a su canal oficial de habeas data (hoy `lib/politica-datos.ts` apunta a
  un buzón por confirmar). Inscribir la base en el RNBD si aplica.
- **Recuperación de contraseña**: no hay pantalla. Si un laboratorista olvida la
  suya, se resuelve por SQL (`update auth.users set encrypted_password = crypt(...)`).
- **No hay UI para gestionar materias ni carreras**: se añaden por migración. El
  jefe sí puede gestionar personal y `lab_admins` desde `/dashboard/personal`.
- **Laboratorios del piloto sin horario**: Física, Química y el Cubo de Práctica
  tienen oferta académica pero **ningún bloque publicado**, así que su calendario
  sale vacío. Se resuelve desde `/panel/horarios`, no por SQL.
- Faltan los tipos de la BD (`lib/types/database.types.ts` con
  `supabase gen types typescript`); hoy se tipan las consultas a mano con casts.
- **Rol `estudiante` legado**: los perfiles antiguos siguen en `profiles` y pueden
  iniciar sesión (van a `/reservar`). Decidir si se depuran.
- **Llaves legacy de Supabase todavía activas** (se retiran a comienzos de 2027).
  La app ya no las usa; falta desactivarlas tras un par de semanas estable y
  agregar *Preview* a la variable en Vercel. Ver *Llaves de Supabase*.
- **Privilegios de tabla de `profiles` sin cerrar** → `0034`, el siguiente
  paso de seguridad (ver *Próximo paso sugerido*).
- **`reservation_notification_targets` está abierta a `anon`** y devuelve los
  correos del personal a partir de ids de reserva. Bajo riesgo: un UUID de
  reserva no se adivina, y solo lo tiene quien acaba de reservar. Pero conviene
  moverla al servidor (resolver destinatarios sin exponer el RPC a `anon`).
- **Acaparamiento de cupos** (con `0032`): sin filtro humano, un estudiante
  puede pedir 10 franjas por solicitud y no hay tope total de reservas activas.
  Vigilarlo en el piloto. Mitigación posible: máximo de reservas activas por
  estudiante y laboratorio.
- **Las solicitudes pendientes de prácticas que ya pasaron no caducan.** En
  diciembre de 2026 había pendientes de noviembre en la bandeja. Ensucian la
  bandeja y las métricas de "pendientes". Evaluar una limpieza automática (por
  ejemplo, pasarlas a un estado final al terminar la franja). Es distinto,
  aunque relacionado, con lo de los walk-ins anunciados que no se confirman
  (ver *Walk-in, mejoras identificadas*).
- **Métricas del dashboard con aprobación automática** (`0032`): "pendientes" y
  "rechazadas" pierden sentido en los labs automáticos, y la señal nueva es
  "canceladas por el laboratorio" (`cancelled_by`). Ajuste del dashboard
  pendiente, en una pieza aparte.

---

## Próximo paso sugerido

**Seguridad: `0034`, privilegios de tabla de `profiles`.** Ni `anon` ni un
autenticado común pueden escalar de rol, pero quedan dos huecos:

- El **jefe** puede hacer `UPDATE` de `role` directamente en la tabla, sin pasar
  por `set_user_role`, y saltarse sus reglas: no cambiarse su propio rol y
  limpiar `lab_admins` cuando alguien deja de ser laboratorista.
- **Cualquier autenticado** puede editar `email`, `full_name` y
  `staff_requested_at` de su propia fila. `email` es a donde van los avisos.

La app **nunca escribe** en `profiles` (solo `select`), así que la propuesta es
`revoke insert, update, delete, truncate … from public, anon, authenticated` y
dejar solo `select` a `authenticated`. Antes de revocar `select` a `anon`:

- Revisar si alguna política RLS de otras tablas, **sobre todo las del catálogo
  que lee `/reservar`** (`laboratories`, `schedule_blocks`, `block_sessions`,
  `subjects`, `subject_labs`, la oferta), consulta `profiles` **directamente**
  y no a través de funciones `SECURITY DEFINER`. Si alguna lo hace, revocar
  rompería el flujo público.
- La prueba de `0034` debe incluir el **flujo público completo como `anon`**,
  además de los INSERT/UPDATE negados (`role` y `email`, como `anon`, como
  autenticado y como jefe).

**Aprobación automática: piezas 3 a 7**, que se despliegan junto con `0032`:
(3) server action de `/reservar` y correo al líder; (4) confirmación del wizard
con instrucciones; (5) `/consulta` con "Confirmada", instrucciones y motivo; (6)
cancelación desde el panel e interruptor del modo en `/panel/horarios`; (7)
documentación. Después, evaluar que la portada del laboratorista sea "Hoy"
(sesiones del día, asistencia y escáner) en vez de la bandeja.

**Login con Google** (en pausa desde diciembre de 2026): plan hecho, sin código.
El dominio está **confirmado como Google Workspace** (MX `aspmx.l.google.com`,
verificado con `nslookup`), así que el proveedor Google de Supabase Auth con
`hd: 'unimilitar.edu.co'` aplica a las cuentas institucionales. Plan, sin
depender de nadie fuera de la División:

- Proyecto de Google Cloud creado con la cuenta institucional del mantenedor
  (`juans.vargas@unimilitar.edu.co`, dueño), con `laboratorios@unimilitar.edu.co`
  agregada como **segundo Propietario**. Nunca con una cuenta personal.
- Pantalla de consentimiento **Externa** y **publicada** (no en modo Testing,
  que limita a usuarios de prueba y caduca los tokens).
- Solo los alcances `openid`, `email` y `profile`: no son sensibles, así que no
  hace falta la verificación de Google.
- `hd` es solo una pista: el dominio se valida en el servidor.
- **Si Google responde `admin_policy_enforced`** (el Workspace de la universidad
  bloquea apps de terceros), plan B: **restablecimiento de contraseña desde el
  panel del jefe**, y se sigue con usuario y contraseña.

**Operativo (lo que bloquea el piloto hoy):** que cada laboratorio con oferta
académica tenga **laboratorista asignado y bloques publicados**. Sin bloques el
estudiante llega al calendario y lo ve vacío; sin laboratorista asignado nadie
recibe los avisos. `supabase/pruebas/diagnostico_correos.sql` dice cuáles están
a medio configurar.

**Entregabilidad:** sin gestiones externas. Pedir a los laboratoristas y
estudiantes del piloto que, si el correo llega a Spam, lo marquen **"No es
spam"**. Con la aprobación automática el flujo no depende del correo.

**Repositorio privado:** pasar `divlab-umng/paginadivlab` a privado y desplegar
desde GitHub Actions con la CLI de Vercel (`vercel deploy --prod` con un token
guardado como *secret*), ya que Vercel Hobby no despliega repos privados de una
organización por la integración de Git. Mientras tanto, rige la regla del repo
público de *Despliegue en producción*.

**Producto:** UI para que el jefe gestione materias y carreras (hoy solo por
migración) y generar los tipos de la BD. (La recuperación de contraseña está en
*En cola*.)

**Walk-in, mejoras identificadas:**

- **No se registra la salida.** Las horas acreditadas son las de la franja, no
  las de la visita real. Medirlo exigiría un segundo escaneo al salir.
- ~~El QR se genera fuera~~ **Resuelto:** `lib/qr.ts` lo dibuja como SVG en el
  servidor y `/panel/qr/<LAB>` arma el cartel listo para imprimir.
- **Las solicitudes anunciadas y no confirmadas no caducan.** Quien se anuncia
  por QR y no aparece deja una fila `pendiente` ocupando cupo hasta que termine
  la franja. Con el volumen del piloto no molesta; a escala convendría una
  limpieza automática.

**Institucional:** aprobación de la política por el área jurídica / de
protección de datos de la UMNG, y el *Respaldo institucional* de la deuda
técnica (oficio de la jefatura, cuentas según el *Criterio de titularidad*,
copia semanal en el Drive de `laboratorios@`, política de conservación).

### En cola (después de lo actual)

- **Login con Google + recuperación de contraseña completa**: restablecimiento
  por correo (SMTP de Resend en Supabase Auth), respaldo desde el panel del jefe
  y pantalla **"Cambiar mi contraseña"** para el personal con sesión.
- **Rediseño visual de `/reservar`, `/consulta` y la confirmación** según la
  nueva portada **RESERVA LAB**. Va **después** de las piezas 3–7 de la
  aprobación automática, no antes.
- **Cartel del QR de práctica libre** (`/entrada/<LAB>`), distinto del QR de
  reserva: limpio y con un mensaje claro de para qué sirve.
