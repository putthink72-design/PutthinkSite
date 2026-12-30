// register-invite: attach invite code once (new users only)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  configInt,
  configNullableInt,
  cors,
  err,
  json,
  normalizeInviteCode,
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
    const body = await req.json().catch(() => ({}));
    const deviceId = typeof body.device_id === "string" ? body.device_id : "";
    const code = normalizeInviteCode(String(body.code ?? ""));
    if (code.length !== 8) return err("invalid_request", 400);

    const sb = serviceClient();
    await returnExpiredGrants(sb, uid);

    const bucket = `u:${uid}`;
    const { data: lim } = await sb.from("invite_attempt_limits").select("*").eq(
      "bucket",
      bucket,
    ).maybeSingle();
    const now = new Date();
    if (lim?.locked_until && new Date(lim.locked_until) > now) {
      return err("invite_locked", 429);
    }

    async function bumpFailure() {
      const max = await configInt(sb, "invite_code_attempts_max", 8);
      const lockMin = await configInt(sb, "invite_code_lock_minutes", 30);
      const failures = (lim?.failures ?? 0) + 1;
      const locked_until = failures >= max
        ? new Date(now.getTime() + lockMin * 60_000).toISOString()
        : null;
      await sb.from("invite_attempt_limits").upsert({
        bucket,
        failures: locked_until ? 0 : failures,
        locked_until,
      });
    }

    // Existing user: tombstone OR any prior guidance/grant settlement history
    if (appleSub) {
      const pepper = Deno.env.get("ACCOUNT_TOMBSTONE_PEPPER") ?? "";
      const hash = await sha256Hex(`${pepper}|${appleSub}`);
      const { data: tomb } = await sb.from("account_tombstones").select(
        "apple_hash",
      ).eq("apple_hash", hash).maybeSingle();
      if (tomb) {
        await bumpFailure();
        return err("invite_existing_user", 403);
      }
    }

    const { data: profile } = await sb.from("profiles").select("*").eq("id", uid)
      .maybeSingle();
    if (!profile) return err("account_required", 401);
    if (profile.invite_code_locked || profile.referred_by) {
      return err("invite_already_set", 409);
    }
    if (profile.first_guidance_at) {
      await bumpFailure();
      return err("invite_existing_user", 403);
    }
    const { count: settleCount } = await sb.from("grants").select("id", {
      count: "exact",
      head: true,
    }).eq("user_id", uid).gt("settled", 0);
    if ((settleCount ?? 0) > 0) {
      await bumpFailure();
      return err("invite_existing_user", 403);
    }

    const { data: inv } = await sb.from("invite_codes").select("user_id, code")
      .eq("code", code).maybeSingle();
    if (!inv) {
      await bumpFailure();
      return err("invite_not_found", 404);
    }
    if (inv.user_id === uid) {
      await bumpFailure();
      return err("invite_self", 400);
    }

    const cap = await configNullableInt(sb, "invite_cap");
    if (cap != null) {
      const { count } = await sb.from("invite_edges").select("invitee_id", {
        count: "exact",
        head: true,
      }).eq("inviter_id", inv.user_id);
      if ((count ?? 0) >= cap) return err("invite_cap", 403);
    }

    const inviteeBonus = await configInt(sb, "invitee_bonus_runs", 0);
    const { error: e1 } = await sb.from("invite_edges").insert({
      invitee_id: uid,
      inviter_id: inv.user_id,
    });
    if (e1) return err("invite_already_set", 409, { detail: e1.message });

    await sb.from("profiles").update({
      referred_by: inv.user_id,
      invite_code_locked: true,
      bonus_remaining: (profile.bonus_remaining as number) + inviteeBonus,
      updated_at: now.toISOString(),
    }).eq("id", uid);

    await sb.from("invite_attempt_limits").upsert({
      bucket,
      failures: 0,
      locked_until: null,
    });

    const { data: p } = await sb.from("profiles").select(
      "base_remaining, bonus_remaining, referred_by",
    ).eq("id", uid).single();

    return json({
      ok: true,
      referred_by: p?.referred_by,
      base_remaining: p?.base_remaining,
      bonus_remaining: p?.bonus_remaining,
      device_id: deviceId || undefined,
    });
  } catch (e) {
    return err("invalid_request", 500, { detail: String(e) });
  }
});
