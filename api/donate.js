// Online gifts through Stripe Checkout. GET: is giving switched on? POST {amount (whole dollars), frequency: "once"|"monthly"}:
// create a Checkout Session and return its URL. Card, Apple Pay, Google Pay and Link are handled on Stripe's page;
// Stripe emails the receipt. Switched on by setting STRIPE_SECRET_KEY in Vercel; until then the site shows the check/transfer text.
const MIN = 5, MAX = 10000; // larger gifts: talk to the Executive Director (gift acceptance policy)

export default async function handler(req, res) {
  const key = process.env.STRIPE_SECRET_KEY;
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.status(200).json({ enabled: !!key, min: MIN, max: MAX });
  if (req.method !== "POST") return res.status(405).json({ error: "GET or POST" });
  if (!key) return res.status(503).json({ error: "Online giving isn't open yet" });
  const amount = Math.round(Number(req.body?.amount));
  const monthly = req.body?.frequency === "monthly";
  if (!Number.isFinite(amount) || amount < MIN || amount > MAX) return res.status(400).json({ error: `Give between $${MIN} and $${MAX.toLocaleString("en-US")}. For larger gifts, email info@genesisinstitution.org.` });
  const origin = process.env.SITE_URL || "https://genesisinstitution.org";
  const f = new URLSearchParams({
    mode: monthly ? "subscription" : "payment",
    success_url: `${origin}/?gift=thanks#support`,
    cancel_url: `${origin}/#support`,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(amount * 100),
    "line_items[0][price_data][product_data][name]": monthly ? "Monthly gift to Genesis Institute" : "Gift to Genesis Institute",
    "metadata[frequency]": monthly ? "monthly" : "once",
  });
  if (monthly) f.set("line_items[0][price_data][recurring][interval]", "month");
  else { f.set("submit_type", "donate"); f.set("customer_creation", "always"); }
  const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" }, body: f,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.url) { console.error("stripe checkout failed", r.status, j.error?.message); return res.status(502).json({ error: "Couldn't reach the payment page. Try again, or email info@genesisinstitution.org." }); }
  res.status(200).json({ url: j.url });
}
