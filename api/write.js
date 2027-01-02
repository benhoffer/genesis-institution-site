// POST {table, op: "insert"|"update", row | id+patch}: every write goes through here.
// The rules below are the permission model; keep them in step with the capabilities table.
import { q, requireUser, can, isAdmin, fail } from "./_lib.js";

// per table: columns a client may set, who may insert, and what an update may touch
const RULES = {
  announcements: {
    cols: ["title", "body", "pinned"],
    insert: (u) => can(u, "announcement.post") && { author_id: u.id },
    update: (u) => can(u, "announcement.post") && ["title", "body", "pinned"],
  },
  projects: {
    cols: ["name", "kind", "status", "description", "owner_id", "start_date", "end_date"],
    insert: (u, row) => can(u, "project.create") ? {} : can(u, "project.propose") && row.status === "proposed" && { owner_id: u.id },
    update: (u) => can(u, "project.edit") && ["name", "kind", "status", "description", "owner_id", "start_date", "end_date"],
  },
  tasks: {
    cols: ["project_id", "description", "skill", "hours_per_week", "weeks", "assignee_id", "status", "due"],
    insert: (u) => can(u, "task.create") && {},
    update: (u, old) => can(u, "task.edit_any") ? ["description", "skill", "hours_per_week", "weeks", "assignee_id", "status", "due"]
      : old.assignee_id === u.id && ["status"],
  },
  skill_vocabulary: {
    cols: ["skill", "description"], key: "skill",
    insert: (u) => can(u, "skill.add") && {},
    update: (u) => can(u, "people.edit") && ["description"],
  },
  messages: {
    cols: ["recipient_id", "body"],
    insert: (u, row) => row.recipient_id && row.body?.trim() && { sender_id: u.id },
    update: (u, old) => old.recipient_id === u.id && ["read_at"],
  },
  feedback: {
    cols: ["page", "body", "status"],
    insert: (u, row) => row.body?.trim() && { person_id: u.id, status: "new" },
    update: (u) => isAdmin(u) && ["status"],
  },
  workflow_templates: {
    cols: ["name", "description"],
    insert: (u) => can(u, "workflow.edit") && {},
    update: (u) => can(u, "workflow.edit") && ["name", "description"],
    remove: (u) => can(u, "workflow.edit"),
  },
  workflow_steps: {
    cols: ["template_id", "position", "description", "skill", "hours_per_week", "due_offset_days"],
    insert: (u) => can(u, "workflow.edit") && {},
    update: (u) => can(u, "workflow.edit") && ["position", "description", "skill", "hours_per_week", "due_offset_days"],
    remove: (u) => can(u, "workflow.edit"),
  },
  documents: {
    cols: ["title", "signer_ids", "status", "note"],
    insert: () => false, // uploads create documents via /api/upload
    update: (u) => can(u, "document.manage") && ["title", "status", "signer_ids", "note"],
  },
};

const pick = (obj, cols) => Object.fromEntries(Object.entries(obj || {}).filter(([k]) => cols.includes(k)));
const clean = (t, r) => { if (t === "documents" && r) delete r.storage_path; return r; };

export default async function handler(req, res) {
  if (req.method !== "POST") return fail(res, 405, "POST only");
  const u = await requireUser(req, res); if (!u) return;
  const { table, op, row, id, patch } = req.body || {};
  const rule = RULES[table];
  if (!rule) return fail(res, 400, "Unknown table");
  const key = rule.key || "id";

  if (op === "insert") {
    const data = pick(row, rule.cols);
    const forced = rule.insert(u, data);
    if (!forced) return fail(res, 403, "You don't have permission to do that");
    Object.assign(data, forced);
    const cols = Object.keys(data);
    const [r] = await q(`insert into ${table} (${cols.join(", ")}) values (${cols.map((_, i) => "$" + (i + 1)).join(", ")}) returning *`, Object.values(data));
    if (table === "projects" && req.body.template_id) {
      // start from a workflow template: one task per step, due dates counted from the project start
      r.tasks = await q(`insert into tasks (project_id, description, skill, hours_per_week, due, status)
        select $1, s.description, s.skill, s.hours_per_week,
               case when s.due_offset_days is null then null else coalesce($2::date, current_date) + s.due_offset_days end, 'open'
        from workflow_steps s where s.template_id = $3 order by s.position returning *`, [r.id, r.start_date, req.body.template_id]);
    }
    return res.status(200).json(clean(table, r));
  }
  if (op === "update") {
    const [old] = await q(`select * from ${table} where ${key} = $1`, [id]);
    if (!old) return fail(res, 404, "Not found");
    const allowed = rule.update(u, old);
    if (!allowed) return fail(res, 403, "You don't have permission to do that");
    const data = pick(patch, allowed);
    if ("read_at" in data) data.read_at = new Date().toISOString();
    const cols = Object.keys(data);
    if (!cols.length) return fail(res, 403, "You can't change those fields");
    const [r] = await q(`update ${table} set ${cols.map((c, i) => `${c} = $${i + 1}`).join(", ")} where ${key} = $${cols.length + 1} returning *`, [...Object.values(data), id]);
    return res.status(200).json(clean(table, r));
  }
  if (op === "delete") {
    if (!rule.remove || !rule.remove(u)) return fail(res, 403, "You don't have permission to do that");
    await q(`delete from ${table} where ${key} = $1`, [id]);
    return res.status(200).json({ ok: true });
  }
  fail(res, 400, "Unknown op");
}
