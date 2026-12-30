// The feeding rules. No page and no internet in here, so they are easy to test.
// This is the same logic as the Kotlin files in app/.../domain. Change both together.

export const WET = "wet";
export const DRY = "dry";
/** The dry bowl was put away, or put out again. These events have no grams. */
export const AWAY = "away";
export const BACK = "back";
export const isMove = (e) => e.type === AWAY || e.type === BACK;
const HOUR = 3_600_000;
export const SCALE_SLACK_G = 3; // kitchen scales are off by a gram or two

/** The start of a day in local time. Days are compared by this number. */
export const dayOf = (at) => new Date(at).setHours(0, 0, 0, 0);
export const addDays = (day, n) => { const d = new Date(day); d.setDate(d.getDate() + n); return d.getTime(); };

/** Everything that was not undone, oldest first. */
export function valid(events) {
  const undone = new Set(events.map((e) => e.undoes).filter(Boolean));
  return events.filter((e) => e.type !== "undo" && !undone.has(e.id)).sort((a, b) => a.at - b.at);
}

/** Old checks do not say what happened to the leftovers: then dry food is kept and wet food is not. */
export const wasKept = (check, bowl) => !(check.thrown ?? bowl === WET);

const byCode = (foods) => new Map(foods.map((f) => [f.code, f]));

/** Replays the log to work out one day. See DayReport.kt for the reasons behind each rule. */
export function dayReport(events, foods, day) {
  const counted = valid(events);
  const map = byCode(foods);
  const wet = replay(WET, counted, map, day);
  const dry = replay(DRY, counted, map, day);
  return { wet, dry, kcal: wet.eatenKcal + dry.eatenKcal };
}

/** What each check told us, by the id of its line. `countsFor` is null for dry food, which is spread over the days since `since`. */
export function checkResults(events, foods) {
  const results = new Map();
  for (const bowl of [WET, DRY]) replay(bowl, valid(events), byCode(foods), 0, (check, result) => results.set(check.id, result));
  return results;
}

/** The seven days that end with `last`, oldest first. `guess` is for wet food that nobody checked. */
export const weekUntil = (last, events, foods, history) => Array.from({ length: 7 }, (_, i) => addDays(last, i - 6)).map((day) => {
  const report = dayReport(events, foods, day);
  const guess = history.estimatedKcal(day);
  return { day, report, guess, kcal: report.kcal + guess };
});

/** True while the wet food of `yesterday` still waits for its check, so its calories can still go up. */
export const isWetOpen = (yesterday, today) => yesterday.wet.served > 0 && today.wet.served === 0 && today.wet.unchecked > 0;

/** Leaves out today, which is not over yet, and days without any result. */
export function averageKcal(week, today) {
  const days = week.filter((w) => w.day !== today && w.kcal > 0);
  return days.length ? days.reduce((t, w) => t + w.kcal, 0) / days.length : null;
}

function replay(bowl, events, foods, day, onCheck = () => {}) {
  let inBowl = 0, inBowlKcal = 0, unchecked = 0, checkedAt = null, kept = false;
  // The bowl can be put away for a while. `outSince` is null then, and `spans` has the earlier times it was out since the last check.
  let outSince = 0, spans = [];
  let lastServed = null, eatingSince = 0, served = 0, eaten = 0, eatenKcal = 0, endOfDay = null;

  for (const e of events) {
    const food = foods.get(e.food);
    if ((e.bowl ?? food?.bowl) !== bowl || (e.grams == null && !isMove(e))) continue;
    const date = dayOf(e.at);
    if (date > day && !endOfDay) endOfDay = { unchecked, inBowl, inBowlKcal, checkedAt, isAway: outSince === null };

    if (e.type === AWAY) {
      if (outSince !== null) spans.push([outSince, e.at]);
      outSince = null;
      continue;
    }
    if (e.type === BACK) {
      outSince ??= e.at;
      continue;
    }

    if (e.type === "served") {
      // Old wet food is thrown away before a new pouch, unless somebody kept it.
      if (bowl === WET && !kept && (checkedAt !== null || lastServed !== date)) inBowl = inBowlKcal = unchecked = 0;
      if (inBowl <= 0) { eatingSince = outSince = e.at; spans = []; }
      outSince ??= e.at; // nobody fills a bowl that stays in the cupboard
      inBowl += e.grams;
      inBowlKcal += (e.grams * (food?.kcal ?? 0)) / 100;
      unchecked += e.grams;
      checkedAt = null;
      kept = false;
      lastServed = date;
      if (date === day) served += e.grams;
    } else {
      if (inBowl > 0) {
        const left = Math.min(e.grams, inBowl);
        const share = 1 - left / inBowl;
        // Wet food counts for the day it was put down. Dry food is spread over the time it was out since the last check.
        const out = outSince === null ? spans : [...spans, [outSince, e.at]];
        const ofThisDay = bowl === WET ? Number(lastServed === day) : shareOfDay(out, [eatingSince, e.at], day);
        onCheck(e, { eaten: inBowl - left, kcal: inBowlKcal * share, since: eatingSince, countsFor: bowl === WET ? lastServed : null, out: lengthOf(out) > 0 ? out : [[eatingSince, e.at]] });
        eaten += (inBowl - left) * ofThisDay;
        eatenKcal += inBowlKcal * share * ofThisDay;
        inBowl = left;
        inBowlKcal *= 1 - share;
      }
      if (e.thrown === true) inBowl = inBowlKcal = 0;
      kept = wasKept(e, bowl);
      eatingSince = e.at;
      spans = [];
      if (outSince !== null) outSince = e.at;
      unchecked = 0;
      checkedAt = e.at;
    }
  }
  return { ...(endOfDay ?? { unchecked, inBowl, inBowlKcal, checkedAt, isAway: outSince === null }), served, eaten, eatenKcal };
}

const lengthOf = (spans) => spans.reduce((t, [from, to]) => t + to - from, 0);

/** The part of the time in `spans` that falls on this day. Without any time in them, somebody forgot a tap: then `whole` counts. */
function shareOfDay(spans, whole, day) {
  const end = addDays(day, 1);
  const total = lengthOf(spans);
  if (total > 0) return spans.reduce((t, [from, to]) => t + Math.max(0, Math.min(to, end) - Math.max(from, day)), 0) / total;
  const [from, to] = whole;
  return to > from ? shareOfDay([whole], whole, day) : Number(to >= day && to < end);
}

/** When dry food stood out for the cats, as [from, to] pairs, oldest first. An empty bowl or one that is put away does not count. */
export function dryOutSpans(events, foods, now) {
  const map = byCode(foods);
  const spans = [];
  let hasFood = false, isAway = false, since = null;
  for (const e of valid(events)) {
    if ((e.bowl ?? map.get(e.food)?.bowl) !== DRY || e.at > now) continue;
    if (e.type === AWAY) isAway = true;
    else if (e.type === BACK) isAway = false;
    else if (e.type === "served") { hasFood = true; isAway = false; }
    else hasFood = hasFood && e.grams > 0 && wasKept(e, DRY);

    const isOut = hasFood && !isAway;
    if (isOut) since ??= e.at;
    else if (since !== null) { spans.push([since, e.at]); since = null; }
  }
  if (since !== null) spans.push([since, now]);
  return spans;
}

/** The parts of the spans that fall on one day. */
export const spansOn = (day, spans) => spansWithin(day, addDays(day, 1), spans);
const spansWithin = (start, end, spans) =>
  spans.map(([from, to]) => [Math.max(from, start), Math.min(to, end)]).filter(([from, to]) => to > from);

/** Grams in a bowl at a moment, for a check that somebody logs later. */
export const inBowlAt = (events, foods, bowl, at) =>
  dayReport(valid(events).filter((e) => e.at <= at), foods, dayOf(at))[bowl].inBowl;

/** Wet food that nobody checked before it was replaced, by day, and the share they usually eat. */
export function checkHistory(events, foods) {
  const map = byCode(foods);
  const missed = new Map();
  const shares = [];
  let grams = 0, kcal = 0, servedAt = 0, kept = false;
  for (const e of valid(events)) {
    const food = map.get(e.food);
    if ((e.bowl ?? food?.bowl) !== WET || e.grams == null) continue;
    if (e.type === "left") {
      const left = Math.min(e.grams, grams);
      if (grams > 0) shares.push(1 - left / grams);
      kept = wasKept(e, WET) && left > 0;
      kcal = kept ? (kcal * left) / grams : 0;
      grams = kept ? left : 0;
    } else {
      const day = dayOf(servedAt);
      if (grams > 0 && !kept && day !== dayOf(e.at)) {
        missed.set(day, { grams, kcal, servedAt, replacedAt: e.at });
        grams = kcal = 0;
      }
      grams += e.grams;
      kcal += (e.grams * (food?.kcal ?? 0)) / 100;
      servedAt = e.at;
      kept = false;
    }
  }
  const usualShare = shares.length >= 3 ? shares.reduce((a, b) => a + b) / shares.length : null;
  return { missed, usualShare, estimatedKcal: (day) => (missed.get(day)?.kcal ?? 0) * (usualShare ?? 0) };
}

export const suggestedTime = (missed) =>
  Math.max(missed.servedAt + 1, Math.min(new Date(missed.servedAt).setHours(23, 59, 0, 0), missed.replacedAt - 60_000));

/** "hungry", "happy" or "sleepy". */
export function moodOf(events, report, now) {
  const last = valid(events).filter((e) => e.type === "served" && e.at <= now).at(-1);
  const hour = new Date(now).getHours();
  const since = last ? now - last.at : Infinity;
  const empty = report.wet.inBowl <= 0 && (report.dry.inBowl <= 0 || report.dry.isAway);
  if (hour >= 23 || hour < 6) return "sleepy";
  if (since >= 8 * HOUR || (empty && since >= 4 * HOUR)) return "hungry";
  return since < HOUR ? "sleepy" : "happy";
}

/** Wet meals that were checked, oldest first: what was put down, and the last check of it. */
function checkedMeals(events, foods) {
  const wetFoods = new Set(foods.filter((f) => f.bowl === WET).map((f) => f.code));
  const meals = [];
  let servings = [], check = null;
  const finish = () => {
    if (check) meals.push({ servings, check });
    servings = [];
    check = null;
  };
  for (const e of valid(events)) {
    if (e.type === "left") {
      if (e.bowl === WET && servings.length) check = e;
    } else if (wetFoods.has(e.food)) {
      const newDay = servings.length > 0 && dayOf(servings.at(-1).at) !== dayOf(e.at);
      if (check && wasKept(check, WET)) check = null; // new food went on top: still the same meal
      else if (check || newDay) finish();
      servings.push(e);
    }
  }
  finish();
  return meals;
}

const FINISHED = 0.85; // this share of a meal counts as eaten up
const LITTLE_DRY = 0.7; // less than this share of the usual dry food with a meal is little
const REAL_CHOICE = HOUR; // dry food that was out for less time than this was no choice
const TIME_TO_EAT = 3 * HOUR; // eating little dry food only says something when it was out this long
/** Meals that say less about the flavour count half: they had no choice, or were not hungry for anything. */
const HALF_SIGNS = ["only_choice", "small_appetite"];

/**
 * Each wet meal next to the dry food of the same hours, oldest first. How much dry food they eat tells how
 * hungry they are, whatever the wet flavour is. It is compared in grams for a meal and not for an hour,
 * because they eat much faster when it is out for a short time. `sign` says what that makes of the meal:
 * - "liked": eaten up, although dry food was out
 * - "only_choice": eaten up, but there was no dry food to choose
 * - "chose_dry": wet food left, while they ate as much dry food as usual
 * - "small_appetite": wet food left, and little dry food eaten too
 * - "refused": wet food left, although there was nothing else
 * - "unknown": wet food left, and the dry food was not weighed or was out too short to tell
 */
export function mealReports(events, foods) {
  // Between two checks we only know the total, so the dry food is spread evenly over the time it was out.
  const dry = [...checkResults(events, foods).values()].filter((r) => r.countsFor === null);
  const outSpans = dryOutSpans(events, foods, Infinity);
  const meals = checkedMeals(events, foods).map(({ servings, check }) => {
    const from = servings[0].at, to = check.at;
    const served = servings.reduce((t, e) => t + e.grams, 0);
    const outMs = lengthOf(spansWithin(from, to, outSpans));
    let weighedMs = 0, eaten = 0;
    for (const r of dry) {
      const ms = lengthOf(spansWithin(from, to, r.out));
      weighedMs += ms;
      if (ms > 0) eaten += (r.eaten * ms) / lengthOf(r.out);
    }
    const hadChoice = outMs >= REAL_CHOICE;
    return { servings, check, from, to, served, share: 1 - Math.min(check.grams, served) / served, outMs, hadChoice, dryEaten: hadChoice && weighedMs >= outMs / 2 ? eaten : null };
  });
  const known = meals.filter((m) => m.dryEaten !== null);
  const usualDry = known.length >= 3 ? known.reduce((t, m) => t + m.dryEaten, 0) / known.length : null;
  return meals.map((m) => ({ ...m, usualDry, sign: signOf(m, usualDry) }));
}

function signOf({ share, hadChoice, outMs, dryEaten }, usualDry) {
  if (share >= FINISHED) return hadChoice ? "liked" : "only_choice";
  if (!hadChoice) return "refused";
  if (dryEaten === null || usualDry === null) return "unknown";
  if (dryEaten >= usualDry * LITTLE_DRY) return "chose_dry";
  return outMs >= TIME_TO_EAT ? "small_appetite" : "unknown";
}

/** How much wet food they eat when dry food is out for at least half of the meal, and when it is not. Null while there is too little to compare. */
export function dryEffect(meals) {
  const side = (list) => ({ meals: list.length, share: list.reduce((t, m) => t + m.served * m.share, 0) / list.reduce((t, m) => t + m.served, 0) });
  const isLong = (m) => m.outMs >= (m.to - m.from) / 2;
  const long = meals.filter(isLong), short = meals.filter((m) => !isLong(m));
  return long.length >= 3 && short.length >= 3 ? { long: side(long), short: side(short) } : null;
}

/** How much of each flavour gets eaten, the least liked first. Only meals where that is clear count. */
export function flavourScores(events, foods, flavours) {
  const results = new Map();
  const sum = (list, key) => list.reduce((total, p) => total + p[key], 0);
  for (const { servings, check, sign } of mealReports(events, foods)) {
    // The same flavour in two bowls is one meal, so its bowls are added up before they are counted.
    for (const [id, bowls] of group(clearPortions(servings, check), ([flavour]) => flavour)) {
      const portions = bowls.map(([, portion]) => portion);
      const weight = HALF_SIGNS.includes(sign) ? 0.5 : 1;
      results.set(id, [...(results.get(id) ?? []), { served: sum(portions, "served") * weight, eaten: sum(portions, "eaten") * weight, weight }]);
    }
  }
  return flavours.filter((f) => results.has(f.id)).map((flavour) => {
    const portions = results.get(flavour.id);
    const share = sum(portions, "eaten") / sum(portions, "served");
    const taste = portions.length < 3 ? "early" : share >= 0.85 ? "liked" : share < 0.6 ? "left" : "okay";
    return { flavour, meals: portions.length, halves: portions.filter((p) => p.weight < 1).length, share, taste };
  }).sort((a, b) => a.share - b.share);
}

function clearPortions(meal, check) {
  const perBowl = check.perBowl ?? {};
  const apart = Object.keys(perBowl).length > 0 && meal.every((e) => e.bowlId in perBowl);
  const groups = Map.groupBy ? Map.groupBy(meal, (e) => (apart ? e.bowlId : "")) : group(meal, (e) => (apart ? e.bowlId : ""));
  return [...groups].flatMap(([bowlId, servings]) => {
    const served = servings.reduce((t, e) => t + e.grams, 0);
    const left = Math.min(served, Math.max(0, apart ? perBowl[bowlId] : check.grams));
    const byFlavour = group(servings, (e) => e.flavour ?? null);
    if (served <= 0 || (byFlavour.size > 1 && left > 0)) return [];
    return [...byFlavour].filter(([id]) => id).map(([id, same]) => {
      const grams = same.reduce((t, e) => t + e.grams, 0);
      return [id, { served: grams, eaten: grams * (1 - left / served) }];
    });
  });
}

function group(list, keyOf) {
  const map = new Map();
  for (const item of list) map.set(keyOf(item), [...(map.get(keyOf(item)) ?? []), item]);
  return map;
}

/** Food in a bowl when the scale shows `weighed`. Null when that is lighter than the empty bowl. */
export function foodIn(bowl, weighed) {
  const food = weighed - (bowl.weight ?? 0);
  return food < -SCALE_SLACK_G ? null : Math.max(0, food);
}
