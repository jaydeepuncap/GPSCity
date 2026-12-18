import { Routes, Route } from "react-router";
import { Overview } from "./pages/Overview";
import { Placeholder } from "./pages/Placeholder";
import { SCREENS } from "./pages/screens";

/**
 * App frame: the menu in the Shopify admin's left sidebar (App Bridge
 * s-app-nav, https://shopify.dev/docs/api/app-home/latest/app-bridge-web-components/app-nav)
 * and one route per screen. App Bridge keeps the admin's address bar in step
 * with the app's history.pushState page changes (Navigation API docs).
 */
export function App() {
  return (
    <>
      <s-app-nav>
        {SCREENS.map((s) =>
          s.path === "/" ? (
            <s-link key={s.path} href="/" rel="home">
              {s.label}
            </s-link>
          ) : (
            <s-link key={s.path} href={s.path}>
              {s.label}
            </s-link>
          ),
        )}
      </s-app-nav>
      <Routes>
        <Route path="/" element={<Overview />} />
        {SCREENS.filter((s) => s.path !== "/").map((s) => (
          <Route key={s.path} path={s.path} element={<Placeholder screen={s} />} />
        ))}
        <Route path="*" element={<Overview />} />
      </Routes>
    </>
  );
}
