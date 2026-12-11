// A conversation as text, for reading it in Neovim: what each side said
// under a heading, thoughts quoted, tools listed with how they went.

import type { ContentBlock, Entry } from "@adroit-app/chat-core";

function blockText(block: ContentBlock): string {
  const field = (from: unknown, key: string): string | undefined => {
    const value = typeof from === "object" && from !== null ? Reflect.get(from, key) : undefined;
    return typeof value === "string" ? value : undefined;
  };
  switch (block.type) {
    case "text":
      return field(block, "text") ?? "";
    case "resource_link":
      return field(block, "uri") ?? "[link]";
    case "resource": {
      const resource = Reflect.get(block, "resource");
      return field(resource, "text") ?? field(resource, "uri") ?? "[resource]";
    }
    default:
      return `[${block.type}]`;
  }
}

function contentText(content: readonly ContentBlock[]): string {
  return content.map(blockText).join("\n");
}

export function transcriptText(entries: readonly Entry[]): string {
  const parts: string[] = [];
  let speaking: "You" | "Agent" | undefined;
  const speak = (who: "You" | "Agent") => {
    if (speaking !== who) parts.push(`## ${who}`);
    speaking = who;
  };
  // Tools in a row are one list.
  let tools: string[] = [];
  const endTools = () => {
    if (tools.length > 0) parts.push(tools.join("\n"));
    tools = [];
  };
  for (const entry of entries) {
    if (entry.kind !== "tool") endTools();
    switch (entry.kind) {
      case "user":
        speak("You");
        parts.push(contentText(entry.content));
        break;
      case "agent":
        speak("Agent");
        parts.push(contentText(entry.content));
        break;
      case "thought":
        if (entry.tally) break;
        speak("Agent");
        parts.push(
          contentText(entry.content)
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n"),
        );
        break;
      case "tool":
        speak("Agent");
        tools.push(`- ${entry.title} (${entry.status})`);
        break;
      case "notice":
        parts.push(entry.description ? `${entry.title}: ${entry.description}` : entry.title);
        break;
      default:
        break;
    }
  }
  endTools();
  return parts.join("\n\n");
}
