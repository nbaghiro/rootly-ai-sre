import type { CodeownersRule } from "../data/world";

/**
 * Resolves owners for a path with GitHub's rule: the last matching pattern wins. Supports
 * the pattern forms used here: `*`, directory prefixes (`src/promo/`) and exact paths.
 */
export function ownersFor(rules: CodeownersRule[], path: string): string[] {
    let owners: string[] = [];
    for (const rule of rules) {
        const pattern = rule.pattern.replace(/^\//, "");
        const matches =
            pattern === "*" ||
            (pattern.endsWith("/") ? path.startsWith(pattern) : path === pattern);
        if (matches) owners = rule.owners;
    }
    return owners;
}
