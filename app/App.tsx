import { Navigate, Routes, Route } from "react-router";
import { Imports } from "./pages/Imports";
import { ImportPage } from "./pages/imports/ImportDetails";
import { Overview } from "./pages/Overview";
import { GpsProductPage } from "./pages/GpsProductPage";
import { ProductPage } from "./pages/ProductPage";
import { Products } from "./pages/Products";
import { Rules } from "./pages/Rules";
import { QuestionFlow } from "./pages/QuestionFlow";
import { Settings } from "./pages/Settings";
import { SCREENS } from "./pages/screens";
import { Tester } from "./pages/Tester";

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
        <Route path="/tester" element={<Tester />} />
        <Route path="/imports" element={<Imports />} />
        <Route path="/imports/:id" element={<ImportPage />} />
        {/* Old screens (P.6): their addresses open Products, so saved links keep working. */}
        <Route path="/matching" element={<Navigate to="/products?type=gps_only" replace />} />
        <Route path="/products" element={<Products />} />
        <Route path="/products/ram/:sku" element={<ProductPage />} />
        <Route path="/products/gps/:variantId" element={<GpsProductPage />} />
        <Route path="/parts" element={<Navigate to="/products" replace />} />
        <Route path="/rules" element={<Rules />} />
        <Route path="/question-flow" element={<QuestionFlow />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Overview />} />
      </Routes>
    </>
  );
}
