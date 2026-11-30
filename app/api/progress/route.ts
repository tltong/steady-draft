import { getDb } from "@/db";
import { signedInAccount } from "@/lib/steady-account";
import { planJson } from "@/lib/steady-programme";
import { readProgress } from "@/lib/steady-progress";
import { trainerCoachProfile } from "@/lib/steady-trainer";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (!account || account.trainer) return planJson({ error: "Sign in to your user account." }, 401);

    const db = getDb();
    const { maintaining, ...progress } = await readProgress(db, account.id, new Date());
    const coach = maintaining && account.coachLinked ? await trainerCoachProfile(db, account.id) : null;
    const celebration = maintaining ? {
      team: account.coachLinked ? "personal" : account.coachTeam,
      photo: coach?.poses.celebrate?.url || coach?.mainPhoto || null,
      coachName: coach?.name ?? null,
    } : null;
    return planJson({ ...progress, celebration });
  } catch (error) {
    console.error("Steady progress request failed", error instanceof Error ? error.name : "Error");
    return planJson({ error: "Couldn’t load your progress. Please try again." }, 503);
  }
}
