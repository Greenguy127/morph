import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { connection } from "next/server";
import { jobFramePath } from "@/lib/jobs";
import { KEYFRAME_INBETWEEN_COUNT } from "@/lib/keyframe-plan";
import { passcodeOk } from "@/lib/passcode";

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; index: string }> },
) {
  await connection();
  if (!passcodeOk(request)) {
    return new Response("Enter the access code first.", {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const { id, index } = await context.params;
  const frame = Number(index);
  if (
    !JOB_ID.test(id) ||
    !Number.isInteger(frame) ||
    frame < 1 ||
    frame > KEYFRAME_INBETWEEN_COUNT
  ) {
    return new Response("Not found", { status: 404 });
  }
  const filePath = jobFramePath(id, frame);
  if (!filePath) return new Response("Not found", { status: 404 });
  const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream;
  return new Response(stream, {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "no-store",
    },
  });
}
