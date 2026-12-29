const usd = { style: 'currency', currency: 'USD' };
export const dollars = new Intl.NumberFormat('en-US', usd);
export const money = new Intl.NumberFormat('en-US', {
  ...usd, maximumFractionDigits: 4, signDisplay: 'exceptZero',
});
export const rate = new Intl.NumberFormat('en-US', {
  style: 'percent', maximumFractionDigits: 4, signDisplay: 'exceptZero',
});

export function Change({ value, percent = false }) {
  if (!Number.isFinite(value)) return '—';
  const display = percent ? rate.format(value / 100) : money.format(value);
  const color = display.startsWith('+') ? 'text-(--gain)' : display.startsWith('-') ? 'text-(--loss)' : '';
  return <span className={color}>{display}</span>;
}

export const validTime = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;
