/**
 * A mail server on 127.0.0.1 that upgrades with STARTTLS, takes one message and
 * keeps it, for tests that let the real nodemailer send. Its certificate is made
 * with openssl at run time; `trust` lets the client accept exactly that one, so
 * the product's certificate check stays on.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { vi } from "vitest";

export interface LocalSmtp {
  port: number;
  /** The messages taken, newest last. */
  taken: Array<{ from: string; to: string[]; mime: string }>;
  stop: () => Promise<void>;
}

function identity(): { key: Buffer; cert: Buffer } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "klorn-smtp-"));
  try {
    const file = (name: string) => path.join(dir, name);
    fs.writeFileSync(
      file("cnf"),
      "[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=local\n[v3]\nsubjectAltName=IP:127.0.0.1\n",
    );
    const args = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"];
    execFileSync(
      "openssl",
      [...args, "-keyout", file("key"), "-out", file("cert"), "-config", file("cnf")],
      { stdio: "ignore" },
    );
    return { key: fs.readFileSync(file("key")), cert: fs.readFileSync(file("cert")) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function startLocalSmtp(): Promise<LocalSmtp> {
  const own = identity();
  const taken: LocalSmtp["taken"] = [];
  const sockets = new Set<net.Socket>();

  const serve = (stream: net.Socket, secure: boolean) => {
    sockets.add(stream);
    stream.on("close", () => sockets.delete(stream));
    stream.on("error", () => {});
    let buffer = "";
    let inData = false;
    let mail = { from: "", to: [] as string[] };
    const say = (line: string) => stream.write(`${line}\r\n`);
    const command = (line: string) => {
      const verb = line.split(" ")[0].toUpperCase();
      if (verb === "EHLO")
        say(secure ? "250-local\r\n250 AUTH PLAIN" : "250-local\r\n250 STARTTLS");
      else if (verb === "AUTH") say("235 accepted");
      else if (verb === "DATA") {
        inData = true;
        say("354 go ahead");
      } else if (verb === "QUIT") {
        say("221 bye");
        stream.end();
      } else {
        const address = /<([^>]*)>/.exec(line)?.[1] ?? "";
        if (verb === "MAIL") mail = { from: address, to: [] };
        if (verb === "RCPT") mail.to.push(address);
        say("250 ok");
      }
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      for (;;) {
        const end = buffer.indexOf(inData ? "\r\n.\r\n" : "\r\n");
        if (end === -1) return;
        const text = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          inData = false;
          taken.push({ ...mail, mime: Buffer.from(text, "latin1").toString("utf8") });
          say("250 queued");
        } else if (text.toUpperCase() === "STARTTLS" && !secure) {
          say("220 ready");
          stream.removeListener("data", onData);
          serve(new tls.TLSSocket(stream, { isServer: true, ...own }), true);
          return;
        } else command(text);
      }
    };
    stream.on("data", onData);
    if (!secure) say("220 local ESMTP");
  };

  const server = net.createServer((socket) => serve(socket, false));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const connect = tls.connect;
  const trust = vi
    .spyOn(tls, "connect")
    .mockImplementation(((options: tls.ConnectionOptions, ...rest: unknown[]) =>
      Reflect.apply(connect, tls, [{ ...options, ca: own.cert }, ...rest])) as typeof tls.connect);

  return {
    port: (server.address() as net.AddressInfo).port,
    taken,
    stop: () =>
      new Promise((resolve) => {
        trust.mockRestore();
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
