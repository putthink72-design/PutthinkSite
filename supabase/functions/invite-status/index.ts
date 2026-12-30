// invite-status: ensure code + summary for invite UI
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  cors,
  err,
  json,
  randomInviteCode,
  requireUser,
  returnExpiredGrants,
  serviceClient,
} from "../_shared/economy.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = await requireUser(req.headers.get("Authorization"));
    if (auth instanceof Response) return auth;
    const { uid } = auth;
    const sb = serviceClient();
    await returnExpiredGrants(sb, uid);

    const { data: profile } = await sb.from("profiles").select("*").eq("id", uid)
      .maybeSingle();
    if (!profile) return err("account_required", 401);

    let { data: codeRow } = await sb.from("invite_codes").select("code").eq(
      "user_id",
      uid,
    ).maybeSingle();
    if (!codeRow) {
      for (let i = 0; i < 8; i++) {
        const code = randomInviteCode(8);
        const { error } = await sb.from("invite_codes").insert({
          code,
          user_id: uid,
        });
        if (!error) {
          codeRow = { code };
          break;
        }
      }
      if (!codeRow) return err("invalid_request", 500, { detail: "code_gen" });
    }

    const { count: friendCount } = await sb.from("invite_edges").select(
      "invitee_id",
      { count: "exact", head: true },
    ).eq("inviter_id", uid);

    const { data: rewards } = await sb.from("invite_rewards").select(
      "amount, granted_at, invitee_id",
    ).eq("inviter_id", uid).order("granted_at", { ascending: false });

    const bonusTotal = (rewards ?? []).reduce(
      (s, r) => s + (r.amount as number),
      0,
    );

    const site = Deno.env.get("PUBLIC_SITE_URL") ?? "https://putthink.com";
    const code = codeRow.code as string;
    return json({
      code,
      url: `${site.replace(/\/$/, "")}/i/${code}`,
      friends_joined: friendCount ?? 0,
      bonus_total: bonusTotal,
      recent_rewards: rewards ?? [],
      base_remaining: profile.base_remaining,
      bonus_remaining: profile.bonus_remaining,
      referred_by: profile.referred_by,
      first_guidance_at: profile.first_guidance_at,
    });
  } catch (e) {
    return err("invalid_request", 500, { detail: String(e) });
  }
});
