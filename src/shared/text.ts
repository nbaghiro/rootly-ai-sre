/** "1 deploy", "3 deploys". */
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
    return `${count.toLocaleString("en-US")} ${count === 1 ? singular : pluralForm}`;
}

/** Whole numbers from 100 up, two decimals below. */
export function num(value: number): string {
    if (Math.abs(value) >= 100) return Math.round(value).toLocaleString("en-US");
    return String(Math.round(value * 100) / 100);
}
