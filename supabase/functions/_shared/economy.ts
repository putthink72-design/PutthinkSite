import { createClient, SupabaseClient } from "jsr:@supabase/supabase-js@2";

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-idempotency-key",
};

export type Json = Record<string, unknown>;

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

export function err(code: string, status: number, extra: Json = {}): Response {
  return json({ error: code, ...extra }, status);
}

export function serviceClient(): SupabaseClient {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
}

export function userClient(authHeader: string): SupabaseClient {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );
}

export async function requireUser(
  authHeader: string | null,
): Promise<{ uid: string; appleSub: string | null } | Response> {
  if (!authHeader) return err("unauthorized", 401);
  const uc = userClient(authHeader);
  const { data, error } = await uc.auth.getUser();
  if (error || !data.user) return err("unauthorized", 401);
  const identities = data.user.identities ?? [];
  const apple = identities.find((i) => i.provider === "apple");
  const appleSub =
    (apple?.identity_data as { sub?: string } | undefined)?.sub ??
    (data.user.user_metadata?.sub as string | undefined) ??
    null;
  return { uid: data.user.id, appleSub };
}

export async function configInt(
  sb: SupabaseClient,
  key: string,
  fallback: number,
): Promise<number> {
  const { data } = await sb.from("app_config").select("value").eq("key", key)
    .maybeSingle();
  const v = data?.value;
  if (typeof v === "number") return v;
  if (typeof v === "string" && v !== "null") {
    const n = Number(v);
    if (!Number.isNaN(n)) return n;
  }
  return fallback;
}

export async function configNullableInt(
  sb: SupabaseClient,
  key: string,
): Promise<number | null> {
  const { data } = await sb.from("app_config").select("value").eq("key", key)
    .maybeSingle();
  const v = data?.value;
  if (v === null || v === "null") return null;
  if (typeof v === "number") return v;
  return null;
}

/** Return unused runs of expired grants to the balance (all open grants when `all`). */
export async function returnExpiredGrants(
  sb: SupabaseClient,
  uid: string,
  all = false,
): Promise<void> {
  const { error } = await sb.rpc("app_settle_grants", { p_uid: uid, p_all: all });
  if (error) throw new Error(error.message);
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

export function normalizeInviteCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^2-9A-HJ-NP-Z]/g, "");
}

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export function randomInviteCode(len = 8): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length]!;
  }
  return out;
}
