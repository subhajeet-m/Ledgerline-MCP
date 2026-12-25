import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// These start the real server the way an MCP client does, and talk to it over stdio.
// Ledgerline is replaced by a small fake API on this computer. The token is made up.
export const TOKEN = `llp_${"a".repeat(43)}`;
const ENTRY = fileURLToPath(new URL("./index.js", import.meta.url));

type Message = {id?: number; result?: any; error?: unknown};

export function start(env: Record<string, string>){
    const child = spawn(process.execPath, [ENTRY], {
        env: {SystemRoot: process.env.SystemRoot, ...env},
        timeout: 20_000,
    });
    const output = {text: ""};
    child.stdout.on("data", (chunk)=>{ output.text += chunk; });
    child.stderr.on("data", (chunk)=>{ output.text += chunk; });
    return {child, output};
}

export async function callTool(baseUrl: string, name: string, args: object = {}){
    const {child, output} = start({LEDGERLINE_URL: baseUrl, LEDGERLINE_API_TOKEN: TOKEN});
    const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
    const send = (message: object)=> child.stdin.write(`${JSON.stringify({jsonrpc: "2.0", ...message})}\n`);
    const request = async (id: number, method: string, params: object)=>{
        send({id, method, params});
        while(true){
            const {value, done} = await lines.next();
            assert.ok(!done, `server stopped early: ${output.text}`);
            const message: Message = JSON.parse(value);
            if(message.id===id){
                assert.equal(message.error, undefined);
                return message.result;
            }
        }
    };

    try{
        await request(1, "initialize", {
            protocolVersion: "2025-06-18", capabilities: {}, clientInfo: {name: "test", version: "1"},
        });
        send({method: "notifications/initialized"});
        const {tools} = await request(2, "tools/list", {});
        const result = await request(3, "tools/call", {name, arguments: args});
        return {tool: tools.find((tool: {name: string})=> tool.name===name), result, output};
    }
    finally{
        child.kill();
        await once(child, "close");
    }
}

export async function withFakeApi<T>(listener: RequestListener, run: (baseUrl: string)=> Promise<T>): Promise<T>{
    const api = createServer(listener).listen(0, "127.0.0.1");
    await once(api, "listening");
    try{
        return await run(`http://127.0.0.1:${(api.address() as AddressInfo).port}`);
    }
    finally{
        api.closeAllConnections();
        api.close();
    }
}

export const reply = (status: number, body: string, headers = {}): RequestListener=>
    (_req, res)=>{ res.writeHead(status, {"Content-Type": "application/json", ...headers}).end(body); };
