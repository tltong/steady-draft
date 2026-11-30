import { renderCoachPhoto } from "./coach-photo.js";

const dialog = document.querySelector("#coach-moment");
const title = document.querySelector("#coach-moment-title");
const quote = document.querySelector("#coach-moment-quote");
const momentForm = dialog.querySelector("form");
const momentClose = momentForm.querySelector(".account-close");
const momentContinue = momentForm.querySelector(".account-submit");
const momentError = momentForm.querySelector('[role="alert"]');
const nameButton = document.querySelector("#edit-greeting-name");
const nameLabel = nameButton.querySelector("bdi");
const nameDialog = document.querySelector("#greeting-name-dialog");
const nameForm = document.querySelector("#greeting-name-form");
const nameInput = document.querySelector("#greeting-name");
const nameError = document.querySelector("#greeting-name-error");
const queue = [];
const requests = new Set();
const receivedMessages = new Set();
const deletedMessages = new Set();
const messageKey = (day, kind) => day + ":" + kind;
const headings = { welcome: "Welcome to a new day", diet: "You met today’s diet target", exercise: "You met today’s step target" };
let profile;
let promptForName = false;
let welcomedDay;
let midnight;
let pendingLevelUp;

function headingFor(moment, name = moment.greetingName) {
  if (moment.kind === "level-up") {
    return `${moment.role === "diet" ? "Diet" : "Exercise"} Level ${moment.level} cleared!`;
  }
  return headings[moment.kind] + (name ? `, ${name}` : "") + (moment.kind === "welcome" ? "." : "!");
}

function photoDescription(moment) {
  const coach = `Your ${moment.team === "noona" ? "Noona" : "Oppa"} ${moment.role} coach`;
  return moment.kind === "level-up"
    ? `${coach} holds up ${moment.level} ${moment.level === 1 ? "finger" : "fingers"}`
    : coach;
}

function showName() {
  promptForName = false;
  nameInput.value = nameButton.dataset.greetingName ?? "";
  nameError.hidden = true;
  nameDialog.showModal();
}

function showNext() {
  if (document.hidden || document.querySelector("dialog[open]")) return;
  const next = queue.shift();
  if (!next) {
    if (promptForName) showName();
    return;
  }
  openCoachMessage(next.moment, next.moment.kind === "level-up" ? next : undefined);
}

function openCoachMessage(moment, levelUp) {
  pendingLevelUp = levelUp;
  momentClose.hidden = Boolean(levelUp);
  momentError.hidden = true;
  title.textContent = headingFor(moment);
  quote.textContent = moment.quote;
  renderCoachPhoto(dialog.querySelector("img"), moment.photo, photoDescription(moment));
  dialog.showModal();
  if (levelUp) momentContinue.focus();
}

async function sendJson(path, data, method = "POST") {
  const response = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function acknowledgeLevelUp({ day, key }) {
  return sendJson("/api/coach-moments", { day, key }, "PATCH");
}

function dismissedInThisSession({ day, key }) {
  const [, role, revision, level] = key.split(":");
  try {
    return sessionStorage.getItem(`steady:coach-milestone:${role}:${revision}:${day}:${level}`) === "dismissed";
  } catch {
    return false;
  }
}

momentForm.addEventListener("submit", async event => {
  if (!pendingLevelUp) return;
  event.preventDefault();
  if (momentContinue.disabled) return;
  momentContinue.disabled = true;
  momentError.hidden = true;
  try {
    await acknowledgeLevelUp(pendingLevelUp);
    pendingLevelUp = undefined;
    dialog.close();
  } catch (error) {
    momentError.textContent = error.message || "Couldn’t save your progress. Try again.";
    momentError.hidden = false;
  } finally {
    momentContinue.disabled = false;
  }
});

dialog.addEventListener("cancel", event => {
  if (pendingLevelUp) event.preventDefault();
});

export async function requestCoachMoment(kind, role) {
  if (requests.has(kind)) return false;
  requests.add(kind);
  try {
    const { moment, day, milestones = [] } = await sendJson("/api/coach-moments", { kind, role });
    const messages = moment ? [{ moment, day, key: kind }, ...milestones] : milestones;
    let received = false;
    for (const entry of messages) {
      const id = messageKey(entry.day, entry.key);
      if (receivedMessages.has(id) || deletedMessages.has(id)) continue;
      const alreadyDismissed = entry.moment.kind === "level-up" && dismissedInThisSession(entry)
        && await acknowledgeLevelUp(entry).then(() => true, () => false);
      if (!alreadyDismissed) queue.push(entry);
      receivedMessages.add(id);
      received = true;
    }
    if (received) {
      showNext();
      document.dispatchEvent(new Event("coach-message-received"));
    }
    return true;
  } catch {
    return false;
  } finally {
    requests.delete(kind);
  }
}

async function readProfile() {
  try {
    const response = await fetch("/api/account");
    if (!response.ok) return;
    profile = await response.json();
    if (!profile.username || nameButton.dataset.greetingName || profile.greetingName) return;
    const key = "steady-greeting-asked:" + profile.username;
    if (!sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, "1");
      promptForName = true;
      showNext();
    }
  } catch {
    // The name editor remains available in the header.
  }
}

export function startCoachMoments(currentRole) {
  async function welcome() {
    if (document.hidden) return;
    clearTimeout(midnight);
    const malaysiaOffset = 8 * 60 * 60 * 1000;
    const dayLength = 24 * 60 * 60 * 1000;
    const malaysiaTime = Date.now() + malaysiaOffset;
    const day = Math.floor(malaysiaTime / dayLength);
    if (welcomedDay !== day) {
      welcomedDay = day;
      if (!await requestCoachMoment("welcome", currentRole())) welcomedDay = undefined;
      if (!profile) await readProfile();
    }
    midnight = setTimeout(welcome, dayLength - malaysiaTime % dayLength + 250);
    showNext();
  }

  document.addEventListener("visibilitychange", welcome);
  window.addEventListener("pageshow", event => { if (event.persisted) welcome(); });
  welcome();
}

nameButton.addEventListener("click", showName);
document.addEventListener("close", showNext, true);
nameForm.addEventListener("submit", async event => {
  event.preventDefault();
  const save = nameForm.querySelector("[type=submit]");
  save.disabled = true;
  nameError.hidden = true;
  try {
    const { greetingName } = await sendJson("/api/account/greeting-name", { greetingName: nameInput.value });
    profile = { ...profile, greetingName };
    nameButton.dataset.greetingName = greetingName ?? "";
    nameLabel.textContent = greetingName || "Your name";
    nameDialog.close();
  } catch (error) {
    nameError.textContent = error.message || "Couldn’t save your name. Try again.";
    nameError.hidden = false;
  } finally {
    save.disabled = false;
  }
});

export function coachHistoryPane(section) {
  const status = section.querySelector('[role="status"]');
  const error = section.querySelector('[role="alert"]');
  const history = section.querySelector(".coach-message-history");
  const older = section.querySelector("button");
  const announcement = section.querySelector("#coach-message-change");
  const deleteDialog = document.querySelector("#delete-coach-message");
  const deleteForm = deleteDialog.querySelector("form");
  const cancel = deleteForm.querySelector('[type="button"]');
  const remove = deleteForm.querySelector('[type="submit"]');
  const deleteError = deleteDialog.querySelector('[role="alert"]');
  const detail = deleteDialog.querySelector("#delete-coach-message-detail");
  const empty = document.createElement("p");
  empty.textContent = "Your welcome messages, daily celebrations and level-ups will appear here.";
  const dayFormat = new Intl.DateTimeFormat("en-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  let before;
  let request;
  let selected;

  function cardFor(day, key, message) {
    const entry = document.createElement("article");
    entry.className = "diet-panel coach-message-entry";
    entry.dataset.messageKey = messageKey(day, key);
    const card = document.createElement("button");
    card.type = "button";
    card.setAttribute("aria-haspopup", "dialog");
    card.addEventListener("click", () => openCoachMessage(message));
    card.className = "coach-message-card";
    const photo = document.createElement("img");
    photo.src = message.photo;
    photo.alt = photoDescription(message);
    photo.loading = "lazy";
    const copy = document.createElement("span");
    const date = document.createElement("time");
    date.dateTime = day;
    date.textContent = dayFormat.format(new Date(day + "T00:00:00Z"));
    const title = document.createElement("strong");
    title.textContent = headingFor(message);
    const quote = document.createElement("span");
    quote.textContent = message.quote;
    copy.append(date, title, quote);
    card.append(photo, copy);

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "account-button coach-message-delete";
    deleteButton.textContent = "Delete";
    deleteButton.setAttribute("aria-label", "Delete " + title.textContent + " from " + date.textContent);
    deleteButton.setAttribute("aria-haspopup", "dialog");
    deleteButton.addEventListener("click", () => {
      selected = { day, kind: key };
      detail.textContent = title.textContent + " · " + date.textContent;
      announcement.textContent = "";
      deleteError.hidden = true;
      deleteDialog.showModal();
    });
    entry.append(card, deleteButton);
    return entry;
  }

  function showEmpty() {
    if (!history.childElementCount) history.append(empty);
  }

  cancel.addEventListener("click", () => deleteDialog.close());
  deleteDialog.addEventListener("cancel", event => { if (remove.disabled) event.preventDefault(); });
  deleteForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!selected || remove.disabled) return;
    const { day, kind } = selected;
    const key = messageKey(day, kind);
    remove.disabled = cancel.disabled = true;
    deleteError.hidden = true;
    try {
      await sendJson("/api/coach-moments", { day, kind }, "DELETE");
      deletedMessages.add(key);
      const queuedIndex = queue.findIndex(item => messageKey(item.day, item.key) === key);
      if (queuedIndex >= 0) queue.splice(queuedIndex, 1);
      const entry = [...history.children].find(child => child.dataset.messageKey === key);
      const nearby = entry?.nextElementSibling ?? entry?.previousElementSibling;
      entry?.remove();
      showEmpty();
      announcement.textContent = "Message deleted.";
      selected = undefined;
      deleteDialog.close();
      const focusTarget = (nearby ?? history.firstElementChild)?.querySelector(".coach-message-card")
        ?? (older.hidden ? document.querySelector('[data-dashboard-pane="messages"]') : older);
      if (!section.hidden) focusTarget?.focus();
    } catch (failure) {
      deleteError.textContent = failure.message || "Couldn’t delete the coach message. Try again.";
      deleteError.hidden = false;
    } finally {
      remove.disabled = cancel.disabled = false;
    }
  });

  async function load(append = false) {
    request?.abort();
    const current = new AbortController();
    request = current;
    status.textContent = "Loading your coach messages…";
    status.hidden = false;
    older.disabled = true;
    error.hidden = true;

    try {
      const response = await fetch("/api/coach-moments" + (append && before ? "?before=" + encodeURIComponent(before) : ""),
        { signal: current.signal });
      const result = await response.json();
      if (current.signal.aborted) return;
      if (!response.ok) {
        if (response.status === 403) {
          history.replaceChildren();
          older.hidden = true;
        }
        throw new Error(result.error);
      }
      const cards = result.messages.filter(({ day, key }) => !deletedMessages.has(messageKey(day, key)))
        .map(({ day, key, message }) => cardFor(day, key, message));
      if (append) {
        empty.remove();
        history.append(...cards);
      } else history.replaceChildren(...cards);
      showEmpty();
      before = result.older;
      older.textContent = "Older messages";
      older.onclick = () => load(true);
      older.hidden = !before;
    } catch (failure) {
      if (current.signal.aborted) return;
      error.textContent = failure.message || "Couldn’t load your coach messages.";
      error.hidden = false;
      older.textContent = "Try again";
      older.onclick = () => load(append);
      older.hidden = false;
    } finally {
      if (request === current) {
        status.hidden = true;
        older.disabled = false;
      }
    }
  }

  document.addEventListener("coach-message-received", () => { if (!section.hidden) load(); });
  return () => load();
}
