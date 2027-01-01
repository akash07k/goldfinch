import { fileURLToPath } from "node:url";
import { readAppVersion } from "../../../tools/portable/workspace";

console.log(await readAppVersion(fileURLToPath(new URL("../../../", import.meta.url))));
