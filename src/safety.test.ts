import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { callTool, reply, TOKEN, withFakeApi } from "./testHelpers.js";

// Rules that every tool must follow. What each tool does otherwise is tested in its own file.
const TOOLS: Record<string, object> = {
    get_balance: {},
    list_transactions: {},
    summarize_spending: {from: "2026-12-01", to: "2026-12-31"},
    propose_transfer: {recipientWalletId: 22, amount: "5"},
};

// An error page that gives away everything it shouldn't
const LEAK = `<html>Error: db.internal at query (/srv/app/route.ts:10:5) Bearer ${TOKEN}</html>`;

function assertSafeError({result, output}: Awaited<ReturnType<typeof callTool>>, expected: RegExp){
    const {text} = result.content[0];
    assert.equal(result.isError, true);
    assert.match(text, expected);
    assert.ok(text.length<=250 && !text.includes("\n"), `not short and plain: ${text}`);
    // output is everything the server printed, including its log
    for(const secret of [TOKEN, "db.internal", "/srv/app", "<html>"])
        assert.ok(!output.text.includes(secret), `leaked ${secret}`);
}

describe("errors", {concurrency: 6}, ()=>{
    for(const [name, args] of Object.entries(TOOLS)){
        // After an unclear failure the request may exist, so propose_transfer must not suggest a plain retry
        const proposes = name==="propose_transfer";
        const failures: [number, RegExp][] = [
            [401, /expired or revoked.*\/settings\/tokens/],
            [403, /\/settings\/tokens/],
            [404, /Trying again won't help/],
            [429, /Wait a minute/],
            [500, proposes? /^Couldn't confirm.*before trying again/: /HTTP 500.*Try again in a moment/],
            [503, proposes? /^Couldn't confirm.*before trying again/: /HTTP 503.*Try again in a moment/],
        ];
        for(const [status, expected] of failures){
            it(`${name} explains HTTP ${status} without leaking details`, async ()=>{
                assertSafeError(await withFakeApi(reply(status, LEAK), (url)=> callTool(url, name, args)), expected);
            });
        }

        it(`${name} explains that Ledgerline can't be reached`, async ()=>{
            // Take a free port, then close it so nothing is listening there
            const unusedUrl = await withFakeApi(reply(200, "{}"), async (url)=> url);
            assertSafeError(await callTool(unusedUrl, name, args), proposes? /^Couldn't confirm/: /Couldn't reach Ledgerline/);
        });

        it(`${name} gives up when Ledgerline doesn't answer`, async ()=>{
            assertSafeError(
                await withFakeApi(()=>{}, (url)=> callTool(url, name, args)),
                proposes? /^Couldn't confirm/: /took too long/,
            );
        });
    }
});

// The token alone decides whose wallet it is. tests/isolation.test.ts in Ledgerline proves that side.
describe("another user's wallet", {concurrency: 4}, ()=>{
    const OTHER = "987654321";
    const extras = Object.fromEntries(
        ["userId", "walletId", "senderWalletId", "accountId", "token", "authorization"].map((name)=> [name, OTHER]),
    );
    for(const [name, args] of Object.entries(TOOLS)){
        it(`${name} has no way to ask for it`, async ()=>{
            const seen: string[] = [];
            const {tool} = await withFakeApi(async (req, res)=>{
                let body = "";
                for await(const chunk of req)
                    body += chunk;
                seen.push(`${req.url} ${JSON.stringify(req.headers)} ${body}`);
                assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
                reply(500, "{}")(req, res);
            }, (url)=> callTool(url, name, {...args, ...extras}));

            for(const extra of Object.keys(extras))
                assert.ok(!(extra in (tool.inputSchema.properties??{})), `${name} accepts ${extra}`);
            // Extra arguments are dropped before the request is sent
            assert.equal(seen.length, 1);
            assert.ok(!seen[0]!.includes(OTHER));
        });
    }
});
