// report-guidance-ready: idempotent consume + first-completion invite reward
// (logic in app_report_guidance; idempotent per user + session)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { cors, err, json, requireUser, serviceClient } from "../_shared/economy.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = await requireUser(req.headers.get("Authorization"));
    if (auth instanceof Response) return auth;
    const body = await req.json().catch(() => ({}));
    const sessionId = String(body.session_id ?? "").trim();
    const grantId = typeof body.grant_id === "string" && UUID.test(body.grant_id)
      ? body.grant_id
      : null;
    if (!sessionId) return err("invalid_request", 400);

    const { data, error } = await serviceClient().rpc("app_report_guidance", {
      p_uid: auth.uid,
      p_session: sessionId,
      p_subscribed: Boolean(body.is_subscribed),
      p_grant: grantId,
    });
    if (error) return err("invalid_request", 500, { detail: error.message });
    if (data?.error === "account_required") return err("account_required", 401);
    if (data?.error === "no_balance") return err("no_balance", 402);
    return json(data);
  } catch (e) {
    return err("invalid_request", 500, { detail: String(e) });
  }
});
