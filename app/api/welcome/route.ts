import { and, eq, exists, isNotNull, isNull, notExists } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, trainerLinks } from "@/db/schema";
import { isSameOriginJson, signedInAccount } from "@/lib/steady-account";
import { planJson as json } from "@/lib/steady-programme";
import { trainerCoachProfile } from "@/lib/steady-trainer";

export const dynamic = "force-dynamic";

type Action = { action?: unknown; plan?: unknown };

async function welcome(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (!account) return json({ error: "Sign in to Steady." }, 401);
    if (account.trainer || !account.onboarding) return json({ stage: "done" });
    const db = getDb();
    if (request.method === "GET") {
      const coach = await trainerCoachProfile(db, account.id);
      return coach ? json({ stage: "trainer", coach }) : json({ stage: account.onboarding });
    }
    if (!isSameOriginJson(request)) return json({ error: "Open your welcome guide and try again." }, 403);
    const change = await request.json<Action>().catch(() => null);
    const activeLink = db.select({ id: trainerLinks.id }).from(trainerLinks)
      .where(and(eq(trainerLinks.studentId, account.id), isNull(trainerLinks.endedAt)));
    const pending = and(eq(accounts.id, account.id), isNotNull(accounts.onboarding));
    if (change?.action === "oppa") {
      const updated = await db.update(accounts).set({ onboarding: "oppa" })
        .where(and(pending, notExists(activeLink))).returning({ id: accounts.id }).get();
      if (updated) return json({ stage: "oppa" });
    } else if (change?.action === "finish" && (change.plan === "oppa" || change.plan === "trainer")) {
      const selected = change.plan === "trainer" ? exists(activeLink)
        : and(eq(accounts.onboarding, "oppa"), notExists(activeLink));
      const updated = await db.update(accounts).set({ onboarding: null })
        .where(and(pending, selected)).returning({ id: accounts.id }).get();
      if (updated) return json({ stage: "done" });
    } else {
      return json({ error: "Choose a welcome guide action." }, 400);
    }
    return json({ error: "Your coach selection changed. Reload to continue." }, 409);
  } catch {
    return json({ error: "Your welcome guide is temporarily unavailable. Please try again." }, 503);
  }
}

export const GET = welcome;
export const POST = welcome;
