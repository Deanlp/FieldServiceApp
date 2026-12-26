import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { arrange, PHOTO_KINDS, PHOTO_NAMES, photoName, slotsOf, type PhotoKind } from "../domain/photo";
import { api } from "./api";
import { ErrorText, explain, say } from "./ui";
import { useTryingAgain } from "./unsent";
import { addPhotos, PHOTO_SENT, sendAgain, throwAway, UNREADABLE, unsentPhotos, useUnsentPhotos, type PhotoFor, type UnsentPhoto } from "./unsent-photos";

/** A photo as the server gives it, the last one first. */
export interface Photo {
  id: string;
  kind: PhotoKind | null;
  by: string;
  at: number;
  /** Added by the person who looks, who can still take it away. */
  canRemove: boolean;
}

/** The photos of one job, and what this person can do with them. */
export interface Album {
  photos: Photo[];
  showsReleaseForm: boolean;
  to: PhotoFor;
  /** False for a job that is still worked on in Bigin. */
  canAdd: boolean;
  /** The office says what is on a photo. */
  office: boolean;
  onChanged: () => void;
}

const ERRORS: Record<string, string> = {
  [UNREADABLE]: "This picture can't be opened here. Take it again, or choose another one.",
  unsupported_image: "This isn't a picture that the app can show.",
  photo_too_large: "This photo is too big.",
  too_many_photos: "This job has as many photos as it can hold.",
  change_in_bigin: "This job is still worked on in Bigin. Add the photo there.",
  not_found: "This job isn't one of yours any more. Send the photo to the office.",
};
const when = (ms: number) => new Date(ms).toLocaleString("en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" });
const src = (id: string) => `/api/photos/${id}`;
const lower = (kind: PhotoKind) => PHOTO_NAMES[kind].toLowerCase();

/** On a phone or tablet, a button opens the camera. A computer ignores that, and opens its own files. */
const ON_PHONE = matchMedia("(pointer: coarse)").matches;

/** Those that the server doesn't have yet, or that this screen hasn't loaded yet. */
const onTheirWay = (all: UnsentPhoto[], { to, photos }: Album) => all.filter((u) => u.job === to.job && !photos.some((p) => p.id === u.id));

/** A button that opens the camera, or the pictures on this phone or computer. */
function AddPhoto({ album, kind, camera = false, className, onAdded, children }: { album: Album; kind: PhotoKind; camera?: boolean; className: string; onAdded?: () => void; children: ReactNode }) {
  return (
    <label className={className}>
      {children}
      <input
        type="file"
        accept="image/*"
        capture={camera ? "environment" : undefined}
        multiple={!(camera && ON_PHONE) && !slotsOf(true).includes(kind)}
        className="unseen"
        onChange={(e) => {
          addPhotos(Array.from(e.target.files ?? []), kind, album.to);
          e.target.value = "";
          onAdded?.();
        }}
      />
    </label>
  );
}

/** A photo that isn't on the server yet. */
function OnItsWay({ photo: p }: { photo: UnsentPhoto }) {
  return (
    <div className="slot full" role="status">
      {p.url && <img src={p.url} alt={photoName(p.kind)} />}
      <span>
        {PHOTO_NAMES[p.kind]}
        <br />
        <strong>{p.state === "sending" ? "Sending…" : p.state === "sent" ? "Sent" : "Not sent"}</strong>
      </span>
      {p.state === "waiting" && <button className="secondary" onClick={() => sendAgain(p.me)}>Try again</button>}
      {p.state === "refused" && <p className="error">{ERRORS[p.problem ?? ""] ?? "It couldn't be sent. Take it again, or tell the owner."}</p>}
      {(p.state === "waiting" || p.state === "refused") && <button className="link" onClick={() => throwAway(p.id)}>Throw it away</button>}
    </div>
  );
}

/** The photos that have to be found quickly: the rating plate, and the release form where the partner asks for it. */
export function PhotoSlots({ album }: { album: Album }) {
  const [open, setOpen] = useState<PhotoKind | null>(null);
  const unsent = onTheirWay(useUnsentPhotos(album.to.me), album);
  usePhotosSent(album);
  const { slots } = arrange(album.photos, album.showsReleaseForm);
  const shown = slots.find((s) => s.kind === open);
  return (
    <div className="slots">
      {slots.map(({ kind, photos }) => {
        const mine = unsent.filter((u) => u.kind === kind);
        if (mine.length > 0) return mine.map((u) => <OnItsWay key={u.id} photo={u} />);
        if (photos.length > 0)
          return (
            <button key={kind} className="slot full" onClick={() => setOpen(kind)}>
              <img src={src(photos[0]!.id)} alt="" />
              <span>{PHOTO_NAMES[kind]}</span>
            </button>
          );
        if (!album.canAdd) return <div key={kind} className="slot"><Camera /><span>{PHOTO_NAMES[kind]} photo<br />None yet</span></div>;
        return <AddPhoto key={kind} album={album} kind={kind} camera className="slot add"><Camera /><span>Add {lower(kind)} photo</span></AddPhoto>;
      })}
      {shown && shown.photos.length > 0 && <Viewer album={album} photos={shown.photos} slot={shown.kind} onClose={() => setOpen(null)} />}
    </div>
  );
}

const Camera = () => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="M3 8h4l2-3h6l2 3h4v11H3z" /><circle cx="12" cy="13" r="3.5" /></svg>;

/** Everything else: the fault, the appliance, and what nobody has labelled yet. */
export function OtherPhotos({ album }: { album: Album }) {
  const [open, setOpen] = useState<string | null>(null);
  const [kind, setKind] = useState<PhotoKind>("fault");
  const slots = slotsOf(album.showsReleaseForm);
  const unsent = onTheirWay(useUnsentPhotos(album.to.me), album).filter((u) => !slots.includes(u.kind));
  const { others } = arrange(album.photos, album.showsReleaseForm);
  const shown = album.photos.find((p) => p.id === open);
  return (
    <>
      {others.length + unsent.length === 0 && <p className="muted">No other photos yet.</p>}
      <div className="slots many">
        {unsent.map((u) => <OnItsWay key={u.id} photo={u} />)}
        {others.map((p) => (
          <button key={p.id} className="slot full" onClick={() => setOpen(p.id)}>
            <img src={src(p.id)} alt="" loading="lazy" />
            <span>{photoName(p.kind)}</span>
          </button>
        ))}
      </div>
      {album.canAdd && (
        <>
          <div className="row fit">
            {(["fault", "appliance"] as const).map((k) => <AddPhoto key={k} album={album} kind={k} camera className="button secondary">Add {lower(k)} photo</AddPhoto>)}
          </div>
          {ON_PHONE && (
            <details className="small-print">
              <summary>Add a photo that is already on this phone</summary>
              <div className="stack">
                <label>
                  What is on it?
                  <select value={kind} onChange={(e) => setKind(e.target.value as PhotoKind)}>
                    {PHOTO_KINDS.filter((k) => k !== "release" || album.showsReleaseForm).map((k) => <option key={k} value={k}>{PHOTO_NAMES[k]}</option>)}
                  </select>
                </label>
                <AddPhoto album={album} kind={kind} className="button secondary">Choose from this phone</AddPhoto>
              </div>
            </details>
          )}
          <p className="muted small">Photograph the appliance, not the home or the people in it.</p>
        </>
      )}
      {shown && <Viewer album={album} photos={[shown]} onClose={() => setOpen(null)} />}
    </>
  );
}

/** One photo, as large as the screen. For a slot, `photos` holds the earlier ones too. */
function Viewer({ album, photos, slot, onClose }: { album: Album; photos: Photo[]; slot?: PhotoKind; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState(photos[0]!.id);
  const [large, setLarge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = photos.find((x) => x.id === chosen) ?? photos[0]!;
  const earlier = photos.length > 1 && p !== photos[0];
  useEffect(() => {
    if (!box.current?.open) box.current?.showModal();
  }, []);

  /** Larger, with the place that was tapped in the middle. */
  function zoom(x: number, y: number) {
    const img = frame.current!.querySelector("img")!;
    const { left, top, width, height } = img.getBoundingClientRect();
    flushSync(() => setLarge(!large));
    const { clientWidth, clientHeight } = frame.current!;
    frame.current!.scrollTo(((x - left) / width) * img.width - clientWidth / 2, ((y - top) / height) * img.height - clientHeight / 2);
  }

  async function save(method: "PATCH" | "DELETE", body?: object) {
    setError(null);
    try {
      await api(method, `${album.to.path}/${p.id}`, body);
      say(body ? "Saved" : "The photo is removed");
      if (!body) throwAway(p.id); // when it was sent a moment ago
      onClose();
      album.onChanged();
    } catch (err) {
      setError(explain(err, body ? "Couldn't save that." : "Couldn't remove the photo.", { photo_not_editable: "The report of this visit is in, so the photo stays." }));
    }
  }
  return (
    <dialog ref={box} className="viewer" aria-label={photoName(p.kind)} onClose={onClose}>
      <div className="stack">
        <div className="head">
          <h2>{photoName(p.kind)}{earlier && ", an earlier one"}</h2>
          <button className="secondary" onClick={onClose}>Close</button>
        </div>
        <div ref={frame} className={`picture${large ? " large" : ""}`}>
          <button aria-label={large ? "Make it fit" : "Make it larger"} onClick={(e) => zoom(e.clientX, e.clientY)}>
            <img src={src(p.id)} alt={photoName(p.kind)} />
          </button>
        </div>
        <p className="muted small">Added by {p.by}, {when(p.at)}. Tap the photo to make it {large ? "fit" : "larger"}.</p>
        {photos.length > 1 && (
          <div>
            <h3>{photos.length} photos of this, the last one first</h3>
            <div className="thumbs">
              {photos.map((x, i) => (
                <button key={x.id} className="thumb" aria-pressed={x === p} aria-label={i === 0 ? "The last one" : `The one of ${when(x.at)}`} onClick={() => { setChosen(x.id); setLarge(false); }}>
                  <img src={src(x.id)} alt="" loading="lazy" />
                </button>
              ))}
            </div>
          </div>
        )}
        {album.office && album.canAdd && (
          <label>
            What is on it?
            <select value={p.kind ?? ""} onChange={(e) => save("PATCH", { kind: e.target.value })}>
              {p.kind === null && <option value="">Not labelled yet</option>}
              {PHOTO_KINDS.map((k) => <option key={k} value={k}>{PHOTO_NAMES[k]}</option>)}
            </select>
          </label>
        )}
        <ErrorText>{error}</ErrorText>
        {album.canAdd && (
          <div className="row fit">
            {slot && <AddPhoto album={album} kind={slot} camera className="button secondary" onAdded={onClose}>Add a newer one</AddPhoto>}
            {p.canRemove && <button className="secondary danger" onClick={() => { if (confirm("Remove this photo? It can't be brought back.")) void save("DELETE"); }}>Remove this photo</button>}
          </div>
        )}
      </div>
    </dialog>
  );
}

/** Loads the job's photos again when one has arrived. */
function usePhotosSent({ to, onChanged }: Album) {
  const reload = useRef(onChanged);
  reload.current = onChanged;
  useEffect(() => {
    const arrived = (e: Event) => { if ((e as CustomEvent<string>).detail === to.job) reload.current(); };
    window.addEventListener(PHOTO_SENT, arrived);
    return () => window.removeEventListener(PHOTO_SENT, arrived);
  }, [to.job]);
}

/** At the top of every screen while a photo isn't sent. It tries again by itself, and warns before the app is closed. */
export function UnsentPhotos({ me }: { me: string }) {
  const all = useUnsentPhotos(me).filter((p) => p.state !== "sent");
  // Also while it is tried again, so that this doesn't come and go.
  const stuck = all.filter((p) => p.failed && p.state !== "refused").length;
  useTryingAgain(stuck > 0, () => sendAgain(me));
  const any = all.length > 0;
  useEffect(() => {
    if (!any) return;
    const ask = (e: BeforeUnloadEvent) => { if (unsentPhotos(me).length > 0) e.preventDefault(); };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [any, me]);
  if (stuck === 0) return null;
  return (
    <div className="note" role="status">
      <p><strong>{stuck === 1 ? "A photo isn't sent yet." : `${stuck} photos aren't sent yet.`}</strong> Keep the app open: a photo isn't kept once you close it.</p>
      <button onClick={() => sendAgain(me)}>Try again</button>
    </div>
  );
}
