import { env } from "./config/env.js";
import { app } from "./app.js";

app.listen(env.port, () => {
  console.log(`Loyalty Engine backend listening on http://localhost:${env.port}`);
});
