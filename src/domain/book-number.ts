/** What a number in Zoho Books can be of. The app holds only the number (ADR 0009). */
export const BOOK_KINDS = ["Quote", "Invoice", "Purchase order"] as const;
export type BookKind = (typeof BOOK_KINDS)[number];
export const isBookKind = (v: unknown): v is BookKind => BOOK_KINDS.includes(v as BookKind);
