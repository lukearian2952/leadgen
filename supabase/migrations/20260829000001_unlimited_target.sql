-- `target_count = 0` means "no target": discovery runs until the location's
-- city list is exhausted or the campaign's residential budget is spent.
--
-- Previously the floor was 1, so "every med spa in California" had to be
-- expressed as a guess — and a guess that is too low silently truncates the
-- market while a guess that is too high reports a real result as a shortfall.
-- The bound that matters for an unlimited run is the residential budget, which
-- `maps:discover` now reads from `add_residential_bytes` and honours between
-- batches.

alter table public.campaigns
  drop constraint if exists campaigns_target_count_check;

alter table public.campaigns
  add constraint campaigns_target_count_check
  check (target_count between 0 and 10000);

comment on column public.campaigns.target_count is
  'Businesses to discover. 0 = unlimited: run every city in the expansion '
  'until the residential budget is spent.';
