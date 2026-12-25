/**
 * Complete "as-is" repository inventory for baseline Sync.
 *
 * The baseline is not a highlights reel: every page route, API handler,
 * server action, component and data model in the pinned commit is described so
 * Sync can emit complete baseline stories, tests, release notes and UMLs, and
 * feature requests build on top of that complete state.
 */

export interface InventoryDesignState {
  name: string;
  route: string;
  state: string;
  kind: string;
  role?: string;
  description?: string;
}

export interface InventoryPage {
  route: string;
  file: string;
  name: string;
  role: string;
  roles: string[];
  headings: string[];
  interactions: string[];
  fields: string[];
  hasForm: boolean;
  dynamic: boolean;
  importedComponents: string[];
}

export interface InventoryApi {
  route: string;
  file: string;
  methods: string[];
  auth: boolean;
}

export interface InventoryAction {
  name: string;
  file: string;
  label: string;
  auth: boolean;
}

export interface InventoryComponent {
  name: string;
  path: string;
}

export interface InventoryField {
  name: string;
  type: string;
  optional: boolean;
  list: boolean;
  raw: string;
}

export interface InventoryModel {
  name: string;
  file: string;
  fields: InventoryField[];
  relations: Array<{ field: string; to: string; list: boolean; optional: boolean }>;
}

export interface InventoryModule {
  name: string;
  files: number;
  pages: string[];
  apis: string[];
  actions: string[];
  components: string[];
}

export interface RepoInventory {
  repo: string;
  sha?: string;
  pathsCount: number;
  pages: InventoryPage[];
  apis: InventoryApi[];
  actions: InventoryAction[];
  components: InventoryComponent[];
  models: InventoryModel[];
  modules: InventoryModule[];
}

const IGNORED_PATH =
  /^(node_modules|\.next|dist|build|coverage|vendor|public\/videos|public\/artifacts|requirements)\//;

function cleanPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function normalizeSegments(raw: string): string {
  const segments = raw
    .split("/")
    .filter((segment) => segment && !/^\(.+\)$/.test(segment))
    .map((segment) => {
      if (/^\[\[\.\.\..+\]\]$/.test(segment)) return "*";
      if (/^\[\.\.\..+\]$/.test(segment)) return "*";
      if (/^\[.+\]$/.test(segment)) return ":id";
      return segment;
    });
  return `/${segments.join("/")}`.replace(/\/+$/, "") || "/";
}

export function routeEntryFromPath(rawPath: string): {
  kind: "page" | "api";
  route: string;
  file: string;
} | null {
  const path = cleanPath(rawPath);
  if (!path || IGNORED_PATH.test(path)) return null;
  if (/(?:^|\/)(?:__tests__|tests?)\//.test(path) || /\.(test|spec)\.(tsx?|jsx?)$/i.test(path)) {
    return null;
  }

  const appApi = /(?:^|\/)(?:src\/)?app\/api\/(?:(.*)\/)?route\.(?:tsx?|jsx?)$/.exec(path);
  if (appApi) {
    return { kind: "api", route: normalizeSegments(`api/${appApi[1] ?? ""}`), file: path };
  }
  const appPage = /(?:^|\/)(?:src\/)?app\/(?:(.*)\/)?page\.(?:tsx?|jsx?)$/.exec(path);
  if (appPage) {
    return { kind: "page", route: normalizeSegments(appPage[1] ?? ""), file: path };
  }
  const pagesApi = /(?:^|\/)(?:src\/)?pages\/api\/(.+)\.(?:tsx?|jsx?)$/.exec(path);
  if (pagesApi) {
    return { kind: "api", route: normalizeSegments(`api/${pagesApi[1].replace(/\/index$/, "")}`), file: path };
  }
  const pagesPage = /(?:^|\/)(?:src\/)?pages\/(.+)\.(?:tsx?|jsx?)$/.exec(path);
  if (pagesPage) {
    const name = pagesPage[1];
    if (/^(_app|_document|_error|404|500)$/.test(name)) return null;
    const withoutIndex = name.replace(/\/?index$/, "");
    return { kind: "page", route: normalizeSegments(withoutIndex), file: path };
  }
  return null;
}

function isStaticRoute(route: string): boolean {
  return !route.includes(":") && !route.includes("*");
}

/** Every static page route in the committed tree, used to seed Design crawling. */
export function staticRoutesFromPaths(paths: string[]): string[] {
  const routes: string[] = [];
  for (const path of paths) {
    const entry = routeEntryFromPath(path);
    if (!entry || entry.kind !== "page" || !isStaticRoute(entry.route)) continue;
    if (!routes.includes(entry.route)) routes.push(entry.route);
  }
  return routes.sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)));
}

/** Files that need to be read to understand all routes, actions and data. */
export function inventorySourcePaths(paths: string[]): string[] {
  const out: string[] = [];
  for (const raw of paths) {
    const path = cleanPath(raw);
    if (!path || IGNORED_PATH.test(path)) continue;
    const route = routeEntryFromPath(path);
    const isAction = /(?:^|\/)actions?\/[^/]+\.(?:tsx?|jsx?)$/i.test(path);
    const isSchema = /(?:^|\/)schema\.prisma$/i.test(path);
    if (!route && !isAction && !isSchema) continue;
    if (!out.includes(path)) out.push(path);
    if (out.length >= 500) break;
  }
  return out;
}

export function collectApiMethods(source: string): string[] {
  const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].filter((method) =>
    new RegExp(
      `export\\s+(?:async\\s+)?function\\s+${method}\\b|export\\s+const\\s+${method}\\s*=`
    ).test(source)
  );
  return methods.length > 0 ? methods : ["GET"];
}

function literalText(fragment: string): string {
  return fragment
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^{}]*\}/g, " ")
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/gi, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
}

function titleFromRoute(route: string): string {
  if (route === "/") return "Home";
  const last = route.split("/").filter(Boolean).pop() ?? "Screen";
  if (last === ":id" || last === "*") return `${titleFromRoute(route.replace(/\/[^/]+$/, ""))} detail`;
  return last
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function humanizeIdentifier(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\w/, (char) => char.toUpperCase());
}

function uniqueStrings(values: string[], max = 80): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.replace(/\s+/g, " ").trim();
    if (!value || value.length < 2 || value.length > 120) continue;
    if (out.some((item) => item.toLowerCase() === value.toLowerCase())) continue;
    out.push(value);
    if (out.length >= max) break;
  }
  return out;
}

function extractPageDetails(source: string): {
  headings: string[];
  interactions: string[];
  fields: string[];
  hasForm: boolean;
  importedComponents: string[];
} {
  const headings: string[] = [];
  for (const match of source.matchAll(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/gi)) {
    const text = literalText(match[1]);
    if (text) headings.push(text);
  }
  const interactions: string[] = [];
  for (const match of source.matchAll(
    /<(button|Button|SubmitButton|ConfirmButton)\b[^>]*>([\s\S]*?)<\/\1>/gi
  )) {
    const text = literalText(match[2]);
    if (text) interactions.push(`Click "${text}"`);
  }
  for (const match of source.matchAll(/<(Link|a)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const text = literalText(match[2]);
    if (text && !/^https?:\/\//i.test(text)) interactions.push(`Follow "${text}"`);
  }
  const fields: string[] = [];
  for (const match of source.matchAll(
    /<(?:input|select|textarea)\b[^>]*(?:placeholder|aria-label|name)="([^"]{2,60})"/gi
  )) {
    if (match[1]) fields.push(match[1]);
  }
  for (const match of source.matchAll(/(?:placeholder|aria-label)="([^"]{2,60})"/gi)) {
    if (match[1]) fields.push(match[1]);
  }
  const importedComponents: string[] = [];
  for (const match of source.matchAll(
    /from\s+["']@\/components\/([^"']+)["']|from\s+["'][^"']*\/components\/([^"']+)["']/g
  )) {
    const value = match[1] || match[2];
    if (value) importedComponents.push(`src/components/${value}.tsx`);
  }
  return {
    headings: uniqueStrings(headings, 12),
    interactions: uniqueStrings(interactions, 40),
    fields: uniqueStrings(fields, 20),
    hasForm: /<form\b|useActionState|action\s*=/.test(source),
    importedComponents: uniqueStrings(importedComponents, 12),
  };
}

function parseModelsFromSchema(source: string, file: string): InventoryModel[] {
  const models: InventoryModel[] = [];
  const modelRe = /\bmodel\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([\s\S]*?)\n\s*\}/g;
  const scalars = new Set([
    "String",
    "Boolean",
    "Int",
    "BigInt",
    "Float",
    "Decimal",
    "DateTime",
    "Json",
    "Bytes",
  ]);
  const rawModels: Array<{ name: string; body: string }> = [];
  for (const match of source.matchAll(modelRe)) {
    rawModels.push({ name: match[1], body: match[2] });
  }
  const modelNames = new Set(rawModels.map((item) => item.name));
  for (const model of rawModels) {
    const fields: InventoryField[] = [];
    const relations: InventoryModel["relations"] = [];
    for (const rawLine of model.body.split(/\r?\n/)) {
      const line = rawLine.replace(/\/\/.*$/, "").trim();
      if (!line || line.startsWith("@@") || line.startsWith("@")) continue;
      const field = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(\[\])?(\?)?/.exec(line);
      if (!field) continue;
      const [, name, type, listFlag, optionalFlag] = field;
      const list = Boolean(listFlag);
      const optional = Boolean(optionalFlag);
      fields.push({ name, type, optional, list, raw: line });
      if (modelNames.has(type) && type !== model.name) {
        relations.push({ field: name, to: type, list, optional });
      }
    }
    models.push({ name: model.name, file, fields, relations });
  }
  return models;
}

function moduleNameForPath(path: string): string {
  const clean = cleanPath(path);
  if (clean.startsWith("src/app/")) {
    const rest = clean.slice("src/app/".length).split("/");
    if (rest[0] === "api") return "app/api";
    const segment = rest.find((part) => part && !/^\(.+\)$/.test(part)) ?? "app";
    return `app/${segment}`;
  }
  if (clean.startsWith("src/lib/")) {
    const rest = clean.slice("src/lib/".length).split("/");
    return rest.length > 1 ? `lib/${rest[0]}` : "lib";
  }
  if (clean.startsWith("src/components/")) return "components";
  if (clean.startsWith("src/")) return `src/${clean.split("/")[1] ?? "app"}`;
  if (clean.startsWith("prisma/")) return "prisma";
  return clean.split("/")[0] || "root";
}

export function buildRepoInventory(input: {
  repo: string;
  sha?: string;
  paths: string[];
  sources: Map<string, string>;
  designStates?: InventoryDesignState[];
}): RepoInventory {
  const repo = input.repo;
  const designStates = input.designStates ?? [];
  const paths = input.paths.map(cleanPath).filter(Boolean);
  const pages: InventoryPage[] = [];
  const apis: InventoryApi[] = [];
  const actions: InventoryAction[] = [];
  const components: InventoryComponent[] = [];
  const modelsByKey = new Map<string, InventoryModel>();

  for (const rawPath of paths) {
    const path = cleanPath(rawPath);
    const entry = routeEntryFromPath(path);
    if (entry?.kind === "page") {
      const source = input.sources.get(path) ?? "";
      const statesForRoute = designStates.filter(
        (state) => state.route === entry.route && ["page", "role", "auth"].includes(state.kind)
      );
      const details = extractPageDetails(source);
      const stateHeading = statesForRoute
        .map((state) => state.name)
        .find((name) => name && name !== "Screen");
      const metadataTitle = /metadata[\s\S]{0,300}?title\s*:\s*["'`]([^"'`]+)["'`]/.exec(source)?.[1];
      const name = stateHeading || metadataTitle || details.headings[0] || titleFromRoute(entry.route);
      const roles = uniqueStrings(
        statesForRoute
          .map((state) => state.role ?? "")
          .filter((role) => role && !/^signed out$/i.test(role)),
        8
      );
      let primaryRole = roles[0] ?? "";
      if (!primaryRole) {
        if (
          /\/(admin|console)\b/i.test(entry.route) ||
          /\b(isPlatformAdmin|PLATFORM_ADMIN|platformAdmin)\b/.test(source)
        ) {
          primaryRole = "administrator";
        } else if (
          /(?:requireUser|getCurrentUser|requireRole|getSession|auth\(\))/.test(source) ||
          /^\/(app|dashboard|settings|members|projects|requirements|releases|delivery|inbox|activity|knowledge|connections|integrations|notifications|onboarding|requests)/i.test(
            entry.route
          )
        ) {
          primaryRole = "signed-in user";
        } else {
          primaryRole = "visitor";
        }
      }
      const stateInteractions = uniqueStrings(
        designStates
          .filter(
            (state) =>
              state.route === entry.route &&
              ["dialog", "menu", "state", "hover"].includes(state.kind)
          )
          .map((state) => state.state || state.description || state.name),
        20
      );
      pages.push({
        route: entry.route,
        file: path,
        name,
        role: primaryRole,
        roles: roles.length > 0 ? roles : [primaryRole],
        headings: details.headings,
        interactions: uniqueStrings([...stateInteractions, ...details.interactions], 50),
        fields: details.fields,
        hasForm: details.hasForm,
        dynamic: !isStaticRoute(entry.route),
        importedComponents: details.importedComponents,
      });
    } else if (entry?.kind === "api") {
      const source = input.sources.get(path) ?? "";
      apis.push({
        route: entry.route,
        file: path,
        methods: collectApiMethods(source),
        auth: /(?:requireUser|getCurrentUser|requireRole|getSession|auth\(\)|requireAuth)/.test(source),
      });
    }
    if (/(?:^|\/)actions?\/[^/]+\.(?:tsx?|jsx?)$/i.test(path)) {
      const source = input.sources.get(path) ?? "";
      for (const match of source.matchAll(/export\s+async\s+function\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
        const name = match[1];
        if (actions.some((action) => action.file === path && action.name === name)) continue;
        actions.push({
          name,
          file: path,
          label: humanizeIdentifier(name.replace(/^(create|update|delete|remove|save|get|list|fetch|bulk)/, "$1 ")),
          auth: /(?:requireUser|getCurrentUser|requireRole|getSession|can\.)/.test(source),
        });
      }
    }
    if (/(?:^|\/)components?\/.+\.(?:tsx?|jsx?)$/i.test(path)) {
      const name = path.split("/").pop()?.replace(/\.(tsx?|jsx?)$/i, "") ?? "";
      if (name) components.push({ name, path });
    }
    if (/(?:^|\/)schema\.prisma$/i.test(path)) {
      const source = input.sources.get(path) ?? "";
      for (const model of parseModelsFromSchema(source, path)) {
        modelsByKey.set(model.name, model);
      }
    }
  }

  const moduleMap = new Map<string, InventoryModule>();
  const moduleFor = (name: string): InventoryModule => {
    let module = moduleMap.get(name);
    if (!module) {
      module = { name, files: 0, pages: [], apis: [], actions: [], components: [] };
      moduleMap.set(name, module);
    }
    return module;
  };
  for (const path of paths) {
    if (IGNORED_PATH.test(path)) continue;
    moduleFor(moduleNameForPath(path)).files++;
  }
  for (const page of pages) moduleFor(moduleNameForPath(page.file)).pages.push(page.route);
  for (const api of apis) moduleFor(moduleNameForPath(api.file)).apis.push(api.route);
  for (const action of actions) moduleFor(moduleNameForPath(action.file)).actions.push(action.name);
  for (const component of components) moduleFor(moduleNameForPath(component.path)).components.push(component.name);

  pages.sort((a, b) => (a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route)));
  apis.sort((a, b) => a.route.localeCompare(b.route));
  actions.sort((a, b) => a.name.localeCompare(b.name));
  components.sort((a, b) => a.name.localeCompare(b.name));
  const models = [...modelsByKey.values()].sort((a, b) => a.name.localeCompare(b.name));
  const modules = [...moduleMap.values()].sort((a, b) => b.files - a.files || a.name.localeCompare(b.name));

  return {
    repo,
    sha: input.sha,
    pathsCount: paths.length,
    pages,
    apis,
    actions,
    components,
    models,
    modules,
  };
}

export interface BaselineStory {
  id: string;
  kind: "page" | "api" | "action" | "model";
  title: string;
  role: string;
  story: string;
  criteria: string[];
  files: string[];
}

function interactionPhrase(raw: string): string {
  const text = raw.trim();
  const hover = /^Hover\s*[-–]\s*(.+)$/i.exec(text);
  if (hover) return `hover over ${hover[1]}`;
  const dialog = /^Dialog\s*[-–]\s*(.+)$/i.exec(text);
  if (dialog) return `click "${dialog[1]}" and open its dialog`;
  const action = /^Action\s*[-–]\s*(.+)$/i.exec(text);
  if (action) return `click "${action[1]}"`;
  const click = /^Click\s+"?(.+?)"?$/i.exec(text);
  if (click) return `click "${click[1]}"`;
  const follow = /^Follow\s+"?(.+?)"?$/i.exec(text);
  if (follow) return `follow "${follow[1]}"`;
  return text.replace(/^\w/, (char) => char.toLowerCase());
}

export function buildBaselineStories(inventory: RepoInventory): BaselineStory[] {
  const stories: BaselineStory[] = [];
  let seq = 1;
  const nextId = () => `S${seq++}`;

  for (const page of inventory.pages) {
    const role = page.role;
    const pageTitle = page.name || titleFromRoute(page.route);
    const goal =
      page.route === "/"
        ? `use the ${pageTitle} entry point`
        : `open and use ${pageTitle} at ${page.route}`;
    const criteria: string[] = [
      `Given I am a ${role}, When I open ${page.route}, Then the ${pageTitle} screen renders with its main content and no error.`,
    ];
    if (page.headings[0]) {
      criteria.push(
        `Given I am on ${page.route}, Then the screen shows the "${page.headings[0]}" heading and its supporting content.`
      );
    }
    for (const interaction of page.interactions) {
      criteria.push(
        `Given I am on ${page.route}, When I ${interactionPhrase(interaction)}, Then the app shows the expected result on ${page.route}.`
      );
    }
    if (page.fields.length > 0) {
      criteria.push(
        `Given I am on ${page.route}, When I enter values in ${page.fields
          .slice(0, 6)
          .map((field) => `"${field}"`)
          .join(", ")}, Then the form accepts valid input and shows clear errors for invalid or missing input.`
      );
    }
    if (page.hasForm) {
      criteria.push(
        `Given I am on ${page.route}, When I submit the form, Then the action completes and the screen reflects the saved or rejected result.`
      );
    }
    if (page.dynamic) {
      criteria.push(
        `Given I am on ${page.route} with a valid record identifier, When the record exists, Then its detail renders; When it does not exist, Then a not-found state is shown.`
      );
    }
    if (page.roles.length > 1) {
      criteria.push(
        `Given I am signed in as ${page.roles.join(" or ")}, When I open ${page.route}, Then my role sees only the actions it is permitted to use.`
      );
    }
    stories.push({
      id: nextId(),
      kind: "page",
      title: `${pageTitle} (${page.route})`,
      role,
      story: `As a ${role}, I want to ${goal}, so that I can complete the ${pageTitle} task in the product.`,
      criteria,
      files: uniqueStrings([page.file, ...page.importedComponents], 16),
    });
  }

  for (const api of inventory.apis) {
    for (const method of api.methods) {
      const criteria = [
        `Given a client request, When the app sends ${method} ${api.route}, Then the handler processes the request and returns the expected response.`,
      ];
      if (api.auth) {
        criteria.push(
          `Given no valid session, When a client sends ${method} ${api.route}, Then the handler rejects it with an authentication error.`
        );
      } else {
        criteria.push(
          `Given a public request, When a client sends ${method} ${api.route}, Then the handler validates the input and returns a clear error for invalid data.`
        );
      }
      stories.push({
        id: nextId(),
        kind: "api",
        title: `${method} ${api.route}`,
        role: "API client",
        story: `As an API client, I want to call ${method} ${api.route}, so that the app can read or update the data behind this capability.`,
        criteria,
        files: [api.file],
      });
    }
  }

  for (const action of inventory.actions) {
    const criteria = [
      `Given a user on the screen that uses ${action.name}, When they submit valid input, Then ${action.label.toLowerCase()} completes and the affected screens show the updated state.`,
      `Given invalid or unauthorised input, When ${action.name} is called, Then it rejects the request without partial writes and returns a clear error.`,
    ];
    stories.push({
      id: nextId(),
      kind: "action",
      title: `${action.label} (${action.name})`,
      role: action.auth ? "signed-in user" : "visitor",
      story: `As a ${action.auth ? "signed-in user" : "visitor"}, I want to ${action.label.toLowerCase()}, so that the workflow saves or updates the information I entered.`,
      criteria,
      files: [action.file],
    });
  }

  for (const model of inventory.models) {
    const fieldNames = model.fields
      .slice(0, 12)
      .map((field) => `${field.name}:${field.type}${field.list ? "[]" : field.optional ? "?" : ""}`);
    const relationNames = model.relations.map((relation) => `${relation.field}->${relation.to}`);
    stories.push({
      id: nextId(),
      kind: "model",
      title: `Data: ${model.name}`,
      role: "workspace user",
      story: `As a workspace user, I want ${model.name} records to be stored with their fields and relationships, so that every feature using this data stays consistent.`,
      criteria: [
        `Given a ${model.name} record, When it is created or updated, Then the stored fields are ${fieldNames.join(", ") || "validated by the schema"}.`,
        relationNames.length > 0
          ? `Given related records, When a ${model.name} is loaded or removed, Then its relations (${relationNames.join(", ")}) stay consistent.`
          : `Given a ${model.name} record, When it is queried, Then the same fields are returned to the calling feature.`,
      ],
      files: [model.file],
    });
  }

  return stories;
}

function storyMarkdown(story: BaselineStory): string[] {
  return [
    `## ${story.id}: ${story.title}`,
    "",
    story.story,
    "",
    "**Acceptance criteria**",
    "",
    ...story.criteria.map((criterion) => `- ${criterion}`),
    "",
    `**Files:** ${story.files.map((file) => `\`${file}\``).join(", ")}`,
    "",
  ];
}

export function buildBaselineStoriesMarkdown(
  inventory: RepoInventory,
  stories: BaselineStory[]
): string {
  const pageStories = stories.filter((story) => story.kind === "page").length;
  const apiStories = stories.filter((story) => story.kind === "api").length;
  const actionStories = stories.filter((story) => story.kind === "action").length;
  const modelStories = stories.filter((story) => story.kind === "model").length;
  return [
    `# Baseline user stories — ${inventory.repo}`,
    "",
    `Pinned to commit \`${(inventory.sha || "unknown").slice(0, 7)}\`. Complete as-is coverage of every detected route, API handler, server action and data model.`,
    "",
    `Coverage: ${pageStories} screen stories · ${apiStories} API stories · ${actionStories} action stories · ${modelStories} data stories · ${inventory.pathsCount} repository files scanned.`,
    "",
    ...stories.flatMap(storyMarkdown),
  ].join("\n");
}

export function buildBaselineTestsMarkdown(inventory: RepoInventory): string {
  const lines: string[] = [
    `# Baseline test plan — ${inventory.repo}`,
    "",
    `Pinned to commit \`${(inventory.sha || "unknown").slice(0, 7)}\`.`,
    "",
    `Coverage: ${inventory.pages.length} screens · ${inventory.apis.length} API route handlers · ${inventory.actions.length} server actions · ${inventory.models.length} data models.`,
    "",
    "## Screen scenarios",
    "",
  ];
  let index = 1;
  for (const page of inventory.pages) {
    lines.push(`### T${index++}: ${page.name} (${page.route})`);
    lines.push(
      `Given I am a ${page.role} on ${page.route}, When the screen loads, Then it renders without console or server errors.`
    );
    for (const interaction of page.interactions.slice(0, 12)) {
      lines.push(`- When I ${interactionPhrase(interaction)}, Then the expected result appears.`);
    }
    if (page.hasForm) {
      lines.push(
        `- When I submit invalid or empty input, Then the form shows validation messages and saves nothing.`
      );
    }
    lines.push("");
  }
  if (inventory.apis.length > 0) {
    lines.push("## API scenarios", "");
    let apiIndex = 1;
    for (const api of inventory.apis) {
      for (const method of api.methods) {
        lines.push(
          `### A${apiIndex++}: ${method} ${api.route}`,
          `Given a request to ${api.route}, When the app sends ${method}, Then the handler responds with the expected status and data${api.auth ? ", and rejects unauthenticated requests." : "."}`,
          ""
        );
      }
    }
  }
  if (inventory.actions.length > 0) {
    lines.push("## Server action scenarios", "");
    let actionIndex = 1;
    for (const action of inventory.actions) {
      lines.push(
        `### F${actionIndex++}: ${action.label} (${action.name})`,
        `Given a user submitting the related form, When ${action.name} runs with valid input, Then the change is saved and affected screens revalidate; invalid input returns a clear error.`,
        ""
      );
    }
  }
  if (inventory.models.length > 0) {
    lines.push("## Data integrity checks", "");
    for (const model of inventory.models) {
      lines.push(
        `- **${model.name}**: required fields (${model.fields
          .filter((field) => !field.optional && !field.list)
          .slice(0, 8)
          .map((field) => field.name)
          .join(", ")}) are validated and relations (${model.relations
          .map((relation) => relation.to)
          .join(", ") || "none"}) remain valid.`
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

export function buildBaselineReleaseMarkdown(inventory: RepoInventory): string {
  const pageNames = inventory.pages.map((page) => `${page.name} (${page.route})`);
  const commit = (inventory.sha || "unknown").slice(0, 7);
  const moduleList = inventory.modules
    .slice(0, 30)
    .map((module) => `${module.name} (${module.files} file${module.files === 1 ? "" : "s"})`);
  return [
    `# Baseline release notes - ${inventory.repo}`,
    "",
    "## The product as it stands",
    "",
    `At commit \`${commit}\`, the product is a complete as-is baseline covering ${inventory.pages.length} screen${
      inventory.pages.length === 1 ? "" : "s"
    }, ${inventory.apis.length} API route handler${inventory.apis.length === 1 ? "" : "s"}, ${
      inventory.actions.length
    } server action${inventory.actions.length === 1 ? "" : "s"} and ${inventory.models.length} data model${
      inventory.models.length === 1 ? "" : "s"
    }.`,
    "",
    pageNames.length
      ? `The experience spans ${pageNames.length} page route${pageNames.length === 1 ? "" : "s"}, including ${pageNames.join(", ")}.`
      : "No page routes were detected in this snapshot.",
    "",
    `## How it is put together`,
    "",
    `The synced snapshot contains ${inventory.pathsCount} files from \`${inventory.repo}\`. Alongside the interface there are ${
      inventory.components.length
    } component${inventory.components.length === 1 ? "" : "s"} and ${inventory.models.length} Prisma model${
      inventory.models.length === 1 ? "" : "s"}. The main code areas are ${
      moduleList.length ? moduleList.join(", ") : "not yet grouped into modules"
    }.`,
    "",
    "## For the team",
    "",
    `This is the complete as-is baseline used as the starting point for feature requests. Nothing has shipped from this snapshot yet; it records what already exists at commit \`${commit}\` so future changes can be compared against real screens, APIs, data and behaviour.`,
    "",
  ].join("\n");
}
