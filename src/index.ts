import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createApp } from "./app.js";

// Le serveur peut être lancé depuis n'importe quel dossier. On charge donc les
// fichiers .env relatifs au fichier serveur, puis celui du dossier courant.
const serverDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(serverDir, "../.env") });
dotenv.config({ path: path.resolve(serverDir, "../../.env") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const port = Number(process.env.PORT ?? 4000);
createApp().listen(port, () => {
  console.log(`API CPP-Transport : http://localhost:${port}/api`);
});
