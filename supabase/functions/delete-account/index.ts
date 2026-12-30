// delete-account: tombstone + revoke Apple + delete auth user (keep data-room users intact if not caller)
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

async function revokeAppleToken(refreshOrAccessToken: string): Promise<void> {
  const teamId = Deno.env.get("APPLE_TEAM_ID");
  const clientId = Deno.env.get("APPLE_CLIENT_ID"); // Services ID / bundle id used for SIWA
  const keyId = Deno.env.get("APPLE_KEY_ID");
  const p8 = Deno.env.get("APPLE_PRIVATE_KEY"); // PEM contents
  if (!teamId || !clientId || !keyId || !p8) {
    // Secrets not configured yet — skip revoke but continue delete
    console.warn("Apple revoke skipped: missing APPLE_* secrets");
    return;
  }
  // Client secret JWT (ES256) — minimal inline
  const now = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();
  const header = { alg: "ES256", kid: keyId };
  const payload = {
    iss: teamId,
    iat: now,
    exp: now + 3600,
    aud: "https://appleid.apple.com",
    sub: clientId,
  };
  const b64 = (obj: unknown) =>
    btoa(String.fromCharCode(...encoder.encode(JSON.stringify(obj))))
      .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  // Deno subtle import of P8 is non-trivial; use apple revoke only when helper available.
  // Fallback: call Apple with pre-minted APPLE_CLIENT_SECRET if provided.
  const clientSecret = Deno.env.get("APPLE_CLIENT_SECRET");
  if (!clientSecret) {
    console.warn("Apple revoke skipped: set APPLE_CLIENT_SECRET for revoke");
    return;
  }
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    token: refreshOrAccessToken,
    token_type_hint: "access_token",
  });
  await fetch("https://appleid.apple.com/auth/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const authHeader = req.headers.get("Authorization");
    const auth = await requireUser(authHeader);
    if (auth instanceof Response) return auth;
    const { uid, appleSub } = auth;
    const sb = serviceClient();

    // Put unused offline runs back first so they are kept in the tombstone.
    await returnExpiredGrants(sb, uid, true);
    const { data: profile } = await sb.from("profiles").select("*").eq("id", uid)
      .maybeSingle();
    const baseDefault = await configInt(sb, "base_free_runs", 9);

    // Without a profile row there is no balance to record; keep any earlier tombstone.
    if (appleSub && profile) {
      const pepper = Deno.env.get("ACCOUNT_TOMBSTONE_PEPPER") ?? "";
      const hash = await sha256Hex(`${pepper}|${appleSub}`);
      const baseRem = profile.base_remaining as number;
      const consumed = Math.max(0, baseDefault - baseRem);
      await sb.from("account_tombstones").upsert({
        apple_hash: hash,
        base_remaining_at_delete: baseRem,
        consumed_base_lifetime: consumed,
        deleted_at: new Date().toISOString(),
      });
    }

    // Clear invite edges where this user is inviter (keep invitee rows' referred_by null via FK set null)
    await sb.from("invite_rewards").delete().eq("inviter_id", uid);
    await sb.from("invite_rewards").delete().eq("invitee_id", uid);
    await sb.from("invite_edges").delete().eq("inviter_id", uid);
    await sb.from("invite_edges").delete().eq("invitee_id", uid);
    await sb.from("invite_codes").delete().eq("user_id", uid);
    await sb.from("grants").delete().eq("user_id", uid);
    await sb.from("guidance_events").delete().eq("user_id", uid);
    await sb.from("idempotency_keys").delete().eq("user_id", uid);
    await sb.from("profiles").delete().eq("id", uid);

    // Best-effort Apple revoke using access token from Authorization bearer
    const token = authHeader?.replace(/^Bearer\s+/i, "") ?? "";
    if (token) await revokeAppleToken(token);

    const { error: delErr } = await sb.auth.admin.deleteUser(uid);
    if (delErr) return err("invalid_request", 500, { detail: delErr.message });

    return json({ ok: true });
  } catch (e) {
    return err("invalid_request", 500, { detail: String(e) });
  }
});
