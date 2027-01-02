// Daily (vercel.json crons): create this cycle's project for each recurring template
// once its start date (deadline minus lead_days) arrives. Safe to run repeatedly.
import { q } from "./_lib.js";
import { copyTasks, notifyTasks } from "./write.js";

const iso = (d) => d.toISOString().slice(0, 10);

// the next deadline on or after `today` for a recurring template
export function nextDeadline(t, today) {
  for (let y = today.getUTCFullYear(); y <= today.getUTCFullYear() + 3; y++) {
    if (t.repeat_years > 1 && t.anchor_year && (y - t.anchor_year) % t.repeat_years !== 0) continue;
    const d = new Date(Date.UTC(y, t.due_month - 1, t.due_day));
    if (d >= today) return d;
  }
  return null;
}

export async function runRecurring(today = new Date()) {
  today = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const created = [];
  const templates = await q(`select * from projects where is_template and repeat_years is not null and due_month is not null and due_day is not null`);
  for (const t of templates) {
    const deadline = nextDeadline(t, today);
    if (!deadline) continue;
    const start = new Date(deadline.getTime() - (t.lead_days ?? 60) * 864e5);
    if (today < start) continue;
    const cycle = String(deadline.getUTCFullYear());
    // the template's lead (owner_id) is responsible for each cycle and gets its tasks
    const [p] = await q(`insert into projects (name, kind, status, owner_id, description, start_date, end_date, template_id, cycle)
      values ($1, $2, 'active', $3, $4, $5, $6, $7, $8) on conflict do nothing returning *`,
      [`${t.name} ${cycle}`, t.kind || "operations", t.owner_id, `Recurring: due ${iso(deadline)}. ${t.description || ""}`.trim(),
       iso(start), iso(deadline), t.id, cycle]);
    if (!p) continue; // already created this cycle
    p.tasks = await copyTasks(t, p, { assignee: t.owner_id });
    if (t.owner_id) await notifyTasks(`The recurring "${t.name}" schedule`, t.owner_id, p.tasks);
    created.push({ name: p.name, tasks: p.tasks.length });
  }
  return created;
}

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  const ok = secret ? req.headers.authorization === `Bearer ${secret}` : /vercel-cron/.test(req.headers["user-agent"] || "");
  if (!ok) return res.status(401).json({ error: "Not authorized" });
  res.status(200).json({ created: await runRecurring() });
}
