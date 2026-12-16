import { connection } from "next/server";
import { readCheckpoint, writeCheckpoint, type PushSubscriptionRecord } from "@/lib/checkpoint";
import { getTransformJob } from "@/lib/jobs";
import { vapidPublicKey } from "@/lib/notify";
import { passcodeOk } from "@/lib/passcode";

export async function GET() {
  await connection();
  const publicKey = await vapidPublicKey();
  return Response.json(
    { publicKey },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  await connection();
  if (!passcodeOk(request)) {
    return Response.json({ error: "Enter the access code first." }, { status: 401 });
  }
  let body: { jobId?: unknown; subscription?: PushSubscriptionRecord };
  try {
    body = (await request.json()) as { jobId?: unknown; subscription?: PushSubscriptionRecord };
  } catch {
    return Response.json({ error: "Could not read that subscription." }, { status: 400 });
  }
  const jobId = typeof body.jobId === "string" ? body.jobId : "";
  const subscription = body.subscription;
  if (
    !jobId ||
    !subscription ||
    typeof subscription.endpoint !== "string" ||
    !subscription.keys ||
    typeof subscription.keys.p256dh !== "string" ||
    typeof subscription.keys.auth !== "string"
  ) {
    return Response.json({ error: "Choose a running transformation first." }, { status: 400 });
  }
  const job = getTransformJob(jobId);
  if (!job) {
    return Response.json(
      { error: "That transformation could not be found." },
      { status: 404 },
    );
  }
  const record: PushSubscriptionRecord = {
    endpoint: subscription.endpoint,
    keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
  };
  job.setPush(record);
  const saved = await readCheckpoint(job.workDir);
  if (saved) {
    saved.push = record;
    await writeCheckpoint(job.workDir, saved);
  }
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
