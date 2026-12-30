-- Evaluate auth helpers once per query, not once per row.
-- Access rules are unchanged: each policy still returns the same rows.
-- Advisor lint 0003_auth_rls_initplan.

alter policy profiles_select_own on public.profiles
  using ((select auth.uid()) = id);

alter policy invite_codes_select_own on public.invite_codes
  using ((select auth.uid()) = user_id);

alter policy invite_edges_select_own on public.invite_edges
  using ((select auth.uid()) = invitee_id or (select auth.uid()) = inviter_id);

alter policy invite_rewards_select_own on public.invite_rewards
  using ((select auth.uid()) = inviter_id or (select auth.uid()) = invitee_id);

alter policy grants_select_own on public.grants
  using ((select auth.uid()) = user_id);

alter policy guidance_events_select_own on public.guidance_events
  using ((select auth.uid()) = user_id);

alter policy data_room_req_select_own on public.data_room_requests
  using (lower(email) = lower(coalesce((select auth.jwt()) ->> 'email', '')));

alter policy traction_select_approved on public.traction_metrics
  using (
    exists (
      select 1
      from data_room_requests r
      where r.status = 'approved'
        and lower(r.email) = lower(coalesce((select auth.jwt()) ->> 'email', ''))
    )
  );
