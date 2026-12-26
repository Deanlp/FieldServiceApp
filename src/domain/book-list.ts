import type { BookDocument, Link, NoLink } from "./book-link";
import { jobRef } from "./job-number";
import { excelFile, type Cell, type Column } from "./xlsx";

/** A document as the owner sees it on the list, with its Job or the reason that it has none. */
export type Listed = Pick<BookDocument, "id" | "kind" | "number" | "date" | "status" | "reference"> & { biginJobId: string | null } & (
    | { job: number; by: "bigin" | "number" }
    | { job: null; why: NoLink; detail: string }
  );

export const listed = ({ id, kind, number, date, status, reference, biginJobId }: BookDocument, link: Link): Listed => ({
  id, kind, number, date, status, reference, biginJobId: biginJobId ?? null,
  ...(link.job ? { job: link.job.number, by: link.by } : { job: null, why: link.why, detail: link.detail }),
});

export const WHY: Record<NoLink, string> = {
  differs: "The link and the number don't agree",
  several: "It names more than one job",
  not_here: "The job isn't here",
  says_nothing: "Nothing on it says which job",
  void: "It is void or cancelled",
};

const COLUMNS: Column[] = [
  { title: "What it is", width: 16 },
  { title: "Number", width: 16 },
  { title: "Date", width: 12 },
  { title: "Status in Zoho Books", width: 20 },
  { title: "Reference", width: 28 },
  { title: "Job", width: 12 },
  { title: "How it was found, or why not", width: 34 },
  { title: "More", width: 60 },
  { title: "Bigin job id", width: 24 },
];

/** The full list for Excel. The browser makes it, because a long one asks more than a server request may take. */
export const listFile = (docs: Listed[]) =>
  excelFile(
    "Zoho Books",
    COLUMNS,
    docs.map((d): Cell[] => [
      d.kind, d.number, d.date === null ? null : { day: d.date }, d.status, d.reference, d.job === null ? null : jobRef(d.job),
      d.job === null ? WHY[d.why] : d.by === "bigin" ? "By its link to Bigin" : "By the AR number on it", d.job === null ? d.detail : null, d.biginJobId,
    ]),
  );
