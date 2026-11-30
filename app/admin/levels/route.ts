import template from "../../../site/admin.html?raw";
import { adminUsername, signedInAccount } from "@/lib/steady-account";
import { adminPageHeaders as headers, readAdminForm } from "@/lib/steady-admin";
import { planCalendar } from "@/lib/diet-calendar";
import { editLevelDraft, oppaExerciseSettings, renderLevelEditor, renderOppaExerciseEditor, saveLevels } from "@/lib/steady-level-editor";

export const dynamic = "force-dynamic";

async function levelsResponse(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (account?.username !== adminUsername) {
      return new Response("Page unavailable.", { status: 404, headers });
    }
    const url = new URL(request.url);
    const commitment = url.searchParams.get("type") === "exercise" ? "exercise" : "diet";
    const week = planCalendar(new Date()).firstMonday;
    const exercise = commitment === "exercise";
    if (exercise && url.searchParams.get("editor") === "json") return await oppaExerciseSettings(request, week);
    let status = url.searchParams.get("status") === "saved" ? "saved" : null;
    let attempt: URLSearchParams | undefined;
    if (request.method === "POST") {
      const form = await readAdminForm(request, url, 750_000);
      if (form instanceof Response) return form;
      attempt = form;
      const editingDraft = ["insert", "cancel-insertion", "add-rule", "remove-rule"].some(name => form.has(name));
      status = editingDraft
        ? await editLevelDraft(commitment, week, form)
        : await saveLevels(commitment, week, form);
      if (status === "saved") {
        return new Response(null, { status: 303, headers: {
          ...headers, Location: "/admin/levels?type=" + commitment + "&status=saved",
        } });
      }
    }
    const newExerciseEditor = exercise && request.method === "GET";
    const content = newExerciseEditor ? renderOppaExerciseEditor(week, status === "saved") :
      await renderLevelEditor(commitment, week, status, status === "stale" ? undefined : attempt);
    const page = template.replace("Admin · Steady", "Plan levels · Steady")
      .replace("<body>", newExerciseEditor ? '<body data-view="admin-exercise">' : "<body>")
      .replace("<!-- admin-heading -->", '<p class="admin-back"><a href="/admin">Admin</a></p>')
      .replace("<h1>Admin</h1>", "<h1>Plan levels</h1>")
      .replace("<!-- user-progress -->", () => content);
    return new Response(page, { status: status === "invalid" ? 400 : status === "stale" ? 409 : 200, headers });
  } catch (error) {
    console.error("Steady level settings failed", error instanceof Error ? error.name : "Error");
    return new Response("Level settings are temporarily unavailable.", { status: 503, headers });
  }
}

export const GET = levelsResponse;
export const POST = levelsResponse;
