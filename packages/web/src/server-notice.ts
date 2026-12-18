import { element } from "./dom.ts";
import "./server-notice.css";

/** A banner saying `told`, offering to restart the server it tells of. */
export function serverNotice(told: string, restart: () => void) {
  const again = element("button", { type: "button", className: "button" }, "Restart…");
  again.addEventListener("click", restart);
  const banner = element(
    "div",
    { className: "server-notice", role: "status" },
    element("span", {}, told),
    again,
  );
  return {
    element: banner,
    close() {
      banner.remove();
    },
  };
}
