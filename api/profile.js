// POST {hours_per_week, availability_notes, notes, skills: [{skill, level}]}: a person fills in their own profile.
// Name, email, bodies, roles and access level are not editable here; only the owner sets those.
import { q, requireUser, fail } from "./_lib.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return fail(res, 405, "POST only");
  const u = await requireUser(req, res); if (!u) return;
  const { hours_per_week, availability_notes, notes, skills = [] } = req.body || {};
  const hours = hours_per_week === "" || hours_per_week == null ? null : Number(hours_per_week);
  if (hours == null || !(hours >= 0 && hours <= 80)) return fail(res, 400, "Enter the hours per week you can give (0–80)");
  if (!skills.length) return fail(res, 400, "Add at least one skill");
  // skills must come from the list unless deliberately added as new
  const norm = (v) => String(v || "").trim().toLowerCase().replace(/[\s_]+/g, "-").slice(0, 60);
  const known = new Set((await q(`select skill from skill_vocabulary`)).map((r) => r.skill));
  const bad = skills.map((s) => ({ ...s, skill: norm(s.skill) })).find((s) => s.skill && !s.new && !known.has(s.skill));
  if (bad) return fail(res, 400, `"${bad.skill}" isn't on the skills list. Pick it from the list or choose "Add new skill".`);
  await q(`update people set hours_per_week = $1, availability_notes = $2, notes = $3, profile_completed_at = coalesce(profile_completed_at, now()) where id = $4`,
    [hours, availability_notes || null, notes || null, u.id]);
  await q(`update memberships set status = 'active' where person_id = $1 and body_id = 'volunteers'`, [u.id]);
  await q(`delete from skills where person_id = $1`, [u.id]);
  for (const s of skills) {
    const skill = String(s.skill || "").trim().toLowerCase().replace(/[\s_]+/g, "-").slice(0, 60);
    if (!skill) continue;
    if (s.new) await q(`insert into skill_vocabulary (skill) values ($1) on conflict do nothing`, [skill]);
    const level = [1, 2, 3].includes(Number(s.level)) ? Number(s.level) : null;
    await q(`insert into skills (person_id, skill, level, source) values ($1, $2, $3, 'self') on conflict do nothing`, [u.id, skill, level]);
  }
  const [p] = await q(`select * from people where id = $1`, [u.id]);
  res.status(200).json(p);
}
