export const OWNER_EMAIL = 'jason.keungg@gmail.com';
export const OPERATOR_EMAILS = new Set([
  OWNER_EMAIL,
  'jason.keungg+test@gmail.com',
]);

export function isOwnerOrOperator(email) {
  return typeof email === 'string' && OPERATOR_EMAILS.has(email.trim().toLowerCase());
}
