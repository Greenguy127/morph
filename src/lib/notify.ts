import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  generateVAPIDKeys,
  sendNotification,
  setVapidDetails,
} from "web-push";
import type { PushSubscriptionRecord } from "@/lib/checkpoint";

const FILE = path.join(tmpdir(), "morph-vapid.json");

type Keys = { publicKey: string; privateKey: string };

async function loadKeys(): Promise<Keys> {
  const publicKey = process.env.MORPH_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.MORPH_VAPID_PRIVATE_KEY?.trim();
  if (publicKey && privateKey) return { publicKey, privateKey };
  try {
    const saved = JSON.parse(await readFile(FILE, "utf8")) as Keys;
    if (saved.publicKey && saved.privateKey) return saved;
  } catch {
    /* Generate a key for this instance. */
  }
  const generated = generateVAPIDKeys();
  await mkdir(path.dirname(FILE), { recursive: true });
  await writeFile(FILE, JSON.stringify(generated), { mode: 0o600 });
  return generated;
}

export async function vapidPublicKey(): Promise<string> {
  return (await loadKeys()).publicKey;
}

export async function sendPush(
  subscription: PushSubscriptionRecord,
  payload: { title: string; body: string; url: string },
): Promise<void> {
  const keys = await loadKeys();
  const subject =
    process.env.MORPH_VAPID_SUBJECT?.trim() || "mailto:morph@localhost";
  setVapidDetails(subject, keys.publicKey, keys.privateKey);
  await sendNotification(
    {
      endpoint: subscription.endpoint,
      keys: subscription.keys,
    },
    JSON.stringify(payload),
  );
}
