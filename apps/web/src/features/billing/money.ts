/** Rupees from paise, with paise shown only when there are some (an invoice line can be ₹14,500.50). */
export const inr = (paise: number): string => {
  const whole = paise % 100 === 0;
  return `${paise < 0 ? "-" : ""}₹${(Math.abs(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
};

export const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
