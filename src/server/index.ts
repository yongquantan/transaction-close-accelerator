import "dotenv/config";
import { buildApp } from "./api";

const port = Number(process.env.PORT ?? 8787);
const databasePath = process.env.DATABASE_PATH ?? "data/dev.sqlite";

const app = await buildApp({ databasePath });

try {
  await app.listen({ port, host: "127.0.0.1" });
  console.log(`API listening on http://127.0.0.1:${port}`);
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
