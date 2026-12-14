import { useEffect, useState } from "react";
import { api } from "./api";

/** An item from the Zoho Books item list. `rate` only comes back for the Office. */
export interface Item {
  itemId: string;
  partNumber: string;
  description: string;
  unit: string | null;
  rate?: number;
}

export const rands = (n: number) => `R${n.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Type a part number or description; tap a match to pick it. */
export function ItemSearch({ onPick, placeholder = "Search the parts list" }: { onPick: (item: Item) => void; placeholder?: string }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setItems([]);
      setSearched(false);
      return;
    }
    let current = true;
    const t = setTimeout(() => {
      api<Item[]>("GET", `/items?q=${encodeURIComponent(term)}`)
        .then((r) => current && (setItems(r), setSearched(true)))
        .catch(() => current && setItems([]));
    }, 250);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [q]);

  return (
    <div className="stack item-search">
      <input type="search" aria-label="Search the parts list" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
      {items.length > 0 && (
        <ul className="list">
          {items.slice(0, 8).map((i) => (
            <li key={i.itemId}>
              <button
                type="button"
                className="link"
                onClick={() => {
                  onPick(i);
                  setQ("");
                }}
              >
                <strong>{i.partNumber}</strong> {i.description !== i.partNumber && i.description}
                {i.rate !== undefined && <span className="muted"> · {rands(i.rate)}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {searched && items.length === 0 && <p className="muted small">Not on the parts list. Use "+ Type a part" below.</p>}
    </div>
  );
}
