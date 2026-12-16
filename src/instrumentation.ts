export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { resumeSavedJobs } = await import("@/lib/resume-jobs");
  await resumeSavedJobs().catch((error: unknown) => {
    console.error("morph resume failed", error);
  });
}
