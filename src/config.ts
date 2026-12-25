export type Config = {baseUrl: string; token: string};

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

// Runs at startup, so a bad setup fails straight away instead of on the first tool call.
// Error messages must never include the token.
export function loadConfig(env: NodeJS.ProcessEnv): Config{
    const {LEDGERLINE_URL, LEDGERLINE_API_TOKEN} = env;

    if(!LEDGERLINE_URL || !URL.canParse(LEDGERLINE_URL))
        throw new Error("Set LEDGERLINE_URL to Ledgerline's address, for example http://localhost:3000");
    const url = new URL(LEDGERLINE_URL);
    // Plain http would send the token unencrypted, so it's only allowed when it stays on this computer
    if(url.protocol!=="https:" && !(url.protocol==="http:" && LOCAL_HOSTS.includes(url.hostname)))
        throw new Error("LEDGERLINE_URL must use https, except on localhost");

    if(!LEDGERLINE_API_TOKEN || !/^llp_[A-Za-z0-9_-]{43}$/.test(LEDGERLINE_API_TOKEN))
        throw new Error("Set LEDGERLINE_API_TOKEN to a token from Ledgerline's API Tokens page. It starts with llp_");

    return {baseUrl: url.origin, token: LEDGERLINE_API_TOKEN};
}
