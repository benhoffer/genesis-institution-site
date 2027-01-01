// GET: everything the signed-in person may read, in one response.
import { q, requireUser } from "./_lib.js";

const SHARED = ["access_levels", "capabilities", "bodies", "memberships", "skill_vocabulary", "skills", "projects", "tasks", "announcements"];

export default async function handler(req, res) {
  const u = await requireUser(req, res); if (!u) return;
  const tables = {};
  await Promise.all(SHARED.map(async (t) => { tables[t] = await q(`select * from ${t}`); }));
  const admin = u.access_level === "admin";
  tables.people = (await q(`select * from people order by name`)).map((p) => (admin || p.id === u.id ? p : { ...p, email: null }));
  tables.messages = await q(`select * from messages where sender_id = $1 or recipient_id = $1 order by created_at`, [u.id]);
  // file addresses never leave the server; downloads go through /api/file
  tables.documents = await q(`select id, title, uploaded_by, signer_ids, status, note, created_at from documents order by created_at desc`);
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ me: { id: u.id, name: u.name, access_level: u.access_level, caps: [...u.caps] }, tables });
}
