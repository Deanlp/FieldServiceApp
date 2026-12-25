import { useEffect, useState } from "react";
import { api } from "./api";
import { todayInCapeTown } from "./Schedule";

interface Count {
  label: string;
  jobs: number;
}
interface Stats {
  range: { from: string; to: string };
  model: string | null;
  totals: { jobs: number; cancelled: number };
  applianceTypes: Count[];
  brands: Count[];
  models: { brand: string; model: string; jobs: number }[];
  faultCategories: Count[];
  uncategorised: number;
  leadChannels: (Count & { cancelled: number })[];
  partners: { partnerId: string; label: string; jobs: number; cancelled: number }[];
  warrantyByMonth: { month: string; warranty: number; private: number }[];
}

const shiftMonths = (iso: string, months: number) => {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
};
const firstOfMonth = (iso: string) => `${iso.slice(0, 7)}-01`;

function presets(today: string) {
  return [
    { label: "Last 3 months", from: shiftMonths(today, -3), to: today },
    { label: "This month", from: firstOfMonth(today), to: today },
    { label: "Last 12 months", from: shiftMonths(today, -12), to: today },
  ];
}

function Table({ title, report, query, head, children, note }: { title: string; report: string; query: string; head: string[]; children: React.ReactNode; note?: string }) {
  return (
    <section className="card stack">
      <div className="row between">
        <h3>{title}</h3>
        <a className="csv" href={`/api/stats/csv/${report}?${query}`} download>⬇ CSV</a>
      </div>
      <table className="stats">
        <thead>
          <tr>{head.map((h, i) => <th key={h} className={i === 0 ? "" : "num"}>{h}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
      {note && <p className="muted small">{note}</p>}
    </section>
  );
}

function Bar({ value, max }: { value: number; max: number }) {
  return <span className="bar" style={{ width: `${max ? Math.max(4, (value / max) * 100) : 0}%` }} />;
}

function CountRows({ rows, empty = "No Jobs in this range." }: { rows: Count[]; empty?: string }) {
  if (rows.length === 0) return <tr><td colSpan={2} className="muted">{empty}</td></tr>;
  const max = Math.max(...rows.map((r) => r.jobs));
  return (
    <>
      {rows.map((r) => (
        <tr key={r.label}>
          <td><div>{r.label}</div><Bar value={r.jobs} max={max} /></td>
          <td className="num">{r.jobs}</td>
        </tr>
      ))}
    </>
  );
}

export function StatsView() {
  const today = todayInCapeTown();
  const [range, setRange] = useState({ from: shiftMonths(today, -3), to: today });
  const [model, setModel] = useState("");
  const [data, setData] = useState<Stats | null>(null);
  const [failed, setFailed] = useState(false);

  const query = new URLSearchParams({ from: range.from, to: range.to, ...(model ? { model } : {}) }).toString();
  useEffect(() => {
    setFailed(false);
    api<Stats>("GET", `/stats?${query}`).then(setData).catch(() => setFailed(true));
  }, [query]);

  return (
    <section className="stack">
      <div className="chips">
        {presets(today).map((p) => (
          <button key={p.label} className={p.from === range.from && p.to === range.to ? "" : "secondary"} onClick={() => setRange({ from: p.from, to: p.to })}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="row">
        <label>
          From
          <input type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} />
        </label>
        <label>
          To
          <input type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} />
        </label>
      </div>
      {failed && <p className="error">Couldn't load the numbers. Check your connection.</p>}
      {data && (
        <>
          <p className="muted">
            {data.totals.jobs} Jobs created in this range{data.totals.cancelled ? `, ${data.totals.cancelled} cancelled` : ""}. Cancelled Jobs are left out of the appliance, brand, model, fault and month tables.
          </p>
          <Table title="Appliance types" report="appliance-types" query={query} head={["Appliance type", "Jobs"]}>
            <CountRows rows={data.applianceTypes} />
          </Table>
          <Table title="Brands" report="brands" query={query} head={["Brand", "Jobs"]}>
            <CountRows rows={data.brands} />
          </Table>
          <Table title="Top models" report="models" query={query} head={["Model", "Jobs"]} note="Top 20 models. Click a model to see its faults below.">
            {data.models.length === 0 ? (
              <tr><td colSpan={2} className="muted">No models recorded in this range.</td></tr>
            ) : (
              data.models.map((m) => (
                <tr key={`${m.brand}|${m.model}`} >
                  <td><div><button className="link inline" onClick={() => setModel(m.model)}>{m.model}</button> <span className="muted">· {m.brand}</span></div></td>
                  <td className="num">{m.jobs}</td>
                </tr>
              ))
            )}
          </Table>
          <Table
            title={model ? `Faults on ${model}` : "Fault categories"}
            report="faults"
            query={query}
            head={["Fault category", "Jobs"]}
            note={data.uncategorised ? `${data.uncategorised} Jobs have no fault category yet.` : undefined}
          >
            <CountRows rows={data.faultCategories} />
          </Table>
          {model && <button className="secondary" onClick={() => setModel("")}>Show faults for all models</button>}
          <Table title="Where work comes from" report="lead-channels" query={query} head={["Lead channel", "Jobs", "Cancelled"]}
            note="Money isn't tracked in the app yet, so these are numbers of Jobs, not rand values.">
            {data.leadChannels.length === 0 ? (
              <tr><td colSpan={3} className="muted">No Jobs in this range.</td></tr>
            ) : (
              data.leadChannels.map((c) => (
                <tr key={c.label}><td>{c.label}</td><td className="num">{c.jobs}</td><td className="num">{c.cancelled}</td></tr>
              ))
            )}
          </Table>
          <Table title="Partners" report="partners" query={query} head={["Partner", "Jobs", "Cancelled"]}>
            {data.partners.length === 0 ? (
              <tr><td colSpan={3} className="muted">No Partner Jobs in this range.</td></tr>
            ) : (
              data.partners.map((p) => (
                <tr key={p.partnerId}><td>{p.label}</td><td className="num">{p.jobs}</td><td className="num">{p.cancelled}</td></tr>
              ))
            )}
          </Table>
          <Table title="Warranty and Private Jobs per month" report="warranty-by-month" query={query} head={["Month", "Warranty", "Private"]}>
            {data.warrantyByMonth.map((m) => (
              <tr key={m.month}><td>{m.month}</td><td className="num">{m.warranty}</td><td className="num">{m.private}</td></tr>
            ))}
          </Table>
        </>
      )}
    </section>
  );
}
