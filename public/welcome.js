import { noonaCoaches } from "./noona-coaches.js";
import { renderCoachPhoto } from "./coach-photo.js";

const find = id => document.getElementById("welcome-" + id);
const sections = ["choice", "invite", "confirm", "guide"].map(find);
const errorMessage = find("error");
const status = find("status");
const codeInput = find("code");
let guidePhoto = find("guide-photo");
let activeGuide;
let trainer;
let inviteCode = "";
let index = 0;
let busy = false;

const oppaPages = [
  {
    title: "Start on a Monday",
    coach: "Oppa Diet Coach",
    photo: "/assets/oppa-welcome-diet.webp",
    alt: "The Oppa Diet Coach welcoming you in his kitchen",
    copy: "Choose a Monday to get started. Your diet and exercise plans begin together. I’ll guide you through your diet rules one level at a time.",
  },
  {
    title: "Check in as you go",
    coach: "Oppa Exercise Coach",
    photo: "/assets/oppa-welcome-exercise.webp",
    alt: "The Oppa Exercise Coach on a leafy walking path",
    copy: "Tick off each diet rule you keep, then log your steps and workouts in Exercise. You can update your check-ins during the week.",
  },
  {
    title: "Review your week",
    coach: "Oppa Gourmet Coach",
    photo: "/assets/oppa-welcome-gourmet.webp",
    alt: "The Oppa Gourmet Coach with a meal in his kitchen",
    copy: "Check your weekly progress to see when you’re ready for the next level. You can also log your weight if you like. Visit me in Gourmet for meal ideas.",
  },
];

const noona = document.body.dataset.coachTeam === "noona";
const builtInPages = noona ? ["diet", "exercise", "gourmet"].map((role, position) => {
  const coach = noonaCoaches[role];
  return {
    ...oppaPages[position],
    coach: coach.title,
    photo: coach.photo ?? "/assets/" + coach.photoPrefix + "-ready.webp",
    alt: coach.alt ?? coach.poses.ready[0],
  };
}) : oppaPages;
if (noona) {
  find("team").textContent = "Noona";
  find("use-oppa").textContent = "Continue with Noona coaches";
}

const trainerPages = [
  {
    title: "Start on a Monday",
    pose: "ready",
    copy: "Choose a Monday to start diet and exercise together. Once we’re linked, I can assign your diet rules and workouts.",
  },
  {
    title: "Check in as you go",
    pose: "building",
    copy: "Tick off each diet rule you keep and mark each assigned workout as done. If I set a step goal, log your daily steps too.",
  },
  {
    title: "Review your week",
    pose: "celebrate",
    copy: "Check your weekly progress in your plan. You can also log your weight if you like. I can see your check-ins to help you plan the next week.",
  },
];

function show(section, heading = section.querySelector("h1")) {
  sections.forEach(panel => { panel.hidden = panel !== section; });
  status.hidden = true;
  errorMessage.hidden = true;
  find("retry").hidden = true;
  heading.focus();
}

function renderGuide() {
  const page = (activeGuide === "trainer" ? trainerPages : builtInPages)[index];
  const fallback = find("photo-fallback");
  const photo = trainer
    ? trainer.poses[page.pose]?.url || trainer.mainPhoto || Object.values(trainer.poses).find(pose => pose.url)?.url
    : page.photo;
  const coach = trainer ? trainer.name : page.coach;
  find("heading").textContent = page.title;
  find("step").textContent = (index + 1) + " of 3";
  find("progress").value = index + 1;
  find("coach").textContent = coach;
  find("copy").textContent = page.copy;
  find("previous").hidden = index === 0;
  find("next").textContent = index === 2 ? "Open my plan" : "Next";
  fallback.textContent = coach.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
  fallback.hidden = Boolean(photo);
  guidePhoto = renderCoachPhoto(guidePhoto, photo, trainer ? "Photo of " + coach : page.alt);
  show(find("guide"));
}

function showStage(data) {
  if (data.stage === "done") location.replace("/dashboard");
  else if (data.stage === "choose") show(find("choice"));
  else {
    activeGuide = data.stage;
    trainer = data.coach;
    index = 0;
    renderGuide();
  }
}

async function request(path, body) {
  const options = body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  };
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || "Please try again."), { status: response.status });
  }
  return data;
}

async function run(button, action) {
  if (busy) return;
  busy = true;
  errorMessage.hidden = true;
  if (button) button.disabled = true;
  try {
    await action();
  } catch (error) {
    if (error.status === 401) {
      location.replace("/");
      return;
    }
    status.hidden = true;
    errorMessage.textContent = error instanceof TypeError ? "Couldn’t connect. Please try again." : error.message;
    errorMessage.hidden = false;
    find("retry").hidden = Boolean(button) && error.status !== 409 && button !== find("retry");
  } finally {
    busy = false;
    if (button) button.disabled = false;
  }
}

const load = async () => showStage(await request("/api/welcome"));

find("have-coach").addEventListener("click", () => { if (!busy) show(find("invite")); });
find("choice-back").addEventListener("click", () => { if (!busy) show(find("choice")); });
find("edit-code").addEventListener("click", () => { if (!busy) show(find("invite"), codeInput); });
find("retry").addEventListener("click", event => run(event.currentTarget, load));
find("use-oppa").addEventListener("click", event => run(event.currentTarget, async () => {
  showStage(await request("/api/welcome", { action: "oppa" }));
}));

find("invite-form").addEventListener("submit", event => {
  event.preventDefault();
  run(event.submitter, async () => {
    const code = codeInput.value.trim().toUpperCase();
    const { profile } = await request("/api/trainer", { action: "preview", code });
    inviteCode = code;
    find("coach-name").textContent = "Link with " + profile.name + "?";
    renderCoachPhoto(find("preview-photo"), profile.photos[0], "Photo of " + profile.name);
    show(find("confirm"));
  });
});

find("link-coach").addEventListener("click", event => run(event.currentTarget, async () => {
  await request("/api/trainer", { action: "link", code: inviteCode });
  await load();
}));

find("previous").addEventListener("click", () => {
  if (busy) return;
  index -= 1;
  renderGuide();
});

find("next").addEventListener("click", event => {
  if (busy) return;
  if (index < 2) {
    index += 1;
    renderGuide();
    return;
  }
  run(event.currentTarget, async () => showStage(await request("/api/welcome", { action: "finish", plan: activeGuide })));
});

find("sign-out").addEventListener("click", event => run(event.currentTarget, async () => {
  await request("/api/account/sign-out", {});
  location.replace("/");
}));

guidePhoto.addEventListener("error", () => {
  guidePhoto.hidden = true;
  find("photo-fallback").hidden = false;
});
find("preview-photo").addEventListener("error", event => { event.currentTarget.hidden = true; });
run(null, load);
