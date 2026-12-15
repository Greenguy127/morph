import { connection } from "next/server";
import { joinKeyframeClips } from "@/lib/concat";
import { createFalGateway } from "@/lib/fal-gateway";
import { runKeyframePipeline } from "@/lib/keyframe-run";
import { runMorph } from "@/lib/morph";
import { passcodeOk } from "@/lib/passcode";
import { downloadProviderFile, downloadProviderVideo } from "@/lib/provider-video";
import { reserveVideo } from "@/lib/video-store";
import { burnAiWatermarkFile, burnAiWatermarkImage } from "@/lib/watermark";
import { handleTransform } from "./handler";

export const maxDuration = 800;

export async function POST(request: Request) {
  await connection();
  if (!passcodeOk(request)) {
    return Response.json({ error: "Enter the access code first." }, { status: 401 });
  }
  return handleTransform(request, {
    hasKey: () => Boolean(process.env.FAL_KEY?.trim()),
    run: (args) => runMorph({ ...args, gateway: createFalGateway() }),
    runKeyframes: (args) => {
      const gateway = createFalGateway();
      return runKeyframePipeline({
        ...args,
        upload: (file) => gateway.upload(file),
        images: gateway,
        video: gateway,
        download: downloadProviderFile,
        join: joinKeyframeClips,
      });
    },
    download: downloadProviderVideo,
    watermark: burnAiWatermarkFile,
    watermarkImage: burnAiWatermarkImage,
    join: joinKeyframeClips,
    reserve: reserveVideo,
  });
}
