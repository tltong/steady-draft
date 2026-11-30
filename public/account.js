const dialog = document.querySelector("#account-dialog");
const accountButton = document.querySelector("#account-button");
const dashboardLink = document.querySelector("#dashboard-link");
const homeCreateAccount = document.querySelector("#home-create-account");
const startPlanLink = document.querySelector("#start-diet-link");
const form = document.querySelector("#account-form");
const usernameInput = document.querySelector("#account-username");
const pinInput = document.querySelector("#account-pin");
const submitButton = document.querySelector("#account-submit");
const switchButton = document.querySelector("#account-switch");
const accountError = document.querySelector("#account-error");
const trainerSignup = document.querySelector("#trainer-signup");
const trainerName = document.querySelector("#trainer-display-name");
const coachChoice = document.querySelector("#account-coach-team");

let creatingAccount = false;
let busy = false;
let checkingSession = false;

function showError(message = "") {
  accountError.textContent = message;
  accountError.hidden = !message;
}

function renderAccount() {
  const asTrainer = creatingAccount && trainerSignup.checked;
  const heading = asTrainer ? "Create a coach account" : creatingAccount ? "Create an account" : "Sign in";
  document.querySelector("#trainer-signup-choice").hidden = !creatingAccount;
  document.querySelector("#trainer-display-field").hidden = !asTrainer;
  coachChoice.hidden = !creatingAccount || asTrainer;
  trainerName.required = asTrainer;
  document.querySelector("#account-greeting-field").hidden = !creatingAccount || asTrainer;
  document.querySelector("#account-title").textContent = heading;
  document.querySelector("#username-hint").hidden = !creatingAccount;
  document.querySelector("#account-switch-label").textContent = creatingAccount
    ? "Already have an account?"
    : "New to Steady? Create an account before signing in.";
  switchButton.textContent = creatingAccount ? "Back to sign in" : "Create an account";
  submitButton.textContent = heading;
  pinInput.autocomplete = creatingAccount ? "new-password" : "current-password";
}

trainerSignup.addEventListener("change", renderAccount);

function switchAccountMode(create) {
  creatingAccount = create;
  pinInput.value = "";
  showError();
  renderAccount();
  usernameInput.focus();
}

async function requestAccount(action, data = {}) {
  const response = await fetch(`/api/account/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || "Couldn’t complete that request. Please try again.");
    error.status = response.status;
    throw error;
  }
  return result;
}

async function updateAccount(action, data, button) {
  if (busy) return;
  busy = true;
  showError();
  button.disabled = true;
  switchButton.disabled = true;
  try {
    await requestAccount(action, data);
    form.reset();
    window.location.assign("/dashboard");
  } catch (error) {
    if (action === "sign-in" && error.status === 401 && dialog.open) {
      switchAccountMode(true);
    }
    showError(error instanceof TypeError ? "Couldn’t connect. Please try again." : error.message);
  } finally {
    busy = false;
    button.disabled = false;
    switchButton.disabled = false;
  }
}

function openAccount(create) {
  creatingAccount = create;
  form.reset();
  showError();
  renderAccount();
  dialog.showModal();
  usernameInput.focus();
}

document.querySelector("#account-close").addEventListener("click", () => dialog.close());
dialog.addEventListener("close", () => { pinInput.value = ""; });

switchButton.addEventListener("click", () => switchAccountMode(!creatingAccount));

form.addEventListener("submit", event => {
  event.preventDefault();
  updateAccount(creatingAccount ? "sign-up" : "sign-in", {
    username: usernameInput.value,
    pin: pinInput.value,
    ...(creatingAccount && (trainerSignup.checked
      ? { trainer: true, displayName: trainerName.value }
      : { coachTeam: form.elements.coachTeam.value, greetingName: document.querySelector("#account-greeting-name").value })),
  }, submitButton);
});

async function refreshAccountNavigation() {
  const response = await fetch("/api/account", { cache: "no-store" }).catch(() => null);
  const account = response?.ok ? await response.json().catch(() => null) : null;
  const signedIn = Boolean(account?.username);
  startPlanLink.textContent = account?.trainer ? "Open coach dashboard" : "Open your plan";
  dashboardLink.hidden = !signedIn;
  accountButton.hidden = signedIn;
  homeCreateAccount.hidden = signedIn;
  startPlanLink.hidden = !signedIn;
  return signedIn;
}

async function enterDashboard(event) {
  if (event.currentTarget instanceof HTMLAnchorElement &&
      (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
  event.preventDefault();
  if (checkingSession) return;

  const create = event.currentTarget === homeCreateAccount;
  checkingSession = true;
  try {
    if (await refreshAccountNavigation()) {
      window.location.assign("/dashboard");
    } else {
      openAccount(create);
    }
  } finally {
    checkingSession = false;
  }
}

accountButton.addEventListener("click", enterDashboard);
dashboardLink.addEventListener("click", enterDashboard);
homeCreateAccount.addEventListener("click", enterDashboard);
startPlanLink.addEventListener("click", enterDashboard);

window.addEventListener("pageshow", event => {
  if (event.persisted) refreshAccountNavigation();
});
refreshAccountNavigation();
