declare module "smtp-server" {
  import type { Server } from "node:net";
  import type { Readable } from "node:stream";

  export class SMTPServer {
    constructor(options: {
      disabledCommands?: string[];
      logger?: boolean;
      onData?: (
        stream: Readable,
        session: { envelope: { rcptTo: { address: string }[] } },
        callback: (error?: Error) => void,
      ) => void;
    });
    server: Server;
    listen(port: number, host: string, callback: () => void): void;
    close(callback: () => void): void;
  }
}
