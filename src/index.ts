import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.js";
import { createServer } from "./createServer.js";
import { createLedgerlineClient } from "./ledgerline.js";

async function main(){
    const server = createServer(createLedgerlineClient(loadConfig(process.env)));
    await server.connect(new StdioServerTransport());
    console.error("ledgerline-mcp running on stdio");
}

main().catch((err)=>{
    console.error("Fatal: ", err);
    process.exit(1);
});