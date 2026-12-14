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
