// GET ?id=<document id>: stream a paperwork file to staff and up, or to someone asked to sign it.
import { get } from "@vercel/blob";
import { q, requireUser, fail, blobAuth, canSeeDoc } from "./_lib.js";
import { Readable } from "node:stream";

export default async function handler(req, res) {
  const u = await requireUser(req, res); if (!u) return;
  const [d] = await q(`select title, storage_path, signer_ids from documents where id = $1`, [req.query?.id]);
  if (!d || !canSeeDoc(u, d)) return fail(res, 404, "Not found");
  const r = await get(d.storage_path, { access: "private", ...blobAuth(req) }).catch((e) => { console.error(e); return null; });
  if (!r?.stream) return fail(res, 502, "File unavailable");
  const ext = (d.storage_path.match(/\.[a-z0-9]{1,5}$/i) || [""])[0].replace(/-[A-Za-z0-9]+(?=\.)/, "");
  res.setHeader("Content-Type", r.blob.contentType || "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename="${d.title.replace(/[^\w .-]+/g, "_")}${ext}"`);
  res.setHeader("Cache-Control", "private, no-store");
  res.statusCode = 200;
  Readable.fromWeb(r.stream).pipe(res);
}
