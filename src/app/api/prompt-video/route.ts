import { connection } from "next/server";
import { createPromptVideoGateway } from "@/lib/fal-gateway";
import { passcodeOk } from "@/lib/passcode";
import { downloadProviderVideo } from "@/lib/provider-video";
import { runPromptVideo } from "@/lib/prompt-video-run";
import { reserveVideo } from "@/lib/video-store";
import { burnAiWatermarkFile } from "@/lib/watermark";
import { handlePromptVideo } from "./handler";

export const maxDuration = 800;

export async function POST(request: Request) {
  await connection();
  if (!passcodeOk(request)) {
    return Response.json({ error: "Enter the access code first." }, { status: 401 });
  }
  return handlePromptVideo(request, {
    hasKey: () => Boolean(process.env.FAL_KEY?.trim()),
    run: (args) =>
      runPromptVideo({
        ...args,
        gateway: createPromptVideoGateway(),
        download: downloadProviderVideo,
      }),
    watermark: burnAiWatermarkFile,
    reserve: reserveVideo,
  });
}
