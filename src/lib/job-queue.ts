/**
 * One transform at a time per server process. Render's free plan has 512 MB,
 * and each job holds decoded photos plus an ffmpeg watermark pass.
 */
let jobChain: Promise<unknown> = Promise.resolve();

export function enqueueJob<T>(job: () => Promise<T>): Promise<T> {
  const turn = jobChain.then(job, job);
  jobChain = turn.catch(() => undefined);
  return turn;
}
