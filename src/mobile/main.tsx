import { createRoot } from "react-dom/client";
import MobileApp from "./MobileApp";
import "../index.css";
import { registerPwaServiceWorker } from "@/utils/pwa";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<MobileApp />);
}

const loader = document.getElementById("app-loader");
if (loader) {
  // Give React a chance to paint its own loading UI to avoid a white flash.
  window.requestAnimationFrame(() => loader.remove());
}

registerPwaServiceWorker();
