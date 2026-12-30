import "jsr:@supabase/functions-js/edge-runtime.d.ts";
Deno.serve(() =>
  new Response(
    JSON.stringify({
      error: "gone",
      detail: "Use invite-status",
    }),
    { status: 410, headers: { "Content-Type": "application/json" } },
  )
);
