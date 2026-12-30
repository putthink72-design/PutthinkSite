import "jsr:@supabase/functions-js/edge-runtime.d.ts";
Deno.serve(() =>
  new Response(
    JSON.stringify({
      error: "gone",
      detail: "Use report-guidance-ready",
    }),
    { status: 410, headers: { "Content-Type": "application/json" } },
  )
);
