import { renderCoachPhoto } from "./coach-photo.js";

const meals = [
  ["breakfast", "Breakfast"], ["lunch", "Lunch"], ["dinner", "Dinner"], ["snacks", "Snacks"],
];
const mealLabels = Object.fromEntries(meals);
const dateFormat = new Intl.DateTimeFormat("en-MY", {
  weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const kcalFormat = new Intl.NumberFormat("en-MY");
const formatDate = day => dateFormat.format(new Date(day + "T00:00:00Z"));
export const kcal = value => kcalFormat.format(value) + " kcal";
export const estimateRange = estimate => kcalFormat.format(estimate.low) + "–" + kcal(estimate.high);

const outcomes = {
  below: ["Estimated calorie deficit", "on-track", "Your logged meals appear to be below estimated maintenance for this day."],
  near: ["Could be near maintenance", "ready", "The food estimate overlaps your estimated maintenance. Portions and preparation can make a difference."],
  above: ["Estimated above maintenance", "regroup", "Your logged meals appear to be above estimated maintenance for this day."],
};
export const comparisonLabel = status => outcomes[status]?.[0] ?? "";

function element(tag, text, properties = {}) {
  return Object.assign(document.createElement(tag), text === undefined ? properties : { ...properties, textContent: text });
}

export function calorieReviewComments(estimate) {
  const comments = element("div", undefined, { className: "calorie-review-comments" });
  for (const [key, label] of [["calorieComment", "Calorie comment"], ["nutritionComment", "Nutrition comment"]]) {
    if (!estimate[key]) continue;
    const section = element("section");
    section.append(element("h3", label), element("p", estimate[key]));
    comments.append(section);
  }
  comments.hidden = !comments.childElementCount;
  return comments;
}

function button(text, action, className = "account-button") {
  const control = element("button", text, { type: "button", className });
  control.addEventListener("click", action);
  return control;
}

function labelled(text, input) {
  const label = element("label", text);
  label.htmlFor = input.id;
  const field = element("div");
  field.append(label, input);
  return field;
}

function select(id, choices, selected) {
  const field = element("select", undefined, { id, required: true });
  for (const [value, label] of choices) field.add(new Option(label, value, false, value === selected));
  return field;
}

function freshDraft() {
  return { day: "", legacyNote: "", revision: null, groups: meals.map(() => ({ ids: [], skipped: false })) };
}

async function optimizePhoto(url) {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    throw new Error("One photo couldn’t be opened. Replace it with a JPG, PNG or WebP photo.");
  }
  const ratio = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  try {
    for (const quality of [0.82, 0.64, 0.45]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= 600_000) return blob;
    }
    throw new Error("One photo is too large. Try cropping it or choosing another photo.");
  } finally {
    canvas.width = canvas.height = 1;
  }
}

async function requestReview(body, path = "/api/calorie-reviews") {
  const response = await fetch(path, body && {
    method: "POST",
    ...(body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? "Couldn’t open the calorie review."), { status: response.status });
  return data;
}

export function calorieReviewWizard(openProgress) {
  const card = document.querySelector("#calorie-review-card");
  const dialog = document.querySelector("#calorie-review-dialog");
  const title = dialog.querySelector("h2");
  const content = dialog.querySelector(".calorie-fields");
  const error = dialog.querySelector('[role="alert"]');
  const status = dialog.querySelector('[role="status"]');
  const close = dialog.querySelector(".account-close");
  let step = "date";
  let draft = freshDraft();
  let info;
  let profile;
  let review;
  let busy = false;
  let leaveMeal;

  function showError(text = "") {
    error.textContent = text;
    error.hidden = !text;
  }

  function useDraft(saved) {
    draft = saved ? {
      day: saved.day, legacyNote: saved.note ?? "", revision: saved.revision,
      groups: meals.map(([meal]) => saved.meals[meal]),
    } : freshDraft();
  }

  function updateOpenButton() {
    card.querySelector("button").textContent = review?.estimate ? "View this week’s review"
      : draft.revision ? "Continue food review" : "Open calorie review";
  }

  async function persistDraft(changes = {}, photos = []) {
    const changeset = { ...draft, ...changes };
    const form = new FormData();
    form.append("draft", JSON.stringify({
      day: changeset.day, note: changeset.legacyNote, revision: draft.revision,
      meals: Object.fromEntries(meals.map(([meal], index) => [meal, changeset.groups[index]])),
    }));
    for (const [meal, image] of photos) form.append(meal, image, meal + ".jpg");
    const { draft: saved } = await requestReview(form, "/api/calorie-reviews/draft");
    useDraft(saved);
    updateOpenButton();
  }

  function reloadAfterConflict() {
    queueMicrotask(loadReview);
  }

  function transition(heading, ...nodes) {
    leaveMeal = undefined;
    title.textContent = heading;
    showError();
    content.replaceChildren(...nodes);
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
  }

  function actions(...controls) {
    const row = element("div", undefined, { className: "calorie-actions" });
    row.append(...controls);
    return row;
  }

  function next(label, action) {
    return button(label, action, "button");
  }

  async function run(label, task, recover) {
    if (busy) return;
    busy = true;
    showError();
    status.textContent = label;
    status.hidden = false;
    content.inert = true;
    close.disabled = true;
    try {
      await task();
    } catch (problem) {
      if (recover && problem.status === 409) {
        recover();
      } else {
        showError(problem instanceof TypeError ? "Couldn’t connect. Please try again." : problem.message);
      }
    } finally {
      busy = false;
      content.inert = false;
      status.hidden = true;
      close.disabled = false;
    }
  }

  function datePage() {
    step = "date";
    const day = select("calorie-day", info.days.map(day => [day, formatDate(day)]), draft.day || info.days.at(-1));
    transition("Choose a day",
      element("p", "Pick a day from this week. You can save photos as you go and estimate your calories when the day is complete."),
      labelled("Day reviewed", day), actions(
        ...(draft.revision ? [button("Back", overviewPage)] : []),
        next("Continue to meals", () => run("Saving review day…", async () => {
          await persistDraft({ day: day.value });
          overviewPage();
        }, reloadAfterConflict))));
  }

  function mealPage(index, preserveHeading) {
    step = index;
    const [meal, name] = meals[index];
    const group = draft.groups[index];
    if (!preserveHeading) transition(name);
    else content.replaceChildren();

    const savedNote = group.note ?? "";
    const note = element("textarea", undefined, {
      id: "calorie-meal-note", maxLength: 900, rows: 3, value: savedNote,
      placeholder: "Portions, ingredients or drinks for this meal",
    });
    const saveGroup = async (updated, files = [], target, done = () => mealPage(index, true)) => {
      await run("Saving " + meal + "…", async () => {
        const photos = [];
        for (const file of files) {
          const url = URL.createObjectURL(file);
          try {
            photos.push([meal, await optimizePhoto(url)]);
          } finally {
            URL.revokeObjectURL(url);
          }
        }
        const groups = draft.groups.with(index, { ...updated, note: note.value.trim() });
        await persistDraft({ groups }, photos);
        done();
      }, reloadAfterConflict);
      if (target) content.querySelector(target)?.focus();
    };

    const picker = element("input", undefined, {
      id: "calorie-photos", type: "file", accept: "image/jpeg,image/png,image/webp", multiple: true,
      disabled: group.skipped || group.ids.length >= 3,
    });
    picker.addEventListener("change", () => {
      const files = [...picker.files];
      picker.value = "";
      if (!files.length) return;
      if (group.ids.length + files.length > 3) return showError("You can add up to three photos here.");
      if (files.some(file => !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 24_000_000)) {
        return showError("Choose JPG, PNG or WebP photos under 24 MB each.");
      }
      saveGroup(group, files, ".calorie-photo-list li:last-child button");
    });

    const list = element("ul", undefined, { className: "calorie-photo-list" });
    group.ids.forEach((id, photoIndex) => {
      const item = element("li");
      const image = element("img", undefined, {
        src: "/api/calorie-reviews/draft?photo=" + encodeURIComponent(id),
        alt: name + " photo " + (photoIndex + 1),
      });
      const remove = button("Remove", () => saveGroup({ ...group, ids: group.ids.filter(photo => photo !== id) }, [], "input[type=file]"));
      remove.setAttribute("aria-label", "Remove " + meal + " photo " + (photoIndex + 1));
      item.append(image, remove);
      list.append(item);
    });
    const skipped = element("input", undefined, { type: "checkbox", checked: group.skipped, disabled: Boolean(group.ids.length) });
    const skipLabel = element("label", undefined, { className: "calorie-skip" });
    skipLabel.append(skipped, meal === "snacks" ? "No snacks or extra drinks" : "I skipped this meal");
    skipped.addEventListener("change", () => {
      const checked = skipped.checked;
      skipped.checked = group.skipped;
      saveGroup({ ...group, skipped: checked }, [], "input[type=checkbox]");
    });
    leaveMeal = done => {
      if (note.value.trim() === savedNote) done();
      else saveGroup(group, [], undefined, done);
    };
    content.append(element("p", "Photos upload and save when you add them. You can add up to three.", { className: "field-hint" }),
      labelled("Add " + meal + " photos", picker), list, skipLabel,
      labelled(name + " note (optional)", note),
      actions(button("Save and back to meals", () => leaveMeal(overviewPage))));
  }

  function moveLegacyNote() {
    const section = element("details");
    const choice = select("calorie-old-note-meal", [["", "Choose a meal"], ...meals], "");
    const form = element("form");
    const move = element("button", "Move note", { type: "submit", className: "account-button" });
    form.append(labelled("Move this note to", choice), actions(move));
    form.addEventListener("submit", event => {
      event.preventDefault();
      const index = meals.findIndex(([meal]) => meal === choice.value);
      const group = draft.groups[index];
      if (!group) return;
      const note = [group.note, draft.legacyNote].filter(Boolean).join("\n");
      if (note.length > 900) return showError("Shorten the saved meal note before moving this note there.");
      run("Moving your note…", async () => {
        await persistDraft({ legacyNote: "", groups: draft.groups.with(index, { ...group, note }) });
        overviewPage();
      }, reloadAfterConflict);
    });
    section.append(element("summary", "Move a note from your previous draft"), element("p", draft.legacyNote), form);
    return section;
  }

  function overviewPage() {
    step = "overview";
    const list = element("ul", undefined, { className: "calorie-summary" });
    meals.forEach(([, name], index) => {
      const group = draft.groups[index];
      const count = group.ids.length;
      const description = group.skipped ? "Skipped" : count ? count + (count === 1 ? " photo saved" : " photos saved") : "To add";
      const line = element("li");
      const open = button(name, () => mealPage(index));
      line.append(open, element("span", description + (group.note ? " · Note saved" : "")));
      list.append(line);
    });
    const missing = draft.groups.some(group => !group.skipped && !group.ids.length);
    const hasPhotos = draft.groups.some(group => group.ids.length);
    const estimate = next("Estimate daily calorie intake", () => {
      if (missing || !hasPhotos) return showError("Add at least one photo and mark any meal without photos as skipped.");
      run("Estimating calories from your photos…", async () => {
        ({ review } = await requestReview({ action: "estimate", revision: draft.revision }));
        useDraft(null);
        updateOpenButton();
        comparePage();
      }, reloadAfterConflict);
    });
    transition("Your food review", element("p", formatDate(draft.day)), list,
      ...(draft.legacyNote ? [moveLegacyNote()] : []),
      actions(button("Change day", datePage)),
      element("p", "Your photos and meal notes are sent for analysis when you estimate your intake. The result is saved in Progress.", { className: "field-hint" }),
      actions(estimate));
  }

  function intakeSummary() {
    const summary = element("div", undefined, { className: "calorie-total" });
    summary.append(element("strong", kcal(review.estimate.calories)),
      element("span", "Estimated intake · Range " + estimateRange(review.estimate)));
    return summary;
  }

  function comparePage() {
    step = "compare";
    transition("Check for a calorie deficit?", intakeSummary(),
      element("p", "Compare your intake with an estimate of the calories you burn in a typical day."),
      actions(button("Show calories only", () => finish(null)), next("Check my estimate", profilePage)));
  }

  function numberField(id, value, min, max, step) {
    return element("input", undefined, { id, type: "number", required: true, min, max, step, value: value ?? "" });
  }

  function profilePage() {
    step = "profile";
    const form = element("form", undefined, { className: "calorie-profile" });
    const age = numberField("calorie-age", profile.age, 18, 120, 1);
    const height = numberField("calorie-height", profile.height, 80, 260, 0.1);
    const weight = numberField("calorie-weight", profile.weight, 20, 600, 0.001);
    const sex = select("calorie-sex", [["", "Choose"], ["female", "Female"], ["male", "Male"]], profile.sex);
    const activity = select("calorie-activity", [["", "Choose"], ["low", "Low · mostly seated"],
      ["medium", "Medium · regular walking or exercise"], ["high", "High · very active days"]], profile.activity);
    const submit = element("button", "Compare calories", { className: "button", type: "submit" });
    const readProfile = () => ({ age: age.valueAsNumber, height: height.valueAsNumber,
      weight: weight.valueAsNumber, sex: sex.value, activity: activity.value });
    form.addEventListener("submit", event => {
      event.preventDefault();
      profile = readProfile();
      finish(profile);
    });
    form.append(labelled("Age in years", age), labelled("Height in cm", height), labelled("Weight in kg", weight),
      labelled("Sex used by the calorie formula", sex), labelled("Usual activity level", activity),
      actions(button("Back", () => { profile = readProfile(); comparePage(); }), submit));
    transition("Estimate your maintenance calories",
      element("p", "Steady saves these details to prefill next week’s review. This comparison is for adults who aren’t pregnant or breastfeeding."),
      form);
  }

  function finish(details) {
    run("Saving your result…", async () => {
      ({ review } = await requestReview({ week: review.week, profile: details }));
      resultPage();
    });
  }

  function resultPage() {
    step = "result";
    const { comparison, estimate, day } = review;
    const [label, pose, message] = outcomes[comparison?.status] ??
      ["Your calorie estimate is ready", "building", "You’ve made time to see how your meals add up."];
    const photo = element("img", undefined, { className: "calorie-coach-photo", alt: "", hidden: true });
    if (info.team) {
      const prefix = info.team === "noona" ? "noona-diet" : "steady-diet-coach";
      renderCoachPhoto(photo, "/assets/" + prefix + "-" + pose + ".webp", (info.team === "noona" ? "Noona" : "Oppa") + " diet coach");
    }
    const list = element("ul", undefined, { className: "calorie-results" });
    for (const meal of estimate.meals) {
      const line = element("li");
      line.append(element("strong", mealLabels[meal.meal] + " · " + (meal.skipped ? "Skipped" : kcal(meal.calories))));
      if (!meal.skipped) line.append(element("small", meal.description));
      if (meal.note) line.append(element("small", "Your note · " + meal.note));
      list.append(line);
    }
    const comparisonLine = element("p", comparison ? "Estimated maintenance · " + kcal(comparison.maintenance) + " per day" : undefined);
    comparisonLine.hidden = !comparison;
    transition(label, photo, element("p", message), element("p", formatDate(day), { className: "field-hint" }),
      intakeSummary(), comparisonLine, calorieReviewComments(estimate), list,
      element("p", "This estimate covers the day you reviewed. Your result is saved in Progress.", { className: "field-hint" }),
      actions(button("Done", () => dialog.close()), next("View Progress", () => { dialog.close(); openProgress(); })));
  }

  function loadReview() {
    run("Opening your review…", async () => {
      const data = await requestReview();
      if (info && info.days[0] !== data.days[0]) {
        step = "date";
      }
      info = data;
      review = data.review;
      useDraft(data.draft);
      profile = data.profile;
      updateOpenButton();
      if (review?.finished) resultPage();
      else if (review) comparePage();
      else if (data.pending) transition("Your photos are being estimated",
        element("p", "You can close this window and return once the estimate is ready."), actions(button("Check again", loadReview)));
      else if (!data.available) transition("Calorie review unavailable",
        element("p", "Photo estimates are temporarily unavailable."), actions(button("Try again", loadReview)));
      else if (draft.revision && typeof step === "number") mealPage(step);
      else if (draft.revision) overviewPage();
      else datePage();
    });
  }

  card.querySelector("button").addEventListener("click", () => { dialog.showModal(); loadReview(); });
  function exitReview() {
    if (busy) return;
    if (leaveMeal) leaveMeal(() => dialog.close());
    else dialog.close();
  }

  close.addEventListener("click", exitReview);
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    exitReview();
  });
  return diet => { card.hidden = !diet; };
}
