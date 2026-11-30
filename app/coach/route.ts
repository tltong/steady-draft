import page from "../../site/trainer.html?raw";
import { signedInAccount } from "@/lib/steady-account";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const account = await signedInAccount(request);
  const headers = { "Cache-Control": "private, no-store", "Content-Type": "text/html; charset=utf-8" };
  if (!account) return new Response(null, { status: 302, headers: { ...headers, Location: "/" } });
  if (account.onboarding) return new Response(null, { status: 302, headers: { ...headers, Location: "/welcome" } });
  if (!account.trainer) {
    const params = new URL(request.url).searchParams;
    const pane = new URLSearchParams({ plan: params.get("view") === "weight" ? "weight" : "coaches" });
    if (pane.get("plan") === "weight" && params.get("entry") === "start") pane.set("entry", "start");
    return new Response(null, { status: 302, headers: { ...headers, Location: "/dashboard?" + pane } });
  }
  return new Response(page.replace('data-view=""', 'data-view="trainer"'), { headers });
}
