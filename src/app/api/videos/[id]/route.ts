import { connection } from "next/server";
import { videoResponse } from "@/lib/video-store";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await context.params;
  return videoResponse(id, request);
}
