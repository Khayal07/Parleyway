/** 94.5 -> "94.50", 13 -> "13". */
export const money = (amount: number): string =>
  Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
