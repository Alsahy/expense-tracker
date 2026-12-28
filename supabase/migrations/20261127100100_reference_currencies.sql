-- =============================================================================
-- 02 | Reference data: currencies (requirement 8)
-- minor_unit_digits: EGP/USD/SAR/EUR/AED/GBP = 2, KWD = 3, JPY = 0.
-- JPY ships inactive: it exists so 0-decimal currencies are testable and can be
-- switched on by an administrator (users cannot edit this table).
-- =============================================================================
insert into public.currencies (code, name_ar, symbol, minor_unit_digits, is_active) values
  ('EGP', 'جنيه مصري',      'ج.م',  2, true),
  ('USD', 'دولار أمريكي',    '$',     2, true),
  ('SAR', 'ريال سعودي',     'ر.س',  2, true),
  ('EUR', 'يورو',           '€',     2, true),
  ('AED', 'درهم إماراتي',   'د.إ',  2, true),
  ('KWD', 'دينار كويتي',    'د.ك',  3, true),
  ('GBP', 'جنيه إسترليني',  '£',     2, true),
  ('JPY', 'ين ياباني',      '¥',     0, false)
on conflict (code) do nothing;
