// acquire-grant: pre-debit offline allowance for a device (logic in app_acquire_grant)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { cors, err, json, requireUser, serviceClient } from "../_shared/economy.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = await requireUser(req.headers.get("Authorization"));
    if (auth instanceof Response) return auth;
    const body = await req.json().catch(() => ({}));
    const deviceId = String(body.device_id ?? "").trim();
    if (!deviceId) return err("invalid_request", 400);

    const { data, error } = await serviceClient().rpc("app_acquire_grant", {
      p_uid: auth.uid,
      p_device: deviceId,
    });
    if (error) return err("invalid_request", 500, { detail: error.message });
    if (data?.error === "account_required") return err("account_required", 401);
    return json(data);
  } catch (e) {
    return err("invalid_request", 500, { detail: String(e) });
  }
});
