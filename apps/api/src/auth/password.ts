import { type Algorithm, hash, verify } from "@node-rs/argon2";

// @node-rs/argon2 Algorithm.Argon2id === 2 (ambient const enum cannot be read under isolatedModules)
const ARGON2ID = 2 as Algorithm;

const ARGON2ID_OPTIONS = {
  algorithm: ARGON2ID,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(plainPassword: string): Promise<string> {
  return hash(plainPassword, ARGON2ID_OPTIONS);
}

export async function verifyPassword(passwordHash: string, plainPassword: string): Promise<boolean> {
  try {
    return await verify(passwordHash, plainPassword, ARGON2ID_OPTIONS);
  } catch {
    return false;
  }
}
