import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./fonts.css";
import "./styles.css";
import "./claim.css";
import "./theme.css";
import "./paper.css";
import "./home.css";
import "./dossier.css";
import "./speed.css";
import "./ui.css";
import "./instrument.css";
import "./living.css";
import "./builder.css";
import "./lists.css";
import "./chamber.css";
import "./cards.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
