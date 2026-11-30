import template from "../../site/admin.html?raw";
import { adminUsername, signedInAccount } from "@/lib/steady-account";
import { adminPageHeaders as headers, readAdminForm, renderAdminRecords, saveUserLevel } from "@/lib/steady-admin";
import { cleanTrainerFiles, removeSteadyAccount } from "@/lib/steady-account-removal";

export const dynamic = "force-dynamic";

async function adminResponse(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (account?.username !== adminUsername) {
      return new Response("Page unavailable.", { status: 404, headers });
    }
    const url = new URL(request.url);
    if (request.method === "POST") {
      const form = await readAdminForm(request, url, 1024);
      if (form instanceof Response) return form;
      if (form.get("action") === "remove-account") {
        const trainer = url.searchParams.has("trainer");
        const username = url.searchParams.get(trainer ? "trainer" : "user");
        const id = form.get("account");
        if (!id || !username || username === adminUsername) {
          return new Response("Record unavailable.", { status: 404, headers });
        }
        if (form.get("username") !== username) {
          const params = new URLSearchParams({ [trainer ? "trainer" : "user"]: username, remove: "confirm", error: "username" });
          return new Response(null, { status: 303, headers: { ...headers, Location: "/admin?" + params } });
        }
        const removed = await removeSteadyAccount(id, username, trainer);
        if (!removed) return new Response("Record unavailable.", { status: 404, headers });
        const notice = removed.cleanupComplete ? "removed" : "cleanup-pending";
        return new Response(null, { status: 303, headers: {
          ...headers, Location: trainer ? "/admin?view=trainers&status=" + notice : "/admin?status=" + notice,
        } });
      }
      if (form.get("action") === "cleanup-files") {
        const id = form.get("account");
        const complete = id && await cleanTrainerFiles(id);
        return new Response(null, { status: 303, headers: {
          ...headers, Location: "/admin?view=trainers&status=" + (complete ? "files-removed" : "retry-needed"),
        } });
      }
      const result = await saveUserLevel(url.searchParams, form, new Date());
      if (!result) return new Response("User unavailable.", { status: 404, headers });
      if (result.saved) return new Response(null, { status: 303, headers: { ...headers, Location: result.location } });
      return new Response(result.error, { status: result.status, headers });
    }
    const content = await renderAdminRecords(url.searchParams, new Date());
    if (content === null) return new Response("Record unavailable.", { status: 404, headers });
    const trainers = url.searchParams.has("trainer") || url.searchParams.get("view") === "trainers";
    const navigation = `<nav class="plan-tabs trainer-nav" aria-label="Admin">
      <a href="/admin"${trainers ? "" : ' aria-current="page"'}>Users</a>
      <a href="/admin?view=trainers"${trainers ? ' aria-current="page"' : ""}>Coaches</a>
      <a href="/admin/levels">Manage plan levels</a>
    </nav>`;
    return new Response(template.replace("<!-- user-progress -->", () => navigation + content), { headers });
  } catch (error) {
    console.error("Steady admin request failed", error instanceof Error ? error.name : "Error");
    return new Response("Progress is temporarily unavailable.", { status: 503, headers });
  }
}

export const GET = adminResponse;
export const POST = adminResponse;
