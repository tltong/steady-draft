import dashboard from "../../site/dashboard.html?raw";
import { escapeHtml } from "@/lib/escape-html";
import { adminUsername, signedInAccount } from "@/lib/steady-account";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const account = await signedInAccount(request);
  if (!account) {
    return new Response(null, { status: 302, headers: { ...headers, Location: "/" } });
  }
  if (account.trainer) return new Response(null, { status: 302, headers: { ...headers, Location: "/coach" } });
  if (account.onboarding) return new Response(null, { status: 302, headers: { ...headers, Location: "/welcome" } });
  const adminLink = account.username === adminUsername
    ? '<a class="admin-dashboard-link" href="/admin">Admin</a>'
    : "";
  const name = escapeHtml(account.greetingName ?? "");
  const team = account.coachTeam === "noona" ? "noona" : "oppa";
  return new Response(dashboard.replace("<!-- admin-link -->", adminLink)
    .replace('data-greeting-name=""', () => `data-greeting-name="${name}"`)
    .replace('<bdi id="greeting-name-label">Your name</bdi>', () => `<bdi id="greeting-name-label">${name || "Your name"}</bdi>`)
    .replace('data-coach-team="oppa"', `data-coach-team="${team}"`)
    .replace('data-coach-linked="false"', `data-coach-linked="${Boolean(account.coachLinked)}"`), {
    headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
  });
}
