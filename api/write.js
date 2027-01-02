// POST {table, op: "insert"|"update", row | id+patch}: every write goes through here.
// The rules below are the permission model; keep them in step with the capabilities table.
import { q, requireUser, can, isAdmin, fail } from "./_lib.js";

// per table: columns a client may set, who may insert, and what an update may touch
// active member of the board or staff
const inCore = async (u) => (await q(`select 1 from memberships where person_id = $1 and body_id in ('board', 'staff') and status = 'active'`, [u.id])).length > 0;

const RULES = {
  announcements: {
    cols: ["title", "body", "pinned"],
    insert: (u) => can(u, "announcement.post") && { author_id: u.id },
    update: (u) => can(u, "announcement.post") && ["title", "body", "pinned"],
  },
  projects: {
    cols: ["name", "kind", "status", "description", "owner_id", "start_date", "end_date"],
    // new projects: admins create; other active board and staff members propose (an admin approves)
    insert: async (u, row) => can(u, "project.create") ? {} : can(u, "project.propose") && row.status === "proposed" && (await inCore(u)) && { owner_id: u.id },
    update: (u) => can(u, "project.edit") && ["name", "kind", "status", "description", "owner_id", "start_date", "end_date"],
  },
  tasks: {
    cols: ["project_id", "description", "skill", "hours_per_week", "weeks", "assignee_id", "status", "due", "position", "depends_on", "details"],
    insert: (u) => can(u, "task.create") && {},
    // status: only the project's PI/responsible and the task's assignee; other fields: task.edit_any
    update: async (u, old) => {
      const [p] = await q(`select owner_id from projects where id = $1`, [old.project_id]);
      const pi = p && p.owner_id === u.id, assignee = old.assignee_id === u.id;
      const cols = can(u, "task.edit_any") ? ["description", "skill", "hours_per_week", "weeks", "assignee_id", "due", "position", "depends_on", "details"] : pi || assignee ? ["details"] : [];
      if (pi || (assignee && old.assignment !== "pending")) cols.push("status");
      if (assignee) cols.push("assignment");
      return cols.length > 0 && cols;
    },
  },
  skill_vocabulary: {
    cols: ["skill", "description"], key: "skill",
    insert: (u) => can(u, "skill.add") && {},
    update: (u) => can(u, "people.edit") && ["description"],
  },
  suggestions: {
    cols: ["kind", "title", "body", "status", "decision_note", "project_id"],
    insert: (u, row) => row.title?.trim() && ["research", "operations"].includes(row.kind) && { author_id: u.id, status: "open", decision_note: null, project_id: null },
    // the author can edit while it's open; admins record the board's decision
    update: (u, old) => isAdmin(u) ? ["kind", "title", "body", "status", "decision_note", "project_id"] : old.author_id === u.id && old.status === "open" && ["kind", "title", "body"],
    remove: (u) => isAdmin(u),
  },
  suggestion_comments: {
    cols: ["suggestion_id", "body"],
    insert: (u, row) => row.suggestion_id && row.body?.trim() && { author_id: u.id },
    update: () => false,
    remove: (u) => isAdmin(u),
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
    cols: ["name", "description", "repeat_years", "anchor_year", "due_month", "due_day", "lead_days", "default_assignee_id", "default_kind"],
    insert: (u) => can(u, "workflow.edit") && {},
    update: (u) => can(u, "workflow.edit") && ["name", "description", "repeat_years", "anchor_year", "due_month", "due_day", "lead_days", "default_assignee_id", "default_kind"],
    remove: (u) => can(u, "workflow.edit"),
  },
  workflow_steps: {
    cols: ["template_id", "position", "description", "skill", "hours_per_week", "due_offset_days", "after_positions", "details"],
    insert: (u) => can(u, "workflow.edit") && {},
    update: (u) => can(u, "workflow.edit") && ["position", "description", "skill", "hours_per_week", "due_offset_days", "after_positions", "details"],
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
    const forced = await rule.insert(u, data);
    if (!forced) return fail(res, 403, "You don't have permission to do that");
    Object.assign(data, forced);
    if (table === "tasks") data.assignment = data.assignee_id ? (data.assignee_id === u.id ? "accepted" : "pending") : null;
    const cols = Object.keys(data);
    const [r] = await q(`insert into ${table} (${cols.join(", ")}) values (${cols.map((_, i) => "$" + (i + 1)).join(", ")}) returning *`, Object.values(data));
    if (table === "projects" && req.body.template_id) {
      await q(`update projects set template_id = $1 where id = $2`, [req.body.template_id, r.id]);
      r.template_id = req.body.template_id;
      r.tasks = await expandTemplate(r, req.body.template_id, req.body.assign_all && r.owner_id ? r.owner_id : null, u.id);
    }
    if (table === "workflow_templates" && req.body.from_project) r.steps = await saveAsTemplate(r.id, req.body.from_project);
    return res.status(200).json(clean(table, r));
  }
  if (op === "update") {
    const [old] = await q(`select * from ${table} where ${key} = $1`, [id]);
    if (!old) return fail(res, 404, "Not found");
    const allowed = await rule.update(u, old);
    if (!allowed) return fail(res, 403, "You don't have permission to do that");
    const data = pick(patch, allowed);
    if ("read_at" in data) data.read_at = new Date().toISOString();
    if (table === "tasks") {
      // a new assignee has to accept; assigning yourself counts as accepting
      if ("assignee_id" in data && data.assignee_id !== old.assignee_id) {
        data.assignment = data.assignee_id ? (data.assignee_id === u.id ? "accepted" : "pending") : null;
        data.declined_by = null;
      }
      if ("assignment" in patch) {
        if (old.assignee_id !== u.id) return fail(res, 403, "Only the person it's assigned to can accept or decline");
        if (patch.assignment === "accepted") data.assignment = "accepted";
        else if (patch.assignment === "declined") {
          Object.assign(data, { assignment: null, assignee_id: null, declined_by: u.id });
          const [p] = await q(`select owner_id, name from projects where id = $1`, [old.project_id]);
          if (p?.owner_id && p.owner_id !== u.id) await q(`insert into messages (sender_id, recipient_id, body) values ($1, $2, $3)`,
            [u.id, p.owner_id, `I can't take "${old.description}" (${p.name}).${patch.reason ? " " + String(patch.reason).slice(0, 1000) : ""}`]);
        } else return fail(res, 400, "Answer must be accepted or declined");
      }
    }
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

// A project started from a template gets one task per step, in order, with the step's prerequisites
// turned into task dependencies and due dates counted from the project start.
export async function expandTemplate(project, templateId, defaultAssignee = null, actorId = null) {
  const steps = await q(`select * from workflow_steps where template_id = $1 order by position`, [templateId]);
  const start = project.start_date ? new Date(project.start_date) : new Date();
  const ids = [], tasks = [];
  for (const [i, s] of steps.entries()) {
    const after = (s.after_positions || []).map((p) => steps.findIndex((x) => x.position === p)).filter((j) => j >= 0 && j < i);
    const due = s.due_offset_days == null ? null : new Date(start.getTime() + s.due_offset_days * 864e5).toISOString().slice(0, 10);
    const [t] = await q(`insert into tasks (project_id, description, skill, hours_per_week, due, status, position, depends_on, details)
      values ($1,$2,$3,$4,$5,'open',$6,$7,$8) returning *`, [project.id, s.description, s.skill, s.hours_per_week, due, i, after.map((j) => ids[j]), s.details]);
    if (defaultAssignee) {
      const a = defaultAssignee === actorId ? "accepted" : "pending";
      await q(`update tasks set assignee_id = $1, assignment = $2 where id = $3`, [defaultAssignee, a, t.id]); Object.assign(t, { assignee_id: defaultAssignee, assignment: a });
    }
    ids.push(t.id); tasks.push(t);
  }
  return tasks;
}

// Save a project's tasks, order and dependencies as a reusable template.
async function saveAsTemplate(templateId, projectId) {
  const [p] = await q(`select start_date from projects where id = $1`, [projectId]);
  const tasks = await q(`select * from tasks where project_id = $1 order by position, description`, [projectId]);
  const idx = new Map(tasks.map((t, i) => [t.id, i]));
  const start = p?.start_date ? new Date(p.start_date) : null;
  const steps = [];
  for (const [i, t] of tasks.entries()) {
    const offset = start && t.due ? Math.round((new Date(t.due) - start) / 864e5) : null;
    const after = (t.depends_on || []).map((d) => idx.get(d)).filter((j) => j != null);
    const [s] = await q(`insert into workflow_steps (template_id, position, description, skill, hours_per_week, due_offset_days, after_positions, details)
      values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [templateId, i, t.description, t.skill, t.hours_per_week, offset, after, t.details]);
    steps.push(s);
  }
  return steps;
}
