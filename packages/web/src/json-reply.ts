// A retained record's JSON reply can span several Link messages.

export interface RecordChannel {
  sendJson(request: unknown): Promise<void>;
  finish(): void;
  recv(): Promise<Uint8Array | undefined>;
  close(): void;
}

export async function recordReply<Reply>(
  stream: RecordChannel,
  request: unknown,
  topic: string,
): Promise<Reply> {
  try {
    await stream.sendJson(request);
    stream.finish();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const bytes = await stream.recv();
      if (bytes === undefined) throw new Error(`The ${topic} stream ended before its reply.`);
      text += decoder.decode(bytes, { stream: true });
      if (!text.endsWith("\n")) continue;
      return JSON.parse(text) as Reply;
    }
  } finally {
    stream.close();
  }
}
