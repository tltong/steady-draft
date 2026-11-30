import { calorieReviewComments, comparisonLabel, estimateRange, kcal } from "./calorie-review.js";
import { renderCoachPhoto } from "./coach-photo.js";

const weeksPerPage = 8;
const dateFormat = new Intl.DateTimeFormat("en-MY", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const shortDate = new Intl.DateTimeFormat("en-MY", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const numberFormat = new Intl.NumberFormat("en-MY", { maximumFractionDigits: 3 });
const dateFrom = week => new Date(week + "T00:00:00Z");
const inKg = grams => numberFormat.format(grams / 1000) + " kg";
export const levelProgressLabel = (value, total) => value === undefined ? "—" : `Level ${value}` + (total ? ` of ${total}` : "");
const celebrationTeams = {
  oppa: {
    photo: "/assets/oppa-maintenance-celebration.webp",
    alt: "All three Oppa coaches smiling and cheering",
    message: "Look how far you’ve come. The meals, workouts and check-ins you kept showing up for got you here.",
  },
  noona: {
    photo: "/assets/noona-maintenance-celebration.webp",
    alt: "All three Noona coaches smiling and making finger hearts",
    message: "Take a moment to celebrate. You kept coming back to your habits, week by week, and it added up.",
  },
};

function el(tag, text, className = "") {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export const workoutCategories = { cardio: "Cardio", strength: "Strength training" };

export function workoutDetails(workout) {
  return [workout.minutes && `${workout.minutes} min`,
    workout.sets && (workout.sets === 1 ? "1 set" : `${workout.sets} sets`),
    workout.reps && (workout.reps === 1 ? "1 rep" : `${workout.reps} reps`)].filter(Boolean);
}

function workoutProgressLabel(workout, categoryInName) {
  const category = workoutCategories[workout.category];
  if (!categoryInName) return category ? `${workout.name} · ${category}` : workout.name;

  const hasDuration = Boolean(workout.minutes);
  const hasRepsOrSets = Boolean(workout.reps || workout.sets);
  const legacyCategory = hasDuration === hasRepsOrSets ? undefined
    : hasDuration ? workoutCategories.cardio : workoutCategories.strength;
  const label = category ?? legacyCategory;
  return label ? `${workout.name} (${label})` : workout.name;
}

function targetStatus(met, current) {
  return met ? "Target met" : current ? "Target in progress" : "Target missed";
}

function progressBar(complete, total, description) {
  const output = el("progress");
  output.max = Math.max(total, 1);
  output.value = complete;
  output.setAttribute("aria-label", description);
  return output;
}

export function dietWeek(frame, today, current) {
  const card = el("div", undefined, "trainer-history-track");
  const score = frame.weeklyProgress;
  card.append(el("p", `${score.completed} / ${score.total} check-ins · ${frame.target}% target (${score.required} required)`),
    progressBar(score.completed, score.total, "Diet check-ins"),
    el("p", targetStatus(score.completed >= score.required, current)));
  const list = el("ul", undefined, "trainer-daily-list");
  for (const day of frame.days.filter(day => day.date <= today)) {
    const item = el("li");
    const details = el("details");
    details.append(el("summary", `${shortDate.format(dateFrom(day.date))} · ${frame.rules.length ? day.checkedRules.length + " / " + frame.rules.length : day.checked ? "Checked in" : "No check-in"}`));
    const checks = el("ul");
    for (const rule of frame.rules) {
      checks.append(el("li", (day.checkedRules.includes(rule.code) ? "Followed · " : "Not followed · ") + rule.text));
    }
    details.append(checks);
    item.append(details);
    list.append(item);
  }
  card.append(list);
  return card;
}

export function exerciseWeek(frame, today, current, workoutCategoryInName = false) {
  const card = el("div", undefined, "trainer-history-track");
  const goal = frame.customExercise ?? frame.goal;
  const days = frame.days.filter(day => day.date <= today);
  if (!goal) return card;
  card.append(el("p", targetStatus(frame.completed, current)));
  if (goal.steps) card.append(el("p", `${numberFormat.format(goal.steps)} steps per day · ${days.filter(day => day.steps).length} / ${goal.stepDays ?? 7} goal days`));
  if (goal.walkMinutes) card.append(el("p", `${goal.walkMinutes}-min after-meal walks · ${days.filter(day => day.walks).length} / ${goal.walkDays ?? 7} goal days`));
  if (frame.customExercise) {
    for (const workout of goal.workouts) {
      const dates = workout.sessions.map(session => session.date).sort().map(day => shortDate.format(dateFrom(day)));
      const log = dates.length ? `Logged ${dates.join(", ")}` : "No sessions logged";
      card.append(el("p", [workoutProgressLabel(workout, workoutCategoryInName),
        `${workout.sessions.length} / ${workout.times} sessions`, ...workoutDetails(workout), log].join(" · ")));
    }
  } else {
    const duration = goal.workoutMinutes ? ` · ${goal.workoutMinutes} min each` : "";
    card.append(el("p", `Workouts · ${frame.counts.workouts} / ${goal.workouts} sessions${duration}`));
  }
  if (goal.steps || goal.walkMinutes) {
    const list = el("ul", undefined, "trainer-daily-list");
    for (const day of days) {
      const checks = [goal.steps && (day.steps ? "steps done" : "steps unchecked"),
        goal.walkMinutes && (day.walks ? "walks done" : "walks unchecked")].filter(Boolean);
      list.append(el("li", shortDate.format(dateFrom(day.date)) + " · " + checks.join(" · ")));
    }
    card.append(list);
  }
  return card;
}

function trackCell(value, status, maintenance, breakdown) {
  const cell = el("td");
  cell.append(el("strong", levelProgressLabel(value, status?.levelCount)));
  if (!status) return cell;
  if (maintenance) cell.append(el("small", "Maintenance"));
  if (status.milestone || status.completed) cell.append(el("small", "All levels complete"));
  if (status.milestone) cell.append(el("small", "Milestone"));
  cell.append(el("small", status.plan));
  if (status.checks) cell.append(el("small", status.checks));
  if (breakdown) {
    const details = el("details", undefined, "progress-week");
    details.append(el("summary", "Week breakdown"), breakdown);
    cell.append(details);
  }
  return cell;
}

function section(title, table = false) {
  const card = el("section");
  card.className = "diet-panel progress-section" + (table ? " progress-table" : "");
  card.append(el("h2", title));
  return card;
}

function tableFor(label, columns) {
  const table = el("table");
  table.setAttribute("aria-label", label);
  const head = el("thead");
  const header = el("tr");
  for (const title of columns) {
    const column = el("th", title);
    column.scope = "col";
    header.append(column);
  }
  head.append(header);
  const body = el("tbody");
  table.append(head, body);
  return { table, body };
}

function weekHeader(week) {
  const cell = el("th", dateFormat.format(dateFrom(week)));
  cell.scope = "row";
  return cell;
}

function trackProgress(track, weeks, start, today, workoutCategoryInName) {
  const title = track === "diet" ? "Diet progress" : "Exercise progress";
  const card = section(title, true);
  const rows = weeks.filter(row => row[track] !== undefined);
  if (!rows.length) {
    const text = start && !weeks.length ? `Starts ${dateFormat.format(dateFrom(start))}.` : "No check-ins in this period.";
    card.append(el("p", text));
    return card;
  }
  const { table, body } = tableFor(title + " by week", ["Week of", "Level and check-ins"]);
  const renderWeek = track === "diet" ? dietWeek : exerciseWeek;
  for (const row of rows) {
    const entry = el("tr");
    const date = weekHeader(row.week);
    if (row.maintenanceMilestone) date.append(el("small", "Maintenance milestone"));
    const detail = row[track + "Detail"];
    const current = detail?.days.at(-1)?.date >= today;
    const breakdown = detail && renderWeek(detail, today, current, workoutCategoryInName);
    entry.append(date, trackCell(row[track], row[track + "Status"], row.maintenance, breakdown));
    body.append(entry);
  }
  card.append(table);
  return card;
}

function weightProgress(weeks, startingGrams) {
  const card = section("Weight", true);
  if (startingGrams !== null) card.append(el("p", "Starting weight · " + inKg(startingGrams)));
  const rows = weeks.filter(row => row.grams !== undefined);
  if (!rows.length) return card;
  const { table, body } = tableFor("Weekly weight", ["Week of", "Weight"]);
  for (const row of rows) {
    const entry = el("tr");
    entry.append(weekHeader(row.week), el("td", inKg(row.grams)));
    body.append(entry);
  }
  card.append(table);
  return card;
}

export function calorieHistorySection(reviews) {
  const card = section("Weekly calorie review");
  if (!reviews.length) {
    card.append(el("p", "No calorie reviews in this period."));
    return card;
  }
  for (const [index, { day, estimate, comparison }] of reviews.entries()) {
    if (!estimate) continue;
    const result = el("details");
    result.className = "progress-calorie-week";
    result.open = index === 0;
    result.append(el("summary", `${dateFormat.format(dateFrom(day))} · ${kcal(estimate.calories)} estimated`),
      el("p", "Estimated range · " + estimateRange(estimate)));
    if (comparison) result.append(el("p", comparisonLabel(comparison.status)),
      el("p", "Estimated maintenance · " + kcal(comparison.maintenance) + " per day"));
    result.append(calorieReviewComments(estimate));
    card.append(result);
  }
  return card;
}

export function weeklyProgress(container, endingWeek, { workoutCategoryInName = false } = {}) {
  const range = el("div", undefined, "progress-range");
  const dateLabel = el("p");
  dateLabel.id = "progress-dates";
  dateLabel.setAttribute("aria-live", "polite");
  dateLabel.setAttribute("aria-atomic", "true");

  const earlier = el("button", "Earlier weeks", "account-button");
  earlier.id = "progress-earlier";
  earlier.type = "button";
  const later = el("button", "Later weeks", "account-button");
  later.id = "progress-later";
  later.type = "button";
  const values = el("div", undefined, "progress-sections");
  values.id = "progress-values";
  range.append(earlier, dateLabel, later);
  container.append(range, values);

  let data;
  let page = 0;

  function render() {
    const { starts, weeks, startingGrams, today } = data;
    const pageCount = Math.max(1, Math.ceil(weeks.length / weeksPerPage));
    page = Math.min(page, pageCount - 1);
    const end = weeks.length - page * weeksPerPage;
    const rows = weeks.slice(Math.max(0, end - weeksPerPage), end).reverse();
    const withWeight = startingGrams !== null || weeks.some(row => row.grams !== undefined);

    range.hidden = pageCount === 1;
    earlier.disabled = page + 1 >= pageCount;
    later.disabled = page === 0;
    dateLabel.textContent = rows.length ? dateFormat.formatRange(
      dateFrom(rows.at(-1).week), dateFrom(rows[0].week),
    ) : "";
    values.replaceChildren(trackProgress("diet", rows, starts.diet, today),
      trackProgress("exercise", rows, starts.exercise, today, workoutCategoryInName),
      calorieHistorySection(rows.flatMap(row => row.calories ?? [])),
      ...(withWeight ? [weightProgress(rows, startingGrams)] : []));
  }

  earlier.addEventListener("click", () => { page += 1; render(); });
  later.addEventListener("click", () => { page -= 1; render(); });
  return history => {
    if (!data && endingWeek) {
      const index = history.weeks.findLastIndex(row => row.week <= endingWeek);
      if (index >= 0) page = Math.floor((history.weeks.length - 1 - index) / weeksPerPage);
    }
    data = history;
    render();
  };
}

export function progressPane(pane) {
  const status = pane.querySelector('[role="status"]');
  const error = pane.querySelector('[role="alert"]');
  const timeline = pane.querySelector("#progress-timeline");
  const renderWeeks = weeklyProgress(timeline);
  const celebration = pane.querySelector("#maintenance-celebration");
  const message = celebration.querySelector("#maintenance-message");
  let portrait = celebration.querySelector("img");
  const retry = pane.querySelector("#progress-retry");
  let loading = false;

  function renderCelebration(milestone) {
    celebration.hidden = !milestone;
    if (!milestone) return;
    const team = celebrationTeams[milestone.team];
    const photo = team?.photo ?? milestone.photo;
    portrait = renderCoachPhoto(portrait, photo, team?.alt ?? milestone.coachName ?? "Your coach");
    celebration.classList.toggle("maintenance-celebration-with-photo", Boolean(photo));
    message.textContent = team?.message ?? "You met every Diet and Exercise level. Take a moment to appreciate the work you put in.";
  }

  async function load() {
    if (loading) return;
    loading = true;
    status.hidden = false;
    error.hidden = retry.hidden = true;
    try {
      const response = await fetch("/api/progress");
      if (response.status === 401) {
        location.replace("/");
        return;
      }
      if (!response.ok) throw new Error("Couldn’t load your progress. Please try again.");
      const data = await response.json();
      renderCelebration(data.celebration);
      renderWeeks(data);
      timeline.hidden = false;
    } catch (problem) {
      error.textContent = problem instanceof TypeError ? "Couldn’t connect. Please try again." : "Couldn’t load your progress. Please try again.";
      error.hidden = retry.hidden = false;
    } finally {
      loading = false;
      status.hidden = true;
    }
  }

  retry.addEventListener("click", load);
  return load;
}
