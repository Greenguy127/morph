import { connection } from "next/server";
import { createFalGateway } from "@/lib/fal-gateway";
import { prepareFrame } from "@/lib/images";
import { runMorph } from "@/lib/morph";
import { downloadProviderVideo } from "@/lib/provider-video";
import { reserveVideo } from "@/lib/video-store";
import { burnAiWatermarkFile } from "@/lib/watermark";
import { handleTransform } from "./handler";

export const maxDuration = 800;

function passcodeOk(request: Request) {
  const expected = process.env.MORPH_PASSCODE?.trim();
  if (!expected) return true;
  const provided = request.headers.get("x-morph-passcode")?.trim() ?? "";
  return provided === expected;
}

export async function POST(request: Request) {
  await connection();
  if (!passcodeOk(request)) {
    return Response.json({ error: "Enter the access code first." }, { status: 401 });
  }
  return handleTransform(request, {
    hasKey: () => Boolean(process.env.FAL_KEY?.trim()),
    prepare: prepareFrame,
    run: (args) => runMorph({ ...args, gateway: createFalGateway() }),
    download: downloadProviderVideo,
    watermark: burnAiWatermarkFile,
    reserve: reserveVideo,
  });
}
