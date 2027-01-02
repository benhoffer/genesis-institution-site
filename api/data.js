// GET: everything the signed-in person may read, in one response.
import { q, requireUser, scope, canSeeDoc, onBoard } from "./_lib.js";

const SHARED = ["access_levels", "capabilities", "bodies", "memberships", "skill_vocabulary", "skills"];

export default async function handler(req, res) {
  const u = await requireUser(req, res); if (!u) return;
  const tables = {};
  await Promise.all(SHARED.map(async (t) => { tables[t] = await q(`select * from ${t}`); }));
  const sc = await scope(u);
  tables.people = (await q(`select * from people order by name`)).map((p) => (sc.admin || p.id === u.id ? p : { ...p, email: null }));
  // projects: templates go to staff access and up; suggestions to everyone; the rest to those who see
  // all projects (admins, board, project.view_all), else only projects you lead or have a task on (yours or your group's)
  tables.projects = await q(`select * from projects p where case when p.is_template then $2
    else ($3 or p.status in ('suggested', 'not_adopted') or p.owner_id = $1
          or exists (select 1 from tasks t where t.project_id = p.id and (t.assignee_id = $1
            or t.assignee_body in (select body_id from memberships where person_id = $1 and status = 'active')))) end`, [u.id, sc.core, sc.all]);
  const ids = tables.projects.map((p) => p.id);
  tables.tasks = await q(`select * from tasks where project_id = any($1::uuid[])`, [ids]);
  // messages: your notes; announcements; your feedback (admins read all of it); comments and decisions on projects you can see
  tables.messages = await q(`select * from messages where (kind = 'note' and (sender_id = $1 or recipient_id = $1))
    or kind = 'announcement' or (kind = 'feedback' and ($2 or sender_id = $1))
    or (kind in ('comment', 'decision') and project_id = any($3::uuid[])) order by created_at`, [u.id, sc.admin, ids]);
  // paperwork: staff and up, plus documents you're asked to sign. File addresses never leave the server; downloads go through /api/file
  tables.documents = (await q(`select id, title, uploaded_by, signer_ids, status, note, created_at from documents order by created_at desc`)).filter((d) => canSeeDoc(u, d));
  // funding: the board
  const board = await onBoard(u);
  if (board) {
    tables.opportunities = await q(`select * from opportunities order by deadline nulls last, funder`);
    tables.matches = await q(`select * from matches order by created_at`);
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ me: { id: u.id, name: u.name, access_level: u.access_level, caps: [...u.caps], profile_completed_at: u.profile_completed_at, board }, tables });
}
