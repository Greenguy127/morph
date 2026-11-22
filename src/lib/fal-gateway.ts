import { fal } from "@fal-ai/client";
import {
  FAL_ENDPOINT,
  type FalGateway,
  type MorphInput,
  type QueueSnapshot,
} from "@/lib/morph";

export function createFalGateway(): FalGateway {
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
      return {
        status: snapshot.status,
        queuePosition:
          snapshot.status === "IN_QUEUE" ? snapshot.queue_position : undefined,
      };
    },
    async result(requestId) {
      const result = await fal.queue.result(FAL_ENDPOINT, { requestId });
      return { videoUrl: result.data.video.url };
    },
    cancel(requestId) {
      return fal.queue.cancel(FAL_ENDPOINT, { requestId });
    },
  };
}
