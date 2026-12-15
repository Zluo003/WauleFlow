import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { chmod, mkdir, readFile, writeAtomic } from "@wauleflow/file";
import conf from "@/utils/conf";

const cipherAlgorithm = "aes-256-gcm";
const ivBytes = 12;
const keyBytes = 32;
const authAad = Buffer.from("newyingzo.authSession.v1", "utf8");
const envelopeVersion = 1;

export type StoredAuthSession = {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userId: number;
  email: string;
  username: string;
  updatedAt: number;
};

type EncryptedEnvelope = {
  version: number;
  iv: string;
  tag: string;
  ciphertext: string;
};

function getAuthDataDir() {
  return dirname(conf.path);
}

function getKeyFilePath() {
  return join(getAuthDataDir(), "authSession.key");
}

function getSessionFilePath() {
  return join(getAuthDataDir(), "authSession.enc");
}

let cachedKey: Buffer | null = null;
let keyInitPromise: Promise<Buffer> | null = null;

async function ensureMasterKey(): Promise<Buffer> {
  if (cachedKey) return cachedKey;
  if (keyInitPromise) return keyInitPromise;
  keyInitPromise = (async () => {
    const dir = getAuthDataDir();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const keyPath = getKeyFilePath();
    try {
      const existing = await readFile(keyPath);
      if (existing.byteLength === keyBytes) {
        cachedKey = existing;
        return existing;
      }
      const hex = existing.toString("utf8").trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        const parsed = Buffer.from(hex, "hex");
        cachedKey = parsed;
        return parsed;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const freshKey = randomBytes(keyBytes);
    try {
      await writeAtomic(keyPath, freshKey, { exclusive: true, mode: 0o600 });
      cachedKey = freshKey;
      return freshKey;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const raceKey = await readFile(keyPath);
      if (raceKey.byteLength === keyBytes) {
        cachedKey = raceKey;
        return raceKey;
      }
      throw new Error("本地会话密钥文件格式无效");
    }
  })();
  try {
    return await keyInitPromise;
  } finally {
    keyInitPromise = null;
  }
}

export async function saveEncryptedSession(session: StoredAuthSession | null): Promise<void> {
  const key = await ensureMasterKey();
  const iv = randomBytes(ivBytes);
  const cipher = createCipheriv(cipherAlgorithm, key, iv);
  cipher.setAAD(authAad);
  const plaintext = Buffer.from(JSON.stringify({ session }), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope: EncryptedEnvelope = {
    version: envelopeVersion,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
  const sessionPath = getSessionFilePath();
  await writeAtomic(sessionPath, JSON.stringify(envelope), { mode: 0o600 });
  if (process.platform !== "win32") {
    await chmod(sessionPath, 0o600).catch(() => {});
  }
}

export async function loadEncryptedSession(): Promise<StoredAuthSession | null> {
  const sessionPath = getSessionFilePath();
  let rawText: string;
  try {
    rawText = await readFile(sessionPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const envelope = JSON.parse(rawText) as Partial<EncryptedEnvelope>;
    if (
      envelope.version !== envelopeVersion
      || typeof envelope.iv !== "string"
      || typeof envelope.tag !== "string"
      || typeof envelope.ciphertext !== "string"
    ) {
      return null;
    }
    const key = await ensureMasterKey();
    const iv = Buffer.from(envelope.iv, "base64");
    const tag = Buffer.from(envelope.tag, "base64");
    const ciphertext = Buffer.from(envelope.ciphertext, "base64");
    if (iv.byteLength !== ivBytes || tag.byteLength !== 16) return null;
    const decipher = createDecipheriv(cipherAlgorithm, key, iv);
    decipher.setAAD(authAad);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(decrypted) as { session?: StoredAuthSession | null };
    const session = parsed.session;
    if (
      !session
      || typeof session.sessionId !== "string"
      || typeof session.accessToken !== "string"
      || !session.accessToken.trim()
      || typeof session.userId !== "number"
    ) {
      return null;
    }
    return session;
  } catch {
    // 密文损坏或密钥不匹配时按未登录处理，避免阻断客户端启动。
    return null;
  }
}
