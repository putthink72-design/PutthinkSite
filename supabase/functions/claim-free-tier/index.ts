import "jsr:@supabase/functions-js/edge-runtime.d.ts";
Deno.serve(() =>
  new Response(
    JSON.stringify({
      error: "gone",
      detail: "Use ensure-account, register-invite, acquire-grant",
    }),
    { status: 410, headers: { "Content-Type": "application/json" } },
  )
);
