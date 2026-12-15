import { env } from "../env";

/**
 * The console's product registry.
 *
 * Each entry is pulled from that product's own metrics endpoint. MyLittleBA is
 * collected in-process (same deployment) and is not fetched over HTTP. URLs and
 * secrets live in env so moving a product to a new host is a config change, not
 * a code change.
 */

export type ConsoleProductId = "MyLittleBA" | "bdp" | "sales" | "scam";

export interface ConsoleProduct {
  id: ConsoleProductId;
  name: string;
  description: string;
  /** Absolute metrics endpoint, or null for the in-process product. */
  metricsUrl: string | null;
  secret: string;
  appUrl: string;
  adminUrl: string | null;
}

export function consoleProducts(): ConsoleProduct[] {
  return [
    {
      id: "MyLittleBA",
      name: "MyLittleBA",
      description: "BA preparation: specs, stories, diagrams, prototype, handover.",
      metricsUrl: null,
      secret: env.CONSOLE_METRICS_SECRET,
      appUrl: env.BA_APP_URL,
      adminUrl: `${env.BA_APP_URL.replace(/\/$/, "")}/admin`,
    },
    {
      id: "bdp",
      name: "Be Different Packaging",
      description: "Storefront, orders, subscriptions and packaging operations.",
      metricsUrl: env.BDP_METRICS_URL,
      secret: env.BDP_METRICS_SECRET,
      appUrl: env.BDP_APP_URL,
      adminUrl: env.BDP_ADMIN_URL,
    },
    {
      id: "sales",
      name: "Sales Assist",
      description: "Live call coaching, transcripts and grounded document answers.",
      metricsUrl: env.SALES_METRICS_URL,
      secret: env.SALES_METRICS_SECRET,
      appUrl: env.SALES_APP_URL,
      adminUrl: `${env.SALES_APP_URL.replace(/\/$/, "")}/admin`,
    },
    {
      id: "scam",
      name: "Am I Being Scammed?",
      description:
        "Seller fraud checks for social commerce: stolen content, payment traps, chat analysis and bulk screening.",
      metricsUrl: env.SCAM_METRICS_URL,
      secret: env.SCAM_METRICS_SECRET,
      appUrl: env.SCAM_APP_URL,
      adminUrl: `${env.SCAM_APP_URL.replace(/\/$/, "")}/account`,
    },
  ];
}

export function productById(id: string): ConsoleProduct | null {
  return consoleProducts().find((product) => product.id === id) ?? null;
}
