// The admin screens (approved by Nil, 16 Dec 2026): menu label, path, page
// title, and the build step that delivers each.

export interface Screen {
  path: string;
  label: string;
  title: string;
  step: number;
}

export const SCREENS: Screen[] = [
  { path: "/", label: "Overview", title: "Overview", step: 5 },
  { path: "/products", label: "Products", title: "Products", step: 6 },
  { path: "/imports", label: "Imports", title: "RAM imports", step: 6 },
  { path: "/matching", label: "Product matching", title: "Product matching", step: 6 },
  { path: "/parts", label: "Part data", title: "Part data", step: 6 },
  { path: "/rules", label: "Rules and ranking", title: "Rules and ranking", step: 7 },
  { path: "/tester", label: "Kit tester", title: "Kit tester", step: 5 },
  { path: "/settings", label: "Settings", title: "Settings", step: 7 },
];
