// POST: add or edit a person with their bodies, skills and hours, and optionally email them a sign-in link.
// {id?, person: {name, email, access_level, hours_per_week, availability_notes, notes},
//  memberships: [{body_id, role, status}], skills: [{skill, level}], invite: bool}
import { q, requireUser, can, fail, sendSignIn } from "./_lib.js";

const slugId = (name) => {
  const parts = name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().split(/\s+/);
  return parts.length > 1 ? `${parts.at(-1)}_${parts[0][0]}` : parts[0];
};
const num = (v) => (v === "" || v == null ? null : Number(v));

export default async function handler(req, res) {
  if (req.method !== "POST") return fail(res, 405, "POST only");
  const u = await requireUser(req, res); if (!u) return;
  if (!can(u, "people.edit")) return fail(res, 403, "Only the portal owner can edit people");
  const { id, person = {}, memberships = [], skills = [], invite } = req.body || {};
  const name = String(person.name || "").trim();
  if (!name) return fail(res, 400, "Name is required");
  const email = person.email ? String(person.email).trim().toLowerCase() : null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(res, 400, "That email doesn't look right");
  const levels = (await q(`select level from access_levels`)).map((r) => r.level);
  let level = person.access_level || "volunteer";
  if (!levels.includes(level)) return fail(res, 400, `Access level must be one of: ${levels.join(", ")}`);
  if (email) {
    const [dupe] = await q(`select id, name from people where lower(email) = $1 and id <> coalesce($2, '')`, [email, id || null]);
    if (dupe) return fail(res, 409, `${dupe.name} already uses that email`);
  }

  let pid = id;
  const fields = [name, email, level, num(person.hours_per_week), person.availability_notes || null, person.notes || null];
  if (pid) {
    const [old] = await q(`select access_level from people where id = $1`, [pid]);
    if (!old) return fail(res, 404, "Person not found");
    await q(`update people set name=$1, email=$2, access_level=$3, hours_per_week=$4, availability_notes=$5, notes=$6 where id=$7`, [...fields, pid]);
  } else {
    const base = slugId(name); pid = base;
    for (let n = 2; (await q(`select 1 from people where id = $1`, [pid])).length; n++) pid = `${base}${n}`;
    await q(`insert into people (id, name, email, access_level, hours_per_week, availability_notes, notes) values ($7,$1,$2,$3,$4,$5,$6)`, [...fields, pid]);
  }

  // replace memberships and skills with what the form sent
  const bodies = (await q(`select id from bodies`)).map((r) => r.id);
  await q(`delete from memberships where person_id = $1`, [pid]);
  const [done] = await q(`select profile_completed_at from people where id = $1`, [pid]);
  for (const m of memberships.filter((m) => bodies.includes(m.body_id)))
    await q(`insert into memberships (person_id, body_id, role, status, source) values ($1,$2,$3,$4,$5)`,
      [pid, m.body_id, m.role || null, m.status === "pending" || (m.body_id === "volunteers" && !done?.profile_completed_at) ? "pending" : "active", `added by ${u.name} ${new Date().toISOString().slice(0, 10)}`]);
  // skills must come from the list unless deliberately added as new
  const norm = (v) => String(v || "").trim().toLowerCase().replace(/[\s_]+/g, "-").slice(0, 60);
  const known = new Set((await q(`select skill from skill_vocabulary`)).map((r) => r.skill));
  const bad = skills.map((s) => ({ ...s, skill: norm(s.skill) })).find((s) => s.skill && !s.new && !known.has(s.skill));
  if (bad) return fail(res, 400, `"${bad.skill}" isn't on the skills list. Pick it from the list or choose "Add new skill".`);
  await q(`delete from skills where person_id = $1`, [pid]);
  for (const s of skills) {
    const skill = String(s.skill || "").trim().toLowerCase().replace(/[\s_]+/g, "-");
    if (!skill) continue;
    if (s.new) await q(`insert into skill_vocabulary (skill) values ($1) on conflict do nothing`, [skill]);
    const level = [1, 2, 3].includes(Number(s.level)) ? Number(s.level) : null;
    await q(`insert into skills (person_id, skill, level, source) values ($1,$2,$3,$4) on conflict do nothing`, [pid, skill, level, "portal"]);
  }

  let invited = null;
  if (invite && email) invited = await sendSignIn(req, { id: pid, name }, email, { invitedBy: u.name, days: 7 });
  const [p] = await q(`select * from people where id = $1`, [pid]);
  res.status(200).json({ person: p, invited });
}
