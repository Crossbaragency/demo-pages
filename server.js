const http = require("node:http");

const PORT = Number(process.env.PORT || 3005);
const HOST = process.env.HOST || "127.0.0.1";

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: "ok" }));
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end("<!doctype html><meta charset='utf-8'><title>Mybudget</title><h1>Mybudget</h1><p>Ça marche !</p>");
});

server.listen(PORT, HOST, () => console.log(`Mybudget sur http://${HOST}:${PORT}`));
