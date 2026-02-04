import { createRoot } from "react-dom/client";
import MobileApp from "./MobileApp";
import "../index.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<MobileApp />);
}

const loader = document.getElementById("app-loader");
if (loader) {
  loader.remove();
}
