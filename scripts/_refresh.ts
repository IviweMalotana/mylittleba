import "./load-env";
import { PrismaClient } from "@prisma/client";
import { encryptSecret } from "../src/lib/crypto";
import fs from "fs";
const p = new PrismaClient();
async function main() {
  const cfg = JSON.parse(fs.readFileSync(process.env.USERPROFILE + "/.railway/config.json", "utf8"));
  const token = cfg.user.accessToken as string;
  let envText = fs.readFileSync(".env", "utf8");
  if (/^MYLITTLEBA_RAILWAY_TOKEN=/m.test(envText)) envText = envText.replace(/^MYLITTLEBA_RAILWAY_TOKEN=.*$/m, `MYLITTLEBA_RAILWAY_TOKEN=${token}`);
  else envText += `\nMYLITTLEBA_RAILWAY_TOKEN=${token}\n`;
  fs.writeFileSync(".env", envText);
  const c = await p.company.findFirst();
  if (c) await p.company.update({ where: { id: c.id }, data: { railwayTokenCipher: encryptSecret(token) } });
  console.log("local .env + company token refreshed");
}
main().finally(()=>p.$disconnect());
