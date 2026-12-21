import { html, render } from "lit-html";
import "./style.css";
import "./app.component.css";
import { component } from "./ui-kit";

const AppComponent = component(() => {
  return html`<div class="app-component">App</div>`;
});

render(AppComponent(), document.querySelector<HTMLDivElement>("#app")!);
