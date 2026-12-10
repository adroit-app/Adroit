// User choices for receiving peer work; native permissions remain the agent's.

import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import type { Policy, PolicyAction } from "./requests.ts";

export function requestsView(
  change: (action: PolicyAction) => Promise<Policy>,
): DetailView & { close(): void } {
  const controls = element("fieldset", { className: "requests-controls", disabled: true });
  const status = element("p", { className: "note", role: "status" });
  const problem = element("p", { className: "problem", role: "alert" });
  const panel = element(
    "div",
    { className: "requests-panel" },
    element("h3", {}, "Work requests"),
    element(
      "p",
      { className: "note" },
      "Choose who may ask this conversation to work. These choices never change an agent's permissions or answer approval dialogs.",
    ),
    controls,
    status,
    problem,
  );
  let active = false;
  let busy = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let displayed = "";
  const toggle = (label: string, checked: boolean, action: (on: boolean) => PolicyAction) => {
    const input = element("input", {
      type: "checkbox",
      checked,
      ariaLabel: label,
      className: "requests-checkbox",
    });
    input.addEventListener("change", () => void save(action(input.checked)));
    return element("label", { className: "requests-toggle" }, input, element("span", {}, label));
  };
  const draw = (policy: Policy) => {
    const signature = JSON.stringify(policy);
    if (signature === displayed) return;
    displayed = signature;
    controls.replaceChildren(
      element("legend", {}, "Machine settings"),
      toggle("Start sessions through MCP", policy.settings.enabled, (value) => ({
        op: "configure",
        key: "enabled",
        value,
      })),
      toggle("Receive work requests", policy.settings.requests, (value) => ({
        op: "configure",
        key: "requests",
        value,
      })),
      element(
        "p",
        { className: "note" },
        "These two switches apply to this machine. When receiving is off, work requests arrive as information.",
      ),
      element("h4", {}, "Senders for this conversation"),
    );
    if (policy.opened_by) {
      const opener = policy.opened_by;
      controls.append(
        element(
          "p",
          { className: "requests-opener", title: opener.session },
          `Opened by ${opener.name ?? opener.code} (${opener.code})`,
          element("span", { className: "correspondence-folder" }, opener.cwd),
        ),
      );
    }
    if (policy.requesters.length === 0)
      controls.append(
        element(
          "p",
          { className: "note" },
          "No senders yet. Only the conversation that opened this one is allowed by default.",
        ),
      );
    for (const requester of policy.requesters) {
      const { sender } = requester;
      const reset = element(
        "button",
        {
          type: "button",
          ariaLabel: `Use default for ${sender.code}`,
          disabled: requester.choice === null,
        },
        "Use default",
      );
      reset.addEventListener(
        "click",
        () => void save({ op: "grant", sender: sender.code, allowed: null }),
      );
      const row = element(
        "section",
        { className: "requests-sender", title: sender.session },
        element(
          "div",
          { className: "requests-identity" },
          element("span", { className: "session-code" }, sender.code),
          element("strong", {}, sender.name ?? sender.code),
        ),
        element("div", { className: "correspondence-folder" }, sender.cwd),
        toggle(`Receive work requests from ${sender.code}`, requester.allowed, (allowed) => ({
          op: "grant",
          sender: sender.code,
          allowed,
        })),
        element(
          "p",
          { className: "note" },
          requester.choice === null ? "Using the opener default." : "Your explicit choice.",
        ),
        reset,
      );
      controls.append(row);
    }
    const code = element("input", {
      type: "text",
      ariaLabel: "Sender conversation code",
      placeholder: "Conversation code",
      maxLength: 64,
      autocomplete: "off",
    });
    const allow = element("button", { type: "button" }, "Allow sender");
    allow.addEventListener("click", () => {
      if (code.value.trim()) void save({ op: "grant", sender: code.value.trim(), allowed: true });
    });
    controls.append(
      element(
        "div",
        { className: "requests-add" },
        element("label", { className: "requests-add-label" }, "Allow another conversation", code),
        allow,
      ),
      element(
        "p",
        { className: "note" },
        "A sender's grant applies only to this recipient. Pending requests use the latest choice when handed over; already delivered words cannot be recalled.",
      ),
    );
  };
  const schedule = () => {
    clearTimeout(timer);
    if (active && !busy) timer = setTimeout(() => void load(generation), 1000);
  };
  const load = async (epoch: number) => {
    try {
      const policy = await change({ op: "read" });
      if (!active || epoch !== generation) return;
      draw(policy);
      controls.disabled = busy;
      problem.textContent = "";
    } catch (error) {
      if (active && epoch === generation) {
        controls.disabled = true;
        problem.textContent = String(error);
      }
    } finally {
      if (epoch === generation) schedule();
    }
  };
  const save = async (action: PolicyAction) => {
    if (!active || busy) return;
    busy = true;
    controls.disabled = true;
    clearTimeout(timer);
    const epoch = ++generation;
    status.textContent = "Saving…";
    problem.textContent = "";
    try {
      const policy = await change(action);
      if (epoch !== generation || !active) return;
      displayed = "";
      draw(policy);
      status.textContent = "Saved.";
    } catch (error) {
      if (epoch !== generation || !active) return;
      status.textContent = "";
      // A failed save may have reached the machine; show its current truth.
      displayed = "";
      await load(epoch);
      problem.textContent = String(error);
    } finally {
      busy = false;
      if (epoch === generation && active) {
        controls.disabled = problem.textContent !== "";
        schedule();
      } else if (active) {
        void load(++generation);
      }
    }
  };
  const hide = () => {
    active = false;
    generation++;
    clearTimeout(timer);
    panel.hidden = true;
  };
  return {
    element: panel,
    show() {
      panel.hidden = false;
      if (active) return;
      active = true;
      controls.disabled = true;
      void load(++generation);
    },
    hide,
    close: hide,
  };
}
