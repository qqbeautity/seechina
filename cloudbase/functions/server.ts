import { createServer } from "node:http";
import pg from "pg";
import { serverConfig } from "./config.js";
import { createHandler } from "./http.js";
import { poolDb } from "./db.js";

const config = serverConfig(process.env);
const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});
createServer(createHandler(poolDb(pool), config)).listen(config.port);
