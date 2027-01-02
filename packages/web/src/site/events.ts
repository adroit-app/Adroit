// Server-sent events, read from the bytes they arrive in.

export interface ServerEvent {
  type: string;
  data: string;
  id: string;
}

/** Reads events out of text as it arrives, whatever pieces it is cut in. */
export class EventReader {
  #rest = "";
  #data: string[] = [];
  #type = "";
  /** The id of the last event that had one. */
  id = "";
  /** How long the site asks to wait before connecting again, once it asked. */
  retry: number | undefined;

  /** Begins with a new connection: what the last one left unfinished never comes. */
  begin(): void {
    this.#rest = "";
    this.#data = [];
    this.#type = "";
  }

  read(text: string): ServerEvent[] {
    const events: ServerEvent[] = [];
    // A return at the very end may be half of a line's ending.
    const lines = (this.#rest + text).split(/\r\n|\n|\r(?!$)/);
    this.#rest = lines.pop() ?? "";
    for (const line of lines) {
      if (line === "") {
        if (this.#data.length > 0)
          events.push({
            type: this.#type || "message",
            data: this.#data.join("\n"),
            id: this.id,
          });
        this.#data = [];
        this.#type = "";
        continue;
      }
      const [, field, value = ""] = /^([^:]*)(?::\s?(.*))?$/s.exec(line) ?? [];
      if (field === "data") this.#data.push(value);
      else if (field === "event") this.#type = value;
      else if (field === "id" && !value.includes("\0")) this.id = value;
      else if (field === "retry" && /^\d+$/.test(value)) this.retry = Number(value);
    }
    return events;
  }
}
