// GET ?id=<document id>: stream a paperwork file to a signed-in member. The storage address stays server-side.
import { q, requireUser, fail } from "./_lib.js";

export default async function handler(req, res) {
  const u = await requireUser(req, res); if (!u) return;
  const [d] = await q(`select title, storage_path from documents where id = $1`, [req.query?.id]);
  if (!d) return fail(res, 404, "Not found");
  const r = await fetch(d.storage_path);
  if (!r.ok) return fail(res, 502, "File unavailable");
  const ext = (d.storage_path.split("?")[0].match(/\.[a-z0-9]{1,5}$/i) || [""])[0];
  res.setHeader("Content-Type", r.headers.get("content-type") || "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename="${d.title.replace(/[^\w .-]+/g, "_")}${ext}"`);
  res.setHeader("Cache-Control", "private, no-store");
  res.status(200).send(Buffer.from(await r.arrayBuffer()));
}
