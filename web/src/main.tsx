import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import type { BootInfo } from "./types.ts";
import "hibo-dialogue-ui/style.css";
import "./styles/fonts.css";
import "./styles/tailwind.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/sidebar.css";
import "./styles/conversation.css";
import "./styles/overlays.css";

declare global {
  interface Window {
    __HIPS_BOOT__?: BootInfo | null;
  }
}

const container = document.getElementById("root");
if (!container) throw new Error("页面缺少 root 节点");
createRoot(container).render(<App boot={window.__HIPS_BOOT__ ?? null} />);
