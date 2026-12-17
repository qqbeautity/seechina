import { createApp } from "./app.js";
const app = await createApp(".seechina-local");
console.log(await app.listen({ host: "127.0.0.1", port: 3100 }));
process.once("SIGINT", () => void app.close());
