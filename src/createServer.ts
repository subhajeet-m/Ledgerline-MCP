import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { LedgerlineError, type LedgerlineClient } from "./ledgerline.js";

const formatINR = (amount: string)=>
    new Intl.NumberFormat("en-IN", {style: "currency", currency: "INR"}).format(Number(amount));

// isError tells the AI that the call failed, so it reports the problem instead of making up an answer
function toToolError(err: unknown){
    if(!(err instanceof LedgerlineError))
        console.error("Unexpected tool error", err);
    const text = err instanceof LedgerlineError? err.message: "Something went wrong in ledgerline-mcp.";
    return {isError: true, content: [{type: "text" as const, text}]};
}

export function createServer(ledgerline: LedgerlineClient){
    const server = new McpServer({name: "ledgerline-mcp", version: "0.1.0"});

    server.registerTool(
        "get_balance",
        {
            description: "Get the current balance of the user's own Ledgerline wallet, in Indian rupees (INR).",
            inputSchema: z.object({}),
            outputSchema: z.object({balance: z.string(), currency: z.literal("INR")}),
            annotations: {readOnlyHint: true},
        },
        async ()=>{
            try{
                const {balance} = await ledgerline.getBalance();
                return {
                    content: [{type: "text", text: `Current balance: ${formatINR(balance)}`}],
                    structuredContent: {balance, currency: "INR" as const},
                };
            }
            catch(err){
                return toToolError(err);
            }
        },
    );

    return server;
}
