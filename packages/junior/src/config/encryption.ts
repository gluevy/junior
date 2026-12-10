// The encryption group: keys for secrets at rest.
import { hkdfSync } from "node:crypto";
import * as z from "zod";
import type { Env } from "@/config/fields";

const ENCRYPTION_KEY_BYTES = 32;
const DERIVED_ENCRYPTION_KEY_ID = "secret-v1";
const DERIVED_ENCRYPTION_SALT = "junior-encryption-v1";
const DERIVED_ENCRYPTION_INFO = "secrets-at-rest";
const ENCRYPTION_KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const ENCRYPTION_KEY_MATERIAL_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
/** How to generate a key, for the missing-keys error. */
export const ENCRYPTION_KEYS_HINT =
  "Generate a key with: " +
  `node -e "console.log('k1:' + require('node:crypto').randomBytes(32).toString('base64url'))"`;

// A key is 32 random bytes in base64 or base64url.
function isEncryptionKeyMaterial(material: string): boolean {
  return (
    ENCRYPTION_KEY_MATERIAL_PATTERN.test(material) &&
    Buffer.from(material, "base64").length === ENCRYPTION_KEY_BYTES
  );
}

/**
 * Keys for secrets at rest, as plain data. `createEncryptionKeyring` builds
 * the keyring. Startup fails when they are missing or invalid.
 */
export const encryptionSchema = z
  .strictObject({
    /** Key for new values. */
    activeKeyId: z.string(),
    /** Every key that decrypts, as base64 key material. */
    keys: z
      .array(
        z.strictObject({
          id: z.string().regex(ENCRYPTION_KEY_ID_PATTERN),
          key: z
            .string()
            .refine(
              isEncryptionKeyMaterial,
              `must be ${ENCRYPTION_KEY_BYTES} bytes in base64`,
            ),
        }),
      )
      .min(1),
  })
  .refine(
    ({ keys }) => new Set(keys.map(({ id }) => id)).size === keys.length,
    { message: "must not repeat a key id", path: ["keys"] },
  )
  .refine(
    ({ activeKeyId, keys }) => keys.some(({ id }) => id === activeKeyId),
    {
      message: "must name a listed key",
      path: ["activeKeyId"],
    },
  );

/** Env var that sets each encryption field, for error messages. */
export const encryptionEnvNames: Record<string, string> = {
  encryption: "JUNIOR_ENCRYPTION_KEYS",
  "encryption.activeKeyId": "JUNIOR_ENCRYPTION_KEY_ID",
};

function parseEncryptionKey(
  entry: string,
  index: number,
  juniorSecret: string | undefined,
) {
  if (entry === DERIVED_ENCRYPTION_KEY_ID) {
    if (!juniorSecret) {
      throw new Error(
        `JUNIOR_ENCRYPTION_KEYS entry "${DERIVED_ENCRYPTION_KEY_ID}" requires JUNIOR_SECRET`,
      );
    }
    return {
      id: DERIVED_ENCRYPTION_KEY_ID,
      key: deriveEncryptionKey(juniorSecret),
    };
  }
  const separator = entry.indexOf(":");
  const id = entry.slice(0, separator).trim();
  const key = entry.slice(separator + 1).trim();
  // Errors name the entry, never the key material.
  if (separator < 0 || !ENCRYPTION_KEY_ID_PATTERN.test(id)) {
    throw new Error(
      `JUNIOR_ENCRYPTION_KEYS entry ${index + 1} must be <id>:<key> with an id of letters, digits, ".", "_", or "-"`,
    );
  }
  if (!isEncryptionKeyMaterial(key)) {
    throw new Error(
      `JUNIOR_ENCRYPTION_KEYS key "${id}" must be ${ENCRYPTION_KEY_BYTES} bytes in base64`,
    );
  }
  return { id, key };
}

function deriveEncryptionKey(secret: string): string {
  return Buffer.from(
    hkdfSync(
      "sha256",
      secret,
      DERIVED_ENCRYPTION_SALT,
      DERIVED_ENCRYPTION_INFO,
      ENCRYPTION_KEY_BYTES,
    ),
  ).toString("base64url");
}

/**
 * `JUNIOR_ENCRYPTION_KEYS` lists `<id>:<key>` entries, comma-separated.
 * `JUNIOR_ENCRYPTION_KEY_ID` names the key for new values; it is optional
 * when there is one key. When `JUNIOR_ENCRYPTION_KEYS` is unset, Junior
 * derives a single key from `JUNIOR_SECRET`.
 */
export function readEncryption(
  env: Env,
): z.input<typeof encryptionSchema> | undefined {
  const entries = (env["JUNIOR_ENCRYPTION_KEYS"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const juniorSecret = env["JUNIOR_SECRET"]?.trim();
  if (entries.length === 0) {
    if (!juniorSecret) {
      return undefined;
    }
    const requestedKeyId = env["JUNIOR_ENCRYPTION_KEY_ID"]?.trim();
    if (requestedKeyId && requestedKeyId !== DERIVED_ENCRYPTION_KEY_ID) {
      throw new Error(
        `JUNIOR_ENCRYPTION_KEY_ID "${requestedKeyId}" is not in JUNIOR_ENCRYPTION_KEYS`,
      );
    }
    return {
      activeKeyId: DERIVED_ENCRYPTION_KEY_ID,
      keys: [
        {
          id: DERIVED_ENCRYPTION_KEY_ID,
          key: deriveEncryptionKey(juniorSecret),
        },
      ],
    };
  }
  const keys = entries.map((entry, index) =>
    parseEncryptionKey(entry, index, juniorSecret),
  );
  if (new Set(keys.map(({ id }) => id)).size !== keys.length) {
    throw new Error("JUNIOR_ENCRYPTION_KEYS must not repeat a key id");
  }
  const activeKeyId =
    env["JUNIOR_ENCRYPTION_KEY_ID"]?.trim() ||
    (keys.length === 1 ? keys[0]?.id : undefined);
  if (!activeKeyId) {
    throw new Error(
      "JUNIOR_ENCRYPTION_KEY_ID is required when JUNIOR_ENCRYPTION_KEYS has more than one key",
    );
  }
  if (!keys.some(({ id }) => id === activeKeyId)) {
    throw new Error(
      `JUNIOR_ENCRYPTION_KEY_ID "${activeKeyId}" is not in JUNIOR_ENCRYPTION_KEYS`,
    );
  }
  return { activeKeyId, keys };
}
