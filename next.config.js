/** @type {import('next').NextConfig} */
const nextConfig = {
  // The dev server indicator would appear in recorded demo footage.
  devIndicators: false,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      {
        // Prototype HTML is model output served in a sandboxed iframe, so it is
        // the one path that may be framed by this app and carries its own CSP.
        source: "/api/prototypes/:path*",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          {
            key: "Content-Security-Policy",
            value:
              "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-ancestors 'self'; form-action 'none'; base-uri 'none';",
          },
        ],
      },
      {
        source: "/:path((?!api/prototypes).*)",
        headers: [
          // Same-origin only: blocks third-party clickjacking while allowing
          // the Workspace's Live app tab to embed this app as a prototype.
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), geolocation=(), microphone=(self)",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'",
          },
        ],
      },
    ];
  },
  // Keep the heavy browser driver out of the bundler; load it at runtime.
  serverExternalPackages: ["playwright-core"],
  experimental: {
    serverActions: {
      bodySizeLimit: "2mb",
    },
  },
  // Next compiles instrumentation.ts for BOTH the nodejs and edge runtimes
  // (it can't tell ahead of time which one register() needs), even though
  // its body only reaches the worker/browser-agent chain (fs/path/http) when
  // `process.env.NEXT_RUNTIME === "nodejs"`. The edge pass still has to
  // resolve those Node built-ins at build time even though that branch never
  // runs under edge. Stub them out for the edge compile only — safe, since
  // the code that imports them is unreachable there.
  webpack: (config, { nextRuntime }) => {
    if (nextRuntime === "edge") {
      // The chain (worker → orchestrator → browser agent/playwright-core →
      // requirements format) uses several Node built-ins (bare and
      // "node:"-prefixed) plus playwright-core itself, all unreachable under
      // edge: instrumentation.ts only awaits this import when
      // `NEXT_RUNTIME === "nodejs"`. Stub every built-in and externalize
      // playwright-core for the edge pass rather than whack-a-moling each
      // thing webpack trips over next.
      const builtins = require("module").builtinModules;
      const fallback = { ...config.resolve.fallback };
      for (const name of builtins) {
        fallback[name] = false;
        fallback[`node:${name}`] = false;
      }
      config.resolve.fallback = fallback;
      config.externals = [...(config.externals ?? []), "playwright-core"];
    }
    return config;
  },
};

module.exports = nextConfig;
