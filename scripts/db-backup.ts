/**
 * Logical database backup + restore utility.
 *
 *   npx tsx scripts/db-backup.ts backup  [--file=backups/backup.json]
 *   npx tsx scripts/db-backup.ts restore --file=backups/backup.json [--replace]
 *
 * The backup is a single JSON document containing every model's rows, plus
 * per-table row counts and a SHA-256 of the payload. Restore requires an empty
 * database unless `--replace` is passed, inserts parents before children, and
 * verifies every table's final row count against the backup manifest.
 *
 * The script uses the generated Prisma client, so it works for the SQLite dev
 * DB and the Postgres production DB (generate the client for that provider
 * first, as scripts/start.sh / the Docker build already does).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadLocalEnv } from "./load-env";

loadLocalEnv();

type DmmfField = {
  name: string;
  kind: string;
  type: string;
  relationFromFields?: string[];
};

type DmmfModel = {
  name: string;
  fields: DmmfField[];
};

type BackupFile = {
  format: "mylittleba-logical-backup";
  version: 1;
  createdAt: string;
  provider: string;
  tables: Record<string, Record<string, unknown>[]>;
  counts: Record<string, number>;
  payloadSha256: string;
};

function flag(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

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

function reviveRow(model: DmmfModel, row: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const fields = new Map(model.fields.map((field) => [field.name, field]));
  for (const [key, raw] of Object.entries(row)) {
    const field = fields.get(key);
    if (!field) continue;
    let value = raw;
    if (field.type === "DateTime" && typeof value === "string") value = new Date(value);
    else if (field.type === "BigInt" && value && typeof value === "object" && "$bigint" in value) {
      value = BigInt(String((value as { $bigint: string }).$bigint));
    } else if (field.type === "Bytes" && value && typeof value === "object" && "$bytes" in value) {
      value = Buffer.from(String((value as { $bytes: string }).$bytes), "base64");
    } else if (
      field.type === "Decimal" &&
      value &&
      typeof value === "object" &&
      "$decimal" in value
    ) {
      value = String((value as { $decimal: string }).$decimal);
    }
    result[key] = value;
  }
  return result;
}

/** Parents before children, based on relation foreign keys. */
function orderModelsForInsert(models: DmmfModel[]): DmmfModel[] {
  const byName = new Map(models.map((model) => [model.name, model]));
  const deps = new Map<string, Set<string>>();
  for (const model of models) {
    const set = new Set<string>();
    for (const field of model.fields) {
      if (field.kind !== "object") continue;
      if (!field.relationFromFields || field.relationFromFields.length === 0) continue;
      if (field.type === model.name) continue; // self-relation handled inside the row
      if (byName.has(field.type)) set.add(field.type);
    }
    deps.set(model.name, set);
  }

  const ordered: DmmfModel[] = [];
  const remaining = new Set(models.map((model) => model.name));
  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter((name) => [...(deps.get(name) ?? [])].every((dep) => !remaining.has(dep)))
      .sort();
    if (ready.length === 0) {
      // Cyclic FKs (if any): keep the remaining models in deterministic order.
      for (const name of [...remaining].sort()) ordered.push(byName.get(name)!);
      break;
    }
    for (const name of ready) {
      ordered.push(byName.get(name)!);
      remaining.delete(name);
    }
  }
  return ordered;
}

function delegate(db: unknown, modelName: string): {
  findMany: (args?: unknown) => Promise<Record<string, unknown>[]>;
  count: () => Promise<number>;
  createMany: (args: { data: Record<string, unknown>[] }) => Promise<{ count: number }>;
  deleteMany: () => Promise<{ count: number }>;
} {
  const key = modelName[0].toLowerCase() + modelName.slice(1);
  const found = (db as Record<string, unknown>)[key];
  if (!found) throw new Error(`No Prisma delegate for model ${modelName} (${key})`);
  return found as ReturnType<typeof delegate>;
}

async function backup() {
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient();
  try {
    const models = (await import("@prisma/client")).Prisma.dmmf.datamodel.models as unknown as DmmfModel[];
    const tables: Record<string, Record<string, unknown>[]> = {};
    const counts: Record<string, number> = {};
    for (const model of models) {
      const rows = await delegate(db, model.name).findMany();
      tables[model.name] = rows;
      counts[model.name] = rows.length;
    }
    const payload = JSON.stringify({ tables });
    const payloadSha256 = crypto.createHash("sha256").update(payload).digest("hex");
    const provider = process.env.DATABASE_URL?.startsWith("postgres")
      ? "postgresql"
      : process.env.DATABASE_URL?.startsWith("file:")
        ? "sqlite"
        : "unknown";
    const document: BackupFile = {
      format: "mylittleba-logical-backup",
      version: 1,
      createdAt: new Date().toISOString(),
      provider,
      tables,
      counts,
      payloadSha256,
    };
    const file = path.resolve(
      flag("file") ?? path.join("backups", `mylittleba-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
    );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(document, encodeValue, 2));
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    console.log(`Backup written: ${file}`);
    console.log(`Tables: ${models.length}, rows: ${total}, sha256: ${payloadSha256}`);
    console.log(
      "Counts: " +
        Object.entries(counts)
          .filter(([, n]) => n > 0)
          .map(([name, n]) => `${name}=${n}`)
          .join(", ")
    );
    return file;
  } finally {
    await db.$disconnect();
  }
}

async function restore() {
  const fileArg = flag("file");
  if (!fileArg) throw new Error("restore requires --file=<backup.json>");
  const file = path.resolve(fileArg);
  const document = JSON.parse(fs.readFileSync(file, "utf8")) as BackupFile;
  if (document.format !== "mylittleba-logical-backup" || document.version !== 1) {
    throw new Error("Unrecognized backup format/version");
  }
  const payload = JSON.stringify({ tables: document.tables });
  const actualSha = crypto.createHash("sha256").update(payload).digest("hex");
  if (actualSha !== document.payloadSha256) {
    throw new Error(`Backup checksum mismatch (expected ${document.payloadSha256}, got ${actualSha})`);
  }

  const { PrismaClient, Prisma } = await import("@prisma/client");
  const db = new PrismaClient();
  try {
    const models = Prisma.dmmf.datamodel.models as unknown as DmmfModel[];
    const ordered = orderModelsForInsert(models);
    const reverse = [...ordered].reverse();

    const nonEmpty: string[] = [];
    for (const model of models) {
      const n = await delegate(db, model.name).count();
      if (n > 0) nonEmpty.push(`${model.name}=${n}`);
    }
    if (nonEmpty.length > 0 && !hasFlag("replace")) {
      throw new Error(
        `Target database is not empty (${nonEmpty.join(", ")}). Pass --replace to overwrite it.`
      );
    }

    const result = await db.$transaction(
      async (tx) => {
        if (hasFlag("replace")) {
          for (const model of reverse) await delegate(tx, model.name).deleteMany();
        }
        for (const model of ordered) {
          const rows = (document.tables[model.name] ?? []).map((row) => reviveRow(model, row));
          if (rows.length === 0) continue;
          await delegate(tx, model.name).createMany({ data: rows });
        }
        return true;
      },
      { timeout: 5 * 60_000 }
    );
    void result;

    let mismatches = 0;
    let total = 0;
    for (const model of models) {
      const actual = await delegate(db, model.name).count();
      const expected = document.counts[model.name] ?? document.tables[model.name]?.length ?? 0;
      total += actual;
      if (actual !== expected) {
        mismatches++;
        console.error(`Mismatch ${model.name}: expected ${expected}, got ${actual}`);
      }
    }
    console.log(`Restored ${models.length} tables, ${total} rows from ${file}`);
    if (mismatches > 0) throw new Error(`${mismatches} table row-count mismatch(es)`);
    console.log("PASSED: backup checksum and all table row counts verified.");
  } finally {
    await db.$disconnect();
  }
}

const command = process.argv[2] || "backup";
if (command === "backup") {
  backup().catch((err) => {
    console.error("Backup failed:", err);
    process.exit(1);
  });
} else if (command === "restore") {
  restore().catch((err) => {
    console.error("Restore failed:", err);
    process.exit(1);
  });
} else {
  console.error("Usage: tsx scripts/db-backup.ts backup [--file=...] | restore --file=... [--replace]");
  process.exit(1);
}
