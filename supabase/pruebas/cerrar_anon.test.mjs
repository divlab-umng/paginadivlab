// ============================================================================
// supabase/pruebas/cerrar_anon.test.mjs — banco de pruebas de 0033
// ----------------------------------------------------------------------------
// Reproduce TODAS las migraciones en PGlite y comprueba, con llamadas reales:
//   · que anon NO puede ejecutar ninguna función del personal (set role anon);
//   · que los RPC públicos SÍ siguen funcionando para anon;
//   · que sin sesión las guardas niegan (is_jefe() ya no es NULL);
//   · guard_role_change: API (con claims) vs SQL Editor (claims NULL o '');
//   · el ORDEN real de producción: 0033 aplicada ANTES que 0032.
//
//   npm i -D @electric-sql/pglite      (o --no-save: no va en package.json)
//   node supabase/pruebas/cerrar_anon.test.mjs
// ============================================================================

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("../migrations", import.meta.url));

const STUBS = `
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
  -- Como en Supabase: los roles de la API pueden usar los esquemas.
  grant usage on schema auth, public to anon, authenticated;
  grant select on auth._sesion to anon, authenticated;
`;

/** Base efímera con las migraciones en el orden dado. */
async function montar(archivos) {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(STUBS);
  for (const f of archivos) {
    try {
      await db.exec(readFileSync(`${DIR}/${f}`, "utf8"));
    } catch (e) {
      console.log(`\n❌ ${f}\n   ${String(e.message).split("\n")[0]}`);
      process.exit(1);
    }
  }
  return db;
}

let fallos = 0;
const check = (nombre, cond, extra = "") => {
  console.log(`${cond ? "✅" : "❌"} ${nombre}${extra ? " — " + extra : ""}`);
  if (!cond) fallos++;
};

const PERSONAL = [
  "attendance_sessions", "cancel_reservation_staff", "create_schedule_block",
  "deactivate_schedule_block", "decide_reservation", "list_labs_for_admin",
  "list_staff", "lookup_student_by_code", "mark_attendance_by_code",
  "mark_session_attendance", "my_admin_labs", "register_walk_in_attendance",
  "session_attendees", "set_lab_admins", "set_lab_approval_mode",
  "set_lab_group_policy", "set_lab_safety_notes", "set_user_role",
  "sincronizar_catalogo_desde_oferta", "student_lab_hours",
];
const CERRADAS = [
  "upsert_student", "ensure_sessions", "request_reservation_public",
  "request_reservations_public", "request_reservation", "cancel_reservation",
];
const PUBLICAS = [
  "request_group_reservations_public", "lookup_reservations_public",
  "cancel_reservation_public", "cancel_group_reservation_public",
  "lab_sessions_public", "oferta_de_carrera", "request_walk_in_public",
  "reservation_notification_targets", "session_occupancy",
  "is_jefe", "is_lab_admin", "user_role",
];

/** has_function_privilege de cada sobrecarga de cada nombre. */
async function permisos(db, nombres) {
  const { rows } = await db.query(
    `select p.proname as fn, p.oid::regprocedure::text as firma,
            has_function_privilege('anon', p.oid, 'execute')          as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as auth
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = any($1::text[])`, [nombres]);
  return rows;
}

/** Llamada con un NULL tipado por argumento: el permiso se comprueba antes de ejecutar. */
async function llamarConNulos(db, firmaOid) {
  const { rows: [f] } = await db.query(
    `select p.proname,
            array(select format_type(t, null) from unnest(p.proargtypes::oid[]) with ordinality u(t, i) order by i) as tipos
       from pg_proc p where p.oid = $1::regprocedure`, [firmaOid]);
  const args = f.tipos.map((t) => `null::${t}`).join(", ");
  await db.query(`select * from public.${f.proname}(${args})`);
}

// ============================================================================
// A. Orden del repositorio (0032 → 0033)
// ============================================================================
const todos = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
console.log("── A. Migraciones en orden del repositorio");
const db = await montar(todos);
console.log(`✅ ${todos.length}/${todos.length} migraciones aplicadas sin error`);
const q = async (sql, params) => (await db.query(sql, params)).rows;
const falla = async (fn) => {
  try { await fn(); return null; } catch (e) { return String(e.message).split("\n")[0]; }
};

// --- Datos: dos laboratoristas, un jefe, una reserva pendiente y un grupo ----
// Los roles se fijan SIN claims (como el SQL Editor): guard_role_change lo permite.
const nuevoUsuario = async (correo) =>
  (await q(`insert into auth.users (email) values ($1) returning id`, [correo]))[0].id;
const lab1 = await nuevoUsuario("lab1@unimilitar.edu.co");
const lab2 = await nuevoUsuario("lab2@unimilitar.edu.co");
const jefe = await nuevoUsuario("jefe@unimilitar.edu.co");
const pend = await nuevoUsuario("pendiente@unimilitar.edu.co");
const [{ c0 }] = await q(`select current_setting('request.jwt.claims', true) as c0`);
check("claims nunca fijados: current_setting devuelve NULL", c0 === null, JSON.stringify(c0));
const errRoles = await falla(async () => {
  await q(`update public.profiles set role = 'laboratorista' where id in ($1,$2)`, [lab1, lab2]);
  await q(`update public.profiles set role = 'jefe' where id = $1`, [jefe]);
});
check("claims = NULL (SQL Editor): se pueden asignar roles", errRoles === null, errRoles ?? "");

const [{ id: labId }] = await q(`select id from public.laboratories where code = 'BIOMECATRONICA'`);
await q(`insert into public.lab_admins (lab_id, admin_id) values ($1,$2)`, [labId, lab1]);
await q(`update public.laboratories set max_group_size = 4 where id = $1`, [labId]);
const [blk] = await q(
  `insert into public.schedule_blocks (lab_id, weekday, start_time, end_time, capacity)
   values ($1, 3, '09:00', '11:00', 10) returning id`, [labId]);
const nuevaSesion = async (dias) => (await q(
  `insert into public.block_sessions (block_id, lab_id, session_date, start_time, end_time, capacity)
   values ($1, $2, current_date + $3::int, '09:00', '11:00', 10) returning id`, [blk.id, labId, dias]
))[0].id;
const [{ id: subj }] = await q(`select id from public.subjects where code='ELECTRONICA'`);
const [{ id: prog }] = await q(`select id from public.programs where code='MECATRONICA'`);
const solicitarSQL = `select * from public.request_group_reservations_public(
     p_session_ids := array[$1]::uuid[], p_subject_id := $2,
     p_leader_name := 'Estudiante ' || $3, p_leader_email := 'e' || $3 || '@unimilitar.edu.co',
     p_leader_code := $3, p_members := $5::jsonb, p_consent_version := '1.1', p_program_id := $4)`;

// Una reserva PENDIENTE (lab en manual) para probar decide_reservation.
await q(`update public.laboratories set aprobacion_automatica = false where id = $1`, [labId]);
const sPend = await nuevaSesion(7);
const [rPend] = await q(solicitarSQL, [sPend, subj, "3000001", prog, "[]"]);
await q(`update public.laboratories set aprobacion_automatica = true where id = $1`, [labId]);
const idPend = rPend.reservation_ids[0];

// ============================================================================
// 1. Permisos en el catálogo
// ============================================================================
console.log("── 1. Permisos");
for (const p of await permisos(db, PERSONAL)) {
  check(`personal  ${p.firma}: anon NO, authenticated SÍ`, p.anon === false && p.auth === true,
        `anon=${p.anon} auth=${p.auth}`);
}
check("están las 20 funciones del personal", (await permisos(db, PERSONAL)).length >= PERSONAL.length);
for (const p of await permisos(db, CERRADAS)) {
  check(`cerrada   ${p.firma}: nadie`, p.anon === false && p.auth === false,
        `anon=${p.anon} auth=${p.auth}`);
}
for (const p of await permisos(db, PUBLICAS)) {
  check(`pública   ${p.firma}: anon SÍ`, p.anon === true, `anon=${p.anon}`);
}

// ============================================================================
// 2. Ejecución real como anon
// ============================================================================
console.log("── 2. Como rol anon");
const comoAnon = async (fn) => {
  await db.query(`set role anon`);
  try { return await fn(); } finally { await db.query(`reset role`); }
};

for (const p of await permisos(db, [...PERSONAL, ...CERRADAS])) {
  const err = await comoAnon(() => falla(() => llamarConNulos(db, p.firma)));
  check(`anon NO ejecuta ${p.fn}`, /permission denied/i.test(err ?? ""), err ?? "se ejecutó");
}

// Flujo público completo como anon. Las sesiones se crean ANTES, como dueño:
// anon no puede insertar en block_sessions (y está bien que no pueda).
const sIndiv = await nuevaSesion(8);
const sGrupo = await nuevaSesion(9);
await comoAnon(async () => {
  const hoy = new Date();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const hasta = new Date(hoy); hasta.setDate(hasta.getDate() + 14);

  const e1 = await falla(() => q(`select * from public.lab_sessions_public('BIOMECATRONICA', $1::date, $2::date)`,
                                 [iso(hoy), iso(hasta)]));
  check("anon: lab_sessions_public (calendario)", e1 === null, e1 ?? "");

  const e2 = await falla(() => q(`select * from public.oferta_de_carrera($1)`, [prog]));
  check("anon: oferta_de_carrera", e2 === null, e2 ?? "");

  let r;
  const e3 = await falla(async () => { [r] = await q(solicitarSQL, [sIndiv, subj, "3000010", prog, "[]"]); });
  check("anon: request_group_reservations_public (usa upsert_student por dentro)",
        e3 === null && r?.ok === true, e3 ?? r?.error ?? "");

  let g;
  const e4 = await falla(async () => { [g] = await q(solicitarSQL, [sGrupo, subj, "3000011", prog,
    JSON.stringify([{ nombre: "Compa Uno", correo: "c1@unimilitar.edu.co", codigo: "3000012" }])]); });
  check("anon: reserva en grupo", e4 === null && g?.ok === true, e4 ?? g?.error ?? "");

  const e5 = await falla(() => q(`select * from public.reservation_notification_targets($1::uuid[])`, [r.reservation_ids]));
  check("anon: reservation_notification_targets", e5 === null, e5 ?? "");

  let filas;
  const e6 = await falla(async () => { filas = await q(`select * from public.lookup_reservations_public('3000010', 'e3000010@unimilitar.edu.co')`); });
  check("anon: lookup_reservations_public", e6 === null && filas?.length === 1, e6 ?? `filas=${filas?.length}`);

  const e7 = await falla(() => q(`select * from public.cancel_reservation_public($1, '3000010', 'e3000010@unimilitar.edu.co')`,
                                 [r.reservation_ids[0]]));
  check("anon: cancel_reservation_public", e7 === null, e7 ?? "");

  const e8 = await falla(() => q(`select * from public.cancel_group_reservation_public($1, '3000011', 'e3000011@unimilitar.edu.co')`,
                                 [g.reservation_ids[0]]));
  check("anon: cancel_group_reservation_public", e8 === null, e8 ?? "");

  let w;
  const e9 = await falla(async () => { [w] = await q(`select * from public.request_walk_in_public($1,$2,$3,$4,$5,$6,$7)`,
    ["CIM", "3000020", "Walk In", "w3000020@unimilitar.edu.co", null, null, "1.1"]); });
  check("anon: request_walk_in_public (QR)", e9 === null && !!w?.reservation_id, e9 ?? "");
});

// ============================================================================
// 3. Sin sesión, con los permisos del dueño: las guardas niegan
// ============================================================================
console.log("── 3. Sin sesión (hueco del NULL)");
await q(`delete from auth._sesion`);
const [{ j, a }] = await q(`select public.is_jefe() as j, public.is_lab_admin($1) as a`, [labId]);
check("is_jefe() sin sesión es false, no NULL", j === false, String(j));
check("is_lab_admin() sin sesión es false", a === false, String(a));

const niega = async (nombre, sql, params, re = /jefe|administras|autorizado|no autenticado|permiso/i) => {
  const err = await falla(() => q(sql, params));
  check(`sin sesión: ${nombre} se niega`, re.test(err ?? ""), err ?? "se ejecutó");
};
await niega("set_user_role(→ jefe)", `select public.set_user_role($1, 'jefe')`, [pend]);
await niega("set_lab_admins", `select public.set_lab_admins($1, array[$2]::uuid[])`, [lab2, labId]);
await niega("decide_reservation", `select public.decide_reservation($1, true, null)`, [idPend]);
await niega("session_attendees", `select * from public.session_attendees($1)`, [sPend]);
await niega("mark_attendance_by_code", `select * from public.mark_attendance_by_code($1, '3000001')`, [sPend]);
await niega("mark_session_attendance", `select * from public.mark_session_attendance($1, '{}'::uuid[])`, [sPend]);
await niega("set_lab_group_policy", `select public.set_lab_group_policy($1, 2)`, [labId]);
await niega("set_lab_safety_notes", `select public.set_lab_safety_notes($1, 'x')`, [labId]);
await niega("set_lab_approval_mode", `select public.set_lab_approval_mode($1, false)`, [labId]);
await niega("create_schedule_block", `select public.create_schedule_block($1, 1, '08:00', '09:00', 5)`, [labId]);
await niega("lookup_student_by_code", `select * from public.lookup_student_by_code('3000001')`, []);
await niega("register_walk_in_attendance",
  `select * from public.register_walk_in_attendance('BIOMECATRONICA','3000030','X Y','x@unimilitar.edu.co',null,null,'1.1')`, []);
const vacio = async (nombre, sql) => {
  const filas = await q(sql);
  check(`sin sesión: ${nombre} devuelve vacío`, filas.length === 0, `filas=${filas.length}`);
};
await vacio("list_staff", `select * from public.list_staff()`);
await vacio("my_admin_labs", `select * from public.my_admin_labs()`);
await vacio("attendance_sessions", `select * from public.attendance_sessions()`);
const [{ role: rolPend }] = await q(`select role::text from public.profiles where id = $1`, [pend]);
check("y la cuenta pendiente sigue sin rol de personal", rolPend === "estudiante", rolPend);

// ============================================================================
// 4. guard_role_change: API vs SQL Editor
// ============================================================================
console.log("── 4. guard_role_change");
const conClaims = (valor) => q(`select set_config('request.jwt.claims', $1, false)`, [valor]);
const cambiarRol = (id, rol) => falla(() => q(`update public.profiles set role = $2::user_role where id = $1`, [id, rol]));

await conClaims("");
check("claims = '' (cadena vacía) se trata como SQL Editor: permite",
      (await cambiarRol(pend, "laboratorista")) === null);
await cambiarRol(pend, "estudiante");

await conClaims('{"role":"anon"}');
check("claims de anon, sin sesión: NO puede cambiar un rol",
      /permiso/i.test((await cambiarRol(pend, "jefe")) ?? ""));
await q(`insert into auth._sesion values ($1)`, [lab1]);
check("claims + laboratorista: NO puede cambiar un rol",
      /permiso/i.test((await cambiarRol(pend, "jefe")) ?? ""));
check("claims + laboratorista: NO puede ascenderse a sí mismo",
      /permiso/i.test((await cambiarRol(lab1, "jefe")) ?? ""));
await q(`delete from auth._sesion`);
await q(`insert into auth._sesion values ($1)`, [jefe]);
check("claims + jefe: SÍ puede cambiar un rol",
      (await cambiarRol(pend, "laboratorista")) === null);
check("claims + jefe vía set_user_role: SÍ",
      (await falla(() => q(`select public.set_user_role($1, 'estudiante')`, [pend]))) === null);
await q(`delete from auth._sesion`);
await q(`reset request.jwt.claims`);
const [{ c }] = await q(`select current_setting('request.jwt.claims', true) as c`);
check("tras reset, claims vuelve a NULL o '' y se permite (SQL Editor)",
      (c === null || c === "") && (await cambiarRol(pend, "laboratorista")) === null, `claims=${JSON.stringify(c)}`);

// ============================================================================
// 5. Idempotencia
// ============================================================================
console.log("── 5. Idempotencia");
check("reaplicar 0033 completa no falla",
      (await falla(() => db.exec(readFileSync(`${DIR}/0033_cerrar_anon.sql`, "utf8")))) === null);
const tras = await permisos(db, PERSONAL);
check("y los permisos siguen cerrados", tras.every((p) => p.anon === false && p.auth === true));
await db.close();

// ============================================================================
// B. Orden de PRODUCCIÓN: 0033 antes que 0032
// ============================================================================
console.log("── B. Orden de producción: …0031 → 0033 → 0032");
const orden = todos.filter((f) => f !== "0032_aprobacion_automatica.sql");
orden.splice(orden.indexOf("0033_cerrar_anon.sql") + 1, 0, "0032_aprobacion_automatica.sql");
// Se compara la posición relativa, no las últimas del arreglo: las migraciones
// posteriores (0034…) quedan detrás y no cambian lo que se prueba aquí.
check("orden calculado: 0032 justo después de 0033",
      orden.indexOf("0032_aprobacion_automatica.sql") === orden.indexOf("0033_cerrar_anon.sql") + 1,
      orden.slice(-3).join(" → "));
const dbB = await montar(orden);
check("0033 se aplica sin las funciones de 0032, y 0032 después", true);
const pB = await permisos(dbB, ["cancel_reservation_staff", "set_lab_approval_mode"]);
check("las 2 funciones de 0032 existen", pB.length === 2);
check("y nacen cerradas a anon por su propio revoke", pB.every((p) => p.anon === false && p.auth === true),
      pB.map((p) => `${p.fn}: anon=${p.anon}`).join(", "));
const [{ jB }] = (await dbB.query(`select public.is_jefe() as "jB"`)).rows;
check("is_jefe() sigue en false sin sesión", jB === false);
const pubB = await permisos(dbB, ["request_group_reservations_public", "lookup_reservations_public"]);
check("las públicas que recrea 0032 siguen abiertas a anon", pubB.every((p) => p.anon === true));
await dbB.close();

console.log(fallos === 0 ? "\n🟢 TODO VERDE" : `\n🔴 ${fallos} fallo(s)`);
process.exit(fallos === 0 ? 0 : 1);
