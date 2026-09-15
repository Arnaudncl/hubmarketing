import { DatabaseSync } from "node:sqlite";
import path from "node:path";

const dbPath = "E:/HubMarketing/hubmarketing-ui/server/.offline-cache/hubmarketing-offline.sqlite";
const db = new DatabaseSync(dbPath);

const stmt = db.prepare("SELECT cache_key, updated_at FROM offline_cache");
const rows = stmt.all();

console.log("Cached keys:");
for (const r of rows) {
  console.log(r.cache_key, new Date(r.updated_at).toLocaleString());
}

// Find key for prestashop/products-descriptions
const target = rows.find(r => r.cache_key.includes("products-descriptions"));
if (target) {
  console.log("\nFound target key:", target.cache_key);
  const dataStmt = db.prepare("SELECT payload_json FROM offline_cache WHERE cache_key = ?");
  const data = dataStmt.get(target.cache_key);
  const parsed = JSON.parse(data.payload_json);
  console.log("Payload length:", parsed?.length);
  if (Array.isArray(parsed)) {
    console.log("First 10 items in payload:", parsed.slice(0, 10));
    // Let's count how many have hasShort/hasLong true or false
    const hasBoth = parsed.filter(x => x.hasShort && x.hasLong).length;
    const hasOnlyShort = parsed.filter(x => x.hasShort && !x.hasLong).length;
    const hasOnlyLong = parsed.filter(x => !x.hasShort && x.hasLong).length;
    const hasNeither = parsed.filter(x => !x.hasShort && !x.hasLong).length;
    console.log(`Summary: both=${hasBoth}, onlyShort=${hasOnlyShort}, onlyLong=${hasOnlyLong}, neither=${hasNeither}`);
  }
}
