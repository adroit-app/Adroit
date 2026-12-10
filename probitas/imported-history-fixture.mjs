import { Database } from "bun:sqlite";

export const legacy = {
  request: "LEGACY_PENDING_REQUEST 日本語: historical work must never run.",
  message: "LEGACY_PENDING_MESSAGE 日本語: keep these past words.",
  outside: "LEGACY_OUTSIDE_REPLY 日本語: from an outside reader.",
  pendingRelay: "LEGACY_PENDING_RELAY 日本語: never ask for approval now.",
  approvedRelay: "LEGACY_APPROVED_RELAY 日本語: past approval grants nothing now.",
  secret: "LEGACY_TEST_SECRET_SHOULD_NOT_IMPORT",
};
export function createLegacyHistory(path) {
  const db = new Database(path, { create: true });
  db.exec(`PRAGMA user_version=12;
    CREATE TABLE sessions(id TEXT PRIMARY KEY,parent TEXT,agent TEXT,name TEXT,cwd TEXT,code TEXT,started_ms INTEGER,token TEXT,launch TEXT);
    CREATE TABLE messages(seq INTEGER PRIMARY KEY,id TEXT,sender TEXT,outside TEXT,recipient TEXT,kind TEXT,body TEXT,sent_ms INTEGER,delivered INTEGER,delivered_ms INTEGER);
    CREATE TABLE relays(id TEXT PRIMARY KEY,proposer TEXT,recipients TEXT,body TEXT,proposed_ms INTEGER,decision TEXT,decided_ms INTEGER);
    CREATE TABLE timeline(seq INTEGER PRIMARY KEY,code TEXT,at_ms INTEGER,ops TEXT);
    CREATE TABLE requesters(sender TEXT,recipient TEXT,taken_up INTEGER);`);
  const session = db.query("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?)");
  session.run(
    "old-a",
    null,
    "claude",
    "Old sender 日本語",
    "/old/sender",
    "ab23",
    10,
    legacy.secret,
    legacy.secret,
  );
  session.run(
    "old-b",
    "old-a",
    "codex",
    "Old recipient 日本語",
    "/old/recipient",
    "cd45",
    11,
    legacy.secret,
    legacy.secret,
  );
  const message = db.query("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?,?)");
  message.run(1, "pending-request", "old-a", null, "old-b", "request", legacy.request, 12, 0, null);
  message.run(2, "pending-message", "old-a", null, "old-b", "message", legacy.message, 13, 0, null);
  message.run(
    3,
    "outside-reply",
    null,
    "outside-reader 日本語",
    "old-b",
    "message",
    legacy.outside,
    14,
    1,
    15,
  );
  for (let index = 1; index <= 25; index++)
    message.run(
      index + 3,
      `page-${index}`,
      "old-a",
      null,
      "old-b",
      "message",
      `LEGACY_PAGE_${String(index).padStart(2, "0")} 日本語`,
      15 + index,
      0,
      null,
    );
  const relay = db.query("INSERT INTO relays VALUES(?,?,?,?,?,?,?)");
  relay.run("pending-relay", "old-a", '["cd45"]', legacy.pendingRelay, 50, null, null);
  relay.run("approved-relay", "old-a", '["cd45"]', legacy.approvedRelay, 51, "approved", 52);
  db.query("INSERT INTO timeline VALUES(?,?,?,?)").run(
    1,
    "cd45",
    53,
    JSON.stringify([
      {
        op: "add",
        id: "old-task",
        title: "LEGACY_TASK 日本語",
        weight: 2.5,
        description: "Past task description",
        note: "Past result",
      },
    ]),
  );
  db.query("INSERT INTO requesters VALUES(?,?,?)").run("ab23", "cd45", 1);
  db.close();
}
