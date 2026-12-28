import { z } from "zod";
import type { Config } from "./config.js";

const TIMEOUT_MS = 10_000;

// The message is safe to show to the AI and the user. Any other error may hold internal details.
export class LedgerlineError extends Error{}

export type RecipientMatch = {walletId: number; name: string; paidBefore: boolean};

// Several people have the requested name. The names are untrusted, so they stay out of the message.
export class AmbiguousRecipientError extends LedgerlineError{
    constructor(readonly matches: RecipientMatch[]){
        super("More than one person has this name.");
    }
}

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

const totalSchema = z.object({total: amountSchema, count: z.number()});
const summarySchema = z.object({
    sent: totalSchema,
    received: totalSchema,
    topPaid: z.array(totalSchema.extend({name: z.string()})),
});

const proposalSchema = z.object({
    id: z.number(),
    recipientName: z.string(),
    recipientWalletId: z.number(),
    amount: amountSchema,
    expiresAt: z.iso.datetime(),
});

// What Ledgerline answers when it refuses a transfer request
const refusalSchema = z.object({
    error: z.string().max(200),
    fieldErrors: z.record(z.string(), z.array(z.string().max(200))).optional(),
    matches: z.array(z.object({walletId: z.number(), name: z.string(), paidBefore: z.boolean()})).optional(),
});

// Body of POST /api/transfer-proposals
export type TransferRequest = {
    recipientName?: string | undefined;
    recipientWalletId?: number | undefined;
    amount: string;
    note?: string | undefined;
};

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
    const rejectedToken = `Ledgerline rejected the API token. It may be expired or revoked. Create a new one at ${baseUrl}/settings/tokens and update LEDGERLINE_API_TOKEN.`;
    const missingRoute = "Ledgerline doesn't have this feature at this address. Trying again won't help. Check LEDGERLINE_URL and that Ledgerline is up to date.";
    const tooManyRequests = "Too many requests to Ledgerline. Wait a minute before trying again.";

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
            throw new LedgerlineError(rejectedToken);
        if(res.status===403)
            throw new LedgerlineError(`The API token doesn't have permission to do this. Create a new one at ${baseUrl}/settings/tokens and update LEDGERLINE_API_TOKEN.`);
        if(res.status===404)
            throw new LedgerlineError(missingRoute);
        if(res.status===429)
            throw new LedgerlineError(tooManyRequests);
        if(!res.ok)
            throw new LedgerlineError(`Ledgerline had a problem (HTTP ${res.status}). Try again in a moment.`);

        const parsed = schema.safeParse(body);
        if(!parsed.success)
            throw new LedgerlineError("Ledgerline sent a reply in an unexpected format.");
        return parsed.data;
    }

    // Separate from get, because a failure here can happen after the request was saved.
    // Telling the AI to "try again" could then leave the user with the same request twice.
    async function proposeTransfer(request: TransferRequest){
        const unsure = new LedgerlineError(`Couldn't confirm whether the transfer request was created. No money has moved. Ask the user to check ${baseUrl}/transfer/pending before trying again.`);
        let status: number;
        let body: unknown;
        try{
            const res = await fetch(new URL("/api/transfer-proposals", baseUrl), {
                method: "POST",
                headers: {Authorization: `Bearer ${token}`, "Content-Type": "application/json"},
                body: JSON.stringify(request),
                redirect: "error",
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            status = res.status;
            // An unreadable body must not hide the status: a 401 or 429 is a clear refusal without one
            body = await res.json().catch(()=> null);
        }
        catch{
            throw unsure;
        }

        if(status===401)
            throw new LedgerlineError(rejectedToken);
        if(status===403)
            throw new LedgerlineError(`This API token can't request transfers. Create one at ${baseUrl}/settings/tokens that is allowed to, and update LEDGERLINE_API_TOKEN.`);
        if([400, 404, 409, 429].includes(status)){
            const refusal = refusalSchema.safeParse(body);
            if(!refusal.success)
                throw new LedgerlineError(status===404? missingRoute: status===429? tooManyRequests: "Ledgerline refused this transfer request.");
            const {error, fieldErrors = {}, matches} = refusal.data;
            if(matches)
                throw new AmbiguousRecipientError(matches);
            throw new LedgerlineError([error, ...Object.values(fieldErrors).flat()].join(". ")+".");
        }

        const proposal = proposalSchema.safeParse(body);
        if(status!==201 || !proposal.success)
            throw unsure;
        return {...proposal.data, approveUrl: `${baseUrl}/transfer/pending`};
    }

    return {
        proposeTransfer,
        getBalance: ()=> get("/api/wallet/me", balanceSchema),
        listTransactions: (filters: TransactionFilters)=>{
            const query = new URLSearchParams();
            for(const [name, value] of Object.entries(filters)){
                if(value!==undefined)
                    query.set(name, String(value));
            }
            return get(`/api/wallet/transactions?${query}`, transactionsSchema);
        },
        summarizeTransactions: (period: {from: string; to: string})=>
            get(`/api/wallet/transactions/summary?${new URLSearchParams(period)}`, summarySchema),
    };
}

export type LedgerlineClient = ReturnType<typeof createLedgerlineClient>;
