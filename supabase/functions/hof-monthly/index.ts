import "jsr:@supabase/functions-js/edge-runtime.d.ts";
Deno.serve(() =>
  new Response(
    JSON.stringify({ error: "gone", detail: "Hall of Fame removed" }),
    { status: 410, headers: { "Content-Type": "application/json" } },
  )
);
