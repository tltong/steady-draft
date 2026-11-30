import { mediaResponse } from "@/lib/trainer-media";

export const dynamic = "force-dynamic";

async function handler(request: Request, { params }: { params: Promise<{ trainer: string; slot: string }> }) {
  const { trainer, slot } = await params;
  return mediaResponse(request, trainer, slot);
}

export const GET = handler;
export const POST = handler;
export const DELETE = handler;
