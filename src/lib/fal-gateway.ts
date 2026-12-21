import { fal } from "@fal-ai/client";
import {
  KEYFRAME_IMAGE_ENDPOINT,
  type ImageEditInput,
  type ImageGateway,
} from "@/lib/keyframe-plan";
import {
  FAL_ENDPOINT,
  type FalGateway,
  type MorphInput,
  type QueueSnapshot,
} from "@/lib/morph";
import {
  PROMPT_VIDEO_ENDPOINT,
  PROMPT_VOICE_ENDPOINT,
  type PromptVideoInput,
} from "@/lib/prompt-video";
import type { PromptVideoGateway } from "@/lib/prompt-video-run";

function queueSnapshot(snapshot: {
  status: QueueSnapshot["status"];
  queue_position?: number;
}): QueueSnapshot {
  return {
    status: snapshot.status,
    queuePosition:
      snapshot.status === "IN_QUEUE" ? snapshot.queue_position : undefined,
  };
}

async function waitForVoice(requestId: string): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < 3 * 60 * 1000) {
    const snapshot = await fal.queue.status(PROMPT_VOICE_ENDPOINT, {
      requestId,
      logs: false,
    });
    if (snapshot.status === "COMPLETED") {
      const result = await fal.queue.result(PROMPT_VOICE_ENDPOINT, { requestId });
      const voiceId = (result.data as { voice_id?: string }).voice_id ?? "";
      if (!voiceId) throw new Error("Voice clone finished without a voice id.");
      return voiceId;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  await fal.queue.cancel(PROMPT_VOICE_ENDPOINT, { requestId }).catch(() => undefined);
  throw new Error("Voice clone took too long.");
}

export function createFalGateway(): FalGateway & ImageGateway {
  const key = process.env.FAL_KEY?.trim();
  if (key) {
    fal.config({ credentials: key });
  }

  return {
    upload(file) {
      return fal.storage.upload(file);
    },
    async submit(input: MorphInput) {
      const submitted = await fal.queue.submit(FAL_ENDPOINT, {
        input,
      });
      return { requestId: submitted.request_id };
    },
    async status(requestId): Promise<QueueSnapshot> {
      const snapshot = await fal.queue.status(FAL_ENDPOINT, {
        requestId,
        logs: false,
      });
      return queueSnapshot(snapshot);
    },
    async result(requestId) {
      const result = await fal.queue.result(FAL_ENDPOINT, { requestId });
      return { videoUrl: result.data.video.url };
    },
    cancel(requestId) {
      return fal.queue.cancel(FAL_ENDPOINT, { requestId });
    },
    async submitImage(input: ImageEditInput) {
      // safety_tolerance is fixed by ImageEditInput. Do not add a way to relax it.
      const submitted = await fal.queue.submit(KEYFRAME_IMAGE_ENDPOINT, {
        input,
      });
      return { requestId: submitted.request_id };
    },
    async imageStatus(requestId): Promise<QueueSnapshot> {
      const snapshot = await fal.queue.status(KEYFRAME_IMAGE_ENDPOINT, {
        requestId,
        logs: false,
      });
      return queueSnapshot(snapshot);
    },
    async imageResult(requestId) {
      const result = await fal.queue.result(KEYFRAME_IMAGE_ENDPOINT, {
        requestId,
      });
      const images = result.data.images as { url?: string }[] | undefined;
      return { imageUrl: images?.[0]?.url ?? "" };
    },
    cancelImage(requestId) {
      return fal.queue.cancel(KEYFRAME_IMAGE_ENDPOINT, { requestId });
    },
  };
}

export function createPromptVideoGateway(): PromptVideoGateway {
  const key = process.env.FAL_KEY?.trim();
  if (key) {
    fal.config({ credentials: key });
  }
  return {
    upload(file) {
      return fal.storage.upload(file);
    },
    async createVoice(voiceUrl) {
      // enable_safety_checker stays at its default of on. Do not send false.
      const submitted = await fal.queue.submit(PROMPT_VOICE_ENDPOINT, {
        input: { voice_url: voiceUrl },
      });
      return waitForVoice(submitted.request_id);
    },
    async submit(input: PromptVideoInput) {
      const submitted = await fal.queue.submit(PROMPT_VIDEO_ENDPOINT, {
        input,
      });
      return { requestId: submitted.request_id };
    },
    async status(requestId) {
      const snapshot = await fal.queue.status(PROMPT_VIDEO_ENDPOINT, {
        requestId,
        logs: false,
      });
      return queueSnapshot(snapshot);
    },
    async result(requestId) {
      const result = await fal.queue.result(PROMPT_VIDEO_ENDPOINT, { requestId });
      const video = result.data.video as { url?: string } | undefined;
      return { videoUrl: video?.url ?? "" };
    },
    cancel(requestId) {
      return fal.queue.cancel(PROMPT_VIDEO_ENDPOINT, { requestId });
    },
  };
}
