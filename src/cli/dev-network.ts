import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";

import { devNetworkHost, devNetworkProcessEnv, loadLocalEnv } from "../config/tooling-env";

const PORT = 3200;

/** Private LAN addresses first; virtual adapters (WSL, Docker, Hyper-V) last. */
function findNetworkAddress(): string | undefined {
  const candidates: { address: string; rank: number }[] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      const virtual = /vethernet|wsl|docker|hyper-v|virtualbox|vmware|loopback/i.test(name);
      const home = /^(192\.168\.|10\.)/.test(entry.address);
      candidates.push({ address: entry.address, rank: (virtual ? 2 : 0) + (home ? 0 : 1) });
    }
  }
  return candidates.sort((a, b) => a.rank - b.rank)[0]?.address;
}

loadLocalEnv();
const host = devNetworkHost() ?? findNetworkAddress();
if (!host) {
  process.stderr.write("No network address found. Set DEV_NETWORK_HOST in .env.\n");
  process.exit(1);
}

// The site checks request origins against APP_BASE_URL, so it must be the address people open.
const baseUrl = `http://${host}:${PORT}`;
process.stdout.write(`Open ${baseUrl} from this or another computer on the network.\n`);

const child = spawn("next", ["dev", "-H", "0.0.0.0", "-p", String(PORT)], {
  stdio: "inherit",
  shell: true,
  env: devNetworkProcessEnv(baseUrl),
});
child.on("exit", (code) => process.exit(code ?? 0));
