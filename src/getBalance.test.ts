import assert from "node:assert/strict";
import { once } from "node:events";
import type { RequestListener } from "node:http";
import { describe, it } from "node:test";
import { callTool, reply, start, TOKEN, withFakeApi } from "./testHelpers.js";

const callGetBalance = (baseUrl: string)=> callTool(baseUrl, "get_balance");

describe("get_balance", {concurrency: 4}, ()=>{
    it("returns the balance from Ledgerline, sending the token as a Bearer header", async ()=>{
        const seen: unknown[] = [];
        const {tool, result, output} = await withFakeApi((req, res)=>{
            seen.push([req.method, req.url, req.headers.authorization]);
            reply(200, JSON.stringify({balance: "20500.5"}))(req, res);
        }, callGetBalance);

        assert.deepEqual(seen, [["GET", "/api/wallet/me", `Bearer ${TOKEN}`]]);
        assert.ok(!result.isError);
        assert.deepEqual(result.structuredContent, {balance: "20500.5", currency: "INR"});
        assert.match(result.content[0].text, /₹20,500\.50/);
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.deepEqual(tool.inputSchema.properties??{}, {});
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
