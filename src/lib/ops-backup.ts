import crypto from "crypto";
import { Prisma } from "@prisma/client";
import { db } from "./db";

/**
 * Same logical backup format as scripts/db-backup.ts, built in-process for the
 * protected /api/ops/backup endpoint used by the offsite backup workflow.
 */

type DmmfModel = { name: string; fields: Array<{ name: string; type: string }> };

function encodeValue(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return { $bytes: value.toString("base64") };
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { toFixed?: unknown }).toFixed === "function" &&
    (value as { constructor?: { name?: string } }).constructor?.name === "Decimal"
  ) {
    return { $decimal: String(value) };
  }
  return value;
}

function delegate(modelName: string): { findMany: () => Promise<Record<string, unknown>[]> } {
  const key = modelName[0].toLowerCase() + modelName.slice(1);
  const found = (db as unknown as Record<string, unknown>)[key];
  if (!found) throw new Error(`No Prisma delegate for model ${modelName} (${key})`);
  return found as { findMany: () => Promise<Record<string, unknown>[]> };
}

export interface LogicalBackupResult {
  json: string;
  sha256: string;
  tables: number;
  rows: number;
  bytes: number;
  createdAt: string;
}

export async function buildLogicalBackup(now = new Date()): Promise<LogicalBackupResult> {
  const models = Prisma.dmmf.datamodel.models as unknown as DmmfModel[];
  const tables: Record<string, Record<string, unknown>[]> = {};
  const counts: Record<string, number> = {};
  for (const model of models) {
    const rows = await delegate(model.name).findMany();
    tables[model.name] = rows;
    counts[model.name] = rows.length;
  }
  const payload = JSON.stringify({ tables }, encodeValue);
  const payloadSha256 = crypto.createHash("sha256").update(payload).digest("hex");
  const provider = process.env.DATABASE_URL?.startsWith("postgres")
    ? "postgresql"
    : process.env.DATABASE_URL?.startsWith("file:")
      ? "sqlite"
      : "unknown";
  const document = {
    format: "mylittleba-logical-backup",
    version: 1,
    createdAt: now.toISOString(),
    provider,
    tables,
    counts,
    payloadSha256,
  };
  const json = JSON.stringify(document, encodeValue, 2);
  const rows = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return {
    json,
    sha256: payloadSha256,
    tables: models.length,
    rows,
    bytes: Buffer.byteLength(json),
    createdAt: document.createdAt,
  };
}
