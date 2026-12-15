// ============================================================================
// supabase/pruebas/cerrar_profiles.test.mjs — banco de pruebas de 0034
// ----------------------------------------------------------------------------
// Reproduce TODAS las migraciones en PGlite, en DOS escenarios, y comprueba con
// llamadas reales:
//   · que anon no tiene ningún privilegio sobre profiles;
//   · que authenticated solo LEE profiles (ni el jefe cambia role por UPDATE);
//   · que el flujo público completo sigue funcionando como anon;
//   · que el alta de personal (handle_new_user + set_user_role) sigue igual;
//   · que toda función NUEVA nace cerrada a anon y a PUBLIC.
//
// Escenarios:
//   PROD   igual a producción (diciembre de 2026): sin default privileges en
//          el esquema public. Orden real: …0031 → 0033 → 0034 → 0032.
//   PEOR   peor caso: antes de las migraciones, el esquema public otorga por
//          defecto ALL a anon y authenticated (como un proyecto Supabase
//          nuevo). Orden del repositorio.
//
//   npm i -D @electric-sql/pglite      (o --no-save: no va en package.json)
//   node supabase/pruebas/cerrar_profiles.test.mjs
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
    create role anon;                exception when duplicate_object then null; end $$;
  do $$ begin
    create role authenticated;       exception when duplicate_object then null; end $$;
  do $$ begin
    create role service_role;        exception when duplicate_object then null; end $$;
  -- Quien inserta en auth.users en Supabase: un rol sin privilegios sobre public.
  do $$ begin
    create role supabase_auth_admin; exception when duplicate_object then null; end $$;
  grant usage on schema auth, public to anon, authenticated;
  grant select on auth._sesion to anon, authenticated;
  grant usage on schema auth to supabase_auth_admin;
  grant select, insert on auth.users to supabase_auth_admin;
`;

// Peor caso: lo que trae un proyecto Supabase nuevo en el esquema public.
const PEOR_CASO = `
  alter default privileges in schema public grant all on tables    to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
`;

async function montar(archivos, extra = "") {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(STUBS + extra);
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
let prefijo = "";
const check = (nombre, cond, extra = "") => {
  console.log(`${cond ? "✅" : "❌"} ${prefijo}${nombre}${extra ? " — " + extra : ""}`);
  if (!cond) fallos++;
};
const falla = async (fn) => {
  try { await fn(); return null; } catch (e) { return String(e.message).split("\n")[0]; }
};
const denegado = (err) => /permission denied/i.test(err ?? "");

const PERSONAL = [
  "attendance_sessions", "cancel_reservation_staff", "create_schedule_block",
  "deactivate_schedule_block", "decide_reservation", "list_labs_for_admin",
  "list_staff", "lookup_student_by_code", "mark_attendance_by_code",
  "mark_session_attendance", "my_admin_labs", "register_walk_in_attendance",
  "session_attendees", "set_lab_admins", "set_lab_approval_mode",
  "set_lab_group_policy", "set_lab_safety_notes", "set_user_role",
  "sincronizar_catalogo_desde_oferta", "student_lab_hours",
];
const PUBLICAS = [
  "request_group_reservations_public", "lookup_reservations_public",
  "cancel_reservation_public", "cancel_group_reservation_public",
  "lab_sessions_public", "oferta_de_carrera", "request_walk_in_public",
  "reservation_notification_targets", "session_occupancy",
  "is_jefe", "is_lab_admin", "user_role",
];
const CATALOGO = [
  "laboratories", "schedule_blocks", "block_sessions", "subjects",
  "subject_labs", "programs", "subject_programs", "oferta_academica",
];

async function permisosFn(db, nombres) {
  const { rows } = await db.query(
    `select p.proname as fn, p.oid::regprocedure::text as firma,
            has_function_privilege('anon', p.oid, 'execute')          as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as auth
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = any($1::text[])`, [nombres]);
  return rows;
}

// ============================================================================
// Suite completa sobre una base ya montada
// ============================================================================
async function suite(db, escenario) {
  prefijo = `[${escenario}] `;
  const q = async (sql, params) => (await db.query(sql, params)).rows;

  /** Ejecuta fn como `authenticated` con la sesión de uid (o como anon si uid es null). */
  const como = async (uid, fn) => {
    await q(`delete from auth._sesion`);
    if (uid) await q(`insert into auth._sesion values ($1)`, [uid]);
    await q(`set role ${uid ? "authenticated" : "anon"}`);
    try { return await fn(); } finally {
      await q(`reset role`);
      await q(`delete from auth._sesion`);
    }
  };

  // --- Datos (como dueño, sin claims: es el SQL Editor) ----------------------
  const nuevoUsuario = async (correo, meta = {}) =>
    (await q(`insert into auth.users (email, raw_user_meta_data) values ($1, $2::jsonb) returning id`,
             [correo, JSON.stringify(meta)]))[0].id;
  const lab1 = await nuevoUsuario("lab1@unimilitar.edu.co");
  const jefe = await nuevoUsuario("jefe@unimilitar.edu.co");
  const otro = await nuevoUsuario("otro@unimilitar.edu.co");
  await q(`update public.profiles set role = 'laboratorista' where id = $1`, [lab1]);
  await q(`update public.profiles set role = 'jefe' where id = $1`, [jefe]);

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

  // Una reserva pendiente (lab en manual) y una aprobada (lab en automático).
  await q(`update public.laboratories set aprobacion_automatica = false where id = $1`, [labId]);
  const sPend = await nuevaSesion(7);
  const [rPend] = await q(solicitarSQL, [sPend, subj, "4000001", prog, "[]"]);
  await q(`update public.laboratories set aprobacion_automatica = true where id = $1`, [labId]);
  const sAprob = await nuevaSesion(10);
  const [rAprob] = await q(solicitarSQL, [sAprob, subj, "4000002", prog, "[]"]);
  const sIndiv = await nuevaSesion(8);
  const sGrupo = await nuevaSesion(9);

  // ==========================================================================
  // A. Catálogo de permisos
  // ==========================================================================
  console.log(`── ${prefijo}A. Permisos sobre profiles`);
  const priv = async (rol, p) =>
    (await q(`select has_table_privilege($1, 'public.profiles', $2) as v`, [rol, p]))[0].v;
  for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
    check(`anon sin ${p} en profiles`, (await priv("anon", p)) === false);
  }
  check("authenticated con SELECT en profiles", (await priv("authenticated", "SELECT")) === true);
  for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
    check(`authenticated sin ${p} en profiles`, (await priv("authenticated", p)) === false);
  }
  const colUpd = await q(
    `select column_name from information_schema.column_privileges
      where table_schema='public' and table_name='profiles'
        and grantee in ('anon','authenticated','PUBLIC') and privilege_type='UPDATE'`);
  check("ninguna columna de profiles con UPDATE para la API", colUpd.length === 0,
        colUpd.map((c) => c.column_name).join(","));
  const pols = (await q(`select policyname from pg_policies where schemaname='public' and tablename='profiles'`))
    .map((r) => r.policyname).sort();
  check("profiles_update eliminada; queda solo profiles_select", pols.join(",") === "profiles_select",
        pols.join(","));

  // ==========================================================================
  // B. Flujo público completo como anon
  // ==========================================================================
  console.log(`── ${prefijo}B. Flujo público como anon`);
  await como(null, async () => {
    check("anon: SELECT profiles negado", denegado(await falla(() => q(`select * from public.profiles`))));
    check("anon: INSERT profiles negado", denegado(await falla(() =>
      q(`insert into public.profiles (id, email, role) values (gen_random_uuid(), 'x@unimilitar.edu.co', 'jefe')`))));
    check("anon: UPDATE role negado", denegado(await falla(() =>
      q(`update public.profiles set role = 'jefe' where id = $1`, [otro]))));
    check("anon: UPDATE email negado", denegado(await falla(() =>
      q(`update public.profiles set email = 'robo@x.com' where id = $1`, [lab1]))));

    for (const t of CATALOGO) {
      let filas;
      const e = await falla(async () => { filas = await q(`select * from public.${t} limit 5`); });
      check(`anon: lee ${t}`, e === null && filas.length > 0, e ?? `filas=${filas?.length}`);
    }

    const hoy = new Date();
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const hasta = new Date(hoy); hasta.setDate(hasta.getDate() + 14);
    let cal;
    const e1 = await falla(async () => {
      cal = await q(`select * from public.lab_sessions_public('BIOMECATRONICA', $1::date, $2::date)`, [iso(hoy), iso(hasta)]);
    });
    check("anon: lab_sessions_public (calendario)", e1 === null && cal.length > 0, e1 ?? `filas=${cal?.length}`);

    const e2 = await falla(() => q(`select * from public.oferta_de_carrera($1)`, [prog]));
    check("anon: oferta_de_carrera", e2 === null, e2 ?? "");

    let r;
    const e3 = await falla(async () => { [r] = await q(solicitarSQL, [sIndiv, subj, "4000010", prog, "[]"]); });
    check("anon: reservar individual", e3 === null && r?.ok === true, e3 ?? r?.error ?? "");

    let g;
    const e4 = await falla(async () => { [g] = await q(solicitarSQL, [sGrupo, subj, "4000011", prog,
      JSON.stringify([{ nombre: "Compa Uno", correo: "c1@unimilitar.edu.co", codigo: "4000012" }])]); });
    check("anon: reservar en grupo", e4 === null && g?.ok === true, e4 ?? g?.error ?? "");

    let dest;
    const e5 = await falla(async () => {
      dest = await q(`select * from public.reservation_notification_targets($1::uuid[])`, [r.reservation_ids]);
    });
    check("anon: reservation_notification_targets (lee profiles por dentro)", e5 === null && dest.length > 0,
          e5 ?? `filas=${dest?.length}`);

    let filas;
    const e6 = await falla(async () => {
      filas = await q(`select * from public.lookup_reservations_public('4000010', 'e4000010@unimilitar.edu.co')`);
    });
    check("anon: consultar (lookup_reservations_public)", e6 === null && filas?.length === 1, e6 ?? `filas=${filas?.length}`);

    const e7 = await falla(() => q(`select * from public.cancel_reservation_public($1, '4000010', 'e4000010@unimilitar.edu.co')`,
                                   [r.reservation_ids[0]]));
    check("anon: cancelar su cupo", e7 === null, e7 ?? "");

    const e8 = await falla(() => q(`select * from public.cancel_group_reservation_public($1, '4000011', 'e4000011@unimilitar.edu.co')`,
                                   [g.reservation_ids[0]]));
    check("anon: cancelar el grupo", e8 === null, e8 ?? "");

    let w;
    const e9 = await falla(async () => { [w] = await q(`select * from public.request_walk_in_public($1,$2,$3,$4,$5,$6,$7)`,
      ["CIM", "4000020", "Walk In", "w4000020@unimilitar.edu.co", null, null, "1.1"]); });
    check("anon: walk-in por QR", e9 === null && !!w?.reservation_id, e9 ?? "");
  });

  // ==========================================================================
  // C. Laboratorista
  // ==========================================================================
  console.log(`── ${prefijo}C. Laboratorista`);
  await como(lab1, async () => {
    let yo;
    const e0 = await falla(async () => { yo = await q(`select role::text from public.profiles where id = $1`, [lab1]); });
    check("lee su propio rol (lib/supabase/roles.ts)", e0 === null && yo?.[0]?.role === "laboratorista", e0 ?? "");
    let vis;
    await falla(async () => { vis = await q(`select id, email, full_name from public.profiles`); });
    check("solo ve su propia fila (la RLS sigue filtrando)", vis?.length === 1, `filas=${vis?.length}`);

    for (const [col, val] of [["email", "'robo@x.com'"], ["full_name", "'Otro'"],
                              ["staff_requested_at", "now()"], ["role", "'jefe'"]]) {
      check(`UPDATE de su ${col} negado`, denegado(await falla(() =>
        q(`update public.profiles set ${col} = ${val} where id = $1`, [lab1]))));
    }

    const e1 = await falla(() => q(`select * from public.session_attendees($1)`, [sAprob]));
    check("RPC session_attendees", e1 === null, e1 ?? "");
    const e2 = await falla(() => q(`select * from public.my_admin_labs()`));
    check("RPC my_admin_labs", e2 === null, e2 ?? "");
    const e3 = await falla(() => q(`select public.decide_reservation($1, true, null)`, [rPend.reservation_ids[0]]));
    check("RPC decide_reservation", e3 === null, e3 ?? "");
    const e4 = await falla(() => q(`select public.cancel_reservation_staff($1, 'Mantenimiento del equipo')`,
                                   [rAprob.reservation_ids[0]]));
    check("RPC cancel_reservation_staff", e4 === null, e4 ?? "");
    const e5 = await falla(() => q(`select public.set_lab_approval_mode($1, true)`, [labId]));
    check("RPC set_lab_approval_mode", e5 === null, e5 ?? "");
  });

  // ==========================================================================
  // D. Jefe
  // ==========================================================================
  console.log(`── ${prefijo}D. Jefe`);
  await como(jefe, async () => {
    check("jefe: UPDATE directo de role de otro negado", denegado(await falla(() =>
      q(`update public.profiles set role = 'jefe' where id = $1`, [otro]))));
    check("jefe: UPDATE directo de email de otro negado", denegado(await falla(() =>
      q(`update public.profiles set email = 'robo@x.com' where id = $1`, [lab1]))));
    check("jefe: UPDATE de su propio role negado", denegado(await falla(() =>
      q(`update public.profiles set role = 'laboratorista' where id = $1`, [jefe]))));

    let todos;
    await falla(async () => { todos = await q(`select id from public.profiles`); });
    check("jefe: ve todos los perfiles", todos?.length >= 3, `filas=${todos?.length}`);

    const e1 = await falla(() => q(`select public.set_user_role($1, 'laboratorista')`, [otro]));
    check("jefe: set_user_role funciona", e1 === null, e1 ?? "");
    const e2 = await falla(() => q(`select public.set_user_role($1, 'estudiante')`, [jefe]));
    check("jefe: set_user_role sigue negando su propio rol", /propio rol/i.test(e2 ?? ""), e2 ?? "se ejecutó");
    const e3 = await falla(() => q(`select public.set_lab_admins($1, array[$2]::uuid[])`, [otro, labId]));
    check("jefe: set_lab_admins funciona", e3 === null, e3 ?? "");
    let staff;
    const e4 = await falla(async () => { staff = await q(`select * from public.list_staff()`); });
    check("jefe: list_staff", e4 === null && staff.length >= 3, e4 ?? `filas=${staff?.length}`);

    let det, sem, hrs;
    const e5 = await falla(async () => { det = await q(`select * from public.v_reservas_detalle`); });
    check("jefe: v_reservas_detalle (invoker, join a profiles)", e5 === null && det.length > 0, e5 ?? `filas=${det?.length}`);
    const e6 = await falla(async () => { sem = await q(`select * from public.v_semestre_resumen`); });
    check("jefe: v_semestre_resumen", e6 === null && sem.length > 0, e6 ?? `filas=${sem?.length}`);
    const e7 = await falla(async () => { hrs = await q(`select * from public.student_lab_hours('4000002')`); });
    check("jefe: student_lab_hours (SECURITY INVOKER)", e7 === null, e7 ?? "");
  });
  const [{ role: rolOtro }] = await q(`select role::text from public.profiles where id = $1`, [otro]);
  check("el cambio por set_user_role quedó guardado", rolOtro === "laboratorista", rolOtro);

  // ==========================================================================
  // E. Alta de personal completa (/registro-personal → jefe → panel)
  // ==========================================================================
  console.log(`── ${prefijo}E. Alta de personal`);
  // auth.signUp inserta en auth.users con un rol SIN privilegios sobre public;
  // handle_new_user es SECURITY DEFINER y crea el perfil igual.
  await q(`set role supabase_auth_admin`);
  let nuevo;
  const eAlta = await falla(async () => {
    [{ id: nuevo }] = await q(
      `insert into auth.users (email, raw_user_meta_data)
       values ('nuevo.lab@unimilitar.edu.co', '{"full_name":"Nuevo Lab","staff_request":"true"}'::jsonb)
       returning id`);
  });
  const eDominio = await falla(() => q(
    `insert into auth.users (email, raw_user_meta_data) values ('x@gmail.com', '{}'::jsonb)`));
  await q(`reset role`);
  check("signUp (rol de Auth sin privilegios en public) crea el perfil", eAlta === null && !!nuevo, eAlta ?? "");
  check("signUp con dominio no institucional sigue rechazado", /institucional/i.test(eDominio ?? ""), eDominio ?? "se aceptó");
  const [p] = await q(`select role::text, full_name, staff_requested_at from public.profiles where id = $1`, [nuevo]);
  check("nace como estudiante (sin permisos)", p.role === "estudiante", p.role);
  check("con staff_requested_at marcado desde los metadatos", p.staff_requested_at !== null);
  check("y con su nombre", p.full_name === "Nuevo Lab", p.full_name);

  await como(nuevo, async () => {
    let r;
    await falla(async () => { r = await q(`select role::text from public.profiles where id = $1`, [nuevo]); });
    check("el pendiente lee su rol (estudiante → ROLE_HOME /reservar)", r?.[0]?.role === "estudiante");
    check("el pendiente NO puede borrar su marca de solicitud", denegado(await falla(() =>
      q(`update public.profiles set staff_requested_at = null where id = $1`, [nuevo]))));
    check("el pendiente NO puede ascenderse", denegado(await falla(() =>
      q(`update public.profiles set role = 'laboratorista' where id = $1`, [nuevo]))));
  });
  await como(jefe, async () => {
    const lista = await q(`select user_id, role::text from public.list_staff()`);
    check("aparece primero en list_staff (pendientes arriba)", lista[0]?.user_id === nuevo,
          `primero=${lista[0]?.user_id === nuevo}`);
    const e1 = await falla(() => q(`select public.set_user_role($1, 'laboratorista')`, [nuevo]));
    const e2 = await falla(() => q(`select public.set_lab_admins($1, array[$2]::uuid[])`, [nuevo, labId]));
    check("el jefe lo habilita: set_user_role + set_lab_admins", e1 === null && e2 === null, e1 ?? e2 ?? "");
  });
  await como(nuevo, async () => {
    const [{ role }] = await q(`select role::text from public.profiles where id = $1`, [nuevo]);
    check("al volver a entrar es laboratorista", role === "laboratorista", role);
    const labs = await q(`select * from public.my_admin_labs()`);
    check("y ve su laboratorio en el panel", labs.length === 1, `labs=${labs.length}`);
  });

  // ==========================================================================
  // F. SQL Editor (postgres, sin claims) sigue pudiendo cambiar roles
  // ==========================================================================
  console.log(`── ${prefijo}F. SQL Editor`);
  const eSql = await falla(() => q(`update public.profiles set role = 'estudiante' where id = $1`, [otro]));
  check("postgres sin claims: cambio manual de rol permitido", eSql === null, eSql ?? "");

  // ==========================================================================
  // G. Default privileges: lo nuevo nace cerrado
  // ==========================================================================
  console.log(`── ${prefijo}G. Funciones nuevas`);
  const [{ cu }] = await q(`select current_user as cu`);
  check("las migraciones corren como postgres (como el SQL Editor)", cu === "postgres", cu);
  await q(`create function public._nueva_0034() returns int language sql as 'select 1'`);
  const [n] = await q(
    `select has_function_privilege('anon', 'public._nueva_0034()', 'execute') as anon,
            has_function_privilege('public', 'public._nueva_0034()', 'execute') as pub,
            has_function_privilege('authenticated', 'public._nueva_0034()', 'execute') as auth`);
  check("función nueva: anon NO", n.anon === false, String(n.anon));
  check("función nueva: PUBLIC NO", n.pub === false, String(n.pub));
  // authenticated depende del escenario: en PEOR la otorga el default por esquema.
  check(`función nueva: authenticated ${escenario === "PEOR" ? "SÍ (default del esquema)" : "NO"}`,
        n.auth === (escenario === "PEOR"), String(n.auth));
  const eAnonNueva = await como(null, () => falla(() => q(`select public._nueva_0034()`)));
  check("función nueva: anon no la ejecuta de verdad", denegado(eAnonNueva), eAnonNueva ?? "se ejecutó");
  await q(`drop function public._nueva_0034()`);

  for (const f of await permisosFn(db, PUBLICAS)) {
    check(`pública ${f.firma}: anon SÍ`, f.anon === true, `anon=${f.anon}`);
  }
  for (const f of await permisosFn(db, PERSONAL)) {
    check(`personal ${f.firma}: anon NO, auth SÍ`, f.anon === false && f.auth === true,
          `anon=${f.anon} auth=${f.auth}`);
  }

  // ==========================================================================
  // H. Idempotencia
  // ==========================================================================
  console.log(`── ${prefijo}H. Idempotencia`);
  const eRe = await falla(() => db.exec(readFileSync(`${DIR}/0034_cerrar_profiles.sql`, "utf8")));
  check("reaplicar 0034 no falla", eRe === null, eRe ?? "");
  check("y profiles sigue igual", (await priv("authenticated", "UPDATE")) === false &&
        (await priv("authenticated", "SELECT")) === true && (await priv("anon", "SELECT")) === false);
}

// ============================================================================
// Escenario PROD: sin default privileges en public, orden real
// ============================================================================
const todos = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const ordenProd = todos.filter((f) => f !== "0032_aprobacion_automatica.sql");
ordenProd.splice(ordenProd.indexOf("0034_cerrar_profiles.sql") + 1, 0, "0032_aprobacion_automatica.sql");
console.log(`── PROD: orden ${ordenProd.slice(-3).join(" → ")}`);
const dbProd = await montar(ordenProd);
const [{ n: aclPublic }] = (await dbProd.query(
  `select count(*)::int as n from pg_default_acl where defaclnamespace = 'public'::regnamespace`)).rows;
// 0034 crea una fila por esquema (la protección para anon), aunque no otorgue nada.
console.log(`   (filas de pg_default_acl en public tras 0034: ${aclPublic})`);
await suite(dbProd, "PROD");
await dbProd.close();

// ============================================================================
// Escenario PEOR: el esquema public otorga ALL por defecto a anon y authenticated
// ============================================================================
console.log("── PEOR: default privileges de Supabase nuevo, orden del repositorio");
const dbPeor = await montar(todos, PEOR_CASO);
await suite(dbPeor, "PEOR");
await dbPeor.close();

console.log(fallos === 0 ? "\n🟢 TODO VERDE" : `\n🔴 ${fallos} fallo(s)`);
process.exit(fallos === 0 ? 0 : 1);
