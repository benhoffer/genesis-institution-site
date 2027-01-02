// GET: everything the signed-in person may read, in one response.
import { q, requireUser, isAdmin } from "./_lib.js";

const SHARED = ["access_levels", "capabilities", "bodies", "memberships", "skill_vocabulary", "skills", "announcements", "suggestions", "suggestion_comments"];

export default async function handler(req, res) {
  const u = await requireUser(req, res); if (!u) return;
  const tables = {};
  await Promise.all(SHARED.map(async (t) => { tables[t] = await q(`select * from ${t}`); }));
  const admin = isAdmin(u);
  tables.people = (await q(`select * from people order by name`)).map((p) => (admin || p.id === u.id ? p : { ...p, email: null }));
  // projects: admins, active board members and anyone with project.view_all see everything;
  // everyone else sees the projects they own or have a task on
  const [board] = await q(`select 1 from memberships where person_id = $1 and body_id = 'board' and status = 'active'`, [u.id]);
  if (admin || board || u.caps.has("project.view_all")) {
    tables.projects = await q(`select * from projects`);
    tables.tasks = await q(`select * from tasks`);
  } else {
    tables.projects = await q(`select * from projects p where p.owner_id = $1
      or exists (select 1 from tasks t where t.project_id = p.id and t.assignee_id = $1)`, [u.id]);
    tables.tasks = await q(`select t.* from tasks t join projects p on p.id = t.project_id where p.owner_id = $1
      or exists (select 1 from tasks t2 where t2.project_id = p.id and t2.assignee_id = $1)`, [u.id]);
  }
  // workflow templates: board, staff and admins only
  const [core] = await q(`select 1 from memberships where person_id = $1 and body_id in ('board', 'staff') and status = 'active'`, [u.id]);
  tables.workflow_templates = admin || core ? await q(`select * from workflow_templates`) : [];
  tables.workflow_steps = admin || core ? await q(`select * from workflow_steps`) : [];
  tables.feedback = admin ? await q(`select * from feedback order by created_at desc`) : [];
  tables.messages = await q(`select * from messages where sender_id = $1 or recipient_id = $1 order by created_at`, [u.id]);
  // file addresses never leave the server; downloads go through /api/file
  tables.documents = await q(`select id, title, uploaded_by, signer_ids, status, note, created_at from documents order by created_at desc`);
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ me: { id: u.id, name: u.name, access_level: u.access_level, caps: [...u.caps], profile_completed_at: u.profile_completed_at }, tables });
}
