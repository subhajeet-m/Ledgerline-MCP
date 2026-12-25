import { z } from "zod";
import type { Config } from "./config.js";

const TIMEOUT_MS = 10_000;

// The message is safe to show to the AI and the user. Any other error may hold internal details.
export class LedgerlineError extends Error{}

// Kept as text: money must not pick up floating point errors
const amountSchema = z.string().regex(/^-?\d+(\.\d{1,2})?$/);

const balanceSchema = z.object({balance: amountSchema});

const transactionsSchema = z.object({
    transactions: z.array(z.object({
        id: z.number(),
        direction: z.enum(["sent", "received"]),
        amount: amountSchema,
        createdAt: z.iso.datetime(),
        senderName: z.string(),
        receiverName: z.string(),
    })),
    nextCursor: z.number().nullable(),
});

// The query parameters GET /api/wallet/transactions accepts
export type TransactionFilters = {
    direction?: "sent" | "received" | undefined;
    counterparty?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
    limit?: number | undefined;
    cursor?: number | undefined;
};

export function createLedgerlineClient({baseUrl, token}: Config){
    async function get<T>(path: string, schema: z.ZodType<T>): Promise<T>{
        let res: Response;
        let body: unknown;
        try{
            res = await fetch(new URL(path, baseUrl), {
                headers: {Authorization: `Bearer ${token}`},
                // The API never redirects, so a redirect means LEDGERLINE_URL is wrong
                redirect: "error",
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            body = res.ok? await res.json(): null;
        }
        catch(err){
            if(err instanceof SyntaxError)
                throw new LedgerlineError("Ledgerline sent a reply that couldn't be read. Check LEDGERLINE_URL.");
            if(err instanceof Error && err.name==="TimeoutError")
                throw new LedgerlineError("Ledgerline took too long to answer. Try again in a moment.");
            throw new LedgerlineError("Couldn't reach Ledgerline. Check that it's running and that LEDGERLINE_URL is right.");
        }

        if(res.status===400)
            throw new LedgerlineError("Ledgerline didn't accept this request. Check the filters.");
        if(res.status===401)
            throw new LedgerlineError(`Ledgerline rejected the API token. It may be expired or revoked. Create a new one at ${baseUrl}/settings/tokens and update LEDGERLINE_API_TOKEN.`);
        if(res.status===403)
            throw new LedgerlineError("The API token doesn't have permission to do this.");
        if(!res.ok)
            throw new LedgerlineError(`Ledgerline had a problem (HTTP ${res.status}). Try again in a moment.`);

        const parsed = schema.safeParse(body);
        if(!parsed.success)
            throw new LedgerlineError("Ledgerline sent a reply in an unexpected format.");
        return parsed.data;
    }

    return {
        getBalance: ()=> get("/api/wallet/me", balanceSchema),
        listTransactions: (filters: TransactionFilters)=>{
            const query = new URLSearchParams();
            for(const [name, value] of Object.entries(filters)){
                if(value!==undefined)
                    query.set(name, String(value));
            }
            return get(`/api/wallet/transactions?${query}`, transactionsSchema);
        },
    };
}

export type LedgerlineClient = ReturnType<typeof createLedgerlineClient>;
