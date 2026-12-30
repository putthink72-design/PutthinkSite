// ensure-account: create/restore profile after Sign in with Apple
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  configInt,
  cors,
  err,
  json,
  requireUser,
  returnExpiredGrants,
  serviceClient,
  sha256Hex,
} from "../_shared/economy.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = await requireUser(req.headers.get("Authorization"));
    if (auth instanceof Response) return auth;
    const { uid, appleSub } = auth;
    const sb = serviceClient();
    await returnExpiredGrants(sb, uid);

    const { data: existing } = await sb.from("profiles").select("*").eq("id", uid)
      .maybeSingle();
    let restored = false;

    // New account, or a profile row that exists but was never set up for Apple sign-in.
    if (!existing || (appleSub && !existing.apple_user_id)) {
      let base = await configInt(sb, "base_free_runs", 9);
      if (appleSub) {
        const pepper = Deno.env.get("ACCOUNT_TOMBSTONE_PEPPER") ?? "";
        const hash = await sha256Hex(`${pepper}|${appleSub}`);
        const { data: tomb, error: tombErr } = await sb.from("account_tombstones")
          .select("base_remaining_at_delete").eq("apple_hash", hash).maybeSingle();
        if (tombErr) return err("invalid_request", 500, { detail: tombErr.message });
        if (tomb) {
          base = tomb.base_remaining_at_delete as number;
          restored = true;
        }
      }
      const { error } = existing
        ? await sb.from("profiles").update({
          apple_user_id: appleSub,
          base_remaining: base,
          updated_at: new Date().toISOString(),
        }).eq("id", uid).is("apple_user_id", null)
        : await sb.from("profiles").upsert({
          id: uid,
          apple_user_id: appleSub,
          base_remaining: base,
        }, { onConflict: "id", ignoreDuplicates: true });
      if (error) return err("invalid_request", 500, { detail: error.message });
    }

    const { data: p, error: readErr } = await sb.from("profiles").select("*")
      .eq("id", uid).single();
    if (readErr) return err("invalid_request", 500, { detail: readErr.message });
    return json({
      base_remaining: p.base_remaining,
      bonus_remaining: p.bonus_remaining,
      referred_by: p.referred_by,
      invite_code_locked: p.invite_code_locked,
      first_guidance_at: p.first_guidance_at,
      restored,
    });
  } catch (e) {
    return err("invalid_request", 500, { detail: String(e) });
  }
});
