// The page: screens and taps. The rules are in domain.js, the database is in api.js.
import * as api from "./api.js";
import * as d from "./domain.js";
import { WET, DRY, AWAY, BACK } from "./domain.js";

const EMPTY = { cats: [], foods: [], flavours: [], bowls: [], target: null, events: [] };
const state = {
  name: api.saved.get("name", ""),
  approved: api.saved.get("approved", false),
  data: api.saved.get("data", EMPTY), // from last time, so the page opens at once
  tab: "home",
  dryCounts: true, // which ranking the log shows
  back: 0, // the day that the log shows, counted back from today
  problem: null,
};
const SAME_MEAL_MS = 30 * 60_000;

// --- Small helpers ---------------------------------------------------------------------------

/** Makes an element. Text always goes in as text, so nothing from the database can run as code. */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(3).filter((c) => c != null && c !== false));
  return node;
}
const ICONS = {
  home: "M4 11 12 4l8 7v9h-5v-6H9v6H4Z", log: "M5 6h14M5 12h14M5 18h9", back: "M15 5l-7 7 7 7",
  settings: "M4 7h8M18 7h2M4 17h2M12 17h8M12 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M6 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
};
function svg(tag, attributes) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}
function icon(name) {
  const node = svg("svg", { viewBox: "0 0 24 24", class: "icon", width: 24, height: 24, "aria-hidden": "true" });
  node.append(svg("path", { d: ICONS[name] }));
  return node;
}
const pill = (text, on, onclick) => h("button", { class: "pill", type: "button", "aria-pressed": String(Boolean(on)), onclick }, text);
const plain = (n) => String(Math.round(n * 10) / 10);
const clock = (at) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const parse = (text) => { const t = text.trim().replace(",", "."); return /^\d+(\.\d*)?$/.test(t) && Number(t) <= 3000 ? Number(t) : null; };
function ago(at) {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 2880 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min ago` : `${Math.floor(minutes / 1440)} days ago`;
}
function dayName(day) {
  const today = d.dayOf(Date.now());
  if (day === today) return "Today";
  if (day === d.addDays(today, -1)) return "Yesterday";
  return new Date(day).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}
const foodOf = (code) => state.data.foods.find((f) => f.code === code);
const flavourName = (id) => state.data.flavours.find((f) => f.id === id)?.name;

/** What the server knows, and what is still waiting here. */
function events() {
  const known = new Set(state.data.events.map((e) => e.id));
  return [...state.data.events, ...api.waiting().filter((e) => !known.has(e.id))];
}

function packPicture(food) {
  const image = h("img", { class: "pack drawn", src: `art/pack_${food.bowl}.webp`, alt: "" });
  if (food.photo) api.photoUrl(food.photo).then((url) => { if (url) { image.src = url; image.classList.remove("drawn"); } });
  return image;
}

// --- Saving and loading ----------------------------------------------------------------------

async function sync() {
  try {
    state.approved = await api.isApproved(state.name);
    if (state.approved) {
      let problem = null;
      await api.sendWaiting().catch((error) => { if (error instanceof api.ServerError) problem = error.message; else throw error; });
      state.data = await api.load();
      api.saved.set("data", state.data);
      state.problem = problem;
    }
    api.saved.set("approved", state.approved);
  } catch (error) {
    const count = api.waiting().length;
    state.problem = error instanceof api.ServerError ? error.message : count ? `No internet, ${count} saved here` : "No internet";
  }
  render();
}

function log(...lines) {
  api.queue(lines.map((line) => ({ id: crypto.randomUUID(), ...line })));
  closePanel();
  sync();
}
const undoing = (event) => ({ type: "undo", at: Date.now(), undoes: event.id, inMoves: event.inMoves });
/** A line is never changed: it is undone, and a corrected copy is added. */
const change = (old, changes) => log(undoing(old), { ...old, ...changes, id: crypto.randomUUID() });

// --- Screens ---------------------------------------------------------------------------------

const view = document.getElementById("view");
const tabs = document.getElementById("tabs");

function render() {
  if (!state.name || !state.approved) {
    tabs.replaceChildren();
    if (!view.querySelector("form")) view.replaceChildren(state.name ? waitingScreen() : nameScreen());
    return;
  }
  // Somebody may be typing in the settings.
  if (view.contains(document.activeElement) && document.activeElement.matches("input")) return;
  const focused = document.activeElement?.id; // everything is drawn anew, so the keyboard would lose its place
  view.replaceChildren({ home: homeScreen, log: logScreen, settings: settingsScreen }[state.tab]());
  if (focused) document.getElementById(focused)?.focus();
  tabs.replaceChildren(...[["home", "Home"], ["log", "Log"], ["settings", "Settings"]].map(([id, label]) =>
    h("button", { "aria-current": state.tab === id && "page", onclick: () => { state.tab = id; state.back = 0; scrollTo(0, 0); render(); } }, icon(id), label)));
}

function nameScreen() {
  const input = h("input", { required: true, maxlength: 30, autocomplete: "given-name", placeholder: "Your name" });
  return h("form", {
    class: "page",
    onsubmit: (event) => {
      event.preventDefault();
      state.name = input.value.trim();
      if (!state.name) return;
      api.saved.set("name", state.name);
      view.replaceChildren(waitingScreen());
      sync();
    },
  }, h("h2", {}, "Biralo"), h("p", {}, "The food log of two black cats. Who are you? Your name goes with the meals you log."),
  h("label", {}, "Name", input), h("p", {}, "\u00a0"), h("button", { class: "big" }, "Continue"));
}

function waitingScreen() {
  const code = h("div", { class: "code" }, "······");
  api.pairingCode.then((text) => { code.textContent = text; });
  return h("div", { class: "page" }, h("h2", {}, "Almost there"),
    h("p", {}, "This device has to be approved once. Send this code to the person who set up Biralo:"), code,
    h("p", { class: "soft" }, state.problem ?? "Waiting for approval. This page checks by itself."), h("p", {}, "\u00a0"),
    h("button", { class: "big", onclick: sync }, "Check now"));
}

function homeScreen() {
  const now = Date.now();
  const all = events();
  const { foods, target, cats } = state.data;
  const report = d.dayReport(all, foods, d.dayOf(now));
  const mood = d.moodOf(all, report, now);
  const last = d.valid(all).filter((e) => e.type === "served").at(-1);
  const full = Math.max(target ?? 0, report.kcal, 1);
  // The striped part of the bar never pushes the eaten part aside: it only fills the room that is left.
  // Food that is put away is out of the cats' reach, so it is not part of what they can still eat.
  const reachKcal = (bowl) => (report[bowl].isAway ? 0 : report[bowl].inBowlKcal);
  const inBowls = reachKcal(WET) + reachKcal(DRY);
  const fits = inBowls > 0 ? Math.min(1, (full - report.kcal) / inBowls) : 0;
  const hour = new Date(now).getHours();
  const sky = hour >= 6 && hour < 11 ? "morning" : hour >= 11 && hour < 17 ? "day" : hour >= 17 && hour < 22 ? "evening" : "night";

  const title = !last ? "Hello!" : mood === "hungry" ? "Time to eat" : "All fed";
  const text = !last ? "Tap a food to log the first meal"
    : mood === "hungry" ? `Last meal ${clock(last.at)}, ${ago(last.at)}` : `${clock(last.at)}${last.by ? ` by ${last.by}` : ""}, ${ago(last.at)}`;
  const bowlText = (bowl) => {
    const b = report[bowl];
    const status = b.inBowl <= 0 ? "Empty" : b.isAway ? "Put away" : b.checkedAt === null ? "Tap to check" : d.dayOf(b.checkedAt) === d.dayOf(now) ? `Checked ${clock(b.checkedAt)}` : "Checked earlier";
    return h("button", { onclick: () => leftPanel({ bowl }) }, h("b", {}, `${plain(b.inBowl)} g`), ` ${bowl}`, h("small", {}, status));
  };

  return h("div", { class: "home" },
    h("section", { class: `scene ${sky}` },
      h("div", { class: "headline" }, h("h1", {}, title), h("div", {}, text), state.problem && h("div", { class: "notice" }, state.problem)),
      h("div", { class: "stage" }, h("div", { class: "sun" }), cat("lita", cats[0], mood), cat("kalaute", cats[1], mood),
        bowlPicture(WET, report.wet.inBowl), bowlPicture(DRY, report.dry.isAway ? 0 : report.dry.inBowl))),
    h("section", { class: "sheet" },
      h("div", { class: "pair" }, bowlText(WET), bowlText(DRY)),
      report.dry.inBowl > 0 && h("div", { class: "pills move" }, pill(report.dry.isAway ? "Put dry food out" : "Put dry food away", false, () => (report.dry.isAway ? putOutPanel() : movePanel({ type: AWAY })))),
      h("div", { class: "split" }, h("span", {}, "Eaten today"), h("span", {}, h("b", {}, Math.round(report.kcal)), target ? ` of ${Math.round(target)} kcal` : " kcal")),
      h("div", { class: "bar" }, part("wet", report.wet.eatenKcal / full), part("dry", report.dry.eatenKcal / full),
        part("wet", (reachKcal(WET) * fits) / full, true), part("dry", (reachKcal(DRY) * fits) / full, true)),
      inBowls > 0 && h("small", {}, `${Math.round(inBowls)} kcal still in the bowls`),
      h("small", {}, `Eaten: ${eatenText(WET, report)}, ${eatenText(DRY, report)}`),
      h("small", {}, `Put down today: ${plain(report.wet.served)} g wet, ${plain(report.dry.served)} g dry`),
      !target && h("small", {}, "No calorie target yet. Set one in Settings."),
      yesterdayRow({ all, foods, today: report, target, day: d.addDays(d.dayOf(now), -1) }),
      h("h3", {}, "Feed them"),
      h("div", { class: "foods" }, foods.filter((f) => f.active).sort((a, b) => (a.bowl === b.bowl ? 0 : a.bowl === WET ? -1 : 1))
        .map((food) => h("button", { onclick: () => servePanel({ food }) }, packPicture(food), food.name)))));
}
/** Grams eaten today. They have no target of their own, because every food has other calories. Dry food often stays out overnight, so what was put down today says little about it. */
function eatenText(bowl, report) {
  const { eaten, unchecked } = report[bowl];
  if (eaten <= 0 && unchecked > 0) return `${bowl} not checked yet`;
  return `${Math.round(eaten)} g ${bowl}`;
}
/** How well they ate yesterday. Tapping it opens that day in the log. */
function yesterdayRow({ all, foods, today, target, day }) {
  const { report, guess, kcal } = d.weekUntil(day, all, foods, d.checkHistory(all, foods)).at(-1);
  const full = Math.max(target ?? 0, kcal, 1);
  const text = kcal <= 0 ? (report.wet.served + report.dry.served > 0 ? "Not checked yet" : "Nothing logged")
    : [h("b", {}, `${guess > 0 ? "~" : ""}${Math.round(kcal)}`), target ? ` of ${Math.round(target)} kcal` : " kcal", d.isWetOpen(report, today) && " so far"];
  return h("button", { class: "yesterday", onclick: () => { state.tab = "log"; state.back = 1; scrollTo(0, 0); render(); } },
    h("div", { class: "split" }, h("span", {}, "Yesterday"), h("span", {}, text)),
    h("div", { class: "bar" }, part("wet", (report.wet.eatenKcal + guess) / full), part("dry", report.dry.eatenKcal / full)));
}
const part = (kind, share, inBowl = false) => h("i", { class: inBowl && "in-bowl", style: `width:${share * 100}%;--color:var(--${kind})` });

function cat(art, name, mood) {
  const layer = (file, kind) => h("img", { src: `art/${art}_${file}.webp`, class: kind, alt: "" });
  return h("button", { class: `cat ${art} ${mood}`, "aria-label": `Pet ${name ?? "the cat"}` },
    layer("tail", "tail"), layer("body"), layer("head"), layer(mood === "hungry" ? "eyes_up" : "eyes_open", "open"), layer("eyes_closed", "closed"));
}

const LOOKS = {
  wet: { pieces: 70, full: 130, colors: ["#C65D62", "#D9777A", "#B24A52"] },
  dry: { pieces: 150, full: 80, colors: ["#A06A3C", "#8A562D", "#B57C4A"] },
};
/** A bowl with a heap of food, laid out like the seeds of a sunflower. The same as CatScene.kt. */
function bowlPicture(bowl, grams) {
  const look = LOOKS[bowl];
  const count = Math.max(grams > 0 ? 1 : 0, Math.round(look.pieces * Math.min(1, grams / look.full)));
  const height = 11 * 0.75 * Math.min(1, (count * 1.3) / look.pieces);
  const pieces = Array.from({ length: count }, (_, i) => {
    const angle = i * 2.399963;
    const far = Math.sqrt((i + 0.5) / look.pieces);
    return { x: 80 + Math.cos(angle) * far * 56, y: 33 + Math.sin(angle) * far * 11 - (1 - far * far) * height, turn: ((angle * 180) / Math.PI) % 50 - 25, color: look.colors[i % 3] };
  }).sort((a, b) => a.y - b.y);
  const drawing = svg("svg", { viewBox: "0 0 160 92", "aria-hidden": "true" });
  for (const p of pieces) {
    drawing.append(bowl === WET
      ? svg("rect", { x: -6.5, y: -4.4, width: 13, height: 8.8, rx: 3, fill: p.color, transform: `translate(${p.x} ${p.y}) rotate(${p.turn})` })
      : svg("ellipse", { cx: p.x, cy: p.y, rx: 4, ry: 3.1, fill: p.color }));
  }
  return h("button", { class: `bowl ${bowl}`, "aria-label": `Log what is left of the ${bowl} food`, onclick: () => leftPanel({ bowl }) },
    h("img", { src: `art/bowl_${bowl}.webp`, alt: "" }), drawing);
}

const shortDay = (day, options) => new Date(day).toLocaleDateString("en-GB", options);
const GUESS = "color-mix(in srgb, var(--wet) 35%, transparent)";

/** `state.back` is the chosen day, counted back from today. It also decides which week the chart shows. */
function logScreen() {
  const all = events();
  const { foods, flavours, target } = state.data;
  const today = d.dayOf(Date.now());
  const day = d.addDays(today, -state.back);
  const page = Math.floor(state.back / 7);
  const history = d.checkHistory(all, foods);
  const meals = d.mealReports(all, foods);
  const week = d.weekUntil(d.addDays(today, -7 * page), all, foods, history);
  const first = d.valid(all)[0];
  const go = (back) => { state.back = Math.max(0, back); render(); };

  return h("div", { class: "page wide" }, h("h2", {}, "Log"),
    h("div", { class: "columns" },
      h("div", {}, weekCard({ week, page, day, today, target, hasOlder: first && first.at < week[0].day, go }), outCard({ week, page, day, spans: d.dryOutSpans(all, foods, Date.now()), go })),
      h("div", { class: "main" }, dayCard({ all, day, today, report: week.find((w) => w.day === day), missed: history.missed.get(day), target })),
      h("div", {}, rankingCard(d.flavourRanking(meals, flavours), d.dryCost(meals)), mealsCard(meals, d.addDays(day, 1)))));
}

function weekCard({ week, page, day, today, target, hasOlder, go }) {
  const top = Math.max(target ?? 0, 1, ...week.map((w) => w.kcal)) * 1.06;
  const average = d.averageKcal(week, today);
  const date = { day: "numeric", month: "short" };
  const legend = (color, text) => h("span", {}, h("i", { style: `background:${color}` }), text);
  const number = (w) => (w.kcal <= 0 ? "–" : `${w.guess > 0 ? "~" : ""}${Math.round(w.kcal)}`);

  return h("div", { class: "card" },
    h("div", { class: "weekhead" },
      h("button", { class: "back", id: "older", "aria-label": "Week before", disabled: !hasOlder, onclick: () => go(state.back + 7) }, icon("back")),
      h("div", {}, h("b", {}, page ? `${shortDay(week[0].day, date)} to ${shortDay(week[6].day, date)}` : "Last 7 days"),
        h("small", {}, average === null ? "No results yet" : `About ${Math.round(average)} kcal a day`)),
      h("button", { class: "back next", id: "newer", "aria-label": "Week after", disabled: page === 0, onclick: () => go(state.back - 7) }, icon("back"))),
    h("div", { class: "week" }, week.map((w, i) =>
      h("button", { id: `day${i}`, "aria-pressed": String(w.day === day), "aria-label": `${dayName(w.day)}, ${w.kcal > 0 ? `${Math.round(w.kcal)} kcal` : "no result"}`, onclick: () => go(page * 7 + 6 - i) },
        h("div", { class: "plot" },
          h("div", { style: `height:${(w.kcal / top) * 100}%` }, w.kcal > 0 && [[GUESS, w.guess], ["var(--dry)", w.report.dry.eatenKcal], ["var(--wet)", w.report.wet.eatenKcal]].map(([color, kcal]) => kcal > 0 && h("i", { style: `flex:${kcal};background:${color}` }))),
          target > 0 && h("s", { style: `bottom:${(target / top) * 100}%` })),
        shortDay(w.day, { weekday: "short" }), h("small", {}, number(w))))),
    h("div", { class: "legend" }, legend("var(--wet)", "Wet"), legend("var(--dry)", "Dry"),
      week.some((w) => w.guess > 0) && legend(GUESS, "Not checked, a guess"),
      target > 0 && h("span", {}, h("s", {}), `Target, ${Math.round(target)} kcal`)));
}

/** One row for each day, from midnight to midnight, with a bar for the time the dry food was out. */
function outCard({ week, page, day, spans, go }) {
  const hours = (parts) => { const n = parts.reduce((t, [from, to]) => t + to - from, 0) / 3_600_000; return n === 0 ? "–" : n < 1 ? "<1 h" : `${Math.round(n)} h`; };
  return h("div", { class: "card" }, h("b", {}, "When the dry food was out"),
    h("div", { class: "outs" }, week.map((w, i) => {
      const parts = d.spansOn(w.day, spans);
      const length = d.addDays(w.day, 1) - w.day; // 23 or 25 hours when the clocks change
      const times = parts.map(([from, to]) => `${clock(from)} to ${to === w.day + length ? "24:00" : clock(to)}`).join(", ");
      return h("button", { id: `out${i}`, "aria-pressed": String(w.day === day), "aria-label": `${dayName(w.day)}, dry food out: ${times || "no"}`, onclick: () => go(page * 7 + 6 - i) },
        h("span", {}, shortDay(w.day, { weekday: "short" })),
        h("div", { class: "track" }, parts.map(([from, to]) => h("i", { style: `left:${((from - w.day) / length) * 100}%;width:${((to - from) / length) * 100}%` }))),
        h("small", {}, hours(parts)));
    }), h("div", { class: "hours", "aria-hidden": "true" }, ["00", "06", "12", "18", "24"].map((text) => h("small", {}, text)))));
}

function dayCard({ all, day, today, report: { report, kcal, guess }, missed, target }) {
  const results = d.checkResults(all, state.data.foods);
  const lines = d.valid(all).filter((e) => d.dayOf(e.at) === day);
  const waiting = new Set(api.waiting().map((e) => e.id));
  const wetChecked = [...results.values()].some((r) => r.countsFor === day);

  const summary = (bowl, checked) => {
    const { served, eaten } = report[bowl];
    const eatenText = checked ? `${Math.round(eaten)} g eaten` : served > 0 ? (day === today ? "not checked yet" : "never checked") : null;
    return h("div", { class: "fact" }, h("i", { style: `background:var(--${bowl})` }), h("b", {}, bowl === WET ? "Wet" : "Dry"),
      h("span", {}, [served > 0 && `${plain(served)} g fed`, eatenText].filter(Boolean).join(", ") || "Nothing"));
  };

  return h("div", { class: "card" },
    h("div", { class: "split", style: "margin:0;align-items:baseline" }, h("b", { class: "dayname" }, dayName(day)),
      kcal > 0 && h("span", {}, h("b", { class: "dayname" }, `${guess > 0 ? "~" : ""}${Math.round(kcal)}`), " kcal")),
    kcal > 0 && target > 0 && h("small", {}, `${Math.round((kcal / target) * 100)}% of the target`),
    lines.length > 0 && [summary(WET, wetChecked), summary(DRY, report.dry.eaten > 0)],
    h("div", { class: "timeline" },
      lines.map((e, i) => eventLine(e, { day, result: results.get(e.id), isWaiting: waiting.has(e.id), sameTime: i > 0 && clock(lines[i - 1].at) === clock(e.at) })),
      missed && line({ kind: "check wet", title: `${plain(missed.grams)} g wet food never checked`, text: "Remember what was left?", action: "Add", onclick: () => leftPanel({ bowl: WET, at: d.suggestedTime(missed) }) })),
    !lines.length && h("p", { class: "soft" }, day === today ? "Nothing logged today. Tap a food on Home when you feed the cats." : "Nothing was logged on this day."));
}

const MEALS_SHOWN = 6;
const SIGNS = {
  liked: "Ate it up, although dry food was out.",
  only_choice: "Ate it up, but had nothing else to choose.",
  chose_dry: "Left some, but ate as much dry food as usual.",
  small_appetite: "Left some and ate little dry food too: a small appetite. Counts half.",
  refused: "Left some, although there was nothing else.",
  unknown: "Left some. The dry food can't tell why.",
};
const percent = (share) => `${Math.round(share * 100)}%`;
const hoursText = (ms) => `${Math.max(1, Math.round(ms / 3_600_000))} h`;

/** The wet meals up to the end of the chosen day, the newest first, each with the dry food they ate in the same hours. */
function mealsCard(meals, end) {
  const shown = meals.filter((m) => m.from < end).slice(-MEALS_SHOWN).reverse();
  const usual = meals[0]?.usualDry;
  const effect = d.dryEffect(meals);
  const side = ({ share, meals: count }) => `${percent(share)} of the wet food eaten (${count} meals)`;
  return h("div", { class: "card" }, h("b", {}, "Meals and appetite"),
    !shown.length && h("small", {}, "Check what is left of the wet food. Each meal then shows here, with the dry food they ate next to it."),
    usual != null && h("small", {}, `Usually about ${Math.round(usual)} g dry food with a meal.`),
    effect && h("small", {}, `Dry food out at least half of the meal: ${side(effect.long)}. Less than that: ${side(effect.short)}.`),
    shown.map((m) => {
      const names = [...new Set(m.servings.map((e) => flavourName(e.flavour) ?? foodOf(e.food)?.name ?? "Food"))].join(" and ");
      const dry = !m.hadChoice ? "No dry food out" : m.dryEaten === null ? `Dry food out ${hoursText(m.outMs)}, not weighed` : `About ${Math.round(m.dryEaten)} g dry in ${hoursText(m.outMs)} out`;
      return h("div", { style: "margin-top:12px" },
        h("div", { class: "split", style: "margin:0" }, h("b", {}, names), h("span", {}, `${percent(m.share)} eaten`)),
        h("div", { class: "bar", style: "height:8px" }, part("wet", m.share)),
        h("small", {}, `${shortDay(m.from, { weekday: "short" })} ${clock(m.from)}. ${dry}. ${SIGNS[m.sign]}`));
    }));
}

/** Which flavours they like best, with the dry food they ate counted in or left out. */
function rankingCard(ranking, dryCost) {
  const key = state.dryCounts ? "fair" : "wet";
  const byWet = [...ranking].sort((a, b) => b.wet - a.wet);
  const show = (dryCounts) => () => { state.dryCounts = dryCounts; render(); };
  const moved = (row, place) => {
    const steps = byWet.indexOf(row) - place;
    return state.dryCounts && steps !== 0 && `${steps > 0 ? "up" : "down"} ${Math.abs(steps)} because of the dry food`;
  };
  return h("div", { class: "card" }, h("b", {}, "What they like best"),
    !ranking.length ? h("small", {}, "Pick a flavour when you feed them and check what is left. The ranking then makes itself.") : [
      h("div", { class: "pills", style: "margin:10px 0" }, pill("Dry food counted", state.dryCounts, show(true)), pill("Wet food only", !state.dryCounts, show(false))),
      h("small", {}, !state.dryCounts ? "Only how much of the wet food they ate."
        : dryCost > 0 ? `As if every meal came with the same dry food. So far, 100 kcal of dry food takes away about ${percent(dryCost * 100)} of a wet meal.`
        : "As if every meal came with the same dry food. So far it makes no difference that we can see."),
    ],
    (state.dryCounts ? ranking : byWet).map((row, i) => h("div", { style: "margin-top:12px" },
      h("div", { class: "split", style: "margin:0" }, h("b", {}, `${i + 1}. ${row.flavour.name}`), h("span", {}, `${Math.round(row[key] * 100)} points`)),
      h("div", { class: "bar", style: "height:8px" }, part("wet", row[key])),
      h("small", {}, [foodOf(row.flavour.food)?.name, `ate ${percent(row.share)} in ${row.meals} ${row.meals > 1 ? "meals" : "meal"}`, moved(row, i)].filter(Boolean).join(", ")))),
    ranking.length > 0 && h("small", { style: "margin-top:12px" }, "With few meals a flavour stays close to the average, so one lucky meal can't win."));
}

/** One moment of the day. A meal has a full dot and a check an open one. */
const line = ({ time = "", kind, title, text, action, onclick }) =>
  h("button", { class: `row ${kind}`, onclick }, h("time", {}, time), h("i", {}), h("span", {}, h("b", {}, title), text && h("small", {}, text)), h("em", {}, action));

const moveText = (type) => (type === AWAY ? "Dry food put away" : "Dry food put out");

function eventLine(e, { day, result, isWaiting, sameTime }) {
  if (d.isMove(e)) {
    return line({ time: sameTime ? "" : clock(e.at), kind: `check ${e.bowl}`, title: moveText(e.type), text: [e.by && `By ${e.by}`, isWaiting && "not sent yet"].filter(Boolean).join(", "), action: "Edit", onclick: () => movePanel({ type: e.type, old: e }) });
  }
  const food = foodOf(e.food);
  const bowl = e.bowl ?? food?.bowl;
  const isCheck = e.type === "left";
  const title = !isCheck ? [food?.name ?? "Food", flavourName(e.flavour), `${plain(e.grams)}\u00a0g`].filter(Boolean).join(", ")
    : !result ? `${plain(e.grams)} g ${bowl} food left`
    : e.grams > 0 && Math.round(result.eaten) === 0 ? `${plain(e.grams)} g ${bowl} left, none eaten`
    : e.grams === 0 ? `Ate all ${Math.round(result.eaten)} g ${bowl} food` : `Ate ${Math.round(result.eaten)} g ${bowl}, ${plain(e.grams)} g left`;
  const details = [
    e.by && `by ${e.by}`,
    isCheck && e.grams > 0 && e.thrown != null && (e.thrown ? "leftovers thrown away" : "leftovers kept"),
    result?.countsFor && result.countsFor !== day && `counts for ${shortDay(result.countsFor, { weekday: "long" })}`,
    result && !result.countsFor && Math.round(result.eaten) > 0 && d.dayOf(result.since) !== day && `eaten since ${shortDay(result.since, { weekday: "short" })} ${clock(result.since)}`,
    isWaiting && "not sent yet",
  ].filter(Boolean).join(", ");
  return line({
    time: sameTime ? "" : clock(e.at), kind: `${isCheck ? "check" : "meal"} ${bowl}`, title, text: details.charAt(0).toUpperCase() + details.slice(1), action: "Edit",
    onclick: () => (isCheck ? changeLeftPanel(e, bowl) : food && servePanel({ food, old: e })),
  });
}

function settingsScreen() {
  const { target, bowls } = state.data;
  const code = h("span", {});
  api.pairingCode.then((text) => { code.textContent = `, code ${text}`; });
  const field = (label, value, save) => {
    const input = h("input", { inputmode: "decimal", value: value == null ? "" : plain(value) });
    input.addEventListener("change", async () => {
      const number = input.value.trim() === "" ? null : parse(input.value);
      if (number === null && input.value.trim() !== "") { input.value = value == null ? "" : plain(value); return; }
      input.blur();
      try { await save(number); } catch (error) { alertText.textContent = error instanceof api.ServerError ? error.message : "No internet. That was not saved, try again later."; return; }
      sync();
    });
    return h("label", {}, label, input);
  };
  const alertText = h("p", { style: "color:var(--bad)", role: "alert" });
  const count = { wet: 0, dry: 0 };
  return h("div", { class: "page" }, h("h2", {}, "Settings"), alertText,
    h("div", { class: "card", style: "margin:0" }, h("b", {}, "This device"), h("div", {}, state.name, code), h("small", {}, "Approved. Meals go to the shared log.")),
    h("div", { class: "card" }, h("b", {}, "Daily target for both cats"), h("small", {}, "In calories, because the same grams of another food are not the same meal."),
      field("Calories a day (kcal)", target, (n) => api.saveTarget(n || null))),
    h("div", { class: "card" }, h("b", {}, "Empty bowls"), h("small", {}, "Save each weight once, and you never have to tare the scale."),
      bowls.map((b) => field(`${b.bowl === WET ? "Wet bowl" : "Dry bowl"}${bowls.filter((o) => o.bowl === b.bowl).length > 1 ? ` ${++count[b.bowl]}` : ""} in grams`, b.weight, (n) => api.saveBowl(b.id, n)))),
    h("p", { class: "soft", style: "margin:16px 0" }, "Foods, photos and recommendations are changed in the app on the kitchen phone."));
}

// --- Panels ----------------------------------------------------------------------------------

const panelRoot = document.getElementById("panel");
let onBack = () => {};
function closePanel() { panelRoot.replaceChildren(); document.body.style.overflow = ""; }

/** `draw` returns the body and the foot. It runs again after each tap, and the scroll position stays. */
function openPanel(draw, back = closePanel) {
  onBack = back;
  const body = h("div", { class: "body" });
  const foot = h("div", { class: "foot" });
  const redraw = () => { const [top, bottom] = draw(redraw); body.replaceChildren(...top.filter(Boolean)); foot.replaceChildren(...bottom.filter(Boolean)); };
  panelRoot.replaceChildren(h("div", { class: "scrim", onclick: () => onBack() }), h("div", { class: "panel", role: "dialog", "aria-modal": "true" }, body, foot));
  document.body.style.overflow = "hidden";
  redraw();
}
addEventListener("keydown", (event) => {
  if (!panelRoot.hasChildNodes()) return;
  if (event.key === "Escape") onBack();
  if (event.key === "Enter" && event.target.matches("input")) panelRoot.querySelector(".big").click();
});

const panelTitle = (text, food) => h("div", { class: "title" }, h("button", { class: "back", "aria-label": "Back", onclick: () => onBack() }, icon("back")), food && packPicture(food), h("b", {}, text));

/** A number field that keeps the cursor: only the parts that depend on it are drawn again. */
function gramsField(value, oninput) {
  const input = h("input", { inputmode: "decimal", value, "aria-label": "Grams", placeholder: "0", maxlength: 6, onfocus: () => input.select() });
  input.addEventListener("input", () => oninput(input.value));
  return h("div", { class: "grams" }, input, "g");
}

const localTime = (at) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
function timePicker(time, redraw) {
  if (time.at === null) return h("div", { class: "pills" }, pill("Now", true, () => {}), pill("Earlier", false, () => { time.at = Date.now() - 60_000 * 60; redraw(); }));
  const input = h("input", { type: "datetime-local", value: localTime(time.at), max: localTime(Date.now()), onchange: () => { const at = Date.parse(input.value); if (at) time.at = Math.min(at, Date.now()); redraw(); } });
  return h("div", { class: "ask" }, h("label", { style: "margin:0" }, "When was it?", input), h("div", { class: "pills" }, pill("Set to now", false, () => { time.at = null; redraw(); })));
}
const moment = (time) => time.at ?? Date.now();

function servePanel({ food, old }) {
  const { flavours, bowls } = state.data;
  const isWet = food.bowl === WET;
  const wetBowls = bowls.filter((b) => b.bowl === WET);
  const s = { grams: old ? plain(old.grams) : isWet ? plain(food.pouch) : "", picks: [old?.flavour ?? null, null], pouch: 0, apart: api.saved.get("apart", true), time: { at: old?.at ?? null }, by: old ? old.by : state.name, gone: false };

  const unchecked = !old && isWet ? uncheckedWet() : null;
  openPanel((redraw) => {
    const grams = parse(s.grams) || null;
    const two = !old && isWet && grams >= food.pouch * 1.5;
    const picking = two ? s.pouch : 0;
    const differ = two && s.picks[0] !== s.picks[1];
    const choices = isWet ? [["Half", food.pouch / 2], ["1 pouch", food.pouch], !old && ["2 pouches", food.pouch * 2]].filter(Boolean) : [20, 30, 40, 60].map((n) => [`${n} g`, n]);
    const known = flavours.filter((f) => f.food === food.code && (f.active || s.picks.includes(f.id)));
    const pick = (id) => { s.picks[picking] = id; if (two && picking === 0 && id && !s.picks[1]) s.pouch = 1; redraw(); };
    const save = () => {
      const meal = { type: "served", food: food.code, by: s.by || null };
      const at = moment(s.time);
      if (old) return change(old, { grams, flavour: s.picks[0], by: s.by || null, at });
      const portions = differ ? s.picks.map((flavour, i) => ({ grams: grams / 2, flavour, bowlId: s.apart ? wetBowls[i]?.id : null })) : [{ grams, flavour: s.picks[0] }];
      log(...(s.gone ? [{ type: "left", bowl: WET, grams: 0, at: at - 1000 }] : []), ...portions.map((p, i) => ({ ...meal, ...p, at: at + i })));
    };
    const people = [...new Set([state.name, old?.by].filter(Boolean))];
    const button = h("button", { class: "big", disabled: !grams, onclick: save });
    const label = () => { const g = parse(s.grams); button.disabled = !g; button.textContent = !g ? "Enter the grams" : old ? "Save changes" : `Log ${plain(g)} g`; };
    label();

    return [[
      panelTitle(old ? `Change: ${food.name}` : food.name, food),
      unchecked && h("div", { class: "ask" }, h("span", {}, `What was left of the ${plain(unchecked.grams)} g from ${clock(unchecked.at)}?`),
        h("div", { class: "pills", style: "justify-content:start" }, pill("Nothing", s.gone, () => { s.gone = !s.gone; redraw(); }), pill("Weigh it", false, () => leftPanel({ bowl: WET, next: food })))),
      gramsField(s.grams, (text) => { const wasTwo = parse(s.grams) >= food.pouch * 1.5; s.grams = text; label(); if (isWet && wasTwo !== parse(text) >= food.pouch * 1.5) { redraw(); const input = panelRoot.querySelector(".grams input"); input.focus(); input.setSelectionRange(text.length, text.length); } }),
      h("div", { class: "pills" }, choices.map(([text, n]) => pill(text, grams === n, () => { s.grams = plain(n); redraw(); }))),
      two && h("div", { class: "pills" }, [0, 1].map((i) => pill(`Pouch ${i + 1}: ${flavourName(s.picks[i]) ?? "which flavour?"}`, picking === i, () => { s.pouch = i; redraw(); }))),
      isWet && !two && h("small", { class: "center" }, "Which flavour?"),
      isWet && h("div", { class: "pills" }, known.map((f) => pill(f.name, s.picks[picking] === f.id, () => pick(s.picks[picking] === f.id ? null : f.id)))),
      differ && wetBowls.length > 1 && h("div", { class: "pills" }, [["One in each bowl", true], ["Mixed", false]].map(([text, apart]) => pill(text, s.apart === apart, () => { s.apart = apart; api.saved.set("apart", apart); redraw(); }))),
      differ && h("small", { class: "center" }, s.apart ? "Pouch 1 in bowl 1, pouch 2 in bowl 2." : "Mixed food can't show which flavour they like."),
      timePicker(s.time, redraw),
      h("div", { class: "pills" }, people.map((name) => pill(`By ${name}`, s.by === name, () => { s.by = s.by === name ? null : name; redraw(); }))),
    ], [button, old && h("button", { class: "danger", onclick: () => log(undoing(old)) }, "Remove from the log")]];
  });
}

/** Wet food that is about to be replaced without a check. Two foods in a row are still one meal. */
function uncheckedWet() {
  const all = events();
  const wet = d.dayReport(all, state.data.foods, d.dayOf(Date.now())).wet;
  const last = d.valid(all).filter((e) => foodOf(e.food)?.bowl === WET).at(-1);
  return wet.unchecked > 0 && last && Date.now() - last.at >= SAME_MEAL_MS ? { grams: wet.inBowl, at: last.at } : null;
}

const fatePills = (s, redraw) => h("div", { class: "pills" }, pill("Thrown away", s.thrown, () => { s.thrown = true; redraw(); }), pill("Kept, add on top", !s.thrown, () => { s.thrown = false; redraw(); }));

function leftPanel({ bowl, at = null, next }) {
  const bowls = state.data.bowls.filter((b) => b.bowl === bowl);
  const s = { shown: bowls.map(() => ""), chosen: 0, time: { at }, thrown: bowl === WET };
  const back = () => (next ? servePanel({ food: next }) : closePanel());
  const wetMeals = d.valid(events()).filter((e) => foodOf(e.food)?.bowl === WET);
  const flavourIn = (b) => { const last = wetMeals.at(-1); return flavourName(wetMeals.filter((e) => e.bowlId === b.id && last.at - e.at < SAME_MEAL_MS).at(-1)?.flavour); };

  openPanel((redraw) => {
    const max = d.inBowlAt(events(), state.data.foods, bowl, moment(s.time));
    const each = () => bowls.map((b, i) => { const n = parse(s.shown[i]); return n === null ? null : d.foodIn(b, n); });
    const total = () => each().reduce((t, g) => t + (g ?? 0), 0);
    const complete = () => each().every((g) => g !== null);
    const tooMuch = () => total() > max + d.SCALE_SLACK_G;
    const current = bowls[s.chosen];
    const hint = h("p", { class: "soft center" });
    const button = h("button", { class: "big" });
    const refresh = () => {
      const shown = parse(s.shown[s.chosen]);
      const food = shown === null ? null : d.foodIn(current, shown);
      hint.textContent = max <= 0 ? "The log says nothing was in here. Log the food first."
        : current.weight == null ? "Grams of food, without the bowl. Save the bowl's weight in Settings and you can skip that."
        : shown === null ? "Put the bowl on the scale and type what it shows."
        : food === null ? `That is lighter than the empty bowl (${plain(current.weight)} g).`
        : tooMuch() ? `That makes ${plain(total())} g left, but only ${plain(max)} g was put down.`
        : `${plain(shown)} g minus the ${plain(current.weight)} g bowl is ${plain(food)} g left.`;
      const missing = each().findIndex((g) => g === null);
      const goOn = !complete() && food !== null;
      button.textContent = complete() ? `Save, ${plain(total())} g left` : goOn ? `Next: bowl ${missing + 1}` : "Enter the weight";
      button.disabled = !goOn && !(complete() && !tooMuch() && max > 0);
      button.onclick = goOn ? () => { s.chosen = missing; redraw(); } : () => {
        const perBowl = Object.fromEntries(bowls.map((b, i) => [b.id, each()[i]]));
        const left = Math.min(total(), max);
        log({ type: "left", bowl, grams: left, perBowl, thrown: left > 0 ? s.thrown : null, at: moment(s.time) });
        if (next) servePanel({ food: next });
      };
      fate.hidden = !(complete() && total() > 0);
    };
    const fate = h("div", {}, fatePills(s, redraw));
    refresh();
    return [[
      panelTitle(bowl === WET ? "Wet food left" : "Dry food left"),
      bowls.length > 1 && h("div", { class: "pills" }, bowls.map((b, i) => pill([`Bowl ${i + 1}`, flavourIn(b)].filter(Boolean).join(" ") + (each()[i] === null ? "" : `: ${plain(each()[i])} g`), i === s.chosen, () => { s.chosen = i; redraw(); }))),
      gramsField(s.shown[s.chosen], (text) => { s.shown[s.chosen] = text; refresh(); }), hint,
      h("div", { class: "pills" }, pill("Empty", false, () => { s.shown[s.chosen] = plain(current.weight ?? 0); redraw(); })),
      fate, timePicker(s.time, redraw),
    ], [button]];
  }, back);
}

function changeLeftPanel(old, bowl) {
  const s = { grams: plain(old.grams), time: { at: old.at }, thrown: !d.wasKept(old, bowl) };
  const others = d.valid(events()).filter((e) => e.id !== old.id); // or it would limit its own correction
  openPanel((redraw) => {
    const max = d.inBowlAt(others, state.data.foods, bowl, moment(s.time));
    const hint = h("p", { class: "soft center" });
    const fate = h("div", {}, fatePills(s, redraw));
    const button = h("button", { class: "big", onclick: () => {
      const grams = Math.min(parse(s.grams), max);
      // With another total the grams for each bowl are no longer known.
      change(old, { grams, perBowl: grams === old.grams ? old.perBowl : null, thrown: grams > 0 ? s.thrown : null, at: moment(s.time) });
    } }, "Save changes");
    const refresh = () => {
      const grams = parse(s.grams);
      const tooMuch = grams > max + d.SCALE_SLACK_G;
      hint.textContent = tooMuch ? `Only ${plain(max)} g was in the bowl at that time.` : "Grams of food, without the bowl.";
      button.disabled = grams === null || tooMuch;
      fate.hidden = !(grams > 0);
    };
    refresh();
    return [[panelTitle(`Change ${bowl} food left`), gramsField(s.grams, (text) => { s.grams = text; refresh(); }), hint, fate, timePicker(s.time, redraw)],
      [button, h("button", { class: "danger", onclick: () => log(undoing(old)) }, "Remove from the log")]];
  });
}

const newMove = (type, at) => ({ type, bowl: DRY, by: state.name || null, at, inMoves: true });

/** True if the dry bowl was weighed when it was put away or later, so the log knows what is in it. */
function isDryWeighed() {
  const all = d.valid(events());
  const away = all.filter((e) => e.type === AWAY).at(-1);
  return Boolean(away) && all.some((e) => e.type === "left" && e.bowl === DRY && e.at >= away.at - 1); // movePanel logs the check 1 ms before the move
}

/**
 * Puts the dry bowl out again. It always asks if food was added, because a top-up that is not logged makes the next check wrong.
 * The bowl goes on the scale after the food was added, and the grams that were already in it are taken off.
 */
function putOutPanel() {
  const dryFoods = state.data.foods.filter((f) => f.bowl === DRY && f.active);
  const bowl = state.data.bowls.find((b) => b.bowl === DRY);
  const canAdd = dryFoods.length > 0 && Boolean(bowl);
  const isWeighed = isDryWeighed();
  const s = { added: canAdd ? null : false, before: "", after: "", step: "after", food: dryFoods[0], time: { at: null } }; // `added` is null until somebody answers

  openPanel((redraw) => {
    const logged = d.inBowlAt(events(), state.data.foods, DRY, moment(s.time));
    const hint = h("p", { class: "soft center" });
    const button = h("button", { class: "big" });

    /** The grams before and after the top-up, or the reason why they cannot be right. */
    const work = () => {
      const read = (text) => { const n = parse(text); return n === null ? null : d.foodIn(bowl, n); };
      const isBlank = s.before.trim() === "";
      const before = isBlank ? logged : read(s.before);
      const after = read(s.after);
      const typed = s[s.step];
      if (typed.trim() !== "" && read(typed) === null) return { problem: parse(typed) === null ? "Type a number." : `That is lighter than the empty bowl (${plain(bowl.weight)} g).` };
      if (before === null) return { problem: "Check the weight before adding." };
      if (!isBlank && before > logged + d.SCALE_SLACK_G) return { problem: `That makes ${plain(before)} g before adding, but only ${plain(logged)} g was in the bowl.` };
      if (after === null) return {};
      if (after <= before) return { problem: `That makes ${plain(after)} g of food, not more than the ${plain(before)} g from before. ${isWeighed || !isBlank ? "Check the weight." : "Fill in the weight before adding too."}` };
      return { before: isBlank ? null : Math.min(before, logged), added: after - before, after };
    };
    const save = () => {
      const at = moment(s.time);
      const move = newMove(BACK, at);
      if (!s.added) return log(move);
      const { before, added } = work();
      // A check comes just before the move and the food just after it, so the food lands in a bowl that is already out.
      log(...(before === null ? [] : [{ type: "left", bowl: DRY, grams: before, perBowl: { [bowl.id]: before }, thrown: before > 0 ? false : null, at: at - 1 }]),
        move, { type: "served", food: s.food.code, grams: added, by: state.name || null, at: at + 1 });
    };
    const refresh = () => {
      const { problem, added, after } = s.added ? work() : {};
      hint.textContent = problem ?? (added ? `${plain(after)} g of food in the bowl, so you added ${plain(added)} g.`
        : bowl?.weight == null ? "All the food in the bowl, in grams, without the bowl itself."
        : s.step === "before" ? "What the scale showed before you added food, with the bowl on it."
        : "Put the full bowl on the scale and type what it shows.");
      button.disabled = s.added === null || (s.added && !added);
      button.textContent = s.added === null ? "Did you add food?" : !s.added ? "Put out" : added ? `Add ${plain(added)} g and put out` : problem ? "Check the weight" : "Enter the weight";
    };
    const show = (changes) => () => { Object.assign(s, changes); redraw(); if (s.added) panelRoot.querySelector(".grams input").focus(); };
    button.onclick = save;
    refresh();

    return [[
      panelTitle("Put dry food out"),
      h("div", { class: "ask" }, h("span", {}, `The log says ${plain(logged)} g is in the bowl. Did you add more?`),
        canAdd && h("div", { class: "pills" }, pill("No, same food", s.added === false, show({ added: false })), pill("Yes, I added some", s.added === true, show({ added: true })))),
      s.added && !isWeighed && h("small", { class: "center" }, "The bowl was not weighed when it was put away. With the weight before adding, Biralo knows what they ate."),
      s.added && !isWeighed && h("div", { class: "pills" }, pill("Before adding", s.step === "before", show({ step: "before" })), pill("After adding", s.step === "after", show({ step: "after" }))),
      s.added && gramsField(s[s.step], (text) => { s[s.step] = text; refresh(); }),
      s.added && hint,
      s.added && dryFoods.length > 1 && h("div", { class: "pills" }, dryFoods.map((f) => pill(f.name, s.food === f, show({ food: f })))),
      timePicker(s.time, redraw),
    ], [button]];
  });
}

/** Puts the dry bowl away, which asks for the weight but lets you skip it. Also changes an old line of either kind. */
function movePanel({ type, old }) {
  const s = { time: { at: old?.at ?? null }, shown: "" };
  const bowl = state.data.bowls.find((b) => b.bowl === DRY);
  const canWeigh = type === AWAY && !old && bowl;

  const save = (left) => {
    const at = moment(s.time);
    if (old) return change(old, { at });
    const move = newMove(type, at);
    if (left === null) return log(move);
    // The check comes just before the move, so what they ate counts for the time the bowl was out.
    log({ type: "left", bowl: DRY, grams: left, perBowl: { [bowl.id]: left }, thrown: left > 0 ? false : null, at: at - 1 }, move);
  };

  openPanel((redraw) => {
    const max = canWeigh ? d.inBowlAt(events(), state.data.foods, DRY, moment(s.time)) : 0;
    const hint = h("p", { class: "soft center" });
    const button = h("button", { class: "big" });
    const refresh = () => {
      const shown = parse(s.shown);
      const food = shown === null ? null : d.foodIn(bowl, shown);
      const isBlank = s.shown.trim() === "";
      const tooMuch = food !== null && food > max + d.SCALE_SLACK_G;
      const left = food === null ? null : Math.min(food, max);
      hint.textContent = isBlank ? (bowl.weight == null ? "Grams of food, without the bowl. You can leave this empty." : "Put the bowl on the scale and type what it shows. You can leave this empty.")
        : shown === null ? "Type a number."
        : food === null ? `That is lighter than the empty bowl (${plain(bowl.weight)} g).`
        : tooMuch ? `That makes ${plain(food)} g left, but only ${plain(max)} g was in the bowl.`
        : `${plain(left)} g left, they ate ${plain(max - left)} g.`;
      button.disabled = !isBlank && (left === null || tooMuch);
      button.textContent = isBlank ? "Put away without weighing" : left === null || tooMuch ? "Check the weight" : `Log ${plain(left)} g and put away`;
      button.onclick = () => save(isBlank ? null : left);
    };
    if (canWeigh) refresh();
    else {
      hint.textContent = "The time it is away does not count as eating time.";
      button.textContent = old ? "Save changes" : "Put away";
      button.onclick = () => save(null);
    }
    return [[
      panelTitle(old ? `Change: ${moveText(type).toLowerCase()}` : moveText(type)),
      canWeigh && gramsField(s.shown, (text) => { s.shown = text; refresh(); }), hint,
      timePicker(s.time, redraw),
    ], [button, old && h("button", { class: "danger", onclick: () => log(undoing(old)) }, "Remove from the log")]];
  });
}

// --- Start -----------------------------------------------------------------------------------

render();
if (state.name) sync();
const isIdle = () => !panelRoot.hasChildNodes();
setInterval(() => { if (state.name && !document.hidden && isIdle()) sync(); }, 60_000);
setInterval(() => { if (state.name && !state.approved && !document.hidden) sync(); }, 8_000);
document.addEventListener("visibilitychange", () => { if (state.name && !document.hidden && isIdle()) sync(); });
addEventListener("online", () => { if (state.name) sync(); });
