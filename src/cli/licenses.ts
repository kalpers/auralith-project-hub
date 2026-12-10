import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { PRODUCT_NAME } from "../config/product";
import { isLicenseAllowed, noticesList, productionPackages, type LockedPackage } from "./license-rules";

// npm run licenses                      checks every shipped license and rewrites THIRD-PARTY-NOTICES.md
// npm run licenses -- --texts <file>    also writes the list with each installed package's license text
// (Phase 22 D14). The Docker build uses --texts, so the image carries the notices for what it holds.

function licenseText(item: LockedPackage): string | undefined {
  const folder = path.join("node_modules", item.name);
  if (!existsSync(folder)) return undefined;
  const file = readdirSync(folder).find((name) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(name));
  return file ? readFileSync(path.join(folder, file), "utf8").trim() : undefined;
}

function main() {
  const { values } = parseArgs({ options: { texts: { type: "string" } } });
  const packages = productionPackages(JSON.parse(readFileSync("package-lock.json", "utf8")));
  const refused = packages.filter((item) => !isLicenseAllowed(item.license));
  if (refused.length > 0) {
    process.stderr.write(
      `These packages have licenses that may not ship with an AGPL-3.0 product:\n${refused
        .map((item) => `  ${item.name}@${item.version}: ${item.license ?? "no license"}`)
        .join("\n")}\n`,
    );
    process.exitCode = 1;
    return;
  }

  const list = noticesList(packages, PRODUCT_NAME);
  writeFileSync("THIRD-PARTY-NOTICES.md", list);
  process.stdout.write(`All ${packages.length} shipped packages have allowed licenses. THIRD-PARTY-NOTICES.md is current.\n`);

  if (values.texts) {
    const texts = packages.flatMap((item) => {
      const text = licenseText(item);
      return text ? [`## ${item.name} ${item.version}\n\n\`\`\`text\n${text.replaceAll("```", "'''")}\n\`\`\`\n`] : [];
    });
    writeFileSync(values.texts, `${list}\n# License texts\n\n${texts.join("\n")}`);
    process.stdout.write(`Wrote ${texts.length} license texts to ${values.texts}.\n`);
  }
}

main();
