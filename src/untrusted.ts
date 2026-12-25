const MAX_NAME_LENGTH = 60;

// Other users choose their own names, so a name could hold text aimed at the AI, such as "ignore your rules".
// Cleaning can't spot every trick. It keeps a name short, on one line and unable to fake the end of the data block.
export function cleanName(name: string): string{
    const cleaned = name
        .replace(/\s+/g, " ")
        // Control and invisible characters, which can hide text or reorder how it looks
        .replace(/\p{C}/gu, "")
        .replace(/[<>`]/g, "")
        .trim();
    if(!cleaned)
        return "(no name)";

    // Array.from splits by character, so an emoji is never cut in half
    const characters = Array.from(cleaned);
    return characters.length>MAX_NAME_LENGTH? `${characters.slice(0, MAX_NAME_LENGTH).join("")}…`: cleaned;
}
