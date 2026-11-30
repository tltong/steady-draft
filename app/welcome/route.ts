import page from "../../site/welcome.html?raw";
import { signedInAccount } from "@/lib/steady-account";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const account = await signedInAccount(request);
  const headers = { "Cache-Control": "private, no-store" };
  const redirect = !account ? "/" : account.trainer ? "/coach" : !account.onboarding ? "/dashboard" : null;
  if (redirect) {
    return new Response(null, { status: 302, headers: { ...headers, Location: redirect } });
  }
  const team = account?.coachTeam === "noona" ? "noona" : "oppa";
  return new Response(page.replace('data-coach-team="oppa"', `data-coach-team="${team}"`), {
    headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
  });
}
