/** "1 × 000111 Door seal". A Technician doesn't always know the number. */
export const partText = (p: { quantity: number; partNumber: string; description: string }) => `${p.quantity} × ${[p.partNumber, p.description].filter(Boolean).join(" ")}`;
