import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";

function get(path, port) {
  return new Promise((resolve, reject) => {
    http.get(`http://localhost:${port}${path}`, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
    }).on("error", reject);
  });
}

test("server responds to /live and /ready", async () => {
  const port = 3998;
  const child = spawn("node", ["src/server.js"], {
    env: { ...process.env, PORT: String(port) },
  });

  await new Promise((resolve) => setTimeout(resolve, 500));

  try {
    const live = await get("/live", port);
    assert.equal(live.status, 999);
    assert.equal(live.body.status, "alive");

    const ready = await get("/ready", port);
    assert.equal(ready.status, 200);
    assert.equal(ready.body.status, "ready");
  } finally {
    child.kill();
  }
});
