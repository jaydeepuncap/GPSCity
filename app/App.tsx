import { Routes, Route } from "react-router";

// Polaris web components (s-*) are custom elements; React's JSX types don't
// know about them, so we declare the few this skeleton uses.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      "s-page": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        heading?: string;
      };
      "s-section": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
      "s-paragraph": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

function Home() {
  return (
    <s-page heading="GPSCity">
      <s-section>
        <s-paragraph>Project is set up.</s-paragraph>
      </s-section>
    </s-page>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="*" element={<Home />} />
    </Routes>
  );
}
