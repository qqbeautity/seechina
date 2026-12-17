import { createServer } from "node:http";
import { serverConfig } from "./config.js";
import { createHandler } from "./http.js";
import { restStore } from "./rest.js";

const config = serverConfig(process.env);
createServer(
  createHandler(restStore(config.envId, config.apiKey), config),
).listen(config.port);
