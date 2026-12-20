// A core owns one connection. A receipt leases a batch so a hook and listener cannot both
// print it. If the reader goes away before ack, the batch becomes available again.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { batonHome } from "./paths.ts";

export class Mailbox {
  private connection?: DatabaseSync;
  private seen = new Map<string, { listen: number; hook: number }>();

  private get db() {
    if (!this.connection) {
      mkdirSync(batonHome(), { recursive: true });
      const db = new DatabaseSync(path.join(batonHome(), "mailbox.sqlite"));
      db.exec(`CREATE TABLE IF NOT EXISTS mail (
        id INTEGER PRIMARY KEY, head TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL,
        at INTEGER NOT NULL, deliveredAt INTEGER, receipt TEXT, leaseUntil INTEGER
      );
      CREATE TABLE IF NOT EXISTS quota_notice (incident TEXT PRIMARY KEY);
      CREATE INDEX IF NOT EXISTS mail_head ON mail(head,id);
      CREATE TABLE IF NOT EXISTS head_handoff (head TEXT PRIMARY KEY, target TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS head_profile (head TEXT PRIMARY KEY, name TEXT, mascot TEXT, retired INTEGER DEFAULT 0);`);
      this.connection = db;
    }
    return this.connection;
  }

  handoff(from: string, to: string, brief?:string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("UPDATE mail SET head=?,receipt=NULL,leaseUntil=NULL WHERE head=?").run(to, from);
      const profile = this.db.prepare("SELECT name,mascot FROM head_profile WHERE head=?").get(from);
      if (profile) this.profile(to, String(profile.name ?? ""), String(profile.mascot ?? ""));
      if (brief) this.db.prepare("INSERT INTO mail(head,author,text,at) VALUES(?,?,?,?)").run(to,"baton",brief,Date.now());
      this.retire(from);
      this.db.prepare("INSERT INTO head_handoff(head,target) VALUES(?,?)").run(from,to);
      this.db.exec("COMMIT");
      this.seen.delete(from);
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  close() { this.connection?.close(); this.connection = undefined; }

  transferredTo(head: string): string | null {
    return this.db.prepare("SELECT target FROM head_handoff WHERE head=?").get(head)?.target as string | undefined ?? null;
  }

  destination(head: string): string {
    const seen = new Set<string>();
    let next: string | null;
    while ((next = this.transferredTo(head)) && !seen.has(head)) { seen.add(head); head = next; }
    return head;
  }

  append(head: string, author: "huy" | "head", text: string, delivered = false) {
    if (author === "huy") head = this.destination(head);
    const at = Date.now();
    const deliveredAt = delivered || author === "head" ? at : null;
    const result = this.db.prepare("INSERT INTO mail(head,author,text,at,deliveredAt) VALUES(?,?,?,?,?)")
      .run(head, author, text, at, deliveredAt);
    return { head, message: { id: Number(result.lastInsertRowid), author, text, at, deliveredAt } };
  }

  quotaNotice(incident:string, head:string, text:string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const inserted=this.db.prepare("INSERT OR IGNORE INTO quota_notice VALUES(?)").run(incident);
      if (inserted.changes) this.db.prepare("INSERT INTO mail(head,author,text,at) VALUES(?,?,?,?)")
        .run(this.destination(head),"baton",text,Date.now());
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  summary(head: string, now = Date.now()) {
    const seen = this.seen.get(head);
    const presence = seen && seen.listen > now ? "listen" : seen && seen.hook > now ? "hook" : "offline";
    if (presence === "offline") this.seen.delete(head);
    const last = this.db.prepare("SELECT text,at FROM mail WHERE head=? ORDER BY id DESC LIMIT 1").get(head);
    const pending = this.db.prepare("SELECT count(*) AS n FROM mail WHERE head=? AND deliveredAt IS NULL").get(head);
    const profile = this.db.prepare("SELECT name,mascot,retired FROM head_profile WHERE head=?").get(head);
    return { handedOffTo: this.transferredTo(head), presence, preview: last?.text ?? "", previewAt: last?.at ?? null, pending: pending?.n ?? 0, name: profile?.name ?? null, mascot: profile?.mascot ?? null, retired: !!profile?.retired };
  }

  profile(head: string, name: string, mascot: string) {
    this.db.prepare(`INSERT INTO head_profile(head,name,mascot) VALUES(?,?,?)
      ON CONFLICT(head) DO UPDATE SET name=excluded.name,mascot=excluded.mascot,retired=0`).run(head, name, mascot);
  }

  retire(head: string) {
    this.db.prepare("INSERT INTO head_profile(head,retired) VALUES(?,1) ON CONFLICT(head) DO UPDATE SET retired=1").run(head);
  }

  messages(head: string) {
    return this.db.prepare("SELECT id,author,text,at,deliveredAt FROM mail WHERE head=? ORDER BY id").all(head);
  }

  receive(head: string, via: "listen" | "hook", now = Date.now()) {
    if (this.transferredTo(head)) return { messages: [], receipt: null };
    const seen = this.seen.get(head) ?? { listen: 0, hook: 0 };
    const receipt = randomUUID();
    const messages = this.db.prepare(`UPDATE mail SET receipt=?,leaseUntil=? WHERE id IN (
      SELECT id FROM mail WHERE head=? AND deliveredAt IS NULL AND (leaseUntil IS NULL OR leaseUntil<=?)
      ORDER BY id LIMIT 16
    ) RETURNING id,text`).all(receipt, now + 10_000, head, now).sort((a, b) => Number(a.id) - Number(b.id));
    seen[via] = via === "listen" ? (messages.length ? 0 : now + 6500) : now + 60_000;
    this.seen.set(head, seen);
    return { messages, receipt: messages.length ? receipt : null };
  }

  ack(head: string, receipt: string) {
    this.db.prepare("UPDATE mail SET deliveredAt=?,receipt=NULL,leaseUntil=NULL WHERE head=? AND receipt=?").run(Date.now(), head, receipt);
  }
}
