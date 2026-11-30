import { adjacentMonth, renderMondayCalendar } from "./monday-calendar.js";
import { weeklyProgress, workoutCategories, workoutDetails } from "./progress.js";

const view = document.body.dataset.view;
const content = document.querySelector("#trainer-content");
const { message, showError, run } = feedback(
  document.querySelector("#trainer-status"), document.querySelector("#trainer-error"),
);
const page = new URL(location.href);
const dateFormat = new Intl.DateTimeFormat("en-MY", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const fullDay = new Intl.DateTimeFormat("en-MY", {
  weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const shortDate = new Intl.DateTimeFormat("en-MY", { day: "numeric", month: "short", timeZone: "UTC" });
const date = (value, format = dateFormat) => format.format(new Date(value + "T00:00:00Z"));
const kg = grams => (grams / 1000).toLocaleString("en-MY", { maximumFractionDigits: 3 }) + " kg";
const makeId = () => crypto.randomUUID();

function el(tag, text, className = "") {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function panel(title, className = "diet-panel trainer-panel") {
  const section = el("section", undefined, className);
  if (title) section.append(el("h2", title));
  return section;
}

function link(text, href, className = "") {
  const anchor = el("a", text, className);
  anchor.href = href;
  return anchor;
}

function btn(text, action, className = "account-button") {
  const button = el("button", text, className);
  button.type = "button";
  button.addEventListener("click", action);
  return button;
}

function saveButton(text) {
  const button = el("button", text, "button");
  button.type = "submit";
  return button;
}

function label(text, input) {
  const node = el("label", text, "trainer-field");
  node.append(input);
  return node;
}

function field(value, attrs = {}) {
  const input = el("input");
  Object.assign(input, attrs, { value });
  return input;
}

function feedback(notice, errorMessage) {
  function message(text = "") {
    notice.textContent = text;
    notice.hidden = !text;
  }

  function showError(text = "") {
    errorMessage.textContent = text;
    errorMessage.hidden = !text;
  }

  async function run(label, task, control) {
    if (control?.disabled) return false;
    if (control) control.disabled = true;
    showError();
    message(label);
    try {
      await task();
      if (notice.textContent === label) message("");
      return true;
    } catch (error) {
      message("");
      showError(error instanceof TypeError ? "Couldn’t connect. Please try again." : error.message);
      return false;
    } finally {
      if (control) control.disabled = false;
    }
  }

  return { message, showError, run };
}

async function api(path, options) {
  const response = await fetch(path, options);
  if (response.status === 401) {
    location.replace("/");
    throw new Error("Sign in to continue.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.error || "Couldn’t complete that request. Please try again."), {
    status: response.status,
  });
  return body;
}

function post(path, data) {
  return api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
}

function studentUrl(student, tab, week) {
  const params = new URLSearchParams({ student });
  if (tab) params.set("tab", tab);
  if (week) params.set("week", week);
  return "/coach?" + params;
}

function navigation(items) {
  const nav = document.querySelector("#trainer-nav");
  nav.replaceChildren(...items.map(([text, url, current]) => {
    const anchor = link(text, url);
    if (current) anchor.setAttribute("aria-current", "page");
    return anchor;
  }));
  nav.hidden = false;
}

function coachProfileCard(profile, linked = false) {
  const card = panel(profile.name);
  if (profile.cv) {
    card.append(link("Download coach CV (PDF)", profile.cv, "account-button"));
  } else if (linked) {
    card.append(el("p", "No CV uploaded yet.", "trainer-hint"));
  }
  if (profile.photos[0]) {
    const image = el("img", undefined, "trainer-portrait");
    image.src = profile.photos[0];
    image.alt = profile.name;
    card.append(image);
  }
  return card;
}

function coachTeamCard(info, pane) {
  const card = panel("Steady coach team");
  const form = el("form", undefined, "trainer-form");
  const choices = el("fieldset", undefined, "coach-team-choices");
  const options = el("div");
  for (const [team, name] of [["oppa", "Oppa coaches"], ["noona", "Noona coaches"]]) {
    const input = field(team, { type: "radio", name: "coachTeam", checked: team === info.coachTeam, required: true });
    const option = el("label");
    option.append(input, name);
    options.append(option);
  }
  choices.append(el("legend", "Choose a team"), options);
  const save = saveButton("Save team");
  form.append(choices, save);
  form.addEventListener("submit", event => {
    event.preventDefault();
    const coachTeam = form.elements.coachTeam.value;
    pane.run("Saving your team…", async () => {
      try {
        const saved = await post("/api/account/coach-team", { coachTeam });
        pane.saveCoachTeam(info, saved.coachTeam);
        pane.message("Coach team saved.");
      } catch (error) {
        if (error.status !== 409) throw error;
        pane.showCoaches(await api("/api/trainer"));
      }
    }, save);
  });
  card.append(form);
  return card;
}

function studentLinkPage(info, pane) {
  const { content, message, run } = pane;
  content.replaceChildren();
  if (info.returnMonday) content.append(el("p", `Your Steady plans resume on ${date(info.returnMonday)}.`, "trainer-hint"));
  if (info.profile) {
    const card = coachProfileCard(info.profile, true);
    if (info.studentName) card.append(el("p", `Student: ${info.studentName}`));
    if (info.scheduledMonday) card.append(el("p", `Coach plan changes are scheduled for Monday, ${date(info.scheduledMonday)}.`));
    const dialog = el("dialog", undefined, "account-dialog");
    dialog.append(el("h2", "Unlink your coach?"),
      el("p", "Your coach will lose access to your progress immediately. Any active custom plan will return to your previous Steady level next Monday."));
    const actions = el("div", undefined, "diet-reset-actions");
    const confirm = btn("Unlink coach", () => run("Unlinking coach…", async () => {
      const result = await post("/api/trainer", { action: "disconnect", linkId: info.linkId });
      dialog.close();
      pane.showCoaches(result);
      content.querySelector("input:checked")?.focus();
      message("Coach unlinked.");
    }, confirm), "button");
    actions.append(btn("Cancel", () => dialog.close()), confirm);
    dialog.append(actions);
    card.append(btn("Unlink coach", () => dialog.showModal()), dialog);
    content.append(card);
    return;
  }
  const card = panel("Link a personal coach");
  const form = el("form", undefined, "trainer-form");
  const code = field("", {
    required: true, minLength: 6, maxLength: 6, pattern: "[A-Za-z0-9]{6}", autocapitalize: "characters", spellcheck: false,
  });
  code.autocomplete = "off";
  const previewButton = saveButton("Find coach");
  const preview = el("div");
  form.append(label("Coach invite code", code), previewButton);
  code.addEventListener("input", () => preview.replaceChildren());
  form.addEventListener("submit", event => {
    event.preventDefault();
    const invite = code.value.toUpperCase();
    run("Finding coach…", async () => {
      const result = await post("/api/trainer", { action: "preview", code: invite });
      if (code.value.toUpperCase() !== invite) return;
      const profile = coachProfileCard(result.profile);
      profile.append(el("p", "Linking lets this coach see your progress and weight history and customise your plans."));
      const confirm = btn("Link coach", () => run("Linking coach…", async () => {
        pane.showCoaches(await post("/api/trainer", { action: "link", code: invite }));
        const linkedName = content.querySelector("h2");
        linkedName.tabIndex = -1;
        linkedName.focus();
        message("Coach linked.");
      }, confirm), "button");
      profile.append(confirm);
      preview.replaceChildren(profile);
    }, previewButton);
  });
  card.append(form);
  content.append(coachTeamCard(info, pane), card, preview);
}

function weightTrend(entries, edit, editableWeek) {
  const card = panel("Weight history");
  const ordered = [...entries].sort((a, b) => a.period === "start" ? -1 :
    b.period === "start" ? 1 : a.period.localeCompare(b.period));
  if (!ordered.length) {
    card.append(el("p", "No weights recorded yet."));
    return card;
  }
  const first = ordered[0];
  const latest = ordered.at(-1);
  const change = latest.grams - first.grams;
  card.append(el("p", ordered.length > 1
    ? `${kg(latest.grams)} latest · ${change > 0 ? "+" : change < 0 ? "−" : ""}${kg(Math.abs(change))} since first entry`
    : `${kg(latest.grams)} recorded`, "trainer-weight-summary"));
  if (ordered.length > 1) {
    const chart = el("canvas", undefined, "weight-chart");
    chart.setAttribute("role", "img");
    chart.setAttribute("aria-label", `Weight trend from ${kg(first.grams)} to ${kg(latest.grams)}`);
    chart.width = 740;
    chart.height = 186;
    const ctx = chart.getContext("2d");
    if (ctx) {
      const low = ordered.reduce((n, row) => Math.min(n, row.grams), Infinity);
      const high = ordered.reduce((n, row) => Math.max(n, row.grams), -Infinity);
      const range = Math.max(1000, high - low);
      const dated = ordered.filter(row => row.period !== "start");
      const time = row => Date.parse(row.period + "T00:00:00Z");
      const start = time(dated[0]) - (first.period === "start" ? 604800000 : 0);
      const span = Math.max(604800000, time(dated.at(-1)) - start);
      const points = ordered.map(row => ({
        x: 16 + 708 * ((row.period === "start" ? start : time(row)) - start) / span,
        y: 153 - (row.grams - low) / range * 116,
      }));
      ctx.strokeStyle = "#657553";
      ctx.lineWidth = 4;
      ctx.beginPath();
      points.forEach(({ x, y }, index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
      ctx.stroke();
      ctx.fillStyle = "#465338";
      for (const { x, y } of points) {
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, 2 * Math.PI);
        ctx.fill();
      }
      card.append(chart);
    }
  }
  const list = el("ul", undefined, "trainer-weight-list");
  for (const item of [...ordered].reverse()) {
    const row = el("li");
    row.append(el("span", item.period === "start" ? "Starting weight" : "Week of " + date(item.period)),
      el("strong", kg(item.grams)));
    if (edit && (item.period === "start" || editableWeek(item.period))) {
      row.append(btn("Edit", () => edit(item), "account-button"));
    }
    list.append(row);
  }
  card.append(list);
  return card;
}

function weightPage(data, pane, selected = data.latestWeek) {
  const { content, message, run } = pane;
  const form = el("form", undefined, "trainer-form");
  const period = el("select");
  const weeklyOption = new Option("Weekly weigh-in", "week");
  weeklyOption.disabled = !data.latestWeek;
  period.append(weeklyOption, new Option("Starting weight", "start"));
  period.value = selected === "start" || !data.latestWeek ? "start" : "week";

  const firstMonday = data.firstWeek;
  const editableWeek = value => data.latestWeek && firstMonday && value >= firstMonday && value <= data.latestWeek;
  let week = selected && selected !== "start" && editableWeek(selected) ? selected : data.latestWeek;
  let month = week?.slice(0, 7);
  const calendar = el("fieldset", undefined, "diet-calendar");
  calendar.append(el("legend", "Week beginning Monday"));
  const navigation = el("div", undefined, "diet-calendar-navigation");
  const previous = btn("Previous", () => moveMonth(-1));
  previous.setAttribute("aria-label", "Previous month");
  const next = btn("Next", () => moveMonth(1));
  next.setAttribute("aria-label", "Next month");
  const title = el("p");
  title.setAttribute("aria-live", "polite");
  navigation.append(previous, title, next);
  const weekdays = el("div", undefined, "diet-calendar-grid diet-calendar-weekdays");
  weekdays.setAttribute("aria-hidden", "true");
  weekdays.append(...["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(day => el("span", day)));
  const days = el("div", undefined, "diet-calendar-grid");
  days.setAttribute("role", "group");
  days.setAttribute("aria-label", "Weight calendar dates");
  const selection = el("p", undefined, "diet-calendar-selection");
  selection.setAttribute("aria-live", "polite");
  calendar.append(navigation, weekdays, days, selection);

  const weight = field("", { type: "number", min: "1", max: "1000", step: "0.001", required: true });
  weight.inputMode = "decimal";
  const submit = saveButton("Save weight");
  const remove = btn("Remove entry", () => save(null, remove));
  const key = () => period.value === "start" ? "start" : week;

  function showCalendar() {
    if (!month) return;
    previous.disabled = month <= firstMonday.slice(0, 7);
    next.disabled = month >= data.latestWeek.slice(0, 7);
    renderMondayCalendar({ month, first: firstMonday, last: data.latestWeek, selected: week, title, days });
  }

  function moveMonth(offset) {
    month = adjacentMonth(month, offset);
    showCalendar();
  }

  function refreshInput() {
    calendar.hidden = period.value === "start";
    selection.textContent = week ? "Selected " + date(week) : "";
    const entry = data.entries.find(item => item.period === key());
    weight.value = entry ? entry.grams / 1000 : "";
    remove.hidden = !entry;
  }

  function edit(entry) {
    period.value = entry.period === "start" ? "start" : "week";
    if (period.value === "week") {
      week = entry.period;
      month = week.slice(0, 7);
      showCalendar();
    }
    refreshInput();
    weight.focus();
  }

  function save(value, control) {
    const selected = key();
    if (!selected) return;
    run("Saving weight…", async () => {
      weightPage(await post("/api/weight", { period: selected, weight: value }), pane, selected);
      message(value === null ? "Weight entry removed." : "Weight saved.");
    }, control);
  }

  days.addEventListener("click", event => {
    const button = event.target.closest("button:not(:disabled)[data-date]");
    if (!button) return;
    week = button.dataset.date;
    days.querySelectorAll("[data-date]").forEach(day => {
      day.setAttribute("aria-pressed", String(day === button));
    });
    refreshInput();
  });
  period.addEventListener("change", refreshInput);
  form.addEventListener("submit", event => { event.preventDefault(); save(weight.valueAsNumber, submit); });
  form.append(label("Entry type", period), calendar, label("Weight in kg", weight), submit, remove);
  const card = panel("Log weight");
  card.append(el("p", data.latestWeek ? "Choose a Monday from your plan start through this week."
    : "Weekly weigh-ins open on your plan start date. You can add your starting weight now."), form);
  content.replaceChildren(card, weightTrend(data.entries, edit, editableWeek));
  showCalendar();
  refreshInput();
  pane.selectStartingWeight = () => {
    if (period.value === "start") return;
    period.value = "start";
    refreshInput();
  };
}

export function studentPane(section, type, updateCoachTeam, updateCoachLink) {
  let coachInfo;
  const pane = {
    content: section.querySelector(".dashboard-pane-content"),
    ...feedback(section.querySelector('[role="status"]'), section.querySelector('[role="alert"]')),
    saveCoachTeam(info, team) {
      info.coachTeam = team;
      coachInfo = { ...coachInfo, coachTeam: team };
      updateCoachTeam(team);
    },
    showCoaches(info) {
      updateCoachTeam(info.coachTeam);
      updateCoachLink(Boolean(info.profile));
      const previous = coachInfo;
      if (previous && !previous.profile && !info.profile &&
          previous.coachTeam === info.coachTeam && previous.returnMonday === info.returnMonday) return;
      coachInfo = info;
      studentLinkPage(info, pane);
    },
  };
  const retry = section.querySelector("button");
  const weight = type === "weight";
  let loaded = false;
  let loading = false;
  let starting = false;
  let weekRange;

  async function load() {
    loading = true;
    retry.hidden = true;
    loaded = await pane.run("Loading…", async () => {
      const previousCoach = coachInfo;
      const data = await api(weight ? "/api/weight" : "/api/trainer");
      if (weight) {
        const range = `${data.firstWeek}/${data.latestWeek}`;
        if (!loaded || weekRange !== range) weightPage(data, pane, starting ? "start" : data.latestWeek);
        weekRange = range;
      } else if (coachInfo === previousCoach) {
        pane.showCoaches(data);
      }
    });
    loading = false;
    retry.hidden = loaded;
  }

  retry.addEventListener("click", load);
  return start => {
    starting = start;
    if (starting) pane.selectStartingWeight?.();
    if (!loading) load();
  };
}

function freshLevel(track, stepDays = 6) {
  return track === "diet" ? { id: makeId(), threshold: 80, rules: [] } :
    { id: makeId(), steps: 0, stepDays, walkMinutes: 0, walkTarget: 80, workouts: [] };
}

function planEditor(track, initial, opts) {
  const levels = structuredClone(initial);
  const form = el("form", undefined, "level-editor trainer-editor");
  const blocks = el("div", undefined, "trainer-levels");
  const isDiet = track === "diet";
  const isLibrary = opts.startingLevel === undefined;
  let startingLevel = opts.startingLevel ?? "";
  let uploadingPhotos = false;
  const submit = saveButton(opts.saveLabel ?? (isLibrary ? "Save plan" : "Apply plan"));
  const starting = el("select");
  const announcement = el("p", undefined, "visually-hidden");
  announcement.setAttribute("role", "status");
  starting.addEventListener("change", () => { startingLevel = starting.value; });
  function showStartingLevel() {
    if (isLibrary) return;
    starting.replaceChildren(new Option(opts.canContinue ? "Continue from the current level" : "Choose a starting level", ""));
    levels.forEach((level, i) => starting.add(new Option("Level " + (i + 1), level.id)));
    starting.value = levels.some(level => level.id === startingLevel) ? startingLevel : "";
    starting.required = !opts.canContinue;
  }

  function moveRule(source, index, destination, at) {
    if (source !== destination && destination.rules.length >= 20) {
      showError("A level can have up to 20 rules.");
      return;
    }
    const [rule] = source.rules.splice(index, 1);
    if (source === destination && index < at) at -= 1;
    destination.rules.splice(at, 0, rule);
    draw();
    blocks.querySelector(`[data-rule="${rule.code}"] textarea`)?.focus();
    announcement.textContent = `Moved rule to Level ${levels.indexOf(destination) + 1}.`;
  }

  function ruleRow(level, i, rule) {
    const row = el("div", undefined, "trainer-rule");
    row.dataset.rule = rule.code;
    const text = el("textarea");
    Object.assign(text, { rows: 2, maxLength: 180, required: true, value: rule.text });
    text.addEventListener("input", () => { rule.text = text.value; });
    const controls = el("div", undefined, "trainer-row-actions");
    if (i > 0) controls.append(btn("Move up", () => moveRule(level, i, level, i - 1)));
    if (i < level.rules.length - 1) controls.append(btn("Move down", () => moveRule(level, i, level, i + 2)));
    if (levels.length > 1) {
      const destination = el("select");
      destination.setAttribute("aria-label", `Move rule ${i + 1} to a different level`);
      destination.append(new Option("Move to level…", ""));
      levels.forEach((other, index) => { if (other !== level) destination.add(new Option("Level " + (index + 1), other.id)); });
      destination.addEventListener("change", () => {
        const target = levels.find(other => other.id === destination.value);
        if (target) moveRule(level, i, target, target.rules.length);
      });
      controls.append(destination);
    }
    controls.append(btn("Remove rule", () => { level.rules.splice(i, 1); draw(); }));
    row.append(label(`Rule ${i + 1}`, text), controls);
    return row;
  }

  function number(labelText, obj, key, min, max, optional = false) {
    const input = field(optional && !obj[key] ? "" : obj[key] ?? "", {
      type: "number", min: String(min), max: String(max), step: "1", required: !optional,
    });
    input.addEventListener("input", () => { obj[key] = input.valueAsNumber || 0; });
    return label(labelText, input);
  }

  function workoutPhotos(workout) {
    const section = el("div", undefined, "workout-photo-editor");
    const photos = workout.photos ?? [];
    const media = `/api/trainer-media/${opts.trainerId}/workout`;
    const gallery = el("div", undefined, "workout-photos");
    for (const [index, id] of photos.entries()) {
      const entry = el("div");
      const image = el("img");
      image.src = `${media}-${id}`;
      image.alt = `Exercise photo ${index + 1}`;
      image.loading = "lazy";
      entry.append(image, btn(`Remove photo ${index + 1}`, () => {
        workout.photos = photos.filter(photo => photo !== id);
        draw();
      }));
      gallery.append(entry);
    }
    section.append(el("p", `Exercise photos · ${photos.length}/4${opts.completeWorkout ? " (at least one required)" : ""}`), gallery);
    if (photos.length === 4) return section;

    const picker = field("", { type: "file", accept: "image/jpeg,image/png,image/webp", multiple: true });
    const status = el("p", "", "trainer-hint");
    status.setAttribute("role", "status");
    status.hidden = true;
    picker.addEventListener("change", () => {
      const files = [...picker.files];
      if (submit.disabled) {
        picker.value = "";
        return;
      }
      if (uploadingPhotos || !files.length) return;
      if (files.length > 4 - photos.length) {
        picker.value = "";
        showError("You can attach up to four photos per workout.");
        return;
      }
      if (files.some(file => file.size > 5 * 1024 * 1024)) {
        picker.value = "";
        showError("Each exercise photo must be 5 MB or smaller.");
        return;
      }
      run("", async () => {
        uploadingPhotos = true;
        const controls = [...form.querySelectorAll("button:enabled, input:enabled, select:enabled, textarea:enabled")];
        controls.forEach(control => { control.disabled = true; });
        status.hidden = false;
        try {
          for (const [index, file] of files.entries()) {
            status.textContent = `Uploading photo ${index + 1} of ${files.length}…`;
            const { id } = await api(media, { method: "POST", body: file });
            (workout.photos ??= []).push(id);
          }
          message("Photos attached to the draft.");
        } finally {
          controls.forEach(control => { control.disabled = false; });
          uploadingPhotos = false;
          draw();
        }
      });
    });
    section.append(label("Add exercise photos", picker), status);
    return section;
  }

  function workoutFields(level, index, workout) {
    const card = el("fieldset", undefined, "trainer-workout-editor");
    card.append(el("legend", `Workout ${index + 1}`));
    const name = field(workout.name, { required: true, maxLength: 100 });
    name.addEventListener("input", () => { workout.name = name.value; });
    const url = field(workout.link, { type: "url", maxLength: 2000, placeholder: "https://…", required: Boolean(opts.completeWorkout) });
    url.addEventListener("input", () => { workout.link = url.value; });
    const instructions = el("textarea");
    Object.assign(instructions, { rows: 3, maxLength: 2000, value: workout.instructions, required: Boolean(opts.completeWorkout) });
    instructions.addEventListener("input", () => { workout.instructions = instructions.value; });
    const category = el("select");
    category.required = true;
    category.add(new Option("Choose a category", ""));
    for (const [value, name] of Object.entries(workoutCategories)) category.add(new Option(name, value));
    category.value = workout.category ?? "";
    const fieldsGroup = el("fieldset", undefined, "trainer-workout-details");
    const grid = el("div", undefined, "level-goals");
    const sessions = number("Sessions per week", workout, "times", 1, opts.maxWorkoutSessions ?? Math.max(30, workout.times));
    const previousDetails = el("p", "", "trainer-hint");
    function showMeasures() {
      const details = workoutDetails(workout);
      fieldsGroup.hidden = fieldsGroup.disabled = !category.value;
      previousDetails.hidden = Boolean(category.value) || !details.length;
      previousDetails.textContent = details.length ? "Saved details · " + details.join(" · ") : "";
      const fields = [];
      if (category.value === "cardio") fields.push(number("Minutes per session", workout, "minutes", 1, 1440));
      if (category.value === "strength") fields.push(number("Reps per set", workout, "reps", 1, 10000),
        number("Sets per session", workout, "sets", 1, 10000));
      grid.replaceChildren(...fields, sessions);
    }
    category.addEventListener("change", () => {
      workout.category = category.value || undefined;
      showMeasures();
    });
    showMeasures();
    const optional = opts.completeWorkout ? "" : " (optional)";
    fieldsGroup.append(label("Workout name", name), grid, label("Workout link" + optional, url),
      label("Instructions" + optional, instructions), workoutPhotos(workout));
    card.append(label("Workout category", category), previousDetails, fieldsGroup,
      btn("Remove workout", () => { level.workouts.splice(index, 1); draw(); }));
    return card;
  }

  function draw() {
    blocks.replaceChildren(...levels.map((level, index) => {
      const group = el("fieldset", undefined, "diet-panel trainer-level");
      group.append(el("legend", "Level " + (index + 1)));
      if (isDiet) {
        group.append(number("Weekly pass target (%)", level, "threshold", 1, 100), ...level.rules.map((rule, i) => ruleRow(level, i, rule)));
        if (level.rules.length < 20) group.append(btn("Add rule", () => {
          const code = makeId();
          level.rules.push({ code, text: "" });
          draw();
          blocks.querySelector(`[data-rule="${code}"] textarea`)?.focus();
        }));
      } else {
        const daily = el("section", undefined, "trainer-exercise-section");
        level.stepDays ??= Math.ceil(7 * (level.stepTarget ?? 80) / 100);
        const steps = number("Steps per day (optional)", level, "steps", 1, 100000, true);
        const goalDays = number("Days per week to meet step goal", level, "stepDays", 1, 7);
        const goalDaysInput = goalDays.querySelector("input");
        goalDaysInput.disabled = !level.steps;
        steps.addEventListener("input", () => {
          if (!level.steps && !goalDaysInput.validity.valid) {
            level.stepDays = opts.fixedLevels ? 7 : 6;
            goalDaysInput.value = String(level.stepDays);
          }
          goalDaysInput.disabled = !level.steps;
        });
        daily.append(el("h3", isLibrary ? "Daily steps" : "Daily activity"), steps, goalDays);
        if (!isLibrary) daily.append(number("Minutes after each meal (optional)", level, "walkMinutes", 1, 1440, true),
          number("Walk goal days (%)", level, "walkTarget", 1, 100));
        const workouts = el("section", undefined, "trainer-exercise-section");
        workouts.append(el("h3", "Workouts"), ...level.workouts.map((workout, i) => workoutFields(level, i, workout)));
        if (level.workouts.length < 16) workouts.append(btn("Add workout", () => {
          level.workouts.push({ id: makeId(), name: "", times: 1, link: "", instructions: "" });
          draw();
        }));
        group.append(daily, workouts);
      }
      const actions = el("div", undefined, "trainer-row-actions");
      if (levels.length < 20 && (!opts.fixedLevels || index < levels.length - 1)) actions.append(btn("Insert level after", () => {
        const added = freshLevel(track, opts.fixedLevels ? 7 : 6);
        if (opts.fixedLevels) {
          const used = new Set(levels.map(level => level.id));
          added.id = Array.from({ length: 20 }, (_, i) => String(i + 1)).find(id => !used.has(id));
        }
        levels.splice(index + 1, 0, added);
        draw();
      }));
      if (levels.length > 1 && !opts.fixedLevels?.has(level.id)) actions.append(btn(opts.fixedLevels ? "Cancel insertion" : "Remove level", () => {
        levels.splice(index, 1);
        draw();
      }));
      group.append(actions);
      return group;
    }));
    showStartingLevel();
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (uploadingPhotos) return;
    run("Saving plan…", async () => {
      if (opts.completeWorkout) {
        for (const [index, level] of levels.entries()) {
          if (!level.steps && !level.workouts.length) throw new Error(`Add a step goal or workout to Level ${index + 1}.`);
          const workout = level.workouts.findIndex(entry => !entry.photos?.length);
          if (workout >= 0) throw new Error(`Add at least one photo to Level ${index + 1}, workout ${workout + 1}.`);
        }
      }
      await opts.save(levels, starting.value);
    }, submit);
  });
  form.append(blocks, announcement);
  if (!isLibrary) form.append(label("Starting level", starting));
  form.append(submit);
  draw();
  return { form, use(levelsToUse, startAt) {
    if (uploadingPhotos || submit.disabled) throw new Error("Wait for the current action to finish.");
    levels.splice(0, levels.length, ...structuredClone(levelsToUse));
    if (startAt !== undefined) startingLevel = startAt;
    draw();
  } };
}

async function adminExercisePage() {
  const path = "/admin/levels?type=exercise";
  const endpoint = path + "&editor=json";
  const { week, revision, levels } = await api(endpoint);
  const { form } = planEditor("exercise", levels, {
    trainerId: "oppa",
    fixedLevels: new Set(levels.map(level => level.id)),
    maxWorkoutSessions: 100,
    saveLabel: "Save exercise levels",
    save: async updated => {
      await post(endpoint, { week, revision, levels: updated });
      location.replace(path + "&status=saved");
    },
  });
  content.replaceChildren(form);
}

function planListUrl(track) {
  return "/coach?tab=" + track + "-plans";
}

function editorUrl(track, id) {
  return planListUrl(track) + "&plan=" + encodeURIComponent(id);
}

function readLibraryPlan(track, id) {
  return api("/api/trainer?" + new URLSearchParams({ track, "saved-plan": id }));
}

function planLevelsView(track, levels, trainerId) {
  const content = document.createDocumentFragment();
  for (const [index, level] of levels.entries()) {
    const group = el("section", undefined, "coach-plan-level");
    group.append(el("h3", `Level ${index + 1}`));
    const list = el("ul");
    if (track === "diet") {
      group.append(el("p", `${level.threshold}% weekly target · Rules carry forward`));
      level.rules.forEach(rule => list.append(el("li", rule.text)));
    } else {
      if (level.steps) {
        const days = level.stepDays ?? Math.ceil(7 * (level.stepTarget ?? 80) / 100);
        group.append(el("p", `${level.steps.toLocaleString("en-MY")} steps a day · ${days} days per week`));
      }
      if (level.walkMinutes) group.append(el("p", `${level.walkMinutes} min walk after meals`));
      for (const workout of level.workouts) {
        const specs = [workoutCategories[workout.category], ...workoutDetails(workout), `${workout.times} sessions per week`].filter(Boolean);
        const item = el("li", `${workout.name} · ${specs.join(" · ")}`);
        if (workout.instructions) item.append(el("p", workout.instructions));
        if (workout.link) item.append(link("Workout link", workout.link));
        if (trainerId && workout.photos?.length) {
          const gallery = el("div", undefined, "workout-photos");
          for (const [index, id] of workout.photos.entries()) {
            const image = el("img");
            image.src = `/api/trainer-media/${trainerId}/workout-${id}`;
            image.alt = `${workout.name} photo ${index + 1}`;
            image.loading = "lazy";
            gallery.append(image);
          }
          item.append(gallery);
        }
        list.append(item);
      }
    }
    if (list.children.length) group.append(list);
    content.append(group);
  }
  return content;
}

function defaultPlanReference(track, levels, use) {
  const details = el("details", undefined, "diet-panel trainer-panel");
  details.append(el("summary", `View default ${track} plan`), planLevelsView(track, levels), btn("Copy into editor", use));
  return details;
}

function removePlanControl(track, plan, onRemove) {
  const box = el("div");
  const dialog = el("dialog", undefined, "account-dialog");
  const title = el("h2", "Remove this plan?");
  title.id = "remove-plan-" + plan.id;
  dialog.setAttribute("aria-labelledby", title.id);
  const failure = el("p", undefined, "diet-error");
  failure.setAttribute("role", "alert");
  failure.hidden = true;
  dialog.append(title, el("p", `Remove “${plan.name}” from your saved plans? Student copies will stay in place.`), failure);
  const actions = el("div", undefined, "diet-reset-actions");
  const confirm = btn("Remove plan", async () => {
    confirm.disabled = true;
    cancel.disabled = true;
    failure.hidden = true;
    try {
      await post("/api/trainer", { action: "delete-library-plan", track, plan: plan.id, revision: plan.revision });
      dialog.close();
      onRemove();
    } catch (error) {
      failure.textContent = error.message;
      failure.hidden = false;
    } finally {
      confirm.disabled = cancel.disabled = false;
    }
  }, "button");
  const cancel = btn("Cancel", () => dialog.close());
  cancel.autofocus = true;
  actions.append(cancel, confirm);
  dialog.addEventListener("cancel", event => { if (confirm.disabled) event.preventDefault(); });
  dialog.append(actions);
  const remove = btn("Remove plan", () => {
    failure.hidden = true;
    dialog.showModal();
  });
  remove.setAttribute("aria-haspopup", "dialog");
  remove.setAttribute("aria-label", `Remove plan ${plan.name}`);
  box.append(remove, dialog);
  return box;
}

function savedPlanList(track, plans) {
  const card = panel(`Saved ${track} plans`);
  const list = el("ul", undefined, "trainer-student-list");
  const empty = el("p", `Create a ${track} plan to apply to your students.`);
  empty.hidden = Boolean(plans.length);
  const create = link(`New ${track} plan`, editorUrl(track, "new"), "button");
  for (const plan of plans) {
    const item = el("li", undefined, "saved-plan-row");
    const details = el("div");
    const count = plan.studentCount ?? 0;
    details.append(link(plan.name, editorUrl(track, plan.id)),
      el("small", `${count} linked ${count === 1 ? "student" : "students"}`));
    item.append(details, removePlanControl(track, plan, () => {
      item.remove();
      empty.hidden = Boolean(list.children.length);
      (list.querySelector("a") ?? create).focus();
      message(`${plan.name} removed.`);
    }));
    list.append(item);
  }
  card.append(list, empty, create);
  return card;
}

function showSavedLibraryPlan(track, plan, trainerId, fromStudent, focus = false, editing = false) {
  const heading = el("h2", plan.name);
  heading.tabIndex = -1;
  const actions = el("div", undefined, "trainer-row-actions");
  const reference = panel();
  reference.append(planLevelsView(track, plan.levels, trainerId));
  const editArea = el("section", undefined, "student-plan-edit");
  editArea.id = "saved-plan-editor";
  editArea.hidden = true;
  const name = field(plan.name, { required: true, maxLength: 80 });
  const { form } = planEditor(track, plan.levels, {
    trainerId, completeWorkout: track === "exercise",
    save: async levels => {
      const updated = await post("/api/trainer", { action: "save-library-plan", track, plan: plan.id,
        revision: plan.revision, name: name.value, levels });
      showSavedLibraryPlan(track, { ...plan, ...updated, name: name.value.trim(), levels }, trainerId, fromStudent, true);
      const count = updated.updatedStudents;
      message(count ? `Plan saved. Changes apply to ${count} ${count === 1 ? "student" : "students"} on ${date(updated.effectiveWeek, fullDay)}.` : "Plan saved.");
    },
  });
  form.prepend(label("Plan name", name));
  function openEditor() {
    reference.hidden = true;
    editArea.hidden = false;
    edit.setAttribute("aria-expanded", "true");
    edit.hidden = true;
    name.focus();
  }
  const edit = btn("Edit plan", openEditor);
  edit.setAttribute("aria-controls", editArea.id);
  edit.setAttribute("aria-expanded", "false");
  const close = btn("Close editor", () => {
    showSavedLibraryPlan(track, plan, trainerId, fromStudent);
    content.querySelector('[aria-controls="saved-plan-editor"]').focus();
  });
  editArea.append(el("p", "Saved changes take effect the following Monday for students assigned to this plan."), close, form);
  actions.append(edit, removePlanControl(track, plan, () => location.replace(planListUrl(track) + "&deleted=1")));
  const back = fromStudent ? link("Back to student’s plan", studentUrl(fromStudent, track))
    : link(`Back to ${track} plans`, planListUrl(track));
  content.replaceChildren(back, heading, actions, reference, editArea);
  if (editing) openEditor();
  else if (focus) heading.focus();
}

async function assignedPlanSheet(home, track, student) {
  const data = await api("/api/trainer?" + new URLSearchParams({ student }));
  const draft = data[track];
  const back = link("Back to student’s plan", studentUrl(student, track));
  if (!draft.levels) {
    content.replaceChildren(back, el("p", "This assigned plan is unavailable."));
    return;
  }
  if (home.savedPlans[track].some(plan => plan.id === draft.sourcePlanId)) {
    location.replace(studentPlanEditorUrl(track, student, draft.sourcePlanId));
    return;
  }
  const name = draft.planName || `Assigned ${track} plan`;
  const who = data.greetingName || data.username;
  const effective = date(data.firstMonday, fullDay);
  const { form } = planEditor(track, draft.levels, {
    trainerId: home.profile.id,
    startingLevel: draft.startingLevel ?? "",
    canContinue: draft.canContinue,
    saveLabel: "Save plan changes",
    save: async (levels, startingLevel) => {
      await post("/api/trainer", { action: "save-plan", student, track,
        levels, startingLevel, revision: draft.revision, week: data.firstMonday });
      await assignedPlanSheet(home, track, student);
      message(`Plan saved for ${who}. Changes take effect ${effective}.`);
    },
  });
  content.replaceChildren(back, el("h2", name), el("p", `Assigned to ${who}. Changes take effect ${effective}.`), form);
}

function studentPlanEditorUrl(track, student, savedId) {
  const params = new URLSearchParams(savedId ? { fromStudent: student, edit: "1" } : { assignedStudent: student });
  const base = savedId ? editorUrl(track, savedId) : planListUrl(track);
  return base + "&" + params;
}

async function coachPlansPage(home, track) {
  const assignedStudent = page.searchParams.get("assignedStudent");
  if (assignedStudent) return assignedPlanSheet(home, track, assignedStudent);
  const selected = page.searchParams.get("plan") ?? page.searchParams.get("template");
  if (!selected) {
    content.replaceChildren(savedPlanList(track, home.savedPlans[track]));
    if (page.searchParams.has("deleted")) message("Plan removed.");
    return;
  }
  const trainerId = home.profile.id;
  if (selected !== "new") {
    showSavedLibraryPlan(track, await readLibraryPlan(track, selected), trainerId,
      page.searchParams.get("fromStudent"), false, page.searchParams.has("edit"));
    return;
  }
  const name = field("", { required: true, maxLength: 80 });
  function showSaved(plan, text) {
    history.replaceState(null, "", editorUrl(track, plan.id));
    showSavedLibraryPlan(track, plan, trainerId, null, true);
    message(text);
  }
  let writing = false;
  const { form, use } = planEditor(track, [freshLevel(track)], {
    trainerId, completeWorkout: track === "exercise",
    save: async levels => {
      if (writing) return;
      writing = true;
      adopt.disabled = true;
      try {
        const saved = await post("/api/trainer", { action: "save-library-plan", track, plan: null, name: name.value, levels });
        showSaved({ ...saved, name: name.value.trim(), levels }, "Plan saved.");
      } finally {
        writing = false;
        adopt.disabled = false;
      }
    },
  });
  form.prepend(label("Plan name", name));
  const clear = btn("Clear default draft", () => run("", async () => {
    use([freshLevel(track)]);
    clear.hidden = true;
    if (name.value === `Default ${track} plan`) name.value = "";
  }));
  clear.hidden = true;
  const reference = defaultPlanReference(track, home.defaults[track], () => run("", async () => {
    use(home.defaults[track]);
    if (!name.value) name.value = `Default ${track} plan`;
    clear.hidden = false;
    message(track === "exercise" ? "Default plan loaded. Add any missing workout links, instructions, and photos before saving."
      : "Default plan loaded. You can edit the rules and weekly targets before saving.");
  }));
  const adopt = btn("Adopt default plan", () => run("Saving the default plan…", async () => {
    writing = true;
    try {
      const plan = await post("/api/trainer", { action: "adopt-default-plan", track });
      showSaved(plan, "Default plan saved.");
    } finally {
      writing = false;
    }
  }, adopt), "button");
  const actions = el("div", undefined, "trainer-row-actions");
  actions.append(adopt);
  content.replaceChildren(link(`Back to ${track} plans`, planListUrl(track)), el("h2", `New ${track} plan`),
    actions, reference, clear, form);
}

function studentPlanPicker(track, plans, draft, today, handlers) {
  const picker = el("form", undefined, "coach-student-plan-picker");
  const selection = el("select");
  selection.required = true;
  selection.add(new Option(`Choose a saved ${track} plan`, ""));
  const options = new Map(plans.map(plan => [plan.id, { ...plan, libraryId: plan.id }]));
  let preferred;
  function addAssignment(key, item, status, editable) {
    const match = item.sourcePlanId && options.get(item.sourcePlanId);
    const value = match && !match.status ? item.sourcePlanId : key;
    const name = item.name || "Coach plan";
    options.set(value, { name, levels: item.levels, status, editable, libraryId: match?.libraryId });
    return value;
  }
  if (draft.levels) preferred = addAssignment("assigned", {
    name: draft.planName, levels: draft.levels, sourcePlanId: draft.sourcePlanId,
  }, draft.effectiveWeek > today ? "Scheduled" : "Active", true);
  if (draft.active?.levels) addAssignment("active", draft.active, "Active", false);
  const preferredLibraryId = options.get(preferred)?.libraryId;
  for (const [value, item] of options) {
    const suffix = item.status ? ` · ${item.status}${item.libraryId ? "" : " (assigned copy)"}` : "";
    selection.add(new Option(item.name + suffix, value));
  }
  selection.value = preferred ?? "";
  const current = () => options.get(selection.value);
  const note = el("p", undefined, "trainer-hint");
  note.setAttribute("role", "status");
  const apply = saveButton("Apply plan");
  const view = btn("View plan", () => {
    const plan = current();
    if (!plan) return;
    run("Opening plan…", async () => {
      const details = plan.levels ? plan : await readLibraryPlan(track, plan.libraryId);
      if (plan === current()) handlers.view(details);
    }, view).then(() => { view.disabled = !current(); });
  });
  const edit = link("Edit plan", "#", "account-button");
  function update() {
    const choice = current();
    apply.disabled = !choice?.libraryId || choice.libraryId === preferredLibraryId;
    view.disabled = !choice;
    edit.hidden = !choice?.libraryId && !choice?.editable;
    if (!edit.hidden) edit.href = handlers.editorUrl(choice);
    note.textContent = choice ? `Plan selected · ${choice.name}${choice.status ? " · " + choice.status : ""}` : "";
    note.hidden = !choice;
  }
  selection.addEventListener("change", () => {
    handlers.close();
    update();
  });
  picker.addEventListener("submit", event => {
    event.preventDefault();
    if (apply.disabled) return;
    run("Applying plan…", async () => {
      selection.disabled = true;
      try {
        await handlers.apply(current().libraryId);
      } finally {
        selection.disabled = false;
      }
    }, apply);
  });
  const actions = el("div", undefined, "trainer-row-actions");
  actions.append(apply, view, edit);
  picker.append(label("Saved plan", selection), note, actions);
  if (!plans.length) picker.append(link(`Create a ${track} plan`, editorUrl(track, "new"), "account-button"));
  update();
  return picker;
}

function studentList(home) {
  const card = panel("Linked students");
  if (!home.students.length) {
    card.append(el("p", "Share your invite code to link your first student."));
  } else {
    const list = el("ul", undefined, "trainer-student-list");
    for (const student of home.students) {
      const item = el("li");
      item.append(link(student.greetingName || student.username, studentUrl(student.id)));
      if (student.greetingName && student.greetingName !== student.username) {
        item.append(el("small", "@" + student.username, "trainer-hint"));
      }
      const plans = student.plans ?? [];
      for (const [track, name] of [["diet", "Diet"], ["exercise", "Exercise"]]) {
        const assignments = plans.filter(plan => plan.track === track).sort((a, b) => a.week.localeCompare(b.week));
        const current = assignments.find(plan => !plan.scheduled);
        const scheduled = assignments.find(plan => plan.scheduled);
        const showUpcoming = scheduled && (scheduled.name !== current?.name || !current);
        const planNames = [current?.name, showUpcoming && `${scheduled.name} · starts ${date(scheduled.week, shortDate)}`].filter(Boolean);
        item.append(el("small", `${name} · ${planNames.join(" / ") || "No plan assigned"}`, "trainer-hint"));
      }
      list.append(item);
    }
    card.append(list);
  }
  content.replaceChildren(card);
}

function inviteCard(home) {
  const section = panel("Coach invite code");
  const code = el("code", home.inviteCode, "trainer-code");
  const copy = btn("Copy code", () => run("Copying…", async () => {
    await navigator.clipboard.writeText(home.inviteCode);
    message("Invite code copied.");
  }, copy));
  section.append(code, copy, el("p", "Students enter this code in their Coaches pane."));
  return section;
}

function poseGenerationIndicator(name) {
  const element = el("div", undefined, "photo-generation");
  element.tabIndex = -1;
  element.hidden = true;
  const status = el("p", undefined, "photo-generation-status");
  status.setAttribute("role", "status");
  const steps = el("div", undefined, "photo-generation-steps");
  steps.setAttribute("role", "progressbar");
  steps.setAttribute("aria-label", name + " photo generation");
  steps.append(el("span", "Queued"), el("span", "Creating"), el("span", "Ready"));
  element.append(status, steps);

  return { element, show(stage, error) {
    const text = error ?? { queued: "Waiting to start", creating: "Creating your photo…", ready: "Photo ready" }[stage];
    element.hidden = false;
    element.dataset.stage = stage;
    steps.hidden = stage === "failed";
    if (stage === "creating") steps.removeAttribute("aria-valuenow");
    else steps.setAttribute("aria-valuenow", stage === "ready" ? "100" : "0");
    steps.setAttribute("aria-valuetext", text);
    status.textContent = text;
  } };
}

function coachNameCard(profile) {
  const card = panel("Coach name");
  const form = el("form", undefined, "trainer-form");
  const input = field(profile.name, { type: "text", required: true, maxLength: 80, autocomplete: "name" });
  const save = saveButton("Save coach name");
  const notice = el("p", undefined, "trainer-hint");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const error = el("p", undefined, "account-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const feedbackState = feedback(notice, error);
  form.addEventListener("submit", event => {
    event.preventDefault();
    const draft = input.value;
    feedbackState.run("Saving coach name…", async () => {
      const { name } = await post("/api/trainer", { action: "save-profile-name", displayName: draft });
      profile.name = name;
      if (input.value === draft) input.value = name;
      feedbackState.message("Coach name saved.");
    }, save);
  });
  form.append(label("Coach display name", input), save, notice, error);
  card.append(el("p", "Students see this name when they preview your invite and on their dashboard after linking."), form);
  return card;
}

function profilePage(home, nameCard, generationStates = new Map(), focusSlot) {
  const profile = home.profile;
  let mediaBusy = false;
  const mediaUrl = slot => `/api/trainer-media/${profile.id}/${slot}`;
  const setUrl = (slot, url) => {
    if (slot === "cv") profile.cv = url;
    else if (slot === "reference") profile.reference = url;
    else if (slot === "profile-1") profile.photos[0] = url;
    else {
      const pose = profile.poses[slot];
      if (!url && pose.url) pose.generationUsed = true;
      pose.url = url;
    }
  };

  async function runMedia(label, task) {
    if (mediaBusy) return;
    mediaBusy = true;
    const controls = [profileCard, progress].flatMap(panel =>
      [...panel.querySelectorAll("button:not(:disabled), input[type=file]:not(:disabled)")]);
    controls.forEach(control => { control.disabled = true; });
    try {
      await run(label, task);
    } finally {
      mediaBusy = false;
      controls.forEach(control => { control.disabled = false; });
    }
  }

  function photoPreview(title, url) {
    const image = el("img");
    image.src = url;
    image.alt = title;
    return image;
  }

  function uploadControl(slot, title, url, extra) {
    const card = el("article", undefined, "trainer-photo-card");
    card.append(el("h3", title));
    if (url && slot !== "cv") card.append(photoPreview(title, url));
    else if (url) card.append(link("Download CV", url));
    const picker = field("", { type: "file", accept: slot === "cv" ? "application/pdf,.pdf" : "image/jpeg,image/png,image/webp" });
    picker.setAttribute("aria-label", "Upload " + title.toLowerCase());
    picker.addEventListener("change", () => {
      if (!picker.files[0]) return;
      const file = picker.files[0];
      runMedia("Uploading…", async () => {
        const result = await api(mediaUrl(slot), { method: "POST", body: file });
        setUrl(slot, result.url);
        profilePage(home, nameCard);
        message("Upload saved.");
      });
    });
    const controls = el("div", undefined, "trainer-row-actions");
    if (url) {
      const remove = btn("Remove", () => runMedia("Removing…", async () => {
        await api(mediaUrl(slot), { method: "DELETE" });
        setUrl(slot, null);
        profilePage(home, nameCard);
        message("File removed.");
      }));
      controls.append(remove);
    }
    if (extra) controls.append(extra);
    card.append(picker, controls);
    return card;
  }

  const profileCard = panel("Profile photo and CV");
  const profileFiles = el("div", undefined, "trainer-profile-grid");
  profileFiles.append(uploadControl("profile-1", "Main profile photo", profile.photos[0]), uploadControl("cv", "CV", profile.cv));
  profileCard.append(el("p", "Your main photo and CV appear when someone enters your invite code. Upload a JPG, PNG, or WebP photo and a PDF CV."),
    profileFiles);

  const progress = panel("Progress photos");
  progress.append(el("p", "You can generate each pose once using a reference photo. For a replacement, copy the prompt in that pose’s card, generate the photo yourself, then upload it here."));
  const poses = Object.entries(profile.poses);
  const missing = poses.filter(([, pose]) => !pose.url);
  const ready = el("p", undefined, "trainer-hint");
  const indicators = new Map();

  function updateReady() {
    const count = poses.filter(([, pose]) => pose.url).length;
    ready.textContent = `${count} of ${poses.length} photos ready`;
  }
  updateReady();

  function generatePhotos(entries) {
    return runMedia("", async () => {
      for (const [slot] of entries) indicators.get(slot).show("queued");
      const firstSlot = entries[0][0];
      indicators.get(firstSlot).element.scrollIntoView({ block: "nearest" });
      for (const [slot, pose] of entries) {
        const indicator = indicators.get(slot);
        indicator.show("creating");
        try {
          const generated = await api(mediaUrl(slot) + "?generate=1", { method: "POST" });
          setUrl(slot, generated.url);
          pose.generationUsed = true;
          generationStates.set(slot, ["ready"]);
          indicator.show("ready");
          indicator.element.after(photoPreview(pose.name, generated.url));
          updateReady();
        } catch (error) {
          const reason = error instanceof TypeError ? "Couldn’t connect. Please try again." : error.message;
          generationStates.set(slot, ["failed", reason]);
          profilePage(home, nameCard, generationStates, slot);
          return;
        }
      }
      profilePage(home, nameCard, generationStates, firstSlot);
    });
  }

  const grid = el("div", undefined, "trainer-profile-grid");
  const generation = uploadControl("reference", "Reference photo for generation", profile.reference);
  if (home.generationAvailable && missing.length === poses.length && poses.every(([, pose]) => !pose.generationUsed)) {
    const generateAll = btn("Generate photo set", () => generatePhotos(poses), "button");
    generateAll.disabled = !profile.reference;
    generation.append(generateAll);
  }
  if (!home.generationAvailable) {
    generation.append(el("p", "Automatic generation is unavailable. You can upload each progress photo below.", "trainer-hint"));
  }
  for (const [slot, pose] of poses) {
    const generate = home.generationAvailable && profile.reference && !pose.url && !pose.generationUsed
      ? btn("Generate", () => generatePhotos([[slot, pose]]))
      : null;
    const card = uploadControl(slot, pose.name, pose.url, generate);
    const indicator = poseGenerationIndicator(pose.name);
    const state = generationStates.get(slot);
    if (state) indicator.show(...state);
    indicators.set(slot, indicator);
    card.firstElementChild.after(indicator.element);
    if (pose.prompt) {
      const prompt = el("details", undefined, "trainer-photo-prompt");
      const promptLabel = pose.url || pose.generationUsed ? "Prompt for a replacement photo" : "Prompt for self-generation";
      const copy = btn("Copy prompt", () => run("Copying…", async () => {
        await navigator.clipboard.writeText(pose.prompt);
        message("Prompt copied.");
      }, copy));
      prompt.append(el("summary", promptLabel),
        el("p", "Use this prompt and your reference photo in an image generator, then upload the result here."),
        el("p", pose.prompt), copy);
      card.append(prompt);
    }
    grid.append(card);
  }
  progress.append(generation, ready, grid);
  content.replaceChildren(nameCard, inviteCard(home), profileCard, progress);
  if (focusSlot) indicators.get(focusSlot).element.focus({ preventScroll: true });
}

function studentProgress(progress, week) {
  document.querySelector("#main").classList.add("progress-dashboard");
  const timeline = el("div");
  if (progress.maintaining) {
    const milestone = panel("All levels complete", "diet-panel maintenance-celebration");
    milestone.append(el("p", "This student is in Maintenance."));
    timeline.append(milestone);
  }
  weeklyProgress(timeline, week, { workoutCategoryInName: true })(progress);
  content.append(timeline);
}

function studentUnlinkControls(student, data) {
  const dialog = el("dialog", undefined, "account-dialog diet-reset-dialog");
  const title = el("h2", "Unlink " + (data.greetingName || data.username) + "?");
  title.id = "unlink-student-title";
  dialog.setAttribute("aria-labelledby", title.id);
  const status = el("p");
  status.setAttribute("role", "status");
  status.hidden = true;
  const error = el("p", undefined, "diet-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const unlinkFeedback = feedback(status, error);
  const cancel = btn("Cancel", () => dialog.close());
  cancel.autofocus = true;
  const confirm = btn("Unlink student", async () => {
    cancel.disabled = true;
    try {
      await unlinkFeedback.run("Unlinking student…", async () => {
        await post("/api/trainer", { action: "disconnect-student", student, linkId: data.linkId });
        location.replace("/coach?status=student-unlinked");
      }, confirm);
    } finally {
      cancel.disabled = false;
    }
  }, "button");
  dialog.addEventListener("cancel", event => { if (confirm.disabled) event.preventDefault(); });
  const actions = el("div", undefined, "diet-reset-actions");
  actions.append(cancel, confirm);
  dialog.append(title, el("p", "Your access to their progress ends immediately. They keep their history. Their previous Steady plan resumes next Monday if a coach plan is active."),
    actions, status, error);
  const trigger = btn("Unlink student", () => { unlinkFeedback.showError(); dialog.showModal(); });
  trigger.setAttribute("aria-haspopup", "dialog");
  return [trigger, dialog];
}

async function studentDetail(home, student, tab) {
  const selectedTab = tab === "diet" || tab === "exercise" ? tab : "progress";
  const suffix = new URLSearchParams({ student });
  if (selectedTab === "progress") suffix.set("view", "progress");
  const data = await api("/api/trainer?" + suffix);
  document.querySelector("#trainer-heading").textContent = data.greetingName || data.username;
  const nav = el("nav", undefined, "plan-tabs trainer-nav");
  nav.setAttribute("aria-label", "Student");
  for (const [text, target] of [["Progress", "progress"], ["Diet plan", "diet"], ["Exercise plan", "exercise"]]) {
    const item = link(text, studentUrl(student, target));
    if (selectedTab === target) item.setAttribute("aria-current", "page");
    nav.append(item);
  }
  const studentActions = el("div", undefined, "trainer-row-actions");
  studentActions.append(link("Back to coach dashboard", "/coach"), ...studentUnlinkControls(student, data));
  content.replaceChildren(studentActions);
  if (data.greetingName && data.greetingName !== data.username) content.append(el("p", "@" + data.username, "trainer-hint"));
  content.append(nav);
  if (selectedTab === "progress") {
    studentProgress(data.progress, page.searchParams.get("week"));
    return;
  }
  const draft = data[tab];
  const summary = panel(tab === "diet" ? "Diet plan" : "Exercise plan");
  if (draft.active) {
    summary.append(el("p", `Active plan · ${draft.active.name || "Coach plan"} · Since ${date(draft.active.week, fullDay)}`));
  }
  if (draft.effectiveWeek && draft.effectiveWeek > data.today) {
    summary.append(el("p", `Scheduled plan · ${draft.planName || "Coach plan"} · Starts ${date(draft.effectiveWeek, fullDay)}`));
  }
  if (!draft.effectiveWeek) summary.append(el("p", "No coach plan has been applied."));
  const nextMonday = date(data.firstMonday, fullDay);
  summary.append(el("p", `New plans and edits take effect ${nextMonday}.`, "trainer-hint"));
  if (!draft.active) summary.append(el("p", "Any active default plan for this track pauses when you apply a coach plan.", "trainer-hint"));

  const details = panel();
  details.hidden = true;
  const detailsTitle = el("h2");
  detailsTitle.tabIndex = -1;
  const levelsView = el("div");
  const closePlanView = () => { details.hidden = true; };
  const picker = studentPlanPicker(tab, home.savedPlans[tab], draft, data.today, {
    close: closePlanView,
    view(plan) {
      detailsTitle.textContent = plan.name;
      levelsView.replaceChildren(planLevelsView(tab, plan.levels, home.profile.id));
      details.hidden = false;
      detailsTitle.focus();
    },
    editorUrl: plan => studentPlanEditorUrl(tab, student, plan.libraryId),
    async apply(plan) {
      const result = await post("/api/trainer", { action: "apply-plan", student, track: tab,
        plan, revision: draft.revision, week: data.firstMonday });
      await studentDetail(home, student, tab);
      message(`${result.planName || "Plan"} applied. It starts ${nextMonday}.`);
    },
  });
  const close = btn("Close plan view", () => {
    closePlanView();
    [...picker.querySelectorAll("button")].find(button => button.textContent === "View plan")?.focus();
  });
  details.append(detailsTitle, close, levelsView);
  summary.append(picker);
  content.append(summary, details);
}

async function trainerPage() {
  const home = await api("/api/trainer");
  const route = page.searchParams.get("tab");
  const student = page.searchParams.get("student");
  if (student) return studentDetail(home, student, route);
  const tab = ({ template: "diet-plans", "exercise-templates": "exercise-plans" })[route] ?? route;
  navigation([
    ["Students", "/coach", !["diet-plans", "exercise-plans", "profile"].includes(tab)],
    ["Diet plans", planListUrl("diet"), tab === "diet-plans"],
    ["Exercise plans", planListUrl("exercise"), tab === "exercise-plans"],
    ["Profile", "/coach?tab=profile", tab === "profile"],
  ]);
  if (tab === "diet-plans" || tab === "exercise-plans") return coachPlansPage(home, tab === "diet-plans" ? "diet" : "exercise");
  else if (tab === "profile") profilePage(home, coachNameCard(home.profile));
  else {
    studentList(home);
    content.prepend(inviteCard(home));
    if (page.searchParams.get("status") === "student-unlinked") {
      history.replaceState(null, "", "/coach");
      message("Student unlinked.");
    }
  }
}

document.querySelector("#trainer-sign-out")?.addEventListener("click", event =>
  run("Signing out…", async () => {
    await post("/api/account/sign-out", {});
    location.replace("/");
  }, event.currentTarget));

if (view === "admin-exercise") run("Loading…", adminExercisePage);
if (view === "trainer") {
  run("Loading…", async () => {
    document.querySelector("#trainer-heading").textContent = "Coach dashboard";
    await trainerPage();
  });
}
