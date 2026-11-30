import { accountAction } from "@/lib/steady-account";

export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
  const { action } = await context.params;
  return accountAction(request, action);
}
