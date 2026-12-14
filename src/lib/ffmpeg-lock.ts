/**
 * One ffmpeg (or ffprobe) at a time. A 512 MB container cannot decode two
 * clips at once; the watermark pass and the keyframe join share this lock.
 */
let chain: Promise<unknown> = Promise.resolve();

export function withFfmpegLock<T>(job: () => Promise<T>): Promise<T> {
  const turn = chain.then(job, job);
  chain = turn.catch(() => undefined);
  return turn;
}
