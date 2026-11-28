// D1 security containment: the public demo never accepts writes. The one notice shown wherever a write is refused
// (the server's 403 body and the Data Import page).

export const MUTATIONS_DISABLED_MESSAGE =
  'The public demo uses synthetic sample data only. Do not upload or process real or anonymized operational/customer data.';
