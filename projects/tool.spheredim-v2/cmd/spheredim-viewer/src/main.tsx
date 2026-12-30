import { registerPlugins } from "virtual:spheredim-plugins";
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import "./app/app.css";
import "./graph/graph.css";
import { registerBuiltinPanels } from "./panels/register";
import "./inspector/inspector.css";
import "./workspace/workspace.css";

registerBuiltinPanels();
registerPlugins();
createRoot(document.getElementById("root")!).render(<App />);
