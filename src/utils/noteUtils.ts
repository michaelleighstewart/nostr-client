/** Bots post JSON and encoded blobs as ordinary notes, which floods the public feed. */
export const isMachineData = (content: string) => {
    const text = content.trim();
    if (/^[[{]/.test(text)) {
        try {
            JSON.parse(text);
            return true;
        } catch { /* just text that starts with a bracket */ }
    }
    return text.length > 100 && !/\s/.test(text) && /^[\w+/=:.-]+$/.test(text) && !/^(?:https?|nostr):/.test(text);
};
