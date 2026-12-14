import { connection } from "next/server";
import { getTransformJob, jobSnapshot } from "@/lib/jobs";
import { passcodeOk } from "@/lib/passcode";

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  await connection();
  if (!passcodeOk(request)) {
    return Response.json(
      { error: "Enter the access code first." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  const { id } = await context.params;
  if (!JOB_ID.test(id)) {
    return Response.json(
      { error: "That transformation could not be found." },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  const job = getTransformJob(id);
  if (!job) {
    return Response.json(
      { error: "That transformation could not be found." },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  return Response.json(jobSnapshot(job), {
    headers: { "Cache-Control": "no-store" },
  });
}
