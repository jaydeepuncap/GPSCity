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
  // P.6 (approved by Nil): Products replaces "Part data" and "Product matching"
  // (their old addresses open Products); "Imports" is now "RAM updates".
  { path: "/products", label: "Products", title: "Products", step: 6 },
  { path: "/imports", label: "RAM updates", title: "RAM updates", step: 6 },
  { path: "/rules", label: "Rules and ranking", title: "Rules and ranking", step: 7 },
  // R14 (approved by Nil, 21 Dec 2026): the questions shoppers are asked.
  { path: "/question-flow", label: "Question flow", title: "Question flow", step: 9 },
  { path: "/tester", label: "Kit tester", title: "Kit tester", step: 5 },
  { path: "/settings", label: "Settings", title: "Settings", step: 7 },
];
