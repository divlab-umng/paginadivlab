// ============================================================================
// supabase/pruebas/aprobacion_automatica.test.mjs — banco de pruebas de 0032
// ----------------------------------------------------------------------------
// Reproduce TODAS las migraciones en PGlite e INVOCA los RPC de verdad (trampa
// 3-bis: que la función exista no prueba que corra).
//
//   npm i -D @electric-sql/pglite      (o --no-save: no va en package.json)
//   node supabase/pruebas/aprobacion_automatica.test.mjs
//
// LÍMITE CONOCIDO: PGlite es UNA sola conexión, así que no puede reproducir
// dos transacciones simultáneas. Lo que se prueba es que el camino automático
// pasa por la misma verificación de aforo y puestos, tras el FOR UPDATE de la
// sesión, y que en secuencia no hay sobrecupo. La garantía ante concurrencia
// real la sigue dando ese FOR UPDATE, que 0032 no toca.
// ============================================================================

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("../migrations", import.meta.url));
const db = new PGlite({ extensions: { pgcrypto } });

// --- Stubs de lo que Supabase aporta y PGlite no ---------------------------
await db.exec(`
  create extension if not exists pgcrypto;
  create schema if not exists auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    raw_user_meta_data jsonb default '{}'::jsonb,
    encrypted_password text,
    created_at timestamptz default now()
  );
  create table if not exists auth._sesion (uid uuid);
  create or replace function auth.uid() returns uuid
    language sql stable as $$ select uid from auth._sesion limit 1 $$;
  create or replace function auth.role() returns text
    language sql stable as $$ select 'authenticated'::text $$;
  do $$ begin
    create role anon;          exception when duplicate_object then null; end $$;
  do $$ begin
    create role authenticated; exception when duplicate_object then null; end $$;
  do $$ begin
    create role service_role;  exception when duplicate_object then null; end $$;
`);

const archivos = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
let aplicadas = 0;
for (const f of archivos) {
  try {
    await db.exec(readFileSync(`${DIR}/${f}`, "utf8"));
    aplicadas++;
  } catch (e) {
    console.log(`\n❌ ${f}\n   ${String(e.message).split("\n")[0]}`);
    process.exit(1);
  }
}
console.log(`✅ ${aplicadas}/${archivos.length} migraciones aplicadas sin error`);

const q = async (sql, params) => (await db.query(sql, params)).rows;
let fallos = 0;
const check = (nombre, cond, extra = "") => {
  console.log(`${cond ? "✅" : "❌"} ${nombre}${extra ? " — " + extra : ""}`);
  if (!cond) fallos++;
};
/** Ejecuta y devuelve el mensaje de error, o null si NO falló. */
const falla = async (fn) => {
  try { await fn(); return null; } catch (e) { return String(e.message).split("\n")[0]; }
};

// --- Personal --------------------------------------------------------------
// El rol se fija ANTES de abrir sesión: guard_role_change impide cambiarlo después.
const [{ id: lab1 }] = await q(`insert into auth.users (email) values ('lab1@unimilitar.edu.co') returning id`);
const [{ id: lab2 }] = await q(`insert into auth.users (email) values ('lab2@unimilitar.edu.co') returning id`);
await q(`update public.profiles set role = 'laboratorista' where id in ($1,$2)`, [lab1, lab2]);
const [{ id: labId }] = await q(`select id from public.laboratories where code = 'BIOMECATRONICA'`);
await q(`insert into public.lab_admins (lab_id, admin_id) values ($1,$2)`, [labId, lab1]); // lab2 NO
// Dos consultas separadas: una consulta preparada no admite varias sentencias.
const comoUsuario = async (uid) => {
  await q(`delete from auth._sesion`);
  await q(`insert into auth._sesion values ($1)`, [uid]);
};
const sinSesion = () => q(`delete from auth._sesion`);

// --- Escenario: Mecatrónica · Electrónica · Biomecatrónica (combinación declarada)
await q(`update public.laboratories set max_group_size = 4, safety_notes = 'Bata y gafas obligatorias'
          where code = 'BIOMECATRONICA'`);
const [blk] = await q(
  `insert into public.schedule_blocks (lab_id, weekday, start_time, end_time, capacity)
   values ($1, 3, '09:00', '11:00', 10) returning id`, [labId]
);
const nuevaSesion = async (dias, cap = 10, puestos = null) => (await q(
  `insert into public.block_sessions (block_id, lab_id, session_date, start_time, end_time, capacity, workstations)
   values ($1, $2, current_date + $3::int, '09:00', '11:00', $4, $5) returning id`,
  [blk.id, labId, dias, cap, puestos]
))[0].id;
const [{ id: subj }] = await q(`select id from public.subjects where code='ELECTRONICA'`);
const [{ id: prog }] = await q(`select id from public.programs where code='MECATRONICA'`);

const solicitar = async (sid, codigo, miembros = []) => (await q(
  `select * from public.request_group_reservations_public(
     p_session_ids     := array[$1]::uuid[],
     p_subject_id      := $2,
     p_leader_name     := 'Estudiante ' || $3,
     p_leader_email    := 'e' || $3 || '@unimilitar.edu.co',
     p_leader_code     := $3,
     p_members         := $5::jsonb,
     p_consent_version := '1.1',
     p_program_id      := $4)`,
  [sid, subj, codigo, prog, JSON.stringify(miembros)]
))[0];
const miembro = (c) => ({ nombre: `Integrante ${c}`, correo: `m${c}@unimilitar.edu.co`, codigo: c });
const filas = (ids) => q(
  `select status::text, decided_at, decided_by from public.reservations where id = any($1::uuid[])`, [ids]
);
const ocupados = async (sid) =>
  (await q(`select reserved_count from public.block_sessions where id = $1`, [sid]))[0].reserved_count;
const cancelarStaff = (id, motivo) =>
  q(`select * from public.cancel_reservation_staff($1, $2)`, [id, motivo]);
const consultar = (codigo) =>
  q(`select * from public.lookup_reservations_public($1, $2)`, [codigo, `e${codigo}@unimilitar.edu.co`]);

// ============================================================================
// 1. Estructura y permisos
// ============================================================================
const [{ todos }] = await q(`select bool_and(aprobacion_automatica) as todos from public.laboratories`);
check("todos los laboratorios quedan en automático por defecto", todos === true);

const firmas = async () => (await q(
  `select count(*)::int as n from pg_proc where proname = 'request_group_reservations_public'`
))[0].n;
check("existe UNA sola versión del RPC de solicitud", (await firmas()) === 1);

const [perm] = await q(`select
  has_function_privilege('anon', 'public.request_group_reservations_public(uuid[], uuid, text, text, text, jsonb, text, uuid, text)', 'execute') as sol_anon,
  has_function_privilege('anon', 'public.lookup_reservations_public(text, text)', 'execute') as look_anon,
  has_function_privilege('authenticated', 'public.cancel_reservation_staff(uuid, text)', 'execute') as canc_auth,
  has_function_privilege('authenticated', 'public.set_lab_approval_mode(uuid, boolean)', 'execute') as modo_auth`);
check("anon puede solicitar (GRANT tras el DROP)", perm.sol_anon === true);
check("anon puede consultar (GRANT tras el DROP)", perm.look_anon === true);
check("authenticated puede cancelar como personal", perm.canc_auth === true);
check("authenticated puede cambiar el modo", perm.modo_auth === true);
const [cerr] = await q(`select
  has_function_privilege('anon', 'public.cancel_reservation_staff(uuid, text)', 'execute') as canc,
  has_function_privilege('anon', 'public.set_lab_approval_mode(uuid, boolean)', 'execute') as modo`);
check("anon NO puede cancelar como personal", cerr.canc === false);
check("anon NO puede cambiar el modo", cerr.modo === false);

// ============================================================================
// 2. Laboratorio automático
// ============================================================================
await sinSesion();
const sA = await nuevaSesion(7);
const rA = await solicitar(sA, "2000001");
check("automático: la reserva se crea", rA?.ok === true, rA?.error ?? "");
check("automático: el RPC informa estado 'aprobada'", rA?.estado === "aprobada", rA?.estado);
const [fA] = await filas(rA.reservation_ids);
check("automático: la fila nace aprobada", fA.status === "aprobada", fA.status);
check("automático: decided_at fijado y decided_by NULL", fA.decided_at !== null && fA.decided_by === null);

const sG = await nuevaSesion(8);
const rG = await solicitar(sG, "2000002", [miembro("2000003"), miembro("2000004")]);
const fG = await filas(rG.reservation_ids ?? []);
check("automático: grupo de 3, las 3 filas aprobadas",
      rG?.ok === true && fG.length === 3 && fG.every((f) => f.status === "aprobada"), rG?.error ?? "");

// ============================================================================
// 3. Sin sobrecupo en modo automático
// ============================================================================
const sC = await nuevaSesion(9, 2);
const c1 = await solicitar(sC, "2000010");
const c2 = await solicitar(sC, "2000011");
const c3 = await solicitar(sC, "2000012");
check("aforo 2: las dos primeras se aprueban", c1.ok && c2.ok && c1.estado === "aprobada" && c2.estado === "aprobada");
check("aforo 2: la tercera se rechaza por aforo", c3.ok === false && /aforo/i.test(c3.error), c3.error ?? "");
check("aforo 2: la tercera no informa estado", c3.estado === null);
check("aforo 2: reserved_count = 2", (await ocupados(sC)) === 2, `= ${await ocupados(sC)}`);

const sC2 = await nuevaSesion(10, 3);
await solicitar(sC2, "2000013");
const cg = await solicitar(sC2, "2000014", [miembro("2000015"), miembro("2000016")]);
check("un grupo de 3 no entra donde quedan 2 cupos", cg.ok === false && /aforo/i.test(cg.error), cg.error ?? "");
check("y no deja filas sueltas del grupo", (await ocupados(sC2)) === 1, `= ${await ocupados(sC2)}`);

const sP = await nuevaSesion(11, 10, 1);
const p1 = await solicitar(sP, "2000017");
const p2 = await solicitar(sP, "2000018");
check("puestos = 1: la primera se aprueba", p1.ok && p1.estado === "aprobada");
check("puestos = 1: la segunda se rechaza por puestos", p2.ok === false && /puestos/i.test(p2.error), p2.error ?? "");

// ============================================================================
// 4. Cambiar el modo: permisos y laboratorio manual
// ============================================================================
await sinSesion();
check("sin sesión no se puede cambiar el modo",
      /no administras/i.test(await falla(() => q(`select public.set_lab_approval_mode($1, false)`, [labId])) ?? ""));
await comoUsuario(lab2);
check("un laboratorista de OTRO lab no puede cambiar el modo",
      /no administras/i.test(await falla(() => q(`select public.set_lab_approval_mode($1, false)`, [labId])) ?? ""));
await comoUsuario(lab1);
check("el laboratorista del lab sí puede",
      (await falla(() => q(`select public.set_lab_approval_mode($1, false)`, [labId]))) === null);

await sinSesion();
const sM = await nuevaSesion(12, 1);
const m1 = await solicitar(sM, "2000020");
const [fM] = await filas(m1.reservation_ids);
check("manual: el RPC informa 'pendiente'", m1.ok && m1.estado === "pendiente", m1.error ?? m1.estado);
check("manual: la fila nace pendiente, sin decided_at", fM.status === "pendiente" && fM.decided_at === null);
const m2 = await solicitar(sM, "2000021");
check("manual: la pendiente también ocupa cupo", m2.ok === false && /aforo/i.test(m2.error), m2.error ?? "");

await comoUsuario(lab1);
await q(`select public.set_lab_approval_mode($1, true)`, [labId]);
await sinSesion();

// ============================================================================
// 5. El walk-in por QR sigue naciendo pendiente aunque el lab sea automático
// ============================================================================
const [{ auto: cimAuto }] = await q(`select aprobacion_automatica as auto from public.laboratories where code='CIM'`);
const [wi] = await q(
  `select * from public.request_walk_in_public($1,$2,$3,$4,$5,$6,$7)`,
  ["CIM", "2000030", "Walk In", "walkin@unimilitar.edu.co", null, null, "1.1"]
);
const [fW] = await q(`select status::text, attended from public.reservations where id = $1`, [wi.reservation_id]);
check("CIM está en automático", cimAuto === true);
check("walk-in por QR: nace PENDIENTE", fW.status === "pendiente", fW.status);
check("walk-in por QR: sin asistencia", fW.attended === null);

// ============================================================================
// 6. Cancelación por el personal
// ============================================================================
const sX = await nuevaSesion(13, 1);
const x1 = await solicitar(sX, "2000040");
const idX = x1.reservation_ids[0];

await sinSesion();
check("cancelar: lo niega SIN sesión (is_jefe() es NULL, no false)",
      /no administras/i.test(await falla(() => cancelarStaff(idX, "Mantenimiento del torno")) ?? ""));
await comoUsuario(lab2);
check("cancelar: lo niega a quien no administra el lab",
      /no administras/i.test(await falla(() => cancelarStaff(idX, "Mantenimiento del torno")) ?? ""));
await comoUsuario(lab1);
check("cancelar: exige motivo",
      /motivo/i.test(await falla(() => cancelarStaff(idX, "   ")) ?? ""));
check("cancelar: con motivo, funciona",
      (await falla(() => cancelarStaff(idX, "  Mantenimiento del torno  "))) === null);
const [fX] = await q(
  `select status::text, cancelled_by, motivo_cancelacion, cancelled_at from public.reservations where id = $1`, [idX]
);
check("cancelar: queda 'cancelada' con quién, cuándo y motivo",
      fX.status === "cancelada" && fX.cancelled_by === lab1 && fX.cancelled_at !== null
      && fX.motivo_cancelacion === "Mantenimiento del torno");
check("cancelar: libera el cupo", (await ocupados(sX)) === 0);
check("cancelar dos veces se niega",
      /pendientes o aprobadas/i.test(await falla(() => cancelarStaff(idX, "Otra vez")) ?? ""));
await sinSesion();
const x2 = await solicitar(sX, "2000041");
check("el cupo liberado lo toma otra persona", x2.ok === true, x2.error ?? "");

// En un grupo se cancela a UNA persona; el resto conserva su cupo.
await comoUsuario(lab1);
await cancelarStaff(rG.reservation_ids[1], "No cumple el prerrequisito");
const estadoDe = async (id) =>
  (await q(`select status::text as s from public.reservations where id = $1`, [id]))[0].s;
check("grupo: la persona cancelada queda 'cancelada'",
      (await estadoDe(rG.reservation_ids[1])) === "cancelada");
check("grupo: los otros dos siguen aprobados",
      (await estadoDe(rG.reservation_ids[0])) === "aprobada"
      && (await estadoDe(rG.reservation_ids[2])) === "aprobada");

// Sesión ya terminada: se registra asistencia, no se cancela.
const sPas = await nuevaSesion(-1);
const [{ id: resPas }] = await q(
  `insert into public.reservations (session_id, student_name, student_email, student_code, status)
   values ($1, 'Pasado', 'pasado@unimilitar.edu.co', '2000050', 'aprobada') returning id`, [sPas]
);
check("cancelar: no sobre una práctica ya terminada",
      /ya terminó/i.test(await falla(() => cancelarStaff(resPas, "Motivo cualquiera")) ?? ""));

// Con asistencia registrada, no.
const sAs = await nuevaSesion(14);
const as1 = await solicitar(sAs, "2000051");
await q(`update public.reservations set attended = true where id = $1`, [as1.reservation_ids[0]]);
check("cancelar: no si ya registró asistencia",
      /asistencia/i.test(await falla(() => cancelarStaff(as1.reservation_ids[0], "Motivo cualquiera")) ?? ""));

// ============================================================================
// 7. /consulta: instrucciones y motivo
// ============================================================================
await sinSesion();
const [lA] = await consultar("2000001");
check("consulta: trae las instrucciones del laboratorio", lA?.safety_notes === "Bata y gafas obligatorias");
check("consulta: una aprobada no trae motivo", lA?.motivo === null && lA?.cancelada_por_laboratorio === false);

const [lX] = (await consultar("2000040")).filter((r) => r.status === "cancelada");
check("consulta: la cancelada por el personal trae el motivo", lX?.motivo === "Mantenimiento del torno");
check("consulta: y se marca como cancelada por el laboratorio", lX?.cancelada_por_laboratorio === true);

await q(`select * from public.cancel_reservation_public($1, '2000010', 'e2000010@unimilitar.edu.co')`,
        [c1.reservation_ids[0]]);
const [lE] = await consultar("2000010");
check("consulta: la cancelada por el estudiante NO se atribuye al laboratorio",
      lE?.status === "cancelada" && lE?.cancelada_por_laboratorio === false && lE?.motivo === null);

// ============================================================================
// 8. Idempotencia: volver a pegar 0032 completa
// ============================================================================
await db.exec(readFileSync(`${DIR}/0032_aprobacion_automatica.sql`, "utf8"));
check("reaplicar 0032 no deja sobrecargas", (await firmas()) === 1);
const rR = await solicitar(await nuevaSesion(15), "2000060");
check("y el RPC sigue respondiendo tras reaplicarla", rR?.ok === true && rR.estado === "aprobada", rR?.error ?? "");
const [{ n: nLook }] = await q(`select count(*)::int as n from pg_proc where proname = 'lookup_reservations_public'`);
check("lookup_reservations_public sin sobrecargas", nLook === 1);

console.log(fallos === 0 ? "\n🟢 TODO VERDE" : `\n🔴 ${fallos} fallo(s)`);
process.exit(fallos === 0 ? 0 : 1);
