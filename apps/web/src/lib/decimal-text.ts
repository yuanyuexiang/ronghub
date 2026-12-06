/** Drops trailing zeros past two decimals of a decimal string; never rounds a significant digit. */
export function trimDecimal(value: string | null | undefined) {
  if (value == null) return value;
  const match = /^(-?\d+)\.(\d+)$/.exec(value);
  if (!match) return value;
  const digits = match[2].replace(/0+$/, "");
  return `${match[1]}.${digits.length >= 2 ? digits : digits.padEnd(2, "0")}`;
}
