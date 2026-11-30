import { accountStatus } from "@/lib/steady-account";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return accountStatus(request);
}
