// src/utils/plate-layout.ts
// Well-id <-> row/column conversion shared by PlateModal.

export function numberToLetter(number: number): string {
    if (number > 26) {
        const first = number === 702 ? 26 : Math.floor(number / 26);
        const second = number % 26 === 0 ? 26 : number % 26;
        return (
            String.fromCharCode(64 + first) + String.fromCharCode(64 + second)
        );
    }
    return String.fromCharCode(64 + number);
}

export function letterToNumber(letter: string): number {
    return letter.toUpperCase().charCodeAt(0) - 64;
}
