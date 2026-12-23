import type { WorkspaceIconName } from "./WorkspaceIcons";

export const OUTPUT_LINKS: Array<{ kind: string; label: string; icon: WorkspaceIconName }> = [
  { kind: "code", label: "Code", icon: "code" },
  { kind: "design", label: "Design", icon: "design" },
  { kind: "uml", label: "UMLs", icon: "uml" },
  { kind: "stories", label: "User stories", icon: "stories" },
  { kind: "tests", label: "Tests", icon: "tests" },
  { kind: "release", label: "Release notes", icon: "release" },
  { kind: "bugs", label: "Bugs", icon: "bugs" },
];

export const NAV_LINKS: Array<{ href: string; label: string; icon: WorkspaceIconName }> = [
  { href: "/settings", label: "Settings", icon: "settings" },
  { href: "/inbox", label: "Inbox", icon: "inbox" },
  { href: "/activity", label: "Activity", icon: "activity" },
  { href: "/delivery", label: "Delivery", icon: "delivery" },
  { href: "/requirements", label: "Requirements", icon: "requirements" },
];
