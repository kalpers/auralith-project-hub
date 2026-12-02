import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

type Settings = { memory: number; passes: number; parallelism: number };

const CURRENT: Settings = { memory: 19456, passes: 2, parallelism: 1 };
const MAX_CONCURRENT = 4;

let running = 0;
const waiting: (() => void)[] = [];

/** Limits hashing so many simultaneous sign-ins can't exhaust memory. */
async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

function derive(password: string, salt: Buffer, settings: Settings): Promise<Buffer> {
  return limited(
    () =>
      new Promise((resolve, reject) => {
        argon2(
          "argon2id",
          { message: password.normalize("NFC"), nonce: salt, tagLength: 32, ...settings },
          (error, key) => (error ? reject(error) : resolve(key)),
        );
      }),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, CURRENT);
  const { memory, passes, parallelism } = CURRENT;
  return `argon2id$m=${memory},t=${passes},p=${parallelism}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

const FORMAT = /^argon2id\$m=(\d+),t=(\d+),p=(\d+)\$([\w-]+)\$([\w-]+)$/;

/** With no stored hash, does the same work and returns false. */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (stored === null) {
    await derive(password, randomBytes(16), CURRENT);
    return false;
  }

  const match = FORMAT.exec(stored);
  if (!match) throw new Error("Unreadable password hash");
  const [, memory, passes, parallelism, salt, key] = match;
  const actual = await derive(password, Buffer.from(salt, "base64url"), {
    memory: Number(memory),
    passes: Number(passes),
    parallelism: Number(parallelism),
  });
  const expected = Buffer.from(key, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
