import { connection } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  await connection();
  return Response.json(
    { ok: true },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
