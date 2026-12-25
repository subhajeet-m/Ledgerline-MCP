import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

// These start the real server the way an MCP client does, and talk to it over stdio.
// Ledgerline is replaced by a small fake API on this computer. The token is made up.
const TOKEN = `llp_${"a".repeat(43)}`;
const ENTRY = fileURLToPath(new URL("./index.js", import.meta.url));

type Message = {id?: number; result?: any; error?: unknown};

function start(env: Record<string, string>){
    const child = spawn(process.execPath, [ENTRY], {
        env: {SystemRoot: process.env.SystemRoot, ...env},
        timeout: 20_000,
    });
    const output = {text: ""};
    child.stdout.on("data", (chunk)=>{ output.text += chunk; });
    child.stderr.on("data", (chunk)=>{ output.text += chunk; });
    return {child, output};
}

async function callGetBalance(baseUrl: string){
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
        const result = await request(3, "tools/call", {name: "get_balance", arguments: {}});
        return {tools, result, output};
    }
    finally{
        child.kill();
        await once(child, "close");
    }
}

async function withFakeApi<T>(listener: RequestListener, run: (baseUrl: string)=> Promise<T>): Promise<T>{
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

const reply = (status: number, body: string, headers = {}): RequestListener=>
    (_req, res)=>{ res.writeHead(status, {"Content-Type": "application/json", ...headers}).end(body); };

describe("get_balance", {concurrency: 4}, ()=>{
    it("returns the balance from Ledgerline, sending the token as a Bearer header", async ()=>{
        const seen: unknown[] = [];
        const {tools, result, output} = await withFakeApi((req, res)=>{
            seen.push([req.method, req.url, req.headers.authorization]);
            reply(200, JSON.stringify({balance: "20500.5"}))(req, res);
        }, callGetBalance);

        assert.deepEqual(seen, [["GET", "/api/wallet/me", `Bearer ${TOKEN}`]]);
        assert.ok(!result.isError);
        assert.deepEqual(result.structuredContent, {balance: "20500.5", currency: "INR"});
        assert.match(result.content[0].text, /₹20,500\.50/);
        assert.equal(tools[0].annotations.readOnlyHint, true);
        assert.deepEqual(tools[0].inputSchema.properties??{}, {});
        assert.ok(!output.text.includes(TOKEN));
    });

    const failures: [string, RequestListener, RegExp][] = [
        ["a rejected token", reply(401, "{}"), /expired or revoked/],
        ["a missing permission", reply(403, "{}"), /doesn't have permission/],
        ["a server error, without its details", reply(500, '{"error":"db.internal"}'), /HTTP 500/],
        ["a redirect", reply(307, "", {Location: "/signin"}), /Couldn't reach/],
        ["a page instead of JSON", reply(200, "<html>"), /couldn't be read/],
        ["a missing balance", reply(200, "{}"), /unexpected format/],
        ["a balance that isn't an amount", reply(200, '{"balance":"lots"}'), /unexpected format/],
    ];
    for(const [name, listener, expected] of failures){
        it(`reports ${name} as a tool error`, async ()=>{
            const {result, output} = await withFakeApi(listener, callGetBalance);

            assert.equal(result.isError, true);
            assert.match(result.content[0].text, expected);
            assert.ok(!output.text.includes(TOKEN));
            assert.ok(!output.text.includes("db.internal"));
        });
    }

    it("reports it when Ledgerline isn't running", async ()=>{
        // Take a free port, then close it so nothing is listening there
        const unusedUrl = await withFakeApi(reply(200, "{}"), async (baseUrl)=> baseUrl);
        const {result, output} = await callGetBalance(unusedUrl);

        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /Couldn't reach/);
        assert.ok(!output.text.includes(TOKEN));
    });
});

describe("startup", {concurrency: 4}, ()=>{
    const local = "http://localhost:3000";
    const cases: [string, Record<string, string>, RegExp][] = [
        ["no address", {LEDGERLINE_API_TOKEN: TOKEN}, /Set LEDGERLINE_URL/],
        ["plain http to another computer", {LEDGERLINE_URL: "http://example.com", LEDGERLINE_API_TOKEN: TOKEN}, /must use https/],
        ["no token", {LEDGERLINE_URL: local}, /Set LEDGERLINE_API_TOKEN/],
        ["a malformed token", {LEDGERLINE_URL: local, LEDGERLINE_API_TOKEN: `${TOKEN}\nx`}, /Set LEDGERLINE_API_TOKEN/],
    ];
    for(const [name, env, expected] of cases){
        it(`refuses ${name} without printing the token`, async ()=>{
            const {child, output} = start(env);
            const [code] = await once(child, "close");

            assert.equal(code, 1);
            assert.match(output.text, expected);
            assert.ok(!output.text.includes(TOKEN));
        });
    }
});
