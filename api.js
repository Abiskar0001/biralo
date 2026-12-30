// Talks to the database, and keeps what could not be sent yet.
const SERVER = "https://bftfvwlamnzzffvntalj.supabase.co";
// Public by design: the database only answers phones that were approved.
const KEY = "sb_publishable_de78oVhZqoEQZDkf3oJWAw_ikKOG-dw";
const HISTORY_DAYS = 60;

const store = {
  get: (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set: (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window: works until it closes */ } },
};
export const saved = store;

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
let token = store.get("token", null);
if (!token) {
  token = hex(crypto.getRandomValues(new Uint8Array(32)));
  store.set("token", token);
}
const tokenHash = crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)).then(hex);
export const pairingCode = tokenHash.then((hash) => hash.slice(0, 6).toUpperCase());

/** Thrown when the server answered "no". Without internet, fetch throws a TypeError instead. */
export class ServerError extends Error {}

async function call(method, path, body, prefer) {
  const response = await fetch(`${SERVER}/rest/v1/${path}`, {
    method,
    headers: { apikey: KEY, "x-device-token": token, "Content-Type": "application/json", ...(prefer && { Prefer: prefer }) },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new ServerError(safeMessage(text) ?? `The server said ${response.status}`);
  return text ? JSON.parse(text) : null;
}
const safeMessage = (text) => { try { return JSON.parse(text).message; } catch { return null; } };

export const isApproved = async (name) =>
  (await call("POST", "rpc/request_pairing", { device_name: name, token_hash_hex: await tokenHash })) === "approved";

const num = (value) => (value == null ? null : Number(value));
const toEvent = (r) => ({
  id: r.id, type: r.type, at: Date.parse(r.happened_at), food: r.food_code, bowl: r.bowl, grams: num(r.grams), by: r.fed_by,
  undoes: r.undoes, flavour: r.flavour_id, bowlId: r.bowl_id, perBowl: r.per_bowl, thrown: r.thrown,
});
// Moves of the dry bowl have their own table, so an app that does not know them never reads them.
const toMove = (r) => ({ id: r.id, type: r.type, at: Date.parse(r.happened_at), bowl: r.bowl, by: r.moved_by, undoes: r.undoes, inMoves: true });
const toMoveRow = (e) => Object.fromEntries(Object.entries({
  id: e.id, type: e.type, happened_at: new Date(e.at).toISOString(), bowl: e.bowl, moved_by: e.by, undoes: e.undoes,
}).filter(([, value]) => value != null));
const toRow = (e) => Object.fromEntries(Object.entries({
  id: e.id, type: e.type, happened_at: new Date(e.at).toISOString(), food_code: e.food, bowl: e.bowl, grams: e.grams, fed_by: e.by,
  undoes: e.undoes, flavour_id: e.flavour, bowl_id: e.bowlId, per_bowl: e.perBowl, thrown: e.thrown,
}).filter(([, value]) => value != null));

export async function load() {
  const since = encodeURIComponent(new Date(Date.now() - HISTORY_DAYS * 86_400_000).toISOString());
  const [cats, foods, flavours, bowls, plan, events, moves] = await Promise.all([
    call("GET", "cats?select=label&order=id"),
    call("GET", "foods?select=code,name,bowl,pouch_g,kcal_100g,active,photo_path&order=created_at,code"),
    call("GET", "flavours?select=id,food_code,name,active&order=created_at,name"),
    call("GET", "bowls?select=*&order=id"),
    call("GET", "plan?select=kcal"),
    call("GET", `events?select=*&happened_at=gte.${since}&order=happened_at.desc&limit=1000`),
    call("GET", `bowl_moves?select=*&happened_at=gte.${since}&order=happened_at.desc&limit=1000`),
  ]);
  return {
    cats: cats.map((c) => c.label),
    foods: foods.map((f) => ({ code: f.code, name: f.name, bowl: f.bowl, pouch: num(f.pouch_g) ?? 85, kcal: num(f.kcal_100g), active: f.active, photo: f.photo_path })),
    flavours: flavours.map((f) => ({ id: f.id, food: f.food_code, name: f.name, active: f.active })),
    bowls: bowls.map((b) => ({ id: b.id, bowl: b.bowl, weight: num(b.weight_g) })),
    target: num(plan[0]?.kcal), // calories a day for both cats, or null
    events: [...events.map(toEvent), ...moves.map(toMove)],
  };
}

export const saveBowl = (id, weight) => call("PATCH", `bowls?id=eq.${id}`, { weight_g: weight }, "return=minimal");
export const saveTarget = (kcal) => call("PATCH", "plan?id=eq.1", { kcal }, "return=minimal");
export async function addFlavour(food, name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
  const id = `${food}:${[slug, crypto.randomUUID().slice(0, 6)].filter(Boolean).join("_")}`;
  await call("POST", "flavours", { id, food_code: food, name }, "return=minimal");
  return { id, food, name, active: true };
}

/** The outbox: lines are kept here until the server has them. The id makes sending twice harmless. */
export const waiting = () => store.get("outbox", []);
export const queue = (events) => store.set("outbox", [...waiting(), ...events]);
export async function sendWaiting() {
  let problem = null;
  for (const event of waiting()) {
    try {
      await call("POST", event.inMoves ? "bowl_moves" : "events", event.inMoves ? toMoveRow(event) : toRow(event), "resolution=ignore-duplicates,return=minimal");
      store.set("outbox", waiting().filter((e) => e.id !== event.id));
    } catch (error) {
      if (!(error instanceof ServerError)) throw error; // no internet: the rest has to wait too
      problem = error;
    }
  }
  if (problem) throw problem;
}

const photos = new Map();
/** A photo needs our token in its request, so an <img> cannot load it by itself. */
export function photoUrl(path) {
  if (!photos.has(path)) {
    photos.set(path, fetch(`${SERVER}/storage/v1/object/food-photos/${path}`, { headers: { apikey: KEY, "x-device-token": token } })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("no photo"))))
      .then((blob) => URL.createObjectURL(blob))
      .catch(() => { photos.delete(path); return null; }));
  }
  return photos.get(path);
}
